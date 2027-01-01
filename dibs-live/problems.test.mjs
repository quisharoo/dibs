import assert from 'node:assert/strict';
import { test } from 'node:test';
import { leadText, nextFor, problemsOf, ringText } from './public/problems.js';

const now = Date.parse('2026-01-01T12:00:00Z');
const live = { fresh: true, checks: now - 60_000 };
const stopped = { fresh: true, checks: now - 90 * 60_000 };
const offline = { fresh: false, checks: now - 60_000 };
const unrecorded = { fresh: true, checks: null };
let n = 0;
const task = (care, more) => ({
  id: 'hub-' + ++n,
  title: 'Raw',
  care,
  asks: care === 'you' ? [{ id: 'g', headline: 'Sign in' }] : [],
  who: 'pro/claude/1',
  created: n,
  fault: { title: 'Plain', what: 'It broke.', job: null },
  ...more
});
const of = (...cares) => problemsOf(cares.map((care) => task(care)));
const ring = (problems, state = live) => {
  const text = ringText(problems, state, now);
  return text && [text.main, text.small];
};
const none = 'Nothing for you to do';

test('the ring says agents are fixing only what one has or what comes back to one', () => {
  assert.equal(ring([]), null);
  assert.deepEqual(ring(of('agent')), ['Agents are fixing 1 problem', none]);
  assert.deepEqual(ring(of('agent', 'tried', 'waiting', 'merging')), [
    'Agents are fixing 4 problems',
    none
  ]);
  assert.deepEqual(ring(of('agent', 'waiting', 'later')), [
    'Agents are fixing 2 of 3 problems',
    '1 postponed · nothing for you to do'
  ]);
  assert.deepEqual(ring(of('later')), [
    '1 problem',
    '1 postponed · nothing for you to do'
  ]);
});
test('the ring counts the problems no agent has', () => {
  for (const care of [
    'check',
    'lapsed',
    'gaveup',
    'blocked',
    'parked',
    'nobody',
    'new'
  ])
    assert.deepEqual(ring(of(care, 'agent', 'waiting')), [
      '3 problems · 1 needs an agent',
      none
    ]);
  assert.deepEqual(ring(of('nobody', 'gaveup', 'agent')), [
    '3 problems · 2 need an agent',
    none
  ]);
  assert.deepEqual(ring(of('nobody')), ['1 problem needs an agent', none]);
});
test('the ring never says there is nothing to do while one needs you', () => {
  assert.deepEqual(ring(of('you')), ['1 problem', '1 needs you']);
  assert.deepEqual(ring(of('you', 'you', 'agent', 'nobody')), [
    '4 problems · 1 needs an agent',
    '2 need you'
  ]);
  for (const state of [live, stopped, offline, unrecorded])
    assert.ok(!/nothing/i.test(ring(of('you', 'agent'), state)[1]));
});
test('offline or with the checks stopped it claims nothing about now', () => {
  const problems = of('agent', 'waiting');
  assert.deepEqual(ring(problems, offline), [
    '2 problems at the last update',
    'Dibs is offline'
  ]);
  assert.deepEqual(ring(problems, stopped), [
    '2 problems at the last check',
    'Checks have stopped'
  ]);
  assert.deepEqual(ring(of('you'), offline), [
    '1 problem at the last update',
    '1 needed you'
  ]);
  assert.deepEqual(ring(of('you'), stopped), [
    '1 problem at the last check',
    '1 needs you · checks have stopped'
  ]);
  // Without a record, only ops-sync's own rechecks are in doubt.
  assert.deepEqual(ring(problems, unrecorded), ['2 problems', none]);
  assert.equal(ring(of('agent'), unrecorded)[0], 'Agents are fixing 1 problem');
});
test('tasks with one reference are one problem, and all stay reachable', () => {
  const job = (name) => ({
    title: 'Nightly',
    what: `The ${name} job failed.`,
    job: name
  });
  const tasks = [
    task('blocked', { problem: 'workflow:o/app:n', fault: job('lint') }),
    task('agent', { problem: 'workflow:o/app:n', fault: job('test') }),
    task('nobody', { title: 'Raw', problem: null }),
    task('nobody', { title: 'Raw', problem: null })
  ];
  const problems = problemsOf(tasks);
  assert.equal(problems.length, 3, 'the same wording does not group');
  const nightly = problems.at(-1);
  assert.equal(nightly.care, 'agent');
  assert.equal(nightly.what, 'The test and lint jobs failed.');
  assert.deepEqual(
    problems.flatMap((p) => p.tasks.map((b) => b.id)).sort(),
    tasks.map((b) => b.id).sort()
  );
  assert.equal(ring(problems)[0], '3 problems · 2 need an agent');
  // One that needs you makes the whole problem yours, and puts it first.
  const yours = problemsOf([
    ...tasks,
    task('you', { problem: 'workflow:o/app:n', fault: null })
  ]);
  assert.equal(yours[0].care, 'you');
  assert.equal(yours.length, 3);
});
test('a problem without a recorded or a read cause says so', () => {
  const what = (fault) => problemsOf([task('agent', { fault })])[0].what;
  assert.equal(
    what({ title: 'Plain', what: null, job: null }),
    'No cause is recorded.'
  );
  assert.equal(what(null), 'The details could not be read yet.');
});
test('each state says what happens next', () => {
  const next = (care, more, state = live) =>
    nextFor(problemsOf([task(care, more)])[0], state, now);
  const until = Date.parse('2026-01-08T00:00:00Z');
  for (const [care, text, more] of [
    ['you', 'it waits for you: “Sign in”.'],
    ['agent', 'an agent is on it (Claude · pro).'],
    ['tried', 'an agent tries it again.'],
    ['waiting', 'the hub checks it again.'],
    [
      'waiting',
      'the next run shows whether it is fixed.',
      { problem: 'workflow:o/app:n' }
    ],
    [
      'waiting',
      'the hub checks the pull request again.',
      { problem: 'pr:o/app:7' }
    ],
    ['merging', 'PR 12 and PR 15 have to merge.', { fix: '12,15' }],
    ['later', 'it returns to the queue on 8 January.', { until }],
    ['check', 'the fix is merged. An agent has to check it live.'],
    ['lapsed', 'its agent went quiet. Another has to take it.'],
    ['gaveup', 'agents tried and stopped. One has to take it again.'],
    ['blocked', 'it is blocked, and no agent has it.'],
    ['parked', 'it is set aside, and no agent has it.'],
    ['nobody', 'an agent has to take it.']
  ])
    assert.equal(next(care, more), 'Next: ' + text);
  for (const state of [stopped, offline, unrecorded])
    assert.equal(
      next('waiting', {}, state),
      'Next: it is checked again once the failure checks run.'
    );
});
test('the list promises that agents handle these only when they do', () => {
  const lead = (cares, state = live) => leadText(of(...cares), state, now);
  const also = 'Anything that needs you is also under “Needs you”.';
  assert.equal(lead(['agent', 'waiting']), 'Agents handle these. ' + also);
  assert.equal(
    lead(['agent', 'nobody', 'gaveup']),
    '2 of 3 need an agent. ' + also
  );
  assert.equal(lead(['waiting'], unrecorded), also);
  for (const state of [stopped, offline])
    assert.ok(!lead(['agent'], state).includes('Agents handle'));
});
