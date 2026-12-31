import { readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';

/**
 * Where this hub's Harbour is (dibs-live/README.md), or undefined without one.
 * Its service must know the address it is served on, so the hub reads that
 * setting and keeps none of its own. Read on each request, so adding or
 * retiring Harbour needs no hub restart, and a problem with it never fails a
 * hub request.
 *
 * @param {string} [file] - The service's EnvironmentFile.
 * @returns {Promise<string|undefined>}
 */
export async function harbourPage(
  file = join(homedir(), '.config/dibs-harbour.env')
) {
  const text = await readFile(file, 'utf8').catch(() => '');
  const host = [
    ...text.matchAll(/^HARBOUR_HOST=(["']?)([a-z0-9.-]+(?::\d+)?)\1\s*$/gim)
  ].at(-1)?.[2];
  return host && `https://${host}/`;
}
