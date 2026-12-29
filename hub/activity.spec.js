import assert from 'node:assert/strict';
import { test } from 'node:test';
import { activity } from './activity.js';
import { EXAMPLES } from './human-gate.js';

test('one activity read uses the same expiry boundary for every holder and exposes only gate headlines', async () => {
  const now = Date.parse('2026-12-22T19:55:00Z');
  const claims = Array.from({ length: 16 }, (_, i) => ({
    id: 'task-' + i,
    status: 'in_progress',
    assignee: 'agent-' + (i % 9),
    lease_expires_at: new Date(now + (i < 13 ? 1000 : 0)).toISOString(),
    started_at: new Date(now - 7200000).toISOString(),
    heartbeat_at: new Date(now - 1000).toISOString(),
    updated_at: new Date(now - 3600000).toISOString()
  }));
  const gates = Array.from({ length: 8 }, (_, i) => ({
    id: 'gate-' + i,
    status: 'open',
    await_type: 'human',
    title: 'Gate: human',
    description:
      'Ad-hoc gate blocking task-' +
      i +
      '\n\nReason: ' +
      JSON.stringify(EXAMPLES[i < 6 ? 0 : 1])
  }));
  let calls = 0;
  const report = await activity(
    async (path, params) => {
      calls++;
      assert.equal(params.limit, 100);
      assert.equal(params.brief, params.type === 'gate' ? undefined : 'true');
      if (path === '/ready') return { items: [{ id: 'next', status: 'open' }] };
      if (params.type === 'gate')
        return { items: [...gates, { ...gates[0], await_type: 'timer' }] };
      assert.deepEqual(params.status, ['in_progress', 'blocked']);
      return {
        items: [
          ...claims,
          { id: 'unknown', status: 'in_progress' },
          { id: 'paused', status: 'blocked' }
        ]
      };
    },
    true,
    () => now
  );
  assert.equal(calls, 3);
  assert.equal(report.as_of, new Date(now).toISOString());
  assert.deepEqual(report.work.counts, {
    current: 13,
    holders: 9,
    expired: 3,
    unleased: 1,
    blocked: 1
  });
  assert.deepEqual(report.work.holders?.['agent-0'], ['task-0', 'task-9']);
  assert.equal(report.work.current?.[0].started_at, claims[0].started_at);
  assert.equal(report.work.current?.[0].updated_at, claims[0].updated_at);
  assert.equal(report.work.current?.[0].heartbeat_at, claims[0].heartbeat_at);
  assert.deepEqual(
    report.ready.items?.map((i) => i.id),
    ['next']
  );
  assert.equal(report.inbox.count, 8);
  assert.deepEqual(
    report.inbox.items,
    gates.map(({ id }, i) => ({
      id,
      blocks: 'task-' + i,
      kind: i < 6 ? 'decision' : 'task',
      headline: i < 6 ? EXAMPLES[0].question : EXAMPLES[1].what
    }))
  );
});

test('legacy gates retain a useful title or plain reason without displaying malformed JSON', async () => {
  const report = await activity(
    async (_, params) => ({
      items: params.type
        ? [
            { id: 'a', title: 'Confirm schedule', description: '{broken' },
            {
              id: 'b',
              title: 'Gate: human',
              description:
                'Ad-hoc gate blocking task-1\n\nReason: Check the venue'
            },
            { id: 'c', description: '{"incomplete"' }
          ].map((item) => ({ ...item, status: 'open', await_type: 'human' }))
        : []
    }),
    false
  );
  assert.deepEqual(
    report.inbox.items?.map((i) => i.headline),
    ['Confirm schedule', 'Check the venue', 'Review gate details']
  );
  assert.equal(report.inbox.items?.[1].blocks, 'task-1');
});

test('partial reads distinguish unavailable, denied, empty and truncated results', async () => {
  const report = await activity(async (path, params) => {
    assert.equal(path, '/issues');
    if (params.type) throw new Error('private upstream detail');
    return { items: [], has_more: true };
  }, false);
  assert.equal(report.work.truncated, true);
  assert.deepEqual(report.inbox, { unavailable: 'read_failed' });
  assert.deepEqual(report.ready, { unavailable: 'not_granted' });
  const other = await activity(
    async (path, params) =>
      path === '/ready'
        ? {
            items: Array.from({ length: 101 }, (_, i) => ({
              id: String(i),
              status: 'open'
            }))
          }
        : params.type
          ? { items: [] }
          : {
              items: [
                { id: 'a', status: 'in_progress', lease_expires_at: 'invalid' }
              ]
            },
    true
  );
  assert.equal(other.work.unavailable, 'read_failed');
  assert.equal(other.ready.truncated, true);
  assert.equal(other.ready.count, 100);
  assert.equal(other.inbox.count, 0);
});

