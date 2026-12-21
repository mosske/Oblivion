
import { Innertube } from 'youtubei.js';
const yt = await Innertube.create({ retrieve_player: false });
const search = await yt.music.search('daft punk discovery');
const itemSections = search.contents.filter(s => s.constructor.name === 'ItemSection');
for (const sec of itemSections.slice(0, 6)) {
  const c = sec.contents?.[0];
  if (!c) { console.log('sec empty'); continue; }
  console.log('---', c.constructor?.name, 'id:', c.id, 'title:', (c.title||'').slice(0,40));
  const ep = c.endpoint || c.on_tap || c.navigationEndpoint;
  if (ep) console.log('   endpoint type:', ep.type, 'payload keys:', Object.keys(ep.payload||{}).join(','));
  if (ep?.payload?.watchPlaylistEndpoint || ep?.payload?.browseEndpoint) {
    console.log('   PAYLOAD:', JSON.stringify(ep.payload).slice(0,300));
  }
}
