import type { Track } from "@/shared/types";

/**
 * Orders recommendation candidates for the end of the queue.
 *
 * Smart shuffle only decides the order of tracks the user already queued.
 * Recommendations that arrive from autoplay were appended in whatever order
 * the radio service returned them, so a track by another artist could land
 * right after the one that is playing even when a closer match was available,
 * and artists the user just skipped came back immediately.
 *
 * This ranks candidates by affinity to the seed track (same artist, then same
 * album), pushes down artists from the recent history and from tracks the user
 * skipped, keeps every candidate exactly once, and adds a little jitter so the
 * same seed does not always produce the same tail.
 */
export interface SmartQueueOptions {
  /** The track that is playing (or the one the recommendations came from). */
  seed?: Track | null;
  /** Tracks played earlier in this queue, most recent last. */
  history?: readonly Track[];
  /** Tracks the user skipped, most recent last. */
  skipped?: readonly Track[];
  /** Injectable RNG so ordering can be tested. */
  random?: () => number;
  /** How many history entries count against an artist. Defaults to 4. */
  historyWindow?: number;
}

function normalize(value: string | undefined): string {
  return (value ?? "").trim().toLocaleLowerCase();
}

function artistKey(track: Track): string {
  const primary = track.artistList?.[0]?.name;
  return normalize(primary || track.artists || "unknown artist");
}

function albumKey(track: Track): string {
  return normalize(track.album?.id || track.album?.title);
}

function randomValue(random: () => number): number {
  const value = random();
  if (!Number.isFinite(value)) return 0.5;
  return Math.min(0.999999, Math.max(0, value));
}

function affinity(candidate: Track, seed: Track | null | undefined): number {
  if (!seed) return 0;
  let score = 0;
  if (artistKey(candidate) === artistKey(seed)) score += 0.5;
  const album = albumKey(candidate);
  if (album && album === albumKey(seed)) score += 0.3;
  return score;
}

function historyPenalty(
  candidate: Track,
  history: readonly Track[],
  window: number,
): number {
  const recent = history.slice(-window);
  let penalty = 0;
  recent.forEach((track, index) => {
    // `history` is oldest-first, so later entries weigh more.
    const weight = (index + 1) / recent.length;
    if (track.id === candidate.id) penalty += 0.35 * weight;
    if (artistKey(track) === artistKey(candidate)) penalty += 0.15 * weight;
  });
  return penalty;
}

function skipPenalty(candidate: Track, skipped: readonly Track[]): number {
  let penalty = 0;
  skipped.forEach((track, index) => {
    // `skipped` is oldest-first, so the last skip weighs most.
    const weight = (index + 1) / skipped.length;
    if (track.id === candidate.id) penalty += 1 * weight;
    else if (artistKey(track) === artistKey(candidate)) penalty += 0.6 * weight;
  });
  return penalty;
}

/**
 * Radio keeps the station's own order (YouTube's mix), but that order clusters
 * an artist's tracks together — three songs from one artist in a row is
 * common. Re-emit the tracks one artist at a time, always taking the largest
 * remaining bucket that is not the artist just emitted, so consecutive
 * same-artist runs only happen when one artist dominates the batch. Relative
 * order inside each bucket is preserved.
 */
export function spreadArtists(candidates: readonly Track[]): Track[] {
  if (candidates.length <= 2) return [...candidates];

  const buckets = new Map<string, Track[]>();
  for (const track of candidates) {
    const key = artistKey(track);
    const bucket = buckets.get(key);
    if (bucket) bucket.push(track);
    else buckets.set(key, [track]);
  }

  const out: Track[] = [];
  let lastArtist: string | null = null;
  while (buckets.size > 0) {
    // Largest non-last bucket first: the tightest cluster drains earliest and
    // the tail stays mixed.
    let bestKey: string | null = null;
    let bestBucket: Track[] | null = null;
    for (const [key, bucket] of buckets) {
      if (key === lastArtist && buckets.size > 1) continue;
      if (!bestBucket || bucket.length > bestBucket.length) {
        bestKey = key;
        bestBucket = bucket;
      }
    }
    if (!bestKey || !bestBucket) {
      // Every remaining bucket is the last artist; accept the run.
      const [key, bucket] = [...buckets.entries()][0];
      bestKey = key;
      bestBucket = bucket;
    }
    out.push(bestBucket.shift()!);
    lastArtist = bestKey;
    if (bestBucket.length === 0) buckets.delete(bestKey);
  }
  return out;
}

/**
 * Returns the candidates ordered best-first. Input is never mutated and each
 * track id appears at most once (the first occurrence wins).
 */
export function rankSmartQueue(
  candidates: readonly Track[],
  options: SmartQueueOptions = {},
): Track[] {
  if (candidates.length <= 1) return [...candidates];

  const random = options.random ?? Math.random;
  const history = options.history ?? [];
  const skipped = options.skipped ?? [];
  const window = Math.max(1, options.historyWindow ?? 4);

  const seen = new Set<string>();
  const unique: Track[] = [];
  for (const track of candidates) {
    if (seen.has(track.id)) continue;
    seen.add(track.id);
    unique.push(track);
  }

  return unique
    .map((track) => ({
      track,
      score:
        affinity(track, options.seed) -
        historyPenalty(track, history, window) -
        skipPenalty(track, skipped) +
        randomValue(random) * 0.15,
    }))
    .sort((a, b) => b.score - a.score)
    .map((entry) => entry.track);
}
