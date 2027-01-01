// Dibs Live: polls the dibs CLI (read only) and streams changes to the browser.
// No dependencies. Polls only while someone is watching.
import { execFile } from 'node:child_process';
import { watch } from 'node:fs';
import { readFile, readdir, stat } from 'node:fs/promises';
import { createServer } from 'node:http';
import { homedir } from 'node:os';
import { extname, join, normalize } from 'node:path';
import {
  careOf,
  failure,
  fixOf,
  isFailure,
  plainly,
  problemOf
} from './failures.mjs';
import { allowed, privateEvent, visible } from './harbour.mjs';
import { latestNote, progress } from './progress.mjs';
import { byUrgency, request } from './requests.mjs';

const PORT = Number(process.env.PORT ?? 4747);
const DIBS = process.env.DIBS_BIN ?? 'dibs';
const POLL = 5_000;
const RESYNC = 10 * 60_000; // catches deletions, which deltas cannot show
const DAY = 24 * 3600_000;
// ops-sync touches this after each complete pass. Absent on another host, or
// before its first pass, and then Harbour never says that nothing is failing.
const CHECKS =
  process.env.OPS_LAST_RUN ||
  join(homedir(), '.local/state/beads-hub/ops-sync-last-run');
const EXTRA = process.env.HARBOUR_FAILURES;
const PUBLIC = join(import.meta.dirname, 'public');
const HOSTS = new Set([
  `localhost:${PORT}`,
  `127.0.0.1:${PORT}`,
  process.env.ALLOW_HOST
]);
const route = {
  host: process.env.HARBOUR_HOST,
  login: process.env.HARBOUR_LOGIN
};

const dibs = (...args) =>
  new Promise((ok, fail) =>
    execFile(
      DIBS,
      args,
      { maxBuffer: 1 << 27, timeout: 45_000 },
      (err, out, stderr) =>
        err
          ? fail(new Error((stderr || err.message).trim().split('\n').pop()))
          : ok(out)
    )
  );
const json = async (...args) => JSON.parse(await dibs(...args, '--json'));
const ago = (ms) =>
  new Date(Date.now() - ms).toISOString().replace(/\.\d+Z$/, 'Z');

/** Raw issues by id, and the normalised beads last sent to browsers. */
let raw = new Map();
let beads = new Map();
let link = { ok: false, error: 'connecting', at: null };
let ownerPage = null;
let requests = [];
let gates = { key: '', byId: new Map() };
/** What each open failure says, by id, with the revision it was read at. */
let faults = new Map();
let askedOwner = 0;
let lastFull = 0;
let lastDelta = 0;
const viewers = new Set();

const recent = (since) =>
  json(
    'list',
    '--all',
    '--include-gates',
    '--brief',
    '--limit',
    '0',
    '--updated-after',
    since
  );

function normalise(issue, activity) {
  const { id, status } = issue;
  const claim = activity.claims.get(id);
  const asks = activity.asks.get(id) ?? [];
  const lane =
    status === 'closed'
      ? 'done'
      : status === 'in_progress'
        ? 'working'
        : asks.length
          ? 'you'
          : status === 'deferred'
            ? 'deferred'
            : status === 'blocked' || activity.blocked.has(id)
              ? 'blocked'
              : 'open';
  const who = claim?.assignee ?? issue.assignee ?? null;
  const labels = issue.labels ?? [];
  const expired = activity.expired.has(id);
  const failing = isFailure(issue, EXTRA);
  return {
    id,
    lane,
    who,
    labels,
    asks,
    title:
      issue.issue_type === 'gate'
        ? (asks[0]?.headline ?? issue.title)
        : issue.title,
    repo:
      labels.find((l) => l.startsWith('repo:'))?.slice(5) ??
      (labels.includes('personal') ? 'personal' : 'unlabelled'),
    priority: issue.priority,
    type: issue.issue_type,
    created: Date.parse(issue.created_at),
    started: issue.started_at ? Date.parse(issue.started_at) : null,
    closed: issue.closed_at ? Date.parse(issue.closed_at) : null,
    lease: claim?.lease_expires_at ? Date.parse(claim.lease_expires_at) : null,
    expired,
    failing,
    care: failing
      ? careOf(issue, {
          asks,
          held: lane === 'working' && !expired,
          blocked: lane === 'blocked'
        })
      : null,
    problem: failing ? problemOf(issue) : null,
    fault: (failing && faults.get(id)?.fault) || null,
    fix: failing ? fixOf(issue.metadata) : null,
    until: failing && issue.defer_until ? Date.parse(issue.defer_until) : null
  };
}

/** When the failure checks last finished, or null when this host has no record. */
const lastChecks = () =>
  stat(CHECKS).then(
    (s) => s.mtimeMs,
    () => null
  );

/**
 * Dibs can be down when this starts, so keep asking until it answers. Without
 * the address the lighthouse opens nothing.
 */
