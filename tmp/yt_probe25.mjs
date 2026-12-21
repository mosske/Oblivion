// probe25: shelf continuation token location + big playlist multi-batch behavior
import { Innertube } from 'youtubei.js';

const yt = await Innertube.create({ retrieve_player: false });

function findPlaylistsInSearch(query) {
  return yt.actions.execute("search", { query, client: "YTMUSIC" }).then(res => {
    const raw = JSON.stringify(res);
    const ids = [...raw.matchAll(/"playlistId":"(PL[A-Za-z0-9_-]{10,})"/g)].map(m => m[1]);
    return [...new Set(ids)];
  });
}

const bigCandidates = await findPlaylistsInSearch("best of lofi 1 hour");
const smallCandidates = await findPlaylistsInSearch("lofi hip hop beats");
console.log("big candidates:", bigCandidates.slice(0, 5));
console.log("small candidates:", smallCandidates.slice(0, 5));

async function analyze(pid) {
  console.log(`\n########## ${pid} ##########`);
  const res = await yt.actions.execute("browse", { browseId: `VL${pid}`, client: "YTMUSIC" });
  const resp = res.data ?? res;
  const tc = resp?.contents?.twoColumnBrowseResultsRenderer;
  const sl = tc?.secondaryContents?.sectionListRenderer;
  const shelves = (sl?.contents || []).map(s => {
    const k = Object.keys(s)[0];
    return { key: k, items: (s[k]?.contents || []).length, shelf: s[k] };
  });
  console.log("secondaryContents shelves:", shelves.map(s => `${s.key}[${s.items}]`));
  console.log("sectionListRenderer keys:", Object.keys(sl || {}));
  console.log("sectionList continuations:", JSON.stringify(sl?.continuations)?.slice(0, 200));

  const main = shelves.find(s => s.key === "musicPlaylistShelfRenderer")?.shelf;
  if (!main) { console.log("no playlist shelf!"); return; }
  console.log("shelf keys:", Object.keys(main));
  const last = main.contents[main.contents.length - 1];
  console.log("last shelf item keys:", Object.keys(last || {}));
  if (last?.continuationItemRenderer) {
    console.log("  -> last item IS continuationItemRenderer, token:", 
      (last.continuationItemRenderer.continuationEndpoint?.continuationCommand?.token || "").slice(0, 30) + "...");
  }
  // count items that are actual tracks vs continuationItemRenderer
  const trackItems = main.contents.filter(c => c.musicResponsiveListItemRenderer).length;
  console.log(`shelf: ${main.contents.length} items, ${trackItems} tracks, ${main.contents.filter(c=>c.continuationItemRenderer).length} continuation rows`);

  // Follow the shelf-internal token (Nocturne strategy)
  const tok = last?.continuationItemRenderer?.continuationEndpoint?.continuationCommand?.token;
  if (!tok) { console.log("no shelf-internal token; playlist fits in one batch"); return; }
  
  let cur = tok, batch = 0, totalTracks = trackItems;
  const seenTokens = new Set([tok]);
  while (cur && batch < 10) {
    const r = await yt.actions.execute("browse", { token: cur, client: "YTMUSIC" });
    const d = r.data ?? r;
    batch++;
    // shape A: onResponseReceivedActions
    const ora = d?.onResponseReceivedActions;
    let items = null;
    if (ora) {
      for (const a of ora) {
        if (a.appendContinuationItemsAction) { items = a.appendContinuationItemsAction.continuationItems; break; }
      }
    }
    // shape B: continuationContents.musicPlaylistShelfContinuation
    if (!items) items = d?.continuationContents?.musicPlaylistShelfContinuation?.contents;
    // shape C: continuationContents.sectionListContinuation
    if (!items) {
      const slc = d?.continuationContents?.sectionListContinuation?.contents;
      for (const s of slc || []) if (s.musicShelfRenderer) { items = s.musicShelfRenderer.contents; break; }
    }
    if (!items) {
      console.log(`batch ${batch}: UNKNOWN shape, keys=${Object.keys(d)} cc=${JSON.stringify(Object.keys(d?.continuationContents || {}))}`);
      break;
    }
    const tracks = items.filter(i => i.musicResponsiveListItemRenderer).length;
    totalTracks += tracks;
    // next token: last continuationItemRenderer in items
    let next = null;
    for (let i = items.length - 1; i >= 0; i--) {
      const t = items[i]?.continuationItemRenderer?.continuationEndpoint?.continuationCommand?.token;
      if (t) { next = t; break; }
    }
    console.log(`batch ${batch}: ${items.length} items, ${tracks} tracks, next token: ${next ? next.slice(0,25)+"..." : "NONE"}`);
    if (!next || seenTokens.has(next)) break;
    seenTokens.add(next);
    cur = next;
  }
  console.log(`TOTAL via shelf-chain: ${totalTracks} tracks in ${batch} continuation batches`);
}

// test the small one first (known 79), then find a big one
await analyze(smallCandidates[0]);
for (const c of bigCandidates.slice(0, 3)) {
  try { await analyze(c); break; } catch (e) { console.log("skip", c, e.message?.slice(0, 60)); }
}