
import { Innertube } from 'youtubei.js';
import NavigationEndpoint from 'file:///C:/Users/mossk/dev/oblivion-pwa/node_modules/youtubei.js/dist/src/parser/classes/NavigationEndpoint.js';
import WebPlaylist from 'file:///C:/Users/mossk/dev/oblivion-pwa/node_modules/youtubei.js/dist/src/parser/youtube/Playlist.js';

// Try MUSIC client (WEB_REMIX / music.youtube.com)
const yt = await Innertube.create({ retrieve_player: false, client_type: 'MUSIC' });
console.log('client:', yt.session.client_name, yt.session.api_url);
const plId = 'PLqmMe-kkl4c3OAYDkBdoPPctCyRAsNe1f';
const ep = new NavigationEndpoint({ browseEndpoint: { browseId: 'VL' + plId } });
const resp = await ep.call(yt.actions, { parse: true });
const pl = new WebPlaylist(yt.actions, resp, true);
console.log('videos:', pl.videos?.length);
const raw = JSON.stringify(pl.page, (k,v)=> typeof v==='function'?'[fn]':v);
console.log('playlistSetVideoId present:', raw.includes('playlistSetVideoId'));
console.log('setVideoId (any) present:', raw.includes('setVideoId'));
console.log('playlistPanelVideoRenderer present:', raw.includes('playlistPanelVideoRenderer'));
console.log('lockupViewModel present:', raw.includes('lockupViewModel'));
if (pl.videos?.[0]) {
  const v0 = pl.videos[0];
  console.log('v0 ctor:', v0.constructor.name, 'content_id:', v0.content_id);
  try { console.log('key(set_video_id):', v0.key('set_video_id').string()); } catch(e) { console.log('key err:', e.message); }
}
