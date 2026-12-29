// Wake an agent by webhook when another machine comments on its handoff.
// scripts/beads-attribution.py applies the same rule for agents that check from
// their own machine; scripts/replies.spec.js runs both against the same cases.
import { z } from 'zod';

// Owner ruling 2026-12-28 (gate hub-dcl4z): then stop and ask the owner.
export const WAKE_LIMIT = 3;

// A bead first seen now may hold old comments. Only recent ones are news.
export const FIRST_LOOK_MS = 24 * 60 * 60 * 1000;

// Say on the bead that its agent cannot be reached, once it is not a blip.
export const REPORT_MS = 10 * 60 * 1000;

// Owner ruling 2026-12-29 (gate hub-7p4fj): then say so on the bead.
export const WAITING_MS = 60 * 60 * 1000;

const comment = z.object({
  id: z.string(),
  author: z.string(),
  created_at: z.string()
});
/** @typedef {z.infer<typeof comment>} Comment */

const dependency = z.object({
  id: z.string(),
  status: z.string(),
  await_type: z.string().nullish(),
  dependency_type: z.string()
});
const detail = z.object({
  id: z.string(),
  comments: z.array(comment).nullish(),
  dependencies: z.array(dependency).nullish()
});
const list = z.object({
  has_more: z.boolean(),
  items: z.array(
    z.object({
      id: z.string(),
      status: z.string(),
      created_by: z.string().nullish(),
      labels: z.array(z.string()).nullish(),
      comment_count: z.number().nullish()
    })
  )
});
const entry = z.object({
  seen: z.array(z.string()),
  count: z.number(),
  wakes: z.number(),
  gate: z.string().optional(),
  failing: z.number().optional(),
  reported: z.boolean().optional()
});
const store = z.record(z.string(), entry);
/** @typedef {z.infer<typeof store>} Store */

/** @param {string | null | undefined} actor - `machine/tool/session`. */
export const machineOf = (actor) => (actor ?? '').split('/')[0];

/**
 * Comments by others that this agent has not been told of. Its own later
 * comment does not count as an answer: the two may have crossed. Only on a
 * first look, with nothing delivered yet, is what came before it old.
 *
 * @param {Comment[]} comments
 * @param {(author: string) => boolean} mine
 * @param {string[]} seen - Comment ids already delivered.
 * @param {string} since - Oldest news on a first look if it never commented.
 * @returns {Comment[]}
 */
export function pendingReplies(comments, mine, seen, since) {
  const own = comments.filter((c) => mine(c.author)).map((c) => c.created_at);
  const after = seen.length ? '' : (own.sort().at(-1) ?? since);
  return comments.filter(
    (c) => !mine(c.author) && !seen.includes(c.id) && c.created_at >= after
  );
}

/**
 * @param {string} machine
 * @param {string} id
 */
export const limitGate = (machine, id) => ({
  kind: 'decision',
  authority: 'permission',
  question: `Let ${machine} keep answering comments on this task?`,
  why: `It has been woken ${WAKE_LIMIT} times for new comments here, so it stopped in case two agents are going in circles.`,
  you_do: 'nothing, just decide',
  options: [
    {
      label: 'Keep going',
      outcome: `It can be woken ${WAKE_LIMIT} more times.`,
      recommended: true
    },
    {
      label: 'Close the task',
      outcome: 'The task closes and nobody is woken for it.',
      close: 'wont_do'
    }
  ],
  details: [`Read the exchange with dibs comments ${id}`]
});

/**
 * @typedef {{bead:string, comment:string, machine:string}} Reply
 * @typedef {{label:string, machine:string}} Agent
 */

/**
 * @typedef {(method:string, path:string, body?:object) => Promise<unknown>} Request - Core call; throws when refused.
 */

/**
 * Unfinished handoffs addressed to this agent or filed by its machine.
 *
 * @param {Request} request
 * @param {Agent} agent
 */
async function unfinished(request, { label, machine }) {
  const query = new URLSearchParams({
    label_pattern: 'handoff-*',
    limit: '1000'
  });
  for (const status of ['open', 'in_progress', 'blocked', 'deferred'])
    query.append('status', status);
  const found = list.parse(await request('GET', '/issues?' + query));
  if (found.has_more) throw new Error('Over 1000 unfinished handoff beads');
  return found.items.filter(
    (i) => i.labels?.includes(label) || machineOf(i.created_by) === machine
  );
}

/**
 * @param {Request} request
 * @param {string} id
 */
const read = async (request, id) =>
  detail.parse(
    await request(
      'GET',
      '/issues/' + encodeURIComponent(id) + '?include_comments=true'
    )
  );

/**
 * Say on a bead that a comment is waiting for an agent that has stopped
 * running `dibs pickup`, once per stop. An agent that has checked since was
 * told, so its silence is an answer and gets no note.
 *
 * @param {object} options
 * @param {Request} options.request
 * @param {Agent} options.agent
 * @param {string} options.at - When it last checked.
 * @param {Record<string, string>} options.noted - Bead to the `at` already noted. Changed in place.
 * @param {() => number} options.now
 */
