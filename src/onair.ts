/**
 * `streaming/onair`: the "on air" light, red and big enough to read from
 * across the room: LIVE while streaming (OBS, or the channel live on Twitch
 * or YouTube), REC while recording; amber while the stream reconnects or
 * the recording is paused. Beside or under it, the time on air, the scene
 * and the viewers. Off air it is dark and passes its turn.
 */
import { defineWidget, t, type Graphics, type RenderContext } from '@kiosko/sdk';
import { demoObs, demoTwitch, demoYouTube } from './demo.ts';
import { airOf, clamp, clipped, emptyMessage, clock, count, fitPieces, fitText, LABEL, lightColors, lineHeight, MIN_PX, NOT_SET_UP, OFF_AIR, REC_BADGE, roundRect, type Air, type Box, type From, type Piece } from './draw.ts';
import { L } from './i18n.ts';
import { OBS, SOURCES, TWITCH, YOUTUBE } from './sources.ts';

export const onairOptions = t.object({
  from: t.enum(['any', 'obs', 'twitch', 'youtube'] as const, {
    default: 'any',
    label: L('On air means', 'En el aire significa', 'Auf Sendung heißt', '“直播中”依据', '「直播中」依據'),
    labels: {
      any: L('Any of them', 'Cualquiera de ellos', 'Irgendeine davon', '任意一个', '任何一個'),
      obs: L('OBS streaming or recording', 'OBS emitiendo o grabando', 'OBS streamt oder nimmt auf', 'OBS 在直播或录制', 'OBS 在直播或錄製'),
      twitch: L('The Twitch channel live', 'El canal de Twitch en directo', 'Der Twitch-Kanal live', 'Twitch 频道在直播', 'Twitch 頻道在直播'),
      youtube: L('The YouTube channel live', 'El canal de YouTube en directo', 'Der YouTube-Kanal live', 'YouTube 频道在直播', 'YouTube 頻道在直播'),
    },
    help: L(
      'Any: OBS (streaming or recording) or a channel live on Twitch or YouTube, whichever is set up in Settings → Data sources.',
      'Cualquiera: OBS (emitiendo o grabando) o un canal en directo en Twitch o YouTube, los que estén configurados en Ajustes → Fuentes de datos.',
      'Irgendeine: OBS (streamt oder nimmt auf) oder ein Kanal live auf Twitch oder YouTube, je nachdem, was unter Einstellungen → Datenquellen eingerichtet ist.',
      '任意一个：OBS（直播或录制）或在 Twitch、YouTube 上直播的频道，以“设置 → 数据源”中已配置的为准。',
      '任何一個：OBS（直播或錄製）或在 Twitch、YouTube 上直播的頻道，以「設定 → 資料來源」中已設定的為準。',
    ),
  }),
});

type Ctx = RenderContext<{ from: From }, undefined>;

/** The light itself: a rounded rectangle with a dot (or pause bars) and the word. */
function drawLight(g: Graphics, ctx: Ctx, box: Box, air: Air, withClock: string | null): void {
  const { fill, ink } = lightColors(ctx, air.kind);
  const r = Math.round(Math.min(box.h, box.w) * 0.16);
  roundRect(g, box.x, box.y, box.w, box.h, r);
  g.fillStyle = fill;
  g.fill();
  if (air.kind === 'off') return;
  const word = ctx.t(LABEL[air.kind]);
  const lines = withClock ? 2 : 1;
  const pad = Math.round(Math.min(box.h, box.w) * 0.14);
  // The mark: a dot, or two bars while paused, as tall as the word's capitals.
  const markH = Math.round(Math.min(box.h / (lines === 2 ? 3.2 : 2.2), box.w / 6));
  const markW = air.kind === 'paused' ? Math.round(markH * 0.8) : markH;
  const gap = Math.round(markH * 0.45);
  const textW = box.w - pad * 2 - markW - gap;
  const sansBold = ctx.theme.fonts.sansBold;
  const size = fitText(ctx, g, word, textW, { size: Math.round(box.h / (lines === 2 ? 2.4 : 1.7)), family: sansBold });
  const clockSize = withClock ? fitText(ctx, g, withClock, box.w - pad * 2, { size: Math.round(size * 0.78), family: ctx.theme.fonts.monoBold }) : 0;
  const blockH = size + (withClock ? clockSize * 1.25 : 0);
  const top = box.y + (box.h - blockH) / 2;
  const wordW = ctx.kit.measureTracked(g, word, { size, family: sansBold });
  const rowW = markW + gap + wordW;
  const x0 = box.x + Math.max(pad, (box.w - rowW) / 2);
  const cy = top + size * 0.52;
  g.fillStyle = ink;
  if (air.kind === 'paused') {
    const bw = Math.max(2, Math.round(markW * 0.34));
    g.fillRect(x0, cy - markH / 2, bw, markH);
    g.fillRect(x0 + markW - bw, cy - markH / 2, bw, markH);
  } else {
    g.beginPath();
    g.arc(x0 + markW / 2, cy, markH / 2, 0, Math.PI * 2);
    g.fill();
  }
  ctx.kit.drawTracked(g, word, x0 + markW + gap, top + size * 0.88, { size, family: sansBold, color: ink });
  if (withClock) ctx.kit.drawTracked(g, withClock, box.x + box.w / 2, top + size + clockSize * 1.05, { size: clockSize, family: ctx.theme.fonts.monoBold, color: ink, align: 'center' });
}

