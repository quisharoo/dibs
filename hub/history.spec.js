import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { mountCli, mountSpaceCli } from './cli.js';
import { historyQuery, historyReader } from './history.js';
import { LOOPBACK, createGatewayApp, createGatewayServer } from './http.js';

const row = {
  created_at: '2027-01-02T15:30:18Z',
  actor: 'hel/ops-sync/1',
  event_type: 'label_removed',
  old_value: 'parked',
  new_value: '',
  comment: null
};

test('only a bead id and a bounded limit reach the query', () => {
  assert.match(
    historyQuery('hub-1iir.7', 5),
    /issue_id = 'hub-1iir\.7' .* LIMIT 6$/
  );
  for (const id of ["x' OR '1'='1", "x'", 'a b', 'a;b', 'a\\', '-C', ''])
    assert.throws(() => historyQuery(id, 5));
  for (const limit of [0, 201, 1.5, NaN])
    assert.throws(() => historyQuery('hub-1', limit));
});

test('one read runs at a time, a failure frees the next and the queue is bounded', async () => {
  let running = 0;
  let most = 0;
  let calls = 0;
  const read = historyReader('work', async () => {
    most = Math.max(most, ++running);
    await new Promise((done) => setTimeout(done, 2));
    running--;
    if (calls++ === 0) throw new Error('bd failed');
    return JSON.stringify([row, row]);
  });
  const results = await Promise.allSettled(
    Array.from({ length: 10 }, () => read('hub-1', 1))
  );
  assert.equal(most, 1);
  assert.equal(calls, 8);
  assert.equal(results.filter((r) => r.status === 'rejected').length, 3);
  assert.deepEqual(await read('hub-1', 1), {
    id: 'hub-1',
    truncated: true,
    items: [
      {
        at: row.created_at,
        actor: row.actor,
        event: 'label_removed',
        from: 'parked'
      }
    ]
  });
});

test('history needs show access, an existing bead and its own space', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'history-'));
  const keys = { reader: '', lister: '' };
  /** @type {Record<string, object>} */
  const registry = {};
  for (const [name, tools, house] of /** @type {const} */ ([
    ['reader', ['issues.get'], ['show']],
    ['lister', ['issues.list', 'events.list'], ['list']]
  ])) {
    keys[name] = randomBytes(32).toString('hex');
    registry[name] = {
      sha256: createHash('sha256').update(keys[name]).digest('hex'),
      tools,
      grants: { house }
    };
  }
  await writeFile(join(directory, 'cli.json'), JSON.stringify(registry));
  await writeFile(join(directory, 'gateway-token'), 'internal');
  /** @type {string[]} */
  const core = [];
  /** @type {string[]} */
  const reads = [];
  let broken = false;
  /** @type {typeof fetch} */
  const send = async (url, init) => {
    assert.equal(init?.method, 'GET');
    core.push(String(url));
    return String(url).endsWith('/hub-none')
      ? Response.json({ code: 'not_found' }, { status: 404 })
      : Response.json({ id: 'hub-1' });
  };
  /** @param {string} space */
  const history =
    (space) =>
    /**
     * @param {string} id
     * @param {number} limit
     */
    async (id, limit) => {
      reads.push([space, id, limit].join(' '));
      if (broken) throw new Error('secret detail');
      return { id, truncated: false, items: [] };
    };
  const app = createGatewayApp();
  mountCli(app, directory, 'p', send, 'http://core', history('work'));
  mountSpaceCli(
    app,
    directory,
    {
      name: 'house',
      project: 'h',
      core: 'http://house',
      token: join(directory, 'gateway-token'),
      tools: ['list', 'show']
    },
    send,
    history('house')
  );
  const server = createGatewayServer(app).listen(0, LOOPBACK);
  t.after(async () => {
    server.close();
    server.closeAllConnections();
    await rm(directory, { force: true, recursive: true });
  });
  await once(server, 'listening');
  const address = server.address();
  assert(address && typeof address === 'object');
  /** @param {string} path */
  const call = (path, key = keys.reader, method = 'GET') =>
    fetch(`http://${LOOPBACK}:${address.port}${path}`, {
      method,
      headers: { Authorization: 'Bearer ' + key }
    });
  const path = '/v0/beads/issues/hub-1/history';
  assert.equal((await call(path, 'bad')).status, 401);
  for (const prefix of ['', '/house'])
    assert.equal((await call(prefix + path, keys.lister)).status, 403);
  assert.equal((await call(path, keys.reader, 'POST')).status, 403);
  assert.equal(
    (await call('/v0/beads/issues/a%27b/history')).status,
    403,
    'an encoded quote never matches the route'
  );
  for (const query of ['limit=0', 'limit=201', 'limit=1&limit=2', 'x=1'])
    assert.equal((await call(path + '?' + query)).status, 400);
  assert.deepEqual([core, reads], [[], []]);

  assert.equal((await call('/v0/beads/issues/hub-none/history')).status, 404);
  assert.deepEqual(reads, []);
  assert.equal((await call(path + '?limit=7')).status, 200);
  assert.equal((await call('/house' + path)).status, 200);
  assert.deepEqual(reads, ['work hub-1 7', 'house hub-1 50']);
  assert.deepEqual(core.slice(1), [
    'http://core/v0/beads/issues/hub-1',
    'http://house/v0/beads/issues/hub-1'
  ]);
  broken = true;
  const failed = await call(path);
  assert.equal(failed.status, 503);
  assert.doesNotMatch(await failed.text(), /secret/);
});
