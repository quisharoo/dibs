import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { administration } from './admin.js';
import { openHumanGates, prioritise, withGateLock } from './gates.js';
import { EXAMPLES } from './human-gate.js';
import { resolveWithCore } from './inbox.js';

/** @param {Parameters<typeof administration>[4]} gates */
async function page(gates) {
  return render(
    administration(
      '/nonexistent',
      {},
      () => [],
      () => false,
      gates
    )
  );
}

/**
 * @param {ReturnType<typeof administration>} admin
 * @param {string} [path]
 */
async function render(admin, path = '/admin') {
  let body = '';
  const res = {
    locals: {},
    type() {
      return this;
    },
    send(/** @type {string} */ value) {
      body = value;
    }
  };
  const query = Object.fromEntries(
    new URL(path, 'https://hub.example.test').searchParams
  );
  await admin.handle(
    /** @type {any} */ ({ method: 'GET', query }),
    /** @type {any} */ (res)
  );
  return body;
}

test('the admin page shows what is waiting on the owner, escaped', async () => {
  const shown = await page(async () => [
    { id: 'hub-a', description: 'Reason: decision: <b>?' }
  ]);
  assert.match(shown, /Priority unknown.*hub-a.*decision: &lt;b&gt;\?/s);
  assert.doesNotMatch(shown, /Nothing urgent|Can wait/);
  assert.match(await page(async () => []), /Nothing waiting/);
  // The owner reads evidence on a phone, so its links open.
  const linked = await page(async () => [
    {
      id: 'hub-b',
      description: JSON.stringify({
        ...EXAMPLES[0],
        details: ['Screens: https://x.test/a?b=1&c=2. <i>', 'javascript:x']
      })
    }
  ]);
  assert.match(
    linked,
    /Screens: <a href="https:\/\/x\.test\/a\?b=1&amp;c=2">[^<]+<\/a>\. &lt;i&gt;/
  );
  assert.doesNotMatch(linked, /href="javascript/);
  assert.match(
    await page(() => Promise.reject(new Error('down'))),
    /Could not load your questions/
  );
});

test('owner page validates the live gate and applies each answer once', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'gate-page-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const decision = {
    ...EXAMPLES[0],
    options: [
      { label: 'Cancel', outcome: 'Access ends.', recommended: true },
      { label: 'Skip', outcome: 'Stop work.', close: 'wont_do' }
    ]
  };
  const gate = {
    id: 'hub-g1',
    description: JSON.stringify(decision)
  };
  let open = true;
  let conflict = false;
  const gates = async () => (open ? [gate] : []);
  /** @type {any[]} */
  const writes = [];
  /** @type {typeof fetch} */
  const send = async (url, init) => {
    if (String(url).endsWith('?include_dependents=true'))
      return Response.json({
        ...gate,
        revision: '2',
        issue_type: 'gate',
        await_type: 'human',
        status: 'open',
        dependents: [{ id: 'hub-t1', dependency_type: 'blocks' }]
      });
    if (String(url).endsWith(':batchGet'))
      return Response.json({
        issues: [{ id: 'hub-t1', revision: '1' }],
        missing: []
      });
    assert.ok(String(url).endsWith(':batchApply'));
    if (conflict) return new Response(null, { status: 409 });
    const { items } = JSON.parse(String(init?.body));
    for (const item of items) {
      writes.push(item[item.kind]);
      if (item.close?.target.id === gate.id) open = false;
    }
    return Response.json({
      items: items.map((/** @type {any} */ item) => ({
        issue_id: item[item.kind].target.id,
        kind: item.kind,
        changed: true
      }))
    });
  };
  const admin = administration(
    directory,
    {},
    () => [],
    () => false,
    gates,
    undefined,
    undefined,
    undefined,
    undefined,
    ({ shown }, ...args) =>
      resolveWithCore({ token: 'test', send, shown }, ...args)
  );
  const shown = await page(gates);
  assert.doesNotMatch(shown, / checked/);
  assert.match(shown, /This closes the waiting task/);
  assert.match(shown, /<details class="reply">.*Write my own answer/s);
  assert.match(
    shown,
    /Renew the subscription\?.*Access ends on Friday\..*<fieldset>/s
  );
  assert.match(
    shown,
    /type="radio" name="pick" value="0" required>.*Cancel.*Recommended.*Access ends\..*Send answer/s
  );
  /** @param {string} markup */
  const version = (markup) =>
    markup.match(/name="version" value="(\w+)"/)?.[1] ?? '';
  let location = '';
  let confirmation;
  /** @param {string} pick */
  async function post(
    pick,
    comment = '',
    member = false,
    markup = shown,
    inline = false
  ) {
    const raw_body = new URLSearchParams({
      action: 'answer',
      id: gate.id,
      version: version(markup),
      pick,
      comment
    });
    let status = 0;
    const res = {
      locals: { raw_body },
      json(/** @type {unknown} */ data) {
        assert.equal(open, false, 'confirm only after the gate closes');
        confirmation = data;
        status = 200;
      },
      status(/** @type {number} */ code) {
        status = code;
        return this;
      },
      send() {},
      sendStatus(/** @type {number} */ code) {
        status = code;
      },
      redirect(/** @type {number} */ code, /** @type {string} */ path) {
        location = path;
        status = code;
      }
    };
    await admin.handle(
      /** @type {any} */ ({
        method: 'POST',
        get: (/** @type {string} */ name) =>
          inline && name === 'accept' ? 'application/json' : undefined
      }),
      /** @type {any} */ (res),
      undefined,
      undefined,
      'alice',
      member
    );
    return status;
  }
  assert.equal(await post('0', '', true, shown, true), 403);
  assert.equal(await post('0', '', true), 403);
  assert.equal(await post('5'), 409);
  assert.equal(await post('comment', '   '), 409);
  await withGateLock(directory, async () => {
    assert.equal(await post('0'), 409);
    return true;
  });
  conflict = true;
  assert.equal(await post('0'), 409);
  conflict = false;
  assert.equal(writes.length, 0);
  assert.equal(location, '');
  assert.equal(await post('0'), 303);
  assert.match(location, /^\/admin\?receipt=/);
  assert.match(
    await render(admin, location),
    /Answer recorded. 1 task queued for follow-up/
  );
  assert.doesNotMatch(await render(admin, location), /Answer recorded/);
  assert.doesNotMatch(
    await render(admin, '/admin?receipt=fake'),
    /Answer recorded/
  );
  assert.equal(await post('0'), 409);
  assert.equal(writes.length, 2);
  assert.deepEqual(writes[0].patch.labels.add, ['dispatch']);
  assert.match(
    writes[0].patch.append_notes,
    /Accepted the recommendation: Cancel.*answered by alice/
  );
  open = true;
  assert.equal(await post('1'), 303);
  assert.match(await render(admin, location), /Answer recorded. 1 task closed/);
  assert.equal(writes[2].force, true);
  assert.match(writes[2].reason, /Won't do/);
  open = true;
  assert.equal(await post('comment', 'Wait'), 303);
  assert.match(writes[4].patch.append_notes, /Owner answered: Wait/);
  open = true;
  assert.equal(await post('0', '', false, shown, true), 200);
  assert.deepEqual(confirmation, {
    confirmation: '“Cancel” recorded. 1 task queued for follow-up.'
  });
  assert.equal(await post('0', '', false, shown, true), 409);
  assert.equal(writes.length, 8);
  open = true;
  assert.equal(
    await post('comment', 'private response', false, shown, true),
    200
  );
  assert.deepEqual(confirmation, {
    confirmation: 'Answer recorded. 1 task queued for follow-up.'
  });
  open = true;
  gate.description = JSON.stringify(EXAMPLES[1]);
  assert.equal(await post('0'), 409);
  const task = await page(gates);
  assert.doesNotMatch(task, /type="radio"/);
  assert.match(
    task,
    /Sign in to the app\..*Open Settings.*Done when.*Mark done/s
  );
  assert.equal(await post('accept', '', false, task), 303);
  assert.match(
    await render(admin, location),
    /Reported done. 1 task queued for verification/
  );
  assert.match(
    writes[10].patch.append_notes,
    /Owner reports done.*Verify in the system/
  );
});

