// Twitch: Helix with the answers recorded from the Twitch CLI's mock API (scripts/capture-twitch.ts),
// the chat counted from IRC lines, and the source putting both together.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { validate } from '@kiosko/sdk';
import { RateCounter } from './series.ts';
import { CHAT_TICK_MS, twitchOptions, twitchSource, TWITCH_IDLE_MS, TWITCH_LIVE_MS } from './sources.ts';
import { fakeWsFactory, FakeTimers } from './test-helpers.ts';
import { chatLines, countChat, Helix, loginOf, TwitchError, type Fetch } from './twitch.ts';
import type { PlatformData } from './types.ts';

const mock = JSON.parse(readFileSync(new URL('./fixtures/twitch/mock-api.json', import.meta.url), 'utf8')) as { login: string; answers: Record<string, { status: number; body: unknown }> };

/** Serves the recorded answers; the token's answer depends on the secret sent. */
function mockFetch(calls: string[] = []): Fetch {
  return async (url, init) => {
    const u = new URL(url);
    const path = u.pathname.replace(/^\/(auth|mock|oauth2|helix)/, '') + u.search;
    calls.push(path);
    const secret = new URLSearchParams(String(init?.body ?? '')).get('client_secret');
    const key = path === '/token' && secret === 'wrong' ? '/token#refused' : path;
    const a = mock.answers[key];
    if (!a) return new Response('{"data":[]}', { status: 200 });
    return new Response(JSON.stringify(a.body), { status: a.status });
  };
}

test('twitch: the channel as people write it', () => {
  assert.equal(loginOf('https://www.twitch.tv/Some_Streamer/videos'), 'some_streamer');
  assert.equal(loginOf('@Name'), 'name');
  assert.equal(loginOf('name'), 'name');
  assert.equal(loginOf('not a channel'), '');
  assert.equal(loginOf(''), '');
});

test('twitch: a live channel, as the mock API answered it; the token asked once and kept', async () => {
  const calls: string[] = [];
  const helix = new Helix({ clientId: 'id', clientSecret: 'secret', fetch: mockFetch(calls) });
  const s = await helix.stream(mock.login);
  assert.equal(s.live, true);
  assert.equal(s.name, 'SteveMarcus662');
  assert.equal(s.title, 'Sample stream!');
  assert.equal(s.game, 'Just Chatting');
  assert.equal(typeof s.viewers, 'number');
  assert.ok(Number.isFinite(s.since));
  await helix.stream(mock.login);
  assert.equal(calls.filter((c) => c === '/token').length, 1);
  assert.equal(calls.filter((c) => c.startsWith('/users')).length, 1, 'the name once');
});

test('twitch: a channel that is not there, and a refused secret, are said as such', async () => {
  const helix = new Helix({ clientId: 'id', clientSecret: 'secret', fetch: mockFetch() });
  await assert.rejects(helix.stream('nobody_here_at_all'), (e: unknown) => e instanceof TwitchError && e.message === 'no-channel');
  const wrong = new Helix({ clientId: 'id', clientSecret: 'wrong', fetch: mockFetch() });
  await assert.rejects(wrong.stream(mock.login), (e: unknown) => e instanceof TwitchError && e.message === 'keys');
});

test('twitch: a token Twitch stopped accepting is asked again, once', async () => {
  let tokens = 0;
  let refused = true;
  const helix = new Helix({
    clientId: 'id',
    clientSecret: 'secret',
    fetch: async (url) => {
      if (url.endsWith('/token')) return new Response(JSON.stringify({ access_token: `t${++tokens}`, expires_in: 3600 }));
      if (refused) {
        refused = false;
        return new Response('{}', { status: 401 });
      }
      return new Response(JSON.stringify({ data: url.includes('/users') ? [{ login: 'x', display_name: 'X' }] : [] }));
    },
  });
  const s = await helix.stream('x');
  assert.equal(s.live, false);
  assert.equal(tokens, 2);
});

test('twitch chat: only the channel\'s messages are counted; PING answered; nothing else read', () => {
  const raw = [
    '@badge-info=;color=#1E90FF;display-name=Someone;mod=0 :someone!someone@someone.tmi.twitch.tv PRIVMSG #chan :(a message)',
    ':other!other@other.tmi.twitch.tv PRIVMSG #chan :(another)',
    ':x!x@x.tmi.twitch.tv PRIVMSG #elsewhere :(not this channel)',
    'PING :tmi.twitch.tv',
    ':tmi.twitch.tv 001 justinfan12345 :Welcome, GLHF!',
    '',
  ].join('\r\n');
  assert.deepEqual(chatLines(raw, 'chan'), { pings: ['PONG :tmi.twitch.tv'], messages: 2 });
});

