/**
 * LocalAudioAdapter — a drop-in stand-in for the YouTube IFrame player that
 * plays downloaded (offline) files through an HTML5 <audio> element.
 *
 * Player.tsx only touches a small slice of the YT.Player API
 * (loadVideoById/cueVideoById/playVideo/pauseVideo/stopVideo/seekTo/
 * unMute/mute/setVolume/getCurrentTime/getDuration/getPlayerState/isMuted/
 * destroy) plus the onReady/onStateChange/onError event contract. This class
 * implements exactly that slice, so the unified playback engine can swap
 * engines per track: online tracks keep using the IFrame player, tracks with
 * a local copy use this adapter — no other Player.tsx code paths change.
 *
 * YT.PlayerState codes (mirrored): -1 UNSTARTED, 0 ENDED, 1 PLAYING,
 * 2 PAUSED, 3 BUFFERING, 5 CUED.
 */

import { findLocalTrack, readLocalTrackAsBase64, deleteLocalTrack } from "./playlistDownloads";

export interface LocalAdapterEvents {
  onReady?: (event: { target: LocalAudioAdapter }) => void;
  onStateChange?: (event: { target: LocalAudioAdapter; data: number }) => void;
  onError?: (event: { target: LocalAudioAdapter; data: number; error?: any }) => void;
}

const STATE = {
  UNSTARTED: -1,
  ENDED: 0,
  PLAYING: 1,
  PAUSED: 2,
  BUFFERING: 3,
  CUED: 5,
} as const;

/** Keep at most this many decoded blobs alive (current + previous track). */
const MAX_CACHED_BLOBS = 2;

function mimeForFile(fileName: string): string {
  if (/\.webm$/i.test(fileName)) return "audio/webm";
  return "audio/mp4";
}

function base64ToBlob(base64: string, mime: string): Blob {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return new Blob([bytes], { type: mime });
}

export class LocalAudioAdapter {
  private audio: HTMLAudioElement;
  private events: LocalAdapterEvents;
  private currentVideoId = "";
  private pendingStartSeconds: number | null = null;
  private autoplayAfterLoad = false;
  private destroyed = false;
  /** videoId -> objectURL (LRU, max MAX_CACHED_BLOBS entries). */
  private urlCache = new Map<string, string>();

  // Expose state codes for callers that compare against window.YT.PlayerState.
  readonly PlayerState = STATE;

  constructor(events: LocalAdapterEvents = {}) {
    this.events = events;
    this.audio = new Audio();
    this.audio.preload = "auto";
    this.audio.setAttribute("playsinline", "");

    this.audio.addEventListener("loadedmetadata", () => {
      if (this.pendingStartSeconds != null && !this.destroyed) {
        try {
          this.audio.currentTime = this.pendingStartSeconds;
        } catch {}
        this.pendingStartSeconds = null;
      }
      if (this.autoplayAfterLoad && !this.destroyed) {
        this.autoplayAfterLoad = false;
        void this.playVideo();
      }
    });
    this.audio.addEventListener("playing", () => this.fireState(STATE.PLAYING));
    this.audio.addEventListener("pause", () => {
      if (!this.destroyed && !this.audio.ended) this.fireState(STATE.PAUSED);
    });
    this.audio.addEventListener("ended", () => {
      if (!this.destroyed) this.fireState(STATE.ENDED);
    });
    this.audio.addEventListener("waiting", () => {
      if (!this.destroyed && !this.audio.paused) this.fireState(STATE.BUFFERING);
    });
    this.audio.addEventListener("error", () => {
      if (this.destroyed) return;
      // A missing/corrupt local file: purge the stale index entry so the next
      // attempt (and playback) falls back to streaming, then surface the error.
      // Code 500 = local-file error (deliberately outside the YT error-code
      // range so Player.tsx never treats it as "video unplayable" and remove
      // the track from the YouTube playlist).
      const vid = this.currentVideoId;
      if (vid) {
        const hit = findLocalTrack(vid);
        if (hit) void deleteLocalTrack(hit.info);
      }
      try {
        this.events.onError?.({ target: this, data: 500, error: new Error("local file error") });
      } catch {}
    });

    // The adapter is "ready" as soon as it exists (no network handshake).
    queueMicrotask(() => {
      if (!this.destroyed) {
        try {
          this.events.onReady?.({ target: this });
        } catch {}
      }
    });
  }

  private fireState(data: number) {
    if (this.destroyed) return;
    try {
      this.events.onStateChange?.({ target: this, data });
    } catch {}
  }

  /* ------------------------- file resolution ------------------------- */

