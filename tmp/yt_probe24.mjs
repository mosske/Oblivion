// probe24: where do shelves live? duplicate copies? what's in the continuation?
import { Innertube } from 'youtubei.js';

const yt = await Innertube.create({ retrieve_player: false });
const pid = process.argv[2] || 'PLxKQUyr1l534S1pfVRwGYE0tbJtPdNCmd';

const data = await yt.actions.execute("browse", { browseId: `VL${pid}`, client: "YTMUSIC" });
const resp = data.data ?? data;

const tc = resp?.contents?.twoColumnBrowseResultsRenderer;
console.log("contents keys:", Object.keys(resp?.contents || {}));
console.log("twoColumn keys:", Object.keys(tc || {}));

function shelfAt(node) {
  const sl = node?.sectionListRenderer?.contents;
  return (sl || []).map(s => {
    const k = Object.keys(s)[0];
    const inner = s[k];
    return `${k}[${(inner?.contents || []).length} items]`;
  });
}
const tabContent = tc?.tabs?.[0]?.tabRenderer?.content;
console.log("tab0.content keys:", Object.keys(tabContent || {}));
console.log("tab0 shelves:", JSON.stringify(shelfAt(tabContent)));
console.log("secondaryContents shelves:", JSON.stringify(shelfAt(tc?.secondaryContents)));

// header?
const hdr = resp?.header;
console.log("header keys:", Object.keys(hdr || {}));

// items 48-62 of the secondaryContents shelf
const secShelf = tc?.secondaryContents?.sectionListRenderer?.contents?.find(s => s.musicPlaylistShelfRenderer)?.musicPlaylistShelfRenderer;
if (secShelf) {
  console.log("\nshelf items:", secShelf.contents.length, "| subtitle:", secShelf.subtitle, "| title:", JSON.stringify(secShelf.title)?.slice(0, 80));
  for (let i = 48; i < Math.min(63, secShelf.contents.length); i++) {
    const it = secShelf.contents[i];
    const k = Object.keys(it)[0];
    const r = it[k];
    const title = r?.flexColumns?.[0]?.musicResponsiveListItemFlexColumnRenderer?.text?.runs?.[0]?.text
      || r?.title?.runs?.[0]?.text || r?.title?.simpleText || "?";
    const vid = r?.playlistItemData?.videoId || "?";
    const setVid = r?.playlistItemData?.playlistSetVideoId || "-";
    console.log(`  [${i}] ${k} vid=${vid} set=${setVid} :: ${title}`);
  }
  // duplicates across whole shelf
  const seen = new Map();
  secShelf.contents.forEach((it, i) => {
    const r = it[Object.keys(it)[0]];
    const vid = r?.playlistItemData?.videoId;
    if (vid) { if (!seen.has(vid)) seen.set(vid, []); seen.get(vid).push(i); }
  });
  for (const [vid, idxs] of seen) if (idxs.length > 1) console.log("DUP", vid, idxs);
}

// continuation response contents
function firstToken(obj, d = 0) {
  if (!obj || typeof obj !== "object" || d > 25) return null;
  if (obj.continuationEndpoint?.continuationCommand?.token) return obj.continuationEndpoint.continuationCommand.token;
  if (obj.nextContinuationData?.continuation) return obj.nextContinuationData.continuation;
  if (obj.continuationCommand?.token) return obj.continuationCommand.token;
  if (Array.isArray(obj)) { for (const e of obj) { const r = firstToken(e, d + 1); if (r) return r; } }
  else { for (const k of Object.keys(obj)) { const r = firstToken(obj[k], d + 1); if (r) return r; } }
  return null;
}
const tok = firstToken(resp);
if (tok) {
  const contRaw = await yt.actions.execute("browse", { token: tok, client: "YTMUSIC" });
  const cont = contRaw.data ?? contRaw;
  console.log("\n--- continuation response ---");
  console.log("top keys:", Object.keys(cont));
  const c = cont?.contents;
  console.log("contents keys:", Object.keys(c || {}));
  const ora = cont?.onResponseReceivedActions;
  if (ora) console.log("onResponseReceivedActions:", ora.map(a => {
    const k = Object.keys(a)[0];
    return k + (a[k]?.continuationItems ? `(${a[k].continuationItems.length} items)` : '');
  }));
  if (c?.twoColumnBrowseResultsRenderer) {
    console.log("cont twoColumn shelves:", JSON.stringify(shelfAt(c.twoColumnBrowseResultsRenderer?.tabs?.[0]?.tabRenderer?.content)),
      JSON.stringify(shelfAt(c.twoColumnBrowseResultsRenderer?.secondaryContents)));
  }
  // count renderer types anywhere
  const raw = JSON.stringify(cont);
  for (const t of ['musicResponsiveListItemRenderer', 'playlistVideoRenderer', 'tileRenderer', 'musicMultiRowListItemRenderer', 'continuationItemRenderer', 'musicCardShelfRenderer']) {
    const n = (raw.match(new RegExp(t, 'g')) || []).length;
    if (n) console.log(`  renderer type present: ${t} x${n}`);
  }
}