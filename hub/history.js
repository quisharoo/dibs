import { execFile } from 'node:child_process';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { z } from 'zod';

// Core serves no events for one bead, so the host's stock bd reads them. Each
// bd adds about 18 MB to the gateway's MemoryMax, so they run one at a time.
const WAITING = 8;
const root = join(homedir(), '.local/state/beads-hub');
const binary = join(homedir(), 'services/beads-hub/bin/bd');

// The only text that reaches SQL. It has no quote, backslash or space.
const beadId = z.string().regex(/^[a-zA-Z0-9_][a-zA-Z0-9_.-]{0,254}$/);
export const historyLimit = z.coerce.number().int().min(1).max(200).default(50);
const rows = z.array(
  z.object({
    created_at: z.string(),
    actor: z.string(),
    event_type: z.string(),
    old_value: z.string().nullish(),
    new_value: z.string().nullish(),
    comment: z.string().nullish()
  })
);

/** @typedef {(id: string, limit: number) => Promise<{id: string, truncated: boolean, items: object[]}>} ReadHistory */

/**
 * Most events record only who and when. Values are returned for labels, status
 * and closing; a claim's old value is a copy of the whole bead, so it is not.
 *
 * @param {string} id
 * @param {number} limit
 */
export function historyQuery(id, limit) {
  const kept =
    "event_type IN ('label_added','label_removed','status_changed','closed')";
  return (
    'SELECT created_at, actor, event_type,' +
    ` IF(${kept}, LEFT(old_value, 500), NULL) AS old_value,` +
    ` IF(${kept}, LEFT(new_value, 500), NULL) AS new_value,` +
    ' LEFT(comment, 500) AS comment FROM events' +
    ` WHERE issue_id = '${beadId.parse(id)}'` +
    ` ORDER BY created_at DESC, id LIMIT ${historyLimit.parse(limit) + 1}`
  );
}

/**
 * @param {string} sql
 * @param {string} workspace
 * @param {string} [bd]
 */
export async function runBd(sql, workspace, bd = binary) {
  const { stdout } = await promisify(execFile)(
    bd,
    ['-C', workspace, 'sql', sql, '--json'],
    {
      // No hub configuration or credentials reach the child.
      env: { HOME: homedir(), PATH: '/usr/bin:/bin' },
      timeout: 10000,
      killSignal: 'SIGKILL',
      maxBuffer: 1024 * 1024
    }
  );
  return stdout;
}

/** @type {Promise<unknown>} */
let last = Promise.resolve();
let waiting = 0;

/**
 * @param {string} space
 * @param {(sql: string, workspace: string) => Promise<string>} [run]
 * @returns {ReadHistory}
 */
export function historyReader(space, run = runBd) {
  const workspace =
    space === 'work' ? join(root, 'workspace') : join(root, 'spaces', space);
  return async (id, limit) => {
    const sql = historyQuery(id, limit);
    if (waiting >= WAITING) throw new Error('Too many history reads');
    waiting++;
    const turn = last.then(() => run(sql, workspace));
    last = turn.catch(() => {});
    try {
      const found = rows.parse(JSON.parse(await turn));
      return {
        id,
        truncated: found.length > limit,
        items: found.slice(0, limit).map((row) => ({
          at: row.created_at,
          actor: row.actor,
          event: row.event_type,
          ...(row.old_value ? { from: row.old_value } : {}),
          ...(row.new_value ? { to: row.new_value } : {}),
          ...(row.comment ? { comment: row.comment } : {})
        }))
      };
    } finally {
      waiting--;
    }
  };
}
