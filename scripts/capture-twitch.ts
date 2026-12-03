/**
 * The plugin's Twitch client against the official Twitch CLI's mock API
 * (scripts/e2e.sh twitch up: client credentials, users, streams), and the
 * answers recorded for the tests: src/fixtures/twitch/*.json.
 *
 *   TWITCH_CLIENT_ID=… TWITCH_CLIENT_SECRET=… node --conditions=source scripts/capture-twitch.ts
 *
 * (the mock prints its client id and secret when it starts; they are the
 * mock's own, worthless anywhere else). Exits 1 if something is off.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { Helix, TwitchError, type Fetch } from '../src/twitch.ts';

const BASE = process.env.TWITCH_MOCK ?? 'http://127.0.0.1:8080';
const clientId = process.env.TWITCH_CLIENT_ID ?? '';
const clientSecret = process.env.TWITCH_CLIENT_SECRET ?? '';
const failures: string[] = [];
const check = (what: string, ok: boolean, got?: unknown) => {
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}${ok ? '' : `: ${JSON.stringify(got)}`}`);
  if (!ok) failures.push(what);
};

// Every answer, kept by path (the token's value is replaced: it's the mock's, but a token is a token).
const recorded: Record<string, { status: number; body: unknown }> = {};
const recording: Fetch = async (url, init) => {
  const res = await fetch(url, init);
  const text = await res.text();
  let body: unknown = text;
  try {
    body = JSON.parse(text);
  } catch {
    /* not JSON */
  }
  const path = new URL(url).pathname.replace(/^\/(auth|mock)/, '') + new URL(url).search.replace(/client_secret=[^&]+/, 'client_secret=…');
  if (body && typeof body === 'object' && 'access_token' in body) body = { ...(body as object), access_token: 'mock-token' };
  // The refused token too, beside the good one.
  recorded[path === '/token' && !res.ok ? '/token#refused' : path] = { status: res.status, body };
  return new Response(text, { status: res.status, headers: res.headers });
};

/** An app token straight from the mock, for the calls the plugin doesn't make. */
const appToken = async () => ((await (await fetch(`${BASE}/auth/token?client_id=${clientId}&client_secret=${clientSecret}&grant_type=client_credentials`, { method: 'POST' })).json()) as { access_token: string }).access_token;
const helix = new Helix({ clientId, clientSecret, idBase: `${BASE}/auth`, helixBase: `${BASE}/mock`, fetch: recording });
const live = (await (await fetch(`${BASE}/mock/streams?first=1`, { headers: { 'Client-Id': clientId, Authorization: `Bearer ${await appToken()}` } })).json()) as { data: { user_login: string }[] };
const login = live.data[0]!.user_login;
const s = await helix.stream(login);
check('a live channel: live, with its name, title, category, viewers and start', s.live && !!s.name && !!s.title && !!s.game && typeof s.viewers === 'number' && Number.isFinite(s.since ?? NaN), s);
try {
  await helix.stream('nobody_here_at_all');
  check('a channel that does not exist is said', false, 'no error');
} catch (err) {
  check('a channel that does not exist is said', err instanceof TwitchError && err.message === 'no-channel', String(err));
}
const wrong = new Helix({ clientId, clientSecret: 'wrong', idBase: `${BASE}/auth`, helixBase: `${BASE}/mock`, fetch: recording });
try {
  await wrong.stream(login);
  check('a wrong secret is refused', false, 'no error');
} catch (err) {
  check('a wrong secret is refused', err instanceof TwitchError && (err.message === 'keys' || /token/.test(err.message)), String(err));
}
// What an app token may not read: the followers (needs a user token with moderator:read:followers).
const followers = await recording(`${BASE}/mock/channels/followers?broadcaster_id=${(recorded[`/users?login=${login}`]!.body as { data: { id: string }[] }).data[0]!.id}`, { headers: { 'Client-Id': clientId, Authorization: `Bearer ${await appToken()}` } });
check('followers need a user token (401 with an app token)', followers.status === 401, followers.status);

mkdirSync(new URL('../src/fixtures/twitch/', import.meta.url), { recursive: true });
writeFileSync(new URL('../src/fixtures/twitch/mock-api.json', import.meta.url), `${JSON.stringify({ login, answers: recorded }, null, 1)}\n`);
console.log(`src/fixtures/twitch/mock-api.json: ${Object.keys(recorded).length} answers`);
console.log(failures.length ? `${failures.length} failed` : 'all checks passed');
process.exit(failures.length ? 1 : 0);
