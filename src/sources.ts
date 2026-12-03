/**
 * The plugin's three sources: OBS on this machine (or another), a Twitch
 * channel and a YouTube channel. Each can have profiles (two channels, two
 * machines), and each says `live`, `recording` and `onAir` at its top
 * level, for a page that comes up by itself while you are on air.
 */
import { defineSource, t, type Alert, type Infer } from '@kiosko/sdk';
import { demoObs, demoTwitch, demoYouTube } from './demo.ts';
import { L } from './i18n.ts';
import { connectObs, type Timers, type WsFactory } from './obs.ts';
import { addPoint, RateCounter } from './series.ts';
import { countChat, Helix, loginOf, TwitchError, type Fetch } from './twitch.ts';
import type { ObsData, PlatformData } from './types.ts';
import { channelRefOf, YouTube, YouTubeError, type VideoState } from './youtube.ts';

export const OBS = 'streaming/obs';
export const TWITCH = 'streaming/twitch';
export const YOUTUBE = 'streaming/youtube';
export const SOURCES = [OBS, TWITCH, YOUTUBE];

const MIN = 60_000;

// ---------- OBS ----------

export const obsOptions = t.object({
  url: t.string({
    risk: 'network',
    placeholder: 'ws://127.0.0.1:4455',
    label: L('Address', 'Dirección', 'Adresse', '地址', '位址'),
    help: L(
      'Empty: OBS on this machine (ws://127.0.0.1:4455). For OBS on another computer, its address and port: ws://192.168.1.20:4455. In OBS, turn the server on in Tools → WebSocket Server Settings.',
      'Vacío: OBS en este equipo (ws://127.0.0.1:4455). Para OBS en otro ordenador, su dirección y puerto: ws://192.168.1.20:4455. En OBS, activa el servidor en Herramientas → Ajustes del servidor WebSocket.',
      'Leer: OBS auf diesem Rechner (ws://127.0.0.1:4455). Für OBS auf einem anderen Computer seine Adresse und sein Port: ws://192.168.1.20:4455. In OBS den Server unter Werkzeuge → WebSocket-Servereinstellungen einschalten.',
      '留空：本机上的 OBS（ws://127.0.0.1:4455）。若 OBS 在另一台电脑上，填写其地址和端口：ws://192.168.1.20:4455。在 OBS 的“工具 → WebSocket 服务器设置”中开启服务器。',
      '留空：本機上的 OBS（ws://127.0.0.1:4455）。若 OBS 在另一台電腦上，填寫其位址和連接埠：ws://192.168.1.20:4455。在 OBS 的「工具 → WebSocket 伺服器設定」中開啟伺服器。',
    ),
  }),
  password: t.string({
    secret: true,
    label: L('Server password', 'Contraseña del servidor', 'Server-Passwort', '服务器密码', '伺服器密碼'),
    help: L(
      'OBS → Tools → WebSocket Server Settings → Show Connect Info. Empty if authentication is off there.',
      'OBS → Herramientas → Ajustes del servidor WebSocket → Mostrar información de conexión. Vacía si ahí está desactivada la autenticación.',
      'OBS → Werkzeuge → WebSocket-Servereinstellungen → Verbindungsinformationen anzeigen. Leer, wenn die Authentifizierung dort aus ist.',
      'OBS → 工具 → WebSocket 服务器设置 → 显示连接信息。若那里关闭了身份验证则留空。',
      'OBS → 工具 → WebSocket 伺服器設定 → 顯示連線資訊。若那裡關閉了身分驗證則留空。',
    ),
  }),
  droppedWarn: t.integer({
    default: 10,
    min: 0,
    max: 100,
    unit: '%',
    label: L('Amber alert when dropping frames from', 'Aviso ámbar si se pierden fotogramas desde', 'Gelber Hinweis bei verlorenen Frames ab', '丢帧琥珀色提醒起点', '掉格琥珀色提醒起點'),
    help: L(
      'A full-screen alert, once a stream, when more than this share of frames was dropped over the last minute (the network can\'t keep up). 0: never.',
      'Un aviso a pantalla completa, una vez por directo, cuando en el último minuto se pierde más que este porcentaje de fotogramas (la red no da abasto). 0: nunca.',
      'Ein Vollbild-Hinweis, einmal pro Stream, wenn in der letzten Minute mehr als dieser Anteil der Frames verloren ging (das Netz kommt nicht hinterher). 0: nie.',
      '当最近一分钟内丢帧比例超过此值（网络跟不上）时，全屏提醒，每次直播一次。0：从不。',
      '當最近一分鐘內掉格比例超過此值（網路跟不上）時，全螢幕提醒，每次直播一次。0：從不。',
    ),
  }),
  droppedAlert: t.integer({
    default: 25,
    min: 0,
    max: 100,
    unit: '%',
    label: L('Red alert when dropping frames from', 'Aviso rojo si se pierden fotogramas desde', 'Roter Hinweis bei verlorenen Frames ab', '丢帧红色提醒起点', '掉格紅色提醒起點'),
    help: L('The same, in red: the stream is barely watchable. 0: never.', 'Lo mismo, en rojo: el directo apenas se puede ver. 0: nunca.', 'Dasselbe in Rot: der Stream ist kaum noch anzusehen. 0: nie.', '同上，红色：直播几乎无法观看。0：从不。', '同上，紅色：直播幾乎無法觀看。0：從不。'),
  }),
});
export type ObsOptions = Infer<typeof obsOptions>;

