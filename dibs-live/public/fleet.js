// Where each boat sits. Boats never cover each other or the label below them.
const HULL = 60; // drawn width of a boat at size 1, with room to drift
const MAST = 56; // drawn height above the waterline at size 1
export const LABEL = 20; // height kept clear below each hull

/**
 * Uses the number of rows that leaves the boats largest. Rows further back
 * are smaller, and alternate rows sit between the boats in front.
 *
 * @param {number} count
 * @param {{w:number, h:number, horizon:number, scale:number}} view
 * @returns {{x:number, y:number, size:number, gap:number}[]}
 */
export function placeFleet(count, { w, h, horizon, scale }) {
  if (!count) return [];
  const narrow = w < 600;
  const left = w * (narrow ? 0.13 : 0.17),
    span = w * (narrow ? 0.74 : 0.54),
    front = h * 0.8 - LABEL;
  let best;
  for (let rows = 1; rows <= count; rows++) {
    const across = Math.ceil(count / rows);
    // Half a step more when rows are staggered.
    const gap = span / Math.max(1, across - 1 + (rows > 1 ? 0.5 : 0));
    // The masts of the back row may stand against the hills.
    const depth = (front - horizon - LABEL) / Math.max(1, rows - 0.5);
    const size = Math.min(scale, gap / HULL, (depth - LABEL) / MAST);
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
      const back = rows === 1 && count > 1 ? [0.55, 0, 0.9, 0.3][i % 4] : 0;
      spots.push({
        x: count === 1 ? w * 0.44 : left + shift + gap * i,
        y: y - back * Math.max(0, front - horizon - LABEL * 2) * 0.75,
        size: size * (1 - 0.25 * back) * (0.85 + (0.15 * (row + 1)) / rows),
        gap: count === 1 ? span : gap
      });
    }
    placed += here;
  }
  return spots;
}
