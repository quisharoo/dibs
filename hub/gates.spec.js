import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { administration } from './admin.js';
import { withGateLock } from './gates.js';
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
  assert.match(shown, /Needs your answer.*hub-a.*decision: &lt;b&gt;\?/s);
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
  const gates = async () => (open ? [gate] : []);
  /** @type {any[]} */
  const writes = [];
  /** @type {typeof fetch} */
  const send = async (url, init) => {
    if (String(url).endsWith('?include_dependents=true'))
      return Response.json({
        id: gate.id,
        dependents: [{ id: 'hub-t1', dependency_type: 'blocks' }]
      });
    if (!init?.body) return Response.json({ id: 'hub-t1' });
    writes.push(JSON.parse(String(init.body)));
    if (String(url).endsWith('/hub-g1:close')) open = false;
    return Response.json({});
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
    (_, ...args) => resolveWithCore({ token: 'test', send }, ...args)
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
  /** @param {string} pick */
  async function post(pick, comment = '', member = false, markup = shown) {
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
      /** @type {any} */ ({ method: 'POST' }),
      /** @type {any} */ (res),
      undefined,
      undefined,
      'alice',
      member
    );
    return status;
  }
  assert.equal(await post('0', '', true), 403);
  assert.equal(await post('5'), 409);
  assert.equal(await post('comment', '   '), 409);
  await withGateLock(directory, async () => {
    assert.equal(await post('0'), 409);
    return true;
  });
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
  assert.deepEqual(writes[0].patch.add_labels, ['dispatch']);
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
    writes[6].patch.append_notes,
    /Owner reports done.*Verify in the system/
  );
});

test('inbox opens only the first question and distinguishes unreadable from empty', async () => {
  const questions = EXAMPLES.map((ask, index) => ({
    id: 'hub-' + index,
    description: JSON.stringify(ask)
  }));
  const shown = await page(async () => questions);
  assert.match(shown, /2 waiting for you/);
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
  assert.match(body, /2 waiting for you/);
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
  assert.doesNotMatch(partial, /waiting for you|caught up/);
});
