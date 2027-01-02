import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { handoffWake } from '../hub/handoff-wake.js';
import { parseGate, unlinkedReference } from '../hub/human-gate.js';
import { recordPickup } from '../hub/pickups.js';
import {
  FIRST_LOOK_MS,
  REPORT_MS,
  WAKE_LIMIT,
  limitGate,
  machineOf,
  pendingReplies
} from '../hub/replies.js';

const client = fileURLToPath(new URL('beads-attribution.py', import.meta.url));
const at = (/** @type {number} */ s) =>
  `2026-01-02T00:00:${String(s).padStart(2, '0')}Z`;
const says = (
  /** @type {string} */ id,
  /** @type {string} */ author,
  /** @type {number} */ s
) => ({ id, author, created_at: at(s) });

// [what it shows, comments, already seen, oldest news, expected]
/** @type {[string, ReturnType<typeof says>[], string[], string, string[]][]} */
const cases = [
  [
    'own then theirs, both between two checks',
    [says('a', 'me/x/1', 1), says('b', 'you/x/1', 2)],
    [],
    at(0),
    ['b']
  ],
  [
    'own comments never wake',
    [says('a', 'me/x/1', 1), says('b', 'me/y/2', 2)],
    [],
    at(0),
    []
  ],
  [
    'answered comments are read',
    [says('a', 'you/x/1', 1), says('b', 'me/x/1', 2)],
    [],
    at(0),
    []
  ],
  [
    'delivered once',
    [says('a', 'you/x/1', 1), says('b', 'you/x/1', 2)],
    ['a'],
    at(0),
    ['b']
  ],
  [
    'crossed with its own, which answered an earlier one',
    [says('a', 'you/x/1', 1), says('b', 'you/x/1', 2), says('c', 'me/x/1', 3)],
    ['a'],
    at(0),
    ['b']
  ],
  [
    'same second as its own',
    [says('b', 'you/x/1', 1), says('a', 'me/x/1', 1)],
    [],
    at(0),
    ['b']
  ],
  [
    'old comments on a bead first seen now',
    [says('a', 'you/x/1', 1), says('b', 'you/x/1', 9)],
    [],
    at(5),
    ['b']
  ],
  [
    'a longer machine name is someone else',
    [says('a', 'mega/x/1', 1)],
    [],
    at(0),
    ['a']
  ]
];

test('the hub and the client agree on what a reply is, the limit and the question', () => {
  const python = spawnSync(
    'python3',
    [
      '-I',
      '-c',
      `
import json, runpy, sys
m = runpy.run_path(sys.argv[1])
cases = json.load(sys.stdin)
mine = lambda author: author.split("/")[0] == "me"
print(json.dumps([[[c["id"] for c in m["pending_replies"](comments, mine, seen, since)] for _, comments, seen, since, _ in cases],
                  m["WAKE_LIMIT"], m["FIRST_LOOK_SECONDS"], m["limit_gate"]("me", "hub-1")]))
`,
      client
    ],
    { input: JSON.stringify(cases), encoding: 'utf8' }
  );
  assert.equal(python.status, 0, python.stderr);
  const [found, limit, look, gate] = JSON.parse(python.stdout);
  cases.forEach(([name, comments, seen, since, expected], i) => {
    const ids = pendingReplies(
      comments,
      (a) => machineOf(a) === 'me',
      seen,
      since
    ).map((c) => c.id);
    assert.deepEqual(ids, expected, 'hub: ' + name);
    assert.deepEqual(found[i], expected, 'client: ' + name);
  });
  assert.equal(limit, WAKE_LIMIT);
  assert.equal(look * 1000, FIRST_LOOK_MS);
  assert.deepEqual(gate, limitGate('me', 'hub-1'));
});

test('the owner page accepts the limit question', () => {
  const parsed = parseGate(
    'Ad-hoc gate blocking hub-1\n\nReason: ' +
      JSON.stringify(limitGate('bot', 'hub-1'))
  );
  assert.ok(parsed.data, JSON.stringify(parsed));
  assert.equal(unlinkedReference(limitGate('bot', 'hub-1')), undefined);
});

