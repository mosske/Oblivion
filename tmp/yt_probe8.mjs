
import { Innertube, Parser, YT } from 'youtubei.js';
const NavigationEndpoint = Parser.NavigationEndpoint;
const WebPlaylist = YT.Playlist;

const yt = await Innertube.create({ retrieve_player: false });
const plId = 'PLqmMe-kkl4c3OAYDkBdoPPctCyRAsNe1f';

// Replicate PlaylistManager.#getPlaylist exactly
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
  // inspect raw page node types
  const memo = pl.page;
  console.log('page keys:', Object.keys(memo || {}).slice(0, 12));
  const raw = JSON.stringify(memo, (k,v)=> typeof v==='function'?'[fn]':v);
  console.log('has musicResponsiveListItemRenderer:', raw.includes('musicResponsiveListItemRenderer'));
  console.log('has playlistVideoRenderer:', raw.includes('playlistVideoRenderer'));
  console.log('has playlistSetVideoId:', raw.includes('playlistSetVideoId'));
}
