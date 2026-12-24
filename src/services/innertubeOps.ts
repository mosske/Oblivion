/**
 * Client-side InnerTube operations — Nocturne style, no backend OAuth.
 *
 * When running as a native APK with a stored YouTube cookie, playlist and
 * library operations go directly to InnerTube through youtubei.js + the
 * NativeHttp bridge (Cookie header forwarded verbatim → SAPISIDHASH auth),
 * exactly like Oblivion Nocturne. On web the backend proxy path stays in use.
 *
 * Wire contracts (verified against Nocturne Ytmusic.kt / YouTube.kt and the
 * youtubei.js 18.x endpoint classes):
 *   Read:    POST browse               { browseId | token, client: YTMUSIC }
 *   Add:     POST browse/edit_playlist { playlistId, actions:[{ACTION_ADD_VIDEO, addedVideoId}] }
 *   Remove:  POST browse/edit_playlist { playlistId, actions:[{ACTION_REMOVE_VIDEO, removedVideoId, setVideoId}] }
 *   Move:    POST browse/edit_playlist { playlistId, actions:[{ACTION_MOVE_VIDEO_BEFORE, setVideoId, movedSetVideoIdSuccessor?}] }
 *   Rename:  POST browse/edit_playlist { playlistId, actions:[{ACTION_SET_PLAYLIST_NAME, playlistName}] }
 *   Descr:   POST browse/edit_playlist { playlistId, actions:[{ACTION_SET_PLAYLIST_DESCRIPTION, playlistDescription}] }
 *   Privacy: POST browse/edit_playlist { playlistId, actions:[{ACTION_SET_PLAYLIST_PRIVACY, playlistPrivacy}] }  (UPPERCASE)
 *   Create:  POST playlist/create      { title, description?, videoIds? }
 *   Delete:  POST playlist/delete      { playlistId }
 *   Library: POST browse               { browseId: FEmusic_liked_playlists, client: YTMUSIC }
 *
 * Pitfalls encoded here:
 * - youtubei.js 18.x built-in `innertube.playlist.*` mutators are BROKEN:
 *   NavigationEndpoint.getPath() has no mapping for playlistEditEndpoint /
 *   playlistCreateEndpoint / deletePlaylistServiceEndpoint, so they throw
 *   "Expected an api_url". Raw endpoint paths are used instead.
 * - youtubei.js client 'YTMUSIC' maps to wire client WEB_REMIX (client 67),
 *   the exact client Nocturne uses for music endpoints.
 * - Reads use `VL{playlistId}` (and bare id as fallback); every edit strips
 *   the VL prefix.
 * - Remove/Move need the per-item `setVideoId` from the playlist browse
 *   response, not the videoId — resolved automatically when missing.
 */

import type { Track, YouTubeThumbnails } from "../types";
import { getStoredYouTubeCookie } from "./authService";
import { fetchImageAsDataUrl, isNativePlatform } from "./nativeFetch";
import { getYouTubeClient } from "./youtubeClient";

/* ------------------------------------------------------------------ */
/* Gate                                                                */
/* ------------------------------------------------------------------ */

/**
 * True when client-side InnerTube should be used instead of the backend
 * proxy: native APK (no CORS; Cookie header forwarded via NativeHttp) with a
 * stored YouTube cookie (Nocturne-style cookie login).
 */
export function innertubeClientActive(): boolean {
  return isNativePlatform() && !!getStoredYouTubeCookie();
}

/**
 * Whether PUBLIC content (search / browse / explore) should use the
 * client-side InnerTube path. Unlike innertubeClientActive() — which doubles
 * as a sign-in proxy for account operations — this does NOT require a cookie:
 * InnerTube search and browse work anonymously, and the APK is self-contained
 * with no backend to fall back to. Gating public content on login made Search
 * silently do nothing when signed out (it fell through to a nonexistent
 * /api/youtube/search endpoint).
 */
export function innertubeContentActive(): boolean {
  return isNativePlatform();
}

/* ------------------------------------------------------------------ */
/* Low-level InnerTube call                                            */
/* ------------------------------------------------------------------ */

/**
 * Raw InnerTube endpoint call through youtubei.js Actions.execute.
 * Returns the parsed JSON body; throws on transport/HTTP failure.
 */
async function innertubeCall(
  path: string,
  payload: Record<string, unknown>,
): Promise<any> {
  const yt = await getYouTubeClient();
  const res: any = await yt.actions.execute(path, {
    client: "YTMUSIC",
    ...payload,
  });
  if (!res || res.success === false || (res.status_code && res.status_code !== 200)) {
    const detail =
      res?.data && typeof res.data === "object"
        ? JSON.stringify(res.data).slice(0, 300)
        : "";
    throw new Error(
      `InnerTube ${path} failed${res?.status_code ? ` (HTTP ${res.status_code})` : ""}${detail ? `: ${detail}` : ""}`,
    );
  }
  return res?.data ?? {};
}

/* ------------------------------------------------------------------ */
/* Account identity (Nocturne account_menu)                           */
/* ------------------------------------------------------------------ */

export interface YouTubeAccountIdentity {
  name: string;
  /** Channel handle / email shown by YouTube Music's account menu. */
  email: string;
  picture: string;
}

/** Depth-limited recursive search for a key in a nested InnerTube response. */
function findKey(obj: any, key: string, depth = 0): any {
  if (!obj || typeof obj !== "object" || depth > 14) return null;
  if (!Array.isArray(obj) && obj[key] !== undefined) return obj[key];
  const values = Array.isArray(obj) ? obj : Object.values(obj as Record<string, unknown>);
  for (const v of values) {
    const found = findKey(v, key, depth + 1);
    if (found !== null && found !== undefined) return found;
  }
  return null;
}

/**
 * Fetches the signed-in Google/YouTube account identity via InnerTube's
 * account/account_menu endpoint — the exact source Oblivion Nocturne uses
 * (AccountMenuResponse -> activeAccountHeaderRenderer -> accountName /
 * channelHandle / accountPhoto).
 *
 * This doubles as a cookie validation step: if the stored cookie is rejected,
 * the call fails and the caller can surface a real error instead of showing a
 * placeholder "signed in" state.
 */
export async function fetchAccountIdentity(): Promise<YouTubeAccountIdentity> {
  const res: any = await innertubeCall("account/account_menu", {});
  const acct = findKey(res, "activeAccountHeaderRenderer");
  const name: string =
    acct?.accountName?.runs?.[0]?.text ?? acct?.accountName?.simpleText ?? "";
  const email: string =
    acct?.channelHandle?.runs?.[0]?.text ?? acct?.channelHandle?.simpleText ?? "";

  let picture = "";
  const thumbnails = acct?.accountPhoto?.thumbnails;
  if (Array.isArray(thumbnails) && thumbnails.length > 0) {
    let best = thumbnails[0];
    for (const t of thumbnails) {
      if ((t?.width ?? 0) >= (best?.width ?? 0)) best = t;
    }
    picture = best?.url ?? "";
    if (picture.startsWith("//")) picture = `https:${picture}`;
  }

  if (!name) {
    throw new Error(
      "YouTube account menu returned no account — the stored cookie may be invalid, expired, or signed out.",
    );
  }

  // Native APK: the WebView sometimes refuses to load the Google account
  // photo URL directly (CDN referrer/mixed-content checks, or an http:// URL
  // in the response), leaving a broken avatar. Fetch the bytes through the
  // native HTTP stack and inline them as a data: URL instead.
  if (isNativePlatform() && picture) {
    const dataUrl = await fetchImageAsDataUrl(picture);
    if (dataUrl) picture = dataUrl;
  }

  return { name, email, picture };
}

/* ------------------------------------------------------------------ */
/* Account identity with transient-error retry                          */
/* ------------------------------------------------------------------ */

const IDENTITY_RETRY_ATTEMPTS = 3;
const IDENTITY_RETRY_DELAY_MS = 900;

/**
 * True for transient transport failures (DNS blips, socket resets, timeouts)
 * that are worth retrying. Definitive auth rejections ("returned no account")
 * are NOT transient — retrying them only delays the real error.
 */
function isTransientNetworkError(err: unknown): boolean {
  const msg = String((err as Error)?.message || err || "").toLowerCase();
  if (msg.includes("returned no account")) return false;
  return (
    msg.includes("unable to resolve") ||
    msg.includes("resolve host") ||
    msg.includes("no address associated") ||
    msg.includes("network") ||
    msg.includes("timeout") ||
    msg.includes("timed out") ||
    msg.includes("socket") ||
    msg.includes("connection") ||
    msg.includes("request failed") ||
    msg.includes("innertube") ||
    msg.includes("failed to fetch")
  );
}

/**
 * fetchAccountIdentity with a short retry for transient network failures.
 * A momentary DNS hiccup right after login (common on mobile networks
 * switching between Wi-Fi/cellular mid-redirect) should not force the user
 * through the whole Google sign-in flow again — the captured cookie is fine.
 */
export async function fetchAccountIdentityWithRetry(): Promise<YouTubeAccountIdentity> {
  let lastErr: unknown = null;
  for (let attempt = 1; attempt <= IDENTITY_RETRY_ATTEMPTS; attempt++) {
    try {
      return await fetchAccountIdentity();
    } catch (err) {
      lastErr = err;
      if (!isTransientNetworkError(err)) break;
      if (attempt < IDENTITY_RETRY_ATTEMPTS) {
        await new Promise((r) => setTimeout(r, IDENTITY_RETRY_DELAY_MS * attempt));
      }
    }
  }
  throw lastErr instanceof Error ? lastErr : new Error(String(lastErr));
}

/* ------------------------------------------------------------------ */
/* Helpers (ported from server.ts so client tracks match backend shape) */
/* ------------------------------------------------------------------ */

function parseDurationText(text: string | undefined | null): number {
  if (!text) return 0;
  const cleaned = text.trim();
  const parts = cleaned.split(":").map((p) => parseInt(p, 10));
  if (parts.some(isNaN)) return 0;
  if (parts.length === 2) {
    return parts[0] * 60 + parts[1];
  } else if (parts.length === 3) {
    return parts[0] * 3600 + parts[1] * 60 + parts[2];
  }
  return 0;
}

