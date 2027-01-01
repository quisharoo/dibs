// Shared by the owner page and Harbour, which runs without hub dependencies.
/** @typedef {{priority?:number, due_at?:string, created_at?:string}} Timing */
/** @typedef {Timing & {title?:string}} Work */
/** @typedef {Timing & {id?:string, work?:Work[]}} Question */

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

/** A deadline this many days away, or nearer, outranks any priority. */
const SOON = 7;

const order = { now: 0, unknown: 1, next: 2, later: 3 };

/**
 * @param {number} priority
 * @param {number} days
 * @returns {keyof typeof order}
 */
function groupFor(priority, days) {
  if (priority <= 1 || days <= SOON) return 'now';
  if (!Number.isFinite(priority)) return 'unknown';
  if (priority === 2) return 'next';
  return 'later';
}

/**
 * A gate defaults to P2 even when the blocked task is P1 or P4. Use the
 * work's priority, preserving an explicit urgent gate and either deadline.
 * Compare calendar dates in UTC, like the rest of the owner page.
 *
 * @template {Question} T
 * @param {T} gate
 * @param {Work|undefined} item
 * @param {number} today
 */
function urgency(gate, item, today) {
  const priority = Math.min(
    item?.priority ?? Infinity,
    gate.priority !== undefined && gate.priority < 2 ? gate.priority : Infinity
  );
  const due = Math.min(
    ...[gate.due_at, item?.due_at]
      .map((d) => (d ? Date.parse(d) : Infinity))
      .filter(Number.isFinite)
  );
  const days = utcDay(due) - today;
  const level = ['Critical', 'High priority'][priority];
  const reason = [level, deadline(due, days)].filter(Boolean).join(' · ');
  return {
    gate,
    group: groupFor(priority, days),
    priority,
    due,
    days,
    reason,
    title: item?.title
  };
}

/** @typedef {ReturnType<typeof urgency>} RankedRequest */

/** @param {RankedRequest} request */
const soon = ({ days, due }) => (days <= SOON ? due : Infinity);

/** @param {RankedRequest} request */
const since = ({ gate }) => Date.parse(gate.created_at ?? '') || Infinity;

/**
 * @param {number} a
 * @param {number} b
 */
const ascending = (a, b) => (a === b ? 0 : a < b ? -1 : 1);

/**
 * The owner chose this order: overdue or due within seven days, then priority,
 * then the longest wait. The id keeps ties stable.
 *
 * @param {RankedRequest} a
 * @param {RankedRequest} b
 */
function compare(a, b) {
  return (
    order[a.group] - order[b.group] ||
    ascending(soon(a), soon(b)) ||
    ascending(a.priority, b.priority) ||
    ascending(since(a), since(b)) ||
    (a.gate.id ?? '').localeCompare(b.gate.id ?? '')
  );
}

/**
 * Each question appears once, with the most pressing task it blocks.
 *
 * @template {Question} T
 * @param {T[]} questions
 * @param {number} [now]
 */
export function rankRequests(questions, now = Date.now()) {
  const today = utcDay(now);
  return questions
    .map((gate) => {
      const rows = gate.work?.length ? gate.work : [undefined];
      return rows.map((item) => urgency(gate, item, today)).sort(compare)[0];
    })
    .sort(compare);
}
