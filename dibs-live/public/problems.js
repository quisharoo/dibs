// What the life ring, the failures list and a failure's card say. All of them
// count problems, not tasks: several tasks can report one failing workflow.
import { checksStopped } from './status.js';

// From careOf() in failures.mjs, the best news first. A problem is as far along
// as its furthest task.
const ORDER = [
  'you',
  'agent',
  'tried',
  'waiting',
  'merging',
  'later',
  'check',
  'lapsed',
  'gaveup',
  'blocked',
  'parked',
  'nobody'
];
const rank = (b) => {
  const at = ORDER.indexOf(b.care);
  return at < 0 ? ORDER.length : at;
};
const FIXING = ['agent', 'tried'];
// ops-sync moves these on, so they only do so while it runs.
const RECHECKED = ['waiting', 'merging'];
const idle = (p) => rank(p) > ORDER.indexOf('later');

export function crew(who) {
  const [host, agent] = (who || '').split('/');
  const name =
    { codex: 'Codex', claude: 'Claude', dispatch: 'Dispatch' }[agent] || agent;
  return [name, host].filter(Boolean).join(' · ') || 'Claimed in Dibs';
}

/** Group failing tasks by the problem the server found in their reference. */
export function problemsOf(tasks) {
  const groups = Map.groupBy(tasks, (b) => b.problem ?? b.id);
  const problems = [...groups].map(([key, members]) => {
    members.sort((a, b) => rank(a) - rank(b) || b.created - a.created);
    const [lead] = members;
    const jobs = [...new Set(members.map((b) => b.fault?.job).filter(Boolean))];
    const told = members.find((b) => b.fault?.job) ?? lead;
    return {
      key,
      tasks: members,
      care: lead.care,
      who: lead.who,
      ask: lead.asks[0],
      fix: lead.fix,
      until: lead.until,
      created: Math.max(...members.map((b) => b.created)),
      title: lead.fault?.title ?? lead.title,
      what:
        jobs.length > 1
          ? `The ${jobs.slice(0, -1).join(', ')} and ${jobs.at(-1)} jobs failed.`
          : told.fault
            ? (told.fault.what ?? 'No cause is recorded.')
            : 'The details could not be read yet.'
    };
  });
  // Yours first, then the ones nobody has, then the newest.
  const first = (p) => (p.care === 'you' ? 0 : idle(p) ? 1 : 2);
  return problems.sort((a, b) => first(a) - first(b) || b.created - a.created);
}

/** @returns {'offline'|'stopped'|'unrecorded'|'live'} Whether ops-sync is known to run. */
const checking = ({ fresh, checks }, now) =>
  !fresh
    ? 'offline'
    : !checks
      ? 'unrecorded'
      : checksStopped(checks, now)
        ? 'stopped'
        : 'live';

const date = (ms) =>
  new Date(ms).toLocaleDateString('en-GB', {
    day: 'numeric',
    month: 'long',
    timeZone: 'UTC'
  });

/** What happens next to one problem, from what its tasks record. */
export function nextFor(problem, state, now = Date.now()) {
  const { care, key, who, ask, fix, until } = problem;
  const live = checking(state, now) === 'live';
  const text = {
    you: () => `it waits for you: “${ask?.headline?.replace(/\.$/, '')}”.`,
    agent: () => `an agent is on it (${crew(who)}).`,
    tried: () => 'an agent tries it again.',
    waiting: () =>
      !live
        ? 'it is checked again once the failure checks run.'
        : key.startsWith('workflow:')
          ? 'the next run shows whether it is fixed.'
          : key.startsWith('pr:')
            ? 'the hub checks the pull request again.'
            : 'the hub checks it again.',
    merging: () =>
      `PR ${fix?.replaceAll(',', ' and PR ')} ${fix?.includes(',') ? 'have' : 'has'} to merge.`,
    later: () => `it returns to the queue on ${date(until)}.`,
    check: () => 'the fix is merged. An agent has to check it live.',
    lapsed: () => 'its agent went quiet. Another has to take it.',
    gaveup: () => 'agents tried and stopped. One has to take it again.',
    blocked: () => 'it is blocked, and no agent has it.',
    parked: () => 'it is set aside, and no agent has it.'
  }[care];
  return 'Next: ' + (text ? text() : 'an agent has to take it.');
}

const plural = (n, one, many = one + 's') => `${n} ${n === 1 ? one : many}`;
const capital = (s) => s[0].toUpperCase() + s.slice(1);

/**
 * The two lines beside the life ring, or null when nothing is failing. "Agents
 * are fixing" covers only what an agent has or what comes back to one by itself.
 *
 * @param {{care:string}[]} problems
 * @param {{fresh:boolean, checks:number|null|undefined}} state
 */
export function ringText(problems, state, now = Date.now()) {
  const n = problems.length;
  if (!n) return null;
  const all = plural(n, 'problem');
  const count = (test) => problems.filter(test).length;
  const you = count((p) => p.care === 'you');
  const yours = plural(you, 'needs you', 'need you');
  const checks = checking(state, now);
  if (checks === 'offline')
    return {
      main: all + ' at the last update',
      small: you ? plural(you, 'needed you', 'needed you') : 'Dibs is offline'
    };
  if (checks === 'stopped')
    return {
      main: all + ' at the last check',
      small: (you ? yours + ' · checks' : 'Checks') + ' have stopped'
    };
  const alone = count(idle);
  const later = count((p) => p.care === 'later');
  const fixing = count(
    (p) =>
      FIXING.includes(p.care) ||
      (checks === 'live' && RECHECKED.includes(p.care))
  );
  return {
    main: alone
      ? n === 1
        ? '1 problem needs an agent'
        : `${all} · ${plural(alone, 'needs an agent', 'need an agent')}`
      : !fixing || fixing + later < n
        ? all
        : `Agents are fixing ${later ? fixing + ' of ' : ''}${all}`,
    small: you
      ? yours
      : capital(
          (later ? later + ' postponed · ' : '') + 'nothing for you to do'
        )
  };
}

/** The sentence above the list, which promises only what holds for every entry. */
export function leadText(problems, state, now = Date.now()) {
  const checks = checking(state, now);
  if (!problems.length) return 'Nothing is listed as failing.';
  if (checks === 'offline')
    return 'Dibs is offline. This is the last known state.';
  if (checks === 'stopped')
    return 'The failure checks have stopped, so this can be out of date.';
  const alone = problems.filter(idle).length;
  const unsure =
    checks !== 'live' && problems.some((p) => RECHECKED.includes(p.care));
  return (
    (alone
      ? `${alone} of ${problems.length} ${alone === 1 ? 'needs' : 'need'} an agent. `
      : unsure
        ? ''
        : 'Agents handle these. ') +
    'Anything that needs you is also under “Needs you”.'
  );
}
