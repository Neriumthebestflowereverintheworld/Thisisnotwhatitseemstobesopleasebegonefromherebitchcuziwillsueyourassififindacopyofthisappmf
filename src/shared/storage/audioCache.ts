import { neritiumDb } from "./neritiumDb";
import { getAndroidBridge } from "@/platform";
import { isStandaloneAudioFile } from "./audioFormat";

export const AUDIO_CACHE_LIMIT_STORAGE_KEY = "neritium_audio_cache_limit_bytes";
export const DEFAULT_AUDIO_CACHE_LIMIT_BYTES = 3 * 1024 * 1024 * 1024;
export const MIN_AUDIO_CACHE_LIMIT_BYTES = 250 * 1024 * 1024;

/**
 * A cache entry is only good when a decoder can actually open it: audio-ish
 * mime type, big enough to be a recording, and starting with real audio magic
 * bytes (an error page cached as "audio" used to poison the track until the
 * user manually cleared the cache).
 */
async function isValidCachedAudio(blob: Blob, mimeType?: string): Promise<boolean> {
  const resolvedMime = (mimeType || blob.type || "").toLowerCase();
  if (
    resolvedMime &&
    !resolvedMime.startsWith("audio/") &&
    !resolvedMime.startsWith("video/")
  ) {
    return false;
  }
  // Real tracks are megabytes; anything under 16 KB is a stub or an error page.
  if (blob.size < 16 * 1024) return false;
  try {
    const head = new Uint8Array(await blob.slice(0, 16).arrayBuffer());
    return isStandaloneAudioFile(head);
  } catch {
    return false;
  }
}

class AudioCache {
  private activeUrls = new Map<string, string>();
  private generation = 0;

  // bumped by a clear: downloads started before it must not write back
  currentGeneration(): number {
    return this.generation;
  }

  invalidate(): void {
    this.generation += 1;
    this.revokeAll();
  }

  getLimitBytes(): number {
    if (typeof window === "undefined" || !window.localStorage) {
      return DEFAULT_AUDIO_CACHE_LIMIT_BYTES;
    }
    const val = localStorage.getItem(AUDIO_CACHE_LIMIT_STORAGE_KEY);
    if (!val) return DEFAULT_AUDIO_CACHE_LIMIT_BYTES;
    const num = parseInt(val, 10);
    if (isNaN(num)) return DEFAULT_AUDIO_CACHE_LIMIT_BYTES;
    if (num === 0) return 0;
    return Math.max(MIN_AUDIO_CACHE_LIMIT_BYTES, num);
  }

  async setLimitBytes(bytes: number): Promise<void> {
    if (typeof window !== "undefined" && window.localStorage) {
      if (bytes === 0) {
        localStorage.setItem(AUDIO_CACHE_LIMIT_STORAGE_KEY, "0");
      } else {
        const clamped = Math.max(MIN_AUDIO_CACHE_LIMIT_BYTES, bytes);
        localStorage.setItem(AUDIO_CACHE_LIMIT_STORAGE_KEY, String(clamped));
      }
    }
    getAndroidBridge()?.audioSetCacheLimit(bytes);
    await this.enforceCacheLimit();
  }

  async enforceCacheLimit(customLimit?: number): Promise<number> {
    const limit = customLimit !== undefined ? customLimit : this.getLimitBytes();
    if (limit <= 0) return 0;

    const totalBytes = await neritiumDb.getTotalAudioBytes();
    if (totalBytes <= limit) return 0;

    const targetBytes = Math.floor(limit * 0.9);
    const bytesToEvict = totalBytes - targetBytes;
    let evictedBytes = 0;

    const oldest = await neritiumDb.getOldestAudioRecords();
    for (const item of oldest) {
      if (evictedBytes >= bytesToEvict) break;
      const size = item.byteSize || 0;
      await this.deleteAudio(item.trackId);
      evictedBytes += size;
    }

    return evictedBytes;
  }

  async getAudioSrc(trackId: string): Promise<string | null> {
    if (this.activeUrls.has(trackId)) {
      void neritiumDb.touchAudio(trackId);
      return this.activeUrls.get(trackId)!;
    }

    const record = await neritiumDb.getAudio(trackId);
    if (!record) return null;

    // Self-heal: entries written by older versions may hold error pages or
    // truncated responses. Serving one keeps a track broken until the user
    // clears the cache, so an invalid entry is dropped here and the runtime
    // fetches a fresh stream instead.
    if (!(await isValidCachedAudio(record.blob, record.mimeType))) {
      await this.deleteAudio(trackId);
      return null;
    }

    void neritiumDb.touchAudio(trackId);

    if (typeof URL !== "undefined" && URL.createObjectURL) {
      const objectUrl = URL.createObjectURL(record.blob);
      this.activeUrls.set(trackId, objectUrl);
      return objectUrl;
    }

    return null;
  }

  async saveAudioBlob(
    trackId: string,
    blob: Blob,
    mimeType: string = "audio/ogg",
    generation?: number,
  ): Promise<boolean> {
    if (generation !== undefined && generation !== this.generation) return false;
    if (!(await isValidCachedAudio(blob, mimeType))) return false;
    await neritiumDb.putAudio(trackId, blob, mimeType);
    await this.enforceCacheLimit();
    return true;
  }

  async saveAudioFromUrl(
    trackId: string,
    url: string,
    mimeType?: string,
  ): Promise<void> {
    try {
      const response = await fetch(url);
      if (!response.ok) return;
      const blob = await response.blob();
      const resolvedMime = mimeType || blob.type || "audio/ogg";
      await this.saveAudioBlob(trackId, blob, resolvedMime);
    } catch {}
  }

  async hasAudio(trackId: string): Promise<boolean> {
    return neritiumDb.hasAudio(trackId);
  }

  async deleteAudio(trackId: string): Promise<void> {
    this.revokeTrackUrl(trackId);
    await neritiumDb.deleteAudio(trackId);
  }

  revokeTrackUrl(trackId: string): void {
    const existing = this.activeUrls.get(trackId);
    if (existing && typeof URL !== "undefined" && URL.revokeObjectURL) {
      URL.revokeObjectURL(existing);
      this.activeUrls.delete(trackId);
    }
  }

  revokeAll(): void {
    if (typeof URL !== "undefined" && URL.revokeObjectURL) {
      for (const url of this.activeUrls.values()) {
        URL.revokeObjectURL(url);
      }
    }
    this.activeUrls.clear();
  }
}

export const audioCache = new AudioCache();
