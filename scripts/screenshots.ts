/**
 * The pictures of the README and the store (docs/*.png), painted by Kiosko's
 * own compositor with the sample data, at the sizes panels have.
 *
 *   node --conditions=source scripts/screenshots.ts [out folder]
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { Registry, composeWidget, normalize } from '@kiosko/core';
import { themeById } from '@kiosko/sdk';
import core from '@kiosko/plugin-core';
import { demoObs, demoTwitch, demoYouTube } from '../src/demo.ts';
import plugin from '../src/index.ts';
import { OBS, TWITCH, YOUTUBE } from '../src/sources.ts';

const out = process.argv[2] ? new URL(`file://${process.argv[2].replace(/\/?$/, '/')}`) : new URL('../docs/', import.meta.url);
mkdirSync(out, { recursive: true });
const registry = new Registry();
registry.add(core);
registry.add(plugin);
const locale = process.env.SHOT_LOCALE ?? 'en';
const cfg = normalize({ locale, theme: 'midnight', location: { latitude: 40.4168, longitude: -3.7038, name: 'Madrid' } });
const theme = themeById('midnight');
const now = Date.parse('2026-11-05T21:12:00');
const obs = demoObs(now);
const live = { [OBS]: obs, [TWITCH]: demoTwitch(now), [YOUTUBE]: demoYouTube(now) };
const recOnly = { [OBS]: { ...obs, live: false, stream: { active: false, reconnecting: false }, record: { active: true, paused: false, since: now - 754_000 } } };
const reconnecting = { ...live, [OBS]: { ...obs, stream: { ...obs.stream, reconnecting: true } } };
const offAir = { [OBS]: { ...obs, live: false, recording: false, onAir: false, stream: { active: false, reconnecting: false }, record: { active: false, paused: false } } };

const shots: [string, string, number, number, Record<string, unknown>?][] = [
  ['onair.png', 'onair', 480, 220],
  ['onair-bar.png', 'onair', 1880, 440, live],
  ['onair-square.png', 'onair', 480, 480, live],
  ['onair-small.png', 'onair', 320, 240, live],
  ['onair-tall.png', 'onair', 300, 520, live],
  ['onair-rec.png', 'onair', 600, 240, recOnly],
  ['onair-reconnecting.png', 'onair', 600, 240, reconnecting],
  ['onair-off.png', 'onair', 600, 240, offAir],
  ['stats.png', 'stats', 640, 300],
  ['stats-bar.png', 'stats', 1880, 440, live],
  ['stats-square.png', 'stats', 480, 480, live],
  ['stats-small.png', 'stats', 320, 240, live],
];
for (const [file, w, width, height, sources] of shots) {
  const def = plugin.widgets!.find((x) => x.id === w)!;
  const r = composeWidget({ cfg, registry, theme, type: `streaming/${w}`, width, height, now, ...(sources ? { sources, data: {} } : {}), ...(def.chrome === 'bare' ? {} : { title: typeof def.name === 'string' ? def.name : (def.name.en ?? '') }) });
  writeFileSync(new URL(file, out), r.canvas.toBuffer('image/png'));
  console.log(file);
}
