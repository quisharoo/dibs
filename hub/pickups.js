// When each agent that polls last ran `dibs pickup`, so the handoff-wake job
// can tell a comment it has not looked for from one it chose not to answer.
import { readFile, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { z } from 'zod';

const pickups = z.record(
  z.string(),
  z.object({ machine: z.string(), at: z.string() })
);
/** @typedef {z.infer<typeof pickups>} Pickups - By handoff label. */

/**
 * @param {string} directory
 * @returns {Promise<Pickups>}
 */
export async function readPickups(directory) {
  try {
    return pickups.parse(
      JSON.parse(await readFile(join(directory, 'pickups.json'), 'utf8'))
    );
  } catch (error) {
    if (/** @type {NodeJS.ErrnoException} */ (error).code === 'ENOENT')
      return {};
    throw error;
  }
}

/** @type {Promise<void>} */
let queue = Promise.resolve();

/**
 * Record a ready listing if it is a pickup check: one handoff label, unclaimed
 * only. Each write replaces the whole file, so they queue.
 *
 * @param {string} directory
 * @param {string} machine
 * @param {URLSearchParams} query
 * @param {number} [now]
 */
export async function recordPickup(
  directory,
  machine,
  query,
  now = Date.now()
) {
  const label = query.get('label') ?? '';
  if (!/^handoff-[a-z0-9-]+$/.test(label) || query.get('unassigned') !== 'true')
    return;
  const run = queue.then(async () => {
    const all = await readPickups(directory);
    all[label] = { machine, at: new Date(now).toISOString() };
    const file = join(directory, 'pickups.json');
    await writeFile(file + '.tmp', JSON.stringify(all) + '\n', { mode: 0o600 });
    await rename(file + '.tmp', file);
  });
  // A failed write must not fail the ones behind it.
  queue = run.catch(() => {});
  return run;
}
