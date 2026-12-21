
import { Innertube } from 'youtubei.js';
import NavigationEndpoint from 'file:///C:/Users/mossk/dev/oblivion-pwa/node_modules/youtubei.js/dist/src/parser/classes/NavigationEndpoint.js';
import WebPlaylist from 'file:///C:/Users/mossk/dev/oblivion-pwa/node_modules/youtubei.js/dist/src/parser/youtube/Playlist.js';

const yt = await Innertube.create({ retrieve_player: false });
const plId = 'PLqmMe-kkl4c3OAYDkBdoPPctCyRAsNe1f';

const ep = new NavigationEndpoint({ browseEndpoint: { browseId: 'VL' + plId } });
const resp = await ep.call(yt.actions, { parse: true });
const pl = new WebPlaylist(yt.actions, resp, true);
console.log('web-style Playlist: videos =', pl.videos?.length);
console.log('info:', JSON.stringify(pl.info, (k,v)=> typeof v==='function'?'[fn]':v)?.slice(0, 500));
const v0 = pl.videos?.[0];
if (v0) {
  console.log('v0.id:', v0.id, 'set_video_id:', v0.set_video_id);
  console.log('v0.title:', v0.title?.toString?.().slice(0,60));
} else {
  const raw = JSON.stringify(pl.page, (k,v)=> typeof v==='function'?'[fn]':v);
  console.log('has musicResponsiveListItemRenderer:', raw.includes('musicResponsiveListItemRenderer'));
  console.log('has playlistVideoRenderer:', raw.includes('playlistVideoRenderer'));
  console.log('has playlistSetVideoId:', raw.includes('playlistSetVideoId'));
  console.log('page keys:', Object.keys(pl.page || {}).slice(0, 12));
}
