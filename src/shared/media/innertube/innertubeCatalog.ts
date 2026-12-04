import type {
  AlbumDetails,
  ArtistDetails,
  CatalogPlaylistDetails,
  RadioResponse,
  SearchResult,
  SearchType,
  Track,
  TrackDetails,
} from "@/shared/contracts";
import { InnertubeError, postInnertube } from "./innertubeClient";
import { getArtistTopSongsBrowse, mapInnertubeArtistDetails } from "./innertubeArtistMapper";
import {
  mapInnertubeAlbumDetails,
  mapInnertubeBrowseTracks,
  mapInnertubePlaylistDetails,
} from "./innertubeCollectionMapper";
import { getQueueItems, getTrackItem, mapInnertubeRadioTrack, mapInnertubeTrackDetails } from "./innertubeQueueMapper";
import { searchCatalog } from "./innertubeSearch";
import { looksLikeMusicVideo } from "./innertubeSearchRanking";

export interface RadioOptions {
  k?: number;
  signal?: AbortSignal;
}

const DEFAULT_RADIO_SIZE = 25;

function browse(browseId: string, params?: string, signal?: AbortSignal): Promise<unknown> {
  return postInnertube("browse", { browseId, ...(params ? { params } : {}) }, { signal });
}

function next(body: Record<string, unknown>, signal?: AbortSignal): Promise<unknown> {
  return postInnertube("next", body, { signal });
}

function notFound(entity: string): InnertubeError {
  return new InnertubeError(`${entity} was not found.`, 404);
}

async function getTrack(trackId: string, signal?: AbortSignal): Promise<TrackDetails> {
  const fromNext = await next({ videoId: trackId }, signal)
    .then((body) => mapInnertubeTrackDetails(getTrackItem(body, trackId)))
    .catch(() => null);
  if (fromNext) return fromNext;

  const searched = await searchCatalog(trackId, "track", signal).catch(() => []);
  const match = searched.find((item) => item.id === trackId);
  if (match?.type === "track") {
    const { type: _type, viewer: _viewer, ...track } = match;
    return track;
  }
  throw notFound("Track");
}

const RADIO_SOFT_RETRY_MS = 1_500;

async function radioQueue(trackId: string, signal?: AbortSignal): Promise<unknown[]> {
  // The player/next endpoint is bot-checked: a refused first shape (radio
  // playlist id) often succeeds with the plain watch-next request, which is
  // also the only way to get a queue for tracks YouTube has no mix for.
  let queue: unknown[] = [];
  try {
    queue = getQueueItems(await next({ videoId: trackId, playlistId: `RDAMVM${trackId}` }, signal));
  } catch (error) {
    if (signal?.aborted) throw error;
    queue = [];
  }
  if (queue.length === 0) {
    queue = getQueueItems(await next({ videoId: trackId }, signal));
  }
  return queue;
}

async function getRadio(trackId: string, options: RadioOptions = {}): Promise<RadioResponse> {
  let queue = await radioQueue(trackId, options.signal);
  if (queue.length === 0) {
    // YouTube throttles in bursts: the same request seconds later often
    // returns the mix. One spaced retry keeps "Start radio" from dying on
    // the first hit without hammering the bot checker.
    await new Promise((resolve) => setTimeout(resolve, RADIO_SOFT_RETRY_MS));
    if (options.signal?.aborted) throw options.signal.reason ?? new DOMException("Aborted", "AbortError");
    queue = await radioQueue(trackId, options.signal);
  }
  const limit = options.k ?? DEFAULT_RADIO_SIZE;
  const mapped = queue
    .map((raw) => mapInnertubeRadioTrack(raw))
    .filter((track): track is Track => track !== null);
  // YouTube's radio queues mix the official music videos in between the
  // songs; players want the releases, so MV-titled entries only back-fill
  // when nothing clean is left.
  const clean = mapped.filter((track) => !looksLikeMusicVideo(track.title));
  const chosen = clean.length > 0 ? clean : mapped;
  return { items: chosen.slice(0, limit) };
}

async function getAlbum(albumId: string, signal?: AbortSignal): Promise<AlbumDetails> {
  const album = mapInnertubeAlbumDetails(albumId, await browse(albumId, undefined, signal));
  if (!album) throw notFound("Album");
  return album;
}

async function getPlaylist(playlistId: string, signal?: AbortSignal): Promise<CatalogPlaylistDetails> {
  const browseId = /^(VL|MPRE|UC|FE)/.test(playlistId) ? playlistId : `VL${playlistId}`;
  const playlist = mapInnertubePlaylistDetails(playlistId, await browse(browseId, undefined, signal));
  if (!playlist) throw notFound("Playlist");
  return playlist;
}

async function loadArtist(artistId: string, signal?: AbortSignal): Promise<ArtistDetails | null> {
  const body = await browse(artistId, undefined, signal);
  const artist = mapInnertubeArtistDetails(artistId, body);
  if (!artist) return null;
  const topSongs = getArtistTopSongsBrowse(body);
  if (!topSongs) return artist;
  const allTracks = await browse(topSongs.browseId, topSongs.params, signal)
    .then((tracksBody) => mapInnertubeBrowseTracks(tracksBody, [{ id: artist.id, name: artist.name }]))
    .catch(() => []);
  return allTracks.length > 0 ? { ...artist, tracks: allTracks } : artist;
}

async function getArtistImage(artistId: string, signal?: AbortSignal): Promise<string | undefined> {
  return mapInnertubeArtistDetails(artistId, await browse(artistId, undefined, signal))?.cover?.url;
}

async function getArtist(artistId: string, signal?: AbortSignal): Promise<ArtistDetails> {
  const direct = await loadArtist(artistId, signal).catch(() => null);
  if (direct) return direct;
  const searched = await searchCatalog(artistId, "artist", signal).catch(() => []);
  const match = searched.find((item) => item.type === "artist");
  if (match && match.id !== artistId) {
    const resolved = await loadArtist(match.id, signal);
    if (resolved) return resolved;
  }
  throw notFound("Artist");
}

function search(query: string, type: SearchType = "all", signal?: AbortSignal): Promise<SearchResult[]> {
  return searchCatalog(query, type, signal);
}

export const innertubeCatalog = {
  search,
  getArtist,
  getArtistImage,
  getAlbum,
  getPlaylist,
  getTrack,
  getRadio,
};
