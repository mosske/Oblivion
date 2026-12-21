
import { Innertube } from 'youtubei.js';

const yt = await Innertube.create({ retrieve_player: false });
const plId = 'PLqmMe-kkl4c3OAYDkBdoPPctCyRAsNe1f';

for (const clientKey of ['TV', 'YTMUSIC', 'ANDROID']) {
  try {
    const res = await yt.actions.execute('browse', { browseId: 'VL' + plId, client: clientKey });
    const raw = JSON.stringify(res.data);
    console.log(`--- ${clientKey}: success=${res.success} len=${raw.length}`);
    for (const needle of ['playlistVideoRenderer', 'playlistSetVideoId', 'musicResponsiveListItemRenderer', 'playlistItemData', 'lockupViewModel', 'tileRenderer']) {
      if (raw.includes(needle)) console.log('   ', needle, 'YES');
    }
  } catch (e) { console.log(`--- ${clientKey} ERR:`, e.message?.slice(0, 100)); }
}
