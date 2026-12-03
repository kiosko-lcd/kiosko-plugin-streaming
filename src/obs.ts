/**
 * OBS Studio over obs-websocket 5 (built into OBS 28 and later): a live
 * connection that hears OBS say when it starts or stops streaming or
 * recording and when the scene changes, and asks for its numbers (bitrate,
 * dropped frames, fps, CPU) every 2 s while it is on air, every 10 s
 * otherwise.
 *
 *   Hello (auth challenge?) → Identify → Identified → requests and events
 *
 * OBS is closed most of the time: that is the `offline` state, retried
 * quietly every few seconds, never an error. A refused password waits
 * 5 minutes before trying again, so a wrong one doesn't hammer OBS.
 *
 * The protocol, as obs-websocket documents it:
 * https://github.com/obsproject/obs-websocket/blob/master/docs/generated/protocol.md
 */
import { createHash } from 'node:crypto';
import type { ObsData } from './types.ts';

/** What the connection needs of a WebSocket: the browser API, which Node 22 and later has built in. */
export interface WsLike {
  send(data: string): void;
  close(code?: number, reason?: string): void;
  addEventListener(type: 'open' | 'error', fn: () => void): void;
  addEventListener(type: 'close', fn: (ev: { code?: number }) => void): void;
  addEventListener(type: 'message', fn: (ev: { data: unknown }) => void): void;
}
export type WsFactory = (url: string, protocols?: string[]) => WsLike;

export interface Timers {
  setTimeout: (fn: () => void, ms: number) => unknown;
  clearTimeout: (h: unknown) => void;
  now: () => number;
}

export const realTimers: Timers = {
  setTimeout: (fn, ms) => {
    const h = setTimeout(fn, ms);
    h.unref?.();
    return h;
  },
  clearTimeout: (h) => clearTimeout(h as ReturnType<typeof setTimeout>),
  now: () => Date.now(),
};

export const nodeWs: WsFactory = (url, protocols) => {
  const W = (globalThis as { WebSocket?: new (url: string, protocols?: string[]) => WsLike }).WebSocket;
  if (!W) throw new Error('this Node has no WebSocket (Node 22 or newer is needed)');
  return new W(url, protocols);
};

export const DEFAULT_URL = 'ws://127.0.0.1:4455';
export const POLL_LIVE_MS = 2_000;
export const POLL_IDLE_MS = 10_000;
/** Between tries while OBS is closed: soon at first, then every 30 s. */
export const RETRY_MS = [2_000, 5_000, 10_000, 20_000, 30_000];
export const AUTH_RETRY_MS = 5 * 60_000;
/** Dropped and skipped frames are counted over this long. */
export const WINDOW_MS = 60_000;

/** Events wanted: General (OBS exiting), Scenes, Outputs. Not the high-volume ones. */
export const EVENT_SUBSCRIPTIONS = (1 << 0) | (1 << 2) | (1 << 6);

const OP = { Hello: 0, Identify: 1, Identified: 2, Event: 5, Request: 6, RequestResponse: 7 } as const;
/** Close codes of obs-websocket that are about us, not about the network. */
const CLOSE = { AuthenticationFailed: 4009, UnsupportedRpcVersion: 4010 } as const;

/** The answer to OBS's challenge: base64(sha256(base64(sha256(password + salt)) + challenge)). */
export function authString(password: string, salt: string, challenge: string): string {
  const secret = createHash('sha256').update(password + salt).digest('base64');
  return createHash('sha256').update(secret + challenge).digest('base64');
}

