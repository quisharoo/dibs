// Wake an agent by webhook when a handoff addressed to it is waiting, or when
// one it filed has been closed by another machine, or another machine has
// commented on one of its own (replies.js).
// Polling the hub costs nothing; the agent only spends a turn when there is work.
import { realpathSync } from 'node:fs';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';
import { readPickups } from './pickups.js';
import {
  machineOf,
  noteWaiting,
  pendingReplies,
  readNoted,
  readStore,
  wakeForReplies
} from './replies.js';

// How far back to look for finished handoffs, so a hub or webhook outage
// shorter than this loses none.
export const CLOSED_WINDOW_MS = 24 * 60 * 60 * 1000;

// Re-send a handoff nobody has claimed or answered, so one lost webhook
// cannot lose it.
export const RESEND_MS = 60 * 60 * 1000;

const UNFINISHED = ['open', 'in_progress', 'blocked', 'deferred'];

const label = z
  .string()
  .regex(/^handoff-[a-z0-9-]+$/)
  .describe(
    "Wake for open, unclaimed beads with this label, such as `handoff-example`. A bead this agent has already answered is sent again only after a follow-up from someone else, a cleared gate, or a reopen. Set `filed_by` to the agent's machine name so its own comments are recognised."
  );
// The one definition of handoff-wake.json. docs/beads-hub.md shows its fields
// from these descriptions (scripts/docs-gen.js), so describe a new field here.
export const config = z.object({
  targets: z
    .array(
      z
        .object({
          label,
          url: z
            .string()
            .url()
            .startsWith('https://')
            .describe(
              'HTTPS webhook the hub POSTs `{"label", "ids"}` to. Secret.'
            ),
          bearer: z
            .string()
            .min(1)
            .optional()
            .describe(
              'Key sent as `Authorization: Bearer <bearer>`, for receivers that need one. Secret.'
            ),
          filed_by: z
            .string()
            .regex(/^[a-zA-Z0-9_.-]+$/)
            .optional()
            .describe(
              'This agent\'s machine name in Dibs. Set it to also POST `{"label", "ids", "event": "closed"}` when another machine closes a `handoff-*` bead this one filed, and `{"label", "ids", "event": "commented", "comments": [{"bead", "comment", "machine"}]}` when another machine comments on an unfinished one that it filed or that has its label. The machine is the one the hub recorded. The text is never sent.'
            )
        })
        .describe('Webhook target')
    )
    .min(1)
    .describe('One entry per agent to wake.')
});

/** The handoff-wake.json schema as JSON Schema, for the docs (zod lives in hub/ only). */
export function configSchema() {
  return z.toJSONSchema(config, { io: 'input' });
}

/**
 * Says what is wrong with handoff-wake.json and what each field means, so an
 * agent can fix it from the error alone.
 *
 * @param {string} file
 * @param {z.ZodError} error
 */
export function configError(file, error) {
  const schema = /** @type {any} */ (configSchema());
  const fields = [];
  const item = schema.properties.targets.items;
  const required = new Set(item.required ?? []);
  for (const [name, field] of Object.entries(item.properties))
    fields.push(
      `  ${item.description}: ${name}${required.has(name) ? '' : ' (optional)'}: ${field.description}`
    );
  return [
    `${file} is invalid:`,
    ...error.issues.map(
      (issue) => `  ${issue.path.join('.') || '(top level)'}: ${issue.message}`
    ),
    `Expected {"targets": [...]}; ${schema.properties.targets.description} Fields:`,
    ...fields
  ].join('\n');
}

const issues = z.object({
  has_more: z.boolean(),
  items: z.array(
    z.object({
      id: z.string(),
      title: z.string().nullish(),
      status: z.string(),
      assignee: z.string().nullish()
    })
  )
});