test('a webhook that stays down is retried, reported once in notes and costs no wakes', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'replies-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  await writeFile(join(directory, 'gateway-token'), 'token\n');
  await writeFile(
    join(directory, 'handoff-wake.json'),
    JSON.stringify({
      targets: [
        { label: 'handoff-me', url: 'https://me.test/wake', filed_by: 'me' }
      ]
    })
  );
  let clock = Date.parse(at(30));
  let up = false;
  /** @type {any[]} */
  const posts = [];
  /** @type {any[]} */
  const writes = [];
  const comments = [{ ...says('b', 'you/x/1', 2), text: 'SECRET' }];
  /** @type {typeof fetch} */
  const send = async (url, init) => {
    const u = new URL(String(url));
    if (u.hostname === 'me.test') {
      posts.push(JSON.parse(String(init?.body)));
      return new Response(null, { status: up ? 200 : 503 });
    }
    if (init?.method === 'PATCH') {
      writes.push(JSON.parse(String(init.body)));
      return Response.json({});
    }
    if (u.pathname.endsWith('/ready'))
      return Response.json({ has_more: false, items: [] });
    if (u.pathname.endsWith('/issues'))
      return Response.json({
        has_more: false,
        items: u.searchParams.has('label_pattern')
          ? [
              {
                id: 'hub-1',
                status: 'in_progress',
                labels: ['handoff-me'],
                comment_count: comments.length
              }
            ]
          : []
      });
    return Response.json({ id: 'hub-1', comments });
  };
  const run = () =>
    handoffWake({
      directory,
      stateFile: join(directory, 'wake.json'),
      send,
      now: () => clock
    });
  for (let i = 0; i < WAKE_LIMIT + 2; i++) assert.equal(await run(), 0);
  assert.equal(writes.length, 0, 'a blip is not reported');
  clock += REPORT_MS;
  await run();
  await run();
  assert.equal(writes.length, 1);
  assert.match(
    writes[0].patch.append_notes,
    /cannot wake me .*webhook answered 503/
  );
  up = true;
  assert.equal(await run(), 1, 'failures did not use up the limit');
  assert.deepEqual(posts.at(-1), {
    label: 'handoff-me',
    ids: ['hub-1'],
    event: 'commented',
    comments: [{ bead: 'hub-1', comment: 'b', machine: 'you' }]
  });
  assert.ok(!JSON.stringify(posts).includes('SECRET'));
  assert.equal(await run(), 0, 'told once');
});

test('a comment waiting on an agent that stopped checking is noted once, an ignored one never', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'waiting-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  await writeFile(join(directory, 'gateway-token'), 'token\n');
  await writeFile(
    join(directory, 'handoff-wake.json'),
    JSON.stringify({
      targets: [{ label: 'handoff-hooked', url: 'https://hooked.test/wake' }]
    })
  );
  const start = Date.parse(at(0));
  let clock = start;
  const poll = (/** @type {string} */ query) =>
    recordPickup(directory, 'me', new URLSearchParams(query), clock);
  const pickup = () => poll('label=handoff-me&unassigned=true&limit=0');
  /** @type {string[]} */
  const notes = [];
  /** @type {typeof fetch} */
  const send = async (url, init) => {
    const u = new URL(String(url));
    assert.equal(u.hostname, '127.0.0.1');
    if (init?.method === 'PATCH') {
      notes.push(JSON.parse(String(init.body)).patch.append_notes);
      return Response.json({});
    }
    if (u.pathname.endsWith('/ready'))
      return Response.json({ has_more: false, items: [] });
    if (u.pathname.endsWith('/issues'))
      return Response.json({
        has_more: false,
        items: u.searchParams.has('label_pattern')
          ? [
              {
                id: 'hub-1',
                status: 'open',
                labels: ['handoff-me'],
                comment_count: 2
              }
            ]
          : []
      });
    return Response.json({
      id: 'hub-1',
      comments: [says('a', 'me/x/1', 1), says('b', 'you/x/1', 9)]
    });
  };
  const run = () =>
    handoffWake({
      directory,
      stateFile: join(directory, 'wake.json'),
      send,
      now: () => clock
    });
  await run();
  await pickup();
  clock = start + 60 * 60 * 1000;
  await run();
  assert.deepEqual(notes, [], 'not an hour yet');
  clock += 10_000;
  // Someone looking at the list is not the agent checking.
  await poll('label=handoff-me');
  await run();
  await run();
  assert.deepEqual(notes, [
    'A comment here from you has waited over an hour for me, which last checked Dibs at 2026-01-02 00:00 UTC.'
  ]);
  await pickup();
  clock += 5 * 60 * 60 * 1000;
  await run();
  assert.equal(notes.length, 1, 'checked since, so it was told');
});
