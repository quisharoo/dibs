// Where each boat sits. Boats never cover each other or the label below them.
const HULL = 60; // drawn width of a boat at size 1, with room to drift
const MAST = 56; // drawn height above the waterline at size 1
export const LABEL = 38; // height kept clear below a boat that needs you
const WAKE = 8; // below the others, which carry no label

/**
 * Uses the number of rows that leaves the boats largest. Rows further back
 * are smaller, and alternate rows sit between the boats in front.
 *
 * @param {number} count
 * @param {{w:number, back:number, front:number, scale:number, below:number, clear?:boolean}} band - `clear` keeps masts below `back` and leaves room for names.
 * @returns {{x:number, y:number, size:number, gap:number}[]}
 */
function rowsOf(count, { w, back, front, scale, below, clear }) {
  if (!count) return [];
  const narrow = w < 600;
  // Labelled boats share the whole width, each name centred in its own space.
  const left = w * (clear ? 0.04 : narrow ? 0.13 : 0.17),
    span = w * (clear ? 0.92 : narrow ? 0.74 : 0.54);
  let best;
  for (let rows = 1; rows <= count; rows++) {
    const across = Math.ceil(count / rows);
    // Half a step more when rows are staggered.
    const stagger = rows > 1 ? 0.5 : 0;
    const gap = span / Math.max(1, across - (clear ? 0 : 1) + stagger);
    // The masts of the back row may stand against what is behind them.
    const depth = clear
      ? (front - back) / rows
      : (front - back - below) / Math.max(1, rows - 0.5);
    const size = Math.min(scale, gap / HULL, (depth - below) / MAST);
    if (!best || size > best.size) best = { rows, gap, depth, size };
  }
  const { rows, gap, depth } = best;
  const size = Math.max(0.2, best.size);
  const spots = [];
  for (let row = 0, placed = 0; row < rows; row++) {
    const here = Math.ceil((count - placed) / (rows - row));
    const y = front - depth * (rows - 1 - row);
    const shift = rows > 1 && row % 2 ? gap / 2 : 0;
    for (let i = 0; i < here; i++) {
      // A lone row zigzags, so a quiet harbour does not look like a queue.
      const set =
        rows === 1 && count > 1 && !clear ? [0.55, 0, 0.9, 0.3][i % 4] : 0;
      spots.push({
        x:
          count === 1 ? w * 0.44 : left + shift + gap * (i + (clear ? 0.5 : 0)),
        y: y - set * Math.max(0, front - back - below * 2) * 0.75,
        size: size * (1 - 0.25 * set) * (0.85 + (0.15 * (row + 1)) / rows),
        gap: count === 1 ? span : gap
      });
    }
    placed += here;
  }
  return spots;
}

/**
 * Boats that need the owner are large and in front. The rest stay small, near
 * the horizon, so they never compete.
 *
 * @param {number} asking
 * @param {number} others
 * @param {{w:number, h:number, horizon:number, scale:number}} view
 */
export function placeFleet(asking, others, { w, h, horizon, scale }) {
  const front = h * 0.85 - LABEL;
  const line = horizon + (front - horizon) * (asking ? 0.22 : 0.6);
  return {
    asking: rowsOf(asking, {
      w,
      back: others ? line + WAKE : horizon,
      front,
      scale,
      below: LABEL,
      clear: true
    }),
    others: rowsOf(others, {
      w,
      back: horizon,
      front: line,
      scale: scale * 0.5,
      below: WAKE
    })
  };
}