test('twitch chat: joins anonymously, counts, answers PING, comes back after a drop', () => {
  const ws = fakeWsFactory();
  const timers = new FakeTimers();
  const counter = new RateCounter();
  const stop = countChat({ channel: 'chan' }, counter, { ws: ws.make, timers, rnd: () => 0.5 });
  ws.last().open();
  assert.deepEqual(ws.last().sent, ['PASS SCHMOOPIIE', 'NICK justinfan54999', 'JOIN #chan']);
  ws.last().receive(':a!a@a.tmi.twitch.tv PRIVMSG #chan :(x)\r\n:b!b@b.tmi.twitch.tv PRIVMSG #chan :(y)\r\nPING :tmi.twitch.tv\r\n');
  assert.equal(ws.last().sent.at(-1), 'PONG :tmi.twitch.tv');
  assert.equal(counter.read(timers.now()).perMinute, 2);
  ws.last().drop();
  timers.advance(3_000);
  assert.equal(ws.sockets.length, 2);
  timers.advance(61_000);
  assert.equal(counter.read(timers.now()).perMinute, 0, 'a minute later');
  stop();
});

function runSource(options: Record<string, unknown>, fetch: Fetch = mockFetch()) {
  const ws = fakeWsFactory();
  const timers = new FakeTimers();
  const src = twitchSource({ fetch, ws: ws.make, timers });
  const seen: PlatformData[] = [];
  const ctx = { options: validate(twitchOptions, options).value, log: () => {}, signal: new AbortController().signal } as never;
  const stop = src.watch!(ctx, (d) => seen.push(d as PlatformData));
  return { ws, timers, seen, stop, last: () => seen[seen.length - 1]! };
}

const settle = () => new Promise((r) => setImmediate(r));

test('twitch source: no channel is "unconfigured", and nothing is contacted', async () => {
  const calls: string[] = [];
  const s = runSource({}, mockFetch(calls));
  assert.equal(s.last().state, 'unconfigured');
  assert.equal(s.last().onAir, false);
  assert.equal(s.ws.sockets.length, 0);
  await settle();
  assert.deepEqual(calls, []);
  s.stop();
});

test('twitch source: live from the API, the chat counted while live, a viewer history kept', async () => {
  const s = runSource({ channel: mock.login, clientId: 'id', clientSecret: 'secret' });
  await settle();
  assert.equal(s.last().state, 'ok');
  assert.deepEqual([s.last().live, s.last().onAir, s.last().recording], [true, true, false]);
  assert.equal(s.last().viewersHistory.length, 1);
  assert.equal(s.ws.sockets.length, 1, 'chat joined');
  s.ws.last().open();
  s.ws.last().receive(':a!a@a.tmi.twitch.tv PRIVMSG #stevemarcus662 :(x)\r\n');
  s.timers.advance(CHAT_TICK_MS);
  assert.equal(s.last().chat?.perMinute, 1);
  s.timers.advance(TWITCH_LIVE_MS - CHAT_TICK_MS);
  await settle();
  assert.ok(s.last().viewersHistory.length >= 1);
  s.stop();
});

test('twitch source: offline channel, no chat; without the API, only the chat, always', async () => {
  const offline: Fetch = async (url) => new Response(JSON.stringify(url.endsWith('/token') ? { access_token: 't', expires_in: 3600 } : { data: url.includes('/users') ? [{ login: 'quiet', display_name: 'Quiet' }] : [] }));
  const s = runSource({ channel: 'quiet', clientId: 'id', clientSecret: 'secret' }, offline);
  await settle();
  assert.equal(s.last().live, false);
  assert.equal(s.last().name, 'Quiet');
  assert.equal(s.ws.sockets.length, 0);
  s.timers.advance(TWITCH_IDLE_MS);
  await settle();
  assert.equal(s.ws.sockets.length, 0);
  s.stop();

  const chatOnly = runSource({ channel: 'quiet' });
  await settle();
  assert.equal(chatOnly.last().api, false);
  assert.equal(chatOnly.last().live, false, 'unknown without the API: never claimed');
  assert.equal(chatOnly.ws.sockets.length, 1);
  chatOnly.stop();
});

test('twitch source: refused keys say so, and are not on air', async () => {
  const s = runSource({ channel: mock.login, clientId: 'id', clientSecret: 'wrong' });
  await settle();
  assert.equal(s.last().state, 'auth');
  assert.equal(s.last().error, 'keys');
  assert.equal(s.last().onAir, false);
  assert.ok(!JSON.stringify(s.seen).includes('wrong'), 'the secret is never in the data');
  s.stop();
});
