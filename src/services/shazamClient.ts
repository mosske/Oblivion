/**
 * Client-side music recognition for the APK — a faithful port of the server's
 * /api/identify-music endpoint (server.ts) that runs entirely inside the
 * WebView:
 *
 *   1. Fingerprint the recorded PCM with shazamio-core's WASM
 *      (`DecodedSignature.new`) — the exact same wasm build the backend uses.
 *   2. POST the fingerprint to amp.shazam.com's discovery API through the
 *      native HTTP stack (NativeHttp) — same URL, headers and body as
 *      server.ts, so Shazam answers identically.
 *
 * The PWA hits the backend endpoint (there IS a server); the APK has no
 * backend, so this module reproduces the same request/response contract.
 * Response shape matches the server's JSON exactly, so the modal's result
 * handling ("Search Song" button etc.) is unchanged.
 */
import { isNativePlatform, NativeHttp } from "./nativeFetch";
import wasmUrl from "shazamio-core/web/shazamio-core_bg.wasm?url";

export interface ClientShazamMatch {
  title: string;
  artist: string;
  album?: string;
  artwork?: string;
  genre?: string;
  url?: string;
}

export interface ClientShazamResult {
  success: boolean;
  match?: ClientShazamMatch;
  message?: string;
}

/** Same fingerprint wasm the server loads (shazamio-core/web build). */
let shazamModulePromise: Promise<any> | null = null;

function loadShazamWasm(): Promise<any> {
  if (!shazamModulePromise) {
    shazamModulePromise = (async () => {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const mod: any = await import("shazamio-core/web/shazamio-core.js");
      // Pass the bundled wasm URL explicitly — the generated init's default
      // locateFile (new URL('…_bg.wasm', import.meta.url)) points at the
      // bundled chunk's directory, which has no wasm in a Vite build.
      await mod.default(wasmUrl);
      return mod;
    })().catch((err) => {
      // Allow a retry after a failed load (e.g. transient asset fetch error).
      shazamModulePromise = null;
      throw err;
    });
  }
  return shazamModulePromise;
}

/**
 * Identify a song from mono PCM samples (already resampled to 16kHz by the
 * caller, matching the server contract). Returns the same shape as the
 * backend's /api/identify-music response.
 */
export async function identifyMusicClient(
  samples: Float32Array,
  sampleRate = 16000,
): Promise<ClientShazamResult> {
  try {
    if (!isNativePlatform()) {
      return {
        success: false,
        message: "Client-side recognition is only used inside the native APK.",
      };
    }

    // 1) Fingerprint with the same wasm the backend uses.
    const mod = await loadShazamWasm();
    const sig = mod.DecodedSignature.new(samples, sampleRate, 1);
    const signatureUri: string | undefined = sig.uri;
    const signatureSampleMs: number =
      sig.samplems || Math.round((samples.length / sampleRate) * 1000);
    try {
      sig.free();
    } catch {
      // Older wasm builds may not expose free() — not fatal.
    }
    if (!signatureUri) {
      return { success: false, message: "Fingerprint failed — no signature generated." };
    }

    // 2) POST to Shazam's discovery API (identical contract to server.ts).
    const uuid1 = crypto.randomUUID().toUpperCase();
    const uuid2 = crypto.randomUUID().toUpperCase();
    const url = `https://amp.shazam.com/discovery/v5/en/US/web/-/tag/${uuid1}/${uuid2}?sync=true&webv3=true&sampling=true&connected=&shazamapiversion=v3&sharehub=true&hubv5minorversion=v5.1&hidelb=true&video=v3`;

    const res = await NativeHttp.request({
      url,
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "User-Agent":
          "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0.0.0 Safari/537.36",
      },
      body: JSON.stringify({
        timezone: "America/New_York",
        signature: {
          uri: signatureUri,
          samplems: signatureSampleMs,
        },
        timestamp: Date.now(),
        context: {},
        geolocation: {},
      }),
    });

    if (res.status < 200 || res.status >= 300) {
      return {
        success: false,
        message: `Recognition service returned status ${res.status}`,
      };
    }

    // 3) Parse the track — same field mapping as the server endpoint.
    const shazamData = JSON.parse(res.body);
    const track = shazamData?.track;

    if (track && track.title) {
      const artwork =
        track.images?.coverarthq ||
        track.images?.coverart ||
        track.images?.background ||
        track.share?.image ||
        "";

      let albumName = "";
      if (Array.isArray(track.sections)) {
        for (const sec of track.sections) {
          if (sec.metadata && Array.isArray(sec.metadata)) {
            const albumMeta = sec.metadata.find(
              (m: any) => m.title?.toLowerCase() === "album",
            );
            if (albumMeta) albumName = albumMeta.text;
          }
        }
      }

      return {
        success: true,
        match: {
          title: track.title,
          artist: track.subtitle || track.artists?.[0]?.name || "Unknown Artist",
          album: albumName,
          artwork,
          genre: track.genres?.primary || "",
          url: track.url || track.share?.href || "",
        },
      };
    }

    return {
      success: false,
      message: "No song match found. Try again closer to the sound source.",
    };
  } catch (err: any) {
    console.error("Client-side music identification error:", err);
    return {
      success: false,
      message: err?.message || "Failed to identify music",
    };
  }
}