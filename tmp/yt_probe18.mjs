
import { Innertube } from 'youtubei.js';
import NavigationEndpoint from 'file:///C:/Users/mossk/dev/oblivion-pwa/node_modules/youtubei.js/dist/src/parser/classes/NavigationEndpoint.js';

const yt = await Innertube.create({ retrieve_player: false });
console.log('api_version:', yt.session.api_version, '| api_key:', yt.session.api_key?.slice(0,10), '| logged_in:', yt.session.logged_in);

const plId = 'PLqmMe-kkl4c3OAYDkBdoPPctCyRAsNe1f';
for (const clientKey of ['TV', 'YTMUSIC']) {
  try {
    const ep = new NavigationEndpoint({ browseEndpoint: { browseId: 'VL' + plId } });
    const res = await yt.actions.execute(ep, { client: clientKey });
    const raw = JSON.stringify(res.data);
    console.log(`--- ${clientKey}: success=${res.success} len=${raw.length}`);
    for (const needle of ['playlistVideoRenderer', 'playlistSetVideoId', 'musicResponsiveListItemRenderer', 'playlistItemData', 'lockupViewModel', 'tileRenderer']) {
      if (raw.includes(needle)) console.log('   ', needle, 'YES');
    }
  } catch (e) { console.log(`--- ${clientKey} ERR:`, e.message?.slice(0, 120)); }
}