function findOwnerPage() {
  if (ownerPage || Date.now() - askedOwner < 60_000) return;
  askedOwner = Date.now();
  dibs('health')
    .then((out) => {
      ownerPage = out.match(/owner_page=(https:\S+)/)?.[1] ?? null;
      if (ownerPage) send('owner', { ownerPage });
    })
    .catch(() => {
      askedOwner = 0; // Ask again on the next successful poll.
    });
}

/**
 * The brief feed leaves out what a request says, so read the gates when one is
 * added or edited. If that fails the titles still show, and the next poll retries.
 */
async function readGates(items) {
  const key = JSON.stringify(
    items.map(({ id }) => [id, raw.get(id)?.updated_at])
  );
  if (key === gates.key) return;
  try {
    const list = items.length
      ? await json('gate', 'list', '--limit', '100')
      : [];
    gates = { key, byId: new Map(list.map((g) => [g.id, g])) };
  } catch {
    // Keep the last text. An unchanged key would stop the retry.
  }
}

/**
 * The brief feed also leaves out what a failure says. Read the changed ones in
 * one call, and only when one changed. If that fails, the next poll retries.
 */
async function readFaults() {
  const open = [...raw.values()].filter((issue) => isFailure(issue, EXTRA));
  const stale = open.filter(
    (issue) => faults.get(issue.id)?.at !== issue.updated_at
  );
  const kept = new Map(
    open.flatMap(({ id }) => (faults.has(id) ? [[id, faults.get(id)]] : []))
  );
  if (stale.length)
    try {
      const tasks = await json('show', ...stale.map(({ id }) => id));
      const at = new Map(stale.map((issue) => [issue.id, issue.updated_at]));
      for (const task of tasks)
        kept.set(task.id, { at: at.get(task.id), fault: plainly(task) });
    } catch {
      // Keep the last text.
    }
  faults = kept;
}

async function poll() {
  const full = Date.now() - lastFull > RESYNC;
  const started = Date.now();
  const [lists, act, checks] = await Promise.all([
    full
      ? Promise.all([
          json('list', '--include-gates', '--brief', '--limit', '0'),
          recent(ago(DAY))
        ])
      : Promise.all([recent(ago(started - lastDelta + 60_000))]), // overlap covers clock skew
    json('activity'),
    lastChecks()
  ]);
  if (full) raw = new Map();
  for (const issue of lists.flat()) raw.set(issue.id, issue);
  for (const [id, i] of raw)
    if (i.status === 'closed' && Date.parse(i.closed_at) < Date.now() - DAY)
      raw.delete(id);
  lastDelta = started;
  if (full) lastFull = started;

  await Promise.all([readGates(act.inbox.items), readFaults()]);
  const inbox = byUrgency(act.inbox.items, raw);
  const asked = inbox.map((i) =>
    request(i, gates.byId.get(i.id), raw.get(i.blocks)?.title)
  );
  const news = JSON.stringify(asked) !== JSON.stringify(requests);
  requests = asked;

  const activity = {
    claims: new Map(
      [...act.work.current, ...act.work.expired].map((c) => [c.id, c])
    ),
    expired: new Set(act.work.expired.map((c) => c.id)),
    blocked: new Set(act.work.blocked.map((b) => b.id)),
    asks: Map.groupBy(inbox, (i) => i.blocks ?? i.id)
  };
  const next = new Map();
  for (const issue of raw.values()) {
    // A gate shows as an ask on the bead it blocks, or on its own if it blocks nothing known.
    if (
      issue.issue_type === 'gate' &&
      !(issue.status !== 'closed' && activity.asks.has(issue.id))
    )
      continue;
    next.set(issue.id, normalise(issue, activity));
  }
  const changed = [...next.values()].filter(
    (b) => JSON.stringify(b) !== JSON.stringify(beads.get(b.id))
  );
  const gone = [...beads.keys()].filter((id) => !next.has(id));
  const first = beads.size === 0;
  beads = next;
  link = {
    ok: true,
    error: null,
    at: Date.now(),
    requests: act.inbox.count,
    checks
  };
  if (first) send('snapshot', snapshot());
  else {
    send('delta', { changed, gone, link });
    if (news) send('requests', requests);
  }
}

const snapshot = () => ({
  beads: [...beads.values()],
  link,
  ownerPage,
  requests
});
const stream = (res, event, data) => {
  const payload = res.harbour ? privateEvent(event, data) : data;
  res.write('event: ' + event + '\ndata: ' + JSON.stringify(payload) + '\n\n');
};
const send = (event, data) => {
  for (const res of viewers) stream(res, event, data);
};

let running = false;
async function loop() {
  if (running) return;
  running = true;
  while (viewers.size) {
    let wait = POLL;
    try {
      await poll();
      findOwnerPage();
    } catch (err) {
      link = { ok: false, error: 'Dibs unavailable', at: link.at };
      send('link', link);
      wait = 15_000;
    }
    await new Promise((r) => setTimeout(r, wait));
  }
  running = false;
}

const types = {
  '.html': 'text/html',
  '.js': 'text/javascript',
  '.css': 'text/css',
  '.svg': 'image/svg+xml'
};

