/**
 * Offline playlist downloads — keeps local copies of playlist tracks so they
 * can be played without a network connection.
 *
 * How it works:
 *  - Stream resolution: InnerTube `player` endpoint, trying several clients
 *    (IOS first — it often returns direct googlevideo.com URLs — then
 *    ANDROID/WEB/MWEB/TV). signatureCipher formats are deciphered with a
 *    lazily-built youtubei.js Player, routed through NativeHttp on device.
 *  - Transfer: NativeHttp.downloadToFile streams the bytes straight to
 *    getFilesDir()/downloads/<playlistId>/<videoId>.m4a (no base64 through
 *    the JS bridge). @capacitor/filesystem reads the files back for playback
 *    and removes them for "Remove Download".
 *  - Index: a small JSON blob in localStorage (OBLIVION_PLAYLIST_DOWNLOADS_V1)
 *    maps playlistId -> { status, progress, tracks: {videoId -> fileInfo} }.
 *  - Sync: every playlist mutation funnels through this module's job chain so
 *    the local copy tracks YouTube — added songs download immediately,
 *    removed songs are deleted, a deleted playlist wipes its directory.
 *  - Playback: Player.tsx asks findLocalTrack(videoId) before loading a track;
 *    a hit switches the engine to a local <audio> adapter (see localAudioAdapter).
 *
 * Native-only: on web/PWA every entry point is a no-op.
 */

import { Directory, Filesystem } from "@capacitor/filesystem";
import { Track } from "../types";
import { NativeHttp, isNativePlatform } from "./nativeFetch";

/* ------------------------------------------------------------------ */
/* Types + index persistence                                           */
/* ------------------------------------------------------------------ */

export interface DownloadedTrackInfo {
  videoId: string;
  title: string;
  artist: string;
  /** Track duration in seconds (from playlist metadata). */
  duration: number;
  /** Relative path under Directory.Data, e.g. downloads/PLxyz/abc123.m4a */
  fileName: string;
  size: number;
  downloadedAt: number;
}

export type PlaylistDownloadStatus =
  | "downloading" // queue still running (or interrupted — resume picks it up)
  | "complete" // every track downloaded
  | "partial" // queue finished, some tracks failed
  | "error" // nothing could be downloaded
  | "cancelled"; // user cancelled; completed tracks are kept, partial file deleted

export interface PlaylistDownloadState {
  playlistId: string;
  title: string;
  status: PlaylistDownloadStatus;
  total: number;
  done: number;
  failed: number;
  /** Title of the track currently being downloaded (while status=downloading). */
  currentTitle?: string;
  startedAt: number;
  completedAt?: number;
  /** Snapshot of the playlist used to build the queue (enables resume). */
  pendingTracks?: { videoId: string; title: string; artist: string; duration: number }[];
  tracks: Record<string, DownloadedTrackInfo>;
  errors: Record<string, string>;
}

type DownloadIndex = Record<string, PlaylistDownloadState>;

const INDEX_KEY = "OBLIVION_PLAYLIST_DOWNLOADS_V1";
const DOWNLOAD_ROOT = "downloads";
/** Hard cap per file — long DJ mixes could otherwise eat the disk. */
const MAX_FILE_BYTES = 80 * 1024 * 1024;

let indexCache: DownloadIndex | null = null;
let indexVersion = 0;

type Listener = () => void;
const listeners = new Set<Listener>();

function loadIndex(): DownloadIndex {
  if (indexCache) return indexCache;
  try {
    const raw = localStorage.getItem(INDEX_KEY);
    indexCache = raw ? (JSON.parse(raw) as DownloadIndex) : {};
  } catch {
    indexCache = {};
  }
  return indexCache;
}

function persistIndex() {
  indexVersion++;
  try {
    localStorage.setItem(INDEX_KEY, JSON.stringify(indexCache || {}));
  } catch (e) {
    console.warn("[playlistDownloads] failed to persist index:", e);
  }
  emit();
}

function emit() {
  for (const fn of Array.from(listeners)) {
    try {
      fn();
    } catch (e) {
      console.warn("[playlistDownloads] listener error:", e);
    }
  }
  try {
    window.dispatchEvent(new Event("oblivion-downloads-changed"));
  } catch {}
}

