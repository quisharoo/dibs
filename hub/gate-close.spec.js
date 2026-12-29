// Only the owner answers a human gate (policy human_gate_close). An agent's
// credential asks and reads; the owner page answers. A core stand-in keeps
// the gates and their blocked work, so every path meets the same state.
import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { administration } from './admin.js';
import { mountCli } from './cli.js';
import { openHumanGates } from './gates.js';
import { LOOPBACK, createGatewayApp, createGatewayServer } from './http.js';
import { resolveWithCore } from './inbox.js';
import {
  gateRefusal,
  loadPolicy,
  optionalPolicy,
  policyPath,
  settles
} from './policy.js';
import { ToolError, createGateway, invokeTool } from './tools.js';

/** @import { TestContext } from 'node:test' */

const RULE = /Only the owner answers a human gate, on the owner page/;
const ASK = {
  kind: 'decision',
  authority: 'permission',
  question: 'Ship it?',
  why: 'The review is complete.',
  you_do: 'nothing, just decide',
  options: [
    { label: 'Ship', outcome: 'Release now.', recommended: true },
    { label: 'Wait', outcome: 'Hold the release.' }
  ]
};

/**
 * Enough of core for gates: issues, blocking edges, close, patch and ready.
 *
 * @param {TestContext} t
 */
async function core(t) {
  /** @type {Map<string, Record<string, any>>} */
  const issues = new Map();
  /** @type {{issue_id: string, depends_on_id: string}[]} */
  let edges = [];
  let next = 0;
  /** @param {string} id */
  const ready = (id) =>
    issues.get(id)?.status === 'open' &&
    !edges.some(
      (e) =>
        e.issue_id === id && issues.get(e.depends_on_id)?.status !== 'closed'
    );
  /**
   * @param {Record<string, any>} issue
   * @param {string} [reason]
   */
  const close = (issue, reason) => {
    issue.status = 'closed';
    issue.close_reason = reason ?? '';
    issue.revision = String(++next);
  };
  const server = createServer(async (request, response) => {
    let raw = '';
    for await (const chunk of request) raw += chunk;
    const body = raw ? JSON.parse(raw) : {};
    const url = new URL(request.url ?? '', 'http://core');
    const path = decodeURIComponent(url.pathname.slice('/v0/beads'.length));
    /**
     * @param {unknown} value
     * @param {number} [status]
     */
    const reply = (value, status = 200) => {
      response.writeHead(status, { 'Content-Type': 'application/json' });
      response.end(JSON.stringify(value));
    };
    const one = /^\/issues\/([^/:]+)(:close)?$/.exec(path);
    if (request.method === 'POST' && path === '/issues') {
      const id = 'hub-' + ++next;
      const { dependencies = [], actor, ...fields } = body;
      issues.set(id, {
        id,
        status: 'open',
        revision: String(next),
        created_by: actor,
        labels: [],
        notes: '',
        ...fields
      });
      for (const { target_id, reverse } of dependencies)
        edges.push(
          reverse
            ? { issue_id: target_id, depends_on_id: id }
            : { issue_id: id, depends_on_id: target_id }
        );
      return reply(issues.get(id), 201);
    }
    if (request.method === 'GET' && path === '/issues')
      return reply({
        has_more: false,
        items: [...issues.values()].filter(
          (i) => i.issue_type === url.searchParams.get('type')
        )
      });
    if (request.method === 'POST' && path === '/issues:batchClose') {
      for (const { id, reason } of body.items)
        close(issues.get(id) ?? {}, reason);
      return reply({ outcomes: [] });
    }
    if (request.method === 'POST' && path === '/issues:batchGet')
      return reply({
        issues: body.ids.map((/** @type {string} */ id) => issues.get(id)),
        missing: []
      });
    if (request.method === 'POST' && path === '/issues:batchApply') {
      const items = [];
      for (const item of body.items) {
        const edit = item[item.kind];
        const issue = issues.get(edit.target.id);
        if (!issue) return reply({}, 404);
        if (item.close) close(issue, item.close.reason);
        else if (item.update) {
          const { labels, append_notes, ...patch } = edit.patch;
          Object.assign(issue, patch);
          if (labels?.add) issue.labels.push(...labels.add);
          if (append_notes) issue.notes += append_notes;
        }
        items.push({ kind: item.kind, issue_id: issue.id, changed: true });
      }
      return reply({ items });
    }
    if (request.method === 'POST' && path === '/dependencies:remove') {
      const before = edges.length;
      edges = edges.filter(
        (e) =>
          e.issue_id !== body.issue_id || e.depends_on_id !== body.depends_on_id
      );
      return reply({ removed: edges.length < before });
    }
    const issue = one && issues.get(one[1]);
    if (!one || !issue) return reply({ detail: 'not found' }, 404);
    if (request.method === 'GET')
      return reply({
        ...issue,
        dependents: edges
          .filter((e) => e.depends_on_id === issue.id)
          .map((e) => ({ id: e.issue_id, dependency_type: 'blocks' }))
      });
    if (request.method === 'POST' && one[2]) {
      close(issue, body.reason);
      return reply(issue);
    }
    if (request.method === 'PATCH') {
      const { add_labels = [], append_notes, ...patch } = body.patch;
      Object.assign(issue, patch, {
        labels: [...issue.labels, ...add_labels],
        notes: [issue.notes, append_notes].filter(Boolean).join('\n'),
        revision: String(++next)
      });
      return reply(issue);
    }
    return reply({ detail: 'unsupported' }, 400);
  }).listen(0, LOOPBACK);
  await once(server, 'listening');
  const address = server.address();
  assert(address && typeof address === 'object');
  const directory = await mkdtemp(join(tmpdir(), 'gate-close-'));
  await writeFile(join(directory, 'gateway-token'), 'internal');
  t.after(async () => {
    server.close();
    server.closeAllConnections();
    await rm(directory, { force: true, recursive: true });
  });
  /** @param {object} policy */
  const policy = (policy) =>
    writeFile(join(directory, 'policy.json'), JSON.stringify(policy));
  return {
    issues,
    ready,
    directory,
    policy,
    port: address.port,
    base: 'http://' + LOOPBACK + ':' + address.port,
    // What an MCP or automation client reaches.
    gateway: createGateway(
      join(directory, 'gateway-token'),
      'workspace',
      address.port,
      join(directory, 'policy.json')
    )
  };
}