/** `localhost:4455`, `http://…`, `ws://…`: always a ws(s) URL. Empty: OBS on this machine. */
export function wsUrl(url: string): string {
  const u = url.trim();
  if (!u) return DEFAULT_URL;
  if (/^wss?:\/\//i.test(u)) return u;
  if (/^https?:\/\//i.test(u)) return u.replace(/^http/i, 'ws');
  return `ws://${u}`;
}

interface Sample {
  at: number;
  skipped: number;
  total: number;
}

/** Skipped out of total over the last `WINDOW_MS`, in %; undefined until there are 10 s of samples. */
export function windowPct(samples: Sample[], now: number): number | undefined {
  const last = samples[samples.length - 1];
  if (!last) return undefined;
  const first = samples.find((s) => now - s.at <= WINDOW_MS) ?? last;
  if (last.at - first.at < 10_000) return undefined;
  const total = last.total - first.total;
  if (total <= 0) return 0;
  return (100 * (last.skipped - first.skipped)) / total;
}

/** Keeps a little more than the window, and starts again when OBS's counters do (a new stream). */
function addSample(samples: Sample[], s: Sample): Sample[] {
  const prev = samples[samples.length - 1];
  const kept = prev && (s.total < prev.total || s.skipped < prev.skipped) ? [] : samples.filter((x) => s.at - x.at <= WINDOW_MS + 15_000);
  kept.push(s);
  return kept;
}

const num = (v: unknown): number | undefined => (typeof v === 'number' && Number.isFinite(v) ? v : undefined);

export interface ObsOptions {
  url: string;
  password: string;
}

/**
 * Connects and stays connected (reconnecting when OBS closes) until the
 * returned function is called, calling `emit` with a fresh snapshot after
 * every change.
 */
export function connectObs(o: ObsOptions, emit: (d: ObsData) => void, deps: { ws?: WsFactory; timers?: Timers; log?: (m: string) => void } = {}): () => void {
  const timers = deps.timers ?? realTimers;
  const log = deps.log ?? (() => {});
  const makeWs = deps.ws ?? nodeWs;
  const url = wsUrl(o.url);

  let stopped = false;
  let ws: WsLike | null = null;
  let attempt = 0;
  let retryTimer: unknown = null;
  let pollTimer: unknown = null;
  let nextId = 1;
  const pending = new Map<string, (data: Record<string, unknown>) => void>();
  let batch = 0;

  let state: ObsData['state'] = 'connecting';
  let error: string | undefined;
  let version: string | undefined;
  let identified = false;
  let exiting = false;
  let reconnectingSeen = false;
  const stream: ObsData['stream'] = { active: false, reconnecting: false };
  const record: ObsData['record'] = { active: false, paused: false };
  let scene: string | undefined;
  let health: ObsData['health'];
  let dropped: number | undefined;
  let lost: number | undefined;
  let streamSamples: Sample[] = [];
  let renderSamples: Sample[] = [];
  let encodeSamples: Sample[] = [];
  let bytes: { at: number; bytes: number } | undefined;

  const snapshot = (): ObsData => {
    const live = stream.active;
    const recording = record.active;
    return {
      source: 'obs',
      state,
      ...(error ? { error } : {}),
      ...(version ? { version } : {}),
      live,
      recording,
      onAir: live || recording,
      stream: { ...stream },
      record: { ...record },
      ...(scene !== undefined ? { scene } : {}),
      ...(health ? { health: { ...health } } : {}),
      ...(dropped !== undefined ? { dropped } : {}),
      ...(lost !== undefined ? { lost } : {}),
    };
  };
  const changed = () => {
    if (!stopped) emit(snapshot());
  };

  const send = (msg: Record<string, unknown>) => {
    try {
      ws?.send(JSON.stringify(msg));
    } catch {
      /* the close that follows says what happened */
    }
  };
  const request = (requestType: string, onAnswer: (data: Record<string, unknown>) => void) => {
    const requestId = `k${nextId++}`;
    pending.set(requestId, onAnswer);
    send({ op: OP.Request, d: { requestType, requestId } });
  };

  const resetStream = () => {
    stream.since = undefined;
    stream.kbps = undefined;
    stream.congestion = undefined;
    stream.droppedPct = undefined;
    stream.droppedTotalPct = undefined;
    streamSamples = [];
    bytes = undefined;
  };

  /** Asks for the numbers, and hands them on once the last answer is in. */
  const poll = () => {
    pollTimer = null;
    if (!identified || stopped) return;
    const mine = ++batch;
    let left = 3;
    const done = () => {
      if (--left > 0 || mine !== batch) return;
      changed();
      pollTimer = timers.setTimeout(poll, stream.active || record.active ? POLL_LIVE_MS : POLL_IDLE_MS);
    };
    request('GetStreamStatus', (d) => {
      const now = timers.now();
      const active = d.outputActive === true;
      if (active !== stream.active) {
        // Caught by the poll rather than by an event (it started before we connected).
        if (!active) resetStream();
        stream.active = active;
      }
      stream.reconnecting = d.outputReconnecting === true;
      if (active) {
        const duration = num(d.outputDuration);
        // OBS's own count of the time on air: the start stays put unless it drifts.
        if (duration !== undefined) {
          const since = now - duration;
          if (stream.since === undefined || Math.abs(stream.since - since) > 5_000) stream.since = since;
        }
        stream.congestion = num(d.outputCongestion);
        const sent = num(d.outputBytes);
        if (sent !== undefined) {
          if (bytes && sent >= bytes.bytes && now > bytes.at) stream.kbps = Math.round(((sent - bytes.bytes) * 8) / (now - bytes.at));
          bytes = { at: now, bytes: sent };
        }
        const skipped = num(d.outputSkippedFrames);
        const total = num(d.outputTotalFrames);
        if (skipped !== undefined && total !== undefined) {
          streamSamples = addSample(streamSamples, { at: now, skipped, total });
          stream.droppedPct = windowPct(streamSamples, now);
          stream.droppedTotalPct = total > 0 ? (100 * skipped) / total : 0;
        }
      }
      done();
    });
    request('GetRecordStatus', (d) => {
      const now = timers.now();
      record.active = d.outputActive === true;
      record.paused = record.active && d.outputPaused === true;
      const duration = num(d.outputDuration);
      if (!record.active) record.since = undefined;
      else if (duration !== undefined && (record.since === undefined || Math.abs(record.since - (now - duration)) > 5_000) && !record.paused) record.since = now - duration;
      done();
    });
    request('GetStats', (d) => {
      const now = timers.now();
      const rs = num(d.renderSkippedFrames);
      const rt = num(d.renderTotalFrames);
      const es = num(d.outputSkippedFrames);
      const et = num(d.outputTotalFrames);
      if (rs !== undefined && rt !== undefined) renderSamples = addSample(renderSamples, { at: now, skipped: rs, total: rt });
      if (es !== undefined && et !== undefined) encodeSamples = addSample(encodeSamples, { at: now, skipped: es, total: et });
      const fps = num(d.activeFps);
      const cpu = num(d.cpuUsage);
      const memory = num(d.memoryUsage);
      const renderSkippedPct = windowPct(renderSamples, now);
      const encodeSkippedPct = windowPct(encodeSamples, now);
      health = {
        ...(fps !== undefined ? { fps } : {}),
        ...(cpu !== undefined ? { cpu } : {}),
        ...(memory !== undefined ? { memoryMb: Math.round(memory) } : {}),
        ...(renderSkippedPct !== undefined ? { renderSkippedPct } : {}),
        ...(encodeSkippedPct !== undefined ? { encodeSkippedPct } : {}),
      };
      done();
    });
  };
  const pollSoon = () => {
    if (pollTimer) timers.clearTimeout(pollTimer);
    pollTimer = timers.setTimeout(poll, 0);
  };

  const onEvent = (type: string, d: Record<string, unknown>) => {
    const now = timers.now();
    const outputState = typeof d.outputState === 'string' ? d.outputState : '';
    switch (type) {
      case 'StreamStateChanged':
        if (outputState === 'OBS_WEBSOCKET_OUTPUT_STARTED') {
          resetStream();
          stream.active = true;
          stream.reconnecting = false;
          stream.since = now;
          reconnectingSeen = false;
          dropped = undefined;
          lost = undefined;
        } else if (outputState === 'OBS_WEBSOCKET_OUTPUT_RECONNECTING') {
          stream.reconnecting = true;
          reconnectingSeen = true;
        } else if (outputState === 'OBS_WEBSOCKET_OUTPUT_RECONNECTED') {
          stream.reconnecting = false;
        } else if (outputState === 'OBS_WEBSOCKET_OUTPUT_STOPPED') {
          // Stopped while it was trying to get back on: the stream dropped, nobody stopped it.
          if (reconnectingSeen) dropped = now;
          reconnectingSeen = false;
          stream.active = false;
          stream.reconnecting = false;
          resetStream();
        }
        break;
      case 'RecordStateChanged':
        if (outputState === 'OBS_WEBSOCKET_OUTPUT_STARTED') {
          record.active = true;
          record.paused = false;
          record.since = now;
          lost = undefined;
        } else if (outputState === 'OBS_WEBSOCKET_OUTPUT_PAUSED') record.paused = true;
        else if (outputState === 'OBS_WEBSOCKET_OUTPUT_RESUMED') record.paused = false;
        else if (outputState === 'OBS_WEBSOCKET_OUTPUT_STOPPED') {
          record.active = false;
          record.paused = false;
          record.since = undefined;
        }
        break;
      case 'CurrentProgramSceneChanged':
        if (typeof d.sceneName === 'string') scene = d.sceneName;
        break;
      case 'ExitStarted':
        // OBS is closing: what follows is not a crash.
        exiting = true;
        break;
      default:
        return;
    }
    changed();
    if (type === 'StreamStateChanged' || type === 'RecordStateChanged') pollSoon();
  };

  const onMessage = (raw: unknown) => {
    let msg: { op?: number; d?: Record<string, unknown> };
    try {
      msg = JSON.parse(typeof raw === 'string' ? raw : String(raw)) as typeof msg;
    } catch {
      return;
    }
    const d = msg.d ?? {};
    if (msg.op === OP.Hello) {
      const auth = d.authentication as { challenge?: string; salt?: string } | undefined;
      if (auth && !o.password) {
        state = 'auth';
        error = 'needs-password';
        changed();
        ws?.close(1000);
        return;
      }
      send({
        op: OP.Identify,
        d: {
          rpcVersion: 1,
          eventSubscriptions: EVENT_SUBSCRIPTIONS,
          ...(auth?.challenge && auth.salt ? { authentication: authString(o.password, auth.salt, auth.challenge) } : {}),
        },
      });
      return;
    }
    if (msg.op === OP.Identified) {
      identified = true;
      attempt = 0;
      state = 'ok';
      error = undefined;
      exiting = false;
      log('connected to OBS');
      request('GetVersion', (v) => {
        const obsVersion = typeof v.obsVersion === 'string' ? v.obsVersion : undefined;
        const wsVersion = typeof v.obsWebSocketVersion === 'string' ? v.obsWebSocketVersion : undefined;
        version = [obsVersion && `OBS ${obsVersion}`, wsVersion && `obs-websocket ${wsVersion}`].filter(Boolean).join(', ') || undefined;
      });
      request('GetCurrentProgramScene', (s) => {
        const name = (typeof s.sceneName === 'string' && s.sceneName) || (typeof s.currentProgramSceneName === 'string' ? s.currentProgramSceneName : undefined);
        if (name) scene = name;
      });
      changed();
      pollSoon();
      return;
    }
    if (msg.op === OP.Event) {
      onEvent(String(d.eventType ?? ''), (d.eventData as Record<string, unknown> | undefined) ?? {});
      return;
    }
    if (msg.op === OP.RequestResponse) {
      const id = String(d.requestId ?? '');
      const answer = pending.get(id);
      pending.delete(id);
      const ok = (d.requestStatus as { result?: boolean } | undefined)?.result === true;
      if (answer) answer(ok ? ((d.responseData as Record<string, unknown> | undefined) ?? {}) : {});
    }
  };

  const scheduleRetry = (ms: number) => {
    if (stopped || retryTimer) return;
    retryTimer = timers.setTimeout(() => {
      retryTimer = null;
      open();
    }, ms);
  };

  const onClose = (code: number | undefined) => {
    const wasOk = identified;
    const wasOnAir = stream.active || record.active;
    identified = false;
    ws = null;
    pending.clear();
    batch++;
    if (pollTimer) timers.clearTimeout(pollTimer);
    pollTimer = null;
    if (stopped) return;
    if (code === CLOSE.AuthenticationFailed || state === 'auth') {
      state = 'auth';
      error ??= 'refused';
      if (code === CLOSE.AuthenticationFailed) error = 'refused';
      changed();
      scheduleRetry(AUTH_RETRY_MS);
      return;
    }
    if (code === CLOSE.UnsupportedRpcVersion) {
      state = 'error';
      error = 'rpc';
      changed();
      scheduleRetry(AUTH_RETRY_MS);
      return;
    }
    // Gone while on air, and not because OBS was closed: it crashed, or the machine slept.
    if (wasOk && wasOnAir && !exiting) lost = timers.now();
    if (wasOk) log('OBS closed the connection');
    state = 'offline';
    error = undefined;
    stream.active = false;
    stream.reconnecting = false;
    record.active = false;
    record.paused = false;
    record.since = undefined;
    resetStream();
    health = undefined;
    changed();
    scheduleRetry(RETRY_MS[Math.min(attempt++, RETRY_MS.length - 1)]!);
  };

  const open = () => {
    if (stopped) return;
    let socket: WsLike;
    try {
      socket = makeWs(url, ['obswebsocket.json']);
    } catch (err) {
      state = 'error';
      error = err instanceof Error ? err.message : String(err);
      changed();
      scheduleRetry(AUTH_RETRY_MS);
      return;
    }
    ws = socket;
    let closed = false;
    const closeOnce = (code?: number) => {
      if (closed || ws !== socket) return;
      closed = true;
      onClose(code);
    };
    socket.addEventListener('message', (ev) => {
      if (ws === socket) onMessage(ev.data);
    });
    socket.addEventListener('close', (ev) => closeOnce(ev?.code));
    // Refused (OBS closed): a close follows in browsers' API, but not always in every runtime.
    socket.addEventListener('error', () => closeOnce(undefined));
  };

  changed();
  open();
  return () => {
    stopped = true;
    if (retryTimer) timers.clearTimeout(retryTimer);
    if (pollTimer) timers.clearTimeout(pollTimer);
    try {
      ws?.close(1000);
    } catch {
      /* already closed */
    }
    ws = null;
  };
}
