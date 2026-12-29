// What the owner's answer on the owner page means, and how it reaches the work
// that was waiting for it.
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { z } from 'zod';
import { readBatch } from './batch-read.js';
import { acceptedAnswer } from './human-gate.js';
import { REVIEW_LABEL, loadPolicy, needsReview, policyPath } from './policy.js';

/** @import { parseGate } from './human-gate.js' */

/** @typedef {NonNullable<ReturnType<typeof parseGate>['data']>} Ask */

/**
 * A picked option that settles the waiting work.
 *
 * @typedef {'superseded'|'wont_do'} Outcome
 */
const closeWords = { superseded: 'Superseded', wont_do: "Won't do" };

export class GateChanged extends Error {}

const issue = z.object({
  revision: z.string().min(1),
  id: z.string(),
  created_by: z.string().nullish(),
  metadata: z
    .object({ inbox_follow_up: z.literal('external').optional() })
    .nullish()
});
const question = issue.extend({
  issue_type: z.literal('gate'),
  await_type: z.literal('human'),
  description: z.string().nullish(),
  status: z.string().min(1),
  dependents: z
    .array(z.object({ id: z.string(), dependency_type: z.string() }))
    .nullish()
});

/**
 * Give the answer to the work a gate blocks, then close the gate.
 *
 * @param {object} options
 * @param {string} [options.directory] - Hub configuration directory holding gateway-token.
 * @param {string} [options.token] - Direct bearer token (used when directory is omitted).
 * @param {string} [options.core] - Core base URL.
 * @param {typeof fetch} [options.send]
 * @param {{description?:string}} [options.shown] - The question the owner answered.
 * @param {string} id
 * @param {string} answer
 * @param {Outcome} [outcome] - The answer settles the waiting work.
 */
export async function resolveWithCore(
  { directory, token, core = 'http://127.0.0.1:18131', send = fetch, shown },
  id,
  answer,
  outcome
) {
  const actor = 'inbox';
  const bearer =
    token ??
    (directory
      ? (await readFile(join(directory, 'gateway-token'), 'utf8')).trim()
      : '');
  if (!bearer) throw new Error('Missing core gateway token for inbox resolve.');
  /**
   * @param {string} method
   * @param {string} path
   * @param {object} [body]
   */
  async function request(method, path, body) {
    const reply = await send(core + '/v0/beads' + path, {
      method,
      headers: {
        Authorization: 'Bearer ' + bearer,
        ...(body === undefined ? {} : { 'Content-Type': 'application/json' })
      },
      body: body === undefined ? undefined : JSON.stringify(body),
      redirect: 'error',
      signal: AbortSignal.timeout(15000)
    });
    if (reply.status === 409 || reply.status === 404) throw new GateChanged();
    if (!reply.ok)
      throw new Error(
        `Core returned HTTP ${reply.status} for ${method} ${path}`
      );
    return reply.json();
  }
  const raw = await request(
    'GET',
    `/issues/${encodeURIComponent(id)}?include_dependents=true`
  );
  const gate = question.parse(Array.isArray(raw) ? raw[0] : raw);
  if (
    gate.id !== id ||
    gate.status === 'closed' ||
    (shown && (shown.description ?? '') !== (gate.description ?? ''))
  )
    throw new GateChanged();

  const ids = (gate.dependents ?? [])
    .filter((edge) => edge.dependency_type === 'blocks')
    .map((edge) => edge.id);
  if (ids.includes(id)) throw new GateChanged();
  const { issues, missing } = await readBatch(ids, ({ method, path, body }) =>
    request(method, path, body)
  );
  if (missing.length) throw new GateChanged();
  const policy = directory
    ? await loadPolicy(policyPath(directory, 'work'))
    : undefined;
  const result = { queued: 0, closed: 0, external: 0 };
  const items = [];
  const watched = gate.metadata?.inbox_follow_up === 'external';
  for (const row of issues) {
    const { id: bead, metadata, created_by, revision } = issue.parse(row);
    const target = { id: bead };
    const external = metadata?.inbox_follow_up === 'external';
    if (outcome && !external) {
      // Only a settling option can force a close while the gate blocks it.
      items.push({
        kind: 'close',
        close: {
          target,
          expected_version: revision,
          force: true,
          reason: `${closeWords[outcome]} by owner decision (gate ${id})`
        }
      });
      result.closed++;
    } else {
      const follow = !external && !watched;
      // Preserve the review requirement of the machine that filed the work.
      const add = needsReview(policy, created_by?.split('/')[0])
        ? ['dispatch', REVIEW_LABEL]
        : ['dispatch'];
      items.push({
        kind: 'update',
        update: {
          target,
          expected_version: revision,
          patch: {
            ...(follow ? { labels: { add } } : {}),
            append_notes: `Inbox ${id}: ${answer}`
          }
        }
      });
      if (follow) result.queued++;
      else result.external++;
    }
  }

  // A standalone gate or settling decision may have no task notes. Keep the
  // entire answer on the gate when it won't fit in core's close reason.
  const long = Array.from(answer).length > 255;
  const target = { id };
  if (long)
    items.push({
      kind: 'update',
      update: {
        target,
        expected_version: gate.revision,
        patch: { append_notes: answer }
      }
    });
  // Core checks the revision on the first edit per row. Later edits see that
  // edit inside the same transaction. A refused close rolls back all notes,
  // dispatch labels and settling decisions, so a retry can't apply them twice.
  items.push({
    kind: 'close',
    close: {
      target,
      ...(long ? {} : { expected_version: gate.revision }),
      reason: long
        ? 'The owner answered. See this gate’s notes for the full answer.'
        : answer
    }
  });
  const receipt = z
    .object({
      items: z
        .array(
          z.object({
            kind: z.string(),
            issue_id: z.string(),
            changed: z.boolean()
          })
        )
        .length(items.length)
    })
    .parse(await request('POST', '/issues:batchApply', { actor, items }));
  for (const [index, edit] of items.entries()) {
    const row = receipt.items[index];
    if (
      row.kind !== edit.kind ||
      row.issue_id !== (edit.update ?? edit.close).target.id
    )
      throw new Error('Unexpected answer receipt');
  }
  if (!receipt.items.at(-1)?.changed) throw new GateChanged();
  return result;
}

