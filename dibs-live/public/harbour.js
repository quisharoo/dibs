import {
  boatCard,
  crew,
  isFailing,
  isLive,
  needsYou,
  requestRow
} from './boat.js';
import { placeFleet } from './fleet.js';
import { statusLine } from './status.js';
import { connect, world } from './world.js';

// One sail colour per repo, in the order world.repos() lists them. No red: that
// is for failures. No amber: that is for tasks that need you.
const SAILS = [
  '#8ed8de',
  '#e3b2e8',
  '#a5d99b',
  '#8fb4f5',
  '#f3a9bd',
  '#d8c7a0',
  '#6fc7ae',
  '#b7a6f0'
];

function paintHarbour(root, card) {
  const find = (s) => root.querySelector(s),
    canvas = find('canvas'),
    ctx = canvas.getContext('2d');
  const clock = find('.clock'),
    needs = find('.needs'),
    ring = find('.ring'),
    caption = find('.caption');
  const still = matchMedia('(prefers-reduced-motion: reduce)');
  const layer = document.createElement('canvas'),
    bg = layer.getContext('2d');
  let w = 1,
    h = 1,
    D = 1,
    S = 1,
    Y = 1,
    tx = 0,
    ty = 0;
  let requests = false,
    fresh = false,
    boats = [],
    failing = [],
    asks = [],
    buoy = { x: 0, y: 0, size: 1 },
    stars = [],
    hits = [],
    hover = '',
    last = 0,
    dirty = true,
    signature = '',
    flights = [];
  const TAU = Math.PI * 2;
  const LABEL_FONT = getComputedStyle(root).fontFamily;
  function hash(x) {
    let n = 7;
    for (const c of String(x)) n = Math.imul(n ^ c.charCodeAt(0), 16777619);
    return (n >>> 0) / 4294967296;
  }
  function random(seed) {
    let i = seed;
    return () => {
      i = (Math.imul(i, 1664525) + 1013904223) >>> 0;
      return i / 4294967296;
    };
  }
  function disk(g, x, y, r, c) {
    g.fillStyle = c;
    g.beginPath();
    g.arc(x, y, r, 0, TAU);
    g.fill();
  }
  function path(g, c, ...pts) {
    g.fillStyle = c;
    g.beginPath();
    g.moveTo(pts[0], pts[1]);
    for (let i = 2; i < pts.length; i += 2) g.lineTo(pts[i], pts[i + 1]);
    g.closePath();
    g.fill();
  }
  function line(g, c, width, x, y, u, v) {
    g.strokeStyle = c;
    g.lineWidth = width;
    g.beginPath();
    g.moveTo(x, y);
    g.lineTo(u, v);
    g.stroke();
  }
  function glow(g, x, y, r, c) {
    const a = g.createRadialGradient(x, y, 0, x, y, r);
    a.addColorStop(0, c);
    a.addColorStop(1, c.slice(0, 7) + '00');
    disk(g, x, y, r, a);
  }
  function sky(g, y, z, stops) {
    const a = g.createLinearGradient(0, y, 0, z);
    for (const [p, c] of stops) a.addColorStop(p, c);
    g.fillStyle = a;
    g.fillRect(0, y, w, z - y);
  }
  function pine(g, x, y, r, c) {
    line(g, c, r * 0.05, x, y, x, y - r);
    for (let j = 0; j < 7; j++) {
      const t = y - r + j * r * 0.11,
        b = r * (0.067 + j * 0.018);
      path(
        g,
        c,
        x,
        t,
        x - b,
        t + r * 0.29,
        x + 0.015 * r,
        t + r * 0.24,
        x + b,
        t + r * 0.29
      );
    }
  }
  function shore(g) {
    const r = random(731);
    sky(g, 0, Y + 1, [
      [0, '#07152f'],
      [0.32, '#203c69'],
      [0.6, '#646894'],
      [0.79, '#e79589'],
      [0.94, '#ffc28a'],
      [1, '#ffe0ae']
    ]);
    const mx = 0.215 * w,
      my = Y * 0.49,
      m = 26 * S;
    glow(g, mx, my, m * 4.8, '#ffdea63b');
    glow(g, mx, my, m * 2, '#fff2cd42');
    disk(g, mx, my, m, '#fff1c8');
    for (let i = 0; i < 32; i++) {
      const x = r() * w,
        y = Y * (0.56 + 0.31 * r()),
        a = S * (20 + r() * 110);
      path(
        g,
        i % 2 ? '#ffd3ab32' : '#493e7624',
        x - a,
        y,
        x - a * 0.3,
        y - 2 * S,
        x - a * 0.12,
        y - 5 * S,
        x + a * 0.22,
        y - 4 * S,
        x + a * 0.48,
        y - S,
        x + a,
        y + S
      );
    }
    for (let k = 0; k < 4; k++) {
      g.beginPath();
      g.moveTo(0, Y);
      for (let x = 0; x < w + 4; x += 3) {
        const q = x / w;
        const amp = (k === 3 ? 21 : 40 - k * 4) * S;
        const level =
          amp *
          (1.15 +
            0.49 * Math.cos(q * 13 + k * 2) +
            0.18 * Math.sin(q * 37 - k) +
            0.08 * Math.sin(q * 71 + k) +
            0.048 * Math.sin(q * 150) +
            0.12 * r()) *
          (1 - 0.66 * Math.sin(Math.PI * q));
        g.lineTo(x, Y - level + S * (k * 6 - 18));
      }
      g.lineTo(w, Y + 1);
      g.closePath();
      g.fillStyle = ['#a77384', '#765b7b', '#423e66', '#243152'][k];
      g.fill();
    }
    sky(g, Y, h, [
      [0, '#926980'],
      [0.08, '#515980'],
      [0.26, '#2c496c'],
      [0.56, '#153554'],
      [1, '#06182f']
    ]);
    for (let i = 0; i < 1000; i++) {
      const u = r(),
        y = Y + (h - Y) * u,
        x = r() * w;
      line(
        g,
        r() > 0.52 ? '#b4d7f220' : '#060b3026',
        0.4 + u * 0.85,
        x,
        y,
        x + (1 + r() * 16 + u * 12) * S,
        y
      );
    }
    for (let i = 0; i < 98; i++) {
      const x = r() * w * 0.385,
        sp = 1 - x / (w * 0.4),
        y = Y - S * (5 + sp * (10 + 33 * Math.cos((4 * x) / w)) + r() * 12);
      const a = S * (3 + 7 * r());
      path(
        g,
        '#172a46',
        x - a,
        Y + S,
        x - a,
        y,
        x - a * 0.27,
        y - a * 0.62,
        x + a,
        y,
        x + a,
        Y + S
      );
      if (r() > 0.3)
        line(g, '#ffc381', 1.45 * S, x, y + S * 3, x + S * 1.6, y + S * 3);
    }
    for (let j = 0; j < 29; j++)
      pine(g, j * w * 0.007, Y - 10 * S, (12 + 30 * r()) * S, '#112642');
    path(
      g,
      '#0d213d',
      0,
      Y - 13 * S,
      w * 0.092,
      Y - 6 * S,
      w * 0.156,
      Y - 2 * S,
      w * 0.245,
      Y + 4 * S,
      0,
      Y + 10 * S
    );
    for (let j = 0; j < 10; j++) {
      const x = r() * 0.29 * w;
      for (let i = 0; i < 9; i++) {
        const a = r() * 4 * S,
          b = Y + (6 + r() * 21) * S;
        line(g, '#ffc59860', 0.85 * S, x - a, b, x + a, b);
      }
    }
    // The headland and the keeper's cottage.
    g.save();
    g.translate(tx, ty);
    g.scale(S, S);
    const base = (Y - ty) / S,
      right = (w - tx) / S;
    path(
      g,
      '#16263d',
      -125,
      base + 15,
      -97,
      base - 3,
      -81,
      base - 7,
      -62,
      base - 23,
      -28,
      base - 32,
      20,
      base - 31,
      54,
      base - 40,
      right,
      base - 42,
      right,
      base + 33
    );
    for (let i = 0; i < 34; i++) {
      const x = 42 + r() * right;
      pine(g, x, base - 21, (12 + r() * 51) * Math.min(1, x / 85), '#10213b');
    }
    path(
      g,
      '#0b1c34',
      -142,
      base + 17,
      -122,
      base + 10,
      -111,
      base + 9,
      -88,
      base - 3,
      -69,
      base - 4,
      -44,
      base - 18,
      -22,
      base - 22,
      9,
      base - 23,
      65,
      base - 38,
      right,
      base - 34,
      right,
      base + 51,
      83,
      base + 32,
      15,
      base + 26,
      -54,
      base + 21
    );
    for (let i = 0; i < 35; i++) {
      const x = -130 + r() * (right + 130),
        y = base + 16 + Math.max(0, x) * 0.13 + r() * 7;
      path(g, '#0c1c34', x - 11, y, x - 5, y - 7, x + 4, y - 8, x + 13, y + 1);
    }
    const top = 5,
      b = base - 27;
    path(g, '#ffdbab', -9, top, 9, top, 15, b, -15, b);
    path(g, '#997480', 1, top, 9, top, 15, b, -3, b);
    for (let i = 0; i < 2; i++) {
      const lo = 0.18 + i * 0.39,
        hi = lo + 0.18,
        a = 9 + lo * 6,
        d = 9 + hi * 6;
      path(g, '#d15447', -a, b * lo, a, b * lo, d, b * hi, -d, b * hi);
      path(g, '#773c54', 0, b * lo, a, b * lo, d, b * hi, -2, b * hi);
    }
    g.fillStyle = '#19233a';
    g.fillRect(-6, b - 11, 6, 11);
    g.fillRect(-4, b * 0.45, 3, 6);
    path(g, '#182036', -15, 4, 15, 4, 9, 11, -9, 11);
    for (let n = -14; n <= 14; n += 7) line(g, '#141e33', 1, n, -2, n, 5);
    line(g, '#141e33', 1, -15, -2, 15, -2);
    g.fillStyle = '#162037';
    g.fillRect(-8, -11, 16, 15);
    g.fillStyle = requests ? '#ffe5a0' : '#b8daef';
    g.fillRect(-6, -9, 12, 11);
    path(g, '#13223c', -12, -11, -4, -18, 4, -18, 12, -11);
    line(g, '#19223c', 1, 0, -18, 0, -26);
    disk(g, 0, -26, 1.6, '#13223c');
    g.fillStyle = '#bf8e7c';
    g.fillRect(19, b - 15, 33, 15);
    path(g, '#ffe1b4', 17, b, 17, b - 15, 25, b - 25, 33, b - 15, 33, b);
    path(g, '#502f44', 24, b - 25, 48, b - 25, 57, b - 14, 32, b - 14);
    g.fillStyle = '#19243b';
    g.fillRect(41, b - 30, 4, 8);
    g.fillRect(22, b - 10, 5, 11);
    g.fillStyle = '#ffd38b';
    g.fillRect(36, b - 10, 4, 5);
    g.fillRect(45, b - 10, 4, 5);
    glow(g, 38, b - 7, 14, '#ffb45788');
    g.restore();
  }
  function reflect(g, x, y, a, b, colour, t, strength = 1) {
    for (let j = 1; j <= 24; j++) {
      const p = j / 24,
        px = x + Math.sin(j * 23.4 + t * 0.6) * p * a * 0.5;
      const L =
        a * (0.18 + 0.59 * p) * (0.6 + 0.4 * Math.sin(j * 4 + t * 0.97));
      const py = y + p * b + Math.sin(j + t * 0.6) * S;
      g.globalAlpha =
        strength * (1 - p) * (0.39 + 0.19 * Math.sin(t * 0.6 + j * 5.2));
      line(g, colour, S * (0.8 + p), px - L, py, px + L, py);
    }
    g.globalAlpha = 1;
  }
  function boat(g, x, y, size, phase, t, col, asking) {
    const a = Math.sin(t * 0.76 + phase),
      b = Math.cos(t * 0.55 + phase);
    x += size * b * 3;
    y += a * size * 1.25;
    const strength = asking ? 1 : 0.55;
    reflect(g, x, y + 3 * size, 19 * size, 36 * size, col, t + phase, strength);
    g.save();
    g.globalAlpha = strength;
    g.translate(x, y);
    g.scale(size, size);
    g.rotate(b * 0.03);
    line(g, '#ffe4be', 1, -1, -5, -1, -53);
    path(g, '#fff0c8', -4, -48, -4, -11, -21, -11, -15, -20, -9, -34);
    path(g, col, 1, -50, 20, -13, 1, -10);
    path(g, '#ffffff3d', 2, -44, 12, -14, 2, -12);
    path(g, '#ec714c', -1, -54, -14, -52, -1, -49);
    line(g, '#d9b791', 0.9, -4, -47, -26, -5);
    path(g, '#12203a', -26, -7, 26, -9, 17, 0, -16, 0);
    line(g, '#f8cb9d', 1.4, -26, -7, 26, -9);
    line(g, '#96c2ce', 1, -27, 1, 21, 1);
    if (asking) {
      glow(g, -2, -9, 10, '#ffaa44a6');
      disk(g, -2, -9, 1.65, '#fff1b1');
      // The lighthouse's own light, at the masthead.
      glow(g, 0, -56, 22, '#ffc45fd9');
      disk(g, 0, -56, 3.4, '#fff3c4');
    }
    g.restore();
  }
  // The task that needs you, cut to the room before the next boat.
  function label(g, { b, x, y, gap }) {
    const room = Math.min(gap - 12, w * 0.8, 340);
    const fit = (text) => {
      if (g.measureText(text).width <= room) return text;
      let cut = text;
      while (cut && g.measureText(cut + '…').width > room)
        cut = cut.slice(0, -1);
      return cut.length > 5 ? cut.trimEnd() + '…' : '';
    };
    g.save();
    g.textAlign = 'center';
    g.textBaseline = 'top';
    g.shadowColor = '#06182f';
    g.shadowBlur = 5 * D;
    g.font = `600 ${w < 600 ? 13 : 15}px ${LABEL_FONT}`;
    g.fillStyle = '#fff4db';
    g.fillText(fit(b.title), x, y + 5);
    g.font = `600 ${w < 600 ? 11 : 12}px ${LABEL_FONT}`;
    g.fillStyle = '#ffd28a';
    g.fillText(fit('Needs you'), x, y + 23);
    g.restore();
  }
  // A life ring lying on the water, seen from the shore.
  function lifeRing(g, x, y, size, t, pulse) {
    y += Math.sin(t * 0.8) * size;
    reflect(g, x, y + 9 * size, 13 * size, 20 * size, '#ff6b5a', t);
    if (pulse) {
      // A slow pulse, never a flash, and only while one needs you.
      g.globalAlpha = 0.6 + 0.4 * Math.sin(t * 1.3);
      glow(g, x, y, 30 * size, '#ff5b4a7a');
      g.globalAlpha = 1;
    }
    g.save();
    g.translate(x, y);
    g.scale(size, size);
    g.rotate(Math.sin(t * 0.7) * 0.07);
    g.scale(1, 0.66);
    const arc = (r, width, colour, from = 0, to = TAU, dy = 0) => {
      g.strokeStyle = colour;
      g.lineWidth = width;
      g.beginPath();
      g.arc(0, dy, r, from, to);
      g.stroke();
    };
    arc(13, 9, '#7d2433', 0, TAU, 4);
    arc(13, 9, '#ea4d40');
    for (let i = 0; i < 4; i++) {
      const mid = Math.PI / 4 + (i * Math.PI) / 2;
      arc(13, 9, '#fff0d6', mid - 0.3, mid + 0.3);
      // The grab line, loose between the white bands.
      arc(19.2, 1.1, '#ffe4be', mid + 0.3, mid + Math.PI / 2 - 0.3);
    }
    arc(14.6, 1.6, '#ffffff59', Math.PI * 1.08, Math.PI * 1.92);
    g.restore();
  }
  let firstLive;
  function frame(ms) {
    if (document.hidden) return;
    if (!dirty && (!fresh || still.matches || ms - last < 64)) return;
    last = ms;
    if (dirty) {
      shore(bg);
      dirty = false;
    }
    const t = still.matches ? 0 : ms / 1000;
    ctx.drawImage(layer, 0, 0, w, h);
    hits = [];
    for (const star of stars) {
      const x = star.u * w,
        y = star.v * Y,
        l =
          star.a * Math.max(1, S) * (card.selected === star.item.id ? 2.4 : 1);
      ctx.globalAlpha = 0.76 + 0.2 * Math.sin(star.p + t * 0.54);
      if (l > 1.18) {
        glow(ctx, x, y, l * 5, '#ffddb549');
        line(ctx, '#ffebc9af', 0.65, x - l * 2.7, y, x + l * 2.7, y);
        line(ctx, '#ffebc9ce', 0.65, x, y - l * 3, x, y + l * 3);
      }
      disk(ctx, x, y, Math.max(0.65, l), '#ffedcd');
      ctx.globalAlpha = 1;
      hits.push({ x, y, r: w < 600 ? 22 : 14, item: star.item });
    }
    reflect(ctx, 0.215 * w, Y + 5 * S, 63 * S, 0.25 * h, '#ffd7a3', t);
    if (requests) {
      ctx.save();
      ctx.translate(tx, ty - 3 * S);
      ctx.rotate(0.09 + 0.115 * Math.sin(t * 0.24));
      const beam = ctx.createLinearGradient(0, 0, -0.66 * w, 0);
      beam.addColorStop(0, '#ffda88a3');
      beam.addColorStop(0.33, '#ffe7a43a');
      beam.addColorStop(1, '#ffe7a400');
      path(
        ctx,
        beam,
        0,
        -4 * S,
        -w * 0.66,
        -w * 0.075,
        -w * 0.66,
        w * 0.075,
        0,
        4 * S
      );
      ctx.restore();
      glow(ctx, tx, ty - 3 * S, 56 * S, '#ffbe5587');
      glow(ctx, tx, ty - 3 * S, 21 * S, '#ffdc77f4');
      disk(ctx, tx, ty - 3 * S, 3 * S, '#fff8cd');
      reflect(ctx, tx, Y + 28 * S, 23 * S, 51 * S, '#f7b564', t);
    }
    const asking = boats.filter(needsYou),
      others = boats.filter((b) => !needsYou(b));
    const spots = placeFleet(asking.length, others.length, {
      w,
      h,
      horizon: Y,
      scale: S
    });
    const labels = [];
    for (const [b, { x, y, size, gap }] of [
      ...others.map((b, i) => [b, spots.others[i]]),
      ...asking.map((b, i) => [b, spots.asking[i]])
    ]) {
      const lit = needsYou(b);
      const sail = SAILS[world.repos().indexOf(b.repo)] ?? '#cfd6de';
      boat(
        ctx,
        x,
        y,
        size * (card.selected === b.id ? 1.12 : 1),
        hash(b.id) * 40,
        t,
        sail,
        lit
      );
      if (lit) labels.push({ b, x, y, gap });
      const r = Math.min(Math.max(24, 33 * size), Math.max(20, gap / 2));
      hits.push({ x, y: y - 18 * size, r, item: b });
    }
    // After every boat, so no reflection runs through a name.
    for (const l of labels) label(ctx, l);
    if (failing.length) {
      const { x, y, size } = buoy;
      lifeRing(ctx, x, y, size, t, failing.some(needsYou));
      // The card of a listed failure points at the ring.
      const item = failing.find((b) => b.id === card.selected);
      if (item) hits.push({ x, y, r: 24, item });
    }
    flights = flights.filter((f) => ms - f.start < 2400);
    for (const f of flights) {
      const p = (ms - f.start) / 2400,
        q = 1 - (1 - p) ** 2;
      const x = f.x * (1 - q) + f.u * w * q,
        y = f.y * (1 - q) + f.v * Y * q - 32 * S * Math.sin(q * Math.PI);
      glow(ctx, x, y, 14 * S, '#ffd991bc');
      disk(ctx, x, y, 2 * S, '#fff3c9');
    }
    // Blend in the first live snapshot over the shore that is already visible.
    if (fresh && firstLive === undefined) firstLive = ms;
    const dim = fresh
      ? still.matches
        ? 0
        : Math.max(0, 1 - (ms - firstLive) / 420) ** 2
      : 1;
    if (dim > 0) {
      ctx.globalAlpha = dim;
      if (fresh) ctx.drawImage(layer, 0, 0, w, h);
      ctx.fillStyle = '#0c152a60';
      ctx.fillRect(0, 0, w, h);
      ctx.globalAlpha = 1;
    }
    if (card.needsLayout) card.layout(hits, w, h);
  }
  function fit() {
    w = Math.max(1, root.clientWidth);
    h = Math.max(1, root.clientHeight);
    D = Math.min(devicePixelRatio || 1, 2, 2400 / w);
    S = Math.min(w / 680, h / 450, Math.max(0.66, w / 830));
    if (w < 540) S = Math.min(0.94, w / 415, h / 410);
    Y = h * 0.585;
    tx = w * 0.814;
    ty = Y - 132 * S;
    Object.assign(find('.beacon').style, {
      left: tx + 'px',
      top: ty - 20 * S + 'px',
      height: 146 * S + 'px'
    });
    // One quiet ring above the totals, or beside them on a short screen.
    const pad = Math.max(w * 0.042, 12);
    const short = h < 560;
    buoy = {
      x: short ? w * 0.55 : pad + 17,
      y: short ? h - 34 : h * 0.885,
      size: 0.72
    };
    Object.assign(ring.style, {
      left: buoy.x - 22 + 'px',
      top: buoy.y + 'px'
    });
    showAsks();
    card.needsLayout = true;
    for (const c of [canvas, layer]) {
      c.width = Math.ceil(w * D);
      c.height = Math.ceil(h * D);
      c.getContext('2d').setTransform(D, 0, 0, D, 0, 0);
    }
    placeStars();
    dirty = true;
    frame(performance.now());
  }
  // The first few requests. The list behind the button always has them all.
  function showAsks() {
    const room = h < 560 ? 1 : w < 600 || h < 800 ? 2 : 3;
    const focus = [...needs.querySelectorAll('button')].indexOf(
      document.activeElement
    );
    needs.hidden = !asks.length && !fresh;
    needs.classList.toggle('clear', !asks.length);
    find('#needs-title').textContent = asks.length
      ? 'Needs you · ' + asks.length
      : 'Nothing needs you';
    find('.asks').replaceChildren(
      ...asks.slice(0, room).map((r) => {
        const row = requestRow(r, () => card.showRequest(r.id));
        row.setAttribute('aria-haspopup', 'dialog');
        return row;
      })
    );
    const more = find('.more');
    more.hidden = asks.length <= room;
    more.textContent = 'See all ' + asks.length;
    if (focus >= 0) needs.querySelectorAll('button')[focus]?.focus();
  }
  function placeStars() {
    const sign = needs.hidden
      ? null
      : {
          x: needs.offsetLeft + needs.offsetWidth + 10,
          y: needs.offsetTop + needs.offsetHeight + 10
        };
    const gap = Math.min(34, Math.sqrt((w * Y) / (stars.length + 1)) * 0.52);
    const placed = [];
    for (const star of stars) {
      const r = random(Math.round(hash(star.item.id) * 4294967295));
      for (let tries = 0; tries < 120; tries++) {
        const u = 0.023 + 0.952 * r(),
          v = 0.034 + 0.63 * r(),
          x = u * w,
          y = v * Y;
        if (
          (x < Math.max(w * 0.36, 310) &&
            y > h * 0.065 - 10 &&
            y < h * 0.065 + 34) ||
          (sign && x < sign.x && y > h * 0.065 + 34 && y < sign.y) ||
          Math.hypot(x - 0.215 * w, y - 0.49 * Y) < 34 * S ||
          (x > tx - 47 * S && y > ty - 35 * S)
        )
          continue;
        star.u = u;
        star.v = v;
        if (placed.every((p) => (p.x - x) ** 2 + (p.y - y) ** 2 >= gap ** 2)) {
          placed.push({ x, y });
          break;
        }
      }
    }
  }
  function update(data) {
    const same = signature === data.key;
    clock.textContent = data.clock.text;
    clock.classList.toggle('warning', data.clock.tone === 'warning');
    clock.classList.toggle('loading', data.connecting);
    // Announce a change in what needs you or is failing, not each check time.
    const spoken = [
      data.asks.length && data.asks.length + ' need you',
      data.failing.length
        ? data.failing.length + ' failing'
        : data.clock.text.split(' · ')[0],
      data.failing.length && data.clock.tone === 'warning' && 'checks stopped'
    ]
      .filter(Boolean)
      .join(', ');
    const status = find('.mast .sr');
    if (status.textContent !== spoken) status.textContent = spoken;
    if (same) return;
    signature = data.key;
    fresh = data.ok;
    asks = data.asks;
    requests = data.ok && asks.length > 0;
    const beacon = find('.beacon');
    beacon.hidden = !data.owner;
    if (data.owner) beacon.href = data.owner;
    root.classList.toggle('stale', !fresh);
    for (const [selector, n, label] of [
      ['.claimed', data.current.length, 'claimed'],
      ['.closed', data.closed.length, 'closed · 24h']
    ]) {
      const button = find(selector);
      button.disabled = !n;
      button.querySelector('span').textContent = (fresh ? n + ' ' : '') + label;
    }
    const prev = new Map(
      hits
        .filter((a) => a.item.lane === 'working' && !isFailing(a.item))
        .map((a) => [a.item.id, a])
    );
    boats = data.current;
    failing = data.failing;
    const waiting = failing.filter(needsYou).length,
      held = failing.filter((b) => b.care === 'agent').length;
    ring.hidden = !failing.length;
    ring.querySelector('span').textContent = failing.length + ' failing';
    ring.querySelector('small').textContent = waiting
      ? waiting + (waiting === 1 ? ' needs you' : ' need you')
      : (held ? held + ' with an agent · none' : 'None') + ' waiting on you';
    ring.classList.toggle('asking', waiting > 0);
    showAsks();
    card.needsLayout = true;
    stars = data.closed
      .sort((a, b) => a.closed - b.closed)
      .map((item) => {
        const r = random(Math.round(hash('spark' + item.id) * 4294967295));
        return {
          item,
          u: 0.55,
          v: 0.3,
          a: 0.52 + 1.18 * r() ** 2,
          p: r() * TAU
        };
      });
    placeStars();
    for (const { item, u, v } of stars) {
      const old = prev.get(item.id);
      if (old && !still.matches && fresh)
        flights.push({ x: old.x, y: old.y, u, v, start: performance.now() });
    }
    if (hover && ![...boats, ...data.closed].some((b) => b.id === hover))
      inspect(null);
    dirty = true;
    frame(performance.now());
  }
  function inspect(b) {
    hover = b?.id || '';
    caption.classList.toggle('inspect', Boolean(b));
    if (!b) return;
    find('.detail small').textContent =
      (b.lane === 'done'
        ? 'Closed'
        : (needsYou(b) ? 'Needs you · ' : '') + crew(b.who)) +
      ' · ' +
      b.repo;
    find('.detail strong').textContent = b.title;
  }
  function pick(event) {
    const x = event.offsetX,
      y = event.offsetY;
    let best = null,
      dd = Infinity;
    for (const p of hits) {
      const d = Math.hypot(p.x - x, p.y - y);
      if (d < p.r && d < dd) {
        best = p.item;
        dd = d;
      }
    }
    return best;
  }
  canvas.addEventListener('pointermove', (ev) => {
    if (ev.pointerType !== 'mouse' || card.selected) return;
    const hit = pick(ev);
    canvas.style.cursor = hit ? 'pointer' : '';
    if ((hit?.id || '') !== hover) inspect(hit);
  });
  canvas.addEventListener('pointerleave', (ev) => {
    if (ev.pointerType === 'mouse') inspect(null);
  });
  canvas.addEventListener('click', (ev) => {
    if (card.selected) {
      card.close();
      return;
    }
    const b = pick(ev);
    if (b) card.open(b.id);
    else inspect(b);
  });
  card.inspect = inspect;
  card.draw = () => {
    dirty = true;
    frame(performance.now());
  };
  document.addEventListener('keydown', (ev) => {
    if (find('.log').open) return;
    if (ev.key === 'Escape') {
      card.close();
      inspect(null);
      return;
    }
    if (card.selected) return;
    if (ev.key === 'Enter' && ev.target === document.body && hover) {
      card.open(hover);
      return;
    }
    if (
      ev.ctrlKey ||
      ev.altKey ||
      ev.metaKey ||
      !['ArrowRight', 'ArrowLeft'].includes(ev.key)
    )
      return;
    const items = [...boats, ...stars.map((s) => s.item).reverse()];
    const index = items.findIndex((b) => b.id === hover);
    inspect(
      items[
        (index +
          items.length +
          (ev.key === 'ArrowRight' ? 1 : index < 0 ? 0 : -1)) %
          items.length
      ]
    );
  });
  const ro = new ResizeObserver(fit);
  ro.observe(root);
  fit();
  let raf;
  function run(t) {
    frame(t);
    if (!still.matches) raf = requestAnimationFrame(run);
  }
  function play() {
    cancelAnimationFrame(raf);
    dirty = true;
    if (!document.hidden) run(performance.now());
  }
  document.addEventListener('visibilitychange', play);
  still.addEventListener('change', play);
  play();
  return update;
}

