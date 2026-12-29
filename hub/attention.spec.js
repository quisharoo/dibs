import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { TICK, recordAttention } from './attention.js';

const tick = TICK.parse({
  tool: 'codex',
  kind: 'start',
  session: '0123456789abcdef'
});
/** @param {import('node:test').TestContext} t */
async function log(t) {
  const dir = await mkdtemp(join(tmpdir(), 'attention-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const file = join(dir, 'attention.jsonl');
  const read = async () =>
    (await readFile(file, 'utf8'))
      .trimEnd()
      .split('\n')
      .map((line) => JSON.parse(line));
  return { dir, file, read };
}

test('extra fields on an internal tick never reach the attention log', async (t) => {
  const { dir, read } = await log(t);
  const extended = { ...tick, prompt: 'private text' };
  await recordAttention(dir, 'desk', extended);
  const [line] = await read();
  assert.equal(Object.hasOwn(line, 'prompt'), false);
});

test('a stale client timestamp and actor cannot replace the hub clock and machine', async (t) => {
  const { dir, read } = await log(t);
  const extended = { ...tick, ts: 'yesterday', actor: 'other' };
  const now = new Date('2027-01-02T03:04:05Z');
  await recordAttention(dir, 'desk', extended, now);
  assert.deepEqual(await read(), [
    { ...tick, ts: now.toISOString(), actor: 'desk' }
  ]);
});

test('a new attention log grants no group or world permissions', async (t) => {
  const { dir, file } = await log(t);
  await recordAttention(dir, 'desk', tick);
  assert.equal((await stat(file)).mode & 0o077, 0);
});

test('simultaneous attention appends retain one complete record per machine', async (t) => {
  const { dir, read } = await log(t);
  const actors = Array.from({ length: 10 }, (_, i) => 'desk-' + i);
  await Promise.all(actors.map((actor) => recordAttention(dir, actor, tick)));
  assert.deepEqual((await read()).map((row) => row.actor).sort(), actors);
});
