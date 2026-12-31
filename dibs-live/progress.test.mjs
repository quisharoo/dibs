import assert from 'node:assert/strict';
import { test } from 'node:test';
import { progress as read } from './progress.mjs';

const progress = (task, lookup, asks, owner = 'Acme') =>
  read(task, lookup, asks, owner);

const at = '2026-12-30T08:18:00Z';
const task = {
  id: 'hub-example.2',
  labels: ['repo:widgets'],
  status: 'in_progress',
  assignee: 'pro/codex/abc',
  started_at: at,
  heartbeat_at: '2026-12-30T09:00:00Z'
};
const comment = {
  created_at: '2026-12-30T08:24:00Z',
  author: task.assignee,
  text: 'First replay passed.\nNext: Compare the two timings.'
};
const linked = { ...task, metadata: { pr: 72 } };
const open = {
  number: 72,
  body: 'My change\nBead: hub-example.2\r\n',
  state: 'OPEN',
  statusCheckRollup: []
};

test('a heartbeat and acceptance criteria are not a progress report or a planned step', async () => {
  const result = await progress(
    { ...task, acceptance_criteria: 'Release a build.' },
    assert.fail
  );
  assert.equal(result.next, null);
  assert.equal(result.update, null);
  assert.equal(result.eventAt, null);
});
test('a labelled next step can follow a complete sentence in a Dibs note', async () => {
  const result = await progress(
    {
      ...task,
      comments: [
        { ...comment, text: 'Verified HTTPS. Next: Check the mobile view.' }
      ]
    },
    assert.fail
  );
  assert.equal(result.next, 'Check the mobile view.');
  assert.equal(result.update.text, 'Verified HTTPS.');
});
test('shows only a recorded next step from this claim, not a previous one', async () => {
  const first = await progress({ ...task, comments: [comment] }, assert.fail);
  assert.equal(first.next, 'Compare the two timings.');
  assert.equal(first.update.text, 'First replay passed.');
  assert.equal(first.eventAt, Date.parse(comment.created_at));
  const later = await progress(
    {
      ...task,
      metadata: {
        claimed_via: { holder: task.assignee, at: '2026-12-30T08:36:00Z' }
      },
      comments: [comment]
    },
    assert.fail
  );
  assert.equal(later.next, null);
  assert.equal(later.update, null);
});
test('verifies a link found in comments against the exact task before attributing PR activity', async () => {
  const item = {
    ...task,
    comments: [
      { ...comment, text: 'Opened https://github.com/acme/widgets/pull/72.' }
    ]
  };
  const get = async (repo, n) => {
    assert.equal(repo, 'Acme/widgets');
    assert.equal(n, 72);
    return open;
  };
  assert.equal((await progress(item, get)).pr.number, 72);
  for (const body of [
    'Bead: hub-example.20',
    'Previous work on hub-example.2'
  ]) {
    assert.equal(
      (await progress(item, async () => ({ ...open, body }))).pr,
      null
    );
  }
  await progress(
    {
      ...task,
      comments: [
        { ...comment, text: 'See https://github.com/other/widgets/pull/73' }
      ]
    },
    assert.fail
  );
});
test('a failed check takes priority over running and skipped checks', async () => {
  const result = await progress(linked, async () => ({
    ...open,
    statusCheckRollup: [
      { context: 'codex-review', state: 'FAILURE' },
      { name: 'build', status: 'IN_PROGRESS' },
      { name: 'deploy', conclusion: 'SKIPPED' }
    ]
  }));
  assert.match(result.next, /Codex review/);
  assert.equal(result.pr.tone, 'warning');
});
test('a later pending check supersedes an old plan without claiming the worker is running it', async () => {
  const result = await progress(
    { ...linked, comments: [comment] },
    async () => ({
      ...open,
      updatedAt: '2026-12-30T08:30:00Z',
      statusCheckRollup: [{ name: 'build', status: 'IN_PROGRESS' }]
    })
  );
  assert.equal(result.source, 'Next check');
  assert.equal(result.next, 'Waiting for build.');
  assert.equal(result.update.text, 'First replay passed.');
});
test('a PR may predate the current claim without being an update from its worker', async () => {
  const result = await progress(linked, async () => ({
    ...open,
    updatedAt: '2026-12-30T08:12:00Z'
  }));
  assert.ok(result.pr.at < result.claimedAt);
  assert.equal(result.update, null);
  assert.equal(result.next, null);
});
test('a PR summary is separate from the current worker and stops at prose boundaries', async () => {
  const result = await progress(linked, async () => ({
    ...open,
    body:
      open.body +
      '\n## Summary\n\nFixed missed rows. Replayed all tests.\n\n## Notes\nOlder history.'
  }));
  assert.equal(result.pr.summary, 'Fixed missed rows. Replayed all tests.');
  assert.equal(result.update, null);
  const updated = await progress(
    {
      ...task,
      comments: [
        {
          ...comment,
          text:
            'The comparison passed. ' +
            'Additional details. '.repeat(2) +
            'x'.repeat(250)
        }
      ]
    },
    assert.fail
  );
  assert.equal(
    updated.update.text,
    'The comparison passed. Additional details. Additional details.'
  );
});
test('does not imply deployment or invent a plan from a merge', async () => {
  const merged = await progress(linked, async () => ({
    ...open,
    state: 'MERGED',
    mergedAt: at
  }));
  assert.equal(merged.pr.label, 'Merged');
  assert.equal(merged.next, null);
});
test('a live request takes precedence over PR state', async () => {
  const result = await progress(linked, async () => open, [
    { headline: 'Approve the release' }
  ]);
  assert.equal(result.next, 'Approve the release');
});
test('unavailable checks do not erase a Dibs update', async () => {
  const result = await progress(
    { ...linked, comments: [comment] },
    async () => {
      throw new Error('offline');
    }
  );
  assert.equal(result.pr, null);
  assert.equal(result.unavailable, true);
  assert.equal(result.next, 'Compare the two timings.');
});
test('a closure links only to its own verified PR and has no stale next step', async () => {
  const closed = {
    ...task,
    status: 'closed',
    comments: [comment],
    close_reason: 'Merged Acme/widgets#72 (Bead: hub-example.2)'
  };
  const result = await progress(closed, async () => ({
    ...open,
    state: 'MERGED'
  }));
  assert.equal(result.pr.url, 'https://github.com/Acme/widgets/pull/72');
  assert.equal(result.next, null);
  assert.equal(result.update, null);
  assert.match(result.outcome, /Merged/);
  assert.equal(
    (await progress(closed, async () => ({ ...open, body: 'Bead: hub-other' })))
      .pr,
    null
  );
  await progress(
    { ...closed, close_reason: 'Merged Another/widgets#72' },
    assert.fail
  );
});
test('an explicit closed-task URL outranks older prose, and raw URLs are never made into anchors', async () => {
  const row = {
    ...task,
    status: 'closed',
    close_reason:
      'Merged as https://github.com/Acme/widgets/pull/72. Build passed.',
    notes: 'https://github.com/Acme/widgets/pull/12'
  };
  const result = await progress(row, async (repo, n) => {
    assert.equal(n, 72);
    return open;
  });
  assert.equal(result.pr.number, 72);
  assert.match(result.outcome, /PR #72/);
});
test('no PR is read until a GitHub owner is configured', async () => {
  const result = await read(linked, assert.fail, [], undefined);
  assert.equal(result.pr, null);
  assert.equal(result.unavailable, false);
});