const comment = z.object({
  id: z.string(),
  author: z.string(),
  created_at: z.string()
});
const dependency = z.object({
  id: z.string().optional(),
  status: z.string(),
  await_type: z.string().nullish(),
  dependency_type: z.string().optional(),
  type: z.string().optional()
});
const detail = z.object({
  id: z.string(),
  comments: z.array(comment).nullish(),
  dependencies: z.array(dependency).nullish()
});
const wakeRecord = z.object({
  sent: z.number().optional(),
  seen: z.array(z.string()).default([]),
  gated: z.boolean().default(false),
  claimed: z.boolean().default(false),
  closedAt: z.number().optional()
});

const closedIssues = z.object({
  has_more: z.boolean(),
  items: z.array(
    z.object({
      id: z.string(),
      closed_at: z.string(),
      created_by: z.string().nullish(),
      assignee: z.string().nullish(),
      labels: z.array(z.string()).nullish()
    })
  )
});

/** @param {string} file */
async function readJson(file) {
  try {
    return JSON.parse(await readFile(file, 'utf8'));
  } catch (error) {
    if (/** @type {NodeJS.ErrnoException} */ (error).code === 'ENOENT')
      return undefined;
    throw error;
  }
}

/**
 * @param {string} file
 * @param {object} value
 */
async function save(file, value) {
  await mkdir(dirname(file), { recursive: true, mode: 0o700 });
  await writeFile(file + '.tmp', JSON.stringify(value) + '\n', { mode: 0o600 });
  await rename(file + '.tmp', file);
}

/**
 * State written before answered handoffs were remembered is a timestamp.
 *
 * @param {unknown} value
 * @returns {{sent?: number, seen: string[], gated: boolean, claimed: boolean, closedAt?: number}}
 */
function readRecord(value) {
  if (typeof value === 'number')
    return { sent: value, seen: [], gated: false, claimed: false };
  const parsed = wakeRecord.safeParse(value);
  if (parsed.success) return parsed.data;
  return { seen: [], gated: false, claimed: false };
}

/**
 * @param {{label: string, filed_by?: string}} target
 * @returns {string} Machine whose comments count as this agent's answer.
 */
function agentOf(target) {
  return target.filed_by ?? target.label.slice('handoff-'.length);
}

/**
 * @param {z.infer<typeof detail>} bead
 * @returns {boolean} True while an open blocker or human gate holds the bead.
 */
function heldByGate(bead) {
  return (bead.dependencies ?? []).some((d) => {
    const kind = d.dependency_type ?? d.type;
    return kind === 'blocks' && d.status !== 'closed';
  });
}

/**
 * Drop empty fields so a migrated timestamp-only record stays small.
 *
 * @param {{sent?: number, seen: string[], gated: boolean, claimed?: boolean, closedAt?: number}} record
 */
function storeRecord(record) {
  /** @type {{sent?: number, seen?: string[], gated?: boolean, claimed?: boolean, closedAt?: number}} */
  const stored = {};
  if (record.sent !== undefined) stored.sent = record.sent;
  if (record.seen.length) stored.seen = record.seen;
  if (record.gated) stored.gated = true;
  if (record.claimed) stored.claimed = true;
  if (record.closedAt !== undefined) stored.closedAt = record.closedAt;
  return stored;
}

/**
 * @param {object} options
 * @param {string} options.directory - Hub configuration directory.
 * @param {string} options.stateFile - `label:id` to the last wake, comments already seen, and whether a gate held it. A timestamp is the older form.
 * @param {string} [options.core]
 * @param {typeof fetch} [options.send]
 * @param {() => number} [options.now]
 * @returns {Promise<number>} Handoffs sent.
 */
