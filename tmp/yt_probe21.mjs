import { Innertube } from 'youtubei.js';

const yt = await Innertube.create({ retrieve_player: false });

const browseIds = [
  'FEmusic_library_landing',
  'FEmusic_library_playlists',
  'FEmusic_library_corpus_playlists',
  'FEmusic_liked_playlists',
  'FElibrary',
  'FEplaylist_aggregation',
];
const clients = ['YTMUSIC', 'ANDROID_MUSIC', 'ANDROID', 'IOS', 'TVHTML5'];

const classify = (err) => {
  const m = (err?.message || '').toLowerCase();
  if (m.includes('must be signed in')) return 'VALID(needs-auth)';
  if (m.includes('400') || m.includes('bad request')) return 'INVALID(400)';
  if (m.includes('401') || m.includes('unauthorized')) return 'AUTH-ERR(401)';
  if (m.includes('403')) return 'FORBIDDEN(403)';
  return 'OTHER:' + (err?.message || '').slice(0, 60);
};

for (const browseId of browseIds) {
  const row = [];
  for (const client of clients) {
    try {
      const res = await yt.actions.execute('browse', { browseId, client });
      const raw = JSON.stringify(res.data ?? {});
      const needsAuth = /sign in|signin|login/i.test(raw) && (raw.match(/"browseId":"(?:VL|PL)/g) || []).length === 0;
      row.push(`${client}=OK(len${raw.length}${needsAuth ? ',auth-wall' : ''})`);
    } catch (e) {
      row.push(`${client}=${classify(e)}`);
    }
  }
  console.log(`[${browseId}]\n   ` + row.join('\n   '));
}