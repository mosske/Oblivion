// Replicate Oblivion's client-side playlist fetch + collectTracks, find dupes/extras
import { Innertube } from 'youtubei.js';

const yt = await Innertube.create({ retrieve_player: false });

// ---- verbatim ports of innertubeOps.ts helpers ----
function getRendererType(obj) {
  if (obj.playlistVideoRenderer) return "playlistVideoRenderer";
  if (obj.tileRenderer) return "tileRenderer";
  if (obj.musicResponsiveListItemRenderer) return "musicResponsiveListItemRenderer";
  return null;
}

function collectWithPaths(obj, out, path = "", d = 0) {
  if (!obj || typeof obj !== "object" || d > 25) return;
  const t = getRendererType(obj);
  if (t) {
    const r = obj[t];
    let vidId = null, title = null;
    if (t === "musicResponsiveListItemRenderer") {
      vidId = r.playlistItemData?.videoId
        || r.doubleTapCommand?.watchEndpoint?.videoId
        || r.navigationEndpoint?.watchEndpoint?.videoId
        || r.menu?.menuRenderer?.items?.[0]?.menuServiceItemEndpoint?.menuServiceItemOpen?.watchEndpoint?.videoId
        || r.menu?.menuRenderer?.items?.[0]?.menuNavigationItemRenderer?.navigationEndpoint?.watchEndpoint?.videoId;
      const flexCols = r.flexColumns || [];
      title = flexCols[0]?.musicResponsiveListItemFlexColumnRenderer?.text?.runs?.[0]?.text
        || r.title?.runs?.[0]?.text
        || r.title?.simpleText;
      if (!vidId && flexCols[0]?.musicResponsiveListItemFlexColumnRenderer?.text?.runs?.[0]
          ?.navigationEndpoint?.watchEndpoint?.videoId) {
        vidId = flexCols[0].musicResponsiveListItemFlexColumnRenderer.text.runs[0].navigationEndpoint.watchEndpoint.videoId;
      }
    } else if (t === "playlistVideoRenderer") {
      vidId = r.videoId; title = r.title?.runs?.[0]?.text;
    } else {
      vidId = r.contentId; title = r.title?.runs?.[0]?.text;
    }
    out.push({ path, type: t, vidId, title });
  }
  if (Array.isArray(obj)) {
    obj.forEach((elem, i) => collectWithPaths(elem, out, `${path}[${i}]`, d + 1));
  } else {
    for (const key of Object.keys(obj)) {
      if (typeof obj[key] === "object" && obj[key] !== null) {
        collectWithPaths(obj[key], out, path ? `${path}.${key}` : key, d + 1);
      }
    }
  }
}

function findContinuations(obj, out = [], d = 0) {
  if (!obj || typeof obj !== "object" || d > 25) return out;
  if (obj.continuationEndpoint?.continuationCommand?.token) out.push(obj.continuationEndpoint.continuationCommand.token);
  if (obj.nextContinuationData?.continuation) out.push(obj.nextContinuationData.continuation);
  if (obj.continuationCommand?.token) out.push(obj.continuationCommand.token);
  if (Array.isArray(obj)) { for (const e of obj) findContinuations(e, out, d + 1); }
  else { for (const k of Object.keys(obj)) { if (typeof obj[k] === "object" && obj[k] !== null) findContinuations(obj[k], out, d + 1); } }
  return out;
}

const MAX_BATCHES = 30;
async function browsePlaylist(browseId, onBatch) {
  let data = await yt.actions.execute("browse", { browseId, client: "YTMUSIC" });
  onBatch(data, 0);
  let tokens = findContinuations(data);
  let batches = 0;
  while (tokens.length > 0 && batches < MAX_BATCHES) {
    const token = tokens[0];
    data = await yt.actions.execute("browse", { token, client: "YTMUSIC" });
    onBatch(data, batches + 1);
    const next = findContinuations(data);
    if (next.length === 0 || next[0] === token) break;
    tokens = next;
    batches++;
  }
}

// ---- find a public playlist via search ----
const search = await yt.actions.execute("search", { query: "lofi hip hop beats", client: "YTMUSIC" });
const raw = JSON.stringify(search);
const m = raw.match(/"playlistId":"(PL[A-Za-z0-9_-]{10,})"/);
if (!m) { console.log("NO PUBLIC PLAYLIST FOUND in search"); process.exit(1); }
const pid = m[1];
console.log("Testing playlist:", pid);

for (const browseId of [`VL${pid}`, pid]) {
  console.log(`\n===== browse ${browseId} =====`);
  const all = [];
  let batch = 0;
  await browsePlaylist(browseId, (data, b) => {
    batch = b;
    const found = [];
    collectWithPaths(data, found);
    console.log(`  batch ${b}: ${found.length} renderers found`);
    all.push(...found);
  });
  const vids = all.map(x => x.vidId).filter(Boolean);
  const unique = new Set(vids);
  console.log(`  TOTAL collected: ${all.length}, unique videoIds: ${unique.size}`);
  // where do renderers live? group by 2nd path segment
  const byTop = {};
  for (const f of all) {
    const top = f.path.split(/[.[\]]/)[0] || "?";
    byTop[top] = (byTop[top] || 0) + 1;
  }
  console.log("  renderers by top-level path:", JSON.stringify(byTop));
  // duplicate paths
  const dupes = {};
  for (const f of all) { if (f.vidId) { dupes[f.vidId] = (dupes[f.vidId] || 0) + 1; } }
  const dupEntries = Object.entries(dupes).filter(([, c]) => c > 1);
  console.log(`  duplicated videoIds: ${dupEntries.length}`);
  for (const [vid, c] of dupEntries.slice(0, 5)) {
    const paths = all.filter(f => f.vidId === vid).map(f => f.path);
    console.log(`    ${vid} x${c}: ${paths.join(' | ')}`);
  }
  if (batch > 0) break; // only analyze first successful browse
}