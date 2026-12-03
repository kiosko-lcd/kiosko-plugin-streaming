// The two widgets painted as Kiosko paints them: what they say on and off air, at the panels'
// sizes, in every state, and never outside their box.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { renderWidget, widgetState } from '@kiosko/sdk/testing';
import { demoObs, demoTwitch, demoYouTube } from './demo.ts';
import { onair } from './onair.ts';
import { OBS, TWITCH, YOUTUBE } from './sources.ts';
import { stats, totalSeries } from './stats.ts';
import type { ObsData } from './types.ts';

/** The widget's redraw for these sources (it is a function of them). */
const redrawOf = (sources: Record<string, unknown>) => (onair.redraw as (ctx: unknown) => unknown)({ sources, options: { from: 'any' }, now });

const now = Date.UTC(2026, 10, 5, 20, 12);
const obs = demoObs(now);
const live = { [OBS]: obs, [TWITCH]: demoTwitch(now), [YOUTUBE]: demoYouTube(now) };
const off: ObsData = { ...obs, live: false, recording: false, onAir: false, stream: { active: false, reconnecting: false }, record: { active: false, paused: false } };
const SIZES = [
  { w: 1880, h: 440 },
  { w: 480, h: 480 },
  { w: 320, h: 240 },
  { w: 300, h: 520 },
  { w: 120, h: 50 },
  { w: 200, h: 100 },
];

test('on air: LIVE, the time on air, the scene, the viewers and REC, inside its box at every size', () => {
  const r = renderWidget(onair, { sources: live, now, size: { w: 1880, h: 440 } });
  assert.equal(r.error, undefined);
  assert.ok(r.texts.includes('LIVE'));
  assert.ok(r.texts.includes('1:23:27'));
  assert.ok(r.texts.includes('Gameplay'));
  assert.ok(r.texts.some((t) => t.includes('Twitch') && t.includes('YouTube')));
  assert.ok(r.texts.includes('REC'));
  for (const size of SIZES) {
    const s = renderWidget(onair, { sources: live, now, size });
    assert.equal(s.error, undefined, `${size.w}×${size.h}`);
    assert.equal(s.outside, 0, `${size.w}×${size.h}`);
    assert.ok(s.texts.includes('LIVE'), `${size.w}×${size.h}: ${s.texts}`);
  }
});

test('on air: in the user\'s language', () => {
  assert.ok(renderWidget(onair, { sources: live, now, locale: 'es' }).texts.includes('EN DIRECTO'));
  assert.ok(renderWidget(onair, { sources: live, now, locale: 'zh-Hant' }).texts.includes('直播中'));
});

test('on air: REC alone, paused, reconnecting', () => {
  const rec = { [OBS]: { ...off, recording: true, onAir: true, record: { active: true, paused: false, since: now - 754_000 } } };
  assert.ok(renderWidget(onair, { sources: rec, now }).texts.includes('REC'));
  assert.ok(renderWidget(onair, { sources: rec, now }).texts.includes('12:34'));
  const paused = { [OBS]: { ...rec[OBS], record: { active: true, paused: true, since: now - 754_000 } } };
  assert.ok(renderWidget(onair, { sources: paused, now }).texts.includes('REC PAUSED'));
  const reconnecting = { ...live, [OBS]: { ...obs, stream: { ...obs.stream, reconnecting: true } } };
  assert.ok(renderWidget(onair, { sources: reconnecting, now }).texts.includes('RECONNECTING'));
});

test('on air: off air it is dark, idle, passes its turn, and says why when something is wrong', () => {
  const sources = { [OBS]: off };
  assert.equal(widgetState(onair, 'empty', { sources }), true);
  assert.equal(widgetState(onair, 'idle', { sources }), true);
  assert.equal(widgetState(onair, 'urgent', { sources }), false);
  assert.equal(redrawOf(sources), 'never');
  assert.deepEqual(renderWidget(onair, { sources, now }).texts, ['Off air']);
  assert.match(renderWidget(onair, { sources: {}, now }).texts.join(), /Settings → Data sources/);
  const refused = { [OBS]: { ...off, state: 'auth' as const, error: 'refused' } };
  assert.deepEqual(renderWidget(onair, { sources: refused, now }).texts, ['OBS refused the password']);
  // On air: it keeps its tile and counts every second.
  assert.equal(widgetState(onair, 'urgent', { sources: live }), true);
  assert.equal(redrawOf(live), 'second');
});

