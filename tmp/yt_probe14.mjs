
import { Innertube } from 'youtubei.js';
import NavigationEndpoint from 'file:///C:/Users/mossk/dev/oblivion-pwa/node_modules/youtubei.js/dist/src/parser/classes/NavigationEndpoint.js';
import WebPlaylist from 'file:///C:/Users/mossk/dev/oblivion-pwa/node_modules/youtubei.js/dist/src/parser/youtube/Playlist.js';

const yt = await Innertube.create({ retrieve_player: false });
const plId = 'PLqmMe-kkl4c3OAYDkBdoPPctCyRAsNe1f';
const ep = new NavigationEndpoint({ browseEndpoint: { browseId: 'VL' + plId } });
const resp = await ep.call(yt.actions, { parse: true });
const pl = new WebPlaylist(yt.actions, resp, true);
const raw = JSON.stringify(pl.page, (k,v)=> typeof v==='function'?'[fn]':v);
console.log('len:', raw.length);
for (const needle of ['setVideoId', 'REMOVE_FROM_PLAYLIST', 'playlistEditEndpoint', 'menuServiceItemRenderer', 'lockupViewModel', 'musicResponsiveListItemRenderer', 'playlistPanelVideoRenderer']) {
  console.log(needle + ':', raw.includes(needle));
}
const i = raw.indexOf('setVideoId');
if (i !== -1) console.log('ctx:', raw.slice(Math.max(0,i-150), i+120));
