// Deep-dive: token locations, continuation response shape, duplicate shelf copies
import { Innertube } from 'youtubei.js';

const yt = await Innertube.create({ retrieve_player: false });
const pid = process.argv[2] || 'PLxKQUyr1l534S1pfVRwGYE0tbJtPdNCmd';

function findTokenPaths(obj, out = [], path = "", d = 0) {
  if (!obj || typeof obj !== "object" || d > 25) return out;
  if (obj.continuationEndpoint?.continuationCommand?.token) out.push({ path: `${path}.continuationEndpoint`, token: obj.continuationEndpoint.continuationCommand.token.slice(0, 40) + '...' });
  if (obj.nextContinuationData?.continuation) out.push({ path: `${path}.nextContinuationData`, token: obj.nextContinuationData.continuation.slice(0, 40) + '...' });
  if (obj.continuationCommand?.token) out.push({ path: `${path}.continuationCommand`, token: obj.continuationCommand.token.slice(0, 40) + '...' });
  if (Array.isArray(obj)) { obj.forEach((e, i) => findTokenPaths(e, out, `${path}[${i}]`, d + 1)); }
  else { for (const k of Object.keys(obj)) { if (typeof obj[k] === "object" && obj[k] !== null) findTokenPaths(obj[k], out, path ? `${path}.${k}` : k, d + 1); } }
  return out;
}

function shelfSummary(data) {
  const c = data?.contents;
  const tc = c?.twoColumnBrowseResultsRenderer;
  const summary = {};
  summary.topKeys = Object.keys(c || {});
  if (tc) {
    summary.tabsCount = tc.tabs?.length;
    const tabContent = tc.tabs?.[0]?.tabRenderer?.content;
    summary.tabContentType = Object.keys(tabContent || {});
    const sl = tabContent?.sectionListRenderer?.contents;
    summary.tabShelves = (sl || []).map(s => Object.keys(s)[0] + `(${(s[Object.keys(s)[0]]?.contents || []).length})`);
    const sec = tc.secondaryContents?.sectionListRenderer?.contents;
    summary.secShelves = (sec || []).map(s => Object.keys(s)[0] + `(${(s[Object.keys(s)[0]]?.contents || []).length})`);
  }
  const sc = c?.singleColumnBrowseResultsRenderer;
  if (sc) summary.singleColTabs = sc.tabs?.length;
  return summary;
}

for (const browseId of [`VL${pid}`, pid]) {
  console.log(`\n########## browse ${browseId} ##########`);
  const data = await yt.actions.execute("browse", { browseId, client: "YTMUSIC" });
  console.log("structure:", JSON.stringify(shelfSummary(data), null, 1));
  const toks = findTokenPaths(data);
  console.log(`tokens found: ${toks.length}`);
  for (const t of toks.slice(0, 6)) console.log("  ", t.path, "=>", t.token);

  if (toks.length > 0) {
    // follow FIRST token like the app does
    const firstTok = findFirstToken(data);
    const cont = await yt.actions.execute("browse", { token: firstTok, client: "YTMUSIC" });
    console.log("--- continuation response (first token) ---");
    console.log("top keys:", Object.keys(cont));
    const ora = cont.onResponseReceivedActions;
    if (ora) {
      console.log("onResponseReceivedActions:", ora.map(a => Object.keys(a)[0] + (a.appendContinuationItemsAction ? `(${a.appendContinuationItemsAction.continuationItems?.length} items)` : '')));
    }
    if (cont.continuationContents) {
      console.log("continuationContents keys:", Object.keys(cont.continuationContents));
      for (const k of Object.keys(cont.continuationContents)) {
        const v = cont.continuationContents[k];
        if (v?.contents) console.log(`  ${k}: ${v.contents.length} contents, first item keys:`, Object.keys(v.contents[0] || {}));
      }
    }
    const raw = JSON.stringify(cont);
    console.log("resp length:", raw.length, "| musicResponsiveListItemRenderer count:", (raw.match(/musicResponsiveListItemRenderer/g) || []).length);
  }
}

function findFirstToken(obj, d = 0) {
  if (!obj || typeof obj !== "object" || d > 25) return null;
  if (obj.continuationEndpoint?.continuationCommand?.token) return obj.continuationEndpoint.continuationCommand.token;
  if (obj.nextContinuationData?.continuation) return obj.nextContinuationData.continuation;
  if (obj.continuationCommand?.token) return obj.continuationCommand.token;
  if (Array.isArray(obj)) { for (const e of obj) { const r = findFirstToken(e, d + 1); if (r) return r; } }
  else { for (const k of Object.keys(obj)) { if (typeof obj[k] === "object" && obj[k] !== null) { const r = findFirstToken(obj[k], d + 1); if (r) return r; } } }
  return null;
}