/** How long an alert about something that already happened stays up. */
const AFTER_MS = 10 * MIN;

/** What needs the streamer, from OBS: the stream reconnecting or dropped, OBS gone while on air, frames being dropped. */
export function obsAlerts(d: ObsData | undefined, o: Pick<ObsOptions, 'droppedWarn' | 'droppedAlert'>, now: number): Alert[] {
  if (!d || d.demo) return [];
  const out: Alert[] = [];
  const source = L('OBS', 'OBS', 'OBS', 'OBS', 'OBS');
  if (d.stream.active && d.stream.reconnecting) {
    out.push({ id: `reconnecting-${d.stream.since ?? 0}`, level: 'warn', icon: 'wifi-off', source, title: L('Stream reconnecting', 'El directo se está reconectando', 'Stream verbindet sich neu', '直播正在重新连接', '直播正在重新連線'), text: L('OBS lost the connection to the platform', 'OBS perdió la conexión con la plataforma', 'OBS hat die Verbindung zur Plattform verloren', 'OBS 与平台的连接中断', 'OBS 與平台的連線中斷') });
  }
  if (d.dropped !== undefined && now - d.dropped < AFTER_MS) {
    out.push({ id: `dropped-${d.dropped}`, level: 'critical', icon: 'circle-x', source, expiresAt: d.dropped + AFTER_MS, title: L('The stream dropped', 'Se ha caído el directo', 'Der Stream ist abgebrochen', '直播已中断', '直播已中斷'), text: L('It stopped while reconnecting', 'Se detuvo mientras se reconectaba', 'Er hat beim Neuverbinden aufgehört', '在重新连接时停止了', '在重新連線時停止了') });
  }
  if (d.lost !== undefined && now - d.lost < AFTER_MS) {
    out.push({ id: `lost-${d.lost}`, level: 'warn', icon: 'triangle-alert', source, expiresAt: d.lost + AFTER_MS, title: L('OBS stopped answering', 'OBS ha dejado de responder', 'OBS antwortet nicht mehr', 'OBS 没有响应', 'OBS 沒有回應'), text: L('While it was on air', 'Mientras estaba en el aire', 'Während es auf Sendung war', '当时正在直播或录制', '當時正在直播或錄製') });
  }
  const pct = d.stream.droppedPct;
  const red = o.droppedAlert > 0 && pct !== undefined && pct >= o.droppedAlert;
  const amber = o.droppedWarn > 0 && pct !== undefined && pct >= o.droppedWarn;
  if (d.stream.active && pct !== undefined && (red || amber)) {
    // The higher of the two only; each with its own id, so a red one shows even after the amber one was seen.
    out.push({ id: `frames-${red ? 'alert' : 'warn'}-${d.stream.since ?? 0}`, level: red ? 'critical' : 'warn', icon: 'activity', source, title: L('Dropping frames', 'Se pierden fotogramas', 'Frames gehen verloren', '正在丢帧', '正在掉格'), text: { en: `${Math.round(pct)} % in the last minute`, es: `${Math.round(pct)} % en el último minuto`, de: `${Math.round(pct)} % in der letzten Minute`, 'zh-Hans': `最近一分钟 ${Math.round(pct)}%`, 'zh-Hant': `最近一分鐘 ${Math.round(pct)}%` } });
  }
  return out;
}

