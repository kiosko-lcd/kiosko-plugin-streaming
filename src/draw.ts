/**
 * Drawing shared by the widgets, and what both read from the sources: who
 * is on air, since when, with which scene, and the platforms' numbers.
 * Everything is sized from the box.
 */
import type { Graphics, Localized, RenderContext } from '@kiosko/sdk';
import { L } from './i18n.ts';
import { OBS, TWITCH, YOUTUBE } from './sources.ts';
import type { ObsData, PlatformData, Series } from './types.ts';

export type Ctx = RenderContext<any, any>;
export type Box = { x: number; y: number; w: number; h: number };

/** The smallest text drawn, in px of the box: readable on a panel across the desk. */
export const MIN_PX = 11;

export const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));

/** Chinese lines need the height of the panel's legible minimum, which Kiosko paints small CJK text at. */
export const lineHeight = (locale: string, size: number) => Math.round(/^zh/i.test(locale) ? Math.max(size * 1.45, 21) : size * 1.38);

/** Paints inside the box only, whatever happens. */
export function clipped(g: Graphics, box: Box, paint: () => void): void {
  g.save();
  g.beginPath();
  g.rect(box.x, box.y, box.w, box.h);
  g.clip();
  try {
    paint();
  } finally {
    g.restore();
  }
}

/** The largest size, up to `font.size`, at which `text` fits in `maxW`. */
export function fitText(ctx: Pick<Ctx, 'kit'>, g: Graphics, text: string, maxW: number, font: { size: number; family: string }, min = MIN_PX): number {
  const w = ctx.kit.measureTracked(g, text, { ...font, size: 100 });
  let size = w > 0 ? Math.min(font.size, Math.floor((100 * maxW) / w)) : font.size;
  while (size > min && ctx.kit.measureTracked(g, text, { ...font, size }) > maxW) size--;
  return Math.max(min, size);
}

export function roundRect(g: Graphics, x: number, y: number, w: number, h: number, r: number): void {
  const rr = Math.max(0, Math.min(r, w / 2, h / 2));
  g.beginPath();
  g.moveTo(x + rr, y);
  g.arcTo(x + w, y, x + w, y + h, rr);
  g.arcTo(x + w, y + h, x, y + h, rr);
  g.arcTo(x, y + h, x, y, rr);
  g.arcTo(x, y, x + w, y, rr);
  g.closePath();
}

/** `1:23:45`, or `23:45` under an hour: the time on air, as a broadcast clock shows it. */
export function clock(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const ss = String(s % 60).padStart(2, '0');
  return h > 0 ? `${h}:${String(m).padStart(2, '0')}:${ss}` : `${m}:${ss}`;
}

/** A count as the user's language writes it, shortened from ten thousand on (12,4 mil · 1.2万). */
export function count(locale: string, n: number): string {
  try {
    return new Intl.NumberFormat(locale, n >= 10_000 ? { notation: 'compact', maximumFractionDigits: 1 } : {}).format(n);
  } catch {
    return String(n);
  }
}

/** A decimal as the user's language writes it. */
export function decimal(locale: string, n: number, digits = 1): string {
  try {
    return new Intl.NumberFormat(locale, { maximumFractionDigits: digits, minimumFractionDigits: 0 }).format(n);
  } catch {
    return n.toFixed(digits);
  }
}

/** Bars of a series, oldest on the left, in `box`. */
export function spark(ctx: Pick<Ctx, 'kit'>, g: Graphics, box: Box, series: Series, color: string): void {
  if (series.length < 2 || box.w < 8 || box.h < 4) return;
  const values = series.map(([, v]) => v);
  const slots = Math.max(2, Math.min(values.length, Math.floor(box.w / 4)));
  const shown = values.slice(-slots);
  const bars = ctx.kit.sparkBars(shown, box.w, box.h, { gap: shown.length > 40 ? 1 : 2, minHeight: 1 });
  g.fillStyle = color;
  for (const b of bars) g.fillRect(box.x + b.x, box.y + b.y, b.w, b.h);
}

// ---------- What is on air ----------

export type AirKind = 'live' | 'reconnecting' | 'rec' | 'paused' | 'off';

export interface PlatformLine {
  key: 'twitch' | 'youtube';
  label: string;
  data: PlatformData;
}

