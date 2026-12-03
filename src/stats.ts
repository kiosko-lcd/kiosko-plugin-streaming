/**
 * `streaming/stats`: the numbers of a stream, from across the desk: viewers
 * (per platform and together, with the last two hours), how busy the chat
 * is, and how OBS is doing (bitrate, dropped frames, fps, CPU, frames the
 * renderer or the encoder skipped), coloured by thresholds. Only figures:
 * nothing anyone wrote in the chat is ever shown.
 */
import { defineWidget, t, type Graphics, type Localized, type RenderContext } from '@kiosko/sdk';
import { demoObs, demoTwitch, demoYouTube } from './demo.ts';
import { airOf, clamp, clipped, emptyMessage, count, decimal, fitPieces, fitText, lineHeight, MIN_PX, NOT_SET_UP, OFF_AIR, spark, VIEWERS, type Air, type Box, type Piece } from './draw.ts';
import { L } from './i18n.ts';
import { OBS, SOURCES, TWITCH, YOUTUBE } from './sources.ts';
import type { Series } from './types.ts';

export const statsOptions = t.object({
  showChat: t.boolean({ default: true, label: L('Chat rate', 'Ritmo del chat', 'Chat-Tempo', '聊天节奏', '聊天節奏'), help: L('Messages a minute on Twitch. Only the count: never what was written.', 'Mensajes por minuto en Twitch. Solo la cuenta: nunca lo que se escribió.', 'Nachrichten pro Minute auf Twitch. Nur die Zahl, nie der Inhalt.', 'Twitch 上每分钟的消息数。只显示数量，从不显示内容。', 'Twitch 上每分鐘的訊息數。只顯示數量，從不顯示內容。') }),
  showHealth: t.boolean({ default: true, label: L('How OBS is doing', 'Cómo va OBS', 'Wie es OBS geht', 'OBS 运行状况', 'OBS 運作狀況'), help: L('Bitrate, dropped frames, fps, CPU and frames skipped by the renderer and the encoder.', 'Tasa de bits, fotogramas perdidos, fps, CPU y fotogramas que se saltan el render y el codificador.', 'Bitrate, verlorene Frames, fps, CPU und vom Renderer und Encoder übersprungene Frames.', '码率、丢帧、帧率、CPU，以及渲染和编码跳过的帧。', '位元率、掉格、影格率、CPU，以及算繪和編碼跳過的影格。') }),
  droppedWarn: t.integer({ default: 1, min: 0, max: 100, unit: '%', label: L('Dropped frames: amber from', 'Fotogramas perdidos: ámbar desde', 'Verlorene Frames: bernsteinfarben ab', '丢帧：琥珀色起点', '掉格：琥珀色起點'), help: L('Over the last minute; also for the frames the renderer and the encoder skip.', 'En el último minuto; también para los que se saltan el render y el codificador.', 'In der letzten Minute; auch für die von Renderer und Encoder übersprungenen.', '按最近一分钟计算；也适用于渲染和编码跳过的帧。', '按最近一分鐘計算；也適用於算繪和編碼跳過的影格。') }),
  droppedAlert: t.integer({ default: 5, min: 0, max: 100, unit: '%', label: L('Dropped frames: red from', 'Fotogramas perdidos: rojo desde', 'Verlorene Frames: rot ab', '丢帧：红色起点', '掉格：紅色起點') }),
  cpuWarn: t.integer({ default: 70, min: 0, max: 100, unit: '%', label: L('CPU: amber from', 'CPU: ámbar desde', 'CPU: bernsteinfarben ab', 'CPU：琥珀色起点', 'CPU：琥珀色起點') }),
  cpuAlert: t.integer({ default: 90, min: 0, max: 100, unit: '%', label: L('CPU: red from', 'CPU: rojo desde', 'CPU: rot ab', 'CPU：红色起点', 'CPU：紅色起點') }),
});
type Opts = { showChat: boolean; showHealth: boolean; droppedWarn: number; droppedAlert: number; cpuWarn: number; cpuAlert: number };
type Ctx = RenderContext<Opts, undefined>;

