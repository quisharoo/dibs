import assert from 'node:assert/strict';
import { test } from 'node:test';
import { deliver, inbox } from './reminders.js';

test('inbox delivery survives retries, respects cancellation and rechecks the schedule', async () => {
  const at = '2027-02-01T10:00:00Z';
  const row = {
    id: 'garden-1',
    title: 'Collect seeds',
    revision: 'r1',
    status: 'open',
    metadata: /** @type {Record<string,string>} */ ({ dibs_remind_at: at })
  };
  let writes = 0,
    offline = true;
  const scheduled = structuredClone(row);
  /** @type {import('./spaces.js').Space} */
  const space = {
    name: 'garden',
    tools: ['list_items'],
    gateway: async (_, actor, { path, method, params, body }) => {
      if (path === '/issues')
        return {
          items:
            params?.has_metadata_key === 'dibs_remind_at'
              ? [scheduled]
              : row.metadata.dibs_reminded_at
                ? [row]
                : []
        };
      if (method === 'GET') return row;
      if (offline) throw new Error('offline');
      const data = JSON.parse(JSON.stringify(body));
      assert.equal(data.expected_version, row.revision);
      assert.equal(data.actor, actor);
      assert.deepEqual(data.patch.metadata.unset, ['dibs_remind_at']);
      row.metadata = data.patch.metadata.set;
      writes++;
      return {};
    }
  };
  const now = Date.parse(at);
  await deliver(space, now - 1);
  await assert.rejects(deliver(space, now), /delivery failed/);
  assert.deepEqual(await inbox([space]), []);
  offline = false;
  row.metadata.dibs_remind_at = '2027-02-02T10:00:00Z';
  await deliver(space, now);
  delete row.metadata.dibs_remind_at;
  await deliver(space, now);
  assert.equal(writes, 0);
  row.metadata.dibs_remind_at = at;
  await deliver(space, now);
  await deliver(space, now + 1000);
  assert.equal(writes, 1);
  assert.deepEqual(await inbox([space]), [
    '2027-02-01T10:00:00.000Z · garden · Collect seeds'
  ]);
});

const now = Date.parse('2027-01-01T10:00:00Z');
const due = {
  id: 'list-a',
  title: 'Seed order',
  status: 'open',
  revision: 'new',
  metadata: { dibs_remind_at: '2027-01-01T11:00:00+01:00' }
};

/** @param {import('./tools.js').Gateway} gateway
 * @param {string} [name] */
const board = (gateway, name = 'garden') => ({
  name,
  tools: ['list_items'],
  gateway
});

/** @param {string} at */
const delivered = (at) => ({ ...due, metadata: { dibs_reminded_at: at } });

test('inbox orders reminders across spaces by instant while retaining the original time', async () => {
  const early = '2027-01-01T12:00:00+03:00',
    late = '2027-01-01T10:00:00Z';
  const lines = await inbox([
    board(async () => ({ items: [delivered(early)] })),
    board(async () => ({ items: [delivered(late)] }), 'home')
  ]);
  assert.deepEqual(lines, [
    late + ' · home · Seed order',
    early + ' · garden · Seed order'
  ]);
});

test('overlapping pages show the latest reminder once and accept a null final cursor', async () => {
  const item = delivered('2027-01-01T10:00:00Z');
  const space = board(async (_, actor, { params }) => {
    assert.equal(actor, 'dibs-reminder');
    assert.equal(params?.has_metadata_key, 'dibs_reminded_at');
    return params?.cursor === 'second'
      ? { items: [{ ...item, title: 'Updated' }], next_cursor: null }
      : { items: [item], next_cursor: 'second' };
  });
  assert.deepEqual(await inbox([space]), [
    '2027-01-01T10:00:00Z · garden · Updated'
  ]);
});

test('a stale inbox page cannot surface closed or still-pending reminders', async () => {
  const items = [
    due,
    { ...delivered('2027-01-01T10:00:00Z'), id: 'list-b', status: 'closed' }
  ];
  assert.deepEqual(await inbox([board(async () => ({ items }))]), []);
});

