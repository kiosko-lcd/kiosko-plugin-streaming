/**
 * Sample data for the gallery, the editor and the store's pictures: an
 * evening stream an hour and a half in, on Twitch and YouTube at once,
 * recorded too. Made up, with no real channel in it.
 */
import type { ObsData, PlatformData, Series } from './types.ts';

const MIN = 60_000;

/** A believable audience: it grows the first half hour, then wanders. */
function curve(now: number, minutes: number, peak: number, seed: number): Series {
  const out: Series = [];
  for (let i = minutes; i >= 0; i--) {
    const t = minutes - i;
    const rise = Math.min(1, t / 30);
    const wobble = Math.sin((t + seed) / 7) * 0.06 + Math.sin((t + seed * 3) / 2.3) * 0.025;
    out.push([now - i * MIN, Math.round(peak * (0.35 + 0.65 * rise) * (1 + wobble))]);
  }
  return out;
}

export function demoObs(now: number): ObsData {
  return {
    source: 'obs',
    state: 'ok',
    version: 'OBS 31.1.2, obs-websocket 5.6.2',
    live: true,
    recording: true,
    onAir: true,
    stream: { active: true, reconnecting: false, since: now - 83 * MIN - 27_000, kbps: 6012, congestion: 0.02, droppedPct: 0.1, droppedTotalPct: 0.3 },
    record: { active: true, paused: false, since: now - 83 * MIN - 25_000 },
    scene: 'Gameplay',
    health: { fps: 60, cpu: 14.2, renderSkippedPct: 0, encodeSkippedPct: 0.05, memoryMb: 612 },
    demo: true,
  };
}

export function demoTwitch(now: number): PlatformData {
  const viewersHistory = curve(now, 83, 1290, 3);
  const chat = curve(now, 83, 90, 11).map(([t, v]) => [t, Math.max(0, v - 8)] as [number, number]);
  return {
    source: 'twitch',
    state: 'ok',
    channel: 'pixel_harbor',
    name: 'Pixel_Harbor',
    api: true,
    live: true,
    recording: false,
    onAir: true,
    title: 'Any% practice, then viewer levels',
    game: 'Platformer',
    since: now - 83 * MIN - 20_000,
    viewers: viewersHistory[viewersHistory.length - 1]![1],
    viewersHistory,
    chat: { perMinute: chat[chat.length - 1]![1], history: chat },
    demo: true,
  };
}

export function demoYouTube(now: number): PlatformData {
  const viewersHistory = curve(now, 83, 318, 17);
  return {
    source: 'youtube',
    state: 'ok',
    channel: '@pixelharbor',
    name: 'Pixel Harbor',
    api: true,
    live: true,
    recording: false,
    onAir: true,
    title: 'Any% practice, then viewer levels',
    since: now - 83 * MIN - 5_000,
    viewers: viewersHistory[viewersHistory.length - 1]![1],
    viewersHistory,
    subscribers: 48_200,
    demo: true,
  };
}
