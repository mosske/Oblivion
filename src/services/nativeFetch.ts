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
}

export interface NativeHttpPlugin {
  request(options: {
    url: string;
    method?: string;
    headers?: Record<string, string>;
    body?: string | null;
    base64?: boolean;
  }): Promise<NativeHttpResponse>;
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
 */
async function alignNocturneContract(
  url: string,
  headers: Record<string, string>,
): Promise<string> {
  if (!url.includes("youtubei/v1")) return url;

  let out = url.replace(
    "https://www.youtube.com/youtubei",
    "https://music.youtube.com/youtubei",
  );

  // Recompute SAPISIDHASH bound to the music origin: SAPISID, else
  // __Secure-3PAPISID (Nocturne's fallback order).
  const cookie = headers["Cookie"] ?? headers["cookie"] ?? "";
  const sapisid =
    getCookieValue(cookie, "SAPISID") ??
    getCookieValue(cookie, "__Secure-3PAPISID");
  if (sapisid) {
    const ts = Math.floor(Date.now() / 1000);
    const hash = await sha1Hex(`${ts} ${sapisid} ${MUSIC_INNERTUBE_ORIGIN}`);
    delete headers["Authorization"];
    delete headers["authorization"];
    headers["Authorization"] = `SAPISIDHASH ${ts}_${hash}`;
  }
  headers["x-origin"] = MUSIC_INNERTUBE_ORIGIN;
  headers["X-Goog-Api-Format-Version"] = "1";
  // Nocturne's WEB_REMIX client also presents these; youtubei.js sets neither
  // from a WebView, so mirror them to keep the request indistinguishable from
  // the real YouTube Music web client (helps with YouTube's bot heuristics).
  headers["Referer"] = "https://music.youtube.com/";
  headers["User-Agent"] =
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36";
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

  url = await alignNocturneContract(url, headers);

  const res = await NativeHttp.request({ url, method, headers, body });
  return makeResponseLike(res);
};