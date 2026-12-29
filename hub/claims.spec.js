import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { administration } from './admin.js';
import {
  OWNER_RELEASE_ACTOR,
  heldClaims,
  releaseClaim,
  workUpdate
} from './claims.js';
import { LOOPBACK, createGatewayApp, createGatewayServer } from './http.js';

/** @param {import('node:test').TestContext} t */
async function hub(t) {
  const directory = await mkdtemp(join(tmpdir(), 'claims-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  await writeFile(join(directory, 'gateway-token'), 'internal\n');
  return directory;
}

/**
 * A fake core: answers by "METHOD path" and records every request.
 *
 * @param {Record<string, (body: any) => Response>} routes
 */
function core(routes) {
  /** @type {{method: string, path: string, body: any, headers: Headers}[]} */
  const calls = [];
  /** @type {typeof fetch} */
  const send = async (url, init) => {
    const { pathname, search } = new URL(String(url));
    const path = pathname.replace('/v0/beads/', '') + search;
    const method = init?.method ?? 'GET';
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    calls.push({ method, path, body, headers: new Headers(init?.headers) });
    const route = routes[method + ' ' + path.split('?')[0]];
    return route ? route(body) : new Response('{}', { status: 404 });
  };
  return { send, calls };
}

const abandoned = {
  id: 'hub-aki',
  title: 'Confirm launch-hang recovery',
  status: 'open',
  issue_type: 'task',
  assignee: 'pro/codex/671beb9b69f9',
  started_at: '2026-12-15T09:50:04Z',
  updated_at: '2026-12-17T10:00:00Z',
  labels: ['app'],
  metadata: { pr: 3276 }
};

test('held claims are unclosed beads with a holder, stalest first, across pages', async (t) => {
  const directory = await hub(t);
  const fresh = {
    ...abandoned,
    id: 'hub-new',
    status: 'in_progress',
    assignee: 'air/claude/abc',
    heartbeat_at: '2026-12-19T10:00:00Z',
    labels: ['dispatch'],
    metadata: {}
  };
  let page = 0;
  const { send, calls } = core({
    'GET issues': () =>
      Response.json(
        page++ === 0
          ? {
              items: [fresh, { ...fresh, id: 'hub-free', assignee: '' }],
              has_more: true,
              next_cursor: 'c2'
            }
          : {
              items: [
                abandoned,
                { ...abandoned, id: 'hub-gate', issue_type: 'gate' }
              ],
              has_more: false
            }
      )
  });
  const claims = await heldClaims(directory, 'project-1', 'http://core', send);
  assert.deepEqual(
    claims.map((c) => [c.id, c.holder, c.dispatched, c.pr]),
    [
      ['hub-aki', 'pro/codex/671beb9b69f9', false, '3276'],
      ['hub-new', 'air/claude/abc', true, undefined]
    ]
  );
  assert.equal(calls.length, 2);
  assert.match(
    calls[0].path,
    /status=in_progress&status=open&status=blocked&status=deferred/
  );
  assert.match(calls[1].path, /cursor=c2/);
  assert.equal(calls[0].headers.get('Authorization'), 'Bearer internal');
  assert.equal(calls[0].headers.get('Bd-Project-Id'), 'project-1');
});

test('a release is one write, fenced on the revision and holder core just read, never force', async (t) => {
  const directory = await hub(t);
  const { send, calls } = core({
    'GET issues/hub-aki': () =>
      Response.json({ ...abandoned, revision: '-42' }),
    'PATCH issues/hub-aki': () => Response.json({})
  });
  const choice = {
    id: 'hub-aki',
    holder: abandoned.assignee,
    updated: abandoned.updated_at,
    reason: ' holder idle\nsince Dec 17 '
  };
  assert.equal(
    await releaseClaim(directory, 'p', choice, 'http://core', send),
    'released'
  );
  assert.deepEqual(
    calls.map((c) => c.method + ' ' + c.path),
    ['GET issues/hub-aki', 'PATCH issues/hub-aki']
  );
  assert.deepEqual(calls[1].body, {
    actor: OWNER_RELEASE_ACTOR,
    expected_version: '-42',
    expected_assignee: abandoned.assignee,
    patch: {
      assignee: '',
      append_notes:
        "Released pro/codex/671beb9b69f9's claim (owner via /admin): holder idle since Dec 17"
    }
  });
});

test('a release reopens work in progress but never unblocks a blocked bead', async (t) => {
  const directory = await hub(t);
  for (const [status, patched] of [
    ['in_progress', 'open'],
    ['blocked', undefined],
    ['deferred', undefined]
  ]) {
    const { send, calls } = core({
      'GET issues/hub-aki': () =>
        Response.json({ ...abandoned, status, revision: '1' }),
      'PATCH issues/hub-aki': () => Response.json({})
    });
    const choice = {
      id: 'hub-aki',
      holder: abandoned.assignee,
      updated: abandoned.updated_at
    };
    assert.equal(
      await releaseClaim(directory, 'p', choice, 'http://core', send),
      'released'
    );
    assert.equal(calls[1].body.patch.assignee, '');
    assert.equal(calls[1].body.patch.status, patched);
  }
});

test('a release writes nothing when the claim moved or was taken again since the page loaded', async (t) => {
  const directory = await hub(t);
  const choice = {
    id: 'hub-aki',
    holder: abandoned.assignee,
    updated: abandoned.updated_at
  };
  for (const now of [
    { ...abandoned, assignee: 'air/claude/other' },
    // The same holder released and claimed again: claiming keeps started_at
    // but writes the row, so updated_at moves (Codex review on #242).
    { ...abandoned, updated_at: '2026-12-19T10:00:00Z' },
    { ...abandoned, status: 'closed' }
  ]) {
    const { send, calls } = core({
      'GET issues/hub-aki': () => Response.json({ ...now, revision: '1' })
    });
    assert.equal(
      await releaseClaim(directory, 'p', choice, 'http://core', send),
      'moved',
      'A release must compare the holder and updated_at the page showed before writing (claims.js releaseClaim)'
    );
    assert.deepEqual(
      calls.map((c) => c.method),
      ['GET']
    );
  }
  // A write between the read and the release loses core's compare-and-set.
  const raced = core({
    'GET issues/hub-aki': () => Response.json({ ...abandoned, revision: '1' }),
    'PATCH issues/hub-aki': () =>
      Response.json({ code: 'precondition_failed' }, { status: 409 })
  });
  assert.equal(
    await releaseClaim(directory, 'p', choice, 'http://core', raced.send),
    'moved'
  );
  // A form without a holder, last write or valid id never reaches core.
  const idle = core({});
  for (const bad of [
    { ...choice, holder: ' ' },
    { ...choice, updated: '' },
    { ...choice, id: '../x' }
  ])
    assert.equal(
      await releaseClaim(directory, 'p', bad, 'http://core', idle.send),
      'missing'
    );
  assert.equal(idle.calls.length, 0);
});

test('the owner page lists claims and releases one only with the confirm box ticked', async (t) => {
  const directory = await hub(t);
  /** @type {object[]} */
  const released = [];
  /** @type {'released'|'moved'} */
  let outcome = 'released';
  const admin = administration(
    directory,
    {},
    () => [],
    () => false,
    async () => [],
    async () => [],
    async () => [
      {
        id: 'hub-aki',
        title: 'Confirm <launch> hang',
        status: 'open',
        holder: 'pro/codex/671beb9b69f9',
        started: '2026-12-15T09:50:04Z',
        updated: '2026-12-17T10:00:00Z',
        dispatched: true,
        pr: '3276'
      }
    ],
    async (choice) => {
      released.push(choice);
      return outcome;
    }
  );
  const app = createGatewayApp();
  app.all('/admin', (req, res) => admin.handle(req, res));
  const server = createGatewayServer(app).listen(0, LOOPBACK);
  t.after(() => {
    server.close();
    server.closeAllConnections();
  });
  await once(server, 'listening');
  const addr = server.address();
  assert(addr && typeof addr === 'object');
  const url = 'http://' + LOOPBACK + ':' + addr.port + '/admin';
  const page = await (await fetch(url + '?view=manage')).text();
  assert.match(page, /<h2>Claimed work<\/h2>/);
  assert.doesNotMatch(page, /How work flows/, 'agents read flow, from tasks');
  assert.match(page, /pro\/codex\/671beb9b69f9 · claimed \d+ days ago/);
  assert.match(page, /Confirm &lt;launch&gt; hang/);
  assert.match(page, /may be picked up again at once/);
  assert.match(page, /Names PR 3276/);
  assert.match(page, /name="updated" value="2026-12-17T10:00:00Z"/);
  /** @param {string} body */
  const post = (body) =>
    fetch(url, { method: 'POST', body, redirect: 'manual' });
  const form =
    'action=release&id=hub-aki&holder=pro%2Fcodex%2F671beb9b69f9&updated=2026-12-17T10%3A00%3A00Z&reason=idle';
  assert.equal((await post(form)).status, 400, 'release needs the confirm box');
  assert.equal(released.length, 0);
  assert.equal((await post(form + '&confirm=yes')).status, 303);
  assert.deepEqual(released, [
    {
      id: 'hub-aki',
      holder: 'pro/codex/671beb9b69f9',
      updated: '2026-12-17T10:00:00Z',
      reason: 'idle'
    }
  ]);
  outcome = 'moved';
  const moved = await post(form + '&confirm=yes');
  assert.equal(moved.status, 409);
  assert.match(await moved.text(), /Nothing was released/);
});

test('the inbox counts work separately from human gates and refuses partial totals', async (t) => {
  const directory = await hub(t);
  const now = Date.now();
  const { send, calls } = core({
    'GET issues': () =>
      Response.json({
        items: [
          { ...abandoned, status: 'in_progress' },
          { ...abandoned, status: 'closed' },
          { ...abandoned, status: 'closed', issue_type: 'gate' },
          { ...abandoned, status: 'in_progress', issue_type: 'gate' }
        ],
        has_more: false
      })
  });
  const result = await workUpdate(directory, 'project', 'http://core', send);
  assert.deepEqual(result, { active: [abandoned.title], closed: 1 });
  assert.equal(calls.length, 2);
  assert.ok(
    calls.every(
      (c) => c.method === 'GET' && c.headers.get('Bd-Project-Id') === 'project'
    )
  );
  const closed = calls.find((c) => c.path.includes('status=closed'));
  assert(closed);
  const after = Date.parse(
    new URL('http://core/' + closed.path).searchParams.get('closed_after') ?? ''
  );
  assert(after >= now - 86400000 && after <= Date.now() - 86400000);
  const truncated = core({
    'GET issues': () => Response.json({ items: [], has_more: true })
  });
  await assert.rejects(
    workUpdate(directory, 'project', 'http://core', truncated.send),
    /Incomplete/
  );
});

/** @param {import('node:test').TestContext} t
 * @param {object[]} pages */
async function listClaims(t, pages) {
  const { send } = core({ 'GET issues': () => Response.json(pages.shift()) });
  return heldClaims(await hub(t), 'project', 'http://core', send);
}

test('overlapping claim pages show a transferred task once with the latest holder', async (t) => {
  const claims = await listClaims(t, [
    { items: [abandoned], has_more: true, next_cursor: 'a' },
    { items: [{ ...abandoned, assignee: 'new' }] }
  ]);
  assert.deepEqual(
    claims.map((c) => c.holder),
    ['new']
  );
});

test('a later unassigned row removes an obsolete release action', async (t) => {
  const claims = await listClaims(t, [
    { items: [abandoned], has_more: true, next_cursor: 'a' },
    { items: [{ ...abandoned, assignee: null }] }
  ]);
  assert.deepEqual(claims, []);
});

test('a closed task with a lingering assignee is never offered for release', async (t) => {
  assert.deepEqual(
    await listClaims(t, [{ items: [{ ...abandoned, status: 'closed' }] }]),
    []
  );
});

test('a whitespace holder cannot create a release action that always fails', async (t) => {
  assert.deepEqual(
    await listClaims(t, [{ items: [{ ...abandoned, assignee: '  ' }] }]),
    []
  );
});

test('a stalled claim scan reports incomplete results instead of repeating release controls', async (t) => {
  const page = { items: [abandoned], has_more: true, next_cursor: 'one' };
  await assert.rejects(listClaims(t, [page, page]), /Incomplete/);
});

test('a missing continuation cannot turn a partial scan into an empty claim list', async (t) => {
  await assert.rejects(
    listClaims(t, [{ items: [], has_more: true }]),
    /Incomplete/
  );
});

test('a verification PR is surfaced when no primary PR is recorded', async (t) => {
  const [claim] = await listClaims(t, [
    { items: [{ ...abandoned, metadata: { verify_pr: 123 } }] }
  ]);
  assert.equal(claim.pr, '123');
});

test('a blank progress title falls back to the task ID', async (t) => {
  const { send } = core({
    'GET issues': () =>
      Response.json({
        items: [{ ...abandoned, title: '  ', status: 'in_progress' }]
      })
  });
  const result = await workUpdate(await hub(t), 'project', 'http://core', send);
  assert.deepEqual(result.active, [abandoned.id]);
});

const choice = {
  id: abandoned.id,
  holder: abandoned.assignee,
  updated: abandoned.updated_at
};

test('a wrong task snapshot cannot authorize a release even when holder and timestamp match', async (t) => {
  const { send, calls } = core({
    'GET issues/hub-aki': () =>
      Response.json({ ...abandoned, id: 'hub-other', revision: 'r' })
  });
  assert.equal(
    await releaseClaim(await hub(t), 'p', choice, 'http://core', send),
    'moved'
  );
  assert.equal(calls.length, 1);
});

test('a missing revision fence stops the release before PATCH', async (t) => {
  const { send, calls } = core({
    'GET issues/hub-aki': () => Response.json({ ...abandoned, revision: '' })
  });
  await assert.rejects(
    releaseClaim(await hub(t), 'p', choice, 'http://core', send),
    /revision/
  );
  assert.equal(calls.length, 1);
});

test('an empty gateway token stops a release locally', async (t) => {
  const directory = await hub(t);
  await writeFile(join(directory, 'gateway-token'), '  \n');
  const { send, calls } = core({});
  await assert.rejects(
    releaseClaim(directory, 'p', choice, 'http://core', send),
    /token/
  );
  assert.equal(calls.length, 0);
});

test('a removed task reports missing without attempting to recreate it', async (t) => {
  const { send, calls } = core({});
  assert.equal(
    await releaseClaim(await hub(t), 'p', choice, 'http://core', send),
    'missing'
  );
  assert.deepEqual(
    calls.map((c) => c.method),
    ['GET']
  );
});

test('a failed release write neither retries nor exposes core detail', async (t) => {
  const { send, calls } = core({
    'GET issues/hub-aki': () => Response.json({ ...abandoned, revision: 'r' }),
    'PATCH issues/hub-aki': () =>
      new Response('private failure', { status: 503 })
  });
  await assert.rejects(
    releaseClaim(await hub(t), 'p', choice, 'http://core', send),
    { message: 'Core refused the release: 503' }
  );
  assert.deepEqual(
    calls.map((c) => c.method),
    ['GET', 'PATCH']
  );
});

test('a release reason cannot end with a broken character in the task notes', async (t) => {
  const { send, calls } = core({
    'GET issues/hub-aki': () => Response.json({ ...abandoned, revision: 'r' }),
    'PATCH issues/hub-aki': () => Response.json({})
  });
  const prefix = 'x'.repeat(499);
  await releaseClaim(
    await hub(t),
    'p',
    { ...choice, reason: prefix + '🌎' },
    'http://core',
    send
  );
  assert.ok(calls[1].body.patch.append_notes.endsWith(': ' + prefix));
});
