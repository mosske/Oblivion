
import { Innertube } from 'youtubei.js';
import NavigationEndpoint from 'file:///C:/Users/mossk/dev/oblivion-pwa/node_modules/youtubei.js/dist/src/parser/classes/NavigationEndpoint.js';
import WebPlaylist from 'file:///C:/Users/mossk/dev/oblivion-pwa/node_modules/youtubei.js/dist/src/parser/youtube/Playlist.js';
import PlaylistVideo from 'file:///C:/Users/mossk/dev/oblivion-pwa/node_modules/youtubei.js/dist/src/parser/youtube/PlaylistVideo.js';

const yt = await Innertube.create({ retrieve_player: false });
const plId = 'PLqmMe-kkl4c3OAYDkBdoPPctCyRAsNe1f';
const ep = new NavigationEndpoint({ browseEndpoint: { browseId: 'VL' + plId } });
const resp = await ep.call(yt.actions, { parse: true });
const pl = new WebPlaylist(yt.actions, resp, true);
const v0 = pl.videos[0];
console.log('ctor:', v0.constructor.name, 'instanceof PlaylistVideo:', v0 instanceof PlaylistVideo);
console.log('own keys:', Object.keys(v0));
console.log('key(id):', v0.key('id'), 'key(set_video_id):', v0.key('set_video_id'));
console.log('key(title):', v0.key('title'));
console.log('data keys:', v0.data ? Object.keys(v0.data).slice(0, 20) : 'no .data');
console.log('type:', v0.type);
