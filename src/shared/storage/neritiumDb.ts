import type { Track } from "@/shared/types";
import type { LyricsCandidate, LyricsSyncLevel } from "@/shared/contracts/lyrics";
import type { LyricsProviderOption } from "@/features/lyrics/store/lyricsStore";
import { LYRICS_PROVIDER_SET_VERSION } from "@/shared/contracts/lyrics";
import {
  shouldCacheLyricsCandidate,
  compareLyricsCandidates,
} from "@/features/lyrics";

export interface CachedTrackRecord {
  id: string;
  title: string;
  artists: string;
  albumTitle?: string;
  albumId?: string;
  coverUrl?: string;
  durationMs: number;
  savedAt: number;
}

export interface CachedAudioRecord {
  trackId: string;
  blob: Blob;
  mimeType: string;
  byteSize: number;
  savedAt: number;
  lastPlayedAt?: number;
}

/** Audio row without the blob: what eviction and size totals actually need. */
export interface CachedAudioMetaRecord {
  trackId: string;
  byteSize: number;
  savedAt: number;
  lastPlayedAt?: number;
}

export interface CachedLyricsRecord {
  trackId: string;
  syncLevel: LyricsSyncLevel;
  quality: number;
  activeProvider: string;
  availableProviders: LyricsProviderOption[];
  rawLyrics: string;
  rawFormat: string;
  candidate: LyricsCandidate;
  providers?: Record<string, LyricsCandidate>;
  lastCheckedAt: number;
  updatedAt: number;
  providerSetVersion?: number;
  userLocked?: boolean;
}

export interface CachedArtistRecord {
  id: string;
  data: any;
  savedAt: number;
  lastCheckedAt: number;
}

const DB_NAME = "neritium_db_v1";
const DB_VERSION = 5;

// Blobs are heavy; keep only a handful of decoded tracks alive. Every other
// metadata cache is bounded too, otherwise a long session keeps every played
// track, lyric sheet and artist discography in memory forever.
const MEM_AUDIO_LIMIT = 3;
const MEM_AUDIO_META_LIMIT = 500;
const MEM_TRACK_LIMIT = 400;
const MEM_LYRICS_LIMIT = 80;
const MEM_ARTIST_LIMIT = 40;
/** Playing a cached track must not rewrite its multi-megabyte blob each time. */
const TOUCH_WRITE_INTERVAL_MS = 10 * 60 * 1000;

class NeritiumDb {
  private dbPromise: Promise<IDBDatabase> | null = null;
  private isSupported = typeof indexedDB !== "undefined";

  private memTracks = new Map<string, CachedTrackRecord>();
  private memAudio = new Map<string, CachedAudioRecord>();
  private memLyrics = new Map<string, CachedLyricsRecord>();
  private memArtists = new Map<string, CachedArtistRecord>();
  private memAudioMeta = new Map<string, CachedAudioMetaRecord>();
  private lastTouchWrite = new Map<string, number>();

  private handleDbError(err: unknown) {
    this.dbPromise = null;
  }

