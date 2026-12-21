
import { Innertube } from 'youtubei.js';
const yt = await Innertube.create({ retrieve_player: false });
const search = await yt.music.search('daft punk', { type: 'playlist' });
const shelf = search.contents[0];
console.log('shelf keys:', Object.keys(shelf));
let found = null;
const scan = (obj, depth) => {
  if (found || depth > 5 || !obj || typeof obj !== 'object') return;
  for (const k of Object.keys(obj)) {
    const v = obj[k];
    if (typeof v === 'string' && /^VL[\w-]{10,}$/.test(v)) { found = v; return; }
    if (Array.isArray(v)) { for (const it of v) scan(it, depth+1); }
    else if (v && typeof v === 'object') scan(v, depth+1);
    if (found) return;
  }
};
scan(shelf, 0);
console.log('found VL:', found);
if (!found) {
  // print contents types
  const cs = shelf.contents || shelf.items || [];
  console.log('contents len:', cs.length, cs.map(c=>c?.constructor?.name).slice(0,8).join(','));
  const c0 = cs[0];
  if (c0) console.log('c0 keys:', Object.keys(c0).slice(0,20), 'id:', c0.id);
}
if (found) {
  const pl = await yt.music.getPlaylist(found.replace(/^VL/,''));
  console.log('=== playlist', found, '===');
  console.log('header ctor:', pl.header?.constructor?.name);
  console.log('items:', pl.items?.length, 'has_cont:', pl.has_continuation);
  const it = pl.items?.find(i => i.id);
  if (it) {
    console.log('id:', it.id, '| title:', it.title);
    console.log('artists:', JSON.stringify(it.artists));
    console.log('duration:', JSON.stringify(it.duration));
    console.log('album:', JSON.stringify(it.album));
    console.log('thumb:', it.thumbnail?.url);
    console.log('item_type:', it.item_type);
    const raw = JSON.stringify(it, (k,v)=> typeof v==='function'?'[fn]':v);
    const m = raw.match(/setVideoId[^A-Za-z0-9]+([A-Za-z0-9_%-]{10,})/);
    console.log('setVideoId in item:', m ? m[1] : 'NOT FOUND');
  }
}