export function obsSource(deps: { ws?: WsFactory; timers?: Timers } = {}) {
  return defineSource({
    id: 'obs',
    name: L('OBS Studio', 'OBS Studio', 'OBS Studio', 'OBS Studio', 'OBS Studio'),
    description: L(
      'OBS over its built-in WebSocket server (OBS 28 and later): streaming, recording and since when, the scene on air, and how it is doing (bitrate, dropped frames, fps, CPU). OBS closed is fine: it waits for it.',
      'OBS por su servidor WebSocket integrado (OBS 28 y posteriores): si emite o graba y desde cuándo, la escena en el aire y cómo va (tasa de bits, fotogramas perdidos, fps, CPU). Con OBS cerrado no pasa nada: lo espera.',
      'OBS über seinen eingebauten WebSocket-Server (OBS 28 und neuer): ob es streamt oder aufnimmt und seit wann, die Szene auf Sendung und wie es läuft (Bitrate, verlorene Frames, fps, CPU). Ist OBS geschlossen, wartet es einfach.',
      '通过 OBS 内置的 WebSocket 服务器（OBS 28 及以上）：是否在直播或录制、从何时开始、当前播出的场景，以及运行状况（码率、丢帧、帧率、CPU）。OBS 关着也没关系：它会等待。',
      '透過 OBS 內建的 WebSocket 伺服器（OBS 28 及以上）：是否在直播或錄製、從何時開始、目前播出的場景，以及運作狀況（位元率、掉格、影格率、CPU）。OBS 關著也沒關係：它會等待。',
    ),
    options: obsOptions,
    profiles: true,
    background: true,
    watch: (ctx, emit) => connectObs({ url: ctx.options.url, password: ctx.options.password }, emit, { ...deps, log: (m) => ctx.log(m) }),
    alerts: ({ data, options, now }) => obsAlerts(data as ObsData | undefined, options, now),
    demo: ({ now }) => demoObs(now),
  });
}

// ---------- Twitch ----------