// Only visible boat cards ask for details. Share simultaneous reads and discard
// the cache on a new claim, task revision or change to a pending decision.
const details = new Map();
async function boatDetails(bead) {
  const key = JSON.stringify([
    bead.lane,
    bead.who,
    raw.get(bead.id)?.updated_at,
    bead.asks
  ]);
  const cached = details.get(bead.id);
  if (cached?.key === key && cached.until > Date.now()) return cached.promise;
  const promise = (async () => {
    const [task] = await json(
      'show',
      bead.id,
      '--brief-deps',
      '--include-comments'
    );
    if (task?.id !== bead.id) return null;
    if (bead.failing)
      return isFailure(task, EXTRA) ? { failure: failure(task) } : null;
    if (
      bead.lane === 'done'
        ? task.status !== 'closed'
        : task.status !== 'in_progress' || task.assignee !== bead.who
    )
      return null;
    return progress(task, undefined, bead.asks);
  })();
  for (const [id, entry] of details)
    if (entry.until <= Date.now()) details.delete(id);
  details.set(bead.id, { key, promise, until: Date.now() + 20000 });
  return promise;
}

async function serve(req, res, privateRoute) {
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
  res.setHeader(
    'Content-Security-Policy',
    "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; frame-ancestors 'none'; base-uri 'none'; form-action 'none'; object-src 'none'"
  );
  const reply = (code, body, type = 'application/json') =>
    res
      .writeHead(code, {
        'content-type': `${type}; charset=utf-8`,
        'cache-control': 'no-store'
      })
      .end(body);
  // Task titles are private: refuse other hostnames, so no website can read this through DNS tricks.
  if (
    privateRoute ? !allowed(req.headers, route) : !HOSTS.has(req.headers.host)
  )
    return reply(403, '{"error":"Forbidden"}');
  if (req.method !== 'GET') return reply(405, '{"error":"read only"}');
  try {
    const { pathname, searchParams } = new URL(req.url, 'http://x');
    if (pathname === '/events') {
      res.harbour = privateRoute || searchParams.has('harbour');
      res.writeHead(200, {
        'content-type': 'text/event-stream',
        'cache-control': 'no-store'
      });
      viewers.add(res);
      req.on('close', () => viewers.delete(res));
      if (beads.size) stream(res, 'snapshot', snapshot());
      else stream(res, 'link', link);
      return loop();
    }
    if (pathname === '/views') {
      const files = (await readdir(join(PUBLIC, 'views'))).filter((f) =>
        f.endsWith('.js')
      );
      return reply(
        200,
        JSON.stringify(files.map((f) => f.slice(0, -3)).sort())
      );
    }
    const boat = pathname.match(
      /^\/progress\/([a-z0-9][a-z0-9.-]{0,60})$/i
    )?.[1];
    if (boat) {
      const current = () => {
        const b = beads.get(boat);
        return link.ok && Date.now() - link.at < 30000 && visible(b) ? b : null;
      };
      const bead = current();
      if (!bead) return reply(404, '{"error":"Task no longer visible"}');
      try {
        const detail = await boatDetails(bead);
        const latest = current();
        if (!detail || latest?.lane !== bead.lane || latest.who !== bead.who)
          return reply(409, '{"error":"Task changed"}');
        return reply(200, JSON.stringify({ ...detail, who: bead.who }));
      } catch {
        return reply(502, '{"error":"Could not read the task"}');
      }
    }
    const id = pathname.match(/^\/bead\/([a-z0-9][a-z0-9.-]{0,60})$/i)?.[1];
    if (id) {
      if (privateRoute && !visible(beads.get(id)))
        return reply(404, '{"error":"Task unavailable"}');
      const active = beads.get(id)?.lane === 'working';
      const [task] = await json(
        'show',
        id,
        ...(active ? ['--include-comments'] : [])
      );
      const { recent } = latestNote(task);
      const { description, close_reason } = task;
      return reply(
        200,
        JSON.stringify({
          description,
          close_reason,
          latestNote: active ? recent?.text : undefined
        })
      );
    }
    // Yard requires the full backlog. Never render its totals from a scoped feed.
    const home = privateRoute ? '/harbour.html' : '/index.html';
    const file = normalize(
      pathname === '/' || pathname === '/index.html' ? home : pathname
    );
    if (!types[extname(file)]) return reply(404, '{}');
    return reply(
      200,
      await readFile(join(PUBLIC, file)),
      types[extname(file)] ?? 'application/octet-stream'
    );
  } catch (err) {
    return reply(
      err.code === 'ENOENT' ? 404 : 502,
      '{"error":"Resource unavailable"}'
    );
  }
}
const hosted = process.env.HARBOUR_PRIVATE === '1';
if (hosted && !(route.host && route.login))
  throw Error('Missing Serve owner or hostname');
createServer((req, res) => serve(req, res, hosted)).listen(PORT, '127.0.0.1');

// Edit anything in public/ and every open browser reloads.
let timer;
watch(PUBLIC, { recursive: true }, () => {
  clearTimeout(timer);
  timer = setTimeout(() => send('reload', {}), 120);
});
setInterval(() => {
  for (const r of viewers) r.write(': hi\n\n');
}, 20_000);

findOwnerPage();