function formatHighResCover(url: string | undefined | null): string | null {
  if (!url || typeof url !== "string") return null;
  let cleaned = url.startsWith("//") ? `https:${url}` : url;
  cleaned = cleaned.replace(/&amp;/g, "&");

  // Reject invalid vi/ playlist URLs (e.g. i.ytimg.com/vi/PL... or /vi/VL...)
  if (
    cleaned.includes("i.ytimg.com/vi/PL") ||
    cleaned.includes("i.ytimg.com/vi/VL") ||
    cleaned.includes("i.ytimg.com/vi/RD") ||
    cleaned.includes("i.ytimg.com/vi/OLAK5uy_")
  ) {
    return null;
  }

  if (
    cleaned.includes("googleusercontent.com") ||
    cleaned.includes("ggpht.com") ||
    cleaned.includes("yt3.ggpht.com") ||
    cleaned.includes("yt4.ggpht.com") ||
    cleaned.includes("yt3.googleusercontent.com") ||
    cleaned.includes("lh3.googleusercontent.com") ||
    cleaned.includes("play-lh.googleusercontent.com") ||
    cleaned.includes("photos.googleusercontent.com")
  ) {
    if (cleaned.match(/=w\d+-h\d+/)) {
      cleaned = cleaned.replace(/=w\d+-h\d+[^?&]*/, "=w600-h600-l90-rj");
    } else if (cleaned.match(/=s\d+/)) {
      cleaned = cleaned.replace(/=s\d+[^?&]*/, "=s600");
    } else if (cleaned.match(/=w\d+/)) {
      cleaned = cleaned.replace(/=w\d+[^?&]*/, "=w600-h600-l90-rj");
    }
  } else if (cleaned.includes("i.ytimg.com/vi/")) {
    // Keep hqdefault.jpg intact; upgrade low-res defaults.
    cleaned = cleaned.replace(/\/(default|mqdefault)\.jpg/, "/hqdefault.jpg");
  }
  return cleaned;
}

/**
 * True for URLs that represent authentic user-uploaded playlist artwork
 * (YouTube Studio square thumbnails, Google User Content covers, custom
 * playlist art) rather than auto-generated video-frame thumbnails.
 * Ported from server.ts `isAuthenticCustomUrl` / `extractBestArtworkUrl`'s
 * internal isCustomUrl so the APK picks the same covers the PWA does.
 */
function isCustomArtUrl(u: string): boolean {
  if (!u || typeof u !== "string") return false;
  if (u.startsWith("data:")) return true;
  return (
    u.includes("studio_square_thumbnail") ||
    u.includes("/pl_c/") ||
    u.includes("googleusercontent.com") ||
    u.includes("ggpht.com") ||
    u.includes("yt3.ggpht.com") ||
    u.includes("yt4.ggpht.com") ||
    u.includes("yt3.googleusercontent.com") ||
    u.includes("lh3.googleusercontent.com") ||
    u.includes("play-lh.googleusercontent.com") ||
    u.includes("photos.googleusercontent.com") ||
    u.includes("ytimg.com/pl/") ||
    u.includes("/pl/") ||
    u.includes("/s_p/") ||
    u.includes("ytimg.com/an_webp/") ||
    u.includes("ytimg.com/v2/")
  );
}

/**
 * Pick the best artwork URL out of InnerTube thumbnail candidates — faithful
 * port of server.ts `extractBestArtworkUrl`:
 *   1. square / custom-art candidates first (1:1 artwork beats video frames),
 *      sorted by declared width;
 *   2. any custom-art URL wins over auto-generated frames;
 *   3. everything else falls back to the largest available, high-res formatted.
 * This is what makes custom playlist covers (e.g. "Just Beats") show in the
 * APK instead of an auto-generated video-frame thumbnail.
 */
function pickBestArtwork(
  thumbnails: any,
  fallbackUrl?: string | null,
): string | null {
  if (!thumbnails && !fallbackUrl) return null;

  const candidateUrls: string[] = [];
  const urlOf = (t: any): string => t?.url || t?.src || (typeof t === "string" ? t : "");

  if (typeof thumbnails === "string") {
    candidateUrls.push(thumbnails);
  } else if (Array.isArray(thumbnails)) {
    // 1:1 aspect ratio priority: select square artwork first.
    const squareThumbs = thumbnails.filter((t: any) => {
      const u = urlOf(t);
      if (isCustomArtUrl(u)) return true;
      if (t?.width && t?.height && t.width === t.height) return true;
      return false;
    });
    squareThumbs.sort((a: any, b: any) => (b.width || 0) - (a.width || 0));
    for (const t of squareThumbs) {
      const u = urlOf(t);
      if (u) candidateUrls.push(u);
    }
    // Then other resolutions.
    const otherThumbs = thumbnails.filter((t: any) => !squareThumbs.includes(t));
    otherThumbs.sort((a: any, b: any) => (b.width || 0) - (a.width || 0));
    for (const t of otherThumbs) {
      const u = urlOf(t);
      if (u) candidateUrls.push(u);
    }
  } else if (typeof thumbnails === "object" && thumbnails !== null) {
    // Sequential fallback chain: maxres -> standard -> high -> medium -> default.
    const keys = ["maxres", "standard", "high", "medium", "default"];
    for (const k of keys) {
      if (thumbnails[k]?.url) candidateUrls.push(thumbnails[k].url);
    }
  }

  if (fallbackUrl) candidateUrls.push(fallbackUrl);

  // Custom artwork always wins over auto-generated frames.
  for (const url of candidateUrls) {
    if (isCustomArtUrl(url)) {
      const formatted = formatHighResCover(url);
      if (formatted) return formatted;
    }
  }
  for (const url of candidateUrls) {
    const formatted = formatHighResCover(url);
    if (formatted) return formatted;
  }
  return null;
}

function extractCleanVideoId(idOrUrl: string | undefined | null): string {
  if (!idOrUrl) return "";
  let v = String(idOrUrl).trim();
  // Strip trailing _index if present (like dQw4w9WgXcQ_0)
  if (/^[a-zA-Z0-9_-]{11}_\d+$/.test(v)) {
    return v.split("_")[0];
  }
  if (/^[a-zA-Z0-9_-]{11}$/.test(v)) {
    return v;
  }
  if (v.includes("watch?v=")) {
    const match = v.match(/watch\?v=([a-zA-Z0-9_-]{11})/);
    if (match) return match[1];
  }
  if (v.includes("youtu.be/")) {
    const match = v.match(/youtu\.be\/([a-zA-Z0-9_-]{11})/);
    if (match) return match[1];
  }
  if (v.includes("/embed/")) {
    const match = v.match(/\/embed\/([a-zA-Z0-9_-]{11})/);
    if (match) return match[1];
  }
  const match = v.match(
    /(?:v=|\/vi\/|\/v\/|\/e\/|youtu\.be\/|\/embed\/)([a-zA-Z0-9_-]{11})/,
  );
  if (match) return match[1];
  return v;
}

const stripVL = (id: string): string => String(id || "").trim().replace(/^VL/, "");

/* ------------------------------------------------------------------ */
/* Response collectors (ported from server.ts playlist-items endpoint) */
/* ------------------------------------------------------------------ */

/**
 * Map one InnerTube node to a Track. Handles the three renderer shapes
 * YTMUSIC / TVHTML5 responses use: playlistVideoRenderer (WEB), tileRenderer
 * (TV) and musicResponsiveListItemRenderer (YTMUSIC). Returns null for
 * non-track nodes (continuation rows, menus, headers, …).
 *
 * `idOffset` only affects the fallback id for tracks without a setVideoId —
 * pass the current output length so ids stay unique across batches.
 */
