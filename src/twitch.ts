/**
 * Twitch: whether a channel is live, its title, category, viewers and since
 * when, from the Helix API with an app access token (the user's own
 * application at dev.twitch.tv: client id and secret, the client
 * credentials flow, no login of theirs); and how busy its chat is, read
 * anonymously over Twitch's IRC (a `justinfan` nick needs no account), only
 * counted: no message is kept, shown or logged.
 *
 * What an app token can't read is left out: followers need a user token with
 * `moderator:read:followers`, subscriptions the broadcaster's own with
 * `channel:read:subscriptions` (see the README).
 */
import type { Timers, WsFactory, WsLike } from './obs.ts';
import { nodeWs, realTimers } from './obs.ts';
import { RateCounter } from './series.ts';

export const ID_BASE = 'https://id.twitch.tv/oauth2';
export const HELIX_BASE = 'https://api.twitch.tv/helix';
export const CHAT_URL = 'wss://irc-ws.chat.twitch.tv:443';

export type Fetch = (url: string, init?: RequestInit) => Promise<Response>;

/** `https://twitch.tv/Name`, `@name`, `Name`: the login Twitch knows the channel by. */
export function loginOf(channel: string): string {
  const c = channel.trim().replace(/^https?:\/\/(www\.|m\.)?twitch\.tv\//i, '').replace(/^@/, '').split(/[/?#]/)[0] ?? '';
  return /^[a-zA-Z0-9_]{1,25}$/.test(c) ? c.toLowerCase() : '';
}

export class TwitchError extends Error {
  readonly status: number;
  constructor(message: string, status: number) {
    super(message);
    this.status = status;
  }
}

export interface Stream {
  live: boolean;
  name?: string;
  title?: string;
  game?: string;
  viewers?: number;
  since?: number;
}

/**
 * Helix with an app access token, kept in memory only (never written), asked
 * again when it expires or Twitch says it isn't valid any more.
 */
export class Helix {
  private token: { value: string; until: number } | null = null;
  private userName = new Map<string, string>();
  private readonly o: { clientId: string; clientSecret: string; idBase?: string; helixBase?: string; fetch?: Fetch; now?: () => number };

  constructor(o: Helix['o']) {
    this.o = o;
  }

  private get fetch(): Fetch {
    return this.o.fetch ?? ((url, init) => fetch(url, init));
  }

  private async getToken(signal?: AbortSignal): Promise<string> {
    const now = (this.o.now ?? Date.now)();
    if (this.token && this.token.until > now + 60_000) return this.token.value;
    const body = new URLSearchParams({ client_id: this.o.clientId, client_secret: this.o.clientSecret, grant_type: 'client_credentials' });
    const res = await this.fetch(`${this.o.idBase ?? ID_BASE}/token`, { method: 'POST', body, headers: { 'content-type': 'application/x-www-form-urlencoded' }, ...(signal ? { signal } : {}) });
    if (!res.ok) throw new TwitchError(res.status === 400 || res.status === 403 ? 'keys' : `token HTTP ${res.status}`, res.status);
    const j = (await res.json()) as { access_token?: string; expires_in?: number };
    if (!j.access_token) throw new TwitchError('token: no access_token', res.status);
    this.token = { value: j.access_token, until: now + (j.expires_in ?? 3600) * 1000 };
    return j.access_token;
  }

  private async get<T>(path: string, signal?: AbortSignal, again = true): Promise<T> {
    const token = await this.getToken(signal);
    const res = await this.fetch(`${this.o.helixBase ?? HELIX_BASE}${path}`, { headers: { 'Client-Id': this.o.clientId, Authorization: `Bearer ${token}` }, ...(signal ? { signal } : {}) });
    if (res.status === 401 && again) {
      // Revoked or expired before its time: one new token, one more try.
      this.token = null;
      return this.get(path, signal, false);
    }
    if (!res.ok) throw new TwitchError(res.status === 401 ? 'keys' : `HTTP ${res.status}`, res.status);
    return (await res.json()) as T;
  }

  /** The channel's display name (once per login), and its stream if it is live. */
  async stream(login: string, signal?: AbortSignal): Promise<Stream> {
    if (!this.userName.has(login)) {
      const u = await this.get<{ data?: { login?: string; display_name?: string }[] }>(`/users?login=${encodeURIComponent(login)}`, signal);
      const user = u.data?.[0];
      if (!user) throw new TwitchError('no-channel', 404);
      this.userName.set(login, user.display_name || user.login || login);
    }
    const s = await this.get<{ data?: { type?: string; title?: string; game_name?: string; viewer_count?: number; started_at?: string }[] }>(`/streams?user_login=${encodeURIComponent(login)}`, signal);
    const live = s.data?.find((x) => x.type === 'live');
    const name = this.userName.get(login);
    if (!live) return { live: false, ...(name ? { name } : {}) };
    const since = live.started_at ? Date.parse(live.started_at) : NaN;
    return {
      live: true,
      ...(name ? { name } : {}),
      ...(live.title ? { title: live.title } : {}),
      ...(live.game_name ? { game: live.game_name } : {}),
      ...(typeof live.viewer_count === 'number' ? { viewers: live.viewer_count } : {}),
      ...(Number.isFinite(since) ? { since } : {}),
    };
  }
}

/** The IRC lines of one WebSocket message: PING answered, every PRIVMSG to the channel counted. */
export function chatLines(raw: string, channel: string): { pings: string[]; messages: number } {
  const pings: string[] = [];
  let messages = 0;
  for (const line of raw.split('\r\n')) {
    if (!line) continue;
    if (line.startsWith('PING')) pings.push(`PONG${line.slice(4)}`);
    else {
      // `@tags :nick!user@host PRIVMSG #channel :text`: only the command and the channel are looked at.
      const parts = line.startsWith('@') ? line.slice(line.indexOf(' ') + 1).split(' ') : line.split(' ');
      if (parts[1] === 'PRIVMSG' && parts[2] === `#${channel}`) messages++;
    }
  }
  return { pings, messages };
}

export const CHAT_RETRY_MS = [3_000, 10_000, 30_000, 60_000];

/**
 * Joins a channel's chat anonymously and counts its messages. The text of a
 * message is never read past its command and channel, kept or logged.
 */
export function countChat(o: { channel: string; url?: string }, counter: RateCounter, deps: { ws?: WsFactory; timers?: Timers; rnd?: () => number; onState?: (connected: boolean) => void } = {}): () => void {
  const timers = deps.timers ?? realTimers;
  const makeWs = deps.ws ?? nodeWs;
  const rnd = deps.rnd ?? Math.random;
  let stopped = false;
  let ws: WsLike | null = null;
  let attempt = 0;
  let retry: unknown = null;

  const open = () => {
    if (stopped) return;
    let socket: WsLike;
    try {
      socket = makeWs(o.url ?? CHAT_URL);
    } catch {
      retry = timers.setTimeout(open, CHAT_RETRY_MS[CHAT_RETRY_MS.length - 1]!);
      return;
    }
    ws = socket;
    let closed = false;
    socket.addEventListener('open', () => {
      // Anonymous: any password, a `justinfan` nick with digits.
      socket.send('PASS SCHMOOPIIE');
      socket.send(`NICK justinfan${10000 + Math.floor(rnd() * 89999)}`);
      socket.send(`JOIN #${o.channel}`);
      attempt = 0;
      deps.onState?.(true);
    });
    socket.addEventListener('message', (ev) => {
      if (ws !== socket) return;
      const { pings, messages } = chatLines(typeof ev.data === 'string' ? ev.data : String(ev.data), o.channel);
      for (const p of pings) socket.send(p);
      const now = timers.now();
      for (let i = 0; i < messages; i++) counter.hit(now);
    });
    const gone = () => {
      if (closed || ws !== socket) return;
      closed = true;
      ws = null;
      deps.onState?.(false);
      if (!stopped) retry = timers.setTimeout(open, CHAT_RETRY_MS[Math.min(attempt++, CHAT_RETRY_MS.length - 1)]!);
    };
    socket.addEventListener('close', gone);
    socket.addEventListener('error', gone);
  };

  open();
  return () => {
    stopped = true;
    if (retry) timers.clearTimeout(retry);
    try {
      ws?.close();
    } catch {
      /* closed */
    }
    ws = null;
  };
}
