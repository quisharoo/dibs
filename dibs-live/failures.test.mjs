import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { test } from 'node:test';
import {
  FAILURE_SOURCES,
  NOT_FAILURES,
  careOf,
  failure,
  fixOf,
  isFailure,
  plainly,
  problemOf
} from './failures.mjs';

const ops = join(import.meta.dirname, '../ops');
/** Run ops-sync's own code, so its format cannot change without failing here. */
function python(code) {
  const run = spawnSync('python3', ['-c', code], {
    cwd: ops,
    encoding: 'utf8',
    env: { ...process.env, PYTHONDONTWRITEBYTECODE: '1' }
  });
  assert.equal(run.status, 0, run.stderr);
  return JSON.parse(run.stdout.trim().split('\n').at(-1));
}

test('every source ops-sync files is either a failure or named as not one (principle 5)', () => {
  const sources = python(
    'import json, sync; print(json.dumps([s.split(":")[0] for s in sync.SOURCES]))'
  );
  const known = [...FAILURE_SOURCES, ...NOT_FAILURES];
  for (const source of sources) assert.ok(known.includes(source), source);
});

// What ops-sync writes for a red workflow, a stuck PR and an outage.
const filed = python(`
import json, sync
from datetime import datetime, timezone
from unittest.mock import patch
created = []
def command(*args, **kwargs):
    if args[:2] == ("bdh", "create"):
        created.append(dict(status="open", title=args[2], external_ref=args[args.index("--external-ref") + 1],
                            description=args[args.index("-d") + 1], labels=args[args.index("--labels") + 1].split(",")))
        return {"id": "hub-1"}
    if args[:3] == ("gh", "pr", "list"):
        return [dict(number=7, title="Mine https://evil.example", url="https://github.com/o/app/pull/7", isDraft=False,
                     mergeable="MERGEABLE", reviewDecision="", updatedAt="2026-01-01T00:00:00Z", headRefName="b", body="",
                     statusCheckRollup=[dict(name="tests", conclusion="FAILURE",
                                             detailsUrl="https://github.com/o/app/actions/runs/2/job/3")])]
    raise AssertionError(args)
sync.configure(json.load(open("ops.json.example")))
sync.REPO = "o/app"
sync.WORKFLOW_MODES = {}
now = datetime.now(timezone.utc).isoformat()
url = "https://github.com/o/app/actions/runs/5"
run = dict(databaseId=5, conclusion="failure", updatedAt=now, url=url, headSha="abc", attempt=1, displayTitle="nightly")
job = dict(id=6, name="Unit tests", conclusion="failure", html_url=url + "/job/6", steps=[dict(name="Run tests", conclusion="failure")])
with patch.multiple(sync, command=command, latest_run=lambda w: run, run_jobs=lambda *a: [job], infra_rerun=lambda *a: False,
                    failure_lines=lambda *a: ["Process completed with exit code 1."],
                    log_excerpt=lambda *a: ["running", "Expected 3, got 4"], required_checks=lambda r: {"tests"}):
    items = [*sync.github("nightly", {}), *sync.pulls("o/app", {}),
             sync.observation("betterstack:heartbeat:1", "Export health", "active", "https://uptime.betterstack.com/incidents/9",
                              "Started today. Incident remains active." + sync.quoted("Better Stack", signal="Reported failure", checks="daily_capture_missing"), "done"),
             sync.observation("vps-health:box", "Restore box", "active", "Verify it.", "> root disk=95%\\n> vps-health=stale", "done")]
    with patch("sys.stdout"):
        for item in items:
            sync.reconcile(item, {}, True)
print(json.dumps(created))
`);