/**
 * An agent files a task and asks the owner about it.
 *
 * @param {Awaited<ReturnType<typeof core>>} hub
 */
async function ask(hub) {
  const task = /** @type {{id: string}} */ (
    await invokeTool(hub.gateway, 'create', 'pro', {
      title: 'Release the build',
      description: 'Ship the checked build.'
    })
  );
  const gate = /** @type {{id: string}} */ (
    await invokeTool(hub.gateway, 'gate', 'pro', {
      blocks: task.id,
      reason: ASK
    })
  );
  assert.equal(hub.ready(task.id), false, 'the gate blocks its task');
  return { task: task.id, gate: gate.id };
}

/**
 * The owner page, wired as enroll.js wires it, answering against this core.
 *
 * @param {Awaited<ReturnType<typeof core>>} hub
 * @param {string} form
 */
async function ownerPage(hub, form) {
  const admin = administration(
    hub.directory,
    {},
    () => [],
    () => false,
    (options) => openHumanGates(hub.directory, hub.base, fetch, options),
    undefined,
    undefined,
    undefined,
    undefined,
    (options, ...answer) =>
      resolveWithCore({ ...options, core: hub.base }, ...answer)
  );
  let status = 200;
  const res = {
    locals: { raw_body: Buffer.from(form) },
    /** @param {number} code */
    status(code) {
      status = code;
      return res;
    },
    /** @param {number} code */
    sendStatus(code) {
      status = code;
    },
    /** @param {number} code */
    redirect(code) {
      status = code;
    },
    send() {}
  };
  await admin.handle(
    /** @type {any} */ ({ method: 'POST' }),
    /** @type {any} */ (res),
    undefined,
    undefined,
    'colm'
  );
  return status;
}