export interface Air {
  kind: AirKind;
  since?: number;
  scene?: string;
  /** Also recording, while live. */
  alsoRec: boolean;
  obs?: ObsData;
  /** The platforms set up, live or not. */
  platforms: PlatformLine[];
  /** Why nothing can be known, when something is set up but failing. */
  problem?: Localized;
  /** Nothing is set up at all. */
  unconfigured: boolean;
}

export type From = 'any' | 'obs' | 'twitch' | 'youtube';

const okState = (d: { state: string } | undefined) => !!d && d.state !== 'unconfigured';

/** What the sources say together, for the widgets. */
export function airOf(sources: Record<string, unknown>, from: From = 'any'): Air {
  const obs = from === 'any' || from === 'obs' ? (sources[OBS] as ObsData | undefined) : undefined;
  const tw = from === 'any' || from === 'twitch' ? (sources[TWITCH] as PlatformData | undefined) : undefined;
  const yt = from === 'any' || from === 'youtube' ? (sources[YOUTUBE] as PlatformData | undefined) : undefined;
  const platforms: PlatformLine[] = [];
  if (okState(tw)) platforms.push({ key: 'twitch', label: 'Twitch', data: tw! });
  if (okState(yt)) platforms.push({ key: 'youtube', label: 'YouTube', data: yt! });
  const obsOn = obs && obs.state === 'ok' ? obs : undefined;
  const livePlatforms = platforms.filter((p) => p.data.live);
  const streaming = !!obsOn?.stream.active;
  const recording = !!obsOn?.record.active;
  let kind: AirKind = 'off';
  let since: number | undefined;
  if (streaming && obsOn!.stream.reconnecting) kind = 'reconnecting';
  else if (streaming || livePlatforms.length) kind = 'live';
  else if (recording) kind = obsOn!.record.paused ? 'paused' : 'rec';
  if (kind === 'live' || kind === 'reconnecting') {
    const starts = [obsOn?.stream.since, ...livePlatforms.map((p) => p.data.since)].filter((t): t is number => t !== undefined);
    since = starts.length ? Math.min(...starts) : undefined;
  } else if (kind === 'rec' || kind === 'paused') since = obsOn!.record.since;
  const problem = problemOf(obs) ?? platforms.map((p) => problemOf(p.data)).find(Boolean);
  return {
    kind,
    ...(since !== undefined ? { since } : {}),
    ...(obsOn?.scene && kind !== 'off' ? { scene: obsOn.scene } : {}),
    alsoRec: (kind === 'live' || kind === 'reconnecting') && recording,
    ...(obs ? { obs } : {}),
    platforms,
    ...(problem ? { problem } : {}),
    unconfigured: !okState(obs) && !platforms.length,
  };
}

/** What to say about a source that is set up but can't be read. */
export function problemOf(d: ObsData | PlatformData | undefined): Localized | undefined {
  if (!d || (d.state !== 'auth' && d.state !== 'error')) return undefined;
  const who = d.source === 'obs' ? 'OBS' : d.source === 'twitch' ? 'Twitch' : 'YouTube';
  switch (d.error) {
    case 'needs-password':
      return L('OBS asks for its server password', 'OBS pide la contraseña de su servidor', 'OBS verlangt sein Server-Passwort', 'OBS 需要其服务器密码', 'OBS 需要其伺服器密碼');
    case 'refused':
      return L('OBS refused the password', 'OBS rechazó la contraseña', 'OBS hat das Passwort abgelehnt', 'OBS 拒绝了密码', 'OBS 拒絕了密碼');
    case 'keys':
      return { en: `${who} refused the keys`, es: `${who} rechazó las claves`, de: `${who} hat die Schlüssel abgelehnt`, 'zh-Hans': `${who} 拒绝了密钥`, 'zh-Hant': `${who} 拒絕了金鑰` };
    case 'quota':
      return L('YouTube: today\'s API quota is spent', 'YouTube: se acabó la cuota de la API de hoy', 'YouTube: das API-Kontingent für heute ist aufgebraucht', 'YouTube：今天的 API 配额已用完', 'YouTube：今天的 API 配額已用完');
    case 'no-channel':
      return { en: `${who}: no such channel`, es: `${who}: no existe ese canal`, de: `${who}: Kanal nicht gefunden`, 'zh-Hans': `${who}：找不到该频道`, 'zh-Hant': `${who}：找不到該頻道` };
    case 'handle-needs-key':
      return L('YouTube: a @handle needs the API key', 'YouTube: un @identificador necesita la clave de la API', 'YouTube: ein @Handle braucht den API-Schlüssel', 'YouTube：@标识名需要 API 密钥', 'YouTube：@帳號代碼需要 API 金鑰');
    case 'rpc':
      return L('This OBS speaks another obs-websocket version', 'Este OBS habla otra versión de obs-websocket', 'Dieses OBS spricht eine andere obs-websocket-Version', '此 OBS 使用不同版本的 obs-websocket', '此 OBS 使用不同版本的 obs-websocket');
    default:
      return d.error ? { en: `${who}: ${d.error}` } : undefined;
  }
}

