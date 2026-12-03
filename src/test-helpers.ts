/** A WebSocket and a clock the tests drive by hand. */
import type { Timers, WsFactory, WsLike } from './obs.ts';

type Fn = (ev?: any) => void;

export class FakeWs implements WsLike {
  readonly sent: string[] = [];
  closed: number | null = null;
  private on: Record<string, Fn[]> = {};
  readonly url: string;
  readonly protocols: string[] | undefined;
  constructor(url: string, protocols?: string[]) {
    this.url = url;
    this.protocols = protocols;
  }
  addEventListener(type: string, fn: Fn): void {
    (this.on[type] ??= []).push(fn);
  }
  send(data: string): void {
    if (this.closed !== null) throw new Error('closed');
    this.sent.push(data);
  }
  close(code = 1000): void {
    if (this.closed !== null) return;
    this.closed = code;
    this.fire('close', { code });
  }
  fire(type: string, ev?: unknown): void {
    for (const fn of this.on[type] ?? []) fn(ev);
  }
  open(): void {
    this.fire('open');
  }
  receive(msg: unknown): void {
    this.fire('message', { data: typeof msg === 'string' ? msg : JSON.stringify(msg) });
  }
  /** The server went away (or was never there): an error, then a close. */
  drop(code = 1006): void {
    this.fire('error');
    if (this.closed === null) {
      this.closed = code;
      this.fire('close', { code });
    }
  }
  /** What the client sent, parsed. */
  json(): { op?: number; d?: Record<string, any> }[] {
    return this.sent.map((s) => {
      try {
        return JSON.parse(s);
      } catch {
        return {};
      }
    });
  }
}

/** Opens fake sockets, and keeps them for the test to drive. */
export function fakeWsFactory(): { make: WsFactory; sockets: FakeWs[]; last: () => FakeWs } {
  const sockets: FakeWs[] = [];
  return {
    make: (url, protocols) => {
      const s = new FakeWs(url, protocols);
      sockets.push(s);
      return s;
    },
    sockets,
    last: () => sockets[sockets.length - 1]!,
  };
}

export class FakeTimers implements Timers {
  t = Date.UTC(2026, 11, 2, 20, 0);
  private tasks: { at: number; fn: () => void; id: number }[] = [];
  private nextId = 1;
  now = () => this.t;
  setTimeout = (fn: () => void, ms: number) => {
    const id = this.nextId++;
    this.tasks.push({ at: this.t + ms, fn, id });
    return id;
  };
  clearTimeout = (h: unknown) => {
    this.tasks = this.tasks.filter((x) => x.id !== h);
  };
  /** Moves the clock on, running what falls due, in order. */
  advance(ms: number): void {
    const end = this.t + ms;
    for (;;) {
      this.tasks.sort((a, b) => a.at - b.at || a.id - b.id);
      const next = this.tasks[0];
      if (!next || next.at > end) break;
      this.tasks.shift();
      this.t = next.at;
      next.fn();
    }
    this.t = end;
  }
  pending(): number {
    return this.tasks.length;
  }
}