  private open(): Promise<IDBDatabase> {
    if (!this.isSupported) {
      return Promise.reject(new Error("IndexedDB is not available"));
    }

    if (this.dbPromise) return this.dbPromise;

    this.dbPromise = new Promise<IDBDatabase>((resolve, reject) => {
      let request: IDBOpenDBRequest;
      try {
        request = indexedDB.open(DB_NAME, DB_VERSION);
      } catch (err) {
        this.dbPromise = null;
        reject(err);
        return;
      }

      request.onupgradeneeded = (event) => {
        const db = request.result;

        if (!db.objectStoreNames.contains("tracks")) {
          const trackStore = db.createObjectStore("tracks", { keyPath: "id" });
          trackStore.createIndex("savedAt", "savedAt", { unique: false });
        }

        if (!db.objectStoreNames.contains("audio")) {
          const audioStore = db.createObjectStore("audio", { keyPath: "trackId" });
          audioStore.createIndex("savedAt", "savedAt", { unique: false });
          audioStore.createIndex("byteSize", "byteSize", { unique: false });
          audioStore.createIndex("lastPlayedAt", "lastPlayedAt", { unique: false });
        } else {
          const audioStore = request.transaction?.objectStore("audio");
          if (audioStore && !audioStore.indexNames.contains("lastPlayedAt")) {
            audioStore.createIndex("lastPlayedAt", "lastPlayedAt", { unique: false });
          }
        }

        if (!db.objectStoreNames.contains("lyrics")) {
          const lyricsStore = db.createObjectStore("lyrics", { keyPath: "trackId" });
          lyricsStore.createIndex("lastCheckedAt", "lastCheckedAt", { unique: false });
          lyricsStore.createIndex("syncLevel", "syncLevel", { unique: false });
        } else if (event.oldVersion < 4) {
          // clear legacy lyrics store on v4 migration
          try {
            request.transaction?.objectStore("lyrics").clear();
          } catch {}
        }

        if (!db.objectStoreNames.contains("artists")) {
          const artistStore = db.createObjectStore("artists", { keyPath: "id" });
          artistStore.createIndex("lastCheckedAt", "lastCheckedAt", { unique: false });
        }

        if (!db.objectStoreNames.contains("audioMeta")) {
          const metaStore = db.createObjectStore("audioMeta", { keyPath: "trackId" });
          metaStore.createIndex("savedAt", "savedAt", { unique: false });
          metaStore.createIndex("lastPlayedAt", "lastPlayedAt", { unique: false });
        }

        // v5: size totals and LRU eviction used to walk the audio store, which
        // decodes every cached blob into memory. Backfill the light metadata
        // rows once so those paths never touch the blobs again.
        if (event.oldVersion < 5) {
          const upgradeTx = request.transaction;
          const audioStore = upgradeTx?.objectStore("audio");
          const metaStore = upgradeTx?.objectStore("audioMeta");
          if (audioStore && metaStore) {
            const cursorReq = audioStore.openCursor();
            cursorReq.onsuccess = () => {
              const cursor = cursorReq.result;
              if (!cursor) return;
              const record = cursor.value as CachedAudioRecord;
              metaStore.put({
                trackId: record.trackId,
                byteSize: record.byteSize || record.blob?.size || 0,
                savedAt: record.savedAt,
                lastPlayedAt: record.lastPlayedAt ?? record.savedAt,
              });
              cursor.continue();
            };
          }
        }
      };

      request.onsuccess = () => {
        const db = request.result;
        db.onclose = () => {
          this.dbPromise = null;
        };
        db.onversionchange = () => {
          try {
            db.close();
          } catch {}
          this.dbPromise = null;
        };
        db.onerror = () => {
          this.dbPromise = null;
        };
        resolve(db);
      };

      request.onerror = () => {
        this.dbPromise = null;
        reject(request.error);
      };

      request.onblocked = () => {
        this.dbPromise = null;
      };
    });

    return this.dbPromise;
  }

