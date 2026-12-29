import { z } from 'zod';

/** @import {Space} from './spaces.js' */
const pending = 'dibs_remind_at';
const delivered = 'dibs_reminded_at';
const row = z.object({
  id: z.string().regex(/^[a-z][a-z0-9]*-[a-z0-9]+$/),
  title: z.string(),
  status: z.string(),
  metadata: z.record(z.string(), z.unknown()).optional()
});
const page = z.object({
  items: z.array(row),
  next_cursor: z.string().nullish(),
  has_more: z.boolean().optional()
});
const snapshot = row.extend({ revision: z.string().min(1) });
const actor = 'dibs-reminder';
/** @param {Space} space
 * @param {string} key */
async function entries({ gateway }, key) {
  /** @type {Map<string,z.infer<typeof row>>} */
  const all = new Map();
  let cursor;
  const seen = new Set();
  do {
    const result = page.parse(
      await gateway('list_items', actor, {
        method: 'GET',
        path: '/issues',
        params: { limit: 100, status: 'open', has_metadata_key: key, cursor }
      })
    );
    // A rescheduled item can move between pages while we read.
    for (const item of result.items) all.set(item.id, item);
    cursor = result.next_cursor;
    if (result.has_more && !cursor) throw new Error('Incomplete reminder list');
    if (seen.has(cursor)) throw new Error('Repeated cursor');
    seen.add(cursor);
  } while (cursor);
  return all.values();
}
/** @param {Space[]} spaces */
export async function inbox(spaces) {
  const messages = [];
  for (const space of spaces) {
    for (const item of await entries(space, delivered)) {
      const at = item.metadata?.[delivered];
      if (typeof at === 'string' && item.status === 'open')
        messages.push({
          time: Date.parse(at) || 0,
          text: at + ' · ' + space.name + ' · ' + item.title
        });
    }
  }
  return messages
    .sort(
      (a, b) =>
        b.time - a.time || (a.text < b.text ? 1 : a.text > b.text ? -1 : 0)
    )
    .map((message) => message.text);
}
// The versioned write moves a pending item into the shared inbox atomically.
// A concurrent cancellation or another worker wins by changing the revision.
/** @param {Space} space
 * @param {number} [now] */
export async function deliver(space, now = Date.now()) {
  const failures = [];
  for (const item of await entries(space, pending)) {
    const when = item.metadata?.[pending];
    if (typeof when !== 'string' || !(Date.parse(when) <= now)) continue;
    try {
      const path = '/issues/' + item.id;
      const current = snapshot.parse(
        await space.gateway('list_items', actor, { method: 'GET', path })
      );
      if (
        current.id !== item.id ||
        current.status !== 'open' ||
        current.metadata?.[pending] !== when
      )
        continue;
      await space.gateway('update_items', actor, {
        method: 'PATCH',
        path,
        body: {
          actor,
          expected_version: current.revision,
          patch: {
            metadata: {
              set: { [delivered]: new Date(now).toISOString() },
              unset: [pending]
            }
          }
        }
      });
    } catch (error) {
      failures.push(error);
    }
  }
  if (failures.length)
    throw new AggregateError(failures, 'Inbox delivery failed');
}
/** @param {Space} space */
export async function startReminders(space) {
  try {
    await deliver(space);
  } catch {
    console.error('Reminder scan failed for %s. Will retry.', space.name);
  }
  setTimeout(() => startReminders(space), 10000).unref();
}
