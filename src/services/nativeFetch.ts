import { Capacitor, registerPlugin } from '@capacitor/core';

/**
 * Native HTTP bridge for client-side InnerTube (Nocturne-style, no backend OAuth).
 *
 * Why this exists: the WebView cannot fetch music.youtube.com/youtubei directly —
 * InnerTube returns 403 on CORS preflight and `Cookie` is a forbidden header for
 * browser fetch. youtubei.js supports a custom fetch (`Innertube.create({ fetch })`),
 * so on native platforms we route every InnerTube request through the NativeHttp
 * Capacitor plugin, which performs the call in the Android network stack and
 * forwards all headers (Cookie, Authorization SAPISIDHASH, X-Goog-Authuser,
 * X-Youtube-Client-Name/Version) verbatim.
 *
 * On web (non-native) we keep the global fetch — there the backend proxy path
 * in the services is used instead.
 */

export interface NativeHttpResponse {
  status: number;
  url: string;
  headers: Record<string, string>;
  body: string;
  /** Present when `base64Response: true` was requested (binary payloads). */
  bodyBase64?: string;
  /** Present when `base64Response: true` was requested. */
  contentType?: string;
}

export interface NativeHttpPlugin {
  request(options: {
    url: string;
    method?: string;
    headers?: Record<string, string>;
    body?: string | null;
    base64?: boolean;
    /** Return the raw response bytes as `bodyBase64` + `contentType` instead of a UTF-8 string. */
    base64Response?: boolean;
  }): Promise<NativeHttpResponse>;
  /**
   * Stream a remote URL straight to a file under the app's private files
   * directory (same location @capacitor/filesystem exposes as Directory.Data).
   * Used by the offline playlist download feature — no base64 round-trip.
   */
  downloadToFile(options: {
    url: string;
    /** Relative path under the files dir, e.g. "downloads/PLxyz/abc123.m4a". */
    path: string;
    /** Optional hard cap in bytes; the partial file is deleted when exceeded. */
    maxBytes?: number;
    /**
     * Optional stable id for this transfer. When provided, cancelDownload()
     * can abort exactly this transfer (the partial file is deleted).
     */
    downloadId?: string;
  }): Promise<{ ok: boolean; bytes: number; status: number; contentType: string; path: string }>;
  /**
   * Abort an in-flight downloadToFile transfer by its downloadId. The
   * partially written file is removed natively. Resolves with
   * { ok, cancelled } — cancelled=false means no transfer with that id was
   * active (it already finished or never started).
   */
  cancelDownload(options: { downloadId: string }): Promise<{ ok: boolean; cancelled: boolean }>;
}

export const NativeHttp = registerPlugin<NativeHttpPlugin>('NativeHttp');

export const isNativePlatform = (): boolean => Capacitor.isNativePlatform();

/** Response-like object satisfying what youtubei.js HTTPClient + callers expect. */
function makeResponseLike(res: NativeHttpResponse) {
  const lower: Record<string, string> = {};
  for (const key of Object.keys(res.headers || {})) {
    lower[key.toLowerCase()] = res.headers[key];
  }
  return {
    ok: res.status >= 200 && res.status < 300,
    status: res.status,
    url: res.url,
    headers: {
      get: (name: string) => lower[String(name).toLowerCase()] ?? null,
      has: (name: string) => lower[String(name).toLowerCase()] !== undefined,
    },
    text: async () => res.body,
    json: async () => JSON.parse(res.body),
  };
}

/** Collect headers from a Headers instance, array of pairs, or plain object. */
function collectHeaders(source: unknown): Record<string, string> {
  const headers: Record<string, string> = {};
  if (!source) return headers;
  if (typeof (source as any).forEach === 'function' && typeof (source as any).keys === 'function') {
    (source as Headers).forEach((value, key) => {
      headers[String(key)] = String(value);
    });
    return headers;
  }
  if (Array.isArray(source)) {
    for (const [k, v] of source as Array<[string, string]>) {
      headers[String(k)] = String(v);
    }
    return headers;
  }
  if (typeof source === 'object') {
    for (const [k, v] of Object.entries(source as Record<string, unknown>)) {
      headers[String(k)] = String(v);
    }
  }
  return headers;
}

/** Origin Nocturne binds its SAPISIDHASH to (and hosts InnerTube on). */
const MUSIC_INNERTUBE_ORIGIN = "https://music.youtube.com";
/**
 * Origin the backend's TVHTML5 library queries use (server.ts fetchYouTubeMusicLibraryPlaylists):
 * www.youtube.com with a www-bound SAPISIDHASH. The TV client's aggregation
 * shelves (FElibrary / FEplaylist_aggregation) live here — this is what
 * surfaces the library playlists the music shelves miss.
 */
const TV_INNERTUBE_ORIGIN = "https://www.youtube.com";
const DESKTOP_CHROME_UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0.0.0 Safari/537.36";

