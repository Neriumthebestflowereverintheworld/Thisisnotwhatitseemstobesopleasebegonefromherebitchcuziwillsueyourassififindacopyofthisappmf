import {
  api,
  mediaUrl,
  toMaxQualityAvatarUrl,
  toClientTrack,
  type ApiArtist,
  type ApiArtistDetails,
} from "@/shared/api";
import { fetchInnertubeArtist, isChannelId } from "@/shared/api/innertubeArtist";
import type { ArtistPageData } from "../hooks/useArtist";

/**
 * Everything the artist page needs, without the React wrapper: the artist feed
 * when the backend has it, then the channel itself through Innertube. The
 * artist mix resolves saved artists through this same path, so a track list
 * built from your library matches the artist pages you saved.
 */
/**
 * Artist links fall back to the artist display name whenever a track carries no
 * artist id, and the catalog can lose ids over time. Resolving that name
 * through search keeps those taps opening the artist page instead of a dead
 * "Artist not found" screen.
 */
async function resolveArtistIdByName(name: string): Promise<string | null> {
  const query = name.trim();
  if (!query) return null;
  try {
    const results = await api.search(query, "artist");
    const artists: ApiArtist[] = results.items.filter(
      (item): item is ApiArtist => item.type === "artist",
    );
    const exact = artists.find(
      (item) => item.name.trim().toLowerCase() === query.toLowerCase(),
    );
    return (exact ?? artists[0])?.id ?? null;
  } catch {
    return null;
  }
}

function formatBackendArtist(artist: ApiArtistDetails): ArtistPageData {
  const tracks = artist.tracks.map(toClientTrack);
  return {
    title: artist.name,
    monthlyListeners: artist.monthlyListeners,
    verified: Boolean(artist.verified),
    description: artist.bio?.trim() || "",
    coverUrl: artist.cover ? toMaxQualityAvatarUrl(mediaUrl(artist.cover.url)) : "",
    geniusImageUrl: artist.geniusImageUrl ? mediaUrl(artist.geniusImageUrl) : undefined,
    geniusAka: artist.geniusAka,
    geniusUsername: artist.geniusUsername,
    totalTracks: tracks.length,
    tracks,
    popularSongs: tracks.slice(0, 5),
    albums: artist.albums.map((album) => ({
      id: album.id,
      title: album.title,
      coverUrl: album.cover ? mediaUrl(album.cover.url) : "",
      ...(album.year ? { releaseDate: String(album.year) } : {}),
      totalTracks: album.totalTracks ?? album.trackCount,
      explicit: album.explicit,
    })),
    reposts: [],
    singles: artist.singles.map((single) => ({
      id: single.id,
      title: single.title,
      coverUrl: single.cover ? mediaUrl(single.cover.url) : "",
      releaseType: single.releaseType,
      ...(single.year ? { releaseDate: String(single.year) } : {}),
      totalTracks: single.totalTracks ?? single.trackCount,
      explicit: single.explicit,
    })),
  };
}

/**
 * Client-side fallback used when the backend artist route is unavailable.
 * The tracks come straight from the channel's Top songs shelf, so their ids
 * are YouTube videoIds the playback providers can stream directly.
 */
async function loadFromInnertube(channelId: string): Promise<ArtistPageData> {
  const page = await fetchInnertubeArtist(channelId);
  return {
    title: page.title,
    description: page.description,
    coverUrl: page.coverUrl,
    ...(page.subscriberCount ? { monthlyListeners: page.subscriberCount } : {}),
    verified: false,
    totalTracks: page.tracks.length,
    tracks: page.tracks,
    popularSongs: page.tracks.slice(0, 5),
    albums: page.albums,
    reposts: [],
    singles: page.singles.map((single) => ({
      ...single,
      releaseType: single.releaseTypeHint === "ep" ? "ep" : "single",
    })),
  };
}

export async function loadArtistPage(id: string): Promise<ArtistPageData> {
  try {
    return formatBackendArtist(await api.getArtist(id));
  } catch (backendError) {
    // The deployed API lost its artist and search routes (Fastify answers 404
    // "Route … not found"), so artist taps fall back to browsing the channel
    // directly through Innertube — the same backend-independent approach the
    // playback providers use.
    const resolvedId = isChannelId(id) ? id : await resolveArtistIdByName(id);
    if (!resolvedId) throw backendError;
    if (resolvedId !== id) {
      try {
        return formatBackendArtist(await api.getArtist(resolvedId));
      } catch {
        return loadFromInnertube(resolvedId);
      }
    }
    return loadFromInnertube(resolvedId);
  }
}