export const twitchOptions = t.object({
  channel: t.string({
    placeholder: 'your_channel',
    label: L('Channel', 'Canal', 'Kanal', '频道', '頻道'),
    help: L('Its name, or its address (twitch.tv/…).', 'Su nombre, o su dirección (twitch.tv/…).', 'Sein Name oder seine Adresse (twitch.tv/…).', '频道名称或地址（twitch.tv/…）。', '頻道名稱或位址（twitch.tv/…）。'),
  }),
  clientId: t.string({
    label: L('Client ID', 'Client ID', 'Client-ID', '客户端 ID', '用戶端 ID'),
    help: L(
      'Of an application of yours at dev.twitch.tv/console → Register Your Application (any name; OAuth redirect http://localhost; category Other; Confidential). Without it, only the chat is counted.',
      'De una aplicación tuya en dev.twitch.tv/console → Register Your Application (cualquier nombre; redirección OAuth http://localhost; categoría Other; Confidential). Sin ella solo se cuenta el chat.',
      'Einer eigenen Anwendung unter dev.twitch.tv/console → Register Your Application (beliebiger Name; OAuth-Weiterleitung http://localhost; Kategorie Other; Confidential). Ohne sie wird nur der Chat gezählt.',
      '你在 dev.twitch.tv/console 上注册的应用（Register Your Application：任意名称；OAuth 重定向 http://localhost；类别 Other；Confidential）。不填则只统计聊天。',
      '你在 dev.twitch.tv/console 上註冊的應用程式（Register Your Application：任意名稱；OAuth 重新導向 http://localhost；類別 Other；Confidential）。不填則只統計聊天。',
    ),
  }),
  clientSecret: t.string({
    secret: true,
    label: L('Client secret', 'Client secret', 'Client-Secret', '客户端密钥', '用戶端密碼'),
    help: L('The same application\'s secret (New Secret). It never leaves this machine but to Twitch.', 'El secreto de esa aplicación (New Secret). Solo sale de este equipo hacia Twitch.', 'Das Secret derselben Anwendung (New Secret). Es verlässt diesen Rechner nur in Richtung Twitch.', '同一应用的密钥（New Secret）。它只会发送给 Twitch。', '同一應用程式的密碼（New Secret）。它只會傳給 Twitch。'),
  }),
  countChat: t.boolean({
    default: true,
    label: L('Count chat messages', 'Contar los mensajes del chat', 'Chatnachrichten zählen', '统计聊天消息', '統計聊天訊息'),
    help: L(
      'Messages a minute, read anonymously while the channel is live. What they say is never kept nor shown.',
      'Mensajes por minuto, leídos de forma anónima mientras el canal está en directo. Lo que dicen nunca se guarda ni se muestra.',
      'Nachrichten pro Minute, anonym gelesen, solange der Kanal live ist. Was darin steht, wird nie gespeichert oder angezeigt.',
      '频道直播时匿名读取的每分钟消息数。消息内容从不保存，也不显示。',
      '頻道直播時匿名讀取的每分鐘訊息數。訊息內容從不儲存，也不顯示。',
    ),
  }),
});
export type TwitchOptions = Infer<typeof twitchOptions>;

export const TWITCH_LIVE_MS = 30_000;
export const TWITCH_IDLE_MS = 60_000;
/** While the chat is counted, the count is handed on this often. */
export const CHAT_TICK_MS = 10_000;

const offAir = { live: false, recording: false, onAir: false } as const;

