import assert from 'node:assert/strict';
import { test } from 'node:test';
import { addPoint, RateCounter, SERIES_MS } from './series.ts';

test('series: a point a minute, the newest of each minute, two hours at most', () => {
  let s = addPoint([], 0, 1);
  s = addPoint(s, 20_000, 2);
  s = addPoint(s, 61_000, 3);
  assert.deepEqual(s, [[20_000, 2], [61_000, 3]]);
  s = addPoint(s, SERIES_MS + 30_000, 4);
  assert.deepEqual(s, [[61_000, 3], [SERIES_MS + 30_000, 4]]);
});

test('rate: messages in the last minute; only their times are kept', () => {
  const c = new RateCounter();
  for (let i = 0; i < 30; i++) c.hit(i * 1000);
  assert.equal(c.read(30_000).perMinute, 30);
  assert.equal(c.read(75_000).perMinute, 14, 'the first 16 are over a minute old');
  assert.equal(c.read(200_000).perMinute, 0);
  assert.ok(c.read(200_000).history.length >= 2);
});
