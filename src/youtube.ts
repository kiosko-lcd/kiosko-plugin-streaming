/**
 * YouTube Live, light on the API's quota (10,000 units a day for a key):
 *
 * - the channel's public RSS feed (no key, no quota) says which videos are
 *   newest; a live stream is one of them from the moment it is created;
 * - `videos.list` (1 unit) says which of the newest is live now, since when
 *   and how many are watching, or which is scheduled;
 * - `channels.list` (1 unit, every 15 minutes) gives the subscribers, as
 *   YouTube rounds them.
 *
 * Read every minute that is under 1,600 units a day. `search.list` (100
 * units) is never used. The live chat is left out: `liveChatMessages.list`
 * needs the user's OAuth consent and costs 5 units a read.
 */
import type { Fetch } from './twitch.ts';

export const FEED_BASE = 'https://www.youtube.com/feeds/videos.xml';
export const API_BASE = 'https://www.googleapis.com/youtube/v3';

export type ChannelRef = { id: string } | { handle: string } | null;

/** `UC…`, `https://www.youtube.com/channel/UC…`, `@handle`, `https://youtube.com/@handle`. */
export function channelRefOf(input: string): ChannelRef {
  const s = input.trim();
  const id = /(?:^|\/channel\/)(UC[\w-]{22})(?:$|[/?#])/.exec(s);
  if (id) return { id: id[1]! };
  const handle = /(?:^|youtube\.com\/)@([\w.-]{3,30})(?:$|[/?#])/i.exec(s);
  if (handle) return { handle: handle[1]! };
  return null;
}

export class YouTubeError extends Error {
  readonly status: number;
  constructor(message: string, status: number) {
    super(message);
    this.status = status;
  }
}

export interface FeedEntry {
  videoId: string;
  title: string;
  published: number;
}

const unescape = (s: string) =>
  s
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, '&');

/** The feed's channel name and its entries, newest first, as YouTube writes them (Atom). */
export function parseFeed(xml: string): { name?: string; entries: FeedEntry[] } {
  const entries: FeedEntry[] = [];
  for (const m of xml.matchAll(/<entry>([\s\S]*?)<\/entry>/g)) {
    const e = m[1]!;
    const videoId = /<yt:videoId>([^<]+)<\/yt:videoId>/.exec(e)?.[1];
    const title = /<title>([^<]*)<\/title>/.exec(e)?.[1];
    const published = Date.parse(/<published>([^<]+)<\/published>/.exec(e)?.[1] ?? '');
    if (videoId) entries.push({ videoId, title: unescape(title ?? ''), published: Number.isFinite(published) ? published : 0 });
  }
  const head = xml.split('<entry>')[0] ?? '';
  const name = /<author>\s*<name>([^<]*)<\/name>/.exec(head)?.[1] ?? /<title>([^<]*)<\/title>/.exec(head)?.[1];
  entries.sort((a, b) => b.published - a.published);
  return { ...(name ? { name: unescape(name) } : {}), entries };
}

export interface VideoState {
  id: string;
  title: string;
  /** live now, scheduled, or neither. */
  broadcast: 'live' | 'upcoming' | 'none';
  since?: number;
  scheduled?: number;
  viewers?: number;
}

/** The parts of `videos.list`'s answer this plugin reads. */
export function parseVideos(j: unknown): VideoState[] {
  const items = (j as { items?: unknown[] })?.items ?? [];
  return items.flatMap((raw) => {
    const v = raw as { id?: string; snippet?: { title?: string; liveBroadcastContent?: string }; liveStreamingDetails?: { actualStartTime?: string; actualEndTime?: string; scheduledStartTime?: string; concurrentViewers?: string } };
    if (!v.id) return [];
    const d = v.liveStreamingDetails ?? {};
    const content = v.snippet?.liveBroadcastContent;
    // `live` until YouTube writes its end; an ended stream says `none` too, but just in case.
    const broadcast: VideoState['broadcast'] = content === 'live' && !d.actualEndTime ? 'live' : content === 'upcoming' ? 'upcoming' : 'none';
    const since = Date.parse(d.actualStartTime ?? '');
    const scheduled = Date.parse(d.scheduledStartTime ?? '');
    const viewers = d.concurrentViewers !== undefined ? Number(d.concurrentViewers) : NaN;
    return [
      {
        id: v.id,
        title: v.snippet?.title ?? '',
        broadcast,
        ...(Number.isFinite(since) ? { since } : {}),
        ...(Number.isFinite(scheduled) ? { scheduled } : {}),
        ...(Number.isFinite(viewers) ? { viewers } : {}),
      },
    ];
  });
}

export class YouTube {
  private readonly o: { apiKey: string; feedBase?: string; apiBase?: string; fetch?: Fetch };

  constructor(o: YouTube['o']) {
    this.o = o;
  }

  private get fetch(): Fetch {
    return this.o.fetch ?? ((url, init) => fetch(url, init));
  }

  async feed(channelId: string, signal?: AbortSignal): Promise<{ name?: string; entries: FeedEntry[] }> {
    const res = await this.fetch(`${this.o.feedBase ?? FEED_BASE}?channel_id=${encodeURIComponent(channelId)}`, signal ? { signal } : {});
    if (res.status === 404) throw new YouTubeError('no-channel', 404);
    if (!res.ok) throw new YouTubeError(`feed HTTP ${res.status}`, res.status);
    return parseFeed(await res.text());
  }

  private async api<T>(path: string, signal?: AbortSignal): Promise<T> {
    const sep = path.includes('?') ? '&' : '?';
    const res = await this.fetch(`${this.o.apiBase ?? API_BASE}${path}${sep}key=${encodeURIComponent(this.o.apiKey)}`, signal ? { signal } : {});
    if (!res.ok) {
      let reason = '';
      try {
        reason = ((await res.json()) as { error?: { errors?: { reason?: string }[] } }).error?.errors?.[0]?.reason ?? '';
      } catch {
        /* not JSON */
      }
      // The key never goes into a message: only what YouTube says is wrong.
      throw new YouTubeError(reason === 'quotaExceeded' || reason === 'dailyLimitExceeded' ? 'quota' : res.status === 400 || res.status === 403 ? 'keys' : `HTTP ${res.status}`, res.status);
    }
    return (await res.json()) as T;
  }

  /** A handle's channel id (1 unit). */
  async channelIdOfHandle(handle: string, signal?: AbortSignal): Promise<string> {
    const j = await this.api<{ items?: { id?: string }[] }>(`/channels?part=id&forHandle=${encodeURIComponent(`@${handle}`)}`, signal);
    const id = j.items?.[0]?.id;
    if (!id) throw new YouTubeError('no-channel', 404);
    return id;
  }

  /** Live state of these videos (1 unit, up to 50 ids). */
  async videos(ids: string[], signal?: AbortSignal): Promise<VideoState[]> {
    if (!ids.length) return [];
    return parseVideos(await this.api(`/videos?part=snippet,liveStreamingDetails&id=${ids.map(encodeURIComponent).join(',')}`, signal));
  }

  /** The channel's name and subscribers (1 unit); undefined subscribers when the channel hides them. */
  async channel(id: string, signal?: AbortSignal): Promise<{ name?: string; subscribers?: number }> {
    const j = await this.api<{ items?: { snippet?: { title?: string }; statistics?: { subscriberCount?: string; hiddenSubscriberCount?: boolean } }[] }>(`/channels?part=snippet,statistics&id=${encodeURIComponent(id)}`, signal);
    const c = j.items?.[0];
    if (!c) throw new YouTubeError('no-channel', 404);
    const subs = c.statistics?.hiddenSubscriberCount ? NaN : Number(c.statistics?.subscriberCount);
    return { ...(c.snippet?.title ? { name: c.snippet.title } : {}), ...(Number.isFinite(subs) ? { subscribers: subs } : {}) };
  }
}
