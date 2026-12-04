import { getAuthSession } from "@/shared/api";

/**
 * localStorage-backed second tier for the home feed caches.
 *
 * The in-memory home caches are wiped by every process start, so a cold app
 * used to sit on skeletons until every home endpoint answered. Persisted
 * entries hydrate synchronously on first render; the hooks always revalidate
 * in the background, so stale content is replaced within moments of launch.
 *
 * Entries are scoped by account id (a different owner never sees another
 * user's home), pruned to a small entry cap, and dropped once far too old to
 * be worth showing.
 */

const PREFIX = "neritium_homecache_v2:";
const MAX_ENTRIES = 40;
const MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;

export interface StoredCache<T> {
  data: T;
  timestamp: number;
}

let cachedOwnerId: string | undefined;

function currentOwner(): string {
  if (cachedOwnerId === undefined) {
    cachedOwnerId = getAuthSession()?.user?.id ?? "";
  }
  return cachedOwnerId;
}

function storageKey(key: string): string {
  return `${PREFIX}${currentOwner()}:${key}`;
}

export function loadPersisted<T>(key: string): StoredCache<T> | null {
  if (typeof localStorage === "undefined") return null;
  try {
    const raw = localStorage.getItem(storageKey(key));
    if (!raw) return null;
    const parsed = JSON.parse(raw) as StoredCache<T> | null;
    if (!parsed || typeof parsed.timestamp !== "number") return null;
    if (Date.now() - parsed.timestamp > MAX_AGE_MS) return null;
    return parsed;
  } catch {
    return null;
  }
}

export function savePersisted<T>(key: string, data: T): void {
  if (typeof localStorage === "undefined") return;
  try {
    localStorage.setItem(
      storageKey(key),
      JSON.stringify({ data, timestamp: Date.now() } satisfies StoredCache<T>),
    );
    prune();
  } catch {
    // Quota or serialization failure: the memory tier still works.
  }
}

function prune(): void {
  const entries: { key: string; timestamp: number }[] = [];
  for (let i = 0; i < localStorage.length; i += 1) {
    const k = localStorage.key(i);
    if (!k?.startsWith(PREFIX)) continue;
    let timestamp = 0;
    try {
      timestamp = (JSON.parse(localStorage.getItem(k) ?? "{}") as StoredCache<unknown>).timestamp ?? 0;
    } catch {
      timestamp = 0;
    }
    entries.push({ key: k, timestamp });
  }
  if (entries.length <= MAX_ENTRIES) return;
  entries.sort((a, b) => a.timestamp - b.timestamp);
  for (const entry of entries.slice(0, entries.length - MAX_ENTRIES)) {
    localStorage.removeItem(entry.key);
  }
}