  // executes indexeddb transaction with one auto-reconnect retry and zero unhandled rejections
  private async runTransaction<T>(
    storeName: "tracks" | "audio" | "audioMeta" | "lyrics" | "artists",
    mode: IDBTransactionMode,
    operation: (store: IDBObjectStore) => Promise<T>,
  ): Promise<T | null> {
    if (!this.isSupported) return null;

    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const db = await this.open();
        return await new Promise<T>((resolve, reject) => {
          try {
            const tx = db.transaction(storeName, mode);
            const store = tx.objectStore(storeName);
            tx.onerror = () => reject(tx.error);
            tx.onabort = () => reject(new Error("tx aborted"));
            operation(store).then(resolve, reject);
          } catch (err) {
            reject(err);
          }
        });
      } catch (err) {
        this.handleDbError(err);
        if (attempt === 0) {
          // retry once on fresh connection
          continue;
        }
      }
    }
    return null;
  }

  async getTrack(id: string): Promise<CachedTrackRecord | null> {
    const mem = this.memTracks.get(id);
    if (mem) return mem;

    const result = await this.runTransaction("tracks", "readonly", (store) => {
      return new Promise<CachedTrackRecord | null>((resolve) => {
        const req = store.get(id);
        req.onsuccess = () => resolve(req.result || null);
        req.onerror = () => resolve(null);
      });
    });

    if (result) {
      this.remember(this.memTracks, id, result, MEM_TRACK_LIMIT);
      return result;
    }
    return this.memTracks.get(id) || null;
  }

  async putTrack(track: Track): Promise<void> {
    const record: CachedTrackRecord = {
      id: track.id,
      title: track.title,
      artists: track.artists,
      albumTitle: track.album?.title,
      albumId: track.album?.id,
      coverUrl: track.coverUrl,
      durationMs: track.durationMs,
      savedAt: Date.now(),
    };
    this.remember(this.memTracks, track.id, record, MEM_TRACK_LIMIT);

    await this.runTransaction("tracks", "readwrite", (store) => {
      return new Promise<void>((resolve, reject) => {
        const req = store.put(record);
        req.onsuccess = () => resolve();
        req.onerror = () => reject(req.error);
      });
    });
  }

  async getTotalTrackBytes(): Promise<number> {
    const result = await this.runTransaction("tracks", "readonly", (store) => {
      return new Promise<number>((resolve) => {
        let total = 0;
        const req = store.openCursor();
        req.onsuccess = () => {
          const cursor = req.result;
          if (cursor) {
            const val = cursor.value as CachedTrackRecord;
            total += JSON.stringify(val || {}).length * 2;
            cursor.continue();
          } else {
            resolve(total);
          }
        };
        req.onerror = () => resolve(0);
      });
    });

    if (result !== null && result !== undefined) {
      return result;
    }

    let total = 0;
    for (const item of this.memTracks.values()) {
      total += JSON.stringify(item || {}).length * 2;
    }
    return total;
  }

  /** Insertion-ordered LRU: reading moves an entry to the end, inserting evicts the front. */
  private remember<T>(map: Map<string, T>, key: string, value: T, limit: number): void {
    map.delete(key);
    map.set(key, value);
    while (map.size > limit) {
      const oldest = map.keys().next().value;
      if (oldest === undefined) break;
      map.delete(oldest);
    }
  }

  private rememberAudio(trackId: string, record: CachedAudioRecord): void {
    this.remember(this.memAudio, trackId, record, MEM_AUDIO_LIMIT);
  }

  async getAudio(trackId: string): Promise<CachedAudioRecord | null> {
    const mem = this.memAudio.get(trackId);
    if (mem) {
      this.rememberAudio(trackId, mem);
      return mem;
    }

    const result = await this.runTransaction("audio", "readonly", (store) => {
      return new Promise<CachedAudioRecord | null>((resolve) => {
        const req = store.get(trackId);
        req.onsuccess = () => resolve(req.result || null);
        req.onerror = () => resolve(null);
      });
    });

    if (result) {
      this.rememberAudio(trackId, result);
      return result;
    }
    return this.memAudio.get(trackId) || null;
  }

  async putAudio(trackId: string, blob: Blob, mimeType: string, lastPlayedAt?: number): Promise<void> {
    const existing = this.memAudio.get(trackId);
    const now = Date.now();
    const record: CachedAudioRecord = {
      trackId,
      blob,
      mimeType,
      byteSize: blob.size,
      savedAt: existing?.savedAt ?? now,
      lastPlayedAt: lastPlayedAt ?? now,
    };
    const meta: CachedAudioMetaRecord = {
      trackId,
      byteSize: record.byteSize,
      savedAt: record.savedAt,
      lastPlayedAt: record.lastPlayedAt,
    };
    this.rememberAudio(trackId, record);
    this.remember(this.memAudioMeta, trackId, meta, MEM_AUDIO_META_LIMIT);

    await this.runTransaction("audio", "readwrite", (store) => {
      return new Promise<void>((resolve, reject) => {
        const req = store.put(record);
        req.onsuccess = () => resolve();
        req.onerror = () => reject(req.error);
      });
    });
    await this.runTransaction("audioMeta", "readwrite", (store) => {
      return new Promise<void>((resolve, reject) => {
        const req = store.put(meta);
        req.onsuccess = () => resolve();
        req.onerror = () => reject(req.error);
      });
    });
  }

  /**
   * Marks a cached track as played. LRU order lives in `audioMeta`, so this
   * never rewrites the audio blob; the write itself is rate-limited because a
   * play is not worth a multi-megabyte IndexedDB write.
   */
  async touchAudio(trackId: string): Promise<void> {
    const now = Date.now();
    const cached = this.memAudio.get(trackId);
    if (cached) cached.lastPlayedAt = now;

    let meta = this.memAudioMeta.get(trackId);
    if (!meta) {
      meta =
        (await this.runTransaction<CachedAudioMetaRecord | null>(
          "audioMeta",
          "readonly",
          (store) => {
            return new Promise<CachedAudioMetaRecord | null>((resolve) => {
              const req = store.get(trackId);
              req.onsuccess = () =>
                resolve((req.result as CachedAudioMetaRecord | undefined) ?? null);
              req.onerror = () => resolve(null);
            });
          },
        )) ?? undefined;
    }
    if (!meta) {
      const legacy = cached ?? (await this.getAudio(trackId));
      if (!legacy) return;
      meta = {
        trackId,
        byteSize: legacy.byteSize || legacy.blob?.size || 0,
        savedAt: legacy.savedAt,
        lastPlayedAt: now,
      };
    }
    meta.lastPlayedAt = now;
    this.remember(this.memAudioMeta, trackId, meta, MEM_AUDIO_META_LIMIT);

    const lastWrite = this.lastTouchWrite.get(trackId) ?? 0;
    if (now - lastWrite < TOUCH_WRITE_INTERVAL_MS) return;
    this.lastTouchWrite.set(trackId, now);

    const metaRecord: CachedAudioMetaRecord = meta;
    await this.runTransaction("audioMeta", "readwrite", (store) => {
      return new Promise<void>((resolve) => {
        const req = store.put(metaRecord);
        req.onsuccess = () => resolve();
        req.onerror = () => resolve();
      });
    });
  }

  /** Light metadata only: reading this must never decode the audio blobs. */
  async getOldestAudioRecords(): Promise<CachedAudioMetaRecord[]> {
    const result = await this.runTransaction<CachedAudioMetaRecord[]>(
      "audioMeta",
      "readonly",
      (store) => {
        return new Promise<CachedAudioMetaRecord[]>((resolve) => {
          const records: CachedAudioMetaRecord[] = [];
          const req = store.openCursor();
          req.onsuccess = () => {
            const cursor = req.result;
            if (cursor) {
              records.push(cursor.value as CachedAudioMetaRecord);
              cursor.continue();
            } else {
              records.sort(
                (a, b) => (a.lastPlayedAt ?? a.savedAt) - (b.lastPlayedAt ?? b.savedAt),
              );
              resolve(records);
            }
          };
          req.onerror = () => resolve([]);
        });
      },
    );

    if (result && result.length > 0) {
      return result;
    }

    const memList = Array.from(this.memAudioMeta.values());
    memList.sort((a, b) => (a.lastPlayedAt ?? a.savedAt) - (b.lastPlayedAt ?? b.savedAt));
    return memList;
  }

  async hasAudio(trackId: string): Promise<boolean> {
    if (this.memAudio.has(trackId)) return true;

    const result = await this.runTransaction("audio", "readonly", (store) => {
      return new Promise<boolean>((resolve) => {
        const req = store.count(IDBKeyRange.only(trackId));
        req.onsuccess = () => resolve(req.result > 0);
        req.onerror = () => resolve(false);
      });
    });

    return result ?? this.memAudio.has(trackId);
  }

  async deleteAudio(trackId: string): Promise<void> {
    this.memAudio.delete(trackId);
    this.memAudioMeta.delete(trackId);
    this.lastTouchWrite.delete(trackId);

    await this.runTransaction("audio", "readwrite", (store) => {
      return new Promise<void>((resolve) => {
        const req = store.delete(trackId);
        req.onsuccess = () => resolve();
        req.onerror = () => resolve();
      });
    });
    await this.runTransaction("audioMeta", "readwrite", (store) => {
      return new Promise<void>((resolve) => {
        const req = store.delete(trackId);
        req.onsuccess = () => resolve();
        req.onerror = () => resolve();
      });
    });
  }

  async getTotalAudioBytes(): Promise<number> {
    const metaTotal = await this.runTransaction<number>("audioMeta", "readonly", (store) => {
      return new Promise<number>((resolve) => {
        let total = 0;
        const req = store.openCursor();
        req.onsuccess = () => {
          const cursor = req.result;
          if (cursor) {
            total += (cursor.value as CachedAudioMetaRecord).byteSize || 0;
            cursor.continue();
          } else {
            resolve(total);
          }
        };
        req.onerror = () => resolve(0);
      });
    });

    if (metaTotal !== null && metaTotal !== undefined && metaTotal > 0) {
      return metaTotal;
    }

    // Metadata rows missing (an interrupted migration): fall back to the audio
    // store once, rebuild the metadata rows and never scan the blobs again.
    const legacy = await this.runTransaction<CachedAudioMetaRecord[]>(
      "audio",
      "readonly",
      (store) => {
        return new Promise<CachedAudioMetaRecord[]>((resolve) => {
          const metas: CachedAudioMetaRecord[] = [];
          const req = store.openCursor();
          req.onsuccess = () => {
            const cursor = req.result;
            if (cursor) {
              const val = cursor.value as CachedAudioRecord;
              metas.push({
                trackId: val.trackId,
                byteSize: val.byteSize || val.blob?.size || 0,
                savedAt: val.savedAt,
                lastPlayedAt: val.lastPlayedAt ?? val.savedAt,
              });
              cursor.continue();
            } else {
              resolve(metas);
            }
          };
          req.onerror = () => resolve([]);
        });
      },
    );

    if (legacy && legacy.length > 0) {
      for (const meta of legacy) {
        this.remember(this.memAudioMeta, meta.trackId, meta, MEM_AUDIO_META_LIMIT);
      }
      await this.runTransaction("audioMeta", "readwrite", (store) => {
        return new Promise<void>((resolve) => {
          for (const meta of legacy) store.put(meta);
          store.transaction.oncomplete = () => resolve();
          store.transaction.onerror = () => resolve();
          store.transaction.onabort = () => resolve();
        });
      });
      return legacy.reduce((sum, meta) => sum + meta.byteSize, 0);
    }

    let total = 0;
    for (const item of this.memAudioMeta.values()) {
      total += item.byteSize || 0;
    }
    return total;
  }

  async getLyrics(trackId: string): Promise<CachedLyricsRecord | null> {
    const mem = this.memLyrics.get(trackId);
    if (mem) return mem;

    const result = await this.runTransaction("lyrics", "readonly", (store) => {
      return new Promise<CachedLyricsRecord | null>((resolve) => {
        const req = store.get(trackId);
        req.onsuccess = () => resolve(req.result || null);
        req.onerror = () => resolve(null);
      });
    });

    if (result) {
      if (!result.providers) {
        result.providers = {};
        if (result.candidate) {
          result.providers[result.candidate.provider.toLowerCase().trim()] =
            result.candidate;
        }
        if (result.availableProviders) {
          for (const opt of result.availableProviders) {
            if (opt.candidate) {
              result.providers[opt.provider.toLowerCase().trim()] =
                opt.candidate;
            }
          }
        }
      }
      this.remember(this.memLyrics, trackId, result, MEM_LYRICS_LIMIT);
      return result;
    }
    return this.memLyrics.get(trackId) || null;
  }

  async putLyrics(record: CachedLyricsRecord): Promise<void> {
    const providers: Record<string, LyricsCandidate> = {
      ...(record.providers || {}),
    };

    if (record.candidate && shouldCacheLyricsCandidate(record.candidate)) {
      providers[record.candidate.provider.toLowerCase().trim()] =
        record.candidate;
    }

    if (record.availableProviders) {
      for (const opt of record.availableProviders) {
        if (opt.candidate && shouldCacheLyricsCandidate(opt.candidate)) {
          providers[opt.candidate.provider.toLowerCase().trim()] =
            opt.candidate;
        }
      }
    }

    const validCandidates = Object.values(providers).filter(
      shouldCacheLyricsCandidate,
    );
    if (validCandidates.length === 0) {
      return;
    }

    const validOptions: LyricsProviderOption[] = validCandidates
      .map((c) => ({
        provider: c.provider,
        syncLevel: c.syncLevel,
        quality: c.quality.total,
        candidate: c,
      }))
      .sort((a, b) => compareLyricsCandidates(a.candidate, b.candidate));

    const primaryCandidate =
      record.candidate && shouldCacheLyricsCandidate(record.candidate)
        ? record.candidate
        : validOptions[0].candidate;

    const sanitizedRecord: CachedLyricsRecord = {
      ...record,
      syncLevel: primaryCandidate.syncLevel,
      quality: primaryCandidate.quality.total,
      activeProvider: primaryCandidate.provider,
      rawLyrics: primaryCandidate.lyrics.content,
      rawFormat: primaryCandidate.lyrics.format,
      candidate: primaryCandidate,
      providers,
      availableProviders: validOptions,
      providerSetVersion: LYRICS_PROVIDER_SET_VERSION,
    };

    this.remember(this.memLyrics, record.trackId, sanitizedRecord, MEM_LYRICS_LIMIT);

    await this.runTransaction("lyrics", "readwrite", (store) => {
      return new Promise<void>((resolve, reject) => {
        const req = store.put(sanitizedRecord);
        req.onsuccess = () => resolve();
        req.onerror = () => reject(req.error);
      });
    });
  }

  async updateLyricsChecked(trackId: string): Promise<void> {
    const existing = await this.getLyrics(trackId);
    if (!existing) return;
    existing.lastCheckedAt = Date.now();
    await this.putLyrics(existing);
  }

  async getTotalLyricsBytes(): Promise<number> {
    const result = await this.runTransaction("lyrics", "readonly", (store) => {
      return new Promise<number>((resolve) => {
        let total = 0;
        const req = store.openCursor();
        req.onsuccess = () => {
          const cursor = req.result;
          if (cursor) {
            const val = cursor.value as CachedLyricsRecord;
            let recordBytes = 0;
            if (val.providers) {
              for (const cand of Object.values(val.providers)) {
                recordBytes += (cand.lyrics?.content?.length || 0) * 2;
              }
            } else {
              recordBytes = (val.rawLyrics?.length || 0) * 2;
            }
            total += recordBytes;
            cursor.continue();
          } else {
            resolve(total);
          }
        };
        req.onerror = () => resolve(0);
      });
    });

    if (result !== null && result !== undefined) {
      return result;
    }

    let total = 0;
    for (const item of this.memLyrics.values()) {
      let recordBytes = 0;
      if (item.providers) {
        for (const cand of Object.values(item.providers)) {
          recordBytes += (cand.lyrics?.content?.length || 0) * 2;
        }
      } else {
        recordBytes = (item.rawLyrics?.length || 0) * 2;
      }
      total += recordBytes;
    }
    return total;
  }

  async getArtist(id: string): Promise<CachedArtistRecord | null> {
    const mem = this.memArtists.get(id);
    if (mem) return mem;

    const result = await this.runTransaction("artists", "readonly", (store) => {
      return new Promise<CachedArtistRecord | null>((resolve) => {
        const req = store.get(id);
        req.onsuccess = () => resolve(req.result || null);
        req.onerror = () => resolve(null);
      });
    });

    if (result) {
      this.remember(this.memArtists, id, result, MEM_ARTIST_LIMIT);
      return result;
    }
    return this.memArtists.get(id) || null;
  }

  async putArtist(record: CachedArtistRecord): Promise<void> {
    this.remember(this.memArtists, record.id, record, MEM_ARTIST_LIMIT);

    await this.runTransaction("artists", "readwrite", (store) => {
      return new Promise<void>((resolve, reject) => {
        const req = store.put(record);
        req.onsuccess = () => resolve();
        req.onerror = () => reject(req.error);
      });
    });
  }

  async updateArtistChecked(id: string): Promise<void> {
    const existing = await this.getArtist(id);
    if (!existing) return;
    existing.lastCheckedAt = Date.now();
    await this.putArtist(existing);
  }

  async getTotalArtistBytes(): Promise<number> {
    const result = await this.runTransaction("artists", "readonly", (store) => {
      return new Promise<number>((resolve) => {
        let total = 0;
        const req = store.openCursor();
        req.onsuccess = () => {
          const cursor = req.result;
          if (cursor) {
            const val = cursor.value as CachedArtistRecord;
            total += JSON.stringify(val.data || {}).length * 2;
            cursor.continue();
          } else {
            resolve(total);
          }
        };
        req.onerror = () => resolve(0);
      });
    });

    if (result !== null && result !== undefined) {
      return result;
    }

    let total = 0;
    for (const item of this.memArtists.values()) {
      total += JSON.stringify(item.data || {}).length * 2;
    }
    return total;
  }

  async clearStore(
    storeName: "tracks" | "audio" | "audioMeta" | "lyrics" | "artists",
  ): Promise<void> {
    if (storeName === "tracks") this.memTracks.clear();
    if (storeName === "audio") this.memAudio.clear();
    if (storeName === "audio" || storeName === "audioMeta") {
      this.memAudioMeta.clear();
      this.lastTouchWrite.clear();
    }
    if (storeName === "lyrics") this.memLyrics.clear();
    if (storeName === "artists") this.memArtists.clear();

    await this.runTransaction(storeName, "readwrite", (store) => {
      return new Promise<void>((resolve) => {
        const req = store.clear();
        req.onsuccess = () => resolve();
        req.onerror = () => resolve();
      });
    });
  }

  async close(): Promise<void> {
    if (this.dbPromise) {
      try {
        const db = await this.dbPromise;
        db.close();
      } catch {}
      this.dbPromise = null;
    }
  }

  async clearAll(): Promise<void> {
    this.memTracks.clear();
    this.memAudio.clear();
    this.memAudioMeta.clear();
    this.lastTouchWrite.clear();
    this.memLyrics.clear();
    this.memArtists.clear();
    await this.clearStore("audio");
    await this.clearStore("audioMeta");
    await this.clearStore("tracks");
    await this.clearStore("lyrics");
    await this.clearStore("artists");
  }
}

export const neritiumDb = new NeritiumDb();
