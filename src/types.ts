/**
 * What each source hands the widgets. Every one carries the same three
 * booleans at its top level, so that a page can come up by itself while
 * something is on air: `showWhen: [{ source: 'streaming/obs', path: 'onAir' }]`
 * (see the README).
 */

/** On air, in the three words a context page's rule can read. */
export interface OnAir {
  /** Streaming (OBS) or live on the platform (Twitch, YouTube). */
  live: boolean;
  /** Recording (OBS only), paused or not. */
  recording: boolean;
  /** Either. */
  onAir: boolean;
}

/**
 * How the source is doing. `offline`: the program isn't running or the
 * channel can't be reached right now, which for OBS is its usual state;
 * `auth`: the password or the keys were refused.
 */
export type Conn = 'unconfigured' | 'connecting' | 'offline' | 'ok' | 'auth' | 'error';

/** A value over time: [time, value] pairs, oldest first. */
export type Series = [number, number][];

export interface ObsData extends OnAir {
  source: 'obs';
  state: Conn;
  error?: string;
  /** OBS's own version, and obs-websocket's. */
  version?: string;
  stream: {
    active: boolean;
    reconnecting: boolean;
    /** When it started (from OBS's own count of its duration). */
    since?: number;
    /** Bits per second sent, over the last read. */
    kbps?: number;
    /** 0–1, as OBS measures the outgoing link's congestion. */
    congestion?: number;
    /** Frames dropped by the network, as a percentage: over the last minute, and since it started. */
    droppedPct?: number;
    droppedTotalPct?: number;
  };
  record: {
    active: boolean;
    paused: boolean;
    since?: number;
  };
  scene?: string;
  health?: {
    fps?: number;
    /** % of one core, as OBS gives it. */
    cpu?: number;
    /** Frames the renderer and the encoder skipped over the last minute, in %. */
    renderSkippedPct?: number;
    encodeSkippedPct?: number;
    memoryMb?: number;
  };
  /** The stream ended after OBS had been reconnecting: it dropped. */
  dropped?: number;
  /** OBS stopped answering while it was on air (it crashed, or the machine slept). */
  lost?: number;
  /** Sample data, for the gallery and the editor. */
  demo?: boolean;
}

export interface PlatformData extends OnAir {
  source: 'twitch' | 'youtube';
  state: Conn;
  error?: string;
  /** The channel as the user wrote it, and its name as the platform shows it. */
  channel?: string;
  name?: string;
  /** The platform's API was asked (a key is set); without it, live is never known. */
  api: boolean;
  title?: string;
  game?: string;
  since?: number;
  viewers?: number;
  /** Viewers through the current stream (or the last one), one point a minute. */
  viewersHistory: Series;
  /** Twitch: messages a minute in the chat, counted and never kept. */
  chat?: { perMinute: number; history: Series };
  /** YouTube: subscribers, rounded by YouTube itself. */
  subscribers?: number;
  /** YouTube: a live stream scheduled to start. */
  upcoming?: { title: string; at: number };
  demo?: boolean;
}

export type StreamingData = ObsData | PlatformData;
