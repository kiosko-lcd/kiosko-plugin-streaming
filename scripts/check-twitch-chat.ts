/**
 * The chat counter against Twitch's real chat: joins a few busy public
 * channels anonymously (a `justinfan` nick, no account), counts their
 * messages for a minute and prints the rate. Nothing a message says is
 * read past its command and channel, kept or printed.
 *
 *   node --conditions=source scripts/check-twitch-chat.ts [seconds] [channel …]
 */
import { RateCounter } from '../src/series.ts';
import { countChat } from '../src/twitch.ts';

const args = process.argv.slice(2);
const seconds = Number(args[0]) > 0 ? Number(args.shift()) : 60;
const channels = args.length ? args : ['ibai', 'kaicenat', 'xqc', 'caedrel', 'zackrawrr', 'auronplay'];
const counters = channels.map((channel) => {
  const counter = new RateCounter(seconds * 1000);
  let connected = false;
  const stop = countChat({ channel }, counter, { onState: (c) => (connected ||= c) });
  return { channel, counter, stop, connected: () => connected };
});
await new Promise((r) => setTimeout(r, seconds * 1000));
let total = 0;
for (const c of counters) {
  const { perMinute } = c.counter.read(Date.now());
  total += perMinute;
  console.log(`${c.channel.padEnd(12)} ${c.connected() ? 'joined' : 'not joined'}  ${perMinute} messages/min`);
  c.stop();
}
console.log(total > 0 ? 'counted messages on the real chat' : 'no messages counted (no channel live right now?)');
process.exit(total > 0 ? 0 : 1);