function trackFromNode(obj: any, idOffset = 0): Track | null {
  if (!obj || typeof obj !== "object") return null;

  if (obj.playlistVideoRenderer) {
    const pv = obj.playlistVideoRenderer;
    const vidId = pv.videoId;
    const title = pv.title?.runs?.[0]?.text || pv.title?.simpleText;
    const artist =
      pv.shortBylineText?.runs?.[0]?.text ||
      pv.ownerText?.runs?.[0]?.text ||
      "YouTube Artist";
    const thumbs = pv.thumbnail?.thumbnails;
    const cover =
      thumbs?.slice(-1)?.[0]?.url ||
      (vidId ? `https://i.ytimg.com/vi/${vidId}/hqdefault.jpg` : "");
    const durStr = pv.lengthText?.runs?.[0]?.text || pv.lengthText?.simpleText;
    const setVideoId = pv.playlistSetVideoId;
    if (vidId && title && title !== "Private video" && title !== "Deleted video") {
      return {
        id: setVideoId || `${vidId}_${idOffset}`,
        playlistItemId: setVideoId,
        youtubeVideoId: vidId,
        title,
        artist,
        album: "",
        duration: parseDurationText(durStr),
        coverUrl: formatHighResCover(cover) || cover,
        // NOTE: stream resolution is migrated separately (ic-playback).
        audioUrl: `/api/youtube/stream/${vidId}`,
        genre: "Music",
        playsCount: 0,
      };
    }
    return null;
  }
  if (
    obj.tileRenderer &&
    (obj.tileRenderer.contentType === "TILE_CONTENT_TYPE_VIDEO" ||
      obj.tileRenderer.contentId)
  ) {
    const tr = obj.tileRenderer;
    const vidId =
      tr.contentId || tr.onSelectCommand?.watchEndpoint?.videoId;
    const title =
      tr.metadata?.tileMetadataRenderer?.title?.simpleText ||
      tr.metadata?.tileMetadataRenderer?.title?.runs
        ?.map((s: any) => s.text)
        .join("") ||
      tr.title?.runs?.[0]?.text ||
      tr.title?.simpleText;
    const artist =
      tr.metadata?.tileMetadataRenderer?.lines?.[0]?.lineRenderer?.items?.[0]
        ?.lineItemRenderer?.text?.simpleText ||
      tr.metadata?.tileMetadataRenderer?.lines?.[0]?.lineRenderer?.items?.[0]
        ?.lineItemRenderer?.text?.runs
        ?.map((s: any) => s.text)
        .join("") ||
      "YouTube Artist";
    const thumbs =
      tr.header?.tileHeaderRenderer?.thumbnail?.thumbnails ||
      tr.thumbnail?.thumbnails;
    const cover =
      thumbs?.slice(-1)?.[0]?.url ||
      (vidId ? `https://i.ytimg.com/vi/${vidId}/hqdefault.jpg` : "");
    const ovText =
      tr.header?.tileHeaderRenderer?.thumbnailOverlays?.[0]
        ?.thumbnailOverlayTimeStatusRenderer?.text?.runs?.[0]?.text ||
      tr.header?.tileHeaderRenderer?.thumbnailOverlays?.[0]
        ?.thumbnailOverlayTimeStatusRenderer?.text?.simpleText;

    if (vidId && title && title !== "Private video" && title !== "Deleted video") {
      return {
        id: `${vidId}_${idOffset}`,
        youtubeVideoId: vidId,
        title,
        artist,
        album: "",
        duration: parseDurationText(ovText),
        coverUrl: formatHighResCover(cover) || cover,
        audioUrl: `/api/youtube/stream/${vidId}`,
        genre: "Music",
        playsCount: 0,
      };
    }
    return null;
  }
  if (obj.musicResponsiveListItemRenderer) {
    const renderer = obj.musicResponsiveListItemRenderer;
    const flexCols = renderer.flexColumns || [];
    const title =
      flexCols[0]?.musicResponsiveListItemFlexColumnRenderer?.text?.runs?.[0]
        ?.text;
    const artist =
      flexCols[1]?.musicResponsiveListItemFlexColumnRenderer?.text?.runs?.[0]
        ?.text || "YouTube Artist";
    const vidId =
      renderer.playlistItemData?.videoId ||
      renderer.doubleTapCommand?.watchEndpoint?.videoId ||
      flexCols[0]?.musicResponsiveListItemFlexColumnRenderer?.text?.runs?.[0]
        ?.navigationEndpoint?.watchEndpoint?.videoId;
    const thumbs =
      renderer.thumbnail?.musicThumbnailRenderer?.thumbnail?.thumbnails;
    const cover =
      thumbs?.slice(-1)?.[0]?.url ||
      (vidId ? `https://i.ytimg.com/vi/${vidId}/hqdefault.jpg` : "");
    const durStr =
      renderer.fixedColumns?.[0]?.musicResponsiveListItemFixedColumnRenderer
        ?.text?.runs?.[0]?.text ||
      renderer.lengthText?.runs?.[0]?.text ||
      renderer.lengthText?.simpleText;
    const setVideoId = renderer.playlistItemData?.playlistSetVideoId;

    if (vidId && title && title !== "Private video" && title !== "Deleted video") {
      return {
        id: setVideoId || `${vidId}_${idOffset}`,
        playlistItemId: setVideoId,
        youtubeVideoId: vidId,
        title,
        artist,
        album: "",
        duration: parseDurationText(durStr),
        coverUrl: formatHighResCover(cover) || cover,
        audioUrl: `/api/youtube/stream/${vidId}`,
        genre: "Music",
        playsCount: 0,
      };
    }
  }
  return null;
}

/**
 * Map a flat list of playlist shelf items to tracks. Continuation rows
 * (continuationItemRenderer) and other non-track items map to null and are
 * skipped. `idOffset` keeps fallback ids unique when batches are appended.
 */
function tracksFromItems(items: any[], idOffset = 0): Track[] {
  const out: Track[] = [];
  for (const item of items || []) {
    const track = trackFromNode(item, idOffset + out.length);
    if (track) out.push(track);
  }
  return out;
}

/**
 * Collapse mirror copies of the same playlist entry. Keyed on
 * playlistSetVideoId (the per-entry id YouTube assigns): a legitimate
 * "same video added twice" carries DIFFERENT setVideoIds and survives
 * (verified against live InnerTube), while duplicated shelf copies share one
 * and collapse. Tracks without a setVideoId are kept as-is.
 */
function dedupeByPlaylistEntry(tracks: Track[]): Track[] {
  const seen = new Set<string>();
  return tracks.filter((track) => {
    if (!track.playlistItemId) return true;
    if (seen.has(track.playlistItemId)) return false;
    seen.add(track.playlistItemId);
    return true;
  });
}

/**
 * Is this a genuine playlist ENTRY (as opposed to recommendation content)?
 *
 * YTMUSIC playlist entries always carry playlistItemData.playlistSetVideoId
 * (→ playlistItemId); playlist continuation chains also carry recommendation
 * carousels whose rows map to tracks, but WITHOUT that marker — those extras
 * used to leak into the queue and repeat across batches. Every real entry has
 * the marker (verified 79/79 on a live playlist), so gating continuation and
 * legacy batches on it is safe.
 */
function isPlaylistEntryTrack(track: Track): boolean {
  return !!track.playlistItemId;
}

/**
 * LEGACY full-tree collector — only used when the targeted shelf extraction
 * finds no playlist shelf (unexpected response shapes). The targeted path is
 * preferred because the full-tree walk also picks up recommendation shelves
 * ("Related playlists", "Recommended songs"), which leaked extra songs into
 * playlists and duplicated them when a shelf appeared twice in the response.
 */
function collectTracks(obj: any, out: Track[], d = 0): void {
  if (!obj || typeof obj !== "object" || d > 25) return;
  const track = trackFromNode(obj, out.length);
  if (track) out.push(track);
  if (Array.isArray(obj)) {
    for (const elem of obj) collectTracks(elem, out, d + 1);
  } else {
    for (const key of Object.keys(obj)) {
      if (typeof obj[key] === "object" && obj[key] !== null) {
        collectTracks(obj[key], out, d + 1);
      }
    }
  }
}

/** Collect continuation tokens from a browse response (backend parity). */
function findContinuations(
  obj: any,
  d = 0,
  found: string[] = [],
): string[] {
  if (!obj || d > 25) return found;
  if (obj.continuationEndpoint?.continuationCommand?.token) {
    found.push(obj.continuationEndpoint.continuationCommand.token);
  }
  if (obj.nextContinuationData?.continuation) {
    found.push(obj.nextContinuationData.continuation);
  }
  if (obj.continuationCommand?.token) {
    found.push(obj.continuationCommand.token);
  }
  if (Array.isArray(obj)) {
    for (const it of obj) findContinuations(it, d + 1, found);
  } else if (typeof obj === "object") {
    for (const k of Object.keys(obj)) findContinuations(obj[k], d + 1, found);
  }
  return found;
}

const MAX_CONTINUATION_BATCHES = 30;

/**
 * Browse a playlist id and follow continuation tokens until exhausted.
 * `onBatch` receives each raw response (first response included).
 */
async function browsePlaylistWithContinuations(
  browseId: string,
  onBatch: (data: any) => void,
): Promise<void> {
  let data: any = await innertubeCall("browse", { browseId });
  onBatch(data);
  let tokens = findContinuations(data);
  let batches = 0;
  while (tokens.length > 0 && batches < MAX_CONTINUATION_BATCHES) {
    const token = tokens[0];
    data = await innertubeCall("browse", { token });
    onBatch(data);
    const next = findContinuations(data);
    // Stop if nothing new or the same token repeats (loop guard).
    if (next.length === 0 || next[0] === token) break;
    tokens = next;
    batches++;
  }
}

/* ------------------------------------------------------------------ */
/* Targeted playlist shelf extraction (Nocturne PlaylistParser parity) */
/* ------------------------------------------------------------------ */

/** Renderer keys that mark a playlist shelf in InnerTube responses. */
const PLAYLIST_SHELF_KEYS=["musi...er", "playlistVideoListRenderer"] as const;

/**
 * All sectionListRenderer containers a playlist shelf can live in, in
 * preference order: main tab pane first, then the secondary panel (where
 * anonymous YTMUSIC browses place it), then single-column layouts.
 */
function sectionListsFrom(data: any): any[] {
  const out: any[] = [];
  const contents = data?.contents;
  const columns = [
    contents?.twoColumnBrowseResultsRenderer,
    contents?.singleColumnBrowseResultsRenderer,
  ];
  for (const column of columns) {
    for (const tab of column?.tabs || []) {
      const sl = tab?.tabRenderer?.content?.sectionListRenderer;
      if (sl) out.push(sl);
    }
    const sec = column?.secondaryContents?.sectionListRenderer;
    if (sec) out.push(sec);
  }
  return out;
}

/**
 * Find the playlist's own shelf — the ONLY source of playlist tracks.
 * Prefers a shelf whose playlistId matches the requested id; otherwise the
 * shelf with the most items. Never walks the whole tree, so recommendation
 * shelves ("Related playlists", "Recommended songs", card shelves) are never
 * collected as playlist tracks.
 */
function findPlaylistShelf(
  data: any,
  expectedId: string,
): { shelf: any; sectionList: any } | null {
  let fallback: { shelf: any; sectionList: any; count: number } | null = null;
  for (const sectionList of sectionListsFrom(data)) {
    for (const section of sectionList?.contents || []) {
      for (const key of PLAYLIST_SHELF_KEYS) {
        const shelf = section?.[key];
        if (!shelf || !Array.isArray(shelf.contents)) continue;
        const shelfId = stripVL(shelf.playlistId || "");
        if (shelfId && shelfId === expectedId) {
          return { shelf, sectionList };
        }
        const count = shelf.contents.length;
        if (!fallback || count > fallback.count) {
          fallback = { shelf, sectionList, count };
        }
      }
    }
  }
  return fallback ? { shelf: fallback.shelf, sectionList: fallback.sectionList } : null;
}

/** Last continuationItemRenderer token in a flat item list — the "load more"
 *  row sits at the end of the shelf contents (Nocturne PlaylistParser). */
function lastContinuationToken(items: any[]): string | null {
  for (let i = (items?.length || 0) - 1; i >= 0; i--) {
    const token =
      items[i]?.continuationItemRenderer?.continuationEndpoint?.continuationCommand?.token;
    if (token) return token;
  }
  return null;
}