const T = {
  chat: L('messages / min', 'mensajes / min', 'Nachrichten / Min.', '条消息 / 分钟', '則訊息 / 分鐘'),
  chatShort: L('msg/min', 'msj/min', 'Nachr./Min.', '条/分', '則/分'),
  subscribersShort: L('subs', 'suscr.', 'Abos', '订阅', '訂閱'),
  chatTitle: L('Chat', 'Chat', 'Chat', '聊天', '聊天'),
  viewersTitle: L('Viewers', 'Espectadores', 'Zuschauer', '观众', '觀眾'),
  healthTitle: L('OBS', 'OBS', 'OBS', 'OBS', 'OBS'),
  bitrate: L('Bitrate', 'Bitrate', 'Bitrate', '码率', '位元率'),
  dropped: L('Dropped', 'Perdidos', 'Verloren', '丢帧', '掉格'),
  fps: L('FPS', 'FPS', 'FPS', '帧率', '影格率'),
  cpu: L('CPU', 'CPU', 'CPU', 'CPU', 'CPU'),
  render: L('Render', 'Render', 'Rendern', '渲染', '算繪'),
  encoder: L('Encoder', 'Codificador', 'Encoder', '编码', '編碼'),
  subscribers: L('subscribers', 'suscriptores', 'Abonnenten', '位订阅者', '位訂閱者'),
} satisfies Record<string, Localized>;

/** The platforms' audiences together, a point a minute (each carries its last count forward). */
export function totalSeries(list: Series[]): Series {
  const series = list.filter((s) => s.length);
  if (series.length <= 1) return series[0] ?? [];
  const minutes = [...new Set(series.flatMap((s) => s.map(([at]) => Math.floor(at / 60_000))))].sort((a, b) => a - b);
  const idx = series.map(() => -1);
  return minutes.map((m) => {
    let sum = 0;
    series.forEach((s, i) => {
      while (idx[i]! + 1 < s.length && Math.floor(s[idx[i]! + 1]![0] / 60_000) <= m) idx[i]!++;
      if (idx[i]! >= 0) sum += s[idx[i]!]![1];
    });
    return [m * 60_000, sum] as [number, number];
  });
}

interface Health {
  label: string;
  value: string;
  level: 'ok' | 'warn' | 'alert';
  /** On a line with others: the value alone when it says what it is (6 Mb/s, 60 fps). */
  short?: string;
}

function healthOf(ctx: Ctx, air: Air): Health[] {
  const obs = air.obs;
  if (!obs || obs.state !== 'ok' || !obs.onAir) return [];
  const o = ctx.options;
  const lvl = (v: number | undefined, warn: number, alert: number): Health['level'] => (v === undefined ? 'ok' : alert > 0 && v >= alert ? 'alert' : warn > 0 && v >= warn ? 'warn' : 'ok');
  const pct = (v: number) => `${decimal(ctx.locale, v, v < 10 ? 1 : 0)} %`;
  const out: Health[] = [];
  const s = obs.stream;
  const h = obs.health ?? {};
  if (s.active && s.kbps !== undefined) {
    const value = s.kbps >= 1000 ? `${decimal(ctx.locale, s.kbps / 1000)} Mb/s` : `${s.kbps} kb/s`;
    out.push({ label: ctx.t(T.bitrate), value, short: value, level: 'ok' });
  }
  if (s.active && s.droppedPct !== undefined) out.push({ label: ctx.t(T.dropped), value: pct(s.droppedPct), level: lvl(s.droppedPct, o.droppedWarn, o.droppedAlert) });
  if (h.fps !== undefined) out.push({ label: ctx.t(T.fps), value: decimal(ctx.locale, h.fps, 0), short: `${decimal(ctx.locale, h.fps, 0)} fps`, level: 'ok' });
  if (h.cpu !== undefined) out.push({ label: ctx.t(T.cpu), value: pct(h.cpu), level: lvl(h.cpu, o.cpuWarn, o.cpuAlert) });
  if (h.renderSkippedPct !== undefined) out.push({ label: ctx.t(T.render), value: pct(h.renderSkippedPct), level: lvl(h.renderSkippedPct, o.droppedWarn, o.droppedAlert) });
  if (h.encodeSkippedPct !== undefined) out.push({ label: ctx.t(T.encoder), value: pct(h.encodeSkippedPct), level: lvl(h.encodeSkippedPct, o.droppedWarn, o.droppedAlert) });
  return out;
}

/** What the widget has to show, part by part. */
export function partsOf(ctx: Pick<Ctx, 'options' | 'sources'>, air: Air) {
  const live = air.platforms.filter((p) => p.data.live && p.data.viewers !== undefined);
  const viewers = live.length ? { total: live.reduce((a, p) => a + p.data.viewers!, 0), lines: live, history: totalSeries(live.map((p) => p.data.viewersHistory)) } : undefined;
  const twitch = air.platforms.find((p) => p.key === 'twitch')?.data;
  const chat = ctx.options.showChat && twitch?.chat && (twitch.live || !twitch.api) ? twitch.chat : undefined;
  const subscribers = air.platforms.find((p) => p.key === 'youtube')?.data.subscribers;
  return { viewers, chat, subscribers };
}

