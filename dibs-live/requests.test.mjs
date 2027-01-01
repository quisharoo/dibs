import assert from 'node:assert/strict';
import { test } from 'node:test';
import { prioritise } from '../hub/gates.js';
import { EXAMPLES, parseGate } from '../hub/human-gate.js';
import { byUrgency, request } from './requests.mjs';

const item = { id: 'hub-1', headline: 'Title from the hub' };
const gate = (reason) => ({
  description:
    'Ad-hoc gate blocking hub-2\n\nReason: ' +
    (typeof reason === 'string' ? reason : JSON.stringify(reason))
});

test('every format the hub accepts shows its steps, time and choices (principle 5)', () => {
  for (const example of EXAMPLES)
    assert.ok(parseGate(gate(example).description).data);
  const [decision, task] = EXAMPLES.map((e) => request(item, gate(e), 'Work'));
  assert.equal(task.kind, 'task');
  assert.equal(task.work, 'Work');
  assert.equal(task.when, 'Laptop, about 2 minutes');
  assert.deepEqual(task.steps, ['Open Settings → Account → Sign in.']);
  assert.equal(task.done, 'Your name appears in Settings.');
  assert.equal(decision.kind, 'decision');
  assert.equal(decision.why, 'Access ends on Friday.');
  assert.deepEqual(decision.steps, []);
  assert.deepEqual(
    decision.options.map((o) => [o.label, o.recommended]),
    [
      ['Cancel', true],
      ['Renew', false]
    ]
  );
  const steps = { ...EXAMPLES[0], you_do: ['Open Linear.'] };
  assert.deepEqual(request(item, gate(steps)).steps, ['Open Linear.']);
});

test('a plain, malformed or unread reason still shows the request', () => {
  for (const g of [
    undefined,
    {},
    { description: null },
    gate('Please look at this.'),
    gate('{"kind":"task","steps":["cut off'),
    gate('[1]'),
    gate('null'),
    gate({ what: 7, when_where: {}, steps: 'one', options: [null, 3, {}] })
  ]) {
    const got = request(item, g);
    assert.equal(got.title, item.headline);
    assert.equal(got.when, null);
    assert.deepEqual(got.steps, []);
    assert.deepEqual(got.options, []);
  }
  assert.equal(request({ id: 'x' }).title, 'A decision is waiting.');
});

const now = Date.parse('2026-01-01T22:00:00Z');
/** Sort requests, each given as its own row and the tasks that it blocks. */
function sorted(requests) {
  const issues = new Map();
  const items = Object.entries(requests).map(([id, { work = [], ...own }]) => {
    issues.set(id, { priority: 2, created_at: '2025-12-20T00:00:00Z', ...own });
    work.forEach((task, i) =>
      issues.set(`${id}-work${i}`, {
        status: 'open',
        dependencies: [{ depends_on_id: id, type: 'blocks' }],
        ...task
      })
    );
    return {
      id,
      headline: id,
      blocks: work.length ? id + '-work0' : undefined
    };
  });
  return byUrgency(items.reverse(), issues, now);
}
const ids = (requests) => sorted(requests).map((i) => i.id);

test('Harbour and the owner page put critical work ahead of a deadline this week', () => {
  const requests = {
    critical: { work: [{ priority: 0 }] },
    week: { work: [{ priority: 3, due_at: '2026-01-05T00:00:00Z' }] }
  };
  const gates = Object.entries(requests)
    .reverse()
    .map(([id, gate]) => ({
      id,
      priority: 2,
      ...gate
    }));
  const owner = Object.values(prioritise(gates, now))
    .flat()
    .map((r) => r.gate.id);
  assert.deepEqual(owner, ['critical', 'week']);
  assert.deepEqual(ids(requests), owner);
});

test('critical work comes first, then deadlines within each urgency group', () => {
  const due = (day, priority = 4) => ({
    work: [{ due_at: day + 'T00:00:00Z', priority }]
  });
  assert.deepEqual(
    ids({
      urgent: { work: [{ priority: 0 }] },
      week: due('2026-01-08'),
      later: due('2026-01-09'),
      overdue: due('2025-12-31'),
      today: { due_at: '2026-01-01T00:00:00Z' }
    }),
    ['urgent', 'overdue', 'today', 'week', 'later']
  );
});
test('equal priorities and deadlines preserve inbox order', () => {
  const work = (priority, created_at) => ({ created_at, work: [{ priority }] });
  assert.deepEqual(
    ids({
      p3: work(3, '2025-12-01T00:00:00Z'),
      p1old: work(1, '2025-12-17T00:00:00Z'),
      p1new: work(1, '2025-12-29T00:00:00Z'),
      p2b: work(2, '2025-12-20T00:00:00Z'),
      p2a: work(2, '2025-12-20T00:00:00Z')
    }),
    ['p1new', 'p1old', 'p2a', 'p2b', 'p3']
  );
});
test('a request is as urgent as the most urgent open task it blocks', () => {
  assert.deepEqual(
    ids({
      one: { work: [{ priority: 1 }] },
      several: {
        work: [{ priority: 3 }, { priority: 4, due_at: '2026-01-03T00:00:00Z' }]
      },
      raised: { priority: 0, work: [{ priority: 4 }] },
      // Every gate starts at P2, which says nothing about a P3 task.
      usual: { work: [{ priority: 3 }, { priority: 0, status: 'closed' }] },
      plain: { work: [{ priority: 2 }] }
    }),
    ['raised', 'one', 'several', 'plain', 'usual']
  );
});
test('missing data falls through to the next rule and never hides a request', () => {
  assert.deepEqual(
    ids({
      nowork: {},
      baddate: { work: [{ due_at: 'soon', priority: 1 }] },
      nopriority: { work: [{}], created_at: '2025-12-19T00:00:00Z' },
      nostart: { created_at: undefined }
    }),
    ['baddate', 'nostart', 'nopriority', 'nowork']
  );
  const unread = byUrgency([{ id: 'b' }, { id: 'a' }], new Map(), now);
  assert.deepEqual(unread, [
    { id: 'b', due: null },
    { id: 'a', due: null }
  ]);
});
test('a due date keeps its recorded day in every time zone', () => {
  const shown = (due_at) => sorted({ a: { due_at } })[0].due;
  const zone = process.env.TZ;
  try {
    for (const tz of ['America/Los_Angeles', 'Pacific/Auckland', 'UTC']) {
      process.env.TZ = tz;
      assert.equal(shown('2026-01-08T00:00:00Z'), 'Due 8 January');
      assert.equal(shown('2026-01-20T00:00:00Z'), 'Due 20 January');
      assert.equal(shown('2026-01-01T00:00:00Z'), 'Due today');
      assert.equal(shown('2025-12-31T00:00:00Z'), 'Overdue');
    }
  } finally {
    if (zone === undefined) delete process.env.TZ;
    else process.env.TZ = zone;
  }
  assert.equal(shown(undefined), null);
  assert.equal(request({ ...item, due: 'Overdue' }).due, 'Overdue');
  assert.equal(request(item).due, null);
});
