/**
 * In-memory LRU caches for addon traffic.
 *
 * Search responses are cheap to repeat but hit an external gateway; stream
 * resolutions cost an upstream lookup too. Entries expire, the oldest entry is
 * evicted once the cap is reached, and everything belonging to an addon is
 * dropped when that addon is edited or deleted.
 */

interface CacheEntry<V> {
  value: V;
  expiresAt: number;
}

class TtlLruCache<V> {
  private readonly entries = new Map<string, CacheEntry<V>>();

  constructor(
    private readonly ttlMs: number,
    private readonly capacity: number,
  ) {}

  get(key: string, now = Date.now()): V | null {
    const entry = this.entries.get(key);
    if (!entry) return null;
    if (entry.expiresAt <= now) {
      this.entries.delete(key);
      return null;
    }
    // Refresh recency.
    this.entries.delete(key);
    this.entries.set(key, entry);
    return entry.value;
  }

  set(key: string, value: V, now = Date.now()): void {
    this.entries.delete(key);
    this.entries.set(key, { value, expiresAt: now + this.ttlMs });
    while (this.entries.size > this.capacity) {
      const oldest = this.entries.keys().next().value;
      if (oldest === undefined) break;
      this.entries.delete(oldest);
    }
  }

  deleteWhere(predicate: (key: string) => boolean): void {
    for (const key of [...this.entries.keys()]) {
      if (predicate(key)) this.entries.delete(key);
    }
  }

  clear(): void {
    this.entries.clear();
  }

  get size(): number {
    return this.entries.size;
  }
}

export const ADDON_SEARCH_CACHE_TTL_MS = 5 * 60_000;
export const ADDON_SEARCH_CACHE_CAPACITY = 200;
export const ADDON_STREAM_CACHE_TTL_MS = 60 * 60_000;
export const ADDON_STREAM_CACHE_CAPACITY = 500;

export const addonSearchCache = new TtlLruCache<unknown>(
  ADDON_SEARCH_CACHE_TTL_MS,
  ADDON_SEARCH_CACHE_CAPACITY,
);
export const addonStreamCache = new TtlLruCache<unknown>(
  ADDON_STREAM_CACHE_TTL_MS,
  ADDON_STREAM_CACHE_CAPACITY,
);

export function addonCacheKey(addonId: string, value: string): string {
  return `${addonId}\u0000${value}`;
}

/**
 * The playback resolver also caches signed stream results. It registers a
 * clear function here so deleting an addon drops those entries too, without
 * making this cache module import the whole player stack.
 */
type PlaybackCacheClearer = (addonId: string) => void;
let playbackCacheClearer: PlaybackCacheClearer | null = null;

export function registerAddonPlaybackCacheClearer(clearer: PlaybackCacheClearer): void {
  playbackCacheClearer = clearer;
}

export function clearAddonCache(addonId: string): void {
  const prefix = `${addonId}\u0000`;
  addonSearchCache.deleteWhere((key) => key.startsWith(prefix));
  addonStreamCache.deleteWhere((key) => key.startsWith(prefix));
  playbackCacheClearer?.(addonId);
}

export function clearAllAddonCaches(): void {
  addonSearchCache.clear();
  addonStreamCache.clear();
}
