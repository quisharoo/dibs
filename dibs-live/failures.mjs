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
 * One workflow in one repo is one problem, and so is one PR, however many tasks
 * report it. Only the recorded reference decides, never similar wording, so
 * anything else stays separate.
 *
 * @param {{id:string, external_ref?:string|null}} issue
 */
export function problemOf({ id, external_ref: ref }) {
  const [, repo, pr, workflow] =
    ref?.match(
      /^github:([^:]+):(?:pr:(\d+)|([^:]+):[^:]+)(?::recurrence:|$)/
    ) ?? [];
  if (pr) return `pr:${repo}:${pr}`;
  const red = ref?.match(/^signal:red:([^:]+):([^:]+)$/);
  if (red) return `workflow:${red[1]}:${red[2]}`;
  return workflow && workflow !== 'pr' ? `workflow:${repo}:${workflow}` : id;
}

/**
 * Who has it, or how far it got. Whether dispatch will take a new task is decided
 * in ops/dispatch.py with that machine's settings, so this reads only what was
 * recorded and never guesses.
 *
 * - `tried`: dispatch took it, then left it open, which is how it asks for another try.
 * - `waiting`: parked until its source changes, which ops-sync checks.
 * - `merging`: parked until the PR in its metadata merges, which ops-sync checks.
 * - `later`: put off until a recorded date, when the hub returns it to the queue.
 * - `check`: merged, with a live check left that neither of them runs.
 * - `lapsed`: claimed, but the claim ran out.
 *
 * @param {{status?:string, labels?:string[], metadata?:Record<string, unknown>, defer_until?:string|null}} issue
 * @param {{asks:unknown[], held:boolean, blocked?:boolean}} state
 * @param {number} [now]
 * @returns {'you'|'agent'|'later'|'check'|'waiting'|'merging'|'blocked'|'lapsed'|'gaveup'|'parked'|'tried'|'nobody'}
 */
export function careOf(
  { status, labels = [], metadata, defer_until: until },
  { asks, held, blocked = false },
  now = Date.now()
) {
  if (asks.length) return 'you';
  if (held) return 'agent';
  if (until && Date.parse(until) > now) return 'later';
  const meta = metadata ?? {};
  if (meta.live_check) return 'check';
  if (labels.includes('parked')) return fixOf(meta) ? 'merging' : 'waiting';
  if (blocked) return 'blocked';
  if (status === 'in_progress') return 'lapsed';
  const tried =
    Number(meta.dispatch_attempts) > 0 ||
    Number(meta.dispatch_cycles) > 0 ||
    Boolean(meta.host_parked_by);
  // The skip note outlives the label that caused it, so check both.
  const skip = String(meta.dispatch_skip ?? '').match(
    /^specialist (label|source) (\S+)$/
  );
  const parked =
    status === 'deferred' ||
    labels.includes('needs:host') ||
    (skip && (skip[1] === 'source' || labels.includes(skip[2])));
  // After a try, any other specialist label also keeps dispatch away.
  const special = labels.some((l) => /^needs:(?!repo$)/.test(l));
  if (parked || (tried && special)) return tried ? 'gaveup' : 'parked';
  return tried ? 'tried' : 'nobody';
}

