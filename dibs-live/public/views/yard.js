// Yard: a tiny strategy game that plays itself. Agents walk out, fetch beads,
// work on them at their bench, then string them on the abacus: one rod per hour.
import { hash, pointer, stage } from '../world.js';

const INK = '#f1e8d2',
  GROUND = '#17352f',
  PIT = '#102823',
  HOT = '#e8553a';
const HOUR = 3600_000;
const DISPLAY = "'Futura', 'Avenir Next', sans-serif";
const BODY = "'Avenir Next', 'Gill Sans', sans-serif";
const COATS = { claude: '#e08a5f', codex: '#e9e4d4', dispatch: '#7fb7d6' };

export default {
  theme: { ground: GROUND, ink: INK, panel: '#0c211d' },
  mount(root, world) {
    const tokens = new Map(); // id -> drawn bead {bead, x, y, tx, ty, r, carried}
    const agents = new Map(); // holder -> little worker
    let zones = {},
      piles = [],
      rods = [],
      counts = {},
      dirty = true,
      notes = [];

    const layout = ({ w, h }) => {
      const top = 74,
        bottom = h - 26,
        H = bottom - top;
      const z = (x0, y0, x1, y1) => ({
        x: x0 * w,
        y: top + y0 * H,
        w: (x1 - x0) * w,
        h: (y1 - y0) * H
      });
      zones = {
        open: z(0.015, 0, 0.375, 0.76),
        deferred: z(0.015, 0.82, 0.375, 1),
        you: z(0.4, 0, 0.69, 0.25),
        working: z(0.4, 0.31, 0.69, 0.76),
        blocked: z(0.4, 0.82, 0.69, 1),
        done: z(0.725, 0, 0.985, 1)
      };
    };

    // Decide where every bead belongs. Tokens then ease towards it.
    const arrange = () => {
      const by = Object.groupBy(world.beads.values(), (b) => b.lane);
      const rank = (a, b) => a.priority - b.priority || a.created - b.created;
      counts = Object.fromEntries(
        Object.entries(by).map(([k, v]) => [k, v.length])
      );
      const put = (b, x, y, r) => {
        let t = tokens.get(b.id);
        if (!t) tokens.set(b.id, (t = { x, y, born: 0 }));
        Object.assign(t, { bead: b, tx: x, ty: y, r });
      };

      // Open: one round pile per repo, most urgent in the middle.
      const o = zones.open;
      const groups = Object.entries(
        Object.groupBy(by.open ?? [], (b) => b.repo)
      ).sort((a, b) => b[1].length - a[1].length);
      let gap = Math.min(
        13,
        Math.sqrt(
          (o.w * (o.h - 40) * 0.36) / (Math.PI * Math.max(20, counts.open ?? 0))
        )
      );
      const before = new Map(piles.map((p) => [p.repo, p]));
      const pack = (last) => {
        const placed = [];
        for (const [repo, list] of groups) {
          const r = gap * Math.sqrt(list.length) + 9;
          const half = Math.max(r, r > 17 ? (repo.length + 4) * 3.6 : 0); // room for the label
          const fits = ({ x, y }) =>
            x - half >= o.x &&
            x + half <= o.x + o.w &&
            y - r >= o.y + 34 &&
            y + r <= o.y + o.h - 14 &&
            placed.every(
              (p) =>
                Math.hypot(p.x - x, p.y - y) > p.r + r + 16 &&
                (Math.abs(p.x - x) > p.half + half ||
                  Math.abs(p.y - y) > p.r + r + 20)
            );
          let spot = before.get(repo); // stay put if possible, so the map stays familiar
          if (!spot || !fits(spot)) spot = null;
          for (let i = 0; i < 900 && !spot; i++) {
            const a = i * 2.4,
              d = i * 0.0012 * Math.max(o.w, o.h);
            const at = {
              x: o.x + o.w * 0.5 + Math.cos(a) * d,
              y: o.y + 34 + (o.h - 34) * 0.48 + Math.sin(a) * d
            };
            if (fits(at)) spot = at;
          }
          if (!spot && !last) return null;
          spot ??= { x: o.x + o.w * hash(repo), y: o.y + o.h - r };
          placed.push({ repo, r, half, x: spot.x, y: spot.y, n: list.length });
        }
        return placed;
      };
      piles = null;
      for (let tries = 0; !piles; tries++) {
        piles = pack(tries > 12);
        if (!piles) gap *= 0.93;
      }
      groups.forEach(([, list], g) => {
        const best = piles[g];
        list
          .sort(rank)
          .forEach((b, i) =>
            put(
              b,
              best.x + Math.cos(i * 2.39996) * gap * Math.sqrt(i + 0.3),
              best.y + Math.sin(i * 2.39996) * gap * Math.sqrt(i + 0.3),
              gap * (b.priority <= 1 ? 0.48 : b.priority === 2 ? 0.38 : 0.28)
            )
          );
      });

      // Pits: simple rows.
      const rows = (lane, r, pitch, y0) => {
        const z = zones[lane],
          per = Math.max(1, Math.floor((z.w - 32) / pitch));
        (by[lane] ?? [])
          .sort(rank)
          .forEach((b, i) =>
            put(
              b,
              z.x + 18 + (i % per) * pitch,
              Math.min(z.y + y0 + Math.floor(i / per) * pitch, z.y + z.h - 8),
              r
            )
          );
      };
      rows('deferred', 4.5, 15, 46);
      rows('blocked', 6, 22, 48);
      const y = zones.you,
        asks = by.you ?? [];
      const step = Math.min(27, (y.h - 48) / Math.max(1, asks.length));
      counts.flagged = (by.working ?? []).filter((b) => b.asks.length).length;
      asks
        .sort(rank)
        .forEach((b, i) =>
          put(b, y.x + 18, y.y + 52 + i * step, Math.min(8, step * 0.36))
        );

      // Working: a bench for each holder.
      const wz = zones.working;
      const holders = Object.entries(
        Object.groupBy(by.working ?? [], (b) => b.who ?? 'someone')
      ).sort((a, b) => (a[0] < b[0] ? -1 : 1));
      const cols = Math.max(
        2,
        Math.ceil(Math.sqrt(holders.length * (wz.w / wz.h)))
      );
      const lines = Math.max(1, Math.ceil(holders.length / cols));
      for (const a of agents.values()) a.off = true;
      holders.forEach(([who, list], i) => {
        const x = wz.x + ((i % cols) + 0.5) * (wz.w / cols);
        const yy =
          wz.y + 38 + (Math.floor(i / cols) + 0.5) * ((wz.h - 38) / lines);
        const a = hire(who, x, yy);
        Object.assign(a, {
          hx: x,
          hy: yy,
          off: false,
          asleep: list.every((b) => b.expired),
          flag: list.some((b) => b.asks.length)
        });
        list.sort(rank).forEach((b, k) => put(b, x + 20 + k * 17, yy + 6, 7.5));
      });

      // Done: the abacus. The top rod is the current hour.
      const d = zones.done,
        now = world.now(),
        rowH = (d.h - 40) / 24;
      rods = Array.from({ length: 24 }, (_, i) => ({
        y: d.y + 40 + (i + 0.5) * rowH,
        n: 0,
        t: now - i * HOUR
      }));
      const thisHour = Math.floor(now / HOUR);
      const done = (by.done ?? []).sort((a, b) => a.closed - b.closed);
      const perRod = {};
      for (const b of done) {
        const i = thisHour - Math.floor(b.closed / HOUR);
        perRod[i] = (perRod[i] ?? 0) + 1;
      }
      const pitch = Math.min(
        11,
        (d.w - 74) / Math.max(12, ...Object.values(perRod))
      );
      for (const b of done) {
        const rod =
          rods[
            Math.min(23, Math.max(0, thisHour - Math.floor(b.closed / HOUR)))
          ];
        put(
          b,
          d.x + 46 + rod.n++ * pitch,
          rod.y,
          Math.min(5.6, pitch * 0.52, rowH * 0.42)
        );
      }
      for (const id of tokens.keys())
        if (!world.beads.has(id)) tokens.delete(id);
    };

    const hire = (who, x, y) => {
      if (!agents.has(who)) {
        const [machine, kind = '', session = ''] = who.split('/');
        agents.set(who, {
          who,
          kind,
          x,
          y,
          hx: x,
          hy: y,
          jobs: [],
          seed: hash(who) * 9,
          fade: 0,
          label: machine.length > 12 ? 'chat' : machine,
          sub: [kind, session.slice(0, 4)].filter(Boolean).join(' ')
        });
      }
      return agents.get(who);
    };

    // A claim sends the agent out to fetch; a close sends it to the abacus.
    const onMove = ({ bead, from, to }) => {
      dirty = true;
      const t = tokens.get(bead.id);
      const start = t && { x: t.x, y: t.y };
      queueMicrotask(() => {
        if (dirty && zones.open) {
          arrange();
          dirty = false;
        }
        const tok = tokens.get(bead.id);
        if (!tok) return;
        if (start) Object.assign(tok, start);
        else tok.pop = 1;
        const verb = {
          open: 'opened',
          working: 'picked up',
          done: 'done',
          you: 'needs you',
          blocked: 'blocked',
          deferred: 'put on ice'
        }[to];
        notes.push({ id: bead.id, text: `${verb}: ${bead.title}`, age: 0 });
        if (notes.length > 5) notes.shift();
        if (
          !bead.who ||
          (to !== 'working' && !(from === 'working' && to === 'done'))
        )
          return;
        const z = zones.working;
        const a =
          agents.get(bead.who) ??
          hire(bead.who, z.x + z.w * hash(bead.who), z.y + z.h * 0.6);
        a.jobs.push({ id: bead.id, step: 'fetch' });
        tok.held = true; // stays put until the agent arrives
      });
    };
    const offs = [
      world.on('move', onMove),
      world.on('update', () => {
        dirty = true;
      }),
      world.on('gone', () => {
        dirty = true;
      }),
      world.on('reset', () => {
        tokens.clear();
        agents.clear();
        notes = [];
        dirty = true;
      })
    ];

    const walk = (a, x, y, dt) => {
      const d = Math.hypot(x - a.x, y - a.y),
        step = (190 + a.jobs.length * 170) * dt;
      a.moving = d > 2;
      if (d <= step) {
        a.x = x;
        a.y = y;
        return true;
      }
      a.x += ((x - a.x) / d) * step;
      a.y += ((y - a.y) / d) * step;
      return false;
    };
    const act = (a, dt) => {
      a.fade = Math.min(1, a.fade + dt * 2);
      const job = a.jobs[0],
        t = job && tokens.get(job.id);
      if (job && !t) {
        a.jobs.shift();
        return;
      }
      if (job?.step === 'fetch') {
        if (walk(a, t.x - 10, t.y - 4, dt)) job.step = 'carry';
        return;
      }
      if (job) {
        const there = walk(a, t.tx - 12, t.ty - 4, dt);
        t.x = a.x + 11;
        t.y = a.y - 3;
        if (there) {
          t.held = false;
          a.jobs.shift();
        }
        return;
      }
      if (a.off) {
        a.moving = true;
        a.leaving = (a.leaving ?? 1) - dt * 0.6;
        a.y += 26 * dt;
        if (a.leaving <= 0) agents.delete(a.who);
        return;
      }
      a.leaving = undefined;
      walk(a, a.hx, a.hy, dt);
    };

    const draw = (g, size, dt, time) => {
      if (size.changed || !zones.open) {
        layout(size);
        piles = [];
        dirty = true;
      }
      if (dirty || (time | 0) % 20 === 0) {
        arrange();
        dirty = false;
      }
      g.fillStyle = GROUND;
      g.fillRect(0, 0, size.w, size.h);

      const title = (z, text, n, colour = INK) => {
        g.fillStyle = colour;
        g.font = `700 21px ${DISPLAY}`;
        g.fillText(n ?? 0, z.x + 10, z.y + 25);
        const nx = z.x + 17 + g.measureText(n ?? 0).width;
        g.font = `600 14px ${BODY}`;
        g.fillText(text, nx, z.y + 24);
      };
      const slab = (z, fill) => {
        g.fillStyle = fill;
        g.beginPath();
        g.roundRect(z.x, z.y, z.w, z.h, 6);
        g.fill();
      };
      slab(zones.deferred, '#24504c');
      slab(zones.blocked, '#0b1a17');
      slab(zones.you, counts.you ? '#54291f' : PIT);
      slab(zones.done, PIT);

      // Worn paths between the places.
      g.strokeStyle = '#1f443c';
      g.lineWidth = 15;
      g.lineCap = 'round';
      const c = (z, fx, fy) => [z.x + z.w * fx, z.y + z.h * fy];
      const path = (p, q, bend) => {
        g.beginPath();
        g.moveTo(...p);
        g.quadraticCurveTo((p[0] + q[0]) / 2, (p[1] + q[1]) / 2 + bend, ...q);
        g.stroke();
      };
      path(c(zones.open, 0.72, 0.6), c(zones.working, 0.5, 0.6), 46);
      path(c(zones.working, 0.5, 0.6), c(zones.done, -0.01, 0.5), -38);
      path(c(zones.working, 0.5, 0.6), c(zones.you, 0.5, 1.02), 0);
      path(c(zones.working, 0.5, 0.6), c(zones.blocked, 0.5, -0.02), 0);

      title(zones.open, 'open', counts.open);
      title(zones.deferred, 'on ice', counts.deferred);
      title(
        zones.you,
        `waiting on you${counts.flagged ? `, plus ${counts.flagged} flagged below` : ''}`,
        counts.you,
        counts.you ? '#ffd9c8' : INK
      );
      title(zones.working, 'being worked on', counts.working);
      title(zones.blocked, 'stuck in the tar', counts.blocked);
      title(zones.done, 'done in 24 hours', counts.done);

      g.font = `600 12px ${BODY}`;
      g.textAlign = 'center';
      for (const p of piles) {
        g.fillStyle = '#12302a';
        g.beginPath();
        g.arc(p.x, p.y, p.r, 0, 7);
        g.fill();
        if (p.r > 17) {
          g.fillStyle = '#b9c4ad';
          g.fillText(`${p.repo} ${p.n}`, p.x, p.y + p.r + 13);
        }
      }
      g.textAlign = 'left';
      g.lineWidth = 1.5;
      rods.forEach((rod, i) => {
        g.strokeStyle = i ? '#2d5148' : '#7a9080';
        g.beginPath();
        g.moveTo(zones.done.x + 38, rod.y);
        g.lineTo(zones.done.x + zones.done.w - 12, rod.y);
        g.stroke();
        if (i % 3) return;
        g.fillStyle = '#9fb09f';
        g.fillText(
          `${String(new Date(rod.t).getHours()).padStart(2, '0')}h`,
          zones.done.x + 10,
          rod.y + 4
        );
      });

      for (const t of tokens.values()) {
        if (!t.held) {
          const k = 1 - Math.exp(-dt * 5);
          t.x += (t.tx - t.x) * k;
          t.y += (t.ty - t.y) * k;
        }
        t.pop = Math.max(0, (t.pop ?? 0) - dt);
        const b = t.bead,
          r = t.r * (1 + t.pop * 1.6);
        g.globalAlpha = world.shown(b)
          ? b.lane === 'deferred'
            ? 0.65
            : 1
          : 0.12;
        // A bead is a ring: glass around a hole.
        g.strokeStyle = world.colour(b.repo);
        g.lineWidth = r * 0.95;
        g.beginPath();
        g.arc(t.x, t.y, r * 0.58, 0, 7);
        g.stroke();
        if (r > 5) {
          g.fillStyle = '#ffffff99';
          g.beginPath();
          g.arc(t.x - r * 0.42, t.y - r * 0.45, r * 0.17, 0, 7);
          g.fill();
        }
        if (b.lane === 'working' && b.lease && !t.held) {
          const left = Math.max(
            0,
            Math.min(1, (b.lease - Date.now()) / 300_000)
          );
          g.strokeStyle = left > 0.25 ? INK : HOT;
          g.lineWidth = 1.5;
          g.beginPath();
          g.arc(
            t.x,
            t.y,
            r + 3,
            -Math.PI / 2,
            -Math.PI / 2 + left * Math.PI * 2
          );
          g.stroke();
        }
        if (world.selected === b.id) {
          g.strokeStyle = INK;
          g.lineWidth = 2;
          g.beginPath();
          g.arc(t.x, t.y, r + 6, 0, 7);
          g.stroke();
        }
      }
      g.globalAlpha = 1;

      // Questions waiting on the owner, spelled out.
      g.font = `600 13px ${BODY}`;
      g.save();
      g.beginPath();
      g.rect(zones.you.x, zones.you.y, zones.you.w - 10, zones.you.h);
      g.clip();
      g.fillStyle = '#ffd9c8';
      for (const t of tokens.values())
        if (t.bead.lane === 'you')
          g.fillText(
            t.bead.asks[0]?.headline ?? t.bead.title,
            t.tx + 16,
            t.ty + 4.5
          );
      g.restore();

      for (const a of agents.values()) {
        act(a, dt);
        person(g, a, time);
      }

      notes = notes.filter((n) => (n.age += dt) < 5);
      g.font = `600 13px ${BODY}`;
      for (const n of notes) {
        const t = tokens.get(n.id);
        if (!t) continue;
        const text = n.text.length > 46 ? `${n.text.slice(0, 45)}…` : n.text,
          w = g.measureText(text).width + 14;
        const x = Math.max(6, Math.min(t.x - w / 2, size.w - w - 6)),
          y = t.y - 40;
        g.globalAlpha = Math.min(1, 5 - n.age);
        g.fillStyle = INK;
        g.beginPath();
        g.roundRect(x, y, w, 21, 3);
        g.fill();
        g.fillStyle = GROUND;
        g.fillText(text, x + 7, y + 15);
      }
      g.globalAlpha = 1;
    };

    const person = (g, a, time) => {
      const busy = !a.moving && !a.asleep;
      const hop = a.moving ? Math.abs(Math.sin(time * 13 + a.seed)) * 4 : 0;
      const nod = busy ? Math.max(0, Math.sin(time * 5 + a.seed)) * 2.5 : 0;
      const coat = COATS[a.kind] ?? '#c9b98c';
      g.save();
      g.globalAlpha = Math.max(0, a.leaving ?? a.fade);
      g.translate(a.x, a.y);
      g.fillStyle = '#0a1c1866';
      g.beginPath();
      g.ellipse(0, 13, 10, 3.5, 0, 0, 7);
      g.fill();
      g.translate(0, -hop + nod);
      g.fillStyle = coat;
      g.beginPath();
      g.roundRect(-8, -9, 16, 21, [9, 9, 4, 4]);
      g.fill();
      g.fillStyle = '#1b2b27';
      if (a.asleep) {
        g.fillRect(-5, -2, 4, 1.5);
        g.fillRect(2, -2, 4, 1.5);
      } else {
        g.beginPath();
        g.arc(-2, -2, 1.7, 0, 7);
        g.arc(4, -2, 1.7, 0, 7);
        g.fill();
      }
      if (a.kind === 'dispatch') {
        g.strokeStyle = coat;
        g.lineWidth = 2;
        g.beginPath();
        g.moveTo(0, -9);
        g.lineTo(0, -15);
        g.stroke();
        g.fillStyle = HOT;
        g.beginPath();
        g.arc(0, -16, 2.5, 0, 7);
        g.fill();
      }
      if (a.kind === 'codex') {
        g.fillStyle = '#35524b';
        g.fillRect(-9, -9, 18, 4);
        g.fillRect(-6, -13, 12, 5);
      }
      if (a.flag) {
        g.fillStyle = HOT;
        g.fillRect(-14, -26, 1.8, 30);
        g.beginPath();
        g.moveTo(-13, -26);
        g.lineTo(0, -21);
        g.lineTo(-13, -16);
        g.fill();
      }
      g.translate(0, hop - nod);
      if (!a.moving) {
        g.textAlign = 'center';
        g.fillStyle = INK;
        g.font = `600 13px ${BODY}`;
        g.fillText(a.label, 0, 30);
        g.fillStyle = '#a9b8a4';
        g.font = `500 12px ${BODY}`;
        g.fillText(a.asleep ? 'claim expired' : a.sub, 0, 44);
      }
      g.restore();
    };

    const s = stage(root, draw);
    pointer(s.canvas, (x, y) => {
      let best = null,
        near = 13;
      for (const t of tokens.values()) {
        const wide =
          t.bead.lane === 'you' &&
          x > t.x &&
          x < zones.you.x + zones.you.w &&
          Math.abs(y - t.y) < 11;
        const d = wide ? 1 : Math.hypot(t.x - x, t.y - y);
        if (d < near && world.shown(t.bead)) {
          near = d;
          best = t.bead;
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
