// The OBS client against a fake obs-websocket 5 server: the handshake (with and without a password),
// what it asks for and how often, the events, and the states the panel shows.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { AUTH_RETRY_MS, authString, connectObs, POLL_IDLE_MS, POLL_LIVE_MS, RETRY_MS, windowPct, wsUrl } from './obs.ts';
import { fakeWsFactory, FakeTimers, type FakeWs } from './test-helpers.ts';
import type { ObsData } from './types.ts';

test('obs: the answer to the challenge, as obs-websocket computes it', () => {
  // The example of obs-websocket's protocol documentation.
  assert.equal(authString('supersecretpassword', 'lM1GncleQOaCu9lT1yeUZhFYnqhsLLP1G5lAGo3ixaI=', '+IxH4CnCiqpX1rM9scsNynZzbOe4KhDeYcTNS3PDaeY='), '1Ct943GAT+6YQUUX47Ia/ncufilbe6+oD6lY+5kaCu4=');
});

test('obs: addresses as people write them', () => {
  assert.equal(wsUrl(''), 'ws://127.0.0.1:4455');
  assert.equal(wsUrl('192.168.1.20:4455'), 'ws://192.168.1.20:4455');
  assert.equal(wsUrl('http://studio.local:4455'), 'ws://studio.local:4455');
  assert.equal(wsUrl('wss://obs.example:443'), 'wss://obs.example:443');
});

test('obs: dropped frames over the last minute, not since the start', () => {
  const t0 = 1_000_000;
  const s = [
    { at: t0, skipped: 100, total: 10_000 },
    { at: t0 + 30_000, skipped: 100, total: 11_800 },
    { at: t0 + 75_000, skipped: 190, total: 14_500 },
  ];
  // From the first sample within a minute (t0+30 s): 90 of 2,700.
  assert.equal(Math.round(windowPct(s, t0 + 75_000)! * 100) / 100, 3.33);
  assert.equal(windowPct([{ at: t0, skipped: 1, total: 10 }], t0), undefined, 'one sample says nothing yet');
});

/** A fake OBS: answers the handshake and every request with what `state` says. */
function fakeObs(ws: FakeWs, state: { auth?: { salt: string; challenge: string; password: string }; responses: Record<string, Record<string, unknown>> }) {
  let answered = 0;
  const pump = () => {
    const msgs = ws.json();
    for (; answered < msgs.length; answered++) {
      const m = msgs[answered]!;
      if (m.op === 1) {
        if (state.auth && m.d?.authentication !== authString(state.auth.password, state.auth.salt, state.auth.challenge)) ws.close(4009);
        else ws.receive({ op: 2, d: { negotiatedRpcVersion: 1 } });
      } else if (m.op === 6) {
        const type = String(m.d?.requestType);
        const data = state.responses[type];
        ws.receive({ op: 7, d: { requestType: type, requestId: m.d?.requestId, requestStatus: { result: !!data, code: data ? 100 : 204 }, ...(data ? { responseData: data } : {}) } });
      }
    }
  };
  return {
    hello() {
      ws.open();
      ws.receive({ op: 0, d: { obsWebSocketVersion: '5.5.4', rpcVersion: 1, ...(state.auth ? { authentication: { challenge: state.auth.challenge, salt: state.auth.salt } } : {}) } });
      pump();
    },
    pump,
    event(eventType: string, eventData: Record<string, unknown> = {}) {
      ws.receive({ op: 5, d: { eventType, eventIntent: 64, eventData } });
      pump();
    },
  };
}

const idle = {
  GetVersion: { obsVersion: '31.1.2', obsWebSocketVersion: '5.5.4' },
  GetCurrentProgramScene: { sceneName: 'Just chatting', currentProgramSceneName: 'Just chatting' },
  GetStreamStatus: { outputActive: false, outputReconnecting: false, outputDuration: 0, outputBytes: 0, outputSkippedFrames: 0, outputTotalFrames: 0, outputCongestion: 0 },
  GetRecordStatus: { outputActive: false, outputPaused: false, outputDuration: 0 },
  GetStats: { activeFps: 60, cpuUsage: 3.2, memoryUsage: 512.4, renderSkippedFrames: 0, renderTotalFrames: 1000, outputSkippedFrames: 0, outputTotalFrames: 1000 },
};