/** Token from a container's own continuations array (nextContinuationData or
 *  bare continuationCommand shapes). */
function continuationsToken(container: any): string | null {
  for (const cont of container?.continuations || []) {
    const token =
      cont?.nextContinuationData?.continuation ||
      cont?.continuationCommand?.token ||
      cont?.continuationEndpoint?.continuationCommand?.token;
    if (token) return token;
  }
  return null;
}

/**
 * The playlist's own continuation token from the first browse response:
 * 1. A continuationItemRenderer row at the end of the shelf contents (present
 *    when the playlist exceeds one batch).
 * 2. The sectionListRenderer-level continuations (nextContinuationData).
 * Recommendation-shelf tokens are deliberately never considered — following
 * them pulled "Related playlists" content into playlists as extra songs.
 */
function playlistContinuationToken(shelf: any, sectionList: any): string | null {
  return (
    lastContinuationToken(shelf?.contents || []) ||
    continuationsToken(sectionList)
  );
}

/**
 * Parse a playlist continuation response into its item list + next token.
 * Handles the three shapes YouTube uses (Nocturne PlaylistParser parity):
 *   A. onResponseReceivedActions[*].appendContinuationItemsAction.continuationItems
 *      — the modern shape, sent instead of continuationContents
 *   B. continuationContents.musicPlaylistShelfContinuation.contents
 *   C. continuationContents.sectionListContinuation.contents[*].musicShelfRenderer
 *      — track batches arrive as a music shelf; recommendation carousels
 *      (musicCarouselShelfRenderer) are ignored so they never leak in.
 */
function parseContinuationBatch(data: any): { items: any[]; nextToken: string | null } {
  const actions = data?.onResponseReceivedActions;
  if (Array.isArray(actions)) {
    // Collect items from ALL append actions in the response (a batch can mix
    // playlist items with recommendation appends), not just the first action.
    const allItems: any[] = [];
    let token: string | null = null;
    for (const action of actions) {
      const items = action?.appendContinuationItemsAction?.continuationItems;
      if (!Array.isArray(items) || items.length === 0) continue;
      allItems.push(...items);
      const rowToken = lastContinuationToken(items);
      if (rowToken) token = rowToken;
    }
    if (allItems.length > 0) return { items: allItems, nextToken: token };
  }
  const cc = data?.continuationContents;
  if (cc) {
    const shelfCont = cc.musicPlaylistShelfContinuation;
    if (Array.isArray(shelfCont?.contents)) {
      return {
        items: shelfCont.contents,
        nextToken:
          lastContinuationToken(shelfCont.contents) || continuationsToken(shelfCont),
      };
    }
    // TVHTML5 playlist pages continue via playlistVideoListContinuation.
    const tvListCont = cc.playlistVideoListContinuation;
    if (Array.isArray(tvListCont?.contents)) {
      return {
        items: tvListCont.contents,
        nextToken:
          lastContinuationToken(tvListCont.contents) || continuationsToken(tvListCont),
      };
    }
    const sections = cc.sectionListContinuation?.contents;
    if (Array.isArray(sections)) {
      for (const section of sections) {
        const shelf = section?.musicShelfRenderer || section?.musicPlaylistShelfRenderer;
        if (Array.isArray(shelf?.contents)) {
          return {
            items: shelf.contents,
            nextToken:
              lastContinuationToken(shelf.contents) || continuationsToken(shelf),
          };
        }
      }
    }
  }
  return { items: [], nextToken: null };
}

/**
 * Targeted playlist reader (Nocturne-style). Extracts tracks ONLY from the
 * playlist's own shelf and follows ONLY the shelf's own continuation chain —
 * recommendation shelves are never collected, and duplicate shelf copies are
 * collapsed by playlistSetVideoId.
 */
async function readPlaylistTracks(browseId: string): Promise<PlaylistReadResult> {
  const expectedId = stripVL(browseId);
  const data: any = await innertubeCall("browse", { browseId });
  const meta = extractPlaylistMeta(data);

  const shelfInfo = findPlaylistShelf(data, expectedId);
  if (!shelfInfo) {
    // Unknown response shape — fall back to the legacy full-tree walk so
    // unexpected layouts still yield tracks (it may over-collect, hence the
    // warning). The targeted path covers every known YTMUSIC shape.
    console.warn(
      `[oblivion] no playlist shelf found for ${browseId} — legacy full-tree fallback`,
    );
    const tracks: Track[] = [];
    collectTracks(data, tracks);
    let tokens = findContinuations(data);
    let batches = 0;
    while (tokens.length > 0 && batches < MAX_CONTINUATION_BATCHES) {
      const token = tokens[0];
      const nextData: any = await innertubeCall("browse", { token });
      collectTracks(nextData, tracks);
      const next = findContinuations(nextData);
      if (next.length === 0 || next[0] === token) break;
      tokens = next;
      batches++;
    }
    // Gate on the playlist-entry marker: the full-tree walk also picks up
    // recommendation rows (no playlistSetVideoId), which must never join
    // the queue.
    const legacyTracks = tracks.filter(isPlaylistEntryTrack);
    console.log(
      `[oblivion] playlist ${expectedId}: legacy collected ${tracks.length} rows, kept ${legacyTracks.length} playlist entries`,
    );
    return { tracks: dedupeByPlaylistEntry(legacyTracks), ...meta };
  }

  const { shelf, sectionList } = shelfInfo;
  const tracks: Track[] = tracksFromItems(shelf.contents || []);

  let token = playlistContinuationToken(shelf, sectionList);
  const seenTokens = new Set<string>();
  let batches = 0;
  while (token && !seenTokens.has(token) && batches < MAX_CONTINUATION_BATCHES) {
    seenTokens.add(token);
    batches++;
    const contData: any = await innertubeCall("browse", { token });
    const { items, nextToken } = parseContinuationBatch(contData);
    // Only genuine playlist entries survive: recommendation rows carry no
    // playlistSetVideoId marker, so carousel/suggestion content appended to
    // the chain can never join the queue (it used to leak in, duplicated).
    const batchTracks = tracksFromItems(items, tracks.length).filter(
      isPlaylistEntryTrack,
    );
    if (batchTracks.length === 0) {
      // No playlist items in this batch — recommendation content or an
      // exhausted chain. Stop instead of chasing unrelated shelves.
      break;
    }
    tracks.push(...batchTracks);
    token = nextToken;
  }

  if (batches > 0) {
    console.log(
      `[oblivion] playlist ${expectedId}: ${tracks.length} tracks via ${batches} continuation batches`,
    );
  }
  return { tracks: dedupeByPlaylistEntry(tracks), ...meta };
}

/* ------------------------------------------------------------------ */
/* Playlist meta (best-effort header extraction)                       */
/* ------------------------------------------------------------------ */

export interface PlaylistReadResult {
  tracks: Track[];
  title?: string;
  description?: string;
  coverUrl?: string;
  thumbnails?: YouTubeThumbnails;
  itemCount?: number;
  /** Playlist visibility detected from the header (Nocturne PlaylistParser port). */
  privacy?: "PUBLIC" | "UNLISTED" | "PRIVATE";
}

/**
 * Privacy chip detection, ported from Nocturne's PlaylistParser:
 * scan header subtitle/secondSubtitle runs for the keywords
 * UNLISTED / PUBLIC / PRIVATE (case-insensitive) and return the first
 * match, or null when no chip is present.
 */
function detectPrivacyFromRuns(
  runLists: any[],
): "UNLISTED" | "PUBLIC" | "PRIVATE" | null {
  for (const runs of runLists) {
    if (!Array.isArray(runs)) continue;
    for (const run of runs) {
      const t = String(run?.text ?? "").trim();
      if (!t) continue;
      const up = t.toUpperCase();
      // Nocturne checks UNLISTED first, then PUBLIC, then PRIVATE.
      if (up.includes("UNLISTED")) return "UNLISTED";
      if (up.includes("PUBLIC")) return "PUBLIC";
      if (up.includes("PRIVATE")) return "PRIVATE";
    }
  }
  return null;
}

/**
 * Nocturne classifyPrivacyValue: UNLISTED beats PRIVATE beats PUBLIC;
 * GLOBE counts as PUBLIC (the public-globe icon).
 */
function classifyPrivacyValue(
  text: string,
): "PUBLIC" | "UNLISTED" | "PRIVATE" | null {
  const upper = String(text || "").toUpperCase();
  if (upper.includes("UNLISTED")) return "UNLISTED";
  if (upper.includes("PRIVATE")) return "PRIVATE";
  if (upper.includes("PUBLIC") || upper.includes("GLOBE")) return "PUBLIC";
  return null;
}

/**
 * Port of Nocturne extractEnclosingObject, extended: from a pivot index,
 * walk backwards collecting the start positions of the enclosing '{'
 * objects (string-aware, up to three levels). Returns candidate object
 * slices innermost-first — the caller tries them in order and uses the
 * first whose privacy fields resolve, so a selected item's own fields win
 * over sibling options in the same dropdown.
 */
function extractEnclosingObjects(json: string, pivotIndex: number): string[] {
  if (pivotIndex < 0 || pivotIndex >= json.length) return [];
  const starts: number[] = [];
  let depth = 0;
  let inString = false;
  let escape = false;
  // Start at pivotIndex - 1: the marker always begins at a key's opening
  // quote (structurally outside any string), so processing the pivot char
  // itself would toggle inString on and skip every '{' below it.
  let i = pivotIndex - 1;
  while (i >= 0 && starts.length < 3) {
    const ch = json[i];
    if (escape) {
      escape = false;
      i--;
      continue;
    }
    if (ch === "\\") {
      escape = true;
      i--;
      continue;
    }
    if (ch === '"') {
      inString = !inString;
      i--;
      continue;
    }
    if (!inString) {
      if (ch === "}") {
        depth++;
      } else if (ch === "{") {
        if (depth > 0) {
          depth--;
        } else {
          starts.push(i);
        }
      }
    }
    i--;
  }

  // Slice each candidate to its matching '}' (capped for safety).
  return starts.map((start) => {
    const limit = Math.min(json.length, start + 4000);
    let braceDepth = 0;
    let strOpen = false;
    let esc = false;
    let end = Math.min(json.length, pivotIndex + 800);
    for (let j = start; j < limit; j++) {
      const ch = json[j];
      if (esc) {
        esc = false;
        continue;
      }
      if (ch === "\\") {
        esc = true;
        continue;
      }
      if (ch === '"') {
        strOpen = !strOpen;
        continue;
      }
      if (!strOpen) {
        if (ch === "{") {
          braceDepth++;
        } else if (ch === "}") {
          braceDepth--;
          if (braceDepth <= 0) {
            end = j + 1;
            break;
          }
        }
      }
    }
    return json.slice(start, end);
  });
}