export function twitchSource(deps: { fetch?: Fetch; ws?: WsFactory; timers?: Timers; idBase?: string; helixBase?: string; chatUrl?: string } = {}) {
  return defineSource({
    id: 'twitch',
    name: L('Twitch', 'Twitch', 'Twitch', 'Twitch', 'Twitch'),
    description: L(
      'A Twitch channel: live or not, its title, category and viewers (with an application of yours), and how busy its chat is, counted anonymously.',
      'Un canal de Twitch: si está en directo, su título, categoría y espectadores (con una aplicación tuya), y el ritmo de su chat, contado de forma anónima.',
      'Ein Twitch-Kanal: ob er live ist, Titel, Kategorie und Zuschauer (mit einer eigenen Anwendung), und wie viel im Chat los ist, anonym gezählt.',
      '一个 Twitch 频道：是否在直播、标题、分类和观众数（需要你自己的应用），以及匿名统计的聊天活跃度。',
      '一個 Twitch 頻道：是否在直播、標題、分類和觀眾數（需要你自己的應用程式），以及匿名統計的聊天活躍度。',
    ),
    options: twitchOptions,
    profiles: true,
    watch: (ctx, emit) => {
      const timers = deps.timers ?? { setTimeout: (fn: () => void, ms: number) => setTimeout(fn, ms).unref(), clearTimeout: (h: unknown) => clearTimeout(h as ReturnType<typeof setTimeout>), now: () => Date.now() };
      const o = ctx.options;
      const login = loginOf(o.channel);
      if (!login) {
        emit({ source: 'twitch', state: 'unconfigured', api: false, viewersHistory: [], ...offAir } satisfies PlatformData);
        return () => {};
      }
      const api = !!(o.clientId.trim() && o.clientSecret.trim());
      const helix = api ? new Helix({ clientId: o.clientId.trim(), clientSecret: o.clientSecret.trim(), ...(deps.fetch ? { fetch: deps.fetch } : {}), ...(deps.idBase ? { idBase: deps.idBase } : {}), ...(deps.helixBase ? { helixBase: deps.helixBase } : {}), now: timers.now }) : null;
      const counter = new RateCounter();
      let stopped = false;
      let pollTimer: unknown = null;
      let tickTimer: unknown = null;
      let stopChat: (() => void) | null = null;
      let data: PlatformData = { source: 'twitch', state: api ? 'connecting' : 'ok', channel: login, api, viewersHistory: [], ...offAir };
      const abort = new AbortController();

      const send = () => {
        if (stopped) return;
        const chat = stopChat ? counter.read(timers.now()) : undefined;
        emit({ ...data, ...(chat ? { chat } : {}) });
      };
      const tick = () => {
        tickTimer = null;
        send();
        if (stopChat && !stopped) tickTimer = timers.setTimeout(tick, CHAT_TICK_MS);
      };
      /** The chat is counted while the channel is live (always, without the API: then live is unknown). */
      const chatWanted = () => o.countChat && (data.live || !api);
      const syncChat = () => {
        if (chatWanted() && !stopChat) {
          counter.reset();
          stopChat = countChat({ channel: login, ...(deps.chatUrl ? { url: deps.chatUrl } : {}) }, counter, { ...(deps.ws ? { ws: deps.ws } : {}), timers });
          if (!tickTimer) tickTimer = timers.setTimeout(tick, CHAT_TICK_MS);
        } else if (!chatWanted() && stopChat) {
          stopChat();
          stopChat = null;
        }
      };

      const poll = async () => {
        pollTimer = null;
        if (!helix) {
          syncChat();
          send();
          return;
        }
        try {
          const s = await helix.stream(login, abort.signal);
          const now = timers.now();
          // A new stream starts its own history.
          const fresh = s.live && s.since !== undefined && s.since !== data.since;
          const viewersHistory = s.live && s.viewers !== undefined ? addPoint(fresh ? [] : data.viewersHistory, now, s.viewers) : data.viewersHistory;
          data = {
            source: 'twitch',
            state: 'ok',
            channel: login,
            api: true,
            ...(s.name ? { name: s.name } : {}),
            live: s.live,
            recording: false,
            onAir: s.live,
            ...(s.live ? { ...(s.title ? { title: s.title } : {}), ...(s.game ? { game: s.game } : {}), ...(s.viewers !== undefined ? { viewers: s.viewers } : {}), ...(s.since !== undefined ? { since: s.since } : {}) } : {}),
            viewersHistory,
          };
        } catch (err) {
          if (abort.signal.aborted) return;
          const e = err as TwitchError;
          // Refused keys and a missing channel are said; a network hiccup keeps what was there.
          if (e instanceof TwitchError && (e.message === 'keys' || e.message === 'no-channel')) data = { ...data, state: e.message === 'keys' ? 'auth' : 'error', error: e.message, ...offAir };
          else data = { ...data, ...(data.state === 'connecting' ? { state: 'offline' as const } : {}), error: e instanceof Error ? e.message : String(e) };
        }
        syncChat();
        send();
        if (!stopped) pollTimer = timers.setTimeout(() => void poll(), data.live ? TWITCH_LIVE_MS : TWITCH_IDLE_MS);
      };

      send();
      void poll();
      return () => {
        stopped = true;
        abort.abort();
        if (pollTimer) timers.clearTimeout(pollTimer);
        if (tickTimer) timers.clearTimeout(tickTimer);
        stopChat?.();
        stopChat = null;
      };
    },
    demo: ({ now }) => demoTwitch(now),
  });
}