/** The lines beside or under the light: the time on air, the scene, the viewers. */
type Detail = { text: string; kind: 'clock' | 'scene' | 'viewers' | 'rec'; pieces?: Piece[] };

function detailLines(ctx: Ctx, air: Air): Detail[] {
  const out: Detail[] = [];
  if (air.since !== undefined) out.push({ text: clock(ctx.now - air.since), kind: 'clock' });
  if (air.scene) out.push({ text: air.scene, kind: 'scene' });
  // Each platform whole, or not at all: a count is never cut.
  const viewers = air.platforms.filter((p) => p.data.live && p.data.viewers !== undefined).map((p) => ({ long: `${p.label} ${count(ctx.locale, p.data.viewers!)}` }));
  if (viewers.length) out.push({ text: viewers.map((v) => v.long).join(' · '), kind: 'viewers', pieces: viewers });
  if (air.alsoRec) out.push({ text: ctx.t(REC_BADGE), kind: 'rec' });
  return out;
}

function drawDetails(g: Graphics, ctx: Ctx, box: Box, air: Air, align: 'left' | 'center'): void {
  const lines = detailLines(ctx, air);
  if (!lines.length) return;
  const c = ctx.theme.colors;
  const clockLine = lines.find((l) => l.kind === 'clock');
  const rest = lines.filter((l) => l.kind !== 'clock');
  const restSize = clamp(Math.round(Math.min(box.h / (rest.length * 1.6 + (clockLine ? 2.6 : 0)), box.w / 14)), MIN_PX, 30);
  const restH = lineHeight(ctx.locale, restSize);
  const clockSize = clockLine ? fitText(ctx, g, clockLine.text, box.w, { size: Math.round(Math.min(box.h - rest.length * restH, box.h * 0.55) * 0.82), family: ctx.theme.fonts.monoBold }) : 0;
  const clockH = clockLine ? Math.round(clockSize * 1.15) : 0;
  // As many of the other lines as fit under the clock.
  const room = Math.max(0, Math.floor((box.h - clockH) / restH));
  const shown = rest.slice(0, room);
  const total = clockH + shown.length * restH;
  let y = box.y + (box.h - total) / 2;
  const x = align === 'center' ? box.x + box.w / 2 : box.x;
  if (clockLine) {
    ctx.kit.drawTracked(g, clockLine.text, x, y + clockSize * 0.9, { size: clockSize, family: ctx.theme.fonts.monoBold, color: c.ink, align });
    y += clockH;
  }
  for (const l of shown) {
    const family = l.kind === 'rec' ? ctx.theme.fonts.sansBold : ctx.theme.fonts.sans;
    const color = l.kind === 'rec' ? c.alert : l.kind === 'scene' ? c.ink : c.inkDim;
    // REC with its red dot (drawn: the fonts have no symbols to lean on).
    const dot = l.kind === 'rec' ? Math.round(restSize * 0.62) : 0;
    const dotGap = dot ? Math.round(restSize * 0.35) : 0;
    // The scene's name may be shortened; figures go whole or not at all.
    const text = l.pieces ? fitPieces(g, ctx, l.pieces, box.w - dot - dotGap, { size: restSize, family }) : ctx.kit.truncate(g, l.text, box.w - dot - dotGap, { size: restSize, family });
    if (!text) continue;
    const textW = ctx.kit.measureTracked(g, text, { size: restSize, family });
    const left = align === 'center' ? x - (dot + dotGap + textW) / 2 : x;
    if (dot) {
      g.fillStyle = color;
      g.beginPath();
      g.arc(left + dot / 2, y + restSize * 0.68, dot / 2, 0, Math.PI * 2);
      g.fill();
    }
    ctx.kit.drawTracked(g, text, left + dot + dotGap, y + restSize * 1.05, { size: restSize, family, color });
    y += restH;
  }
}

