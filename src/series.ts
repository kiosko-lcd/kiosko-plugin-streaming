/**
 * Small time series kept in memory: viewers through a stream and messages
 * a minute in a chat. One point a minute, the last two hours at most.
 */
import type { Series } from './types.ts';

export const SERIES_MS = 2 * 3_600_000;
const STEP_MS = 60_000;

/** The series with `value` at `at`: a point a minute (the newest replaces the one of its minute), the oldest dropped. */
export function addPoint(series: Series, at: number, value: number, keepMs = SERIES_MS): Series {
  const out = series.filter(([t]) => at - t < keepMs);
  const last = out[out.length - 1];
  if (last && Math.floor(last[0] / STEP_MS) === Math.floor(at / STEP_MS)) out[out.length - 1] = [at, value];
  else out.push([at, value]);
  return out;
}

/**
 * Counts events (chat messages) and says how many came in the last minute,
 * with a point a minute for a chart. Only times are kept: never what the
 * message said, nor who said it.
 */
export class RateCounter {
  private times: number[] = [];
  private history: Series = [];
  private readonly windowMs: number;

  constructor(windowMs = 60_000) {
    this.windowMs = windowMs;
  }

  hit(at: number): void {
    this.times.push(at);
  }

  /** Messages in the last minute, and the history with this minute's count in it. */
  read(now: number): { perMinute: number; history: Series } {
    this.times = this.times.filter((t) => now - t < this.windowMs);
    const perMinute = Math.round((this.times.length * 60_000) / this.windowMs);
    this.history = addPoint(this.history, now, perMinute);
    return { perMinute, history: this.history };
  }

  reset(): void {
    this.times = [];
    this.history = [];
  }
}
