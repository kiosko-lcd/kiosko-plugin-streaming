// OBS's alerts: only what needs the streamer, once per event.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { sourceAlerts } from '@kiosko/sdk/testing';
import { demoObs } from './demo.ts';
import { obsSource } from './sources.ts';
import type { ObsData } from './types.ts';

const now = Date.UTC(2026, 11, 2, 21, 0);
const base: ObsData = { ...demoObs(now), demo: false } as ObsData;
delete base.demo;
const src = obsSource();
const ids = (data: ObsData, options: Record<string, unknown> = {}) => sourceAlerts(src, { data, options, now }).map((a) => `${a.level} ${a.id.replace(/-\d+$/, '')}`);

test('obs alerts: none while all is well, and none from sample data', () => {
  assert.deepEqual(ids(base), []);
  assert.deepEqual(sourceAlerts(src, { data: demoObs(now), now }), []);
});

test('obs alerts: reconnecting while live; dropped, critical, for ten minutes; OBS lost while on air', () => {
  assert.deepEqual(ids({ ...base, stream: { ...base.stream, reconnecting: true } }), ['warn reconnecting']);
  assert.deepEqual(ids({ ...base, live: false, stream: { active: false, reconnecting: false }, dropped: now - 60_000 }), ['critical dropped']);
  assert.deepEqual(ids({ ...base, live: false, stream: { active: false, reconnecting: false }, dropped: now - 11 * 60_000 }), []);
  assert.deepEqual(ids({ ...base, state: 'offline', live: false, recording: false, onAir: false, lost: now - 5_000 }), ['warn lost']);
});

test('obs alerts: frames dropped over the threshold, once a stream (the same id until the next)', () => {
  const dropping = { ...base, stream: { ...base.stream, droppedPct: 12 } };
  assert.deepEqual(ids(dropping), ['warn frames-warn']);
  assert.deepEqual(ids(dropping, { droppedWarn: 20 }), []);
  assert.deepEqual(ids(dropping, { droppedWarn: 0 }), [], '0: never');
  assert.deepEqual(ids({ ...base, stream: { ...base.stream, droppedPct: 30 } }), ['critical frames-alert'], 'the higher only');
  const [a] = sourceAlerts(src, { data: dropping, now });
  const [b] = sourceAlerts(src, { data: { ...dropping, stream: { ...dropping.stream, droppedPct: 15 } }, now: now + 60_000 });
  assert.equal(a!.id, b!.id);
});
