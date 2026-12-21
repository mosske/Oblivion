
import { Innertube } from 'youtubei.js';
import NavigationEndpoint from 'file:///C:/Users/mossk/dev/oblivion-pwa/node_modules/youtubei.js/dist/src/parser/classes/NavigationEndpoint.js';
import WebPlaylist from 'file:///C:/Users/mossk/dev/oblivion-pwa/node_modules/youtubei.js/dist/src/parser/youtube/Playlist.js';

const yt = await Innertube.create({ retrieve_player: false });
const plId = 'PLqmMe-kkl4c3OAYDkBdoPPctCyRAsNe1f';
const ep = new NavigationEndpoint({ browseEndpoint: { browseId: 'VL' + plId } });
const resp = await ep.call(yt.actions, { parse: true });
const pl = new WebPlaylist(yt.actions, resp, true);
const v0 = pl.videos[0];
console.log('content_id:', v0.content_id);
console.log('content_type:', v0.content_type);
console.log('content_image:', JSON.stringify(v0.content_image, (k,val)=> typeof val==='function'?'[fn]':val)?.slice(0, 300));
console.log('metadata:', JSON.stringify(v0.metadata, (k,val)=> typeof val==='function'?'[fn]':val)?.slice(0, 600));
// raw page scan for setVideoId
const raw = JSON.stringify(pl.page, (k,v)=> typeof v==='function'?'[fn]':v);
const idx = raw.indexOf('playlistSetVideoId');
console.log('playlistSetVideoId present:', idx !== -1);
if (idx !== -1) console.log('context:', raw.slice(idx - 200, idx + 100));