const root = document.getElementById('dibs-coast');
const card = boatCard(root, world);
const update = paintHarbour(root, card);
function refresh() {
  if (world.replaying) {
    world.stopReplay();
    return;
  }
  const now = Date.now(),
    { at, ok } = world.link;
  const fresh = !!(ok && at && now - at < 30000);
  const items = [...world.beads.values()];
  const current = items
    .filter((b) => isLive(b, now) && !isFailing(b))
    .sort((a, b) => needsYou(b) - needsYou(a) || a.started - b.started);
  const failing = items.filter(isFailing).sort((a, b) => b.created - a.created);
  const closed = items.filter(
    (b) => b.lane === 'done' && b.closed > now - 86400000
  );
  const asks = world.requests;
  const owner = world.ownerPage?.startsWith('https://')
    ? world.ownerPage
    : null;
  const time = (ms) =>
    new Date(ms).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  const connecting = !at && world.link.error === 'connecting';
  const clock = statusLine(
    {
      fresh,
      connecting,
      at,
      checks: world.link.checks,
      failing: failing.length
    },
    time
  );
  update({
    current,
    failing,
    closed,
    asks,
    owner,
    clock,
    connecting,
    ok: fresh,
    key: [
      fresh,
      connecting,
      JSON.stringify(asks),
      owner,
      ...current.map((x) => x.id + x.title + x.who + needsYou(x)),
      '/',
      ...closed.map((x) => x.id + x.title),
      '/',
      ...failing.map((x) => x.id + x.title + x.care + x.who + needsYou(x))
    ].join('|')
  });
  card.refresh(fresh);
}
world.on('reset', refresh);
world.on('status', refresh);
setInterval(refresh, 5000);
connect({ harbour: true });