export async function noteWaiting({ request, agent, at, noted, now }) {
  const checked = Date.parse(at);
  if (now() - checked < WAITING_MS) return;
  const ours = await unfinished(request, agent);
  const ids = new Set(ours.map((i) => i.id));
  for (const id in noted) if (!ids.has(id)) delete noted[id];
  for (const { id, comment_count } of ours) {
    if (!comment_count || noted[id] === at) continue;
    const comments = (await read(request, id)).comments ?? [];
    const own = comments.filter((c) => machineOf(c.author) === agent.machine);
    const after = Math.max(
      checked,
      ...own.map((c) => Date.parse(c.created_at))
    );
    const waiting = comments.find((c) => {
      const made = Date.parse(c.created_at);
      return (
        machineOf(c.author) !== agent.machine &&
        made > after &&
        now() - made >= WAITING_MS
      );
    });
    if (!waiting) continue;
    // A note, not a comment: a comment would itself wake the other agent.
    await request('PATCH', '/issues/' + encodeURIComponent(id), {
      actor: 'handoff-wake',
      patch: {
        append_notes: `A comment here from ${machineOf(waiting.author)} has waited over an hour for ${agent.machine}, which last checked Dibs at ${at.slice(0, 16).replace('T', ' ')} UTC.`
      }
    });
    noted[id] = at;
  }
}

/**
 * One pass for one agent.
 *
 * @param {object} options
 * @param {Request} options.request
 * @param {Agent} options.agent
 * @param {Store} options.state - Changed in place.
 * @param {(replies: Reply[]) => Promise<string|null>} options.deliver - Why it failed, or null.
 * @param {() => number} options.now
 * @returns {Promise<number>} Beads the agent was woken for.
 */
export async function wakeForReplies({
  request,
  agent: { label, machine },
  state,
  deliver,
  now
}) {
  const ours = await unfinished(request, { label, machine });
  const ids = new Set(ours.map((i) => i.id));
  for (const id in state) if (!ids.has(id)) delete state[id];

  const mine = (/** @type {string} */ author) => machineOf(author) === machine;
  const since = new Date(now() - FIRST_LOOK_MS).toISOString();
  /** @type {{id:string, count:number, comments:Comment[], pending:Comment[]}[]} */
  const due = [];
  for (const { id, comment_count } of ours) {
    const count = comment_count ?? 0;
    if (count === (state[id]?.count ?? 0)) continue;
    const bead = await read(request, id);
    const comments = bead.comments ?? [];
    const known = (state[id] ??= { seen: [], count: 0, wakes: 0 });
    const pending = pendingReplies(comments, mine, known.seen, since);
    if (!pending.length) {
      known.seen = comments.map((c) => c.id);
      known.count = count;
      continue;
    }
    const gates = (bead.dependencies ?? []).filter(
      (d) => d.dependency_type === 'blocks' && d.await_type === 'human'
    );
    if (known.gate) {
      const gate = gates.find((g) => g.id === known.gate);
      if (gate && gate.status !== 'closed') continue;
      delete known.gate;
      known.wakes = 0;
    }
    if (known.wakes >= WAKE_LIMIT) {
      // The other agent may have hit its own limit first. One question is enough.
      const open = gates.find((g) => g.status !== 'closed');
      known.gate = open?.id ?? (await askOwner(id));
      console.info('%s paused on %s by gate %s', machine, id, known.gate);
      continue;
    }
    due.push({ id, count, comments, pending });
  }
  if (!due.length) return 0;

  const failure = await deliver(
    due.flatMap(({ id, pending }) =>
      pending.map((c) => ({
        bead: id,
        comment: c.id,
        machine: machineOf(c.author)
      }))
    )
  );
  for (const { id, count, comments } of due) {
    const known = state[id];
    if (failure) {
      known.failing ??= now();
      if (known.reported || now() - known.failing < REPORT_MS) continue;
      // A note, not a comment: a comment would itself wake the other agent.
      await request('PATCH', '/issues/' + encodeURIComponent(id), {
        actor: 'handoff-wake',
        patch: {
          append_notes: `The hub cannot wake ${machine} for new comments here (${failure}). It keeps trying.`
        }
      });
      known.reported = true;
      continue;
    }
    delete known.failing;
    delete known.reported;
    known.seen = comments.map((c) => c.id);
    known.count = count;
    known.wakes++;
  }
  if (failure) {
    console.error('%s comment wake failed: %s', label, failure);
    return 0;
  }
  console.info('woke %s comments ids=%s', label, due.map((d) => d.id).join());
  return due.length;

  /** @param {string} id */
  async function askOwner(id) {
    const gate = await request('POST', '/issues', {
      actor: 'handoff-wake',
      title: 'Gate: human',
      issue_type: 'gate',
      await_type: 'human',
      // The answer lets this job continue, so it needs no dispatch worker.
      metadata: { inbox_follow_up: 'external' },
      priority: 2,
      description: `Ad-hoc gate blocking ${id}\n\nReason: ${JSON.stringify(limitGate(machine, id))}`,
      dependencies: [{ target_id: id, type: 'blocks', reverse: true }]
    });
    return z
      .union([
        z.object({ id: z.string() }),
        z
          .object({ issue: z.object({ id: z.string() }) })
          .transform((r) => r.issue)
      ])
      .parse(gate).id;
  }
}

/** @param {unknown} raw */
export const readNoted = (raw) =>
  z.record(z.string(), z.record(z.string(), z.string())).parse(raw ?? {});

/** @param {unknown} raw */
export const readStore = (raw) => z.record(z.string(), store).parse(raw ?? {});
