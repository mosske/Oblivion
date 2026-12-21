
import { Innertube } from 'youtubei.js';
const yt = await Innertube.create({ retrieve_player: false });
const search = await yt.music.search('daft punk discovery');
const types = {};
for (const s of search.contents) types[s?.constructor?.name] = (types[s?.constructor?.name]||0)+1;
console.log('section types:', JSON.stringify(types));
// find playlist browseId anywhere in the tree (shallow scan of each section's contents)
let found = null;
const scan = (obj, depth) => {
  if (found || depth > 4 || !obj || typeof obj !== 'object') return;
  const be = obj.endpoint?.payload?.browseEndpoint?.browseId || obj.navigationEndpoint?.browseEndpoint?.browseId || obj.browseId;
  if (be && String(be).startsWith('VL')) { found = be; return; }
  for (const k of Object.keys(obj)) {
    const v = obj[k];
    if (Array.isArray(v)) { for (const it of v) scan(it, depth+1); }
    else if (v && typeof v === 'object' && !(v instanceof Uint8Array)) scan(v, depth+1);
    if (found) return;
  }
};
for (const s of search.contents) { scan(s, 0); if (found) break; }
console.log('found VL id:', found);
if (found) {
  const pl = await yt.music.getPlaylist(found.replace(/^VL/,''));
  console.log('=== playlist ===');
  console.log('header ctor:', pl.header?.constructor?.name);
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
    // does the raw item carry setVideoId anywhere?
    const raw = JSON.stringify(it, (k,v)=> typeof v==='function'?'[fn]':v);
    const m = raw.match(/setVideoId[\":]+([A-Za-z0-9_-]{10,})/);
    console.log('setVideoId in item JSON:', m ? m[1] : 'NOT FOUND');
  }
}
