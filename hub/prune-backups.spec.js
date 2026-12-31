import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
  mkdir,
  mkdtemp,
  readdir,
  rm,
  symlink,
  writeFile
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const SCRIPT = fileURLToPath(new URL('prune-backups.sh', import.meta.url));

/**
 * @param {import('node:test').TestContext} t
 * @param {string[]} snapshots
 */
async function backups(t, snapshots) {
  const base = await mkdtemp(join(tmpdir(), 'prune-backups-'));
  t.after(() => rm(base, { recursive: true, force: true }));
  for (const name of [...snapshots, '.pending.AbC123']) {
    await mkdir(join(base, name, 'snapshot'), { recursive: true });
  }
  await writeFile(join(base, 'notes.txt'), 'not a snapshot');
  return base;
}

/**
 * @param {string} base
 */
async function prune(base) {
  const run = spawnSync('bash', [SCRIPT, base], { encoding: 'utf8' });
  assert.equal(run.status, 0, run.stderr);
  return (await readdir(base)).sort();
}

test('keeps exactly the seven newest published snapshots across busy and quiet days', async (t) => {
  const newest = [
    '20261001T000000Z',
    '20261213T100000Z',
    '20261213T133502Z',
    '20261214T100335Z',
    '20261214T201546Z',
    '20261214T202111Z',
    '20261214T203402Z'
  ];
  const base = await backups(t, [
    ...newest,
    '20260930T235959Z',
    '20260929T000000Z',
    'abcdefghTijklmnZ'
  ]);
  await symlink('.pending.AbC123', join(base, '20261215T000000Z'));
  const expected = [
    '.pending.AbC123',
    ...newest,
    '20261215T000000Z',
    'abcdefghTijklmnZ',
    'notes.txt'
  ];
  assert.deepEqual(await prune(base), expected);
  assert.deepEqual(await prune(base), expected);
});

test('keeps every snapshot when fewer than seven exist, however old', async (t) => {
  const base = await backups(t, [
    '20261001T000000Z',
    '20261002T000000Z',
    '20261003T000000Z',
    '20261004T000000Z'
  ]);
  assert.deepEqual(await prune(base), [
    '.pending.AbC123',
    '20261001T000000Z',
    '20261002T000000Z',
    '20261003T000000Z',
    '20261004T000000Z',
    'notes.txt'
  ]);
});

test('an empty or missing backups directory is not an error', async (t) => {
  const base = await backups(t, []);
  assert.deepEqual(await prune(base), ['.pending.AbC123', 'notes.txt']);
  const missing = spawnSync('bash', [SCRIPT, join(base, 'absent')], {
    encoding: 'utf8'
  });
  assert.equal(missing.status, 0, missing.stderr);
});