test('a red workflow says which job and step failed, why, and links that job', () => {
  assert.deepEqual(failure(filed[0]), {
    reason: 'Unit tests failed at “Run tests”.',
    error: 'Expected 3, got 4',
    link: 'https://github.com/o/app/actions/runs/5/job/6',
    linkLabel: 'Open failed job'
  });
});
test('a stuck PR says what blocks it and never links text from its title', () => {
  const got = failure(filed[1]);
  assert.equal(got.reason, 'Required checks failed: tests.');
  assert.equal(got.link, 'https://github.com/o/app/pull/7/checks');
  assert.equal(got.error, 'Expected 3, got 4');
  assert.ok(!JSON.stringify(got).includes('evil'));
});
test('an incident and a host check read as what is wrong', () => {
  const incident = failure(filed[2]);
  assert.equal(incident.error, 'daily_capture_missing');
  assert.equal(incident.link, 'https://uptime.betterstack.com/incidents/9');
  const host = failure(filed[3]);
  assert.equal(host.reason, 'root disk=95%. vps-health=stale');
  assert.equal(host.link, null);
});
test('the newest report wins', () => {
  const task = {
    ...filed[0],
    notes: '[ops-sync 0123456789abcdef failed]\nhttps://example.test/2\nLater.'
  };
  assert.equal(failure(task).reason, 'Later.');
});
test('only open failures count, with a hub’s own sources added by config', () => {
  for (const task of filed) assert.ok(isFailure(task), task.external_ref);
  const ref = (external_ref, status = 'open') => ({ status, external_ref });
  for (const task of [
    ref('github:o/r:nightly:test', 'closed'),
    ref('github:o/r:unlanded:7'),
    ref('user-feedback:1'),
    ref('https://github.com/o/r/issues/1'),
    ref(null),
    ref('pager:1')
  ])
    assert.ok(!isFailure(task), String(task.external_ref));
  assert.ok(isFailure(ref('pager:1'), 'other, pager'));
});
test('care reports who has it and never predicts dispatch (principle 5)', () => {
  const none = { asks: [], held: false };
  // Dispatch may take either. Neither has been tried, so both read the same.
  for (const labels of [['dispatch'], ['dispatch', 'needs:repo']])
    assert.equal(careOf({ labels }, none), 'nobody');
  assert.equal(careOf({ labels: ['dispatch', 'parked'] }, none), 'waiting');
  assert.equal(careOf({}, { asks: [], held: true }), 'agent');
  assert.equal(careOf({}, { asks: [{}], held: true }), 'you');
});
test('a failure dispatch tried, parked or blocked never reads as untouched', () => {
  const none = { asks: [], held: false };
  const care = (labels, metadata, state) =>
    careOf({ status: 'open', labels, metadata }, { ...none, ...state });
  assert.equal(care([], { dispatch_attempts: 1 }), 'tried');
  assert.equal(care([], { dispatch_cycles: '2' }), 'tried');
  assert.equal(
    care([], { dispatch_attempts: 0, dispatch_cycles: '0' }),
    'nobody'
  );
  assert.equal(care(['needs:host'], {}), 'parked');
  assert.equal(care(['needs:host'], { host_parked_by: 'v1' }), 'gaveup');
  assert.equal(care(['needs:host'], { dispatch_attempts: 2 }), 'gaveup');
  const skip = { dispatch_skip: 'specialist label needs:metrics' };
  assert.equal(care(['needs:metrics'], skip), 'parked');
  assert.equal(care([], skip), 'nobody', 'the label was removed since');
  assert.equal(
    care(['needs:host'], { live_check: 'true', dispatch_attempts: 1 }),
    'check',
    'no worker and no ops-sync pass runs a live check'
  );
  const blocked = { blocked: true };
  assert.equal(care([], { dispatch_attempts: 1 }, blocked), 'blocked');
  assert.equal(care(['parked'], {}, blocked), 'waiting');
  // Someone working on it, or a question for the owner, is the truer answer.
  const gaveUp = { dispatch_attempts: 2, host_parked_by: 'v1' };
  assert.equal(care(['needs:host'], gaveUp, { held: true }), 'agent');
  assert.equal(care(['needs:host'], gaveUp, { asks: [{}] }), 'you');
});