// ---------- YouTube ----------

export const youtubeOptions = t.object({
  channel: t.string({
    placeholder: '@your_channel',
    label: L('Channel', 'Canal', 'Kanal', '频道', '頻道'),
    help: L(
      'Its @handle, its id (UC…) or its address. A handle needs the API key to be found.',
      'Su @identificador, su id (UC…) o su dirección. Un @identificador necesita la clave de la API para encontrarlo.',
      'Sein @Handle, seine ID (UC…) oder seine Adresse. Ein Handle braucht den API-Schlüssel, um gefunden zu werden.',
      '频道的 @标识名、ID（UC…）或地址。@标识名需要 API 密钥才能查到。',
      '頻道的 @帳號代碼、ID（UC…）或位址。@帳號代碼需要 API 金鑰才能查到。',
    ),
  }),
  apiKey: t.string({
    secret: true,
    label: L('API key', 'Clave de la API', 'API-Schlüssel', 'API 密钥', 'API 金鑰'),
    help: L(
      'A YouTube Data API v3 key from console.cloud.google.com (APIs & Services → Credentials; restrict it to that API). Without it Kiosko can\'t tell whether the channel is live. About 1,600 of the 10,000 daily units.',
      'Una clave de YouTube Data API v3 de console.cloud.google.com (APIs y servicios → Credenciales; restríngela a esa API). Sin ella Kiosko no sabe si el canal está en directo. Unas 1600 de las 10 000 unidades diarias.',
      'Ein Schlüssel für die YouTube Data API v3 von console.cloud.google.com (APIs & Dienste → Anmeldedaten; auf diese API beschränken). Ohne ihn weiß Kiosko nicht, ob der Kanal live ist. Etwa 1600 der 10 000 Einheiten pro Tag.',
      '来自 console.cloud.google.com 的 YouTube Data API v3 密钥（API 和服务 → 凭据；限制为该 API）。没有它 Kiosko 无法判断频道是否在直播。每天约用 10000 个配额单位中的 1600 个。',
      '來自 console.cloud.google.com 的 YouTube Data API v3 金鑰（API 和服務 → 憑證；限制為該 API）。沒有它 Kiosko 無法判斷頻道是否在直播。每天約用 10000 個配額單位中的 1600 個。',
    ),
  }),
});
export type YouTubeOptions = Infer<typeof youtubeOptions>;

/** What a YouTube profile keeps between reads. */
interface YtKept {
  channelId?: string;
  name?: string;
  subscribers?: number;
  subscribersAt?: number;
  viewersHistory: [number, number][];
  liveId?: string;
  since?: number;
}
const ytKept = new Map<string, YtKept>();
export const SUBSCRIBERS_MS = 15 * MIN;

export function forgetYouTube(): void {
  ytKept.clear();
}

