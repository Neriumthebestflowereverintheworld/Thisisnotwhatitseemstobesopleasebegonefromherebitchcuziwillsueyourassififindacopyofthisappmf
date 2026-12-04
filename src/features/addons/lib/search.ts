import type { Track } from "@/shared/types";
import type { ApiSearchItem } from "@/shared/api";
import { log } from "@/shared/utils/logger";
import { searchAddon } from "./addonClient";
import { getEnabledAddons } from "../store/addonStore";
import type { AddonTrack } from "../types";

/**
 * Queries every enabled addon in parallel and returns their results ahead of
 * native ones, grouped by addon priority. Failed addons are logged and simply
 * contribute nothing — a dead source must never delay or break search.
 */
export async function searchAddons(
  query: string,
  signal?: AbortSignal,
): Promise<AddonTrack[]> {
  const sources = getEnabledAddons();
  if (sources.length === 0 || !query.trim()) return [];

  const settled = await Promise.allSettled(
    sources.map(async (source) => ({
      source,
      tracks: await searchAddon(source, query, signal),
    })),
  );

  if (signal?.aborted) return [];

  const byPriority = new Map<string, AddonTrack[]>();
  for (const result of settled) {
    if (result.status === "rejected") {
      if (signal?.aborted) continue;
      const reason = result.reason;
      if (reason instanceof DOMException && reason.name === "AbortError") continue;
      log(
        "yellow",
        "addons",
        `search failed: ${reason instanceof Error ? reason.message : String(reason)}`,
      );
      continue;
    }
    byPriority.set(result.value.source.id, result.value.tracks);
  }

  // Sources are already sorted by priority (highest first), and each source's
  // server order is preserved untouched.
  return sources.flatMap((source) => byPriority.get(source.id) ?? []);
}

/** Addon results first (priority order), then native results. */
export function mergeAddonTracks<T extends Track>(
  addonTracks: Track[],
  nativeTracks: T[],
): Track[] {
  if (addonTracks.length === 0) return nativeTracks;
  return [...addonTracks, ...nativeTracks];
}

/**
 * Shapes addon tracks as `API search tracks` so the combined search hook can
 * return them from the same list. The addon metadata survives because the
 * search UI spreads the original item over the mapped client track.
 */
export function addonTracksToSearchItems(tracks: AddonTrack[]): ApiSearchItem[] {
  return tracks.map((track) => {
    const artists = track.artists
      .split(",")
      .map((name) => name.trim())
      .filter(Boolean)
      .map((name) => ({ id: "", name }));
    return {
      type: "track",
      id: track.id,
      title: track.title,
      artists: artists.length > 0 ? artists : [{ id: "", name: track.artists }],
      durationMs: track.durationMs,
      album: track.album,
      cover: track.coverUrl ? { url: track.coverUrl } : undefined,
      addon: track.addon,
    } as unknown as ApiSearchItem;
  });
}
