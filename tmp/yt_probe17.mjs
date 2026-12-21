
import { Innertube } from 'youtubei.js';
import NavigationEndpoint from 'file:///C:/Users/mossk/dev/oblivion-pwa/node_modules/youtubei.js/dist/src/parser/classes/NavigationEndpoint.js';

const yt = await Innertube.create({ retrieve_player: false });
const plId = 'PLqmMe-kkl4c3OAYDkBdoPPctCyRAsNe1f';

for (const clientKey of ['TV', 'YTMUSIC', 'YTMUSIC_ANDROID']) {
  const ep = new NavigationEndpoint({ browseEndpoint: { browseId: 'VL' + plId } });
  const res = await yt.actions.execute(ep, { client: clientKey });
  const raw = JSON.stringify(res.data);
  console.log(`--- client ${clientKey}: success=${res.success} len=${raw.length}`);
  for (const needle of ['playlistVideoRenderer', 'playlistSetVideoId', 'musicResponsiveListItemRenderer', 'playlistItemData', 'lockupViewModel', 'tileRenderer']) {
    if (raw.includes(needle)) console.log('   ', needle, 'YES');
  }
}