  private async ensureObjectUrl(videoId: string): Promise<string> {
    const cached = this.urlCache.get(videoId);
    if (cached) {
      // LRU bump.
      this.urlCache.delete(videoId);
      this.urlCache.set(videoId, cached);
      return cached;
    }
    const hit = findLocalTrack(videoId);
    if (!hit) throw new Error(`No local file for video ${videoId}`);
    const base64 = await readLocalTrackAsBase64(hit.info);
    const blob = base64ToBlob(base64, mimeForFile(hit.info.fileName));
    const url = URL.createObjectURL(blob);
    this.urlCache.set(videoId, url);
    // Evict oldest beyond the cap.
    while (this.urlCache.size > MAX_CACHED_BLOBS) {
      const oldestKey = this.urlCache.keys().next().value as string | undefined;
      if (!oldestKey) break;
      const oldestUrl = this.urlCache.get(oldestKey);
      this.urlCache.delete(oldestKey);
      if (oldestUrl) {
        try {
          URL.revokeObjectURL(oldestUrl);
        } catch {}
      }
    }
    return url;
  }

  /* ------------------------- YT.Player API ------------------------- */

  async loadVideoById(options: { videoId: string; startSeconds?: number }): Promise<void> {
    await this.#load(options?.videoId || "", options?.startSeconds ?? 0, true);
  }

  async cueVideoById(options: { videoId: string; startSeconds?: number }): Promise<void> {
    await this.#load(options?.videoId || "", options?.startSeconds ?? 0, false);
  }

  async #load(videoId: string, startSeconds: number, autoplay: boolean): Promise<void> {
    if (this.destroyed || !videoId) return;
    this.currentVideoId = videoId;
    this.autoplayAfterLoad = autoplay;
    this.pendingStartSeconds = startSeconds > 0 ? startSeconds : null;
    try {
      const url = await this.ensureObjectUrl(videoId);
      if (this.destroyed) return;
      this.audio.src = url;
      this.audio.load();
      if (!autoplay) {
        this.fireState(STATE.CUED);
      }
      // Autoplay is kicked off from loadedmetadata (currentTime can only be
      // set once metadata is available); if metadata is already cached the
      // event may have fired before we attached src — handle both orders.
      if (autoplay && this.audio.readyState >= 1) {
        this.autoplayAfterLoad = false;
        void this.playVideo();
      }
    } catch (e) {
      this.fireState(STATE.UNSTARTED);
      try {
        // 501 = local load failure (file missing/unreadable) — same
        // out-of-YT-range code convention as the audio error event.
        this.events.onError?.({ target: this, data: 501, error: e });
      } catch {}
    }
  }

  playVideo(): void {
    if (this.destroyed) return;
    if (!this.audio.src) return;
    const p = this.audio.play();
    if (p) p.catch(() => {/* autoplay blocked / interrupted — state events follow */});
  }

  pauseVideo(): void {
    if (this.destroyed) return;
    try {
      this.audio.pause();
    } catch {}
  }

  stopVideo(): void {
    if (this.destroyed) return;
    try {
      this.audio.pause();
      this.audio.currentTime = 0;
    } catch {}
    this.fireState(STATE.PAUSED);
  }

  seekTo(seconds: number, _allowSeekAhead?: boolean): void {
    if (this.destroyed) return;
    const t = Math.max(0, Number(seconds) || 0);
    if (this.audio.readyState >= 1) {
      try {
        this.audio.currentTime = t;
      } catch {}
    } else {
      this.pendingStartSeconds = t;
    }
  }

  getCurrentTime(): number {
    try {
      return this.audio.currentTime || 0;
    } catch {
      return 0;
    }
  }

  getDuration(): number {
    try {
      const d = this.audio.duration;
      return Number.isFinite(d) && d > 0 ? d : 0;
    } catch {
      return 0;
    }
  }

  getPlayerState(): number {
    if (this.destroyed || !this.audio.src) return STATE.UNSTARTED;
    if (this.audio.ended) return STATE.ENDED;
    if (!this.audio.paused) {
      return this.audio.readyState < 3 ? STATE.BUFFERING : STATE.PLAYING;
    }
    // Paused: distinguish "loaded & paused" (2) from "never started" (-1).
    return this.audio.currentTime > 0 || this.audio.readyState >= 2
      ? STATE.PAUSED
      : STATE.UNSTARTED;
  }

  setVolume(volume0to100: number): void {
    try {
      this.audio.volume = Math.max(0, Math.min(1, (Number(volume0to100) || 0) / 100));
    } catch {}
  }

  mute(): void {
    try {
      this.audio.muted = true;
    } catch {}
  }

  unMute(): void {
    try {
      this.audio.muted = false;
    } catch {}
  }

  isMuted(): boolean {
    try {
      return !!this.audio.muted;
    } catch {
      return false;
    }
  }

  destroy(): void {
    this.destroyed = true;
    try {
      this.audio.pause();
      this.audio.removeAttribute("src");
      this.audio.load();
    } catch {}
    for (const url of this.urlCache.values()) {
      try {
        URL.revokeObjectURL(url);
      } catch {}
    }
    this.urlCache.clear();
  }
}