test('inbox opens a sole urgent question and distinguishes unreadable from empty', async () => {
  const questions = EXAMPLES.map((ask, index) => ({
    id: 'hub-' + index,
    work: [
      {
        priority: index ? 3 : 1,
        title: 'Print tickets',
        blocked_by: ['hub-' + index]
      }
    ],
    description: JSON.stringify(ask)
  }));
  const shown = await page(async () => questions);
  assert.match(shown, /1 needs you now/);
  assert.match(shown, /href="#later">1 can wait/);
  assert.match(shown, /<li id="hub-0"><details class="row request" open>/);
  assert.match(shown, /<li id="hub-1"><details class="row request">/);
  assert.doesNotMatch(
    shown,
    /view=manage" aria-current|Saved access|Claimed work|Invite an agent/
  );
  const down = await page(async () => {
    throw Error('down');
  });
  assert.doesNotMatch(down, /caught up|Nothing waiting/);
  assert.match(down, /role="alert"/);
});

test('inbox and management load independently and count only pending connections', async () => {
  let asks = 0,
    adminReads = 0,
    unavailable = false;
  const admin = administration(
    '/nonexistent',
    {},
    () => [
      { id: 'one', kind: 'machine', actor: 'desktop', code: '123456789012' },
      {
        id: 'two',
        kind: 'machine approved',
        actor: 'laptop',
        code: 'abcdefghijkl',
        approved: true
      }
    ],
    () => false,
    async () => {
      asks++;
      return [];
    },
    async () => {
      adminReads++;
      return [];
    },
    undefined,
    undefined,
    async () => {
      if (unavailable) throw new Error('offline');
      return ['<coffee>'];
    },
    undefined,
    async () => ({ active: ['<test>'], closed: 3 })
  );
  const body = await render(admin);
  assert.equal(adminReads, 0);
  assert.match(body, /2 need you now/);
  assert.match(body, /1 reminder due/);
  assert.match(body, /1 connection request/);
  assert.match(body, /&lt;coffee&gt;/);
  assert.match(body, /1 in progress · 3 closed in 24h/);
  assert.match(body, /&lt;test&gt;/);
  assert.match(body, /href="\/approve\/one"/);
  assert.doesNotMatch(body, /href="\/approve\/two"/);
  const management = await render(admin, '/admin?view=manage');
  assert.match(management, /Saved access/);
  assert.equal(adminReads, 1);
  assert.equal(asks, 1);
  unavailable = true;
  const partial = await render(admin);
  assert.match(partial, /Reminders unavailable/);
  assert.doesNotMatch(
    partial,
    /waiting for you|caught up|need you now|Nothing urgent/
  );
});

