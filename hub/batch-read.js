import { z } from 'zod';

const snapshot = z.object({
  issues: z.array(
    z.looseObject({ id: z.string(), revision: z.string().min(1) })
  ),
  missing: z.array(z.string())
});

/**
 * Core reads these exact IDs from one snapshot. A repeated ID resolves once,
 * in first-mention order. Never return an unrequested row or treat an
 * incomplete response as proof that a task is missing.
 *
 * @param {string[]} ids
 * @param {(request:import('./tools.js').CoreRequest)=>Promise<unknown>} read
 */
export async function readBatch(ids, read) {
  const keys = [...new Set(ids)];
  if (!keys.length) return { issues: [], missing: [] };
  const { issues, missing } = snapshot.parse(
    await read({
      method: 'POST',
      path: '/issues:batchGet',
      body: { ids: keys }
    })
  );
  const rows = new Map(issues.map((row) => [row.id, row]));
  const absent = new Set(missing);
  if (
    issues.length + missing.length !== keys.length ||
    keys.some((id) => rows.has(id) === absent.has(id))
  )
    throw new Error('Incomplete or unexpected task snapshot');
  return {
    issues: keys.flatMap((id) => rows.get(id) ?? []),
    missing: keys.filter((id) => absent.has(id))
  };
}