/**
 * Robust playlist privacy detection — port of Nocturne's
 * getYouTubePlaylistPrivacy. YTM's current header no longer carries the
 * privacy state in subtitle runs; it lives in the privacy dropdown (the
 * selected item is marked "isSelected": true) and iconType fields. Works
 * on the stringified browse JSON, scoped to the editable-header region,
 * and applies four stages:
 *   1. privacy field of the selected dropdown item
 *   2. explicit playlistPrivacy/privacyStatus field (single distinct value)
 *   3. a single unambiguous PRIVACY_* token
 *   4. iconType hints in the visible header (before the edit affordance)
 * Returns null when nothing resolves (the caller keeps its own default).
 */
function extractPrivacyFromBrowseJson(
  rawJson: string,
): "PUBLIC" | "UNLISTED" | "PRIVATE" | null {
  const editHeaderIdx = rawJson.indexOf("musicEditablePlaylistDetailHeaderRenderer");
  const scopedJson =
    editHeaderIdx >= 0
      ? rawJson.slice(editHeaderIdx, Math.min(rawJson.length, editHeaderIdx + 28000))
      : rawJson.slice(0, 28000);

  // Stop at the shelf boundary so track rows can't pollute the header scan.
  const shelfBoundary = [
    scopedJson.indexOf("musicPlaylistShelfRenderer"),
    scopedJson.indexOf("twoColumnBrowseResultsRenderer"),
  ]
    .filter((idx) => idx > 0)
    .reduce((min, idx) => Math.min(min, idx), scopedJson.length);
  const headerOnlyJson = scopedJson.slice(0, shelfBoundary);

  // 1. Inspect each object containing "isSelected": true / "selected": true.
  const selectedMarkerRegex = /"(?:isSelected|selected)"\s*:\s*true/gi;
  let marker: RegExpExecArray | null;
  while ((marker = selectedMarkerRegex.exec(headerOnlyJson)) !== null) {
    // Try enclosing objects innermost-first: the selected item's own privacy
    // fields win over sibling options in the same dropdown.
    for (const objSlice of extractEnclosingObjects(headerOnlyJson, marker.index)) {
      const privacyFieldRegex =
        /"(?:playlistPrivacy|privacyStatus|privacy|value|iconType|accessibilityLabel|label|text)"\s*:\s*"([^"]*(?:PUBLIC|UNLISTED|PRIVATE|LOCK|GLOBE)[^"]*)"/gi;
      let fm: RegExpExecArray | null;
      while ((fm = privacyFieldRegex.exec(objSlice)) !== null) {
        const classified = classifyPrivacyValue(fm[1]);
        if (classified) return classified;
      }
    }
  }

  // 2. Explicit playlistPrivacy / privacyStatus outside a multi-option dropdown.
  const explicitMatches = [
    ...new Set(
      [...headerOnlyJson.matchAll(/"(?:playlistPrivacy|privacyStatus)"\s*:\s*"(?:PRIVACY_TYPE_)?(PUBLIC|UNLISTED|PRIVATE)"/gi)].map(
        (m) => m[1].toUpperCase(),
      ),
    ),
  ];
  if (explicitMatches.length === 1) return explicitMatches[0] as any;

  // 3. Single unambiguous PRIVACY_* token in the header.
  const privacyTokens = [
    ...new Set(
      [...headerOnlyJson.matchAll(/\bPRIVACY_(?:TYPE_)?(PUBLIC|UNLISTED|PRIVATE)\b/gi)].map(
        (m) => m[1].toUpperCase(),
      ),
    ),
  ];
  if (privacyTokens.length === 1) return privacyTokens[0] as any;

  // 4. iconType hints in the visible header (before the edit affordance).
  const beforeEditFormIdx = headerOnlyJson.indexOf("editHeader");
  const visibleHeaderJson =
    beforeEditFormIdx > 0
      ? headerOnlyJson.slice(0, beforeEditFormIdx)
      : headerOnlyJson;
  for (const m of visibleHeaderJson.matchAll(/"iconType"\s*:\s*"([^"]+)"/g)) {
    const mapped = classifyPrivacyValue(m[1]);
    if (mapped) return mapped;
  }

  return null;
}

function runsToText(runs: any): string {
  if (!runs) return "";
  if (typeof runs === "string") return runs;
  if (Array.isArray(runs)) return runs.map((r) => r?.text || "").join("");
  return "";
}

/**
 * Nocturne wire shapes for playlist covers: musicDetailHeaderRenderer keeps
 * the cover under `thumbnail.croppedSquareThumbnailRenderer`, the editable
 * wrapper nests it under `.header`, and musicResponsiveHeaderRenderer keeps
 * it under `thumbnail.musicThumbnailRenderer`; all end in `.thumbnail.thumbnails`.
 * All candidate arrays are pooled for pickBestArtwork (custom art wins).
 */
function headerThumbs(header: any): any[] {
  const candidateArrays = [
    header?.thumbnail?.croppedSquareThumbnailRenderer?.thumbnail?.thumbnails,
    header?.thumbnail?.musicThumbnailRenderer?.thumbnail?.thumbnails,
    header?.thumbnail?.thumbnail?.thumbnails,
    header?.thumbnail?.thumbnails,
  ];
  const pooled: any[] = [];
  for (const thumbs of candidateArrays) {
    if (!Array.isArray(thumbs)) continue;
    for (const t of thumbs) if (t && !pooled.includes(t)) pooled.push(t);
  }
  return pooled;
}

function extractPlaylistMeta(data: any): {
  title?: string;
  description?: string;
  coverUrl?: string;
  thumbnails?: YouTubeThumbnails;
  itemCount?: number;
  privacy?: "PUBLIC" | "UNLISTED" | "PRIVATE";
} {
  // YTMusic browse returns a music header, not the web playlistHeaderRenderer
  // (Nocturne PlaylistParser shapes): musicDetailHeaderRenderer, the editable
  // wrapper around it, or musicResponsiveHeaderRenderer nested in the browse
  // contents (twoColumnBrowseResultsRenderer -> tabs -> tabRenderer -> content
  // -> sectionListRenderer -> contents).
  const detailHeader =
    data?.header?.musicDetailHeaderRenderer ||
    data?.header?.musicEditablePlaylistDetailHeaderRenderer?.header?.musicDetailHeaderRenderer ||
    data?.header?.musicEditablePlaylistDetailHeaderRenderer?.header;
  const responsiveHeader = detailHeader
    ? undefined
    : findKey(data, "musicResponsiveHeaderRenderer");
  const header =
    detailHeader ||
    responsiveHeader ||
    data?.header?.playlistHeaderRenderer ||
    data?.header?.pageHeaderRenderer;
  const metadata = data?.metadata?.playlistMetadataRenderer;

  // Playlist privacy (port of Nocturne's PlaylistParser): YTM only serves
  // the editable header wrapper for playlists the user owns, and owned
  // playlists default to PRIVATE. A privacy chip ("Public"/"Unlisted"/
  // "Private") inside the header subtitle/secondSubtitle runs overrides
  // that. Every other header shape defaults to PUBLIC.
  const editableWrapper =
    data?.header?.musicEditablePlaylistDetailHeaderRenderer;
  let privacy: "PUBLIC" | "UNLISTED" | "PRIVATE" = "PUBLIC";
  if (editableWrapper) {
    privacy = "PRIVATE";
    const inner = editableWrapper?.header || {};
    const detected = detectPrivacyFromRuns([
      inner?.musicDetailHeaderRenderer?.subtitle?.runs,
      inner?.musicDetailHeaderRenderer?.secondSubtitle?.runs,
      inner?.musicResponsiveHeaderRenderer?.subtitle?.runs,
      inner?.musicResponsiveHeaderRenderer?.secondSubtitle?.runs,
    ]);
    if (detected) privacy = detected;
  }
  // Nocturne's robust detector overrides the run-based chip above: on YTM's
  // current headers the real state lives in the privacy dropdown (selected
  // item) and iconType fields, not the subtitle runs — the old detection
  // missed it and everything showed PUBLIC.
  try {
    const robust = extractPrivacyFromBrowseJson(JSON.stringify(data));
    if (robust) privacy = robust;
  } catch {
    /* keep the header-derived default */
  }

  const title =
    runsToText(header?.title?.runs) ||
    header?.title?.simpleText ||
    metadata?.title ||
    undefined;
  const description =
    runsToText(header?.description?.runs) ||
    runsToText(
      header?.description?.musicDescriptionShelfRenderer?.description?.runs,
    ) ||
    metadata?.description ||
    undefined;

  // Pool every thumbnail shape the header can carry, then let
  // pickBestArtwork prefer custom playlist artwork over auto frames.
  const headerThumbsPooled = headerThumbs(header);
  const coverUrl =
    pickBestArtwork(headerThumbsPooled) ||
    pickBestArtwork(data?.header?.playlistHeaderRenderer?.content?.image?.sources) ||
    pickBestArtwork(data?.header?.pageHeaderRenderer?.content?.image?.sources) ||
    undefined;

  // Item count: YTM playlist headers carry e.g. "123 songs" in text/subtitle.
  let itemCount: number | undefined;
  const countText =
    runsToText(header?.subtitle?.runs) ||
    header?.text?.simpleText ||
    runsToText(header?.text?.runs) ||
    "";
  const countMatch = countText.match(/(\d[\d,\.]*)\s*(song|video|track|episode)/i);
  if (countMatch) itemCount = parseInt(countMatch[1].replace(/[^\d]/g, ""), 10);

  const thumbnails: YouTubeThumbnails | undefined = coverUrl
    ? { high: { url: coverUrl }, default: { url: coverUrl } }
    : undefined;

  return { title, description, coverUrl, thumbnails, itemCount, privacy };
}

