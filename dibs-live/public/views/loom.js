// Loom: the last 24 hours as woven thread. Each bead touched today is one thread,
// running left to right and crossing bands at the real moment it changed state.
import { hash, pointer, stage } from '../world.js';

const DAY = 24 * 3600_000,
  HOUR = 3600_000;
const INK = '#2b2723',
  LINEN = '#ebe2cf';
const BANDS = {
  you: ['waiting on you', 0.06, 0.09],
  open: ['open', 0.2, 0.25],
  working: ['being worked on', 0.54, 0.15],
  blocked: ['blocked', 0.735, 0.05],
  done: ['done', 0.85, 0.12]
};
const FONT = "'Avenir Next', 'Gill Sans', sans-serif";

export default {
  theme: { ground: LINEN, ink: INK, panel: '#fbf6ea' },
  mount(root, world) {
    let threads = [],
      dirty = true,
      flashes = new Map();
    const offs = [
      ...['update', 'gone', 'reset'].map((n) =>
        world.on(n, () => {
          dirty = true;
        })
      ),
      world.on('move', ({ bead }) => {
        dirty = true;
        flashes.set(bead.id, 1);
      })
    ];

    offs.push(world.on('reset', () => flashes.clear()));

    const build = () => {
      const t0 = world.now() - DAY;
      threads = [...world.beads.values()]
        .filter(
          (b) =>
            b.lane !== 'deferred' &&
            (b.created > t0 ||
              b.closed > t0 ||
              b.lane === 'working' ||
              b.lane === 'you' ||
              b.lane === 'blocked')
        )
        .map((b) => {
          const steps = [[b.created, 'open']];
          if (b.started && (b.lane === 'working' || b.lane === 'done'))
            steps.push([b.started, 'working']);
          if (b.lane === 'done') steps.push([b.closed, 'done']);
          // When a bead became stuck is not recorded, so its thread just ends in that band.
          if (b.lane === 'you' || b.lane === 'blocked')
            steps.push([world.now() - 0.35 * HOUR, b.lane]);
          return { b, steps, seat: hash(b.id) };
        });
    };

    const draw = (g, { w, h }, dt, time) => {
      if (dirty || (time | 0) % 10 === 0) {
        build();
        dirty = false;
      }
      const now = world.now(),
        left = 150,
        right = w - 70,
        top = 64,
        H = h - top - 34;
      const start = world.replaying ? world.replaying.t0 : now - DAY;
      const X = (t) => left + ((t - start) / DAY) * (right - left);
      const Y = (lane, seat) =>
        top + (BANDS[lane][1] + seat * BANDS[lane][2]) * H;

      g.globalCompositeOperation = 'source-over';
      g.globalAlpha = 1;
      g.fillStyle = LINEN;
      g.fillRect(0, 0, w, h);
      const count = {};
      for (const b of world.beads.values())
        count[b.lane] = (count[b.lane] ?? 0) + 1;
      for (const [lane, [name, y, size]] of Object.entries(BANDS)) {
        g.fillStyle = lane === 'you' && count.you ? '#f3cdbb' : '#e2d7c0';
        g.fillRect(
          left,
          top + (y - 0.012) * H,
          right - left,
          (size + 0.024) * H
        );
        g.fillStyle = INK;
        g.font = `700 24px 'Futura', ${FONT}`;
        g.fillText(count[lane] ?? 0, 20, top + (y + size / 2) * H);
        g.font = `600 13px ${FONT}`;
        g.fillText(name, 20, top + (y + size / 2) * H + 18);
      }
      g.font = `500 12px ${FONT}`;
      g.textAlign = 'center';
      for (let t = Math.ceil(start / HOUR) * HOUR; t < start + DAY; t += HOUR) {
        const hr = new Date(t).getHours();
        if (hr % 3) continue;
        g.fillStyle = '#cbbd9f';
        g.fillRect(X(t), top, 1, H);
        g.fillStyle = '#6d6353';
        g.fillText(`${String(hr).padStart(2, '0')}:00`, X(t), h - 14);
      }
      g.textAlign = 'left';

      g.globalCompositeOperation = 'multiply';
      for (const th of threads) {
        const on = world.shown(th.b),
          picked = world.selected === th.b.id;
        let [t, lane] = th.steps[0];
        let x = Math.max(left, X(t)),
          y = Y(lane, th.seat);
        g.strokeStyle =
          world.colour(th.b.repo) === '#cfc4a6'
            ? '#8d8371'
            : world.colour(th.b.repo);
        g.globalAlpha = picked ? 1 : on ? 0.55 : 0.06;
        g.lineWidth = picked ? 4 : th.b.priority <= 1 ? 2.6 : 1.3;
        g.beginPath();
        g.moveTo(x, y);
        for (const [when, to] of th.steps.slice(1)) {
          const nx = Math.max(left, X(when)),
            ny = Y(to, th.seat);
          const bend = Math.min(26, Math.max(0, nx - x));
          g.lineTo(nx - bend, y);
          g.bezierCurveTo(
            nx - bend * 0.2,
            y,
            nx - bend * 0.8 + 6,
            ny,
            nx + 6,
            ny
          );
          x = nx + 6;
          y = ny;
          lane = to;
        }
        if (lane !== 'done') {
          x = Math.max(x, X(now));
          g.lineTo(x, y);
        }
        g.stroke();
        th.x = x;
        th.y = y;
      }
      g.globalCompositeOperation = 'source-over';
      for (const th of threads) {
        const f = flashes.get(th.b.id) ?? 0;
        const r =
          (th.b.priority <= 1 ? 5 : 3.6) +
          f * 9 +
          (th.b.lane === 'working'
            ? Math.sin(time * 4 + th.seat * 20) * 0.9
            : 0);
        g.globalAlpha = world.shown(th.b) ? 1 : 0.08;
        g.strokeStyle =
          world.colour(th.b.repo) === '#cfc4a6'
            ? '#8d8371'
            : world.colour(th.b.repo);
        g.lineWidth = r * 0.9;
        g.beginPath();
        g.arc(th.x, th.y, r * 0.6, 0, 7);
        g.stroke();
      }
      g.globalAlpha = 1;
      for (const [id, f] of flashes)
        f - dt <= 0 ? flashes.delete(id) : flashes.set(id, f - dt);
      g.fillStyle = INK;
      g.fillRect(X(now), top, 2, H);
    };

    const s = stage(root, draw);
    pointer(s.canvas, (x, y) => {
      let best = null,
        near = 12;
      for (const t of threads) {
        const d = Math.hypot(t.x - x, t.y - y);
        if (d < near && world.shown(t.b)) {
          near = d;
          best = t.b;
        }
      }
      return best;
    });
    return () => {
      offs.forEach((f) => f());
      s.stop();
    };
  }
};
