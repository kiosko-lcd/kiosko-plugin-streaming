// YouTube: a channel's real public feed (scripts/capture-youtube.ts) and the Data API's answers
// in its documented shape (written by hand: there is no key where this was made).
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { validate } from '@kiosko/sdk';
import { forgetYouTube, readYouTube, SUBSCRIBERS_MS, youtubeOptions } from './sources.ts';
import type { Fetch } from './twitch.ts';
import { channelRefOf, parseFeed, parseVideos } from './youtube.ts';

const fx = (n: string) => readFileSync(new URL(`./fixtures/youtube/${n}`, import.meta.url), 'utf8');
const FEED = fx('feed.xml');
const CHANNEL = 'UCLA_DiR1FfKNvjuUpBHmylQ';

test('youtube: channels as people write them', () => {
  assert.deepEqual(channelRefOf(CHANNEL), { id: CHANNEL });
  assert.deepEqual(channelRefOf(`https://www.youtube.com/channel/${CHANNEL}/live`), { id: CHANNEL });
  assert.deepEqual(channelRefOf('@NASA'), { handle: 'NASA' });
  assert.deepEqual(channelRefOf('https://youtube.com/@pixel.harbor'), { handle: 'pixel.harbor' });
  assert.equal(channelRefOf('just words'), null);
});

test('youtube: a real channel feed, newest first, with its name', () => {
  const f = parseFeed(FEED);
  assert.equal(f.name, 'NASA');
  assert.equal(f.entries.length, 5);
  assert.ok(f.entries.every((e) => /^[\w-]{11}$/.test(e.videoId) && e.published > 0 && e.title));
  assert.ok(f.entries[0]!.published >= f.entries[1]!.published);
});

test('youtube: which video is live, scheduled or neither; an ended stream is not live', () => {
  const v = parseVideos(JSON.parse(fx('videos-live.json')));
  assert.equal(v[0]!.broadcast, 'live');
  assert.equal(v[0]!.viewers, 4821);
  assert.equal(v[0]!.since, Date.parse('2026-12-02T20:58:10Z'));
  assert.equal(v[4]!.broadcast, 'none');
  const u = parseVideos(JSON.parse(fx('videos-upcoming.json')));
  assert.equal(u[0]!.broadcast, 'upcoming');
  assert.equal(u[0]!.scheduled, Date.parse('2026-12-03T18:00:00Z'));
});

/** The feed and the API, by path; `answers` overrides some. */
function yt(answers: Record<string, { status: number; body: string }> = {}, calls: string[] = []): Fetch {
  return async (url) => {
    const u = new URL(url);
    calls.push(u.pathname + u.search);
    for (const [k, v] of Object.entries(answers)) if (u.pathname.endsWith(k)) return new Response(v.body, { status: v.status });
    if (u.pathname.endsWith('/feeds/videos.xml')) return new Response(FEED);
    if (u.pathname.endsWith('/videos')) return new Response(fx('videos-live.json'));
    if (u.pathname.endsWith('/channels')) return new Response(u.searchParams.has('forHandle') ? fx('channels-handle.json') : fx('channels.json'));
    return new Response('{}', { status: 404 });
  };
}
const NOW = Date.parse('2026-12-02T21:40:00Z');
const read = (options: Record<string, unknown>, fetch: Fetch, now = NOW) => readYouTube({ options: validate(youtubeOptions, options).value, now }, { fetch });

test('youtube source: live, with viewers, since when, and the subscribers, for 2 units the first time and 1 after', async () => {
  forgetYouTube();
  const calls: string[] = [];
  const d = await read({ channel: CHANNEL, apiKey: 'the-key' }, yt({}, calls));
  assert.equal(d.state, 'ok');
  assert.deepEqual([d.live, d.onAir, d.recording], [true, true, false]);
  assert.equal(d.viewers, 4821);
  assert.equal(d.since, Date.parse('2026-12-02T20:58:10Z'));
  assert.equal(d.subscribers, 13_400_000);
  assert.equal(d.name, 'NASA');
  assert.equal(d.viewersHistory.length, 1);
  const units = () => calls.filter((c) => c.startsWith('/youtube/v3')).length;
  assert.equal(units(), 2);
  await read({ channel: CHANNEL, apiKey: 'the-key' }, yt({}, calls), NOW + 60_000);
  assert.equal(units(), 3, 'the subscribers wait 15 minutes');
  await read({ channel: CHANNEL, apiKey: 'the-key' }, yt({}, calls), NOW + SUBSCRIBERS_MS);
  assert.equal(units(), 5);
  assert.ok(!calls.some((c) => c.includes('/search')), 'search.list (100 units) is never used');
});

test('youtube source: a stream scheduled, not live', async () => {
  forgetYouTube();
  const d = await read({ channel: CHANNEL, apiKey: 'k' }, yt({ '/videos': { status: 200, body: fx('videos-upcoming.json') } }));
  assert.equal(d.live, false);
  assert.equal(d.upcoming?.at, Date.parse('2026-12-03T18:00:00Z'));
});

test('youtube source: a @handle is found with the key; without a key, never claimed live', async () => {
  forgetYouTube();
  const calls: string[] = [];
  const d = await read({ channel: '@NASA', apiKey: 'k' }, yt({}, calls));
  assert.ok(calls.some((c) => c.includes('forHandle=%40NASA')));
  assert.equal(d.live, true);

  forgetYouTube();
  const noKey = await read({ channel: CHANNEL }, yt());
  assert.deepEqual([noKey.state, noKey.api, noKey.live], ['ok', false, false]);
  assert.equal(noKey.name, 'NASA');
  forgetYouTube();
  const handleNoKey = await read({ channel: '@NASA' }, yt());
  assert.deepEqual([handleNoKey.state, handleNoKey.error], ['auth', 'handle-needs-key']);
});

test('youtube source: the quota spent and a bad key are said; the key is never in a message', async () => {
  forgetYouTube();
  const quota = await read({ channel: CHANNEL, apiKey: 'secret-key-123' }, yt({ '/channels': { status: 403, body: fx('error-quota.json') } }));
  assert.deepEqual([quota.state, quota.error], ['auth', 'quota']);
  forgetYouTube();
  const bad = await read({ channel: CHANNEL, apiKey: 'secret-key-123' }, yt({ '/channels': { status: 400, body: fx('error-key.json') } }));
  assert.deepEqual([bad.state, bad.error], ['auth', 'keys']);
  assert.ok(!JSON.stringify([quota, bad]).includes('secret-key-123'));
  forgetYouTube();
  // Anything else is a failed read: Kiosko keeps the last good data.
  await assert.rejects(read({ channel: CHANNEL, apiKey: 'k' }, yt({ '/feeds/videos.xml': { status: 500, body: '' } })));
});