/** Subscribe to index changes (for React components). Returns unsubscribe. */
export function subscribePlaylistDownloads(fn: Listener): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

/** Monotonic version counter — usable with useSyncExternalStore snapshots. */
export function getDownloadsVersion(): number {
  return indexVersion;
}

/* ------------------------------------------------------------------ */
/* Public queries                                                      */
/* ------------------------------------------------------------------ */

export function isDownloadsAvailable(): boolean {
  return isNativePlatform();
}

export function getDownloadState(playlistId: string): PlaylistDownloadState | null {
  if (!playlistId) return null;
  return loadIndex()[playlistId] || null;
}

export function getAllDownloadStates(): PlaylistDownloadState[] {
  return Object.values(loadIndex());
}

/** True when a playlist has a completed (or partial) offline copy. */
export function isPlaylistDownloaded(playlistId: string): boolean {
  const st = getDownloadState(playlistId);
  return !!st && (st.status === "complete" || st.status === "partial") && st.done > 0;
}

/** Locate a downloaded track across all downloaded playlists (for playback). */
export function findLocalTrack(
  videoId: string,
): { playlistId: string; info: DownloadedTrackInfo } | null {
  if (!videoId || !isNativePlatform()) return null;
  const idx = loadIndex();
  for (const [playlistId, st] of Object.entries(idx)) {
    const info = st.tracks?.[videoId];
    if (info) return { playlistId, info };
  }
  return null;
}

/** Total local footprint in bytes (for diagnostics/settings). */
export function getDownloadedBytes(): number {
  let sum = 0;
  for (const st of Object.values(loadIndex())) {
    for (const t of Object.values(st.tracks || {})) sum += t.size || 0;
  }
  return sum;
}

/* ------------------------------------------------------------------ */
/* Helpers                                                             */
/* ------------------------------------------------------------------ */

function sanitizeId(id: string): string {
  return String(id || "")
    .replace(/^VL/, "")
    .replace(/[^A-Za-z0-9_-]/g, "_");
}

function cleanVideoId(raw: string): string {
  const s = String(raw || "");
  const matches = s.match(/[A-Za-z0-9_-]{11}/g);
  return matches ? matches[matches.length - 1] : "";
}

function extForMime(mime: string): string {
  if (/webm/i.test(mime)) return "webm";
  if (/audio\/mp4|mp4a/i.test(mime)) return "m4a";
  return "m4a";
}

export interface ResolvedStream {
  url: string;
  mimeType: string;
  size: number;
}

/** Race a promise against a timeout so a hung request can't freeze the queue. */
function withTimeout<T>(p: Promise<T>, ms: number, label: string): Promise<T> {
  return Promise.race([
    p,
    new Promise<T>((_, reject) =>
      setTimeout(
        () => reject(new Error(`${label} timed out after ${Math.round(ms / 1000)}s`)),
        ms,
      ),
    ),
  ]);
}

/**
 * Like withTimeout, but also bails out early when the playlist is cancelled,
 * so Cancel can interrupt a hung stream resolution instead of waiting out the
 * full timeout. The rejection is caught by downloadOneTrack, which checks the
 * cancel flag and turns it into a cancelled result.
 */
function withCancelTimeout<T>(p: Promise<T>, ms: number, playlistId: string, label: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    let settled = false;
    const finish = (fn: () => void) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      clearInterval(poll);
      fn();
    };
    const timer = setTimeout(
      () => finish(() => reject(new Error(`${label} timed out after ${Math.round(ms / 1000)}s`))),
      ms,
    );
    const poll = setInterval(() => {
      if (isDownloadCancelled(playlistId)) finish(() => reject(new Error("cancelled")));
    }, 200);
    p.then((v) => finish(() => resolve(v)), (e) => finish(() => reject(e)));
  });
}

/* ------------------------------------------------------------------ */
/* Stream resolution — raw InnerTube `player` requests                 */
/* ------------------------------------------------------------------ */

