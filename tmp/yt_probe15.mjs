
import { Innertube } from 'youtubei.js';
import NavigationEndpoint from 'file:///C:/Users/mossk/dev/oblivion-pwa/node_modules/youtubei.js/dist/src/parser/classes/NavigationEndpoint.js';

let rawBodies = [];
const capturingFetch = async (input, init) => {
  const res = await fetch(input, init);
  try {
    const clone = res.clone();
    const text = await clone.text();
    rawBodies.push(text);
  } catch {}
  return res;
};

const yt = await Innertube.create({ retrieve_player: false, fetch: capturingFetch });
const plId = 'PLqmMe-kkl4c3OAYDkBdoPPctCyRAsNe1f';
const ep = new NavigationEndpoint({ browseEndpoint: { browseId: 'VL' + plId } });
await ep.call(yt.actions, { parse: true });

console.log('captured responses:', rawBodies.length);
const raw = rawBodies.join('\n');
console.log('total len:', raw.length);
for (const needle of ['setVideoId', 'REMOVE_FROM_PLAYLIST', 'playlistEditEndpoint', 'menuServiceItemRenderer', 'lockupViewModel', 'musicResponsiveListItemRenderer', 'playlistPanelVideoRenderer', 'playlistSetVideoId']) {
  console.log(needle + ':', raw.includes(needle));
}
const i = raw.indexOf('setVideoId');
if (i !== -1) console.log('ctx:', raw.slice(Math.max(0,i-200), i+150).replace(/\\n/g,' '));