/**
 * Client-side radio queue (Nocturne-style radio): YTM's "Up next" automix
 * feed for a seed video via music.getUpNext — no backend required. Returns
 * plain track-shaped objects; on any failure callers fall back to
 * searchClient() or the backend proxy.
 */
export async function fetchRadioTracksClient(
  videoId: string,
  limit = 30,
): Promise<Track[]> {
  const yt = await getYouTubeClient();
  const panel: any = await (yt.music as any).getUpNext(videoId, true);
  const nodes: any[] = Array.isArray(panel?.contents) ? panel.contents : [];
  const out: Track[] = [];
  const seen = new Set<string>();
  for (const n of nodes) {
    const vid = String(n?.video_id || "");
    if (!vid || seen.has(vid) || vid === videoId) continue;
    seen.add(vid);
    const artists = Array.isArray(n?.artists)
      ? n.artists
          .map((a: any) => String(a?.name || "").trim())
          .filter(Boolean)
          .join(", ")
      : "";
    const thumbContents = n?.thumbnail?.contents;
    const thumbUrl =
      Array.isArray(thumbContents) && thumbContents.length
        ? String(thumbContents[thumbContents.length - 1]?.url || "")
        : "";
    out.push({
      id: vid,
      youtubeVideoId: vid,
      youtubeId: vid,
      title: String(n?.title || ""),
      artist: artists || String(n?.author || ""),
      coverUrl: thumbUrl,
      duration: Number(n?.duration?.seconds || 0),
    } as Track);
    if (out.length >= limit) break;
  }
  return out;
}

/* ------------------------------------------------------------------ */
/* READS                                                               */
/* ------------------------------------------------------------------ */

/**
 * Fetch a playlist's tracks client-side (Nocturne style):
 * browse `VL{id}` then bare `{id}` with the YTMUSIC (WEB_REMIX) client,
 * following continuations. Returns tracks plus best-effort playlist meta.
 */
export async function fetchPlaylistTracksClient(
  playlistId: string,
): Promise<PlaylistReadResult> {
  const cleanId = stripVL(playlistId);
  if (!cleanId) throw new Error("Empty playlist id");

  let lastError: unknown = null;
  let anyBrowseSucceeded = false;
  let lastMeta: Omit<PlaylistReadResult, "tracks"> = {};
  for (const browseId of [`VL${cleanId}`, cleanId]) {
    try {
      const result = await readPlaylistTracks(browseId);
      anyBrowseSucceeded = true;
      const { tracks: fetched, ...meta } = result;
      if (fetched.length > 0) return result;
      // 0 tracks for this id variant — keep its meta and try the other
      // variant before giving up (an empty VL{} response previously masked
      // a working bare-id read).
      if (Object.keys(meta).length > 0) lastMeta = meta;
    } catch (err) {
      lastError = err;
    }
  }
  if (anyBrowseSucceeded) {
    // Both id variants answered but yielded no tracks: a genuinely empty
    // playlist (or one whose items are all deleted/private) — not a hard error.
    return { tracks: [], ...lastMeta };
  }
  throw lastError instanceof Error
    ? lastError
    : new Error(`Failed to read playlist ${playlistId}`);
}

/**
 * Fetch the user's YouTube Music playlists client-side
 * (Nocturne: browse FEmusic_liked_playlists with login).
 */
export interface LibraryPlaylist {
  id: string;
  title: string;
  author: string;
  coverUrl: string;
  /** Song count parsed from the row subtitle when present (e.g. "123 songs"). */
  itemCount: number;
}

function parseSongCount(text: string): number {
  const m = text.match(/([\d,.]+)\s*(?:song|track)/i);
  if (!m) return 0;
  const n = parseInt(m[1].replace(/[,.]/g, ""), 10);
  return Number.isFinite(n) ? n : 0;
}

/**
 * Inclusive playlist id filter — ported from server.ts `isValidPlaylistId` so
 * the client-side library returns the same full set the backend does. The old
 * strict /^(PL|RD|OLAK)/ regex dropped playlists whose ids start with FL, UU,
 * MPREb_ or other valid prefixes, which is why some playlists went missing.
 */
function isLikelyYouTubePlaylistId(id: string): boolean {
  if (!id || typeof id !== "string") return false;
  if (id.startsWith("FE")) return false; // library shelf pseudo entries
  if (id.startsWith("UC") && id.length === 24) return false; // channel ids
  if (
    id.startsWith("LL") ||
    id.startsWith("LM") ||
    id.startsWith("WL") ||
    id.startsWith("HL")
  )
    return false;
  if (/^[a-zA-Z0-9_-]{11}$/.test(id)) return false; // bare video id
  if (
    id.startsWith("PL") ||
    id.startsWith("PLS") ||
    id.startsWith("OLAK5uy_") ||
    id.startsWith("RD") ||
    id.startsWith("MPREb_") ||
    id.startsWith("FL") ||
    id.startsWith("UU") ||
    id.startsWith("pl_custom_")
  ) {
    return true;
  }
  // Any other long id is a real playlist (matches backend behaviour).
  return id.length >= 12 && /^[a-zA-Z0-9_-]+$/.test(id);
}

/**
 * Pull the best thumbnail URL out of the many thumbnail nesting shapes InnerTube
 * uses across renderer types (musicThumbnailRenderer / croppedSquareThumbnail
 * Renderer / thumbnail.thumbnails / tileHeaderRenderer). All candidate arrays
 * are pooled and run through pickBestArtwork so custom playlist artwork wins
 * over auto-generated video frames (matches server.ts behaviour).
 */
function thumbsFrom(node: any): string {
  const candidateArrays = [
    node?.thumbnailRenderer?.musicThumbnailRenderer?.thumbnail?.thumbnails,
    node?.thumbnail?.musicThumbnailRenderer?.thumbnail?.thumbnails,
    node?.thumbnailRenderer?.croppedSquareThumbnailRenderer?.thumbnail?.thumbnails,
    node?.thumbnailRenderer?.thumbnail?.thumbnails,
    node?.thumbnail?.thumbnail?.thumbnails,
    node?.thumbnail?.thumbnails,
    node?.header?.tileHeaderRenderer?.thumbnail?.thumbnails,
    node?.image?.sources,
  ].filter((a) => Array.isArray(a) && a.length > 0);

  const pooled: any[] = [];
  for (const arr of candidateArrays) {
    for (const t of arr) if (t && !pooled.includes(t)) pooled.push(t);
  }
  return pickBestArtwork(pooled) || "";
}

/**
 * Normalise one playlist row and push it (deduped by id). Takes already-extracted
 * fields so every renderer shape can funnel through the same validation.
 */
function pushLibraryPlaylist(
  rawId: string,
  title: string,
  author: string,
  cover: string,
  out: LibraryPlaylist[],
  seen: Set<string>,
): void {
  const id = stripVL(rawId || "");
  if (id && title && isLikelyYouTubePlaylistId(id) && !seen.has(id)) {
    seen.add(id);
    out.push({
      id,
      title,
      author,
      coverUrl: formatHighResCover(cover) || cover,
      itemCount: parseSongCount(author),
    });
  }
}

/**
 * Depth-limited recursive walk that collects playlist rows from ANY shape in an
 * InnerTube browse/continuation response. Mirrors server.ts collectItems so the
 * client-side library sees the same renderer coverage the backend did:
 * musicTwoRowItem, gridPlaylist, playlist, compactPlaylist, musicCardShelf,
 * musicResponsiveListItem, TV tileRenderer and the modern lockupViewModel.
 */
