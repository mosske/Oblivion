
import { Innertube } from 'youtubei.js';
import NavigationEndpoint from 'file:///C:/Users/mossk/dev/oblivion-pwa/node_modules/youtubei.js/dist/src/parser/classes/NavigationEndpoint.js';

let rawBodies = [];
const capturingFetch = async (input, init) => {
  const res = await fetch(input, init);
  try { rawBodies.push(await res.clone().text()); } catch {}
  return res;
};

const yt = await Innertube.create({ retrieve_player: false, fetch: capturingFetch });
const plId = 'PLqmMe-kkl4c3OAYDkBdoPPctCyRAsNe1f';
const ep = new NavigationEndpoint({ browseEndpoint: { browseId: 'VL' + plId } });
// YTMUSIC client context, like Music.getPlaylist uses
await ep.call(yt.actions, { parse: true, client: 'YTMUSIC' });

const raw = rawBodies.join('\n');
console.log('total len:', raw.length);
for (const needle of ['setVideoId', 'REMOVE_FROM_PLAYLIST', 'playlistEditEndpoint', 'menuServiceItemRenderer', 'lockupViewModel', 'musicResponsiveListItemRenderer']) {
  console.log(needle + ':', raw.includes(needle));
}
const i = raw.indexOf('setVideoId');
if (i !== -1) console.log('ctx:', raw.slice(Math.max(0,i-250), i+100));
