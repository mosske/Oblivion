import { Innertube } from 'youtubei.js';

const yt = await Innertube.create({ retrieve_player: false });

// What clients does youtubei.js support?
console.log('=== available clients ===');
try {
  const clientsDir = 'youtubei.js core clients';
  // Try to enumerate via the Innertube client factory
  const { InnertubeClients } = await import('youtubei.js');
  if (InnertubeClients) console.log(Object.keys(InnertubeClients.default ?? InnertubeClients).join(', '));
} catch (e) { console.log('client enum err:', e.message); }

// Probe library browseIds with the YTMUSIC client. Anonymous, but the
// response shape (valid shelf vs error) still tells us a lot.
const browseIds = [
  'FEmusic_library_landing',
  'FEmusic_library_playlists',
  'FEmusic_library_corpus_playlists',
  'FEmusic_liked_playlists',
  'FEmusic_liked_videos',
  'FElibrary',
  'FEplaylist_aggregation',
  'INVALID_BROWSE_ID_xyz', // control
];

const rendererNeedles = [
  'musicTwoRowItemRenderer', 'musicResponsiveListItemRenderer', 'gridPlaylistRenderer',
  'compactPlaylistRenderer', 'musicCardShelfRenderer', 'tileRenderer', 'playlistRenderer',
  'lockupViewModel', 'musicShelfRenderer', 'musicCarouselShelfRenderer',
];

for (const browseId of browseIds) {
  try {
    const res = await yt.actions.execute('browse', { browseId, client: 'YTMUSIC' });
    const raw = JSON.stringify(res.data ?? {});
    const topKeys = res.data ? Object.keys(res.data).join(',') : 'null';
    const found = rendererNeedles.filter(n => raw.includes(n));
    console.log(`\n[${browseId}] success=${res.success} len=${raw.length}`);
    console.log('  topKeys:', topKeys.slice(0, 200));
    if (res.data?.alert || res.data?.messages) console.log('  alert:', JSON.stringify(res.data.alert ?? res.data.messages).slice(0,150));
    console.log('  renderers found:', found.length ? found.join(', ') : '(none)');
    // Count playlist-id-looking browseIds
    const plMatches = raw.match(/"browseId":"(?:VL|PL)[A-Za-z0-9_-]+"/g) || [];
    console.log('  VL/PL browseIds:', new Set(plMatches).size);
  } catch (e) {
    console.log(`\n[${browseId}] ERR: ${e.message?.slice(0, 120)}`);
  }
}