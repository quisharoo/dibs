import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { chmod, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

const fakeDibs = `#!${process.execPath}
const { appendFileSync, existsSync } = require('node:fs');
const [verb, id] = process.argv.slice(2);
const at = (m) => new Date(Number(process.env.START) + m * 60000).toISOString();
const row = (id, more) => ({ id, title: 'Title ' + id, status: 'open', issue_type: 'task', priority: 2,
  labels: ['repo:app'], created_at: at(-60), updated_at: at(-5), ...more });
const rows = [
  row('abc-red', { external_ref: 'github:o/app:nightly:test', labels: ['repo:app', 'dispatch'] }),
  row('abc-secret'),
  row('abc-gate', { issue_type: 'gate' }),
  row('abc-fixed', { status: 'closed', closed_at: at(-9), external_ref: 'github:o/app:nightly:lint' })
];
if (verb === 'health') {
  if (!existsSync(process.env.READY)) process.exit(1);
  console.log('ok owner_page=https://hub.example.test/admin');
} else if (verb === 'list') console.log(JSON.stringify(rows));
else if (verb === 'activity') console.log(JSON.stringify({
  work: { current: [], expired: [], blocked: [] }, inbox: { count: 1, items: [
    { id: 'abc-gate', headline: 'Sign in', blocks: 'abc-secret' }] } }));
else if (verb === 'gate') {
  if (!existsSync(process.env.READY)) process.exit(1);
  console.log(JSON.stringify([row('abc-gate', { description: 'Ad-hoc gate blocking abc-secret\\n\\nReason: ' +
    JSON.stringify({ kind: 'task', what: 'Sign in', when_where: 'Laptop', steps: ['Open it.'], done_when: 'In.' }) })]));
}
else if (verb === 'show') appendFileSync(process.env.READS, id + '\\n'), console.log(JSON.stringify([{ ...rows.find((r) => r.id === id),
  description: '[ops-sync 0123456789abcdef failed]\\nhttps://example.test/run\\nIt broke.' }]));
`;
const freePort = () =>
  new Promise((done) => {
    const probe = createServer().listen(0, '127.0.0.1', () => {
      const { port } = probe.address();
      probe.close(() => done(port));
    });
  });

test('Harbour gets open failures and requests, and the rest once Dibs recovers', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'harbour-'));
  const [bin, ready, checks, reads] = [
    'dibs',
    'ready',
    'last-run',
    'reads'
  ].map((f) => join(dir, f));
  await writeFile(bin, fakeDibs);
  await chmod(bin, 0o755);
  await writeFile(checks, '');
  const port = await freePort();
  const server = spawn(
    process.execPath,
    [join(import.meta.dirname, 'server.mjs')],
    {
      env: {
        ...process.env,
        PORT: String(port),
        DIBS_BIN: bin,
        READY: ready,
        READS: reads,
        START: String(Date.now()),
        OPS_LAST_RUN: checks,
        HARBOUR_PRIVATE: ''
      },
      stdio: 'inherit'
    }
  );
  const stop = new AbortController();
  t.after(async () => {
    stop.abort();
    server.kill();
    await rm(dir, { recursive: true, force: true });
  });
  const base = `http://127.0.0.1:${port}`;
  let feed;
  for (let i = 0; !feed && i < 100; i++)
    feed = await fetch(base + '/events?harbour', {
      signal: stop.signal
    }).catch(() => new Promise((r) => setTimeout(r, 50)));
  assert.ok(feed, 'the server started');
  const events = (async function* () {
    let text = '';
    for await (const chunk of feed.body.pipeThrough(new TextDecoderStream())) {
      text += chunk;
      const parts = text.split('\n\n');
      text = parts.pop();
      for (const part of parts) {
        const match = part.match(/^event: (\w+)\ndata: (.*)$/);
        if (match) yield { name: match[1], data: JSON.parse(match[2]) };
      }
    }
  })();
  const next = async (wanted) => {
    for (;;) {
      const { value } = await events.next();
      if (value.name === wanted) return value.data;
    }
  };
  const { beads, link, ownerPage, requests } = await next('snapshot');
  // Nobody has claimed the task behind this request, and its text is unread yet.
  const [asked] = requests;
  assert.deepEqual([asked.title, asked.when], ['Sign in', null]);
  assert.equal(ownerPage, null);
  assert.ok(Date.now() - link.checks < 60_000);
  assert.deepEqual(
    beads.map((b) => [b.id, b.failing, b.care]),
    [
      ['abc-red', true, 'nobody'],
      ['abc-fixed', false, null]
    ]
  );
  const [red, fixed] = beads;
  assert.deepEqual(red.fault, {
    title: 'app’s nightly workflow',
    what: 'It broke.',
    job: null
  });
  assert.deepEqual([fixed.problem, fixed.fault], [null, null]);
  const detail = await fetch(base + '/progress/abc-red');
  assert.equal((await detail.json()).failure.reason, 'It broke.');
  assert.equal((await fetch(base + '/progress/abc-secret')).status, 404);

  await writeFile(ready, '');
  // Either can arrive first.
  const told = {};
  while (!told.owner || !told.requests) {
    const { value } = await events.next();
    told[value.name] = value.data;
  }
  assert.equal(told.owner.ownerPage, 'https://hub.example.test/admin');
  const [full] = told.requests;
  assert.deepEqual(
    [full.id, full.work, full.when, full.steps],
    ['abc-gate', 'Title abc-secret', 'Laptop', ['Open it.']]
  );
  // Two polls have run. An unchanged failure is read once, then once for its card.
  assert.equal(await readFile(reads, 'utf8'), 'abc-red\nabc-red\n');
});
