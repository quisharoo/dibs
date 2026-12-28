// The open human gates: what is waiting on the owner.
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { z } from 'zod';

const timing = z.object({
  priority: z.int().min(0).max(4).optional().catch(undefined),
  due_at: z.iso.datetime({ offset: true }).optional().catch(undefined)
});
const gates = z.object({
  has_more: z.boolean(),
  items: z.array(
    timing.extend({
      id: z.string(),
      status: z.string(),
      await_type: z.string().optional(),
      description: z.string().optional()
    })
  )
});
const task = timing.extend({
  title: z.string(),
  blocked_by: z.array(z.string())
});
const blocked = z.object({
  has_more: z.literal(false),
  next_cursor: z.literal('').nullish(),
  items: z.array(task)
});

/** @typedef {z.infer<typeof timing> & {id:string,description?:string,work?:z.infer<typeof task>[]}} OpenGate */

/**
 * The gate list is authoritative. Only the inbox reads the work it blocks.
 * A slow or unavailable priority lookup must never hide an owner request
 * or prevent an answer.
 *
 * @param {string} directory - Hub configuration directory.
 * @param {string} [core]
 * @param {typeof fetch} [send]
 * @param {{priorities?:boolean}} [options]
 * @returns {Promise<OpenGate[]>}
 */
export async function openHumanGates(
  directory,
  core = 'http://127.0.0.1:18131',
  send = fetch,
  { priorities = false } = {}
) {
  const token = (
    await readFile(join(directory, 'gateway-token'), 'utf8')
  ).trim();
  /**
   * @param {string} path
   * @param {number} timeout
   */
  async function get(path, timeout) {
    const result = await send(core + '/v0/beads/' + path, {
      headers: { Authorization: 'Bearer ' + token },
      redirect: 'error',
      signal: AbortSignal.timeout(timeout)
    });
    if (!result.ok)
      throw new Error('Core refused the inbox read: ' + result.status);
    return result.json();
  }
  const [list, tasks] = await Promise.all([
    get('issues?type=gate&limit=1000', 10000).then((body) => gates.parse(body)),
    priorities
      ? get('blocked', 3000)
          .then((body) => blocked.parse(body).items)
          .catch(() => [])
      : []
  ]);
  if (list.has_more)
    throw new Error('Over 1000 open gates. Resolve stale ones: dibs gate list');
  const open = list.items.filter(
    (g) => g.await_type === 'human' && g.status !== 'closed'
  );
  if (!priorities) return open;
  const byGate = new Map(
    open.map((gate) => [gate.id, /** @type {z.infer<typeof task>[]} */ ([])])
  );
  for (const item of tasks)
    for (const id of item.blocked_by) byGate.get(id)?.push(item);
  return open.map((gate) => ({ ...gate, work: byGate.get(gate.id) }));
}

const day = 86400000;
/** @param {number} time */
const utcDay = (time) => Math.floor(time / day);

/**
 * @param {number} due
 * @param {number} days
 */
function deadline(due, days) {
  if (!Number.isFinite(due)) return '';
  if (days === 0) return 'Due today';
  if (days === 1) return 'Due tomorrow';
  const date = new Date(due).toLocaleDateString('en-GB', {
    day: 'numeric',
    month: 'short',
    timeZone: 'UTC'
  });
  return days < 0 ? 'Overdue · ' + date : 'Due ' + date;
}

const order = { now: 0, unknown: 1, next: 2, later: 3 };

/**
 * @param {number} priority
 * @param {number} days
 * @returns {keyof typeof order}
 */
function groupFor(priority, days) {
  if (priority <= 1 || days <= 1) return 'now';
  if (!Number.isFinite(priority)) return 'unknown';
  if (priority === 2 || days <= 7) return 'next';
  return 'later';
}

/**
 * A gate defaults to P2 even when the blocked task is P1 or P4. Use the
 * work's priority, preserving an explicit urgent gate and either deadline.
 * Compare calendar dates in UTC, like the rest of the owner page.
 *
 * @param {OpenGate} gate
 * @param {z.infer<typeof task>|undefined} item
 * @param {number} today
 */
function urgency(gate, item, today) {
  const priority = Math.min(
    item?.priority ?? Infinity,
    gate.priority !== undefined && gate.priority < 2 ? gate.priority : Infinity
  );
  const due = Math.min(
    ...[gate.due_at, item?.due_at].flatMap((d) => (d ? [Date.parse(d)] : []))
  );
  const days = utcDay(due) - today;
  const level = ['Critical', 'High priority'][priority];
  const reason = [level, deadline(due, days)].filter(Boolean).join(' · ');
  return {
    gate,
    group: groupFor(priority, days),
    priority,
    due,
    reason,
    title: item?.title
  };
}

/** @typedef {ReturnType<typeof urgency>} Request */

/**
 * @param {Request} a
 * @param {Request} b
 */
function compare(a, b) {
  return (
    order[a.group] - order[b.group] ||
    Number(b.priority === 0) - Number(a.priority === 0) ||
    a.due - b.due ||
    a.priority - b.priority ||
    0
  );
}

/**
 * Each question appears once, with the most pressing task it blocks.
 * Preserve the core's order among equals.
 *
 * @param {OpenGate[]} questions
 * @param {number} [now]
 */
export function prioritise(questions, now = Date.now()) {
  const today = utcDay(now);
  /** @type {Record<Request['group'],Request[]>} */
  const groups = { now: [], unknown: [], next: [], later: [] };
  for (const gate of questions) {
    const rows = gate.work?.length ? gate.work : [undefined];
    const candidates = rows.map((item) => urgency(gate, item, today));
    const first = candidates.sort(compare)[0];
    groups[first.group].push(first);
  }
  for (const rows of Object.values(groups)) rows.sort(compare);
  return groups;
}

/**
 * Two answers to one gate can race. Hold a process-independent SQLite write
 * lock across the fresh read and all writes to waiting beads.
 * Closing the connection (including on process exit) releases it.
 *
 * @param {string} directory
 * @param {()=>Promise<boolean>} apply
 */
export async function withGateLock(directory, apply) {
  const { DatabaseSync } = await import('node:sqlite');
  const db = new DatabaseSync(join(directory, 'gate-resolution.sqlite'));
  try {
    try {
      db.exec('BEGIN IMMEDIATE');
    } catch (error) {
      if (/** @type {{errcode?:number}} */ (error).errcode === 5) return false;
      throw error;
    }
    return await apply();
  } finally {
    db.close();
  }
}
