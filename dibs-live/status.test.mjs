import assert from 'node:assert/strict';
import { test } from 'node:test';
import { statusLine } from './public/status.js';

const now = Date.parse('2026-01-01T12:00:00Z');
const minutes = (n) => now - n * 60_000;
const time = (ms) => new Date(ms).toISOString().slice(11, 16);
const line = (state) =>
  statusLine(
    { fresh: true, connecting: false, at: now, failing: 0, ...state },
    time,
    now
  ).text;

test('it says nothing is failing only while the checks are known to run', () => {
  assert.equal(line({ checks: minutes(4) }), 'Nothing failing · checked 11:56');
  assert.equal(line({ checks: minutes(90) }), 'Failure checks stopped · 10:30');
  assert.equal(line({ checks: null }), 'Dibs live · 12:00');
  for (const fresh of [
    { fresh: false, checks: minutes(1) },
    { fresh: false, at: null, connecting: true },
    { fresh: false, at: null }
  ])
    assert.ok(!line(fresh).includes('Nothing failing'));
});
test('a failure shows with or without a record of the checks', () => {
  assert.equal(
    line({ failing: 2, checks: minutes(4) }),
    '2 failing · checked 11:56'
  );
  assert.equal(
    line({ failing: 2, checks: minutes(90) }),
    '2 failing · checks stopped 10:30'
  );
  assert.equal(line({ failing: 1, checks: null }), '1 failing');
});
