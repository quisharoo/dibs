// Which open tasks report a failure, and what each one says went wrong.
// ops-sync and the other hub jobs file these tasks and close them on recovery.
// Harbour only reads them, so it never polls CI or a monitor itself.

/** The part of external_ref before the first colon, for each job that reports a failure. */
export const FAILURE_SOURCES = [
  'github',
  'sentry',
  'betterstack',
  'testflight',
  'vps-health',
  'beads-hub',
  'signal'
];
/** ops-sync files these too, but nothing has failed. */
export const NOT_FAILURES = ['user-feedback'];

/**
 * @param {{status?:string, external_ref?:string|null}} issue
 * @param {string} [extra] - Comma-separated sources from HARBOUR_FAILURES.
 */
export function isFailure({ status, external_ref: ref }, extra = '') {
  if (status === 'closed' || !ref?.includes(':')) return false;
  // Leftover commits on a merged branch: work to land, not a failure.
  if (/^github:[^:]+:unlanded:/.test(ref)) return false;
  const source = ref.split(':', 1)[0];
  return [...FAILURE_SOURCES, ...extra.split(',').map((s) => s.trim())]
    .filter(Boolean)
    .includes(source);
}

/**
 * Who has it, or how far it got. A lapsed claim counts as nobody. Whether dispatch
 * will take a task is decided in ops/dispatch.py with that machine's settings, so
 * this reads only what dispatch recorded and never guesses what it does next.
 *
 * @param {{labels?:string[], metadata?:Record<string, unknown>}} issue
 * @param {{asks:unknown[], held:boolean, blocked?:boolean}} state
 * @returns {'you'|'agent'|'waiting'|'blocked'|'gaveup'|'parked'|'tried'|'nobody'}
 */
export function careOf(
  { labels = [], metadata },
  { asks, held, blocked = false }
) {
  if (asks.length) return 'you';
  if (held) return 'agent';
  const meta = metadata ?? {};
  // live_check: the fix merged and only a check on the host is left.
  if (labels.includes('parked') || meta.live_check) return 'waiting';
  if (blocked) return 'blocked';
  const tried =
    Number(meta.dispatch_attempts) > 0 ||
    Number(meta.dispatch_cycles) > 0 ||
    Boolean(meta.host_parked_by);
  // The skip note outlives the label that caused it, so check both.
  const skip = String(meta.dispatch_skip ?? '').match(
    /^specialist (label|source) (\S+)$/
  );
  const parked =
    labels.includes('needs:host') ||
    (skip && (skip[1] === 'source' || labels.includes(skip[2])));
  if (parked) return tried ? 'gaveup' : 'parked';
  return tried ? 'tried' : 'nobody';
}

const trim = (s, n = 200) => {
  const text = s.replace(/\s+/g, ' ').trim();
  return text.length > n ? text.slice(0, n).replace(/\s+\S*$/, '') + '…' : text;
};
const isLink = (s) => /^https:\/\/\S+$/.test(s);
// GitHub often reports only this, which says nothing about the cause.
const bare = (s) => /\bexit code \d+\.?$/i.test(s);

/** The most useful line of the evidence ops-sync quoted. */
function cause(quoted) {
  const fields = quoted.map((line) => {
    const at = line.indexOf(': ');
    return { name: line.slice(2, at), value: line.slice(at + 2) };
  });
  const named = (pattern) => fields.filter((f) => pattern.test(f.name));
  return (
    named(/error \d+$/).find((f) => !bare(f.value)) ??
    named(/^Codex finding 1$/)[0] ??
    named(/^checks$/)[0] ??
    named(/log \d+$/).at(-1) ??
    named(/error \d+$/)[0]
  )?.value;
}

/**
 * What failed, why, and where to look. The link never comes from quoted text,
 * which anyone able to crash a monitored app can write.
 *
 * @param {{external_ref?:string|null, description?:string, notes?:string}} task
 */
export function failure({ external_ref: ref, description, notes }) {
  const text = `${description ?? ''}\n${notes ?? ''}`;
  const reports = text.split(/^\[ops-sync [a-f0-9]{16} \w+\]$/m);
  const lines = (reports.length > 1 ? reports.at(-1) : (description ?? ''))
    .trim()
    .split(/\r?\n/)
    .map((l) => l.trim());
  const start = lines.findIndex((l) => l.startsWith('Text reported by '));
  const facts = (start < 0 ? lines : lines.slice(0, start)).filter(Boolean);
  const quoted = [];
  if (start >= 0)
    for (const line of lines.slice(start + 1)) {
      // A stuck PR quotes its title, then its checks.
      if (line.startsWith('Text reported by ')) continue;
      if (!line.startsWith('> ')) break;
      quoted.push(line);
    }
  const job = facts
    .map((l) =>
      l.match(
        /^(.+?): \w+\. Step: (.+)\. (https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/actions\/runs\/\d+\/job\/\d+)$/
      )
    )
    .find(Boolean);
  const blocked = facts
    .map((l) => l.match(/ Blocked by: (.+)\.$/)?.[1])
    .find(Boolean);
  const listed = facts
    .filter((l) => l.startsWith('> '))
    .map((l) => l.slice(2))
    .join('. ');
  const plain = facts.find((l) => !isLink(l) && !/^main at \S+, run /.test(l));
  const reason = job
    ? job[1] +
      ' failed' +
      (job[2] === 'unavailable' ? '.' : ' at “' + job[2] + '”.')
    : blocked
      ? blocked[0].toUpperCase() + blocked.slice(1) + '.'
      : listed || plain;
  const first = isLink(facts[0] ?? '') ? facts[0] : null;
  const error = cause(quoted);
  const pull = /^github:[^:]+:pr:/.test(ref ?? '');
  const link =
    job?.[3] ??
    (pull && first && /checks failed/.test(blocked ?? '')
      ? first + '/checks'
      : first);
  return {
    reason: reason ? trim(reason) : null,
    error: error ? trim(error) : null,
    link,
    linkLabel: job
      ? 'Open failed job'
      : pull
        ? 'Open PR'
        : ({
            sentry: 'Open in Sentry',
            betterstack: 'Open incident'
          }[ref?.split(':', 1)[0]] ?? 'Open source')
  };
}