function setup(o: { password?: string; auth?: { salt: string; challenge: string; password: string } } = {}) {
  const ws = fakeWsFactory();
  const timers = new FakeTimers();
  const seen: ObsData[] = [];
  const state = { responses: structuredClone(idle) as Record<string, Record<string, unknown>>, ...(o.auth ? { auth: o.auth } : {}) };
  const stop = connectObs({ url: '', password: o.password ?? '' }, (d) => seen.push(d), { ws: ws.make, timers });
  const obs = () => fakeObs(ws.last(), state);
  return { ws, timers, seen, state, stop, obs, last: () => seen[seen.length - 1]! };
}

test('obs: connects without a password, says the scene and the version, and asks every 10 s while off air', () => {
  const s = setup();
  assert.equal(s.ws.last().url, 'ws://127.0.0.1:4455');
  assert.deepEqual(s.ws.last().protocols, ['obswebsocket.json']);
  assert.equal(s.last().state, 'connecting');
  const obs = s.obs();
  obs.hello();
  const identify = s.ws.last().json().find((m) => m.op === 1)!;
  assert.equal(identify.d!.rpcVersion, 1);
  assert.equal(identify.d!.authentication, undefined);
  assert.equal(identify.d!.eventSubscriptions & 64, 64, 'outputs');
  s.timers.advance(0);
  obs.pump();
  assert.equal(s.last().state, 'ok');
  assert.equal(s.last().scene, 'Just chatting');
  assert.equal(s.last().version, 'OBS 31.1.2, obs-websocket 5.5.4');
  assert.deepEqual([s.last().live, s.last().recording, s.last().onAir], [false, false, false]);
  const asked = () => s.ws.last().json().filter((m) => m.d?.requestType === 'GetStats').length;
  const before = asked();
  s.timers.advance(POLL_IDLE_MS - 1);
  obs.pump();
  assert.equal(asked(), before);
  s.timers.advance(1);
  obs.pump();
  assert.equal(asked(), before + 1);
  s.stop();
});

test('obs: the password, answered to the challenge; a wrong one is refused and tried again only after 5 minutes', () => {
  const auth = { salt: 'c2FsdA==', challenge: 'Y2hhbGxlbmdl', password: 'right' };
  const ok = setup({ password: 'right', auth });
  ok.obs().hello();
  assert.equal(ok.last().state, 'ok');
  ok.stop();

  const bad = setup({ password: 'wrong', auth });
  bad.obs().hello();
  assert.equal(bad.last().state, 'auth');
  assert.equal(bad.last().error, 'refused');
  assert.equal(bad.ws.sockets.length, 1);
  bad.timers.advance(AUTH_RETRY_MS - 1);
  assert.equal(bad.ws.sockets.length, 1, 'no hammering');
  bad.timers.advance(1);
  assert.equal(bad.ws.sockets.length, 2);
  bad.stop();

  const none = setup({ auth });
  none.obs().hello();
  assert.equal(none.last().state, 'auth');
  assert.equal(none.last().error, 'needs-password');
  none.stop();
});

test('obs: closed OBS is "offline", tried again quietly, sooner first', () => {
  const logs: string[] = [];
  const ws = fakeWsFactory();
  const timers = new FakeTimers();
  const seen: ObsData[] = [];
  const stop = connectObs({ url: '', password: '' }, (d) => seen.push(d), { ws: ws.make, timers, log: (m) => logs.push(m) });
  ws.last().drop();
  assert.equal(seen[seen.length - 1]!.state, 'offline');
  timers.advance(RETRY_MS[0]!);
  assert.equal(ws.sockets.length, 2);
  ws.last().drop();
  timers.advance(RETRY_MS[1]!);
  assert.equal(ws.sockets.length, 3);
  // Many tries later, every 30 s.
  for (let i = 0; i < 10; i++) {
    ws.last().drop();
    timers.advance(30_000);
  }
  assert.equal(ws.sockets.length, 13);
  assert.deepEqual(logs, [], 'OBS closed is normal: nothing in the log');
  stop();
});