/**
 * InnerTube client configurations, modelled on the Metrolist/Glossy `innertube`
 * module. Order matters: the token-free clients (VISIONOS, ANDROID_VR) go
 * first because — unlike the clients youtubei.js defaults to — they return
 * PLAIN direct googlevideo.com URLs anonymously, with no PO token, no
 * signatureCipher and no login.
 *
 * Every client the previous resolver tried (IOS/YTMUSIC/ANDROID/WEB/MWEB/TV)
 * now fails for anonymous music playback: ANDROID/IOS come back HTTP 400, and
 * TVHTML5/WEB_REMIX/WEB are UNPLAYABLE ("the page needs to be reloaded")
 * because YouTube now requires a PO token for them. That is why downloads used
 * to stall at 0/N with "Download failed - No audio format from tv".
 *
 * ANDROID_VR is listed twice (two versions) as a second independent fallback;
 * Metrolist keeps both because Google has been known to retire a version.
 */
interface InnerTubeClient {
  clientName: string;
  clientVersion: string;
  clientId: string;
  userAgent: string;
  context: Record<string, string>;
}

const STREAM_CLIENTS: InnerTubeClient[] = [
  {
    clientName: "VISIONOS",
    clientVersion: "0.1",
    clientId: "101",
    userAgent:
      "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15",
    context: {
      osName: "visionOS",
      osVersion: "1.3.21O771",
      deviceMake: "Apple",
      deviceModel: "RealityDevice14,1",
    },
  },
  {
    clientName: "ANDROID_VR",
    clientVersion: "1.65.10",
    clientId: "28",
    userAgent:
      "com.google.android.apps.youtube.vr.oculus/1.65.10 (Linux; U; Android 12L; en_US) gzip",
    context: {
      osName: "Android",
      osVersion: "12L",
      deviceMake: "Oculus",
      deviceModel: "Quest 3",
      androidSdkVersion: "32",
    },
  },
  {
    clientName: "ANDROID_VR",
    clientVersion: "1.43.32",
    clientId: "28",
    userAgent:
      "com.google.android.apps.youtube.vr.oculus/1.43.32 (Linux; U; Android 12L; en_US) gzip",
    context: {
      osName: "Android",
      osVersion: "12L",
      deviceMake: "Oculus",
      deviceModel: "Quest 3",
      androidSdkVersion: "32",
    },
  },
];

/** InnerTube player endpoint (music.youtube.com, matching Metrolist). */
const INNERTUBE_PLAYER_URL =
  "https://music.youtube.com/youtubei/v1/player?prettyPrint=false";

/**
 * POST one InnerTube `player` request for a single client and return the raw
 * JSON. On device this routes through NativeHttp (C# HttpClient — no CORS, and
 * the custom X-YouTube-Client-* / User-Agent / Referer headers pass through
 * untouched); on web it uses the browser fetch. Anonymous clients need no
 * SAPISIDHASH/visitorData, so no auth headers are attached.
 */