const colorOf = (ctx: Ctx, level: Health['level']) => (level === 'alert' ? ctx.theme.colors.alert : level === 'warn' ? ctx.theme.colors.warn : ctx.theme.colors.ink);

/** A part's title, small and dim, as every card's. */
function title(g: Graphics, ctx: Ctx, text: string, x: number, y: number, size: number, w: number): void {
  ctx.kit.drawTracked(g, ctx.kit.truncate(g, text.toUpperCase(), w, { size, family: ctx.theme.fonts.sansBold, tracking: 1 }), x, y, { size, family: ctx.theme.fonts.sansBold, color: ctx.theme.colors.inkFaint, tracking: 1 });
}

/**
 * A big number with its unit, a line under it, and its chart: under the number in a tall or
 * squarish box, beside it in a long one (a row of a stack), so the number keeps its size.
 */
function bigNumber(g: Graphics, ctx: Ctx, box: Box, head: string, value: string, unit: string, sub: Piece[] | null, history: Series | null, color: string): void {
  const hasChart = !!history && history.length > 1;
  const beside = hasChart && box.w >= box.h * 2.4;
  const small = clamp(Math.round(Math.min((beside ? box.h * 0.16 : box.h * 0.1), box.w / 14)), MIN_PX, 20);
  const lh = lineHeight(ctx.locale, small);
  const textW = beside ? Math.round(box.w * 0.5) : box.w;
  title(g, ctx, head, box.x, box.y + small, small, textW);
  const chartH = hasChart && !beside ? Math.round(box.h * 0.26) : 0;
  const subH = sub?.length ? lh : 0;
  const numTop = box.y + lh * 1.1;
  const numRoom = box.h - (numTop - box.y) - chartH - subH - (chartH ? small * 0.8 : 0);
  const unitSize = clamp(Math.round(small * 1.05), MIN_PX, 22);
  const unitW = unit ? ctx.kit.measureTracked(g, unit, { size: unitSize, family: ctx.theme.fonts.sans }) + unitSize * 0.5 : 0;
  const size = fitText(ctx, g, value, textW - unitW, { size: Math.max(MIN_PX, Math.round(numRoom * 0.86)), family: ctx.theme.fonts.sansBold });
  const baseline = numTop + size * 0.92;
  const w = ctx.kit.measureTracked(g, value, { size, family: ctx.theme.fonts.sansBold });
  ctx.kit.drawTracked(g, value, box.x, baseline, { size, family: ctx.theme.fonts.sansBold, color: ctx.theme.colors.ink });
  if (unit && w + unitW <= textW) ctx.kit.drawTracked(g, unit, box.x + w + unitSize * 0.5, baseline, { size: unitSize, family: ctx.theme.fonts.sans, color: ctx.theme.colors.inkDim });
  const subText = sub?.length ? fitPieces(g, ctx, sub, textW, { size: small, family: ctx.theme.fonts.sans }) : '';
  if (subText) {
    // Clear of the number's descenders (the comma of 1,638).
    const y = baseline + Math.max(small * 0.5, size * 0.2) + small;
    ctx.kit.drawTracked(g, subText, box.x, y, { size: small, family: ctx.theme.fonts.sans, color: ctx.theme.colors.inkDim });
  }
  if (!hasChart) return;
  if (beside) {
    const cx = box.x + textW + small;
    spark(ctx, g, { x: cx, y: box.y + lh * 0.6, w: box.x + box.w - cx, h: box.h - lh * 0.6 }, history!, color);
  } else spark(ctx, g, { x: box.x, y: box.y + box.h - chartH, w: box.w, h: chartH }, history!, color);
}