test('obs: streaming and recording, from events and from what OBS says when asked', () => {
  const s = setup();
  const obs = s.obs();
  obs.hello();
  s.timers.advance(0);
  obs.pump();
  // Recording started before Kiosko connected: the poll finds it, since when included.
  s.state.responses.GetRecordStatus = { outputActive: true, outputPaused: false, outputDuration: 95_000 };
  s.timers.advance(POLL_IDLE_MS);
  obs.pump();
  assert.equal(s.last().recording, true);
  assert.equal(s.last().onAir, true);
  assert.equal(s.last().record.since, s.timers.now() - 95_000);
  obs.event('RecordStateChanged', { outputActive: true, outputState: 'OBS_WEBSOCKET_OUTPUT_PAUSED' });
  assert.equal(s.last().record.paused, true);
  obs.event('RecordStateChanged', { outputActive: true, outputState: 'OBS_WEBSOCKET_OUTPUT_RESUMED' });
  assert.equal(s.last().record.paused, false);

  obs.event('StreamStateChanged', { outputActive: true, outputState: 'OBS_WEBSOCKET_OUTPUT_STARTED' });
  assert.equal(s.last().live, true);
  assert.equal(s.last().stream.since, s.timers.now());
  obs.event('CurrentProgramSceneChanged', { sceneName: 'Gameplay' });
  assert.equal(s.last().scene, 'Gameplay');

  // While on air it asks every 2 s: bitrate from the bytes sent, dropped frames from the counters.
  s.state.responses.GetStreamStatus = { outputActive: true, outputReconnecting: false, outputDuration: 0, outputBytes: 0, outputSkippedFrames: 0, outputTotalFrames: 0, outputCongestion: 0 };
  s.timers.advance(0);
  obs.pump();
  for (let i = 1; i <= 10; i++) {
    s.state.responses.GetStreamStatus = { ...s.state.responses.GetStreamStatus, outputDuration: i * POLL_LIVE_MS, outputBytes: i * 1_500_000, outputSkippedFrames: i * 3, outputTotalFrames: i * 120 };
    s.timers.advance(POLL_LIVE_MS);
    obs.pump();
  }
  const live = s.last();
  assert.equal(live.stream.kbps, 6000, '1.5 MB every 2 s');
  assert.equal(Math.round(live.stream.droppedPct!), 3, '3 of 120 frames');
  assert.equal(live.health?.fps, 60);
  s.stop();
});

test('obs: reconnecting, then stopped: the stream dropped; OBS gone while on air: lost; OBS closed by its user: neither', () => {
  const s = setup();
  const obs = s.obs();
  obs.hello();
  obs.event('StreamStateChanged', { outputActive: true, outputState: 'OBS_WEBSOCKET_OUTPUT_STARTED' });
  obs.event('StreamStateChanged', { outputActive: true, outputState: 'OBS_WEBSOCKET_OUTPUT_RECONNECTING' });
  assert.equal(s.last().stream.reconnecting, true);
  assert.equal(s.last().live, true, 'still live while it tries');
  obs.event('StreamStateChanged', { outputActive: false, outputState: 'OBS_WEBSOCKET_OUTPUT_STOPPED' });
  assert.equal(s.last().live, false);
  assert.equal(s.last().dropped, s.timers.now());

  // Stopped by hand: no "dropped".
  obs.event('StreamStateChanged', { outputActive: true, outputState: 'OBS_WEBSOCKET_OUTPUT_STARTED' });
  assert.equal(s.last().dropped, undefined);
  obs.event('StreamStateChanged', { outputActive: false, outputState: 'OBS_WEBSOCKET_OUTPUT_STOPPED' });
  assert.equal(s.last().dropped, undefined);

  // Gone while recording: lost.
  obs.event('RecordStateChanged', { outputActive: true, outputState: 'OBS_WEBSOCKET_OUTPUT_STARTED' });
  s.ws.last().drop();
  assert.equal(s.last().state, 'offline');
  assert.equal(s.last().lost, s.timers.now());
  assert.equal(s.last().onAir, false);
  s.stop();

  const quit = setup();
  const q = quit.obs();
  q.hello();
  q.event('RecordStateChanged', { outputActive: true, outputState: 'OBS_WEBSOCKET_OUTPUT_STARTED' });
  q.event('ExitStarted');
  quit.ws.last().drop(1001);
  assert.equal(quit.last().lost, undefined, 'OBS closed by its user is not a crash');
  quit.stop();
});