test('Protect human attention: rank the actual blocked work, not the default gate priority', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'gate-inbox-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  await writeFile(join(directory, 'gateway-token'), 'fixture');
  const items = ['low', 'ordinary', 'urgent', 'both', 'unlinked'].map((id) => ({
    id,
    priority: 2,
    status: 'open',
    await_type: 'human',
    description: JSON.stringify(EXAMPLES[0]),
    created_at:
      id === 'urgent' ? '2026-12-01T00:00:00Z' : '2026-12-02T00:00:00Z'
  }));
  const blocked = [
    { title: 'Later', priority: 3, blocked_by: ['both', 'low'] },
    { title: 'Routine', priority: 2, blocked_by: ['ordinary'] },
    { title: 'Restore <service>', priority: 1, blocked_by: ['urgent', 'both'] },
    { title: 'Unrelated', priority: 0, blocked_by: ['elsewhere'] }
  ];
  let partial = false;
  /** @type {string[]} */
  const calls = [];
  /** @type {typeof fetch} */
  const send = async (url, init) => {
    assert.equal(init?.method ?? 'GET', 'GET');
    assert.equal(init?.redirect, 'error');
    const { pathname } = new URL(String(url));
    calls.push(pathname);
    return Response.json(
      pathname === '/v0/beads/blocked'
        ? { items: blocked, has_more: partial }
        : { items, has_more: false }
    );
  };
  /** @type {Parameters<typeof administration>[4]} */
  const load = (opts) =>
    openHumanGates(directory, 'http://core.test', send, opts);
  const body = await page(load);
  assert.deepEqual(calls, ['/v0/beads/issues', '/v0/beads/blocked']);
  assert.match(body, /2 need you now/);
  assert.match(
    body,
    /id="urgent".*High priority.*Blocked work · Restore &lt;service&gt;.*id="both".*Priority unknown.*id="unlinked".*Up next.*id="ordinary".*Can wait.*id="low"/s
  );
  assert.doesNotMatch(body, /Unrelated|class="row request" open| checked/);
  assert.equal(body.split('class="row request"').length - 1, items.length);
  assert.match(body, /href="#next">1 up next/);
  assert.match(body, /href="#later">1 can wait/);
  partial = true;
  const fallback = await page(load);
  assert.match(fallback, /Priority unknown · 5/);
  assert.doesNotMatch(fallback, /Nothing urgent|Can wait|High priority/);
  assert.equal(fallback.split('class="row request"').length - 1, items.length);
  calls.length = 0;
  assert.equal((await load()).length, items.length);
  assert.deepEqual(
    calls,
    ['/v0/beads/issues'],
    'the answer path needs no priority read'
  );
});

