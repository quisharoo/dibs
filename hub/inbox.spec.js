import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { EXAMPLES, parseGate } from './human-gate.js';
import {
  GateChanged,
  answerOf,
  forgesAnswer,
  resolveWithCore,
  signed
} from './inbox.js';

/**
 * A core holding these issues, and what was written to it.
 *
 * @param {Record<string, object>} issues
 */
function core(issues) {
  /** @type {any[]} */
  const writes = [];
  /** @type {typeof fetch} */
  const send = async (url, init) => {
    const path = String(url).replace(
      'http://127.0.0.1:18131/v0/beads/issues',
      ''
    );
    assert.equal(
      new Headers(init?.headers).get('Authorization'),
      'Bearer secret'
    );
    if (init?.method === 'GET') {
      assert.equal(path, '/hub-g?include_dependents=true');
      return Response.json({
        issue_type: 'gate',
        await_type: 'human',
        status: 'open',
        revision: '7',
        ...issues['hub-g']
      });
    }
    const body = JSON.parse(String(init?.body));
    if (path === ':batchGet') {
      const ids = /** @type {string[]} */ (body.ids);
      return Response.json({
        issues: ids
          .filter((id) => issues[id])
          .map((id) => ({ revision: '-4', ...issues[id] })),
        missing: ids.filter((id) => !issues[id])
      });
    }
    assert.equal(path, ':batchApply');
    assert.equal(body.actor, 'inbox');
    assert.equal(
      writes.length,
      0,
      'all follow-up and closure must commit together'
    );
    writes.push(...body.items);
    return Response.json({
      items: body.items.map((/** @type {any} */ item) => ({
        kind: item.kind,
        issue_id: item[item.kind].target.id,
        changed: true
      }))
    });
  };
  return { writes, send };
}
const blocks = (/** @type {string[]} */ ...ids) => ({
  dependents: [
    ...ids.map((id) => ({ id, dependency_type: 'blocks' })),
    { id: 'hub-ref', dependency_type: 'discovered-from' }
  ]
});
const external = {
  id: 'hub-release',
  metadata: { inbox_follow_up: 'external' }
};

test("an answer queues a review-only machine's own task with its mark", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'dibs-inbox-review-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  await writeFile(join(directory, 'gateway-token'), 'secret\n');
  await writeFile(
    join(directory, 'policy.json'),
    '{"dispatch_labels":["dispatch"],"dispatch_review_actors":["bot"]}'
  );
  const { writes, send } = core({
    'hub-g': { id: 'hub-g', ...blocks('hub-bot', 'hub-pro') },
    'hub-bot': { id: 'hub-bot', created_by: 'bot/shell/1' },
    'hub-pro': { id: 'hub-pro', created_by: 'pro/claude/1' }
  });
  await resolveWithCore({ directory, send }, 'hub-g', 'Go');
  assert.deepEqual(
    writes.slice(0, 2).map((write) => write.update.patch.labels.add),
    [['dispatch', 'external-input'], ['dispatch']]
  );
});

test('an answer reaches the waiting work before the gate closes', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'dibs-inbox-core-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  await writeFile(join(directory, 'gateway-token'), 'secret\n');
  const { writes, send } = core({
    'hub-g': { id: 'hub-g', ...blocks('hub-work', 'hub-release') },
    'hub-work': { id: 'hub-work' },
    'hub-release': external
  });

  const result = await resolveWithCore({ directory, send }, 'hub-g', 'Go');
  assert.deepEqual(result, { queued: 1, external: 1, closed: 0 });

  const note = 'Inbox hub-g: Go';
  assert.deepEqual(writes, [
    {
      kind: 'update',
      update: {
        target: { id: 'hub-work' },
        expected_version: '-4',
        patch: { labels: { add: ['dispatch'] }, append_notes: note }
      }
    },
    {
      kind: 'update',
      update: {
        target: { id: 'hub-release' },
        expected_version: '-4',
        patch: { append_notes: note }
      }
    },
    {
      kind: 'close',
      close: { target: { id: 'hub-g' }, expected_version: '7', reason: 'Go' }
    }
  ]);
});

test('an answer to a gate its raiser watches starts no worker, but can still close the task', async () => {
  const { writes, send } = core({
    'hub-g': { ...external, id: 'hub-g', ...blocks('hub-talk') },
    'hub-talk': { id: 'hub-talk' }
  });
  const options = { token: 'secret', send };
  await resolveWithCore(options, 'hub-g', 'Keep going');
  assert.deepEqual(writes[0].update.patch, {
    append_notes: 'Inbox hub-g: Keep going'
  });
  writes.length = 0;
  const result = await resolveWithCore(options, 'hub-g', 'Close', 'wont_do');
  assert.equal(result.closed, 1);
  assert.equal(writes[0].close.target.id, 'hub-talk');
});

