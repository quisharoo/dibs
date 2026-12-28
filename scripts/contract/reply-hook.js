// One handoff-wake pass against the real core. Prints what the webhook gets.
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import process from 'node:process';
import { handoffWake } from '../../hub/handoff-wake.js';

const [directory, core] = process.argv.slice(2);
const url = 'https://agent.test/wake';
await writeFile(
  join(directory, 'handoff-wake.json'),
  JSON.stringify({
    targets: [{ label: 'handoff-contract', url, filed_by: 'ct' }]
  })
);
const log = console.info;
console.info = console.error;
await handoffWake({
  directory,
  core,
  stateFile: join(directory, 'wake-state.json'),
  send: async (to, init) => {
    if (String(to) !== url) return fetch(to, init);
    log(String(init?.body));
    return new Response(null);
  }
});
