// Exercise rollback inside the pinned core, after the first task edit has
// already been staged. Use a second writer to invalidate the final close.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import process from 'node:process';
import { GateChanged, resolveWithCore, signed } from '../../hub/inbox.js';

const [directory, port, gate, task] = process.argv.slice(2);
const core = 'http://127.0.0.1:' + port;
const token = readFileSync(join(directory, 'gateway-token'), 'utf8').trim();
const headers = {
  Authorization: 'Bearer ' + token,
  'Content-Type': 'application/json'
};
const issues = core + '/v0/beads/issues';
const answer = signed(
  'Accepted the recommendation: Ship. The probe ships.',
  'owner'
);
async function show(id) {
  const reply = await globalThis.fetch(issues + '/' + id, { headers });
  assert.equal(reply.status, 200);
  return reply.json();
}

let raced = false;
async function race(url, init) {
  if (url === issues + ':batchApply') {
    const edit = await globalThis.fetch(issues + '/' + gate, {
      method: 'PATCH',
      headers,
      body: JSON.stringify({
        actor: 'fixture',
        patch: { append_notes: 'Concurrent note' }
      })
    });
    assert.ok(edit.ok);
    raced = true;
  }
  return globalThis.fetch(url, init);
}
const before = await show(task);
await assert.rejects(
  resolveWithCore({ directory, core, send: race }, gate, answer),
  GateChanged
);
assert.ok(raced);
assert.equal((await show(gate)).status, 'open');
const after = await show(task);
assert.equal(after.revision, before.revision);
assert.deepEqual(after.labels, before.labels);
assert.equal(after.notes, before.notes);

await resolveWithCore({ directory, core }, gate, answer);
await assert.rejects(
  resolveWithCore({ directory, core }, gate, answer),
  GateChanged
);
assert.equal((await show(task)).notes, 'Inbox ' + gate + ': ' + answer);
assert.equal((await show(gate)).notes, 'Concurrent note');

const standalone = await globalThis.fetch(issues, {
  method: 'POST',
  headers,
  body: JSON.stringify({
    actor: 'fixture',
    title: 'Standalone owner question',
    issue_type: 'gate',
    await_type: 'human'
  })
});
assert.ok(standalone.ok);
const { id } = await standalone.json();
const long = signed('Owner answered: ' + '🌏'.repeat(260), 'owner');
await resolveWithCore({ directory, core }, id, long);
const saved = await show(id);
assert.equal(saved.status, 'closed');
assert.equal(saved.notes, long);