function collectLibraryPlaylists(
  obj: any,
  out: LibraryPlaylist[],
  seen: Set<string>,
  d = 0,
): void {
  if (!obj || typeof obj !== "object" || d > 25) return;

  // Recommendation carousels carry playlists the user never added (stray rows
  // like "Out of Sync" — game/OST playlists suggested from listening habits).
  // The user's own library playlists live in the shelf/grid containers these
  // library endpoints return, so carousels with recommendation-style titles
  // are skipped entirely. Skips are logged for diagnosis.
  if (obj.musicCarouselShelfRenderer) {
    const carousel = obj.musicCarouselShelfRenderer;
    const headerTitle =
      carousel?.header?.musicCarouselShelfHeaderBasicRenderer?.title ||
      carousel?.header?.musicCarouselShelfHeaderBylineRenderer?.title;
    const cTitle =
      runsToText(headerTitle?.runs) || headerTitle?.simpleText || "";
    if (
      /recommend|similar|suggestion|more (like|of|from)|listen again|inspired by|for you|radio/i.test(
        cTitle,
      )
    ) {
      console.log(
        `[oblivion] library: skipping recommendation carousel "${cTitle}"`,
      );
      return;
    }
  }

  const title = (item: any) =>
    runsToText(item?.title?.runs) || item?.title?.simpleText || "";
  const subtitle = (item: any) =>
    runsToText(item?.subtitle?.runs) ||
    item?.subtitle?.simpleText ||
    runsToText(item?.itemCountText?.runs) ||
    item?.itemCountText?.simpleText ||
    "";

  // musicTwoRowItemRenderer — the library shelf row shape.
  if (obj.musicTwoRowItemRenderer) {
    const item = obj.musicTwoRowItemRenderer;
    pushLibraryPlaylist(
      item.browseId ||
        item.navigationEndpoint?.browseEndpoint?.browseId ||
        item.onTap?.innertubeCommand?.browseEndpoint?.browseId ||
        "",
      title(item),
      subtitle(item),
      thumbsFrom(item),
      out,
      seen,
    );
  }

  // gridPlaylistRenderer — library grid tiles (used by some shelves/layouts).
  if (obj.gridPlaylistRenderer) {
    const item = obj.gridPlaylistRenderer;
    pushLibraryPlaylist(
      item.playlistId ||
        item.navigationEndpoint?.browseEndpoint?.browseId ||
        item.endpoint?.onTap?.innertubeCommand?.browseEndpoint?.browseId ||
        "",
      title(item),
      subtitle(item),
      thumbsFrom(item),
      out,
      seen,
    );
  }

  // playlistRenderer — web-shaped playlist rows (fallback layout).
  if (obj.playlistRenderer) {
    const item = obj.playlistRenderer;
    pushLibraryPlaylist(
      item.playlistId || "",
      title(item),
      subtitle(item),
      thumbsFrom(item),
      out,
      seen,
    );
  }

  // compactPlaylistRenderer — compact library rows.
  if (obj.compactPlaylistRenderer) {
    const item = obj.compactPlaylistRenderer;
    pushLibraryPlaylist(
      item.playlistId ||
        item.navigationEndpoint?.browseEndpoint?.browseId ||
        "",
      title(item),
      subtitle(item),
      thumbsFrom(item),
      out,
      seen,
    );
  }

  // musicCardShelfRenderer — card-shelf wrappers (playlist id lives on the
  // title run's navigation endpoint or the shelf's own navigation).
  if (obj.musicCardShelfRenderer) {
    const item = obj.musicCardShelfRenderer;
    pushLibraryPlaylist(
      item.navigationEndpoint?.browseEndpoint?.browseId ||
        item.title?.runs?.[0]?.navigationEndpoint?.browseEndpoint?.browseId ||
        "",
      title(item),
      subtitle(item),
      thumbsFrom(item),
      out,
      seen,
    );
  }

  // musicResponsiveListItemRenderer — library rows laid out as list items;
  // title/artist live in the flex columns, not on title/subtitle.
  if (obj.musicResponsiveListItemRenderer) {
    const item = obj.musicResponsiveListItemRenderer;
    const flex0 =
      item.flexColumns?.[0]?.musicResponsiveListItemFlexColumnRenderer?.text;
    const flex1 =
      item.flexColumns?.[1]?.musicResponsiveListItemFlexColumnRenderer?.text;
    pushLibraryPlaylist(
      item.navigationEndpoint?.browseEndpoint?.browseId ||
        item.playlistId ||
        flex0?.runs?.[0]?.navigationEndpoint?.browseEndpoint?.browseId ||
        "",
      runsToText(flex0?.runs) || flex0?.simpleText || "",
      runsToText(flex1?.runs) || flex1?.simpleText || "",
      thumbsFrom(item),
      out,
      seen,
    );
  }

  // tileRenderer — TVHTML5-style tiles (backend parity).
  if (obj.tileRenderer) {
    const item = obj.tileRenderer;
    pushLibraryPlaylist(
      item.contentId ||
        item.onSelectCommand?.browseEndpoint?.browseId ||
        item.onSelectCommand?.watchEndpoint?.playlistId ||
        "",
      item.metadata?.tileMetadataRenderer?.title?.simpleText ||
        item.header?.tileHeaderRenderer?.title?.simpleText ||
        item.title?.simpleText ||
        "",
      item.metadata?.tileMetadataRenderer?.lines?.[0]?.lineRenderer?.items?.[0]
        ?.lineItemRenderer?.text?.runs?.map((s: any) => s.text).join("") ||
        item.subtitle?.simpleText ||
        "",
      thumbsFrom(item),
      out,
      seen,
    );
  }

  // lockupViewModel — modern YouTube playlist tiles. Bare 11-char video ids are
  // rejected downstream by isLikelyYouTubePlaylistId, so only real playlists land.
  if (obj.lockupViewModel) {
    const item = obj.lockupViewModel;
    const sources = item.image?.sources || [];
    pushLibraryPlaylist(
      item.contentId || "",
      item.metadata?.lockupMetadataViewModel?.title?.content || "",
      "",
      sources[sources.length - 1]?.url || sources[0]?.url || "",
      out,
      seen,
    );
  }

  if (Array.isArray(obj)) {
    for (const elem of obj) collectLibraryPlaylists(elem, out, seen, d + 1);
  } else {
    for (const key of Object.keys(obj)) {
      if (typeof obj[key] === "object" && obj[key] !== null) {
        collectLibraryPlaylists(obj[key], out, seen, d + 1);
      }
    }
  }
}

/**
 * Fetch the user's YouTube Music playlists client-side.
 *
 * Verified against live InnerTube (Dec 2026): `FEmusic_library_playlists` and
 * `FEmusic_library_corpus_playlists` now return HTTP 400 on EVERY client — they
 * no longer exist — so the previous code silently fetched nothing but
 * `FEmusic_liked_playlists` (the "liked" shelf), which is why the library was
 * stuck showing only liked playlists. The real library endpoints below are all
 * verified VALID (they answer a needs-auth wall anonymously, not a 400):
 *   - FEmusic_liked_playlists  → liked/subscribed playlists (always worked)
 *   - FEmusic_library_landing  → the YTM library landing page (youtubei.js
 *                                getLibrary() uses this) incl. the playlists shelf
 *   - FElibrary / FEplaylist_aggregation → YouTube-side library + playlist
 *                                aggregation (what the backend's TVHTML5 query hit)
 * The two FEmusic_* shelves are tried on YTMUSIC first, falling back to
 * ANDROID/IOS, stopping at the first client that yields rows. The two FE*
 * shelves are tried on the TV client (www.youtube.com wire contract — see
 * nativeFetch.alignNocturneContract) and then merged with whatever YTMUSIC
 * returns, because those two clients surface DIFFERENT playlists there; the
 * TV group is what recovers the library playlists the music shelves miss.
 * A shelf that fails is skipped, never fatal.
 */
export async function fetchLibraryPlaylistsClient(): Promise<LibraryPlaylist[]> {
  const playlists: LibraryPlaylist[] = [];
  const seen = new Set<string>();
  // YouTube Music library shelves (WEB_REMIX wire client) — the same source
  // the backend's WEB_REMIX/ANDROID_MUSIC query groups hit.
  const MUSIC_SHELVES = [
    "FEmusic_liked_playlists",
    "FEmusic_library_landing",
  ];
  // YouTube-side aggregation shelves — the backend's TVHTML5 query group
  // (server.ts fetchYouTubeMusicLibraryPlaylists). These need the TV client,
  // which nativeFetch routes to www.youtube.com with a www-bound SAPISIDHASH,
  // and they return library playlists the music shelves miss — the source of
  // the playlists that only showed up on the PWA.
  const TV_SHELVES = [
    "FElibrary",
    "FEplaylist_aggregation",
  ];

  const fetchShelf = async (
    browseId: string,
    clients: string[],
    stopOnFirstSuccess: boolean,
  ) => {
    const before = playlists.length;
    for (const client of clients) {
      try {
        let data: any = await innertubeCall("browse", { browseId, client });
        collectLibraryPlaylists(data, playlists, seen);
        let tokens = findContinuations(data);
        let batches = 0;
        while (tokens.length > 0 && batches < MAX_CONTINUATION_BATCHES) {
          data = await innertubeCall("browse", { token: tokens[0], client });
          collectLibraryPlaylists(data, playlists, seen);
          const next = findContinuations(data);
          if (next.length === 0 || next[0] === tokens[0]) break;
          tokens = next;
          batches++;
        }
        // Music shelves: once a client yielded rows the others would return the
        // same underlying playlists — stop to keep the load fast. TV shelves:
        // never stop early — TV and the music client return DIFFERENT rows
        // there, and merging both is the point.
        if (stopOnFirstSuccess && playlists.length > before) break;
      } catch {
        // A shelf/client that fails must not hide the playlists the others return.
      }
    }
    console.log(
      `[oblivion] library "${browseId}": +${playlists.length - before} (total ${playlists.length})`,
    );
  };

  for (const browseId of MUSIC_SHELVES) {
    // innertubeCall spreads the payload AFTER client:"YTMUSIC", so a client key
    // passed here overrides the default client for that call.
    await fetchShelf(browseId, ["YTMUSIC", "ANDROID", "IOS"], true);
  }
  for (const browseId of TV_SHELVES) {
    await fetchShelf(browseId, ["TV", "YTMUSIC"], false);
  }
  console.log(`[oblivion] library fetch complete: ${playlists.length} playlists`);
  return playlists;
}

/* ------------------------------------------------------------------ */
/* Search (YTMUSIC /search endpoint)                                   */
/* ------------------------------------------------------------------ */

export interface ClientSearchItem {
  id: string;
  youtubeVideoId?: string;
  playlistId?: string;
  channelId?: string;
  title: string;
  artist: string;
  coverUrl: string;
  type: "track" | "album" | "artist" | "playlist";
}

const SEARCH_TYPE_MAP: Record<string, string> = {
  track: "song",
  songs: "song",
  album: "album",
  albums: "album",
  artist: "artist",
  artists: "artist",
  playlist: "playlist",
  playlists: "playlist",
};

function thumbUrl(node: any): string {
  try {
    const contents = node?.contents;
    if (Array.isArray(contents) && contents.length > 0) {
      return contents[contents.length - 1]?.url || "";
    }
  } catch {}
  return "";
}

function endpointIds(node: any): { videoId?: string; browseId?: string } {
  const payload = node?.payload ?? {};
  return {
    videoId: payload?.watchEndpoint?.videoId,
    browseId: payload?.browseEndpoint?.browseId,
  };
}

