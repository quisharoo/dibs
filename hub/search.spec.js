import assert from 'node:assert/strict';
import { test } from 'node:test';
import { RANK_LIMIT, rankedPage } from './views.js';

const search = { q: 'Plan', filters: { q: 'Plan' }, limit: 10 };
/** @param {string} id */
const task = (id) => ({ id, title: 'Plan' });

/** @param {object[]} items
 * @param {{limit?:number,cursor?:string}} [options] */
async function page(items, options) {
  return /** @type {{items:{id:string}[],next_cursor?:string}} */ (
    await rankedPage(async () => ({ items }), { ...search, ...options }, Error)
  );
}

test('whole words respect astral letters, combining marks, digits and underscores', async () => {
  const { items } = await page(
    ['𐐀plan', 'plan𐐀', 'plan\u0301', 'plan2', 'plan_', 'A plan!'].map(
      (title, i) => ({ title, id: String(i) })
    )
  );
  assert.equal(items[0].id, '5');
});

test('a later whole word outranks an earlier partial match in the same title', async () => {
  const { items } = await page([
    { id: 'a', title: 'plans' },
    { id: 'z', title: 'planning a plan' }
  ]);
  assert.equal(items[0].id, 'z');
});

test('equal instants in different zones page by ID even if the page size changes', async () => {
  const rows = [
    { ...task('z'), created_at: '2026-03-01T04:00:00+02:00' },
    { ...task('a'), created_at: '2026-03-01T02:00:00Z' },
    { ...task('b'), created_at: '2026-02-28T23:00:00Z' }
  ];
  const first = await page(rows, { limit: 1 });
  assert.equal(first.items[0].id, 'a');
  const rest = await page(rows.reverse(), { cursor: first.next_cursor });
  assert.deepEqual(
    rest.items.map((r) => r.id),
    ['z', 'b']
  );
});

test('missing and unreadable creation times do not outrank a dated result', async () => {
  const { items } = await page([
    task('b'),
    { ...task('a'), created_at: 'unknown' },
    { ...task('z'), created_at: '2025-01-01' }
  ]);
  assert.deepEqual(
    items.map((r) => r.id),
    ['z', 'a', 'b']
  );
});

test('overlapping pages keep one current copy of a task and rank its updated title', async () => {
  const result = await rankedPage(
    async (cursor) =>
      cursor
        ? { items: [task('a')] }
        : {
            items: [task('b'), { id: 'a', title: 'planner' }],
            next_cursor: 'second'
          },
    search,
    Error
  );
  assert.deepEqual(result, { items: [task('a'), task('b')], has_more: false });
});

test('an intermediate empty core page does not hide later results', async () => {
  const result = await rankedPage(
    async (cursor) =>
      cursor ? { items: [task('a')] } : { items: [], next_cursor: 'next' },
    search,
    Error
  );
  assert.deepEqual(result, { items: [task('a')], has_more: false });
});

test('a cycling core cursor stops before rereading a page', async () => {
  const cursors = ['a', 'b', 'a'];
  await assert.rejects(
    rankedPage(
      async () => ({ items: [], next_cursor: cursors.shift() }),
      search,
      Error
    ),
    /stalled/
  );
});

test('an incomplete page without continuation cannot be reported as a final result', async () => {
  await assert.rejects(
    rankedPage(async () => ({ items: [], has_more: true }), search, Error),
    /stalled/
  );
});

test('unidentified results cannot silently collapse into one task', async () => {
  await assert.rejects(
    page([{ title: 'plan' }, { title: 'plans' }]),
    /task ID/
  );
});

test('a moving result set cannot defeat the ranking budget with duplicate IDs', async () => {
  let reads = 0;
  const result = await rankedPage(
    async () => ({
      items: Array.from({ length: 100 }, (_, i) => task(String(i))),
      next_cursor: ++reads <= RANK_LIMIT / 100 ? String(reads) : undefined
    }),
    search,
    Error
  );
  assert.equal(result, undefined);
  assert.equal(reads, RANK_LIMIT / 100);
});

test('an exact fit still ranks the last match ahead of less relevant results', async () => {
  const rows = Array.from({ length: RANK_LIMIT }, (_, i) => task(String(i)));
  rows[rows.length - 1].id = 'plan';
  assert.equal((await page(rows)).items[0].id, 'plan');
});

test('a continued search can grow past the initial budget without changing order', async () => {
  const rows = Array.from({ length: RANK_LIMIT + 1 }, (_, i) =>
    task(String(i).padStart(4, '0'))
  );
  const { next_cursor } = await page(rows.slice(0, 2), { limit: 1 });
  const rest = await page(rows, { cursor: next_cursor });
  assert.equal(rest.items[0].id, '0001');
});

test('an unfinishable search asks for narrower filters instead of switching order midstream', async () => {
  const { next_cursor } = await page([task('a'), task('b')], { limit: 1 });
  await assert.rejects(
    page(
      Array.from({ length: 2 * RANK_LIMIT + 1 }, (_, i) => task(String(i))),
      { cursor: next_cursor }
    ),
    /Narrow/
  );
});

test('corrupted cursor encodings and invalid sort keys require a restart', async () => {
  const rows = [task('a'), task('b')];
  const { next_cursor } = await page(rows, { limit: 1 });
  assert(next_cursor);
  const [hash] = JSON.parse(
    Buffer.from(next_cursor.split('.')[1], 'base64url').toString()
  );
  for (const key of [
    [5, 0, 'a'],
    [1, 0.5, 'a'],
    [1, 0, ''],
    [1, 0, 'a', 'extra']
  ]) {
    const cursor =
      'ranked.' +
      Buffer.from(JSON.stringify([hash, ...key])).toString('base64url');
    await assert.rejects(page(rows, { cursor }), /start again/);
  }
  await assert.rejects(
    page(rows, { cursor: next_cursor + '!' }),
    /start again/
  );
});
