// The data core every view shares. Views read `world` and never touch the network.
//
//   world.beads           Map of id -> bead (see normalise() in server.mjs)
//   world.requests        open requests for the owner (see requests.mjs)
//   world.now()           current time, or the simulated time during a replay
//   world.on(name, fn)    'reset' everything changed | 'move' {bead, from, to}
//                         'update' {bead} | 'gone' {id} | 'status'; returns an unsubscribe
//   world.select(id)      opens the detail card
//   world.colour(repo)    stable colour for a repo
//   world.shown(bead)     false when filtered out
const DAY = 24 * 3600_000;
const QUIET = 3 * 60_000; // no live moves for this long starts a replay
const REPLAY_SECONDS = 180;
const PALETTE = [
  '#e8553a',
  '#f2b632',
  '#6fbfdc',
  '#f09ab4',
  '#8ccf68',
  '#4d7fe3',
  '#d98a4e',
  '#46b39a'
];

const listeners = new Map();
const emit = (name, data) => {
  for (const fn of listeners.get(name) ?? []) fn(data);
};
const colours = new Map();

let live = new Map();
let replay = null;
let lastMove = Date.now();

export const world = {
  beads: live,
  link: { ok: false, error: 'connecting', at: null },
  ownerPage: null,
  requests: [],
  selected: null,
  filter: null,
  get replaying() {
    return replay;
  },
  now: () => (replay ? replay.t : Date.now()),
  on(name, fn) {
    if (!listeners.has(name)) listeners.set(name, new Set());
    listeners.get(name).add(fn);
    return () => listeners.get(name).delete(fn);
  },
  select(id) {
    world.selected = id;
    emit('select', id);
  },
  setFilter(repo) {
    world.filter = world.filter === repo ? null : repo;
    emit('status');
  },
  shown: (b) => !world.filter || b.repo === world.filter,
  colour: (repo) => colours.get(repo) ?? '#cfc4a6',
  repos: () => [...colours.keys()],
  startReplay(auto = false) {
    const t0 = Date.now() - DAY;
    const events = [];
    const beads = new Map();
    for (const b of live.values()) {
      const wasStarted =
        b.started && (b.lane === 'working' || b.lane === 'done');
      if (b.created > t0) events.push({ t: b.created, id: b.id, lane: 'open' });
      if (wasStarted && b.started > t0)
        events.push({ t: b.started, id: b.id, lane: 'working' });
      if (b.closed > t0 && b.lane === 'done')
        events.push({ t: b.closed, id: b.id, lane: 'done' });
      if (b.created <= t0) {
        const lane =
          wasStarted && b.started <= t0
            ? 'working'
            : b.lane === 'done' || b.lane === 'working'
              ? 'open'
              : b.lane;
        beads.set(b.id, {
          ...b,
          lane,
          asks: lane === 'you' ? b.asks : [],
          expired: false,
          lease: null
        });
      }
    }
    events.sort((a, b) => a.t - b.t);
    replay = {
      t: t0,
      t0,
      end: Date.now(),
      events,
      i: 0,
      auto,
      missed: 0,
      source: new Map(live)
    };
    world.beads = beads;
    emit('reset');
    emit('status');
  },
  stopReplay() {
    if (!replay) return;
    replay = null;
    lastMove = Date.now();
    world.beads = live;
    emit('reset');
    emit('status');
  }
};

function setBead(map, bead) {
  const old = map.get(bead.id);
  map.set(bead.id, bead);
  if (map !== world.beads) return;
  if (old?.lane !== bead.lane)
    emit('move', { bead, from: old?.lane ?? null, to: bead.lane });
  else emit('update', { bead });
}

let last = performance.now();
setInterval(() => {
  const t = performance.now();
  const dt = Math.min(250, t - last);
  last = t;
  if (!replay) {
    if (
      !document.hidden &&
      world.link.ok &&
      !world.selected &&
      Date.now() - lastMove > QUIET
    )
      world.startReplay(true);
    return;
  }
  replay.t += (dt / 1000) * (DAY / REPLAY_SECONDS);
  while (
    replay.i < replay.events.length &&
    replay.events[replay.i].t <= replay.t
  ) {
    const { id, lane } = replay.events[replay.i++];
    const src = replay.source.get(id);
    // The end of a bead's story is its real current lane, such as blocked or needs you.
    const settled =
      lane === 'open' && !['done', 'working'].includes(src.lane)
        ? src.lane
        : lane;
    setBead(world.beads, {
      ...src,
      lane: settled,
      expired: false,
      lease: null
    });
  }
  if (replay.t >= replay.end) world.stopReplay();
}, 50);

