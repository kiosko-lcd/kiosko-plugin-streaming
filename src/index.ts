/**
 * Streaming: for whoever streams or records, what the camera doesn't show.
 * OBS (over its built-in WebSocket server), a Twitch channel and a YouTube
 * channel as sources, an "on air" light readable from across the room, and
 * the stream's numbers. Only figures: nothing written in a chat is shown.
 *
 * Each source says `live`, `recording` and `onAir` at its top level, so a
 * page can come up by itself while you are on air (see the README).
 */
import { definePlugin } from '@kiosko/sdk';
import { L, LANGUAGES } from './i18n.ts';
import { onair } from './onair.ts';
import { obsSource, twitchSource, youtubeSource } from './sources.ts';
import { stats } from './stats.ts';

export const VERSION = '0.1.0';

export { onair } from './onair.ts';
export { stats } from './stats.ts';
export { obsSource, twitchSource, youtubeSource } from './sources.ts';

export default definePlugin({
  id: 'streaming',
  name: L('Streaming', 'En directo', 'Streaming', '直播', '直播'),
  version: VERSION,
  description: L(
    'For whoever streams or records, what the camera doesn\'t show: a big red LIVE or REC readable from across the room, the time on air and the scene, viewers on Twitch and YouTube, how busy the chat is, and how OBS is doing (bitrate, dropped frames, fps, CPU), with an alert when the stream drops. OBS over its built-in WebSocket server, Twitch and YouTube with keys of yours. Only figures: never anything written in a chat.',
    'Para quien emite o graba, lo que no se ve desde la cámara: un gran EN DIRECTO o GRABANDO en rojo, legible desde el otro lado de la habitación, el tiempo en el aire y la escena, los espectadores en Twitch y YouTube, el ritmo del chat y cómo va OBS (tasa de bits, fotogramas perdidos, fps, CPU), con un aviso si se cae el directo. OBS por su servidor WebSocket integrado; Twitch y YouTube con claves tuyas. Solo cifras: nunca nada de lo escrito en un chat.',
    'Für alle, die streamen oder aufnehmen, was die Kamera nicht zeigt: ein großes rotes LIVE oder AUFNAHME, quer durch den Raum lesbar, die Zeit auf Sendung und die Szene, Zuschauer auf Twitch und YouTube, wie viel im Chat los ist und wie es OBS geht (Bitrate, verlorene Frames, fps, CPU), mit einem Hinweis, wenn der Stream abbricht. OBS über seinen eingebauten WebSocket-Server, Twitch und YouTube mit eigenen Schlüsseln. Nur Zahlen: nie etwas, das in einem Chat geschrieben wurde.',
    '给直播或录制的人看摄像头之外的信息：一个从房间另一头也能看清的红色“直播中”或“录制中”、已播时长和场景、Twitch 和 YouTube 的观众数、聊天节奏，以及 OBS 运行状况（码率、丢帧、帧率、CPU），直播中断时会提醒。OBS 通过其内置的 WebSocket 服务器连接，Twitch 和 YouTube 使用你自己的密钥。只显示数字，从不显示聊天内容。',
    '給直播或錄製的人看攝影機之外的資訊：一個從房間另一頭也看得清楚的紅色「直播中」或「錄製中」、已播時長和場景、Twitch 和 YouTube 的觀眾數、聊天節奏，以及 OBS 運作狀況（位元率、掉格、影格率、CPU），直播中斷時會提醒。OBS 透過其內建的 WebSocket 伺服器連線，Twitch 和 YouTube 使用你自己的金鑰。只顯示數字，從不顯示聊天內容。',
  ),
  author: 'Loksly',
  license: 'MIT',
  homepage: 'https://github.com/kiosko-lcd/kiosko-plugin-streaming#readme',
  repository: 'https://github.com/kiosko-lcd/kiosko-plugin-streaming',
  icon: 'radio',
  sdk: '^0.2.0',
  platforms: ['linux', 'darwin', 'win32'],
  languages: LANGUAGES,
  permissions: {
    // OBS where the user says (this machine by default, or another on the network); Twitch's and YouTube's own hosts.
    network: ['user', 'lan', 'id.twitch.tv', 'api.twitch.tv', 'irc-ws.chat.twitch.tv', 'www.youtube.com', 'www.googleapis.com'],
  },
  resources: { memoryMb: 30, cpu: 'low' },
  widgets: [onair, stats],
  sources: [obsSource(), twitchSource(), youtubeSource()],
  templates: [
    {
      id: 'live',
      name: L('On air', 'En el aire', 'Auf Sendung', '直播中', '直播中'),
      icon: 'radio',
      wide: [
        { x: 0, y: 0, w: 0.4, h: 1, widgets: ['onair'], chrome: 'bare' },
        { x: 0.4, y: 0, w: 0.6, h: 1, widgets: ['stats'] },
      ],
      square: [
        { x: 0, y: 0, w: 1, h: 0.42, widgets: ['onair'], chrome: 'bare' },
        { x: 0, y: 0.42, w: 1, h: 0.58, widgets: ['stats'] },
      ],
      tall: [
        { x: 0, y: 0, w: 1, h: 0.35, widgets: ['onair'], chrome: 'bare' },
        { x: 0, y: 0.35, w: 1, h: 0.65, widgets: ['stats'] },
      ],
    },
  ],
});