/** The PRs a parked task waits for, such as "12" or "12,15". */
export function fixOf(metadata) {
  const pr = String(metadata?.pr ?? '');
  return /^\d+(,\d+)*$/.test(pr) ? pr : null;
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

/** The newest report on a task, split into ops-sync's facts and the text it quoted. */
function newest({ description, notes }) {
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
  return { quoted, job, blocked, listed, plain, first: facts[0] ?? '' };
}

/**
 * What failed, why, and where to look. The link never comes from quoted text,
 * which anyone able to crash a monitored app can write.
 *
 * @param {{external_ref?:string|null, description?:string, notes?:string}} task
 */
export function failure({ external_ref: ref, description, notes }) {
  const report = newest({ description, notes });
  const { quoted, job, blocked, listed, plain } = report;
  const reason = job
    ? job[1] +
      ' failed' +
      (job[2] === 'unavailable' ? '.' : ' at “' + job[2] + '”.')
    : blocked
      ? blocked[0].toUpperCase() + blocked.slice(1) + '.'
      : listed || plain;
  const first = isLink(report.first) ? report.first : null;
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

const list = (items) =>
  items.length < 2
    ? (items[0] ?? '')
    : items.slice(0, -1).join(', ') + ' and ' + items.at(-1);
const capital = (s) => s && s[0].toUpperCase() + s.slice(1);

/** ops-sync's reasons for a stuck PR, in plain words. An unknown one stays as written. */
function stuck(reasons) {
  return reasons
    .split('; ')
    .map((reason) => {
      if (reason === 'merge conflict with main')
        return 'It conflicts with main.';
      if (reason === 'changes requested') return 'A review asked for changes.';
      const checks = reason
        .match(/^required checks failed: (.+)$/)?.[1]
        .split(', ');
      if (!checks) return capital(reason) + '.';
      const others = checks.filter((c) => c !== 'codex-review');
      return [
        others.length &&
          `The ${list(others)} check${others.length > 1 ? 's' : ''} failed.`,
        checks.length > others.length && 'The Codex review has not passed.'
      ]
        .filter(Boolean)
        .join(' ');
    })
    .join(' ');
}

/** The host checks in ops-sync's host_health(), in plain words. Any other stays as written. */
const host = (checks) =>
  checks
    .replace(/root disk=(\d+%)/, 'The disk is $1 full')
    .replace('vps-health=stale', 'Its health report is out of date')
    .replace('vps-health=unreadable', 'Its health report could not be read')
    .replace(
      'NAS LAST_SUCCESS=unreadable',
      'The time of the last NAS backup could not be read'
    )
    .replace(
      /NAS LAST_SUCCESS older than 26h \([^)]*\)/,
      'The last NAS backup is over 26 hours old'
    ) + '.';

const day = (stamp) =>
  new Date(stamp).toLocaleDateString('en-GB', {
    day: 'numeric',
    month: 'long',
    timeZone: 'UTC'
  });

/**
 * A plain title and one line on what is failing, from what the task records.
 * `what` is null when it records nothing, and nothing is made up in its place.
 *
 * @param {{title:string, external_ref?:string|null, description?:string, notes?:string}} task
 * @returns {{title:string, what:string|null, job:string|null}}
 */
export function plainly(task) {
  const [source, ...rest] = (task.external_ref ?? '').split(':');
  const { quoted, job, blocked, listed } = newest(task);
  const { reason, error } = failure(task);
  const say = (title, what, name = null) => ({
    title: trim(title, 120),
    what: what ? trim(what) : null,
    job: name
  });
  const [kind, repo, name] = problemOf({ ...task, id: '' }).split(':');
  const project = repo?.split('/').at(-1);
  if (kind === 'pr') {
    const title = quoted
      .find((l) => l.startsWith('> title: '))
      ?.slice(9)
      // "fix(ios): show it (hub-abc12)" names a commit type and a task.
      .replace(/^\w+(\([^)]*\))?!?: /, '')
      .replace(/ \([a-z]+-[a-z0-9.]+\)$/, '');
    return say(
      `${project} PR ${name}` + (title ? ': ' + capital(title) : ''),
      blocked ? stuck(blocked) : reason
    );
  }
  if (kind === 'workflow') {
    const words = name.replace(/[-_]+/g, ' ').replace(/\bci\b/, 'checks');
    const title =
      `${project}’s ${words}` +
      (/(checks|tests|evals)$/.test(words) ? '' : ' workflow');
    if (!job) {
      const since = task.description?.match(
        / has an unresolved failure since (\S+)/
      )?.[1];
      return say(
        title,
        Date.parse(since) ? `Failing since ${day(since)}.` : reason
      );
    }
    // "validate / host-checks" is the job after the workflow that called it.
    const short = job[1].split(' / ').at(-1);
    return say(
      title,
      job[2] === 'unavailable'
        ? `The ${short} job failed. No step was recorded.`
        : `The ${short} job failed at “${job[2]}”.`,
      short
    );
  }
  const sentry =
    source === 'sentry' && task.title.match(/^Sentry (\S+) — (.+)$/);
  if (sentry) {
    const [, events, users] =
      reason?.match(/(\d+) events? and (\d+) users?/) ?? [];
    const count = (n, one) => `${n} ${one}${n === '1' ? '' : 's'}`;
    return say(
      `App error ${sentry[1]}`,
      `“${sentry[2]}”` +
        (events ? `: ${count(events, 'event')}, ${count(users, 'user')}` : '') +
        '.'
    );
  }
  if (source === 'vps-health')
    return say(`Health of the server ${rest[0]}`, listed && host(listed));
  if (source === 'testflight')
    return say(
      `TestFlight build of ${rest[0]}`,
      'Internal testers cannot install it.'
    );
  return say(task.title, error ?? reason);
}
