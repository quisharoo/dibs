import assert from 'node:assert/strict';
import { test } from 'node:test';
import { LABEL, placeFleet } from './public/fleet.js';

const views = {
  desktop: { w: 1440, h: 900, horizon: 526, scale: 1.73 },
  laptop: { w: 1024, h: 700, horizon: 409, scale: 1.23 },
  phone: { w: 390, h: 844, horizon: 494, scale: 0.94 }
};

test('boats and their labels never cover each other', () => {
  for (const [name, view] of Object.entries(views))
    for (let count = 0; count <= 40; count++) {
      const spots = placeFleet(count, view);
      assert.equal(spots.length, count);
      for (const [i, a] of spots.entries()) {
        const at = `${name}, boat ${i + 1} of ${count}`;
        assert.ok(a.size > 0.2, at + ' is large enough to see');
        assert.ok(a.x - 27 * a.size >= 0 && a.x + 27 * a.size <= view.w, at);
        assert.ok(a.y > view.horizon && a.y + LABEL <= view.h * 0.81, at);
        for (const b of spots.slice(i + 1)) {
          const beside = Math.abs(a.x - b.x) >= 27 * (a.size + b.size) - 0.01;
          const [back, front] = a.y < b.y ? [a, b] : [b, a];
          const behind = front.y - 54 * front.size >= back.y + LABEL - 0.01;
          assert.ok(beside || behind, at);
        }
      }
    }
});