test('by default a hub keeps letting clients close human gates', async (t) => {
  const hub = await core(t);
  const { gate, task } = await ask(hub);
  await invokeTool(hub.gateway, 'close', 'pro', { id: gate, reason: 'Moot' });
  assert.equal(hub.issues.get(gate)?.status, 'closed');
  assert.equal(hub.ready(task), true);
  assert.equal(
    await gateRefusal({}, 'POST', `/issues/${gate}:close`, {}, async () => {
      throw new Error('an unset policy reads nothing');
    }),
    undefined
  );
});

test('an agent asks and reads but cannot settle a human gate; the owner page can', async (t) => {
  const hub = await core(t);
  await hub.policy({ human_gate_close: 'owner' });
  const { gate, task } = await ask(hub);
  const refused = (/** @type {Promise<unknown>} */ call) =>
    assert.rejects(
      call,
      (error) =>
        error instanceof ToolError &&
        error.status === 403 &&
        RULE.test(error.message) &&
        error.message.includes('human_gate_close in policy.json') &&
        error.message.includes(`dibs comment ${gate}`)
    );
  // Every write that would settle it: close, a status change, unblocking the
  // task, and both batch forms.
  await refused(
    invokeTool(hub.gateway, 'close', 'pro', { id: gate, reason: 'Go' })
  );
  await refused(
    invokeTool(hub.gateway, 'dep_remove', 'pro', { id: task, depends_on: gate })
  );
  await refused(invokeTool(hub.gateway, 'defer', 'pro', { id: gate }));
  await refused(
    hub.gateway('close_batch', 'pro', {
      method: 'POST',
      path: '/issues:batchClose',
      body: { actor: 'pro', Items: [{ ID: gate, reason: 'Go' }] }
    })
  );
  for (const item of [
    { kind: 'close', close: { target: { id: gate } } },
    {
      kind: 'update',
      update: { target: { id: gate }, Patch: { Status: 'closed' } }
    }
  ])
    await refused(
      hub.gateway('apply', 'pro', {
        method: 'POST',
        path: '/issues:batchApply',
        body: { actor: 'pro', items: [item] }
      })
    );
  assert.equal(hub.issues.get(gate)?.status, 'open');
  assert.equal(hub.ready(task), false, 'the task still waits for the owner');

  // Agents keep every other write, on the gate and off it.
  await invokeTool(hub.gateway, 'update', 'pro', {
    id: gate,
    expected_version: hub.issues.get(gate)?.revision,
    priority: 1
  });
  assert.equal(hub.issues.get(gate)?.priority, 1);
  const other = /** @type {{id: string}} */ (
    await invokeTool(hub.gateway, 'create', 'pro', {
      title: 'Another task',
      description: 'Ordinary work.'
    })
  );
  await invokeTool(hub.gateway, 'close', 'pro', {
    id: other.id,
    reason: 'Done'
  });
  assert.equal(hub.issues.get(other.id)?.status, 'closed');

  // The owner answers on the page. A stale or unknown form changes nothing.
  assert.equal(await ownerPage(hub, `action=answer&id=${gate}&pick=0`), 409);
  // The page keys an answer to the gate text it showed (admin.js gateVersion).
  const version = createHash('sha256')
    .update(JSON.stringify([gate, hub.issues.get(gate)?.description]))
    .digest('hex');
  assert.equal(
    await ownerPage(hub, `action=answer&id=${gate}&version=${version}&pick=0`),
    303
  );
  const closed = /** @type {{status: string, close_reason: string}} */ (
    await invokeTool(hub.gateway, 'show', 'pro', { id: gate })
  );
  assert.equal(closed.status, 'closed');
  assert.equal(
    closed.close_reason,
    'Accepted the recommendation: Ship. Release now. (answered by colm)'
  );
  const waiting = hub.issues.get(task);
  assert.match(waiting?.notes, /Accepted the recommendation: Ship/);
  assert.deepEqual(waiting?.labels, ['dispatch']);
  assert.equal(hub.ready(task), true, 'the answer unblocks the task');
  // An answered gate is history: closing it again is core's business.
  await invokeTool(hub.gateway, 'close', 'pro', { id: gate, reason: 'Again' });
});