/** OBS's figures in a grid of `cols` columns, a label over each value; as many rows as fit. */
function healthGrid(g: Graphics, ctx: Ctx, box: Box, all: Health[], cols: number, withTitle: boolean): void {
  const small = clamp(Math.round(Math.min(box.h * 0.09, box.w / 16)), MIN_PX, 18);
  const lh = lineHeight(ctx.locale, small);
  let top = box.y;
  if (withTitle) {
    title(g, ctx, ctx.t(T.healthTitle), box.x, box.y + small, small, box.w);
    top += lh * 1.1;
  }
  // A row needs its label and a value at least as big as the label.
  const fit = Math.max(1, Math.floor((box.y + box.h - top) / (lh + small * 1.25)));
  const items = all.slice(0, fit * cols);
  const rows = Math.ceil(items.length / cols);
  const cellW = box.w / cols;
  const cellH = (box.y + box.h - top) / Math.max(1, rows);
  const valueSize = clamp(Math.round(Math.min(cellH - lh * 1.1, cellW / 5) * 0.9), MIN_PX, 64);
  items.forEach((it, i) => {
    const cx = box.x + (i % cols) * cellW;
    const cy = top + Math.floor(i / cols) * cellH;
    const w = cellW - small;
    ctx.kit.drawTracked(g, ctx.kit.truncate(g, it.label, w, { size: small, family: ctx.theme.fonts.sans }), cx, cy + small, { size: small, family: ctx.theme.fonts.sans, color: ctx.theme.colors.inkDim });
    const size = fitText(ctx, g, it.value, w, { size: valueSize, family: ctx.theme.fonts.sansBold });
    ctx.kit.drawTracked(g, it.value, cx, cy + lh + size * 0.9, { size, family: ctx.theme.fonts.sansBold, color: colorOf(ctx, it.level) });
  });
}

export function paintStats(g: Graphics, ctx: Ctx): void {
  const { box } = ctx;
  const air = airOf(ctx.sources);
  const { viewers, chat, subscribers } = partsOf(ctx, air);
  const health = ctx.options.showHealth ? healthOf(ctx, air) : [];
  if (air.kind === 'off' || (!viewers && !chat && !health.length)) return emptyMessage(g, ctx, box, ctx.t(air.unconfigured ? NOT_SET_UP : (air.problem ?? OFF_AIR)));
  const c = ctx.theme.colors;
  clipped(g, box, () => {
    const pad = Math.round(clamp(Math.min(box.w, box.h) * 0.05, 4, 22));
    const inner = { x: box.x + pad, y: box.y + pad, w: box.w - pad * 2, h: box.h - pad * 2 };
    // Under the audience: each platform's (or the one's name), then YouTube's subscribers, the least of them.
    const subs: Piece | null = subscribers !== undefined ? { long: `YouTube ${count(ctx.locale, subscribers)} ${ctx.t(T.subscribers)}`, short: `${count(ctx.locale, subscribers)} ${ctx.t(T.subscribersShort)}` } : null;
    const viewerSub: Piece[] = [
      ...(viewers && viewers.lines.length > 1 ? viewers.lines.map((p) => ({ long: `${p.label} ${count(ctx.locale, p.data.viewers!)}` })) : viewers ? [{ long: viewers.lines[0]!.label }] : []),
      ...(subs ? [subs] : []),
    ];
    const chatPiece: Piece | null = chat ? { long: `${count(ctx.locale, chat.perMinute)} ${ctx.t(T.chat)}`, short: `${count(ctx.locale, chat.perMinute)} ${ctx.t(T.chatShort)}` } : null;
    const healthPieces: Piece[] = health.slice(0, 2).map((h) => ({ long: `${h.label} ${h.value}`, ...(h.short ? { short: h.short } : {}) }));
    const parts: { weight: number; min: number; paint: (b: Box, wide: boolean) => void }[] = [];
    if (viewers) parts.push({ weight: 1.3, min: 90, paint: (b) => bigNumber(g, ctx, b, ctx.t(T.viewersTitle), count(ctx.locale, viewers.total), ctx.t(VIEWERS), viewerSub, viewers.history, c.accent) });
    if (chat) parts.push({ weight: 1, min: 70, paint: (b) => bigNumber(g, ctx, b, ctx.t(T.chatTitle), count(ctx.locale, chat.perMinute), ctx.t(T.chat), null, chat.history, c.inkDim) });
    if (health.length) parts.push({ weight: 1.4, min: 90, paint: (b, wide) => healthGrid(g, ctx, b, health, wide ? 2 : 3, true) });
    const gap = Math.round(pad * 1.6);
    const total = parts.reduce((a, p) => a + p.weight, 0);
    const side = inner.w >= inner.h * 1.8 && (inner.w - gap * (parts.length - 1)) / parts.length >= 170;
    const stack = !side && inner.h - gap * (parts.length - 1) >= parts.reduce((a, p) => a + p.min, 0) && inner.w >= 230;

    if (!side && !stack) {
      // Small: the audience big, and one line with the rest.
      // The chat first, then OBS's two most telling figures.
      const summary: Piece[] = [...(chatPiece ? [chatPiece] : []), ...healthPieces];
      if (viewers) bigNumber(g, ctx, inner, ctx.t(T.viewersTitle), count(ctx.locale, viewers.total), ctx.t(VIEWERS), summary.length ? summary : viewerSub, null, c.accent);
      else if (chat) bigNumber(g, ctx, inner, ctx.t(T.chatTitle), count(ctx.locale, chat.perMinute), ctx.t(T.chat), healthPieces, null, c.inkDim);
      else healthGrid(g, ctx, inner, health, 2, true);
      return;
    }
    if (side) {
      // Side by side, with a faint rule between them.
      let x = inner.x;
      const room = inner.w - gap * (parts.length - 1);
      parts.forEach((p, i) => {
        const w = Math.round((room * p.weight) / total);
        p.paint({ x, y: inner.y, w, h: inner.h }, true);
        x += w + gap;
        if (i < parts.length - 1) {
          g.fillStyle = c.surfaceEdge;
          g.fillRect(x - gap / 2, inner.y, 1, inner.h);
        }
      });
      return;
    }
    // One under another.
    let y = inner.y;
    const room = inner.h - gap * (parts.length - 1);
    for (const p of parts) {
      const h = Math.round((room * p.weight) / total);
      p.paint({ x: inner.x, y, w: inner.w, h }, false);
      y += h + gap;
    }
  });
}

