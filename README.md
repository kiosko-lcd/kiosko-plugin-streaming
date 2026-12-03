# kiosko-plugin-streaming

For whoever streams or records, what the camera doesn't show: a big red **LIVE** or **REC** readable from across the room, the time on air and the scene, viewers on Twitch and YouTube, how busy the chat is, and how OBS is doing (bitrate, dropped frames, fps, CPU), with an alert when the stream drops. OBS over its built-in WebSocket server; Twitch and YouTube with keys of yours. Only figures: nothing anyone writes in a chat is ever shown.

A plugin for [Kiosko](https://github.com/kiosko-lcd/kiosko), the widget mosaic for small USB LCD panels.

![On air](docs/onair-bar.png)

![Stream numbers](docs/stats-bar.png)

## Install

In Kiosko, **Plugins → Install from npm** → `kiosko-plugin-streaming`, then restart Kiosko. Or from a terminal:

```sh
npm install --prefix ~/.config/kiosko/plugins kiosko-plugin-streaming
```

(macOS: `~/Library/Application Support/Kiosko/plugins`, Windows: `%APPDATA%\Kiosko\plugins`.)

## Requirements

Any of the three, or all of them:

- **OBS Studio 28 or later** (its WebSocket server is built in): in OBS, **Tools → WebSocket Server Settings → Enable WebSocket server**, and *Show Connect Info* for the password. OBS on this machine needs nothing else; on another one, its address and port.
- **Twitch**: the channel's name. For live, title, category and viewers, an application of yours at [dev.twitch.tv/console](https://dev.twitch.tv/console) → *Register Your Application* (any name, OAuth redirect `http://localhost`, category *Other*, *Confidential*): its **Client ID** and a **Client Secret**. No login of yours is asked for. Without them, only the chat is counted.
- **YouTube**: the channel (`@handle`, `UC…` or its address) and a **YouTube Data API v3 key** from [console.cloud.google.com](https://console.cloud.google.com) (*APIs & Services → Credentials → Create credentials → API key*; restrict it to the YouTube Data API v3). Without a key Kiosko can't tell whether the channel is live.

## What it does on your machine

- **Internet**: `id.twitch.tv`, `api.twitch.tv` and `irc-ws.chat.twitch.tv` (Twitch), `www.youtube.com` and `www.googleapis.com` (YouTube), only for what you set up.
- **Your network**: OBS at the address you set (this machine, `ws://127.0.0.1:4455`, by default).
- No programs run, no files read but its own.

## Widgets

### On air light — `streaming/onair`

A big red **LIVE** while you stream (OBS streaming, or your channel live on Twitch or YouTube) or **REC** while you record, readable from across the room. Beside it on a long tile, under it on a square or tall one: the time on air counting up, the scene on air, the viewers on each platform, and **REC** too while you stream and record at once. Amber while the stream reconnects (**RECONNECTING**) or the recording is paused (**REC PAUSED**). Off air it is dark, idle and gives its turn to the tile's other widgets; on air it keeps its tile.

![On air](docs/onair.png) ![Recording](docs/onair-rec.png)

![Reconnecting](docs/onair-reconnecting.png)

![Square](docs/onair-square.png) ![Small](docs/onair-small.png) ![Tall](docs/onair-tall.png)

| Option | | Default |
|---|---|---|
| `from` | What *on air* means: `any` (OBS streaming or recording, or a channel live), `obs`, `twitch` or `youtube` | `any` |

### Stream numbers — `streaming/stats`

Viewers on Twitch and YouTube, together and apart, with the last two hours; messages a minute in the Twitch chat, with its history; and how OBS is doing: bitrate, frames dropped by the network over the last minute, fps, CPU, and frames the renderer or the encoder skipped, amber and red by your thresholds. Side by side on a long tile, one under another on a square one, the audience big with one line of the rest on a small one. Off air it gives its turn. While something is in the red, it keeps its tile.

![Stream numbers](docs/stats.png)

![Square](docs/stats-square.png) ![Small](docs/stats-small.png)

| Option | | Default |
|---|---|---|
| `showChat` | Messages a minute in the Twitch chat | `true` |
| `showHealth` | OBS's figures | `true` |
| `droppedWarn`, `droppedAlert` | Dropped (and skipped) frames over the last minute: amber, red from (%) | `1`, `5` |
| `cpuWarn`, `cpuAlert` | OBS's CPU: amber, red from (%) | `70`, `90` |

**Nothing written in a chat is shown, kept or logged.** The chat is joined anonymously (Twitch's `justinfan` read-only login) and each message is counted from its command and channel alone; only the times of the last minute's messages are kept, in memory, to count them.

## Data sources

Each one has **profiles** (Settings → Data sources → *Add profile*): two channels, or OBS on two machines; each widget picks one.

### OBS Studio — `streaming/obs`

A live connection to obs-websocket 5: OBS says when it starts or stops streaming or recording and when the scene changes, and is asked for its numbers every 2 seconds while on air, every 10 otherwise. **OBS closed is its usual state**: it is shown as off air and tried again quietly (2 s, 5 s, … then every 30 s), never as an error. A password OBS refuses waits 5 minutes before the next try.

| Option | | |
|---|---|---|
| `url` | Empty: OBS on this machine (`ws://127.0.0.1:4455`); else its address and port | network |
| `password` | OBS's WebSocket server password; empty if authentication is off there | secret |
| `droppedWarn`, `droppedAlert` | Full-screen alerts, amber and red, when more than this share of frames was dropped over the last minute; 0: never (%) | `10`, `25` |

### Twitch — `streaming/twitch`

The channel through Helix, Twitch's API, with an *app access token* (client credentials: your application's ID and secret; the token is kept in memory and asked again when it expires): whether it is live, its title, category, viewers and since when, every 30 seconds while live and every minute otherwise. And its chat, joined anonymously while the channel is live (always, without the API), counted.

| Option | | |
|---|---|---|
| `channel` | Its name, or `twitch.tv/…` | |
| `clientId`, `clientSecret` | Your application's | secret |
| `countChat` | Count the chat's messages a minute | `true` |

**Not read: followers and subscriptions.** Twitch gives them only to a token of a person (followers to the broadcaster or a moderator, with `moderator:read:followers`; subscriptions to the broadcaster, with `channel:read:subscriptions`), and this plugin asks for no login of yours. The mock of Twitch's own CLI answers an app token on the followers endpoint with *Missing required scope moderator:read:followers*. EventSub is not used either: over WebSocket it needs a user token too, and over webhooks a public HTTPS address of yours; Helix every 30 seconds says the same within half a minute.

### YouTube Live — `streaming/youtube`

Light on your key's quota (10,000 units a day): the channel's **public feed** (no key, no quota) says which videos are newest, and a live stream is one of them from the moment it is created; **`videos.list`** (1 unit) says which of the newest is live, since when and how many are watching, or which is scheduled; **`channels.list`** (1 unit, every 15 minutes) gives the subscribers, rounded by YouTube. Read every minute: about 1,550 units a day. `search.list` (100 units) is never used.

| Option | | |
|---|---|---|
| `channel` | `@handle` (found once with the key), `UC…` or the channel's address | |
| `apiKey` | Your YouTube Data API v3 key | secret |

**Not read: the live chat.** `liveChatMessages.list` needs your OAuth consent and costs 5 units a read.

## A page that comes up when you go live

Each source says `live`, `recording` and `onAir` (either of them) at the top of its data, so a page with a rule shows itself while you are on air, over the screen's turns, and gives way when you stop (see [Pages](https://github.com/kiosko-lcd/kiosko/blob/main/docs/pages.md)). In the editor, the page's **Show this page when…** → *A source's value* → `streaming/obs` · `onAir` · *is on*; in `config.json`:

```json
{
  "id": "live",
  "name": "On air",
  "showWhen": [{ "label": "on air", "priority": 9, "source": "streaming/obs", "path": "onAir" }],
  "tiles": [ … ]
}
```

`streaming/twitch` · `live` or `streaming/youtube` · `live` work the same, for a stream that isn't from this OBS. The plugin also brings a page template, **On air** (the light beside the numbers), under **New page**.

Tried in a Kiosko sandbox with a real OBS: the page came up within a second of OBS starting to record, and went back to the screen's turns 15 seconds after it stopped (Kiosko's margins against flicker).

## Alerts

Full screen, from the OBS source (also with no widget, if you turn on **Watch for alerts without a widget** for it in Settings → Data sources). Only what needs you while on air, each once:

| | |
|---|---|
| **Stream reconnecting** (amber) | OBS lost the connection to the platform and is trying again |
| **The stream dropped** (red) | It stopped while reconnecting: nobody stopped it. For 10 minutes |
| **OBS stopped answering** (amber) | OBS went away while streaming or recording, not closed by you (it crashed, the machine slept). For 10 minutes |
| **Dropping frames** (amber, red) | Over `droppedWarn` / `droppedAlert` of the frames in the last minute; once a stream each |

## Tested against

- **OBS Studio 30.0.2 with obs-websocket 5.3.4**, headless in Docker (a virtual display, a colour source, two scenes), streaming to a local MediaMTX: connected with its password, recording, paused and resumed, streaming for a while (bitrate, dropped frames, fps and CPU read), a scene change, the RTMP server taken away (*reconnecting* three times, then *stopped*: the stream dropped while the recording went on), a wrong password, no password, and OBS killed while on air (*lost*, then off air, quietly). The session is in `src/fixtures/obs/session.json` and `src/obs-replay.test.ts` replays it.
- **A Kiosko 0.2.23 sandbox** with the plugin linked (isolated in its own process) and that OBS: the context page above, both ways, and the widgets painted by Kiosko from the real data.
- **Twitch**: Helix against the official [Twitch CLI](https://github.com/twitchdev/twitch-cli)'s mock API (client credentials, users, streams; a channel that isn't there, a refused secret; followers refused to an app token), in Docker; its answers are in `src/fixtures/twitch`. The chat counter against **Twitch's real chat**, anonymously, on busy public channels for a minute (counts only; nothing kept). Not tried against the real Helix: there are no keys where it was made (its answers follow Twitch's documentation, as the mock's do).
- **YouTube**: the **real public feed** of a channel (NASA's), kept trimmed in `src/fixtures/youtube/feed.xml`. The Data API's answers in that folder are **written by hand** in its documented shape: there is no key where it was made.

```sh
scripts/e2e.sh obs up                # OBS on ws://127.0.0.1:4455 (password kiosko-e2e-only) and MediaMTX
node --conditions=source scripts/capture-obs.ts
scripts/e2e.sh obs down
scripts/e2e.sh twitch up             # prints the mock's client id and secret
TWITCH_CLIENT_ID=… TWITCH_CLIENT_SECRET=… node --conditions=source scripts/capture-twitch.ts
scripts/e2e.sh twitch down
node --conditions=source scripts/check-twitch-chat.ts 60     # the real chat, counted
node --conditions=source scripts/capture-youtube.ts         # the real feed
```

## Keys and passwords

OBS's password, Twitch's client secret and YouTube's key are kept in the sources' options (secret fields) and sent only where they belong: OBS's password never leaves the machine (only a hash of it with OBS's challenge does), Twitch's secret goes to `id.twitch.tv`, YouTube's key to `www.googleapis.com`. None is ever in the widgets' data, the logs or the messages on the panel.

## Development

```sh
npm install
npm test          # node:test
npm run check     # TypeScript
npm run build     # dist/index.js, what Kiosko loads
node --conditions=source scripts/screenshots.ts   # docs/*.png
```

To try it in a running Kiosko without publishing: `kiosko plugins link .` and restart Kiosko.

Working on Kiosko and its plugins together: clone them side by side
(`kiosko/` and `kiosko-plugins/kiosko-plugin-streaming/`) and run `npm install` in
`kiosko/`; its workspaces link every plugin found in `../kiosko-plugins`.

## License

MIT. OBS Studio, Twitch and YouTube are names of their owners; this plugin talks to their APIs and contains none of their code.