function collectSearchItems(nodes: any, out: ClientSearchItem[], d = 0): void {
  if (!nodes || d > 6) return;
  const list = Array.isArray(nodes) ? nodes : [nodes];
  for (const node of list) {
    if (!node) continue;

    // MusicResponsiveListItem (shelf row: songs/albums/artists/playlists tabs)
    if (typeof node.item_type === "string" && node.id) {
      const itemType = node.item_type;
      const type: ClientSearchItem["type"] =
        itemType === "album"
          ? "album"
          : itemType === "artist" || itemType === "library_artist"
            ? "artist"
            : itemType === "playlist"
              ? "playlist"
              : "track";
      const { videoId, browseId } = endpointIds(node.endpoint);
      const flex = Array.isArray(node.flex_columns) ? node.flex_columns : [];
      const col0 = flex[0]?.title?.toString?.() || "";
      const col1 = flex[1]?.title?.toString?.() || "";
      const title = node.title || col0;
      out.push({
        id: node.id,
        youtubeVideoId: type === "track" ? videoId || node.id : undefined,
        playlistId: type === "album" ? browseId || node.id : undefined,
        channelId: type === "artist" ? browseId || node.id : undefined,
        title,
        artist: col1 || (col0 && col0 !== title ? col0 : ""),
        coverUrl: thumbUrl(node.thumbnail),
        type,
      });
      continue;
    }

    // MusicCardShelf (single card: title/subtitle/thumbnail/on_tap)
    if (node.on_tap) {
      const title = node.title?.toString?.() || "";
      const subtitle = node.subtitle?.toString?.() || "";
      const { videoId, browseId } = endpointIds(node.on_tap);
      const type: ClientSearchItem["type"] = browseId && !videoId ? "album" : "track";
      if (title) {
        out.push({
          id: videoId || browseId || title,
          youtubeVideoId: videoId,
          playlistId: type === "album" ? browseId : undefined,
          title,
          artist: subtitle,
          coverUrl: thumbUrl(node.thumbnail),
          type,
        });
      }
      continue;
    }

    // Recurse into containers (MusicShelf, ItemSection, TabbedSearchResults…)
    if (node.contents) {
      collectSearchItems(node.contents, out, d + 1);
    }
  }
}

/**
 * Client-side InnerTube search (Nocturne style). Returns items shaped like
 * the backend /api/youtube/search results so SearchView needs no rework.
 */
export async function searchClient(
  query: string,
  type: string = "all",
): Promise<ClientSearchItem[]> {
  const yt = await getYouTubeClient();
  const mapped = SEARCH_TYPE_MAP[String(type || "all").toLowerCase()];
  const search: any = mapped
    ? await yt.music.search(query, { type: mapped as any })
    : await yt.music.search(query, {});
  const out: ClientSearchItem[] = [];
  collectSearchItems(search?.contents, out);
  // Dedupe by id, keeping first occurrence.
  const seen = new Set<string>();
  return out.filter((item) => {
    const key = `${item.type}:${item.youtubeVideoId || item.playlistId || item.id}`;
    if (!key || seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

/* ------------------------------------------------------------------ */
/* WRITES (all via browse/edit_playlist unless noted)                  */
/* ------------------------------------------------------------------ */

async function editPlaylist(
  playlistId: string,
  actions: Record<string, unknown>[],
): Promise<any> {
  return innertubeCall("browse/edit_playlist", {
    playlistId: stripVL(playlistId),
    actions,
  });
}

/** Add a track to a playlist (Nocturne: ACTION_ADD_VIDEO + addedVideoId). */
export async function addTrackClient(
  playlistId: string,
  videoId: string,
): Promise<void> {
  const vid = extractCleanVideoId(videoId);
  if (!vid) throw new Error("Invalid video id");
  await editPlaylist(playlistId, [
    { action: "ACTION_ADD_VIDEO", addedVideoId: vid },
  ]);
}

/** Resolve a track's setVideoId by browsing the playlist. */
async function resolveSetVideoId(
  playlistId: string,
  videoId: string,
): Promise<string> {
  const { tracks } = await fetchPlaylistTracksClient(playlistId);
  const match = tracks.find(
    (t) => t.youtubeVideoId === videoId || t.id === videoId,
  );
  if (match?.playlistItemId) return match.playlistItemId;
  throw new Error(
    `Could not resolve setVideoId for ${videoId} in playlist ${playlistId}`,
  );
}

/**
 * Remove a track (Nocturne: ACTION_REMOVE_VIDEO + removedVideoId + setVideoId).
 * setVideoId is required by InnerTube; resolved automatically when missing.
 */
export async function removeTrackClient(
  playlistId: string,
  videoId: string,
  setVideoId?: string | null,
): Promise<void> {
  const vid = extractCleanVideoId(videoId);
  if (!vid) throw new Error("Invalid video id");
  let svid = setVideoId && setVideoId.trim() ? setVideoId.trim() : null;
  if (!svid) {
    // Track ids of the form "{vid}_{idx}" are fallbacks, not setVideoIds.
    if (!/^[\w-]+$/.test(videoId) || /_/.test(videoId)) {
      svid = await resolveSetVideoId(playlistId, vid);
    } else {
      svid = await resolveSetVideoId(playlistId, vid);
    }
  }
  await editPlaylist(playlistId, [
    {
      action: "ACTION_REMOVE_VIDEO",
      removedVideoId: vid,
      setVideoId: svid,
    },
  ]);
}

/**
 * Move a playlist item before another item (Nocturne:
 * ACTION_MOVE_VIDEO_BEFORE + setVideoId + movedSetVideoIdSuccessor).
 * Omitting the successor moves the item to the end.
 */
export async function moveTrackClient(
  playlistId: string,
  setVideoId: string,
  successorSetVideoId?: string | null,
): Promise<void> {
  if (!setVideoId) throw new Error("Missing setVideoId for move");
  const action: Record<string, unknown> = {
    action: "ACTION_MOVE_VIDEO_BEFORE",
    setVideoId,
  };
  if (successorSetVideoId) {
    action.movedSetVideoIdSuccessor = successorSetVideoId;
  }
  await editPlaylist(playlistId, [action]);
}

/**
 * Apply a full desired order to a playlist using ACTION_MOVE_VIDEO_BEFORE.
 *
 * Algorithm: process positions left-to-right; at each position, if the wrong
 * item sits there, move the desired item before the current occupant (which
 * shifts the occupant to position+1). Each misplaced item costs one InnerTube
 * call; a single drag-and-drop typically costs one move.
 */
export async function reorderTracksClient(
  playlistId: string,
  desiredTracks: Track[],
): Promise<void> {
  const current = await fetchPlaylistTracksClient(playlistId);
  const currentOrder = current.tracks
    .filter((t) => t.playlistItemId)
    .map((t) => t.playlistItemId as string);
  if (currentOrder.length === 0) return;

  // Resolve desired setVideoIds against the current playlist.
  const byVideo = new Map<string, string>();
  for (const t of current.tracks) {
    if (t.playlistItemId && t.youtubeVideoId) {
      byVideo.set(t.youtubeVideoId, t.playlistItemId);
    }
  }
  const target: string[] = [];
  const seen = new Set<string>();
  for (const t of desiredTracks) {
    const svid =
      (t.playlistItemId && currentOrder.includes(t.playlistItemId)
        ? t.playlistItemId
        : undefined) ||
      (t.youtubeVideoId ? byVideo.get(t.youtubeVideoId) : undefined) ||
      (t.id && currentOrder.includes(t.id) ? t.id : undefined);
    if (svid && !seen.has(svid)) {
      seen.add(svid);
      target.push(svid);
    }
  }

  const order = [...currentOrder];
  for (let i = 0; i < target.length && i < order.length; i++) {
    if (order[i] === target[i]) continue;
    const vid = target[i];
    const successor = order[i]; // current occupant shifts to i+1
    await moveTrackClient(playlistId, vid, successor);
    const from = order.indexOf(vid);
    if (from !== -1) order.splice(from, 1);
    order.splice(i, 0, vid);
  }
}

export interface PlaylistDetailsChanges {
  title?: string;
  description?: string;
  privacy?: "PUBLIC" | "UNLISTED" | "PRIVATE" | string;
}

/**
 * Rename / re-describe / change privacy (Nocturne:
 * ACTION_SET_PLAYLIST_NAME / _DESCRIPTION / _PRIVACY, privacy UPPERCASE).
 */
export async function editPlaylistDetailsClient(
  playlistId: string,
  changes: PlaylistDetailsChanges,
): Promise<void> {
  const actions: Record<string, unknown>[] = [];
  if (changes.title !== undefined && changes.title !== null) {
    actions.push({
      action: "ACTION_SET_PLAYLIST_NAME",
      playlistName: changes.title,
    });
  }
  if (changes.description !== undefined && changes.description !== null) {
    actions.push({
      action: "ACTION_SET_PLAYLIST_DESCRIPTION",
      playlistDescription: changes.description,
    });
  }
  if (changes.privacy) {
    actions.push({
      action: "ACTION_SET_PLAYLIST_PRIVACY",
      playlistPrivacy: String(changes.privacy).toUpperCase(),
    });
  }
  if (actions.length === 0) return;
  await editPlaylist(playlistId, actions);
}

export interface CreatePlaylistOptions {
  description?: string;
  privacy?: "PUBLIC" | "UNLISTED" | "PRIVATE" | string;
  videoIds?: string[];
}

/**
 * Create a playlist (Nocturne: playlist/create {title, videoIds}).
 * Privacy is applied afterwards via ACTION_SET_PLAYLIST_PRIVACY — matching
 * Nocturne's create→edit flow (playlist/create ignores privacyStatus).
 * Returns the new playlist id.
 */
export async function createPlaylistClient(
  title: string,
  options: CreatePlaylistOptions = {},
): Promise<string> {
  const payload: Record<string, unknown> = { title };
  if (options.description) payload.description = options.description;
  if (options.videoIds?.length) {
    payload.videoIds = options.videoIds.map(extractCleanVideoId);
  }
  const data = await innertubeCall("playlist/create", payload);

  const playlistId: string | undefined =
    data?.playlistId ||
    data?.playlist?.playlistId ||
    data?.playlist?.id ||
    (typeof JSON.stringify(data) === "string"
      ? JSON.stringify(data).match(/"(PL[A-Za-z0-9_-]{10,})"/)?.[1]
      : undefined);
  if (!playlistId) {
    throw new Error("InnerTube playlist/create returned no playlistId");
  }

  if (options.privacy && options.privacy.toUpperCase() !== "PUBLIC") {
    try {
      await editPlaylistDetailsClient(playlistId, { privacy: options.privacy });
    } catch {
      // Privacy is cosmetic; the playlist exists either way.
    }
  }
  return playlistId;
}

/** Delete a playlist (InnerTube playlist/delete {playlistId}). */
export async function deletePlaylistClient(playlistId: string): Promise<void> {
  await innertubeCall("playlist/delete", { playlistId: stripVL(playlistId) });
}