export const LABEL: Record<Exclude<AirKind, 'off'>, Localized> = {
  live: L('LIVE', 'EN DIRECTO', 'LIVE', '直播中', '直播中'),
  reconnecting: L('RECONNECTING', 'RECONECTANDO', 'VERBINDET NEU', '重新连接中', '重新連線中'),
  rec: L('REC', 'GRABANDO', 'AUFNAHME', '录制中', '錄製中'),
  paused: L('REC PAUSED', 'GRABACIÓN EN PAUSA', 'AUFNAHME PAUSIERT', '录制已暂停', '錄製已暫停'),
};

export const OFF_AIR = L('Off air', 'Sin emitir', 'Nicht auf Sendung', '未在直播', '未在直播');
export const NOT_SET_UP = L(
  'Set up OBS, Twitch or YouTube in Settings → Data sources',
  'Configura OBS, Twitch o YouTube en Ajustes → Fuentes de datos',
  'OBS, Twitch oder YouTube unter Einstellungen → Datenquellen einrichten',
  '请在“设置 → 数据源”中配置 OBS、Twitch 或 YouTube',
  '請在「設定 → 資料來源」中設定 OBS、Twitch 或 YouTube',
);
export const REC_BADGE = L('REC', 'REC', 'REC', '录制', '錄製');
export const VIEWERS = L('viewers', 'espectadores', 'Zuschauer', '观众', '觀眾');

/** The colour of the light, and of its words. */
export function lightColors(ctx: Pick<Ctx, 'theme'>, kind: AirKind): { fill: string; ink: string } {
  const c = ctx.theme.colors;
  if (kind === 'live' || kind === 'rec') return { fill: c.alert, ink: '#ffffff' };
  if (kind === 'reconnecting' || kind === 'paused') return { fill: c.warn, ink: '#15110a' };
  return { fill: c.surface, ink: c.inkDim };
}

/**
 * The empty message as Kiosko's `drawEmpty` paints it (dim, the same size), but wrapped over
 * as many lines as fit instead of cut: "set up OBS, Twitch or YouTube in Settings → Data sources".
 */
export function emptyMessage(g: Graphics, ctx: Pick<Ctx, 'kit' | 'theme' | 'locale'>, box: Box, message: string): void {
  const size = Math.max(10, Math.round(Math.min(32, box.h * 0.3)));
  const font = { size, family: ctx.theme.fonts.sans, color: ctx.theme.colors.inkDim };
  const lh = lineHeight(ctx.locale, size);
  const lines = ctx.kit.wrapLines(g, message, box.w, Math.max(1, Math.floor((box.h - size * 0.2) / lh)), font);
  lines.forEach((line, i) => ctx.kit.drawTracked(g, line, box.x, box.y + size * 1.1 + i * lh, font));
}

/** A figure with its words, long and, where there is one, short: "86 messages / min", "86 msg/min". */
export interface Piece {
  long: string;
  short?: string;
}

/**
 * As many whole pieces as fit in `w`, joined by " · ", most important first: all of them long,
 * else all of them short, else without the last one, and so on. A figure is never cut: a piece
 * that doesn't fit is left out whole. Empty when not even the first fits.
 */
export function fitPieces(g: Graphics, ctx: Pick<Ctx, 'kit'>, pieces: Piece[], w: number, font: { size: number; family: string }): string {
  const fits = (s: string) => ctx.kit.measureTracked(g, s, font) <= w;
  for (let n = pieces.length; n > 0; n--) {
    const take = pieces.slice(0, n);
    const long = take.map((p) => p.long).join(' · ');
    if (fits(long)) return long;
    const short = take.map((p) => p.short ?? p.long).join(' · ');
    if (fits(short)) return short;
  }
  return '';
}