export async function readYouTube(ctx: { options: YouTubeOptions; now: number; signal?: AbortSignal; profile?: string | undefined }, deps: { fetch?: Fetch; feedBase?: string; apiBase?: string } = {}): Promise<PlatformData> {
  const o = ctx.options;
  const ref = channelRefOf(o.channel);
  const key = o.apiKey.trim();
  const base = { source: 'youtube' as const, channel: o.channel.trim(), api: !!key, ...offAir };
  if (!ref) return { ...base, state: 'unconfigured', viewersHistory: [] };
  const keptKey = `${ctx.profile ?? ''}|${o.channel.trim()}|${key ? 'k' : ''}`;
  let k = ytKept.get(keptKey);
  if (!k) ytKept.set(keptKey, (k = { viewersHistory: [] }));
  const yt = new YouTube({ apiKey: key, ...deps });
  const signal = ctx.signal;
  try {
    if (!k.channelId) {
      if ('id' in ref) k.channelId = ref.id;
      else if (key) k.channelId = await yt.channelIdOfHandle(ref.handle, signal);
      else return { ...base, state: 'auth', error: 'handle-needs-key', viewersHistory: [] };
    }
    const feed = await yt.feed(k.channelId, signal);
    k.name ??= feed.name;
    if (!key) return { ...base, state: 'ok', ...(k.name ? { name: k.name } : {}), viewersHistory: [] };

    if (k.subscribersAt === undefined || ctx.now - k.subscribersAt >= SUBSCRIBERS_MS) {
      const c = await yt.channel(k.channelId, signal);
      if (c.name) k.name = c.name;
      k.subscribers = c.subscribers;
      k.subscribersAt = ctx.now;
    }
    // The newest few, and the one that was live last time (it may have slipped down the feed).
    const ids = [...new Set([...feed.entries.slice(0, 5).map((e) => e.videoId), ...(k.liveId ? [k.liveId] : [])])];
    const videos = await yt.videos(ids, signal);
    const live = videos.find((v) => v.broadcast === 'live');
    const upcoming = videos
      .filter((v): v is VideoState & { scheduled: number } => v.broadcast === 'upcoming' && v.scheduled !== undefined && v.scheduled > ctx.now - 30 * MIN)
      .sort((a, b) => a.scheduled - b.scheduled)[0];
    if (live && live.id !== k.liveId) k.viewersHistory = [];
    k.liveId = live?.id;
    if (live?.viewers !== undefined) k.viewersHistory = addPoint(k.viewersHistory, ctx.now, live.viewers);
    return {
      ...base,
      state: 'ok',
      ...(k.name ? { name: k.name } : {}),
      live: !!live,
      onAir: !!live,
      ...(live ? { title: live.title, ...(live.since !== undefined ? { since: live.since } : {}), ...(live.viewers !== undefined ? { viewers: live.viewers } : {}) } : {}),
      viewersHistory: k.viewersHistory,
      ...(k.subscribers !== undefined ? { subscribers: k.subscribers } : {}),
      ...(!live && upcoming ? { upcoming: { title: upcoming.title, at: upcoming.scheduled } } : {}),
    };
  } catch (err) {
    // A refused key, the quota spent or no such channel are said on the panel; the rest is a failed read (the last data stays).
    if (err instanceof YouTubeError && ['keys', 'quota', 'no-channel'].includes(err.message)) {
      return { ...base, state: err.message === 'no-channel' ? 'error' : 'auth', error: err.message, ...(k.name ? { name: k.name } : {}), viewersHistory: k.viewersHistory };
    }
    throw err;
  }
}

export function youtubeSource(deps: { fetch?: Fetch; feedBase?: string; apiBase?: string } = {}) {
  return defineSource({
    id: 'youtube',
    name: L('YouTube Live', 'YouTube en directo', 'YouTube Live', 'YouTube 直播', 'YouTube 直播'),
    description: L(
      'A YouTube channel: live or not, since when and how many are watching, a stream scheduled, and its subscribers. Its public feed, and a Data API key of yours.',
      'Un canal de YouTube: si está en directo, desde cuándo y cuántos lo ven, un directo programado y sus suscriptores. Su feed público y una clave tuya de la Data API.',
      'Ein YouTube-Kanal: ob er live ist, seit wann und wie viele zuschauen, ein geplanter Stream und seine Abonnenten. Sein öffentlicher Feed und ein eigener Data-API-Schlüssel.',
      '一个 YouTube 频道：是否在直播、从何时开始、多少人在看、预定的直播以及订阅人数。使用其公开 feed 和你自己的 Data API 密钥。',
      '一個 YouTube 頻道：是否在直播、從何時開始、多少人在看、預定的直播以及訂閱人數。使用其公開 feed 和你自己的 Data API 金鑰。',
    ),
    options: youtubeOptions,
    profiles: true,
    intervalMs: MIN,
    minIntervalMs: 30_000,
    timeoutMs: 20_000,
    read: (ctx) => readYouTube(ctx, deps),
    demo: ({ now }) => demoYouTube(now),
  });
}

export type { ObsData, PlatformData };