test('a settling outcome closes the waiting work without dispatch', async () => {
  const { writes, send } = core({
    'hub-g': { id: 'hub-g', ...blocks('hub-old', 'hub-release') },
    'hub-old': { id: 'hub-old' },
    'hub-release': external
  });
  const result = await resolveWithCore(
    { token: 'secret', send },
    'hub-g',
    'Drop it',
    'superseded'
  );
  assert.deepEqual(result, { closed: 1, external: 1, queued: 0 });
  assert.deepEqual(
    writes.map(({ close, update }) => [
      (close ?? update).target.id,
      close?.reason ?? update.patch
    ]),
    [
      ['hub-old', 'Superseded by owner decision (gate hub-g)'],
      ['hub-release', { append_notes: 'Inbox hub-g: Drop it' }],
      ['hub-g', 'Drop it']
    ]
  );
});

test('a waiting task that cannot be read leaves the gate unanswered', async () => {
  const { writes, send } = core({
    'hub-g': { id: 'hub-g', ...blocks('hub-work', 'hub-missing') },
    'hub-work': { id: 'hub-work' }
  });
  await assert.rejects(
    resolveWithCore({ token: 'secret', send }, 'hub-g', 'Go'),
    GateChanged
  );
  assert.deepEqual(writes, []);
});

test('long owner answers reach the task intact and fit the gate reason limit', async () => {
  for (const answer of ['x'.repeat(255), 'x'.repeat(301), '🙂'.repeat(301)]) {
    const { writes, send } = core({
      'hub-g': { id: 'hub-g', ...blocks('hub-work') },
      'hub-work': { id: 'hub-work' }
    });
    await resolveWithCore({ token: 'secret', send }, 'hub-g', answer);
    assert.equal(writes[0].update.patch.append_notes, 'Inbox hub-g: ' + answer);
    const { reason } = writes.at(-1).close;
    assert.ok(Array.from(reason).length <= 255);
    if (answer.length === 255) assert.equal(reason, answer);
    else {
      assert.match(reason, /gate.*notes/);
      assert.equal(writes[1].update.patch.append_notes, answer);
    }
  }
});

test('an answer says what was accepted, chosen or written', () => {
  const [decision, task] = EXAMPLES.map(
    (e) => parseGate(JSON.stringify(e)).data
  );
  assert.equal(
    answerOf(decision, { choice: 'Cancel' }).answer,
    'Accepted the recommendation: Cancel. Access ends on Friday.'
  );
  assert.match(
    answerOf(decision, { choice: 'Renew' }).answer,
    /^Owner chose: Renew\./
  );
  assert.equal(
    answerOf(decision, { comment: 'Wait' }).answer,
    'Owner answered: Wait'
  );
  assert.throws(() => answerOf(decision, {}), /Unknown option/);
  assert.match(
    answerOf(task, { comment: 'Took two tries' }).answer,
    /^Owner reports done\. Verify.*Owner answered: Took two tries$/
  );
});

test('a client write cannot carry the owner page signature', () => {
  const reason = signed('Accepted the recommendation: Release.', 'owner');
  for (const body of [
    { reason },
    { patch: { status: 'closed', close_reason: reason } },
    { items: [{ close: { target: { id: 'hub-g' }, reason } }] }
  ])
    assert.equal(forgesAnswer(body), true, JSON.stringify(body));
  assert.equal(forgesAnswer({ reason: 'Merged' }), false);
  assert.equal(forgesAnswer({ patch: { append_notes: reason } }), false);
  assert.equal(forgesAnswer(undefined), false);
});

test('a long standalone answer survives even without any linked work', async () => {
  const { send, writes } = core({ 'hub-g': { id: 'hub-g' } });
  const answer = signed('🌎'.repeat(256), 'owner');
  await resolveWithCore({ token: 'secret', send }, 'hub-g', answer);
  assert.deepEqual(writes[0], {
    kind: 'update',
    update: {
      target: { id: 'hub-g' },
      expected_version: '7',
      patch: { append_notes: answer }
    }
  });
  assert.equal(writes[1].close.target.id, 'hub-g');
  assert.match(writes[1].close.reason, /gate.*notes/);
  assert.ok(!('expected_version' in writes[1].close));
});

test('a stale question, already closed gate or mismatched task leaves no partial answer', async () => {
  for (const changed of [
    { description: 'Different?' },
    { status: 'closed' },
    { id: 'hub-other' }
  ]) {
    const { send, writes } = core({
      'hub-g': {
        id: 'hub-g',
        description: 'Go?',
        ...blocks('hub-a'),
        ...changed
      },
      'hub-a': { id: 'hub-a' }
    });
    await assert.rejects(
      resolveWithCore(
        { token: 'secret', send, shown: { description: 'Go?' } },
        'hub-g',
        'Yes'
      ),
      GateChanged
    );
    assert.deepEqual(writes, []);
  }
});

test('a mismatched core snapshot cannot redirect a settling decision', async () => {
  const { send, writes } = core({
    'hub-g': { id: 'hub-g', ...blocks('hub-a') },
    'hub-a': { id: 'other' }
  });
  await assert.rejects(
    resolveWithCore({ token: 'secret', send }, 'hub-g', 'Stop', 'wont_do'),
    /unexpected/
  );
  assert.deepEqual(writes, []);
});