export async function handoffWake({
  directory,
  stateFile,
  core = 'http://127.0.0.1:18131',
  send = fetch,
  now = Date.now
}) {
  const raw = await readJson(join(directory, 'handoff-wake.json'));
  if (!raw) {
    console.error('Handoff wake requires handoff-wake.json in %s', directory);
    return 0;
  }
  const parsed = config.safeParse(raw);
  if (!parsed.success)
    throw new Error(
      configError(join(directory, 'handoff-wake.json'), parsed.error)
    );
  const { targets } = parsed.data;
  const token = (
    await readFile(join(directory, 'gateway-token'), 'utf8')
  ).trim();
  /** @type {Record<string, unknown>} */
  const previous = (await readJson(stateFile)) ?? {};
  /** @type {Record<string, unknown>} */
  const next = {};
  let sent = 0;
  // Read every list and bead before the first POST, so a core failure cannot
  // lose the record of a wake already sent.
  const waits = [];
  for (const target of targets) {
    const { label } = target;
    const query = new URLSearchParams({
      limit: '1000',
      label
    });
    for (const status of UNFINISHED) query.append('status', status);
    const result = await send(core + '/v0/beads/issues?' + query, {
      headers: { Authorization: 'Bearer ' + token },
      redirect: 'error',
      signal: AbortSignal.timeout(10000)
    });
    if (!result.ok)
      throw new Error('Core refused the handoff list: ' + result.status);
    const list = issues.parse(await result.json());
    if (list.has_more)
      throw new Error('Over 1000 unfinished ' + label + ' beads');
    const unfinished = list.items.filter((i) => UNFINISHED.includes(i.status));
    const closedQuery = new URLSearchParams({
      status: 'closed',
      limit: '1000',
      closed_after: new Date(now() - CLOSED_WINDOW_MS).toISOString(),
      label
    });
    /** @type {string[]} */
    let closed = [];
    try {
      const closedResult = await send(
        core + '/v0/beads/issues?' + closedQuery,
        {
          headers: { Authorization: 'Bearer ' + token },
          redirect: 'error',
          signal: AbortSignal.timeout(10000)
        }
      );
      if (!closedResult.ok)
        throw new Error('core answered ' + closedResult.status);
      const closedList = z
        .object({
          has_more: z.boolean(),
          items: z.array(z.object({ id: z.string() }))
        })
        .parse(await closedResult.json());
      if (closedList.has_more)
        console.error(
          'Over 1000 closed ' +
            label +
            ' beads in a day; a reopen may be missed'
        );
      closed = closedList.items.map((i) => i.id);
    } catch (error) {
      console.error('Closed %s handoffs not checked: %s', label, error);
    }
    waits.push({ target, unfinished, closed });
  }
  // Together, so webhooks that hang cannot add up to the unit's time limit.
  await Promise.all(
    waits.map(async ({ target, unfinished, closed }) => {
      const { label } = target;
      const machine = agentOf(target);
      const mine = (/** @type {string} */ author) =>
        machineOf(author) === machine;
      // One bead can wait for several agents, so remember each wake by label.
      // State written before that is keyed by the bare id.
      const key = (/** @type {string} */ id) => label + ':' + id;
      const previousOf = (/** @type {string} */ id) =>
        previous[key(id)] ?? previous[id];
      const unfinishedIds = new Set(unfinished.map((i) => i.id));
      /** @type {Map<string, z.infer<typeof detail>>} */
      const details = new Map();
      /** @type {string[]} */
      const due = [];
      for (const item of unfinished) {
        const rec = readRecord(previousOf(item.id));
        const claimed = item.status === 'in_progress' || Boolean(item.assignee);
        if (claimed || item.status === 'deferred') {
          next[key(item.id)] = storeRecord({
            ...rec,
            claimed: claimed || rec.claimed,
            closedAt: undefined
          });
          continue;
        }
        if (item.status === 'blocked') {
          next[key(item.id)] = storeRecord({
            ...rec,
            gated: true,
            closedAt: undefined
          });
          continue;
        }
        const bead = detail.parse(
          await request(
            'GET',
            '/issues/' + encodeURIComponent(item.id) + '?include_comments=true'
          )
        );
        details.set(item.id, bead);
        const comments = bead.comments ?? [];
        const gated = heldByGate(bead);
        if (gated) {
          next[key(item.id)] = storeRecord({
            ...rec,
            gated: true,
            closedAt: undefined
          });
          continue;
        }
        const answered = comments.some((c) => mine(c.author));
        const pending = pendingReplies(comments, mine, rec.seen, '');
        const reopened = rec.closedAt !== undefined;
        const gateCleared = rec.gated;
        const lastOwn = comments
          .filter((c) => mine(c.author))
          .map((c) => Date.parse(c.created_at))
          .sort((a, b) => a - b)
          .at(-1);
        // A comment after the last wake means this delivery was taken up.
        const answeredThisWake =
          lastOwn !== undefined &&
          rec.sent !== undefined &&
          lastOwn >= rec.sent;
        const missed =
          rec.sent === undefined
            ? !answered
            : now() - rec.sent >= RESEND_MS && !answeredThisWake;
        const abandoned = rec.claimed && !answered;
        const wake = reopened
          ? true
          : gateCleared
            ? true
            : pending.length > 0 && answered
              ? true
              : abandoned || missed;
        if (wake) due.push(item.id);
        else
          next[key(item.id)] = storeRecord({
            sent: rec.sent,
            seen: answered ? comments.map((c) => c.id) : rec.seen,
            gated: false,
            claimed: false
          });
      }
      const remembered = new Set([
        ...closed,
        ...Object.keys(previous).flatMap((stored) => {
          if (stored.startsWith(label + ':'))
            return [stored.slice(label.length + 1)];
          if (
            !stored.includes(':') &&
            previous[label + ':' + stored] === undefined
          )
            return [stored];
          return [];
        })
      ]);
      for (const id of remembered) {
        if (unfinishedIds.has(id) || key(id) in next) continue;
        const rec = readRecord(previousOf(id));
        const closedAt = rec.closedAt ?? now();
        if (now() - closedAt < CLOSED_WINDOW_MS)
          next[key(id)] = storeRecord({ ...rec, closedAt });
      }
      if (!due.length) return;
      const failure = await deliver(target, label, due);
      if (failure) {
        // Leave them unsent so the next run tries again.
        console.error('%s wake failed: %s', label, failure);
        for (const id of due) {
          const raw = previousOf(id);
          if (raw !== undefined) next[key(id)] = raw;
        }
        return;
      }
      for (const id of due) {
        const comments = details.get(id)?.comments ?? [];
        next[key(id)] = storeRecord({
          sent: now(),
          seen: comments.map((c) => c.id),
          gated: false,
          claimed: false
        });
      }
      sent += due.length;
      console.info('woke %s ids=%s', label, due.join(','));
    })
  );
  await reportClosed();
  await save(stateFile, next);
  await reportComments();
  await reportStopped();
  return sent;

  /**
   * Tell the agent that filed a handoff that another machine closed it. A
   * failure here must not lose the record of wakes already sent above.
   */
  async function reportClosed() {
    const asking = targets.filter((target) => target.filed_by);
    if (!asking.length) return;
    for (const key in previous)
      if (key.startsWith('closed:')) next[key] = previous[key];
    const after = new Date(now() - CLOSED_WINDOW_MS).toISOString();
    try {
      const result = await send(
        core +
          '/v0/beads/issues?status=closed&limit=1000&closed_after=' +
          encodeURIComponent(after),
        {
          headers: { Authorization: 'Bearer ' + token },
          redirect: 'error',
          signal: AbortSignal.timeout(10000)
        }
      );
      if (!result.ok) throw new Error('core answered ' + result.status);
      const list = closedIssues.parse(await result.json());
      if (list.has_more)
        console.error('Over 1000 beads closed in a day; some may be missed');
      const seen = new Set(list.items.map(closedKey));
      for (const key in next)
        if (key.startsWith('closed:') && !seen.has(key)) delete next[key];
      const report = async (/** @type {typeof targets[number]} */ target) => {
        const { label, filed_by } = target;
        const due = list.items.filter(
          (i) =>
            machineOf(i.created_by) === filed_by &&
            machineOf(i.assignee) !== filed_by &&
            i.labels?.some((name) => name.startsWith('handoff-')) &&
            !(closedKey(i) in next)
        );
        if (!due.length) return;
        const ids = due.map((i) => i.id);
        const failure = await deliver(target, label, ids, 'closed');
        if (failure) {
          console.error('%s closed wake failed: %s', label, failure);
          return;
        }
        for (const i of due) next[closedKey(i)] = now();
        sent += due.length;
        console.info('told %s closed ids=%s', label, ids.join(','));
      };
      await Promise.all(asking.map(report));
    } catch (error) {
      console.error('Closed handoffs not checked: %s', error);
    }
  }

  /** Its own file, saved per pass, so a failure here loses no wake sent above. */
  async function reportComments() {
    const file = stateFile.replace(/\.json$/, '') + '-replies.json';
    const store = readStore(await readJson(file));
    for (const target of targets) {
      const { label, filed_by } = target;
      if (!filed_by) continue;
      try {
        sent += await wakeForReplies({
          request,
          agent: { label, machine: filed_by },
          state: (store[label] ??= {}),
          deliver: (comments) =>
            deliver(
              target,
              label,
              [...new Set(comments.map((c) => c.bead))],
              'commented',
              comments
            ),
          now
        });
      } catch (error) {
        console.error('Comments for %s not checked: %s', label, error);
        // Fail the unit, so a wake that cannot run is not silent.
        process.exitCode = 1;
      }
    }
    await save(file, store);
  }

  /** Agents without a webhook wake themselves. Say when one has stopped. */
  async function reportStopped() {
    const file = stateFile.replace(/\.json$/, '') + '-waiting.json';
    try {
      const noted = readNoted(await readJson(file));
      const pickups = await readPickups(directory);
      for (const [label, { machine, at }] of Object.entries(pickups)) {
        if (targets.some((t) => t.label === label && t.filed_by)) continue;
        await noteWaiting({
          request,
          agent: { label, machine },
          at,
          noted: (noted[label] ??= {}),
          now
        }).finally(() => save(file, noted));
      }
    } catch (error) {
      console.error('Waiting comments not checked: %s', error);
      process.exitCode = 1;
    }
  }

  /**
   * @param {string} method
   * @param {string} path
   * @param {object} [body]
   */
  async function request(method, path, body) {
    const result = await send(core + '/v0/beads' + path, {
      method,
      headers: {
        Authorization: 'Bearer ' + token,
        ...(body && { 'Content-Type': 'application/json' })
      },
      body: body && JSON.stringify(body),
      redirect: 'error',
      signal: AbortSignal.timeout(10000)
    });
    if (!result.ok)
      throw new Error(`core answered ${result.status} to ${method} ${path}`);
    return result.json();
  }

  /** @param {{id:string, closed_at:string}} issue - Reopened and closed again is news. */
  function closedKey({ id, closed_at }) {
    return `closed:${id}:${closed_at}`;
  }

  /**
   * Ids only: the agent reads the beads itself, with its own credentials.
   *
   * @param {{url:string, bearer?:string}} hookTarget
   * @param {string} label
   * @param {string[]} ids
   * @param {'closed'|'commented'} [event]
   * @param {import('./replies.js').Reply[]} [comments]
   * @returns {Promise<string|null>} Why it failed, or null.
   */
  async function deliver({ url, bearer }, label, ids, event, comments) {
    /** @type {Record<string,string>} */
    const headers = { 'Content-Type': 'application/json' };
    if (bearer) headers.Authorization = 'Bearer ' + bearer;
    try {
      const hook = await send(url, {
        method: 'POST',
        headers,
        body: JSON.stringify({ label, ids, event, comments }),
        redirect: 'error',
        signal: AbortSignal.timeout(10000)
      });
      return hook.ok ? null : `webhook answered ${hook.status}`;
    } catch (error) {
      // One unreachable webhook must not stop the others or lose the state.
      // The URL and key are secret, so log only the kind of failure.
      const { name, cause } = /** @type {Error & {cause?: {code?: string}}} */ (
        error
      );
      return 'webhook unreachable: ' + (cause?.code ?? name);
    }
  }
}

// The unit runs this through the `current` symlink, so compare real paths.
if (
  process.argv[1] &&
  realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  await handoffWake({
    directory: join(homedir(), '.config/beads-hub'),
    stateFile: join(homedir(), '.local/state/beads-hub/handoff-wake.json')
  });
}
