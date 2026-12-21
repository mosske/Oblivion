
import { Innertube } from 'youtubei.js';
import NavigationEndpoint from 'file:///C:/Users/mossk/dev/oblivion-pwa/node_modules/youtubei.js/dist/src/parser/classes/NavigationEndpoint.js';
import WebPlaylist from 'file:///C:/Users/mossk/dev/oblivion-pwa/node_modules/youtubei.js/dist/src/parser/youtube/Playlist.js';

const yt = await Innertube.create({ retrieve_player: false });
const plId = 'PLqmMe-kkl4c3OAYDkBdoPPctCyRAsNe1f';
const ep = new NavigationEndpoint({ browseEndpoint: { browseId: 'VL' + plId } });
const resp = await ep.call(yt.actions, { parse: true });
const pl = new WebPlaylist(yt.actions, resp, true);
const v0 = pl.videos[0];
console.log('ctor:', v0.constructor.name);
console.log('own keys:', Object.keys(v0));
try { console.log('key(id):', v0.key('id')); } catch(e) { console.log('key(id) err:', e.message); }
try { console.log('key(set_video_id):', v0.key('set_video_id')); } catch(e) { console.log('key(sv) err:', e.message); }
if (v0.data) console.log('data keys:', Object.keys(v0.data).slice(0, 25));