/**
 * Only the owner page signs an answer. A job can then trust the signature on a
 * closed gate, because no client can write one.
 *
 * @param {string} answer
 * @param {string} person
 */
export const signed = (answer, person) => `${answer} (answered by ${person})`;

/**
 * Whether a client's write carries the owner page's signature.
 *
 * @param {unknown} value
 * @returns {boolean}
 */
export function forgesAnswer(value) {
  if (!value || typeof value !== 'object') return false;
  return Object.entries(value).some(([key, inner]) =>
    typeof inner === 'string'
      ? /^(close_)?reason$/i.test(key) && /\(answered by /i.test(inner)
      : forgesAnswer(inner)
  );
}
export const FORGED_ANSWER =
  'Only the owner page signs an answer. Leave "(answered by …)" out of the reason.';

/**
 * The ask: the gate's reason, without the core's "Ad-hoc gate blocking" header.
 *
 * @param {string} [description]
 */
export function askOf(description) {
  const text = (description ?? '').trim();
  const reason = text.match(/^Reason:\s*([\s\S]*)$/m);
  return (reason ? reason[1] : text).trim() || 'A decision is waiting.';
}

/**
 * @param {Ask|undefined} ask
 * @param {{choice?:string, comment?:string}} given - The label picked, or what the owner wrote.
 * @returns {{answer:string, outcome?:Outcome}}
 */
export function answerOf(ask, { choice, comment }) {
  const said = comment ? 'Owner answered: ' + comment : '';
  if (ask?.kind === 'task')
    return { answer: [acceptedAnswer(ask), said].filter(Boolean).join(' ') };
  // A comment says something the options did not, so an agent reads it.
  if (said) return { answer: said };
  if (!ask) return { answer: 'Accepted the recommendation.' };
  const picked = ask.options.find((o) => o.label === choice);
  if (!picked) throw new Error('Unknown option');
  return {
    answer: picked.recommended
      ? acceptedAnswer(ask)
      : `Owner chose: ${picked.label}. ${picked.outcome}`,
    ...(picked.close ? { outcome: picked.close } : {})
  };
}