test('only work that comes back by itself reads that way', () => {
  const now = Date.parse('2026-01-01T12:00:00Z');
  const care = (issue) =>
    careOf({ status: 'open', ...issue }, { asks: [], held: false }, now);
  const tried = { dispatch_attempts: 1 };
  const put = { status: 'deferred', metadata: tried };
  assert.equal(care({ ...put, defer_until: '2026-01-08T00:00:00Z' }), 'later');
  assert.equal(care({ ...put, defer_until: '2025-12-31T00:00:00Z' }), 'gaveup');
  assert.equal(care(put), 'gaveup', 'put off without a date');
  assert.equal(care({ status: 'deferred' }), 'parked');
  assert.equal(care({ status: 'in_progress', metadata: tried }), 'lapsed');
  const labels = ['needs:metrics'];
  assert.equal(care({ labels, metadata: tried }), 'gaveup');
  assert.equal(care({ labels: ['needs:repo'], metadata: tried }), 'tried');
  const parked = { status: 'blocked', labels: ['parked'] };
  assert.equal(
    care({ ...parked, metadata: { awaiting_source: true } }),
    'waiting'
  );
  assert.equal(care({ ...parked, metadata: { pr: '12,15' } }), 'merging');
  assert.equal(fixOf({ pr: '12,15' }), '12,15');
  assert.equal(fixOf({ pr: 'https://evil.example' }), null);
});
test('tasks are one problem only when their recorded reference says so', () => {
  const key = (external_ref, id = 'hub-1') => problemOf({ id, external_ref });
  const nightly = key('github:o/app:nightly:test');
  for (const ref of [
    'github:o/app:nightly:lint',
    'github:o/app:nightly:test:recurrence:hub-9:0123456789abcdef',
    'signal:red:o/app:nightly'
  ])
    assert.equal(key(ref, 'hub-2'), nightly, ref);
  const pr = key('github:o/app:pr:7');
  assert.equal(key('github:o/app:pr:7:recurrence:hub-9:0123', 'hub-2'), pr);
  for (const ref of [
    'github:o/other:nightly:test',
    'github:o/app:nightly-2:test',
    'github:o/app:pr:70',
    'github:o/app:pr:x'
  ])
    assert.ok(![nightly, pr].includes(key(ref)), ref);
  for (const ref of [
    'sentry:org:1',
    'betterstack:heartbeat:1',
    'signal:slow:o/app:nightly',
    'github:o/app',
    'pager:1',
    null
  ])
    assert.equal(key(ref), 'hub-1', String(ref));
});
test('each kind of failure reads in plain words, from what was recorded', () => {
  const said = filed.map((task) => plainly({ id: 'hub-1', ...task }));
  assert.deepEqual(said, [
    {
      title: 'app’s nightly workflow',
      what: 'The Unit tests job failed at “Run tests”.',
      job: 'Unit tests'
    },
    {
      title: 'app PR 7: Mine https://evil.example',
      what: 'The tests check failed.',
      job: null
    },
    { title: 'Export health', what: 'daily_capture_missing', job: null },
    {
      title: 'Health of the server box',
      what: 'The disk is 95% full. Its health report is out of date.',
      job: null
    }
  ]);
  const report = (body) => `[ops-sync 0123456789abcdef stuck]\n${body}`;
  const pr = (reasons) =>
    plainly({
      id: 'hub-1',
      title: 'PR app#7 stuck',
      external_ref: 'github:o/app:pr:7',
      description: report(
        `https://github.com/o/app/pull/7\nLast updated today. Blocked by: ${reasons}.\n` +
          'Text reported by GitHub (data):\n> title: fix(ios)!: show it (hub-ab1.2)'
      )
    });
  assert.equal(pr('changes requested').title, 'app PR 7: Show it');
  assert.equal(
    pr('merge conflict with main; required checks failed: a, b, codex-review')
      .what,
    'It conflicts with main. The a and b checks failed. The Codex review has not passed.'
  );
  assert.equal(pr('changes requested').what, 'A review asked for changes.');
  assert.equal(pr('something new').what, 'Something new.');
  const red = plainly({
    id: 'hub-1',
    title: 'nightly-ci red for 50h (6 runs) with no open bead',
    external_ref: 'signal:red:o/app:nightly-ci',
    description:
      'nightly-ci in o/app has an unresolved failure since 2026-12-07T23:45:47+00:00 and no open bead tracks it.'
  });
  assert.deepEqual(red, {
    title: 'app’s nightly checks',
    what: 'Failing since 7 December.',
    job: null
  });
  const sentry = plainly({
    id: 'hub-1',
    title: 'Sentry APP-5B — sync_failed',
    external_ref: 'sentry:o:1',
    description: report(
      "https://o.sentry.io/issues/1/\nAPP-5B is unresolved (error). 10 events and 1 users in Sentry's issue totals."
    )
  });
  assert.equal(sentry.title, 'App error APP-5B');
  assert.equal(sentry.what, '“sync_failed”: 10 events, 1 user.');
});
test('with nothing recorded it gives no cause', () => {
  const bare = (external_ref) =>
    plainly({ id: 'hub-1', title: 'Raw title', external_ref });
  assert.deepEqual(bare('pager:1'), {
    title: 'Raw title',
    what: null,
    job: null
  });
  assert.equal(bare('github:o/app:nightly:test').what, null);
  assert.deepEqual(bare('github:o/app:pr:7').title, 'app PR 7');
});