function assignColours() {
  const n = new Map();
  for (const b of live.values()) n.set(b.repo, (n.get(b.repo) ?? 0) + 1);
  const order = [...n]
    .filter(([r]) => r !== 'unlabelled')
    .sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1));
  for (const [repo] of order)
    if (!colours.has(repo) && colours.size < PALETTE.length)
      colours.set(repo, PALETTE[colours.size]);
}

export function connect({ harbour = false } = {}) {
  const es = new EventSource(harbour ? '/events?harbour' : '/events');
  const on = (name, fn) =>
    es.addEventListener(name, (e) => fn(JSON.parse(e.data)));
  on('snapshot', (s) => {
    live = new Map(s.beads.map((b) => [b.id, b]));
    Object.assign(world, {
      link: s.link,
      ownerPage: s.ownerPage,
      requests: s.requests
    });
    assignColours();
    if (!replay) {
      world.beads = live;
      emit('reset');
    }
    emit('status');
  });
  on('delta', ({ changed, gone, link }) => {
    world.link = link;
    const moves = changed.filter((b) => live.get(b.id)?.lane !== b.lane).length;
    if (moves) {
      lastMove = Date.now();
      if (replay?.auto)
        world.stopReplay(); // real news beats old news
      else if (replay) replay.missed += moves;
    }
    for (const b of changed) setBead(live, b);
    assignColours();
    for (const id of gone) {
      live.delete(id);
      if (!replay) emit('gone', { id });
    }
    emit('status');
  });
  on('link', (l) => {
    world.link = l;
    emit('status');
  });
  on('owner', (o) => {
    world.ownerPage = o.ownerPage;
    emit('status');
  });
  on('requests', (r) => {
    world.requests = r;
    emit('status');
  });
  on('reload', () => location.reload());
  es.onerror = () => {
    world.link = { ...world.link, ok: false, error: 'server stopped' };
    emit('status');
  };
}

/** Full-window canvas at 30fps that pauses when hidden. Returns {canvas, stop}. */
export function stage(root, draw) {
  const canvas = root.appendChild(document.createElement('canvas'));
  const ctx = canvas.getContext('2d');
  const size = { w: 0, h: 0 };
  let raf,
    prev = 0;
  const fit = () => {
    const dpr = Math.min(2, devicePixelRatio);
    Object.assign(size, { w: root.clientWidth, h: root.clientHeight });
    canvas.width = size.w * dpr;
    canvas.height = size.h * dpr;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    size.changed = true;
  };
  const watcher = new ResizeObserver(fit);
  watcher.observe(root);
  fit();
  const frame = (t) => {
    raf = requestAnimationFrame(frame);
    if (t - prev < 31) return;
    const dt = Math.min(0.1, (t - prev) / 1000);
    prev = t;
    draw(ctx, size, dt, t / 1000);
    size.changed = false;
  };
  raf = requestAnimationFrame(frame);
  return {
    canvas,
    stop() {
      cancelAnimationFrame(raf);
      watcher.disconnect();
      canvas.remove();
    }
  };
}

/** Hover and click for canvas views. `hit(x, y)` returns a bead or null. */
export function pointer(canvas, hit) {
  const tip = document.getElementById('tip');
  canvas.onpointermove = (e) => {
    const b = hit(e.offsetX, e.offsetY);
    canvas.style.cursor = b ? 'pointer' : '';
    tip.hidden = !b;
    if (!b) return;
    tip.textContent = `P${b.priority}  ${b.title}`;
    tip.style.left = `${Math.min(e.clientX + 14, innerWidth - 300)}px`;
    tip.style.top = `${Math.min(e.clientY + 16, innerHeight - 70)}px`;
  };
  canvas.onpointerleave = () => {
    tip.hidden = true;
  };
  canvas.onclick = (e) => world.select(hit(e.offsetX, e.offsetY)?.id ?? null);
}

export const hash = (s) => {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++)
    h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  return ((h ^ (h >>> 13)) >>> 0) / 4294967296;
};
