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

/**
 * @param {{id:string, headline:string}} item - From the hub's activity inbox.
 * @param {{description?:unknown}} [gate] - Absent until the gates are read.
 * @param {string} [work] - Title of the task that waits on the answer.
 */
export function request({ id, headline }, gate, work) {
  const ask = fields(gate?.description) ?? {};
  const decision = line(ask.question) !== null;
  return {
    id,
    title: line(headline) ?? 'A decision is waiting.',
    kind: decision ? 'decision' : line(ask.what) ? 'task' : null,
    work: line(work),
    when: line(ask.when_where),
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
