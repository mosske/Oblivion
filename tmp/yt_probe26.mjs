// probe26: what's inside the continuation response? + collapsedItemCount + signed-in-ish shelf variants
import { Innertube } from 'youtubei.js';
const yt = await Innertube.create({ retrieve_player: false });
const pid = 'PLxKQUyr1l534S1pfVRwGYE0tbJtPdNCmd';

const res = await yt.actions.execute("browse", { browseId: `VL${pid}`, client: "YTMUSIC" });
const resp = res.data ?? res;
const sl = resp?.contents?.twoColumnBrowseResultsRenderer?.secondaryContents?.sectionListRenderer;
const shelf = sl?.contents?.[0]?.musicPlaylistShelfRenderer;
console.log("collapsedItemCount:", shelf?.collapsedItemCount, "| contents:", shelf?.contents?.length);
console.log("shelf.header:", JSON.stringify(shelf?.header)?.slice(0, 200));

// follow sectionList continuation token
const tok = sl?.continuations?.[0]?.nextContinuationData?.continuation;
const r = await yt.actions.execute("browse", { token: tok, client: "YTMUSIC" });
const d = r.data ?? r;
console.log("\n--- continuation response ---");
console.log("top keys:", Object.keys(d));
const cc = d?.continuationContents;
console.log("continuationContents keys:", Object.keys(cc || {}));
for (const k of Object.keys(cc || {})) {
  const v = cc[k];
  console.log(`  ${k}:`, JSON.stringify(v)?.slice(0, 300));
}
const ora = d?.onResponseReceivedActions;
if (ora) console.log("onResponseReceivedActions:", JSON.stringify(ora)?.slice(0, 300));
// what renderer types exist anywhere?
const raw = JSON.stringify(d);
const types = {};
for (const m of raw.matchAll(/"([a-zA-Z]+Renderer)":/g)) types[m[1]] = (types[m[1]] || 0) + 1;
console.log("renderer types:", JSON.stringify(types));