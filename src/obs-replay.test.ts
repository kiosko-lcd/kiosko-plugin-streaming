// A session recorded from a real OBS 30.0.2 (obs-websocket 5.3.4) by scripts/capture-obs.ts,
// replayed to the client: OBS's own answers and events, in the order it sent them.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { connectObs } from './obs.ts';
import { fakeWsFactory, FakeTimers } from './test-helpers.ts';
import type { ObsData } from './types.ts';

interface Msg {
  op: number;
  d: Record<string, any>;
}
const session = JSON.parse(readFileSync(new URL('./fixtures/obs/session.json', import.meta.url), 'utf8')) as { hello: Msg; responses: Record<string, Record<string, Record<string, unknown>>>; events: Msg[] };

test('obs, replayed: what a real OBS said, from connecting to the stream dropping while it recorded', () => {
  const ws = fakeWsFactory();
  const timers = new FakeTimers();
  const seen: ObsData[] = [];
  let phase = 'idle';
  let answered = 0;
  const stop = connectObs({ url: '', password: '' }, (d) => seen.push(d), { ws: ws.make, timers });
  const sock = ws.last();
  const pump = () => {
    const msgs = sock.json();
    for (; answered < msgs.length; answered++) {
      const m = msgs[answered]!;
      if (m.op === 1) sock.receive({ op: 2, d: { negotiatedRpcVersion: 1 } });
      if (m.op === 6) sock.receive({ op: 7, d: { requestType: m.d!.requestType, requestId: m.d!.requestId, requestStatus: { result: true, code: 100 }, responseData: session.responses[phase]![m.d!.requestType] } });
    }
  };
  const last = () => seen[seen.length - 1]!;
  const events = [...session.events];
  /** OBS's recorded events, up to and including the first of `type` with `state`. */
  const play = (type: string, state?: string) => {
    for (;;) {
      const e = events.shift();
      assert.ok(e, `no ${type} ${state ?? ''} left in the recording`);
      sock.receive(e);
      pump();
      if (e.d.eventType === type && (state === undefined || e.d.eventData.outputState === state)) return;
    }
  };
  const poll = (p: string) => {
    phase = p;
    timers.advance(10_000);
    pump();
  };

  // The recording's Hello asked for a password; the replay leaves it out (no password in the fixture).
  sock.open();
  sock.receive({ ...session.hello, d: { ...session.hello.d, authentication: undefined } });
  pump();
  timers.advance(0);
  pump();
  assert.equal(last().state, 'ok');
  assert.equal(last().scene, 'Gameplay');
  assert.match(last().version!, /^OBS 30\.0\.2/);
  assert.equal(last().onAir, false);

  play('RecordStateChanged', 'OBS_WEBSOCKET_OUTPUT_STARTED');
  poll('recording');
  assert.deepEqual([last().recording, last().live, last().record.paused], [true, false, false]);
  play('RecordStateChanged', 'OBS_WEBSOCKET_OUTPUT_PAUSED');
  assert.equal(last().record.paused, true);
  poll('paused');
  assert.equal(last().record.paused, true, 'OBS still says paused when asked');
  play('RecordStateChanged', 'OBS_WEBSOCKET_OUTPUT_RESUMED');
  assert.equal(last().record.paused, false);

  play('StreamStateChanged', 'OBS_WEBSOCKET_OUTPUT_STARTED');
  poll('live');
  assert.deepEqual([last().live, last().recording, last().onAir], [true, true, true]);
  assert.equal(last().stream.droppedTotalPct, 0);
  assert.equal(Math.round(last().health!.fps!), 30);
  play('CurrentProgramSceneChanged');
  assert.equal(last().scene, 'Starting soon');

  // The RTMP server went away: OBS said RECONNECTING once per try, then STOPPED.
  play('StreamStateChanged', 'OBS_WEBSOCKET_OUTPUT_RECONNECTING');
  assert.equal(last().stream.reconnecting, true);
  assert.equal(last().live, true);
  poll('reconnecting');
  assert.equal(last().stream.reconnecting, true, 'and says so when asked');
  play('StreamStateChanged', 'OBS_WEBSOCKET_OUTPUT_STOPPED');
  assert.equal(last().live, false);
  assert.equal(last().dropped, timers.now());
  assert.equal(last().recording, true, 'the recording went on');
  stop();
});
