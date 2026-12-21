
import { Innertube } from 'youtubei.js';
const yt = await Innertube.create({ retrieve_player: false });
// Try playlist-typed search and inspect the card shelf
const search = await yt.music.search('daft punk', { type: 'playlist' });
console.log('types:', search.contents.map(s=>s.constructor.name).join(','));
const shelf = search.contents.find(s => s.constructor.name === 'MusicCardShelf');
if (shelf) {
  console.log('shelf title:', shelf.title, 'contents:', shelf.contents?.length);
  const ep = shelf.on_tap;
  if (ep) console.log('shelf on_tap:', ep.type, JSON.stringify(ep.payload || {}).slice(0, 250));
  for (const c of (shelf.contents || []).slice(0, 3)) {
    console.log('  card:', c?.constructor?.name, c?.title?.slice?.(0, 40));
    const e2 = c?.on_tap || c?.endpoint;
    if (e2) console.log('   card ep:', e2.type, JSON.stringify(e2.payload || {}).slice(0, 250));
  }
}
// Also: get a playlist from the full-album video's up next? Simpler: use known structure —
// browse the channel page and grab a playlist shelf
const channel = await yt.music.getArtist('UCRr1xG_2WIDs18a6cIiCxeA');
console.log('artist ctor:', channel.constructor.name);
