/**
 * Drives a real OBS (scripts/e2e.sh obs: OBS 30 headless with its built-in
 * obs-websocket, streaming to a local MediaMTX) through every state the
 * plugin knows, with the plugin's own client watching, and records what OBS
 * said: src/fixtures/obs/session.json, replayed by src/obs-replay.test.ts.
 *
 *   node --conditions=source scripts/capture-obs.ts
 *
 * Checks as it goes and exits 1 if the plugin saw something else.
 */
import { spawnSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { authString, connectObs, nodeWs } from '../src/obs.ts';
import type { ObsData } from '../src/types.ts';

const OBS_URL = process.env.OBS_URL ?? 'ws://127.0.0.1:4455';
const PASSWORD = process.env.OBS_PASSWORD ?? 'kiosko-e2e-only';
const RTMP = process.env.RTMP_CONTAINER ?? 'kiosko-e2e-rtmp';
const OBS_CONTAINER = process.env.OBS_CONTAINER ?? 'kiosko-e2e-obs';
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const failures: string[] = [];
const check = (what: string, ok: boolean, got?: unknown) => {
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}${ok ? '' : `: ${JSON.stringify(got)}`}`);
  if (!ok) failures.push(what);
};

/** A plain obs-websocket client to drive OBS, recording every message OBS sends. */
async function control() {
  const ws = nodeWs(OBS_URL, ['obswebsocket.json']);
  const received: { at: number; msg: unknown }[] = [];
  const answers = new Map<string, (d: Record<string, unknown>) => void>();
  let n = 0;
  const identified = new Promise<void>((ok, fail) => {
    ws.addEventListener('message', (ev) => {
      const msg = JSON.parse(String(ev.data)) as { op: number; d: Record<string, unknown> };
      received.push({ at: Date.now(), msg });
      if (msg.op === 0) {
        const a = msg.d.authentication as { challenge: string; salt: string } | undefined;
        ws.send(JSON.stringify({ op: 1, d: { rpcVersion: 1, eventSubscriptions: (1 << 0) | (1 << 2) | (1 << 6), ...(a ? { authentication: authString(PASSWORD, a.salt, a.challenge) } : {}) } }));
      } else if (msg.op === 2) ok();
      else if (msg.op === 7) {
        const st = msg.d.requestStatus as { result: boolean; code: number; comment?: string };
        if (!st.result) console.log(`     OBS refused ${String(msg.d.requestType)}: ${st.code} ${st.comment ?? ''}`);
        answers.get(String(msg.d.requestId))?.((msg.d.responseData as Record<string, unknown>) ?? {});
      }
    });
    ws.addEventListener('close', (ev) => fail(new Error(`closed ${ev.code}`)));
  });
  await identified;
  const call = (requestType: string, requestData?: Record<string, unknown>) =>
    new Promise<Record<string, unknown>>((ok) => {
      const requestId = `c${++n}`;
      answers.set(requestId, ok);
      ws.send(JSON.stringify({ op: 6, d: { requestType, requestId, ...(requestData ? { requestData } : {}) } }));
    });
  return { ws, call, received };
}

/** The plugin's client, keeping every snapshot it hands on. */
function watch(password = PASSWORD) {
  const seen: ObsData[] = [];
  const stop = connectObs({ url: OBS_URL, password }, (d) => seen.push(d));
  return { seen, stop, last: () => seen[seen.length - 1]! };
}

async function until(what: string, test: () => boolean, ms = 20_000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (test()) return true;
    await sleep(200);
  }
  check(what, false, 'timed out');
  return false;
}

const docker = (...args: string[]) => spawnSync('docker', args, { stdio: 'ignore' }).status === 0;

// The responses the replay serves, by phase and request; the events in the order OBS sent them.
const session: { hello?: unknown; responses: Record<string, Record<string, unknown>>; events: unknown[] } = { responses: {}, events: [] };
let phase = 'idle';
const keep = async (c: Awaited<ReturnType<typeof control>>) => {
  const r: Record<string, unknown> = {};
  for (const t of ['GetVersion', 'GetCurrentProgramScene', 'GetStreamStatus', 'GetRecordStatus', 'GetStats']) r[t] = await c.call(t);
  session.responses[phase] = r;
};

const c = await control();
session.hello = c.received.find((x) => (x.msg as { op: number }).op === 0)?.msg;
const plugin = watch();
await until('the plugin connects and says off air', () => plugin.last()?.state === 'ok' && plugin.last().onAir === false);
check('scene known from the start', plugin.last().scene === 'Gameplay', plugin.last().scene);
check('version known', /OBS 30/.test(plugin.last().version ?? ''), plugin.last().version);
await keep(c);

// Recording, paused, resumed.
phase = 'recording';
await c.call('StartRecord');
await until('recording seen', () => plugin.last().recording && !plugin.last().live);
await sleep(3_000);
await keep(c);
check('recording since about now', Math.abs((plugin.last().record.since ?? 0) - Date.now()) < 8_000, plugin.last().record);
phase = 'paused';
await c.call('PauseRecord');
await until('pause seen', () => plugin.last().record.paused);
await keep(c);
await c.call('ResumeRecord');
await until('resume seen', () => !plugin.last().record.paused);

// Streaming as well, for a while: bitrate, dropped frames, health.
phase = 'live';
await c.call('StartStream');
await until('live seen', () => plugin.last().live && plugin.last().onAir);
await sleep(16_000);
await keep(c);
const live = plugin.last();
check('bitrate measured', (live.stream.kbps ?? 0) > 100, live.stream);
check('dropped frames over the last minute', live.stream.droppedPct !== undefined, live.stream);
check('health: fps and cpu', live.health?.fps !== undefined && live.health?.cpu !== undefined, live.health);
await c.call('SetCurrentProgramScene', { sceneName: 'Starting soon' });
await until('scene change seen', () => plugin.last().scene === 'Starting soon');

// The RTMP server goes away: OBS reconnects (3 tries, a second apart, as the test profile says), then gives up.
phase = 'reconnecting';
docker('stop', RTMP);
await until('reconnecting seen', () => plugin.last().stream.reconnecting, 30_000);
await keep(c);
await until('the stream dropped', () => plugin.last().dropped !== undefined && !plugin.last().live, 60_000);
check('still recording after the stream dropped', plugin.last().recording, plugin.last().record);
docker('run', '--rm', '-d', '--name', RTMP, '--network', 'host', 'bluenviron/mediamtx:1.9.3');
await sleep(3_000);

// A wrong password and none at all.
const wrong = watch('not-the-password');
await until('a wrong password is "refused"', () => wrong.last()?.state === 'auth' && wrong.last().error === 'refused');
wrong.stop();
const none = watch('');
await until('no password: "needs-password"', () => none.last()?.state === 'auth' && none.last().error === 'needs-password');
none.stop();

// OBS goes away while recording: "lost", then offline, quietly.
phase = 'done';
c.ws.close();
docker('kill', OBS_CONTAINER);
await until('OBS gone while on air: lost', () => plugin.last().state === 'offline' && plugin.last().lost !== undefined);
check('off air once OBS is gone', !plugin.last().onAir, plugin.last());
plugin.stop();

session.events = c.received.filter((x) => (x.msg as { op: number }).op === 5).map((x) => x.msg);
mkdirSync(new URL('../src/fixtures/obs/', import.meta.url), { recursive: true });
writeFileSync(new URL('../src/fixtures/obs/session.json', import.meta.url), `${JSON.stringify(session, null, 1)}\n`);
console.log(`src/fixtures/obs/session.json: ${Object.keys(session.responses).length} phases, ${session.events.length} events`);
console.log(failures.length ? `${failures.length} failed` : 'all checks passed');
process.exit(failures.length ? 1 : 0);
