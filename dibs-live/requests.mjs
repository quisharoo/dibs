// What each open request asks the owner to do. The hub checks and owns the
// format (hub/human-gate.js). Older and plain-text requests exist, so this reads
// what it can for display and leaves out the rest. The title is the hub's own.

const line = (v) => (typeof v === 'string' && v.trim() ? v.trim() : null);
const lines = (v) => (Array.isArray(v) ? v.map(line).filter(Boolean) : []);

/** The reason as an object, or null when it is plain text or malformed. */
function fields(description) {
  const text = typeof description === 'string' ? description : '';
  const at = text.indexOf('Reason: ');
  try {
    const value = JSON.parse(at < 0 ? text : text.slice(at + 8));
    return value && typeof value === 'object' && !Array.isArray(value)
      ? value
      : null;
  } catch {
    return null;
  }
}

const DAY = 86400_000;
const dayOf = (ms) => Math.floor(ms / DAY); // in UTC, as due dates are recorded

/**
 * Most urgent first: overdue or due within a week by date, then by priority, then
 * the longest wait. A request takes the earliest date and highest priority among
 * itself and the open tasks it blocks. Every gate starts at P2, so its own
 * priority counts only when someone raised it, as on the owner page (hub/gates.js).
 *
 * @template {{id:string, blocks?:string}} T
 * @param {T[]} items
 * @param {Map<string, {status?:string, priority?:number, due_at?:string, created_at?:string, dependencies?:{depends_on_id:string, type:string}[]}>} issues
 * @param {number} [now]
 * @returns {(T & {due:string|null})[]}
 */
export function byUrgency(items, issues, now = Date.now()) {
  const blocked = new Map(items.map((i) => [i.id, new Set([i.blocks])]));
  for (const [id, issue] of issues)
    for (const { type, depends_on_id: gate } of issue.dependencies ?? [])
      if (type === 'blocks') blocked.get(gate)?.add(id);
  const today = dayOf(now);
  return items
    .map((item) => {
      const gate = issues.get(item.id);
      const work = [...blocked.get(item.id)]
        .map((id) => issues.get(id))
        .filter((issue) => issue && issue.status !== 'closed');
      const dates = [gate, ...work]
        .map((issue) => Date.parse(issue?.due_at))
        .filter(Number.isFinite);
      const levels = [gate?.priority < 2 ? gate : null, ...work]
        .map((issue) => issue?.priority)
        .filter(Number.isFinite);
      const due = Math.min(...dates);
      const days = dayOf(due) - today;
      return {
        item: { ...item, due: dueText(due, days) },
        soon: days <= 7 ? due : Infinity,
        priority: levels.length ? Math.min(...levels) : (gate?.priority ?? 5),
        since: Date.parse(gate?.created_at) || Infinity
      };
    })
    .sort(
      (a, b) =>
        order(a.soon, b.soon) ||
        a.priority - b.priority ||
        order(a.since, b.since) ||
        order(a.item.id, b.item.id)
    )
    .map(({ item }) => item);
}

const order = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

function dueText(due, days) {
  if (!Number.isFinite(due)) return null;
  if (days < 0) return 'Overdue';
  if (days === 0) return 'Due today';
  return (
    'Due ' +
    new Date(due).toLocaleDateString('en-GB', {
      day: 'numeric',
      month: 'long',
      timeZone: 'UTC'
    })
  );
}

/**
 * @param {{id:string, headline:string, due?:string|null}} item - From the hub's activity inbox.
 * @param {{description?:unknown}} [gate] - Absent until the gates are read.
 * @param {string} [work] - Title of the task that waits on the answer.
 */
export function request({ id, headline, due = null }, gate, work) {
  const ask = fields(gate?.description) ?? {};
  const decision = line(ask.question) !== null;
  return {
    id,
    title: line(headline) ?? 'A decision is waiting.',
    kind: decision ? 'decision' : line(ask.what) ? 'task' : null,
    work: line(work),
    when: line(ask.when_where),
    due,
    why: line(ask.why),
    steps: lines(decision ? ask.you_do : ask.steps),
    done: line(ask.done_when),
    options: (Array.isArray(ask.options) ? ask.options : [])
      .filter((o) => line(o?.label))
      .map((o) => ({
        label: line(o.label),
        outcome: line(o.outcome),
        recommended: o.recommended === true
      }))
  };
}