export function paintOnAir(g: Graphics, ctx: Ctx): void {
  const { box } = ctx;
  const air = airOf(ctx.sources, ctx.options.from);
  if (air.kind === 'off') {
    // Dark, with only a word: why, when something is wrong or nothing is set up.
    const pad = Math.round(clamp(Math.min(box.w, box.h) * 0.06, 4, 24));
    return emptyMessage(g, ctx, { x: box.x + pad, y: box.y + pad, w: box.w - pad * 2, h: box.h - pad * 2 }, ctx.t(air.unconfigured ? NOT_SET_UP : (air.problem ?? OFF_AIR)));
  }
  clipped(g, box, () => {
    const pad = Math.round(clamp(Math.min(box.w, box.h) * 0.06, 4, 24));
    const inner = { x: box.x + pad, y: box.y + pad, w: box.w - pad * 2, h: box.h - pad * 2 };
    const clockText = air.since !== undefined ? clock(ctx.now - air.since) : null;
    // Small: the light is everything, with the time inside it when it fits.
    if (inner.h < 96 || inner.w < 170) {
      drawLight(g, ctx, inner, air, inner.h >= 70 ? clockText : null);
      return;
    }
    if (inner.w >= inner.h * 1.9) {
      const lw = Math.round(Math.min(inner.w * 0.5, inner.h * 2.7));
      drawLight(g, ctx, { x: inner.x, y: inner.y, w: lw, h: inner.h }, air, null);
      const gap = Math.round(pad * 1.5);
      drawDetails(g, ctx, { x: inner.x + lw + gap, y: inner.y, w: inner.w - lw - gap, h: inner.h }, air, 'left');
      return;
    }
    const lh = Math.round(Math.min(inner.h * 0.5, inner.w / 2.2));
    drawLight(g, ctx, { x: inner.x, y: inner.y, w: inner.w, h: lh }, air, null);
    const gap = Math.round(pad * 1.2);
    drawDetails(g, ctx, { x: inner.x, y: inner.y + lh + gap, w: inner.w, h: inner.h - lh - gap }, air, 'center');
  });
}

export const onair = defineWidget({
  id: 'onair',
  name: L('On air light', 'Piloto «en el aire»', 'Auf-Sendung-Licht', '直播指示灯', '直播指示燈'),
  description: L(
    'A big red LIVE or REC, readable from across the room, while you stream or record: the time on air, the scene and the viewers beside it. Amber while the stream reconnects or the recording is paused. Dark off air.',
    'Un gran EN DIRECTO o GRABANDO en rojo, legible desde el otro lado de la habitación, mientras emites o grabas: al lado, el tiempo en el aire, la escena y los espectadores. Ámbar si el directo se reconecta o la grabación está en pausa. Apagado fuera del aire.',
    'Ein großes rotes LIVE oder AUFNAHME, quer durch den Raum lesbar, solange du streamst oder aufnimmst: daneben die Zeit auf Sendung, die Szene und die Zuschauer. Bernsteinfarben, wenn der Stream neu verbindet oder die Aufnahme pausiert. Dunkel, wenn nichts läuft.',
    '直播或录制时，显示一个从房间另一头也能看清的红色“直播中”或“录制中”，旁边是已播时长、当前场景和观众数。直播重连或录制暂停时为琥珀色。不在直播时保持黑暗。',
    '直播或錄製時，顯示一個從房間另一頭也看得清楚的紅色「直播中」或「錄製中」，旁邊是已播時長、目前場景和觀眾數。直播重新連線或錄製暫停時為琥珀色。不在直播時保持黑暗。',
  ),
  icon: 'radio',
  category: 'media',
  tags: ['streaming', 'obs', 'twitch', 'youtube', 'live', 'recording', 'on air'],
  chrome: 'bare',
  size: { min: { w: 120, h: 50 }, preferred: { w: 480, h: 220 } },
  sources: SOURCES,
  options: onairOptions,
  render: (g, ctx) => paintOnAir(g, ctx as Ctx),
  // The time on air counts up every second; off air nothing moves.
  redraw: ({ sources, options }) => (airOf(sources, (options as { from: From }).from).kind === 'off' ? 'never' : 'second'),
  empty: ({ sources, options }) => airOf(sources, (options as { from: From }).from).kind === 'off',
  idle: ({ sources, options }) => airOf(sources, (options as { from: From }).from).kind === 'off',
  urgent: ({ sources, options }) => airOf(sources, (options as { from: From }).from).kind !== 'off',
  demo: ({ now }) => ({ sources: { [OBS]: demoObs(now), [TWITCH]: demoTwitch(now), [YOUTUBE]: demoYouTube(now) } }),
});
