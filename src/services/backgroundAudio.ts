import { registerPlugin, type Plugin, type PluginListenerHandle } from "@capacitor/core";

/**
 * Native bridge to the OblivionMedia foreground-service plugin (Android only).
 *
 * Two roles:
 *  1. Lifecycle shims (start/stop) — keep the foreground service alive while a
 *     track plays so the process isn't killed in the background.
 *  2. Real native playback (playStream/pause/resume/stopPlayback/getState) — a
 *     media3 ExoPlayer hosted in a foreground service. The YouTube IFrame player
 *     cannot keep playing when the app is backgrounded (Chromium pauses WebView
 *     media the moment it leaves the foreground), so the web layer hands the
 *     resolved stream URL to this player and pauses the IFrame. When a handed-off
 *     track finishes natively, the service fires the `nativeTrackEnded` event so
 *     the web layer can auto-advance the queue while still backgrounded.
 *
 * On web (or if the plugin is unavailable) every helper is a safe no-op.
 */

export interface NativeAudioState {
  available: boolean;
  isPlaying: boolean;
  isReady: boolean;
  positionMs: number;
  durationMs: number;
  title?: string;
  artist?: string;
}

export interface PlayNativeOptions {
  /** Direct audio URL (streaming). Mutually exclusive with filePath. */
  url?: string;
  /** Downloaded file, relative to the app's files dir (offline playback). */
  filePath?: string;
  title?: string;
  artist?: string;
  artwork?: string;
  /** Resume position in milliseconds. */
  positionMs?: number;
}

export interface OblivionMediaPlugin extends Plugin {
  start(): Promise<void>;
  stop(): Promise<void>;
  playStream(opts: PlayNativeOptions): Promise<void>;
  pause(): Promise<void>;
  resume(): Promise<void>;
  stopPlayback(): Promise<void>;
  getState(): Promise<NativeAudioState>;
}

export const OblivionMedia = registerPlugin<OblivionMediaPlugin>("OblivionMedia");

/** Begin holding the foreground service (call when playback starts). */
export async function startBackgroundAudio(): Promise<void> {
  try {
    await OblivionMedia.start();
  } catch {
    // Plugin unavailable (e.g. plain browser) — ignore.
  }
}

/** Release the foreground service (call when playback stops / is disabled). */
export async function stopBackgroundAudio(): Promise<void> {
  try {
    await OblivionMedia.stop();
  } catch {
    // ignore
  }
}

/** Hand a track to the native ExoPlayer for background playback. */
export async function playNativeAudio(opts: PlayNativeOptions): Promise<void> {
  try {
    await OblivionMedia.playStream(opts);
  } catch (e) {
    console.warn("[backgroundAudio] playNativeAudio failed:", e);
  }
}

/** Pause the native player. */
export async function pauseNativeAudio(): Promise<void> {
  try {
    await OblivionMedia.pause();
  } catch {
    // ignore
  }
}

/** Resume the native player. */
export async function resumeNativeAudio(): Promise<void> {
  try {
    await OblivionMedia.resume();
  } catch {
    // ignore
  }
}

/** Stop + clear the native player (keeps the foreground service itself alive). */
export async function stopNativeAudio(): Promise<void> {
  try {
    await OblivionMedia.stopPlayback();
  } catch {
    // ignore
  }
}

/** Read the native player state (position, playing, duration). */
export async function getNativeAudioState(): Promise<NativeAudioState> {
  try {
    return await OblivionMedia.getState();
  } catch {
    return { available: false, isPlaying: false, isReady: false, positionMs: 0, durationMs: 0 };
  }
}

/** Subscribe to native track-end events (fired when a handed-off track finishes). */
export function onNativeTrackEnded(cb: () => void): Promise<PluginListenerHandle> {
  return OblivionMedia.addListener("nativeTrackEnded", cb);
}