test('on air: "on air means" one of them only', () => {
  const twitchOnly = { [OBS]: off, [TWITCH]: demoTwitch(now) };
  assert.equal(widgetState(onair, 'empty', { sources: twitchOnly, options: { from: 'obs' } }), true);
  assert.equal(widgetState(onair, 'empty', { sources: twitchOnly, options: { from: 'twitch' } }), false);
});

test('stream numbers: viewers together and apart, chat, OBS; only figures; inside its box at every size', () => {
  const r = renderWidget(stats, { sources: live, now, size: { w: 1880, h: 440 } });
  const total = demoTwitch(now).viewers! + demoYouTube(now).viewers!;
  assert.ok(r.texts.includes(total.toLocaleString('en')), r.texts.join(' | '));
  assert.ok(r.texts.some((t) => /Twitch [\d,]+ · YouTube [\d,]+/.test(t)));
  assert.ok(r.texts.includes(String(demoTwitch(now).chat!.perMinute)));
  assert.ok(r.texts.includes('Dropped'));
  for (const size of SIZES) {
    const s = renderWidget(stats, { sources: live, now, size });
    assert.equal(s.error, undefined, `${size.w}×${size.h}`);
    assert.equal(s.outside, 0, `${size.w}×${size.h}`);
  }
  assert.equal(widgetState(stats, 'empty', { sources: { [OBS]: off } }), true);
});

test('stream numbers: in the red by the thresholds: the tile is kept', () => {
  const bad = { ...live, [OBS]: { ...obs, stream: { ...obs.stream, droppedPct: 6 } } };
  assert.equal(widgetState(stats, 'urgent', { sources: bad }), true);
  assert.equal(widgetState(stats, 'urgent', { sources: bad, options: { droppedAlert: 10 } }), false);
  assert.equal(widgetState(stats, 'urgent', { sources: live }), false);
});

test('stream numbers: two audiences added minute by minute, each carrying its last count', () => {
  const m = 60_000;
  assert.deepEqual(
    totalSeries([
      [[0, 10], [2 * m, 30]],
      [[m, 5], [2 * m, 7]],
    ]),
    [[0, 10], [m, 15], [2 * m, 37]],
  );
});

test('narrow tiles: a figure is never cut, in any language; lines lose whole pieces instead', () => {
  const LOCALES = ['en', 'es', 'de', 'zh-Hans', 'zh-Hant'];
  const sizes = [
    { w: 320, h: 240 },
    { w: 260, h: 200 },
    { w: 230, h: 140 },
    { w: 200, h: 100 },
    { w: 300, h: 520 },
    { w: 170, h: 120 },
    { w: 480, h: 480 },
  ];
  const cut: string[] = [];
  for (const locale of LOCALES) {
    for (const size of sizes) {
      for (const w of [onair, stats]) {
        const r = renderWidget(w, { sources: live, now, size, locale });
        assert.equal(r.error, undefined);
        for (const t of r.texts) if (/\d/.test(t) && /…|\.\.\./.test(t)) cut.push(`${w.id} ${size.w}×${size.h} ${locale}: ${t}`);
      }
    }
  }
  assert.deepEqual(cut, []);
  // At 320×240 the line under the audience keeps whole pieces: short units when they are needed.
  const small = renderWidget(stats, { sources: live, now, size: { w: 320, h: 240 } }).texts;
  assert.ok(small.some((t) => /^\d+ (messages \/ min|msg\/min)( · |$)/.test(t)), small.join(' | '));
});