/** SHA-1 hex digest via WebCrypto (available: Capacitor serves https://localhost). */
async function sha1Hex(input: string): Promise<string> {
  const bytes = new TextEncoder().encode(input);
  const digest = await crypto.subtle.digest("SHA-1", bytes);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

/** Read a single cookie value out of a "a=1; b=2" cookie header string. */
function getCookieValue(cookie: string, name: string): string | null {
  for (const part of cookie.split(";")) {
    const idx = part.indexOf("=");
    if (idx === -1) continue;
    if (part.slice(0, idx).trim() === name) return part.slice(idx + 1).trim();
  }
  return null;
}

/**
 * Re-point an InnerTube request at Nocturne's exact wire contract.
 *
 * youtubei.js defaults to https://www.youtube.com/youtubei/v1 and computes its
 * SAPISIDHASH over the *www* origin. YouTube Music (WEB_REMIX) expects the
 * request on music.youtube.com with the SAPISIDHASH bound to the *music*
 * origin (this is precisely what Oblivion Nocturne's Ytmusic.ytClient does and
 * what is known to authenticate). Without this the library/browse calls come
 * back unauthenticated and the app shows an empty library — so we rewrite the
 * host and recompute the Authorization header here, in the transport layer,
 * leaving every youtubei.js caller untouched.
 *
 * Exception — TVHTML5: the backend's TV library queries (server.ts
 * fetchYouTubeMusicLibraryPlaylists) hit *www*.youtube.com with the TV client
 * and a www-bound SAPISIDHASH; those aggregation shelves (FElibrary /
 * FEplaylist_aggregation) return library playlists the music shelves miss.
 * When the request body carries clientName TVHTML5 we keep the www host and
 * bind the hash/origin/referer to www instead of music.
 */
async function alignNocturneContract(
  url: string,
  headers: Record<string, string>,
  body?: string | null,
): Promise<string> {
  if (!url.includes("youtubei/v1")) return url;

  // Detect the wire client from the request body (youtubei.js puts it in
  // context.client.clientName).
  let clientName = "";
  if (body) {
    try {
      clientName = JSON.parse(body)?.context?.client?.clientName ?? "";
    } catch {
      // Unparseable body — fall through to the music contract.
    }
  }
  const isTv = clientName === "TVHTML5";
  const origin = isTv ? TV_INNERTUBE_ORIGIN : MUSIC_INNERTUBE_ORIGIN;

  // Music contract: youtubei.js targets www — rewrite to music. TV contract:
  // youtubei.js already targets www — leave the host untouched.
  let out = url;
  if (!isTv) {
    out = url.replace(
      "https://www.youtube.com/youtubei",
      "https://music.youtube.com/youtubei",
    );
  }

  // Recompute SAPISIDHASH bound to this origin: SAPISID, else
  // __Secure-3PAPISID (Nocturne's fallback order).
  const cookie = headers["Cookie"] ?? headers["cookie"] ?? "";
  const sapisid =
    getCookieValue(cookie, "SAPISID") ??
    getCookieValue(cookie, "__Secure-3PAPISID");
  if (sapisid) {
    const ts = Math.floor(Date.now() / 1000);
    const hash = await sha1Hex(`${ts} ${sapisid} ${origin}`);
    delete headers["Authorization"];
    delete headers["authorization"];
    headers["Authorization"] = `SAPISIDHASH ${ts}_${hash}`;
  }
  headers["x-origin"] = origin;
  headers["Referer"] = isTv ? "https://www.youtube.com/" : "https://music.youtube.com/";
  if (isTv) {
    // Mirror the backend's TVHTML5 query group (server.ts): desktop Chrome UA
    // + X-Goog-AuthUser for the authenticated account.
    headers["User-Agent"] = DESKTOP_CHROME_UA;
    if (sapisid) headers["X-Goog-AuthUser"] = "0";
  } else {
    headers["X-Goog-Api-Format-Version"] = "1";
    // Nocturne's WEB_REMIX client also presents these; youtubei.js sets neither
    // from a WebView, so mirror them to keep the request indistinguishable from
    // the real YouTube Music web client (helps with YouTube's bot heuristics).
    headers["User-Agent"] =
      "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36";
  }
  return out;
}

/**
 * youtubei.js custom-fetch contract: (Request | URL | string, init) => Response-like.
 * youtubei.js builds a `Platform.shim.Request` (global Request in the WebView) and
 * passes `{ body, headers, redirect, credentials }` as init; it sets the Cookie and
 * Authorization headers itself. We forward everything, but first re-point InnerTube
 * at Nocturne's music.youtube.com wire contract (see alignNocturneContract).
 */
export const nativeFetchAdapter = async (input: unknown, init?: any): Promise<any> => {
  let url =
    typeof input === 'string'
      ? input
      : input instanceof URL
        ? input.toString()
        : String((input as any)?.url ?? input);
  const method =
    (input && typeof (input as any).method === 'string' && (input as any).method) ||
    init?.method ||
    'GET';
  const headers = collectHeaders(init?.headers ?? (input as any)?.headers);
  let body: string | null = null;
  if (typeof init?.body === 'string') body = init.body;
  else if (init?.body != null) body = String(init.body);

  url = await alignNocturneContract(url, headers, body);

  const res = await NativeHttp.request({ url, method, headers, body });
  return makeResponseLike(res);
};

/**
 * Download an image through the native HTTP stack and return it as a data: URL.
 *
 * The WebView sometimes fails to load Google CDN images directly (mixed-content
 * rules, CDN referrer checks, or a stale http:// URL in the response). Fetching
 * the bytes natively and inlining them as a data: URL sidesteps every one of
 * those — used for the account profile picture on native platforms. Returns
 * null on any failure so callers can fall back to the plain URL.
 */
export async function fetchImageAsDataUrl(url: string): Promise<string | null> {
  try {
    let u = url;
    if (u.startsWith("//")) u = `https:${u}`;
    if (u.startsWith("http://")) u = `https://${u.slice("http://".length)}`;
    if (!u.startsWith("https://") && !u.startsWith("http://")) return null;

    const res = await NativeHttp.request({ url: u, method: "GET", base64Response: true });
    if (res.status < 200 || res.status >= 300 || !res.bodyBase64) return null;
    const contentType = res.contentType && res.contentType.includes("/")
      ? res.contentType.split(";")[0].trim()
      : "image/jpeg";
    return `data:${contentType};base64,${res.bodyBase64}`;
  } catch {
    return null;
  }
}