test('A deadline within seven days outranks priority, then the longest wait decides', async () => {
  const now = Date.parse('2026-12-31T21:15:00Z');
  /**
   * @param {string} id
   * @param {number} priority
   * @param {string} [due_at]
   */
  const gate = (id, priority, due_at) => ({
    id,
    priority: 2,
    work: [{ title: id, priority, due_at, blocked_by: [id] }]
  });
  const rows = [
    gate('backlog', 4),
    gate('high', 1),
    gate('critical', 0),
    gate('today', 3, '2026-12-31T00:00:00Z'),
    gate('overdue', 3, '2026-12-30T23:59:59Z'),
    gate('tomorrow', 3, '2027-01-02T00:15:00+01:00'),
    gate('week', 4, '2027-01-07T23:00:00Z'),
    gate('future', 3, '2027-01-08T00:00:00Z'),
    gate('ordinary', 2),
    {
      ...gate('escalated', 4),
      priority: 1,
      created_at: '2026-12-20T00:00:00Z'
    },
    { ...gate('waiting', 1), created_at: '2026-12-10T00:00:00Z' },
    { ...gate('deadline', 4), due_at: '2027-01-01T10:00:00Z' }
  ];
  const { now: urgent, next, later } = prioritise(rows, now);
  assert.deepEqual(
    urgent.map((r) => r.gate.id),
    [
      'overdue',
      'today',
      'deadline',
      'tomorrow',
      'week',
      'critical',
      'waiting',
      'escalated',
      'high'
    ]
  );
  assert.deepEqual(
    urgent.map((r) => r.reason),
    [
      'Overdue · 30 Dec',
      'Due today',
      'Due tomorrow',
      'Due tomorrow',
      'Due 7 Jan',
      'Critical',
      'High priority',
      'High priority',
      'High priority'
    ]
  );
  assert.deepEqual(
    next.map((r) => r.gate.id),
    ['ordinary']
  );
  assert.deepEqual(
    later.map((r) => r.gate.id),
    ['future', 'backlog']
  );
  assert.equal(later[0].reason, 'Due 8 Jan');
  const calm = await page(async () => [gate('routine', 2), gate('polish', 3)]);
  assert.match(calm, /Nothing urgent.*Up next.*routine.*Can wait.*polish/s);
  assert.doesNotMatch(calm, /caught up/);
});

const connection = {
  actor: 'Desk & Phone',
  kind: 'app',
  code: 'abcd1234abcd',
  id: 'pending'
};
function ownerControls() {
  const admin = administration(
    '/nonexistent',
    {},
    () => [
      connection,
      { ...connection, id: 'approved', code: '1234abcd1234', approved: true }
    ],
    () => false,
    async () => [],
    undefined,
    async () => [
      {
        id: 'hub-a',
        holder: 'desk',
        title: 'Plant flowers',
        status: 'open',
        started: '',
        dispatched: false
      }
    ]
  );
  admin.attach({
    list: () => [
      { kind: 'oauth', actor: 'desk', version: '1', grants: { work: ['show'] } }
    ],
    revoke: () => false
  });
  return admin;
}

test('Review links identify which device and match code the owner will inspect', async () => {
  const body = await render(ownerControls());
  assert.ok(
    body.includes('aria-label="Review Desk &amp; Phone · abcd1234abcd"')
  );
  assert.ok(!body.includes('Review Desk &amp; Phone · 1234abcd1234'));
});

test('pending and approved requests from the same device have distinct deny and cancel labels', async () => {
  const body = await render(ownerControls());
  assert.ok(body.includes('aria-label="Deny Desk &amp; Phone · abcd1234abcd"'));
  assert.ok(
    body.includes('aria-label="Cancel Desk &amp; Phone · 1234abcd1234"')
  );
});

test('release buttons identify the task in the accessible name', async () => {
  const body = await render(ownerControls(), '/admin?view=manage');
  assert.ok(body.includes('aria-label="Release claim on hub-a"'));
});

test('revocation buttons identify both the actor and grant kind', async () => {
  const body = await render(ownerControls(), '/admin?view=manage');
  assert.ok(body.includes('aria-label="Revoke access for desk (oauth)"'));
});

test('each written reply refers to its own question when several decisions are open', async () => {
  const body = await page(async () =>
    ['hub-a', 'hub-b'].map((id) => ({
      id,
      description: JSON.stringify(EXAMPLES[0])
    }))
  );
  for (const id of ['hub-a', 'hub-b']) {
    assert.ok(body.includes(`id="question-${id}">${EXAMPLES[0].question}`));
    assert.ok(
      body.includes(`name="comment" aria-describedby="question-${id}"`)
    );
    assert.ok(
      body.includes(`value="comment" aria-describedby="question-${id}"`)
    );
  }
});

test('both task completion and decision submission announce the prompt they settle', async () => {
  const body = await page(async () =>
    EXAMPLES.map((example, i) => ({
      id: 'hub-' + i,
      description: JSON.stringify(example)
    }))
  );
  assert.ok(body.includes('aria-describedby="question-hub-0">Send answer'));
  assert.ok(body.includes('aria-describedby="question-hub-1">Mark done'));
});
