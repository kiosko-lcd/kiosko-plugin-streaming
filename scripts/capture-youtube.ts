/**
 * YouTube's public feed of a channel, for real (no key, no quota): fetched,
 * parsed by the plugin and kept, trimmed to five entries, as
 * src/fixtures/youtube/feed.xml. The Data API's answers in the same folder
 * are written by hand in its documented shape: there is no key here.
 *
 *   node --conditions=source scripts/capture-youtube.ts [channel id]
 */
import { writeFileSync } from 'node:fs';
import { parseFeed, YouTube } from '../src/youtube.ts';

// NASA's channel: public, busy, and it streams live often.
const id = process.argv[2] ?? 'UCLA_DiR1FfKNvjuUpBHmylQ';
const res = await fetch(`https://www.youtube.com/feeds/videos.xml?channel_id=${id}`);
const xml = await res.text();
const parsed = parseFeed(xml);
console.log(`${res.status}: ${parsed.name}, ${parsed.entries.length} entries; newest ${new Date(parsed.entries[0]!.published).toISOString()} "${parsed.entries[0]!.title}"`);
if (!parsed.entries.length || !parsed.entries.every((e) => /^[\w-]{11}$/.test(e.videoId) && e.published > 0)) process.exit(1);
// Five entries are enough for the tests; the head (the channel's name and links) stays as it is.
const [head, ...entries] = xml.split('<entry>');
const trimmed = `${head}${entries.slice(0, 5).map((e, i, all) => `<entry>${i === all.length - 1 ? e.replace(/<\/feed>[\s\S]*$/, '') : e}`).join('')}</feed>\n`;
writeFileSync(new URL('../src/fixtures/youtube/feed.xml', import.meta.url), trimmed);
console.log('src/fixtures/youtube/feed.xml');
// And the client's own fetch of it, the same.
const again = await new YouTube({ apiKey: '' }).feed(id);
console.log(`the plugin's client: ${again.entries.length} entries, "${again.name}"`);
