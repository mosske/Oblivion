
import { Innertube } from 'youtubei.js';

const yt = await Innertube.create({ retrieve_player: false });

// 1. Find a public playlist via search
const search = await yt.music.search('daft punk discovery', { type: 'playlist' });
let plId = null;
for (const section of search.sections || []) {
  for (const item of section.content || []) {
    const pid = item.endpoint?.payload?.browseEndpoint?.browseId || item.navigationEndpoint?.browseEndpoint?.browseId;
    if (pid && pid.startsWith('VL')) { plId = pid; break; }
  }
  if (plId) break;
}
console.log('plId candidate:', plId);
if (!plId) {
  const s0 = search.sections?.[0];
  console.log('first item type:', s0?.content?.[0]?.constructor?.name);
  console.log(JSON.stringify(s0?.content?.[0], (k,v) => typeof v === 'function' ? '[fn]' : v).slice(0, 1200));
  process.exit(0);
}

// 2. ytmusic route
const pl = await yt.music.getPlaylist(plId.replace(/^VL/, ''));
console.log('=== ytmusic Playlist ===');
console.log('header:', pl.header?.constructor?.name);
console.log('items:', pl.items?.length, 'has_cont:', pl.has_continuation);
const it = pl.items?.find(i => i.id);
if (it) {
  console.log('id:', it.id);
  console.log('title:', it.title);
  console.log('artists:', JSON.stringify(it.artists));
  console.log('duration:', JSON.stringify(it.duration));
  console.log('album:', JSON.stringify(it.album));
  console.log('thumb:', it.thumbnail?.url);
  console.log('item_type:', it.item_type);
}
console.log('=== done ===');
