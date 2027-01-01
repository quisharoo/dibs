import assert from 'node:assert/strict';
import { test } from 'node:test';
import { allowed, privateEvent, visible } from './harbour.mjs';

const route = {
  host: 'harbour.example.test:4747',
  login: 'owner@example.test'
};
test('the private listener requires both the correct host and Serve owner identity', () => {
  const headers = { host: route.host, 'tailscale-user-login': route.login };
  assert.ok(allowed(headers, route));
  for (const other of [
    {},
    { host: route.host },
    { ...headers, host: 'localhost:4747' },
    { ...headers, 'tailscale-user-login': 'other' },
    { ...headers, origin: 'https://elsewhere.test' }
  ])
    assert.equal(allowed(other, route), false);
  assert.equal(allowed({}, {}), false);
});
test('only current work and recent closures are eligible for private detail reads', () => {
  const now = Date.now();
  assert.ok(visible({ lane: 'working', lease: now + 60_000 }));
  assert.ok(visible({ lane: 'done', closed: now - 1000 }));
  for (const item of [
    { lane: 'working', expired: true, lease: now + 1e5 },
    { lane: 'working', lease: now - 10 },
    { lane: 'done', closed: now - 86400001 },
    { lane: 'you' },
    { lane: 'open' },
    undefined
  ])
    assert.ok(!visible(item));
});
test('a hidden task is removed from the phone and never contributes its content', () => {
  const open = { id: 'a', lane: 'open', title: 'private' };
  const closed = {
    id: 'b',
    lane: 'done',
    closed: Date.now(),
    title: 'visible',
    labels: ['private'],
    asks: []
  };
  const result = privateEvent('snapshot', {
    beads: [open, closed],
    requests: []
  });
  assert.deepEqual(
    result.beads.map((b) => b.title),
    ['visible']
  );
  assert.ok(!JSON.stringify(result).includes('private'));
  const delta = privateEvent('delta', { changed: [open], gone: ['c'] });
  assert.deepEqual(delta.changed, []);
  assert.ok(delta.gone.includes('a'));
});
test('a request carries only what the owner needs to act on it', () => {
  const asked = {
    id: 'g',
    title: 'Sign in',
    kind: 'task',
    work: 'Set up the app',
    when: 'Laptop',
    due: 'Due 8 January',
    why: null,
    steps: ['Open it.'],
    done: 'You are in.',
    options: [{ label: 'Yes', outcome: 'Done', recommended: true }]
  };
  const raw = {
    ...asked,
    description: 'private',
    created_by: 'private',
    options: [{ ...asked.options[0], close: 'private' }]
  };
  assert.deepEqual(privateEvent('requests', [raw]), [asked]);
  assert.deepEqual(
    privateEvent('snapshot', { beads: [], requests: [raw] }).requests,
    [asked]
  );
});
test('a failure carries its plain words and none of the text behind them', () => {
  const fault = { title: 'Nightly', what: 'It broke.', job: 'test' };
  const bead = {
    id: 'a',
    lane: 'open',
    failing: true,
    asks: [],
    problem: 'workflow:o/app:nightly',
    fault: { ...fault, log: 'private' },
    fix: '12',
    until: 5,
    metadata: { secret: 'private' },
    external_ref: 'private'
  };
  const [sent] = privateEvent('delta', { changed: [bead], gone: [] }).changed;
  assert.deepEqual(sent.fault, fault);
  assert.deepEqual(
    [sent.problem, sent.fix, sent.until],
    [bead.problem, '12', 5]
  );
  assert.ok(!JSON.stringify(sent).includes('private'));
});