/** @param {{work?:object,inbox?:object,ready?:object}} pages */
function report({ work, inbox, ready }) {
  return activity(
    async (path, params) =>
      (path === '/ready' ? ready : params.type ? inbox : work) ?? { items: [] },
    true,
    () => 0
  );
}

test('activity keeps task titles readable when the length cap crosses an emoji', async () => {
  const prefix = 't'.repeat(159);
  const items = [{ id: 'one', status: 'blocked', title: prefix + '🌎' }];
  const result = await report({ work: { items }, ready: { items } });
  assert.equal(result.work.blocked?.[0].title, prefix);
  assert.equal(result.ready.items?.[0].title, prefix);
});

test('legacy headlines collapse whitespace before clipping at a character boundary', async () => {
  const prefix = 't'.repeat(157);
  const items = [
    {
      id: 'one',
      status: 'open',
      await_type: 'human',
      description: 'A\n   ' + prefix + '🌎'
    }
  ];
  const result = await report({ inbox: { items } });
  assert.equal(result.inbox.items?.[0].headline, 'A ' + prefix);
});

test('an explicit last page distinguishes an exact fit from a possibly truncated report', async () => {
  const items = Array.from({ length: 100 }, (_, i) => ({
    id: String(i),
    status: 'open'
  }));
  const result = await report({
    work: { items },
    ready: { items, has_more: false }
  });
  assert.equal(result.ready.truncated, false);
  assert.equal(result.work.truncated, true);
});

test('a continuation warns about unseen requests even if the visible gate page is empty', async () => {
  const result = await report({
    inbox: { items: [], has_more: false, next_cursor: 'next' }
  });
  assert.deepEqual(result.inbox, { truncated: true, count: 0, items: [] });
});

test('malformed ready data is isolated from successful work and gate summaries', async () => {
  const result = await report({ ready: { items: [{ id: 'broken' }] } });
  assert.deepEqual(result.ready, { unavailable: 'read_failed' });
  assert.equal(result.inbox.count, 0);
  assert.equal(result.work.counts?.current, 0);
});

test('work excludes gates and unrelated statuses before counting blocked and active tasks', async () => {
  const items = [
    { id: 'a', status: 'blocked', issue_type: 'gate' },
    { id: 'b', status: 'in_progress', issue_type: 'gate' },
    { id: 'c', status: 'closed' }
  ];
  const result = await report({ work: { items } });
  assert.deepEqual(result.work.counts, {
    current: 0,
    expired: 0,
    blocked: 0,
    unleased: 0,
    holders: 0
  });
});

test('an active lease with no assignee counts as work without inventing a holder', async () => {
  const items = [
    {
      id: 'a',
      status: 'in_progress',
      lease_expires_at: '1970-01-01T01:00:01+01:00'
    }
  ];
  const result = await report({ work: { items } });
  assert.equal(result.work.counts?.current, 1);
  assert.deepEqual(result.work.holders, {});
});

test('expired work cannot inflate an active holder’s assignment list', async () => {
  const row = { status: 'in_progress', assignee: 'agent' };
  const items = [
    { ...row, id: 'a', lease_expires_at: '1970-01-01T00:00:01Z' },
    { ...row, id: 'b', lease_expires_at: '1969-12-31T23:59:59Z' },
    { ...row, id: 'c', lease_expires_at: null }
  ];
  const result = await report({ work: { items } });
  assert.deepEqual(result.work.holders, { agent: ['a'] });
});

test('only open human gates appear even when closed requests arrive alongside them', async () => {
  const items = [
    { id: 'a', status: 'closed', await_type: 'human' },
    { id: 'b', status: 'open', await_type: 'human' }
  ];
  const result = await report({ inbox: { items } });
  assert.deepEqual(
    result.inbox.items?.map((g) => g.headline),
    ['A decision is waiting.']
  );
});

test('opting into parked work through label_any still excludes epics from ready', async () => {
  let ready;
  await activity(
    async (path, params) => {
      if (path === '/ready') ready = params;
      return { items: [] };
    },
    true,
    () => 0,
    { label_any: ['parked', 'ops'] }
  );
  assert.deepEqual(ready, {
    sort: 'priority',
    exclude_type: 'epic',
    brief: 'true',
    limit: 100,
    label_any: ['parked', 'ops']
  });
});
