import type { Track } from "@/shared/types";

/**
 * Shuffle that keeps artists and albums apart instead of just rolling dice.
 *
 * Pure random shuffling regularly puts three tracks by the same artist in a
 * row and drops album deep cuts next to each other. Smart shuffle:
 *
 *  - round-robins artists so one artist cannot take over the queue,
 *  - round-robins albums inside an artist so a record is not played in order,
 *  - starts with an artist other than the track that just played,
 *  - gives tracks with a lower play count a better chance, so a large library
 *    does not keep surfacing the same favourites.
 *
 * It is still random: the order of artists, albums and the weighted tracks is
 * different every run. Every input track appears exactly once.
 */
export interface SmartShuffleOptions {
  /** Tracks already played this session, most recent last. */
  recent?: readonly Track[];
  /** Injectable RNG so the ordering can be tested. */
  random?: () => number;
}

export interface ShuffleTracksOptions extends SmartShuffleOptions {
  /** Set false to get a plain Fisher-Yates shuffle. Defaults to true. */
  smart?: boolean;
}

function randomValue(random: () => number): number {
  const value = random();
  if (!Number.isFinite(value)) return 0.5;
  return Math.min(0.999999, Math.max(0, value));
}

function shuffle<T>(items: readonly T[], random: () => number): T[] {
  const result = [...items];
  for (let i = result.length - 1; i > 0; i -= 1) {
    const j = Math.floor(randomValue(random) * (i + 1));
    [result[i], result[j]] = [result[j], result[i]];
  }
  return result;
}

function normalizeKey(value: string | undefined): string {
  return (value ?? "").trim().toLocaleLowerCase();
}

function artistKey(track: Track): string {
  const primary = track.artistList?.[0]?.name;
  return normalizeKey(primary || track.artists || "unknown artist");
}

function albumKey(track: Track): string {
  return normalizeKey(track.album?.id || track.album?.title) || track.id;
}

function trackWeight(track: Track, recentlyPlayed: ReadonlySet<string>): number {
  const plays = Number.isFinite(track.playCount) ? Math.max(0, track.playCount) : 0;
  // Mild novelty bias: a track played 20 times is ~3.6x less likely to lead the
  // queue than one never played, but it is never excluded.
  const novelty = 1 / (1 + plays * 0.13);
  const recency = recentlyPlayed.has(track.id) ? 0.35 : 1;
  return Math.max(0.001, novelty * recency);
}

/** Efraimidis-Spirakis weighted sampling without replacement. */
function weightedShuffle<T>(
  items: readonly T[],
  weightOf: (item: T) => number,
  random: () => number,
): T[] {
  return items
    .map((item) => ({
      item,
      key: Math.pow(randomValue(random), 1 / Math.max(0.001, weightOf(item))),
    }))
    .sort((a, b) => b.key - a.key)
    .map((entry) => entry.item);
}

/** Round-robin over groups whose order has already been chosen by the caller. */
function interleave<T>(groups: readonly T[][]): T[] {
  const active = groups
    .filter((group) => group.length > 0)
    .map((items) => ({ items, index: 0 }));
  const result: T[] = [];

  while (active.length > 0) {
    const nextRound: { items: T[]; index: number }[] = [];
    for (const group of active) {
      result.push(group.items[group.index]);
      group.index += 1;
      if (group.index < group.items.length) nextRound.push(group);
    }
    active.splice(0, active.length, ...nextRound);
  }

  return result;
}

function orderArtistGroups(
  groups: readonly { key: string; tracks: Track[] }[],
  random: () => number,
  avoidFirstArtist: string | null,
): { key: string; tracks: Track[] }[] {
  const ordered = shuffle(groups, random);
  if (
    ordered.length > 1 &&
    avoidFirstArtist !== null &&
    ordered[0].key === avoidFirstArtist
  ) {
    const swapIndex = ordered.findIndex((group) => group.key !== avoidFirstArtist);
    if (swapIndex > 0) {
      [ordered[0], ordered[swapIndex]] = [ordered[swapIndex], ordered[0]];
    }
  }
  return ordered;
}

function artistQueue(
  tracks: readonly Track[],
  random: () => number,
  recentlyPlayed: ReadonlySet<string>,
): Track[] {
  const albums = new Map<string, Track[]>();
  for (const track of tracks) {
    const key = albumKey(track);
    const group = albums.get(key);
    if (group) group.push(track);
    else albums.set(key, [track]);
  }

  const albumQueues = [...albums.entries()].map(([key, albumTracks]) => {
    const tracks = weightedShuffle(
      albumTracks,
      (track) => trackWeight(track, recentlyPlayed),
      random,
    );
    return {
      key,
      tracks,
      // The best track in the album gives the album its place in the rotation;
      // otherwise a one-track album would ignore its track's play count.
      weight: Math.max(
        ...albumTracks.map((track) => trackWeight(track, recentlyPlayed)),
      ),
    };
  });

  return interleave(
    weightedShuffle(albumQueues, (album) => album.weight, random).map(
      (album) => album.tracks,
    ),
  );
}

/**
 * Returns a smart-shuffled copy of `tracks`; the input is never mutated.
 */
export function smartShuffleTracks(
  tracks: readonly Track[],
  options: SmartShuffleOptions = {},
): Track[] {
  if (tracks.length <= 1) return [...tracks];

  const random = options.random ?? Math.random;
  const recent = options.recent ?? [];
  const recentlyPlayed = new Set(recent.map((track) => track.id));
  const lastArtist = recent.length > 0 ? artistKey(recent[recent.length - 1]) : null;

  const artists = new Map<string, Track[]>();
  for (const track of tracks) {
    const key = artistKey(track);
    const group = artists.get(key);
    if (group) group.push(track);
    else artists.set(key, [track]);
  }

  const queues = orderArtistGroups(
    [...artists.entries()].map(([key, artistTracks]) => ({
      key,
      tracks: artistQueue(artistTracks, random, recentlyPlayed),
    })),
    random,
    lastArtist,
  );

  return interleave(queues.map((queue) => queue.tracks));
}

/**
 * Queue entry point: honours the user's smart-shuffle preference while keeping
 * the plain random path available.
 */
export function shuffleTracks(
  tracks: readonly Track[],
  options: ShuffleTracksOptions = {},
): Track[] {
  if (options.smart === false) {
    return shuffle(tracks, options.random ?? Math.random);
  }
  return smartShuffleTracks(tracks, options);
}