test('the native CLI route refuses the same writes with the same rule', async (t) => {
  const hub = await core(t);
  await hub.policy({ human_gate_close: 'owner' });
  const { gate, task } = await ask(hub);
  const token = randomBytes(32).toString('hex');
  await writeFile(
    join(hub.directory, 'cli.json'),
    JSON.stringify({
      desk: {
        sha256: createHash('sha256').update(token).digest('hex'),
        tools: [
          'issues.get',
          'issues.update',
          'issues.close',
          'issues.batchClose',
          'issues.batchApply',
          'dependencies.remove'
        ]
      }
    })
  );
  const app = createGatewayApp();
  mountCli(app, hub.directory, 'workspace', fetch, hub.base);
  const server = createGatewayServer(app).listen(0, LOOPBACK);
  t.after(() => {
    server.close();
    server.closeAllConnections();
  });
  await once(server, 'listening');
  const address = server.address();
  assert(address && typeof address === 'object');
  /**
   * @param {string} path
   * @param {object} [body]
   * @param {string} [method]
   */
  const call = (path, body, method = 'POST') =>
    fetch('http://' + LOOPBACK + ':' + address.port + '/v0/beads/' + path, {
      method,
      headers: {
        Authorization: 'Bearer ' + token,
        'Bd-Project-Id': 'workspace'
      },
      body: body && JSON.stringify(body)
    });
  for (const [path, body, method] of /** @type {const} */ ([
    [`issues/${gate}:close`, { reason: 'Colm said yes in chat' }],
    ['issues:batchClose', { items: [{ id: gate }] }],
    ['issues:batchApply', { items: [{ close: { target: { id: gate } } }] }],
    [`issues/${gate}`, { patch: { status: 'closed' } }, 'PATCH'],
    ['dependencies:remove', { issue_id: task, depends_on_id: gate }]
  ])) {
    const reply = await call(path, body, method);
    assert.equal(reply.status, 403, path);
    const problem = await reply.json();
    assert.equal(problem.code, 'permission_denied');
    assert.match(problem.detail, RULE);
  }
  assert.equal(hub.issues.get(gate)?.status, 'open');
  assert.equal(hub.ready(task), false);
  // Reading the gate, and closing ordinary work, still pass.
  assert.equal((await call(`issues/${gate}`, undefined, 'GET')).status, 200);
  assert.equal(
    (await call(`issues/${task}:close`, { reason: 'Done' })).status,
    200
  );
  // Without the policy file the same credential closes the gate, as before.
  await hub.policy({});
  assert.equal(
    (await call(`issues/${gate}:close`, { reason: 'Moot' })).status,
    200
  );
});

test('a custom space cannot turn it on, because the owner page answers only work gates', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'gate-close-'));
  t.after(() => rm(directory, { force: true, recursive: true }));
  for (const space of ['work', 'garden'])
    await writeFile(
      policyPath(directory, space),
      JSON.stringify({ human_gate_close: 'owner' })
    );
  assert.equal(
    (await loadPolicy(policyPath(directory, 'work'))).human_gate_close,
    'owner'
  );
  await assert.rejects(
    loadPolicy(policyPath(directory, 'garden')),
    /work queue only/
  );
  await assert.rejects(
    optionalPolicy(policyPath(directory, 'garden')),
    /work queue only/
  );
});

test('a gate that cannot be read is not settled on a guess', async () => {
  await assert.rejects(
    gateRefusal(
      { human_gate_close: 'owner' },
      'POST',
      '/issues/hub-1:close',
      {},
      async () => {
        throw new Error('core is down');
      }
    ),
    /core is down/
  );
  assert.deepEqual(settles('POST', '/issues/hub%2D1:close', {}), ['hub-1']);
  assert.deepEqual(
    settles('PATCH', '/issues/hub-1', { patch: { notes: 'x' } }),
    []
  );
  assert.deepEqual(settles('POST', '/issues/hub-1:claim', {}), []);
});