async function innertubePlayerRequest(
  client: InnerTubeClient,
  videoId: string,
): Promise<any> {
  const body = JSON.stringify({
    context: {
      client: {
        ...client.context,
        clientName: client.clientName,
        clientVersion: client.clientVersion,
        gl: "US",
        hl: "en",
      },
    },
    videoId,
  });
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    "X-Goog-Api-Format-Version": "1",
    "X-YouTube-Client-Name": client.clientId,
    "X-YouTube-Client-Version": client.clientVersion,
    "X-Origin": "https://music.youtube.com",
    Referer: "https://music.youtube.com/",
    "User-Agent": client.userAgent,
    Accept: "application/json",
    "Accept-Language": "en-US,en;q=0.9",
  };
  if (isNativePlatform()) {
    const res = await NativeHttp.request({
      url: INNERTUBE_PLAYER_URL,
      method: "POST",
      headers,
      body,
    });
    if (res.status < 200 || res.status >= 300) {
      throw new Error(`HTTP ${res.status}`);
    }
    return JSON.parse(res.body);
  }
  const res = await fetch(INNERTUBE_PLAYER_URL, {
    method: "POST",
    headers,
    body,
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
}

/**
 * Pick the best audio format from a player response. Only formats carrying a
 * PLAIN direct `url` are eligible (the token-free clients always return those —
 * no signatureCipher to decipher). AAC/MP4 is preferred for <audio> and m4a
 * compatibility; otherwise the highest-bitrate format wins (webm/opus itag 251).
 */
function pickBestAudioFormat(json: any): {
  url: string;
  mimeType: string;
  size: number;
  itag: number;
} | null {
  const formats: any[] = json?.streamingData?.adaptiveFormats || [];
  const audio = formats.filter(
    (f) =>
      f?.url &&
      /^https?:\/\//.test(f.url) &&
      /^audio\//i.test(f.mimeType || ""),
  );
  if (audio.length === 0) return null;
  const byBitrate = (a: any, b: any) => (b.bitrate || 0) - (a.bitrate || 0);
  const mp4 = audio
    .filter((f) => /mp4/i.test(f.mimeType || ""))
    .sort(byBitrate)[0];
  const best = mp4 || audio.sort(byBitrate)[0];
  return {
    url: best.url,
    mimeType: String(best.mimeType || "audio/mp4").split(";")[0].trim(),
    size: Number(best.contentLength || 0),
    itag: Number(best.itag || 0),
  };
}

/**
 * Resolve a direct audio stream URL for a music video. Tries the token-free
 * InnerTube clients in order (VISIONOS → ANDROID_VR ×2) and returns the first
 * plain direct googlevideo.com URL found. No PO token, no signature decipher
 * and no login are involved — which is exactly why this works where the old
 * youtubei.js-client resolver returned "No audio format from tv".
 */
export async function resolveAudioStream(
  videoId: string,
): Promise<ResolvedStream> {
  let lastError: any = null;
  for (const client of STREAM_CLIENTS) {
    try {
      const json = await innertubePlayerRequest(client, videoId);
      const playability = json?.playabilityStatus;
      if (playability && playability.status && playability.status !== "OK") {
        lastError = new Error(
          `${client.clientName}: ${playability.status}${
            playability.reason ? ` (${playability.reason})` : ""
          }`,
        );
        continue;
      }
      const fmt = pickBestAudioFormat(json);
      if (fmt) {
        console.info(
          `[playlistDownloads] resolved via ${client.clientName}: itag=${fmt.itag} ${fmt.mimeType}`,
        );
        return { url: fmt.url, mimeType: fmt.mimeType, size: fmt.size };
      }
      lastError = new Error(
        `${client.clientName}: no direct audio URL in response`,
      );
    } catch (e: any) {
      console.warn(
        `[playlistDownloads] ${client.clientName} resolve failed for`,
        videoId,
        ":",
        e?.message || e,
      );
      lastError = e;
    }
  }
  throw lastError || new Error("No audio format available");
}

/* ------------------------------------------------------------------ */
/* Cancellation registry                                               */
/* ------------------------------------------------------------------ */

/**
 * Cancel flags + in-flight native transfer ids per playlist. The queue loop
 * checks the flag before every track; the active downloadId lets
 * cancelPlaylistDownload() abort the native transfer (which deletes the
 * partial file on disconnect).
 */
const cancelFlags = new Set<string>();
const activeNativeDownloads = new Map<string, string>();

function isDownloadCancelled(playlistId: string): boolean {
  return cancelFlags.has(playlistId);
}

/* ------------------------------------------------------------------ */
/* Per-playlist sequential job chain                                   */
/* ------------------------------------------------------------------ */

const chains = new Map<string, Promise<unknown>>();

function enqueue<T>(playlistId: string, job: () => Promise<T>): Promise<T> {
  const prev = chains.get(playlistId) || Promise.resolve();
  const run = prev.then(job, job).finally(() => {
    // Drop the chain once it's the tail again.
    if (chains.get(playlistId) === run) chains.delete(playlistId);
  });
  chains.set(playlistId, run);
  return run;
}

/* ------------------------------------------------------------------ */
/* Core download queue                                                 */
/* ------------------------------------------------------------------ */

interface QueueTrack {
  videoId: string;
  title: string;
  artist: string;
  duration: number;
}

async function downloadOneTrack(
  playlistId: string,
  t: QueueTrack,
  isCancelled?: () => boolean,
): Promise<{ ok: boolean; error?: string; size?: number; cancelled?: boolean }> {
  const st = loadIndex()[playlistId];
  if (!st) return { ok: false, error: "no state" };

  const safe = sanitizeId(playlistId);
  try {
    // Bound stream resolution so a hung InnerTube request can't freeze the
    // whole queue at 0/N (the original "stuck download" failure mode). The
    // cancel-aware variant also lets Cancel interrupt a hung resolution.
    const stream = await withCancelTimeout(
      resolveAudioStream(t.videoId),
      60_000,
      playlistId,
      "Stream resolution",
    );
    if (isCancelled?.()) return { ok: false, cancelled: true };
    const fileName = `${DOWNLOAD_ROOT}/${safe}/${t.videoId}.${extForMime(stream.mimeType)}`;
    // Remove a stale file from a previous attempt (e.g. different container).
    await Filesystem.deleteFile({
      path: fileName,
      directory: Directory.Data,
    }).catch(() => {});
    // Stable per-track download id so cancelPlaylistDownload() can abort
    // exactly this transfer natively (partial file deleted on disconnect).
    const downloadId = `${safe}_${t.videoId}_${Date.now()}`;
    activeNativeDownloads.set(playlistId, downloadId);
    let res: { ok?: boolean; bytes?: number } | null = null;
    try {
      res = await NativeHttp.downloadToFile({
        url: stream.url,
        path: fileName,
        maxBytes: MAX_FILE_BYTES,
        downloadId,
      });
    } finally {
      activeNativeDownloads.delete(playlistId);
    }
    if (isCancelled?.()) return { ok: false, cancelled: true };
    if (!res?.ok) throw new Error("downloadToFile did not confirm success");

    const idx = loadIndex();
    const cur = idx[playlistId];
    if (!cur) return { ok: false, error: "state vanished" };
    delete cur.errors[t.videoId];
    cur.tracks[t.videoId] = {
      videoId: t.videoId,
      title: t.title,
      artist: t.artist,
      duration: t.duration,
      fileName,
      size: res.bytes || stream.size || 0,
      downloadedAt: Date.now(),
    };
    cur.done = Object.keys(cur.tracks).length;
    cur.failed = Object.keys(cur.errors).length;
    persistIndex();
    return { ok: true, size: res.bytes };
  } catch (e: any) {
    if (isCancelled?.()) return { ok: false, cancelled: true };
    const idx = loadIndex();
    const cur = idx[playlistId];
    if (cur) {
      cur.errors[t.videoId] = String(e?.message || e);
      cur.failed = Object.keys(cur.errors).length;
      persistIndex();
    }
    return { ok: false, error: String(e?.message || e) };
  }
}

/**
 * Start (or resume) the offline download of a playlist.
 * Tracks already downloaded are skipped; the call resolves when the queue
 * drains. Safe to call repeatedly — a second call while one is running for
 * the same playlist is a no-op that resolves with the running one.
 */
export function startPlaylistDownload(
  playlistId: string,
  title: string,
  tracks: Track[],
): Promise<void> {
  if (!isNativePlatform() || !playlistId) return Promise.resolve();

  const queue: QueueTrack[] = (tracks || [])
    .map((t) => ({
      videoId: cleanVideoId(t.youtubeVideoId || t.youtubeId || t.id || ""),
      title: t.title || "",
      artist: t.artist || "",
      duration: Number(t.duration || 0),
    }))
    .filter((t) => t.videoId);

  if (queue.length === 0) return Promise.resolve();

  // Already running? Join the existing chain instead of stacking a second job.
  if (chains.has(playlistId)) {
    return chains.get(playlistId)!.then(() => undefined, () => undefined);
  }

  return enqueue(playlistId, async () => {
    const idx = loadIndex();
    const existing = idx[playlistId];
    const st: PlaylistDownloadState = existing && existing.status === "downloading"
      ? existing
      : {
          playlistId,
          title: title || existing?.title || "",
          status: "downloading",
          total: 0,
          done: 0,
          failed: 0,
          startedAt: Date.now(),
          pendingTracks: queue,
          tracks: existing?.tracks || {},
          errors: {},
        };
    st.title = title || st.title;
    st.pendingTracks = queue;
    st.status = "downloading";
    st.total = queue.length;
    st.done = queue.filter((q) => !!st.tracks[q.videoId]).length;
    st.failed = 0;
    st.errors = {};
    idx[playlistId] = st;
    persistIndex();

    // Fresh run — clear any cancellation flag left over from a previous
    // attempt so the queue isn't born dead.
    cancelFlags.delete(playlistId);

    for (const q of queue) {
      if (st.tracks[q.videoId]) continue; // already local
      if (isDownloadCancelled(playlistId)) break;
      const idxNow = loadIndex();
      const cur = idxNow[playlistId];
      if (cur) {
        cur.currentTitle = q.title;
        persistIndex();
      }
      const result = await downloadOneTrack(
        playlistId,
        q,
        () => isDownloadCancelled(playlistId),
      );
      if (result.cancelled) break;
    }

    const final = loadIndex()[playlistId];
    if (final) {
      final.currentTitle = undefined;
      final.completedAt = Date.now();
      if (isDownloadCancelled(playlistId)) {
        cancelFlags.delete(playlistId);
        // Keep completed tracks, drop the queue state back to a resumable
        // one: partial if something landed, gone entirely otherwise. If the
        // cancel raced the final track everything landed — keep "complete".
        if (final.done >= final.total && final.total > 0) {
          final.status = "complete";
        } else if (final.done > 0) {
          final.status = "partial";
        } else {
          final.status = "cancelled";
        }
        final.errors = {};
        final.failed = 0;
      } else {
        final.status =
          final.done === 0 ? "error" : final.failed > 0 ? "partial" : "complete";
      }
      persistIndex();
    }
  });
}

/**
 * Cancel an in-flight playlist download: stops the queue at the next track
 * boundary, aborts the native transfer (which deletes its partial file) and
 * marks the playlist cancelled. Completed tracks are kept — tapping Download
 * again resumes with the missing ones.
 */
export async function cancelPlaylistDownload(playlistId: string): Promise<void> {
  if (!isNativePlatform() || !playlistId) return;
  cancelFlags.add(playlistId);
  const downloadId = activeNativeDownloads.get(playlistId);
  if (downloadId) {
    try {
      await NativeHttp.cancelDownload({ downloadId });
    } catch (e) {
      console.warn("[playlistDownloads] native cancel failed:", e);
    }
    activeNativeDownloads.delete(playlistId);
  }
  // If no chain is running (e.g. a stale "downloading" state left behind by
  // a WebView reload), finalize immediately so the UI doesn't wait forever.
  const st = loadIndex()[playlistId];
  if (st && st.status === "downloading" && !chains.has(playlistId)) {
    cancelFlags.delete(playlistId);
    st.currentTitle = undefined;
    st.completedAt = Date.now();
    st.errors = {};
    st.failed = 0;
    st.status = st.done > 0 ? "partial" : "cancelled";
    persistIndex();
  }
}

/** Delete the local copy of a playlist (files + index entry). */
export function removeDownload(playlistId: string): Promise<void> {
  if (!isNativePlatform() || !playlistId) return Promise.resolve();
  return enqueue(playlistId, async () => {
    const idx = loadIndex();
    delete idx[playlistId];
    persistIndex();
    try {
      await Filesystem.rmdir({
        path: `${DOWNLOAD_ROOT}/${sanitizeId(playlistId)}`,
        directory: Directory.Data,
        recursive: true,
      });
    } catch (e: any) {
      // Directory may not exist (nothing was ever written) — that's fine.
      if (!/no such file|not found/i.test(String(e?.message || e))) {
        console.warn("[playlistDownloads] rmdir failed:", e);
      }
    }
  });
}

/* ------------------------------------------------------------------ */
/* Sync with YouTube playlist mutations                                */
/* ------------------------------------------------------------------ */

/**
 * A track was added to a playlist — if that playlist is downloaded, fetch the
 * new track immediately so the offline copy stays complete.
 */
export function syncTrackAdded(
  playlistId: string,
  videoId: string,
  meta?: { title?: string; artist?: string; duration?: number },
): void {
  if (!isNativePlatform() || !playlistId) return;
  const vid = cleanVideoId(videoId);
  if (!vid) return;
  const st = getDownloadState(playlistId);
  if (!st || st.tracks[vid]) return; // not downloaded, or already local
  void enqueue(playlistId, async () => {
    const idx = loadIndex();
    const cur = idx[playlistId];
    if (!cur || cur.tracks[vid]) return;
    // Keep total in sync with the snapshot + newly added tracks.
    const pending = cur.pendingTracks || [];
    if (!pending.some((p) => p.videoId === vid)) {
      pending.push({
        videoId: vid,
        title: meta?.title || "",
        artist: meta?.artist || "",
        duration: Number(meta?.duration || 0),
      });
      cur.pendingTracks = pending;
    }
    cur.total = pending.length;
    await downloadOneTrack(playlistId, {
      videoId: vid,
      title: meta?.title || "",
      artist: meta?.artist || "",
      duration: Number(meta?.duration || 0),
    });
    const fin = loadIndex()[playlistId];
    if (fin && fin.status !== "downloading") {
      fin.status = fin.done === 0 ? "error" : fin.failed > 0 ? "partial" : "complete";
      persistIndex();
    }
  });
}

/** A track was removed from a playlist — delete its local copy. */
export function syncTrackRemoved(playlistId: string, videoId: string): void {
  if (!isNativePlatform() || !playlistId) return;
  const vid = cleanVideoId(videoId);
  if (!vid) return;
  const st = getDownloadState(playlistId);
  if (!st) return;
  void enqueue(playlistId, async () => {
    const idx = loadIndex();
    const cur = idx[playlistId];
    if (!cur) return;
    const info = cur.tracks[vid];
    if (info) {
      try {
        await Filesystem.deleteFile({ path: info.fileName, directory: Directory.Data });
      } catch (e) {
        console.warn("[playlistDownloads] deleteFile failed:", e);
      }
      delete cur.tracks[vid];
    }
    delete cur.errors[vid];
    if (cur.pendingTracks) {
      cur.pendingTracks = cur.pendingTracks.filter((p) => p.videoId !== vid);
    }
    cur.total = cur.pendingTracks ? cur.pendingTracks.length : Object.keys(cur.tracks).length;
    cur.done = Object.keys(cur.tracks).length;
    cur.failed = Object.keys(cur.errors).length;
    if (cur.total === 0 && cur.done === 0) {
      delete idx[playlistId];
      persistIndex();
      return;
    }
    if (cur.status !== "downloading") {
      cur.status = cur.failed > 0 ? "partial" : "complete";
    }
    persistIndex();
  });
}

/** A playlist was deleted on YouTube — wipe its local copy. */
export function syncPlaylistDeleted(playlistId: string): void {
  if (!isNativePlatform() || !playlistId) return;
  if (!getDownloadState(playlistId)) return;
  void removeDownload(playlistId);
}

/* ------------------------------------------------------------------ */
/* Playback support                                                    */
/* ------------------------------------------------------------------ */

/**
 * Read a downloaded track as base64 (for building a Blob/object URL for
 * <audio> playback). Throws when the file is missing.
 */
export async function readLocalTrackAsBase64(info: DownloadedTrackInfo): Promise<string> {
  const res = await Filesystem.readFile({
    path: info.fileName,
    directory: Directory.Data,
  });
  return String((res as any).data || "");
}

/** Delete a single downloaded track file (used when playback finds it gone). */
export async function deleteLocalTrack(info: DownloadedTrackInfo): Promise<void> {
  try {
    await Filesystem.deleteFile({ path: info.fileName, directory: Directory.Data });
  } catch {}
  const idx = loadIndex();
  for (const st of Object.values(idx)) {
    if (st.tracks?.[info.videoId]) {
      delete st.tracks[info.videoId];
      st.done = Object.keys(st.tracks).length;
      persistIndex();
    }
  }
}

/* ------------------------------------------------------------------ */
/* Resume after app restart                                            */
/* ------------------------------------------------------------------ */

/**
 * Called once at app startup: any playlist left in "downloading" state (the
 * app was killed mid-download) resumes from where it left off.
 */
export function resumeInterruptedDownloads(): void {
  if (!isNativePlatform()) return;
  const interrupted = Object.values(loadIndex()).filter(
    (st) => st.status === "downloading" && st.pendingTracks?.length,
  );
  for (const st of interrupted) {
    console.log(
      `[playlistDownloads] resuming interrupted download for "${st.title}" (${st.done}/${st.total})`,
    );
    void startPlaylistDownload(
      st.playlistId,
      st.title,
      (st.pendingTracks || []).map(
        (p) =>
          ({
            id: p.videoId,
            youtubeVideoId: p.videoId,
            title: p.title,
            artist: p.artist,
            duration: p.duration,
          }) as unknown as Track,
      ),
    );
  }
}

/* ------------------------------------------------------------------ */
/* Diagnostics                                                         */
/* ------------------------------------------------------------------ */

export function _debugDumpIndex(): string {
  return JSON.stringify(loadIndex(), null, 2);
}