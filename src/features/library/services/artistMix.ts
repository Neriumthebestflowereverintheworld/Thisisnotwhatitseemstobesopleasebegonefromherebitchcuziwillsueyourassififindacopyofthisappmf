import { api, mediaUrl, toMaxQualityAvatarUrl } from "@/shared/api";
import type { Track } from "@/shared/types";
import { loadArtistPage } from "@/features/artist/services/loadArtistPage";

/**
 * The artist mix: a playlist the app derives from the artists saved to the
 * library, so "add artist" is enough to get a playable queue of their music.
 *
 * It is generated on read instead of written to the API: saving or removing an
 * artist changes the mix immediately, it never goes stale in the account, and
 * it costs no playlist rows. Reading it is what costs requests — one artist
 * page per saved artist — so the result is cached per artist set and the fan-out
 * is capped.
 */

export const ARTIST_MIX_ID = "artist-mix";

export function isArtistMixId(id: string): boolean {
  return id === ARTIST_MIX_ID;
}

/** Enough to recognise an artist without fetching a whole discography. */
const TRACKS_PER_ARTIST = 5;
const MAX_ARTISTS = 40;
const MAX_TRACKS = 150;
const CONCURRENCY = 4;
const CACHE_TTL_MS = 10 * 60_000;

export interface ArtistMixArtist {
  id: string;
  name: string;
  imageUrl: string;
}

export interface ArtistMix {
  artists: ArtistMixArtist[];
  tracks: Track[];
}

interface SavedArtistEntry {
  artist?: {
    id?: unknown;
    name?: unknown;
    cover?: { url?: unknown } | null;
  };
}

function readSavedArtists(items: unknown[]): ArtistMixArtist[] {
  const artists: ArtistMixArtist[] = [];
  const seen = new Set<string>();
  for (const raw of items) {
    const artist = (raw as SavedArtistEntry)?.artist;
    const id = typeof artist?.id === "string" ? artist.id : "";
    if (!id || seen.has(id)) continue;
    seen.add(id);
    const name = typeof artist?.name === "string" && artist.name.trim() ? artist.name.trim() : id;
    const cover = typeof artist?.cover?.url === "string" ? mediaUrl(artist.cover.url) : "";
    artists.push({ id, name, imageUrl: cover ? toMaxQualityAvatarUrl(cover) : "" });
  }
  return artists;
}

/** Runs `worker` over `items` with a small fixed fan-out. */
async function mapLimited<T, R>(
  items: T[],
  limit: number,
  worker: (item: T) => Promise<R>,
): Promise<R[]> {
  const results: R[] = new Array(items.length);
  let next = 0;
  const runners = Array.from({ length: Math.min(limit, items.length) }, async () => {
    for (;;) {
      const index = next;
      next += 1;
      if (index >= items.length) return;
      results[index] = await worker(items[index]);
    }
  });
  await Promise.all(runners);
  return results;
}

/**
 * Round-robin across artists so the mix does not open with five songs by the
 * same artist. Artists that fail to resolve are dropped, not fatal: one dead
 * channel must not empty the playlist.
 */
function interleave(perArtist: Track[][], limit: number): Track[] {
  const tracks: Track[] = [];
  const seen = new Set<string>();
  const longest = perArtist.reduce((max, list) => Math.max(max, list.length), 0);
  for (let rank = 0; rank < longest && tracks.length < limit; rank += 1) {
    for (const list of perArtist) {
      const track = list[rank];
      if (!track || tracks.length >= limit) continue;
      if (seen.has(track.id)) continue;
      seen.add(track.id);
      tracks.push(track);
    }
  }
  return tracks;
}

let cache: { key: string; at: number; value: ArtistMix } | null = null;

/** Drops the cached mix; called when the saved-artist set may have changed. */
export function invalidateArtistMix(): void {
  cache = null;
}

export async function buildArtistMix(signal?: AbortSignal): Promise<ArtistMix> {
  const response = await api.listSavedCollections("artists");
  const artists = readSavedArtists(Array.isArray(response?.items) ? response.items : []).slice(
    0,
    MAX_ARTISTS,
  );
  if (artists.length === 0) return { artists: [], tracks: [] };

  const key = artists.map((artist) => artist.id).join(",");
  const fresh = cache && cache.key === key && Date.now() - cache.at < CACHE_TTL_MS;
  if (fresh) return cache!.value;

  const pages = await mapLimited(artists, CONCURRENCY, async (artist) => {
    if (signal?.aborted) return [];
    try {
      const page = await loadArtistPage(artist.id);
      const popular = page.popularSongs.length > 0 ? page.popularSongs : page.tracks;
      return popular.slice(0, TRACKS_PER_ARTIST);
    } catch {
      return [];
    }
  });

  const tracks = interleave(pages, MAX_TRACKS);
  const value: ArtistMix = { artists, tracks };
  // An empty result is usually a transient resolution failure; only cache a mix
  // that actually has something in it.
  if (tracks.length > 0) cache = { key, at: Date.now(), value };
  return value;
}