test('a scan missing its next cursor fails before any delivery', async () => {
  /** @type {string[]} */
  const calls = [];
  const space = board(async (_, __, { path }) => {
    calls.push(path);
    return { items: [due], has_more: true };
  });
  await assert.rejects(deliver(space, now), /Incomplete/);
  assert.deepEqual(calls, ['/issues']);
});

test('a cursor cycle aborts delivery before acting on a partial list', async () => {
  const cursors = ['one', 'two', 'one'];
  const space = board(async () => ({
    items: [due],
    next_cursor: cursors.shift()
  }));
  await assert.rejects(deliver(space, now), /Repeated/);
});

test('unreadable and future schedules do not trigger individual task reads', async () => {
  const items = ['invalid', '2027-01-01T10:00:00.001Z'].map((at, i) => ({
    ...due,
    id: 'list-' + i,
    metadata: { dibs_remind_at: at }
  }));
  await deliver(
    board(async (_, __, { path }) => {
      assert.equal(path, '/issues');
      return { items };
    }),
    now
  );
});

test('an offset deadline fires at the exact instant using the fresh revision and hub time', async () => {
  /** @type {object[]} */
  const writes = [];
  await deliver(
    board(async (name, actor, request) => {
      if (request.path === '/issues')
        return { items: [{ ...due, revision: 'old' }] };
      if (request.method === 'GET') return due;
      writes.push({ name, actor, ...request });
    }),
    now
  );
  assert.deepEqual(writes, [
    {
      name: 'update_items',
      actor: 'dibs-reminder',
      method: 'PATCH',
      path: '/issues/list-a',
      body: {
        actor: 'dibs-reminder',
        expected_version: 'new',
        patch: {
          metadata: {
            set: { dibs_reminded_at: new Date(now).toISOString() },
            unset: ['dibs_remind_at']
          }
        }
      }
    }
  ]);
});

test('a task closed after discovery cannot receive a reminder', async () => {
  await deliver(
    board(async (_, __, { path, method }) => {
      assert.equal(method, 'GET');
      return path === '/issues'
        ? { items: [due] }
        : { ...due, status: 'closed' };
    }),
    now
  );
});

test('a mismatched detail response cannot deliver against another item', async () => {
  await deliver(
    board(async (_, __, { path, method }) => {
      assert.equal(method, 'GET');
      return path === '/issues' ? { items: [due] } : { ...due, id: 'list-b' };
    }),
    now
  );
});

test('missing revision fails delivery without issuing an unfenced patch', async () => {
  let writes = 0;
  await assert.rejects(
    deliver(
      board(async (_, __, { path, method }) => {
        if (method === 'PATCH') writes++;
        return path === '/issues' ? { items: [due] } : { ...due, revision: '' };
      }),
      now
    ),
    AggregateError
  );
  assert.equal(writes, 0);
});

test('one failed delivery does not starve later items or obscure other failures', async () => {
  const items = ['a', 'b', 'c'].map((s) => ({ ...due, id: 'list-' + s }));
  /** @type {string[]} */
  const attempts = [];
  const space = board(async (_, __, { path, method }) => {
    if (path === '/issues') return { items };
    if (method === 'GET') return items.find((item) => path.endsWith(item.id));
    attempts.push(path);
    if (!path.endsWith('b')) throw Error(path);
  });
  await assert.rejects(
    deliver(space, now),
    (e) => e instanceof AggregateError && e.errors.length === 2
  );
  assert.deepEqual(
    attempts,
    items.map((i) => '/issues/' + i.id)
  );
});

test('an item on two schedule pages gets only one delivery attempt per scan', async () => {
  let writes = 0;
  await deliver(
    board(async (_, __, { path, method, params }) => {
      if (path === '/issues')
        return {
          items: [due],
          next_cursor: params?.cursor ? undefined : 'page2'
        };
      if (method === 'GET') return due;
      writes++;
    }),
    now
  );
  assert.equal(writes, 1);
});
