import assert from 'node:assert/strict';
import { test } from 'node:test';
import { LABEL, placeFleet } from './public/fleet.js';

const views = {
  desktop: { w: 1440, h: 900, horizon: 526, scale: 1.73 },
  laptop: { w: 1024, h: 700, horizon: 409, scale: 1.23 },
  phone: { w: 390, h: 844, horizon: 494, scale: 0.94 }
};

test('boats and the labels of those that need you never cover each other', () => {
  for (const [name, view] of Object.entries(views))
    for (let asking = 0; asking <= 12; asking++)
      for (let others = 0; others <= 40; others++) {
        const placed = placeFleet(asking, others, view);
        assert.equal(placed.asking.length, asking);
        assert.equal(placed.others.length, others);
        const spots = [
          ...placed.asking.map((s) => ({ ...s, below: LABEL })),
          ...placed.others.map((s) => ({ ...s, below: 0 }))
        ];
        for (const [i, a] of spots.entries()) {
          const at = `${name}, boat ${i + 1} of ${asking} asking and ${others} others`;
          assert.ok(a.size > 0.1, at + ' is large enough to see');
          assert.ok(a.x - 27 * a.size >= 0 && a.x + 27 * a.size <= view.w, at);
          assert.ok(a.y > view.horizon && a.y + a.below <= view.h * 0.86, at);
          for (const b of spots.slice(i + 1)) {
            const beside = Math.abs(a.x - b.x) >= 27 * (a.size + b.size) - 0.01;
            const [back, front] = a.y < b.y ? [a, b] : [b, a];
            const behind =
              front.y - 54 * front.size >= back.y + back.below - 0.01;
            assert.ok(beside || behind, at);
          }
        }
      }
});

test('a boat that needs you is larger and nearer than every other boat', () => {
  for (const [name, view] of Object.entries(views))
    for (const [asking, others] of [
      [1, 1],
      [1, 14],
      [2, 14],
      [3, 30]
    ]) {
      const placed = placeFleet(asking, others, view);
      const smallest = Math.min(...placed.asking.map((s) => s.size));
      const largest = Math.max(...placed.others.map((s) => s.size));
      assert.ok(smallest > largest * 1.3, `${name}, ${asking} and ${others}`);
      assert.ok(
        Math.min(...placed.asking.map((s) => s.y)) >
          Math.max(...placed.others.map((s) => s.y)),
        name
      );
    }
});
