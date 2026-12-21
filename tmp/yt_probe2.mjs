
import { Innertube } from 'youtubei.js';
const yt = await Innertube.create({ retrieve_player: false });
const search = await yt.music.search('daft punk discovery');
console.log('search keys:', Object.keys(search));
console.log('sections?', Array.isArray(search.sections), search.sections?.length);
// Try common shapes
const body = search.body || search.rawBody || search;
console.log('search ctor:', search.constructor?.name);
// Dump contents of first section-like thing
const secs = search.sections || search.contents || [];
console.log('secs len:', secs.length);
if (secs.length) {
  const s = secs[0];
  console.log('sec0 ctor:', s?.constructor?.name, 'keys:', Object.keys(s||{}).slice(0,15));
  const content = s?.content || s?.contents || s?.items || [];
  console.log('content len:', content.length);
  const c0 = content[0];
  console.log('c0 ctor:', c0?.constructor?.name);
  if (c0) {
    console.log('c0 keys:', Object.keys(c0).slice(0, 25));
    console.log('c0.id:', c0.id, 'c0.title:', c0.title, 'c0.type:', c0.type);
  }
}