/** Something OBS says is in the red, while on air. */
function inTheRed(ctx: { sources: Record<string, unknown>; options: Opts }): boolean {
  const obs = airOf(ctx.sources).obs;
  if (!obs?.onAir) return false;
  const o = ctx.options;
  const over = (v: number | undefined, alert: number) => v !== undefined && alert > 0 && v >= alert;
  return over(obs.stream.droppedPct, o.droppedAlert) || over(obs.health?.cpu, o.cpuAlert) || over(obs.health?.renderSkippedPct, o.droppedAlert) || over(obs.health?.encodeSkippedPct, o.droppedAlert);
}

export const stats = defineWidget({
  id: 'stats',
  name: L('Stream numbers', 'Cifras del directo', 'Stream-Zahlen', '直播数据', '直播數據'),
  description: L(
    'Viewers on Twitch and YouTube, separately and together, with the last two hours; messages a minute in the chat; and how OBS is doing: bitrate, dropped frames, fps, CPU. Amber and red by your thresholds. Never anything written in the chat.',
    'Espectadores en Twitch y YouTube, por separado y juntos, con las dos últimas horas; mensajes por minuto en el chat; y cómo va OBS: tasa de bits, fotogramas perdidos, fps, CPU. Ámbar y rojo según tus umbrales. Nunca nada de lo escrito en el chat.',
    'Zuschauer auf Twitch und YouTube, einzeln und zusammen, mit den letzten zwei Stunden; Nachrichten pro Minute im Chat; und wie es OBS geht: Bitrate, verlorene Frames, fps, CPU. Bernsteinfarben und rot nach deinen Schwellen. Nie etwas, das im Chat geschrieben wurde.',
    'Twitch 和 YouTube 的观众数（分别和合计，并显示最近两小时）、聊天每分钟消息数，以及 OBS 运行状况：码率、丢帧、帧率、CPU。按你设定的阈值显示琥珀色和红色。从不显示聊天内容。',
    'Twitch 和 YouTube 的觀眾數（分別和合計，並顯示最近兩小時）、聊天每分鐘訊息數，以及 OBS 運作狀況：位元率、掉格、影格率、CPU。依你設定的門檻顯示琥珀色和紅色。從不顯示聊天內容。',
  ),
  icon: 'chart-no-axes-column',
  category: 'media',
  tags: ['streaming', 'obs', 'twitch', 'youtube', 'viewers', 'chat', 'bitrate'],
  size: { min: { w: 200, h: 100 }, preferred: { w: 640, h: 300 } },
  sources: SOURCES,
  options: statsOptions,
  render: (g, ctx) => paintStats(g, ctx as Ctx),
  empty: ({ sources }) => airOf(sources).kind === 'off',
  idle: ({ sources }) => airOf(sources).kind === 'off',
  urgent: (ctx) => inTheRed(ctx as unknown as { sources: Record<string, unknown>; options: Opts }),
  demo: ({ now }) => ({ sources: { [OBS]: demoObs(now), [TWITCH]: demoTwitch(now), [YOUTUBE]: demoYouTube(now) } }),
});
