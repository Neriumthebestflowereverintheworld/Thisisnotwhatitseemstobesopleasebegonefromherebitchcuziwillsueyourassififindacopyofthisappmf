import type { Track } from "@/shared/types";
import { log } from "@/shared/utils/logger";
import { toVideoId } from "@/shared/media/innertube";
import { searchRaw } from "@/shared/media/innertube/innertubeSearch";
import { looksLikeMusicVideo } from "@/shared/media/innertube/innertubeSearchRanking";
import { registerAddonPlaybackCacheClearer } from "@/features/addons/lib/addonCache";
import { scoreRecordingMatch } from "./matchConfidence";
import {
  addonProvider,
  defaultSourceProviders,
  resolveNativeFallback,
} from "./providers";
import { usePlayerStore } from "../store/playerStore";
import type { AudioQuality } from "../store/playerStore";
import {
  MIN_AUTO_MATCH_CONFIDENCE,
  SourceError,
  isRetryableCode,
  type ResolvePurpose,
  type ResolvedStream,
  type SourceProvider,
} from "./types";

/**
 * Provider-based playback source resolver.
 *
 * Responsibilities:
 *  - Rank sources by availability, compatibility and reliability.
 *  - Retry transient failures with bounded exponential backoff + jitter.
 *  - Fall back to the next supported provider when a source fails.
 *  - Cancel superseded resolutions so stale results cannot hijack playback.
 *  - Deduplicate concurrent resolutions for the same track.
 *  - Cache resolved streams without ever reusing an expired signed URL.
 *  - Pre-resolve queued tracks ahead of playback.
 */

const RETRY_BASE_DELAY_MS = 350;
const RETRY_MAX_DELAY_MS = 4_000;
const RETRY_MAX_ATTEMPTS = 3;
/** Signed URLs within this window are considered unsafe to reuse. */
const URL_SAFETY_MARGIN_MS = 30_000;
/** TTL for entries whose provider did not report an expiry. */
const UNKNOWN_EXPIRY_TTL_MS = 30 * 60_000;
/** Whole-resolution cache entries older than this are dropped. */
const RESOLUTION_MAX_AGE_MS = 60 * 60_000;

export interface ResolvePlaybackOptions {
  track: Track;
  purpose?: ResolvePurpose;
  /** Skip cache and force a fresh resolution (also invalidates cached URL). */
  forceRefresh?: boolean;
  /** Caller-supplied signal; combined with internal supersede cancellation. */
  signal?: AbortSignal;
  /** Streaming tier; `lossless` prefers providers that can serve a lossless master. */
  quality?: AudioQuality;
}

export interface PlaybackResolution {
  stream: ResolvedStream;
  providerId: string;
  /** Total attempts across all providers. */
  attempts: number;
  fromCache: boolean;
}

export interface SourceResolutionStats {
  resolutions: number;
  cacheHits: number;
  retries: number;
  fallbacks: number;
  deduped: number;
  cancellations: number;
}

const stats: SourceResolutionStats = {
  resolutions: 0,
  cacheHits: 0,
  retries: 0,
  fallbacks: 0,
  deduped: 0,
  cancellations: 0,
};

export function getSourceResolutionStats(): SourceResolutionStats {
  return { ...stats };
}

export function resetSourceResolutionStats(): void {
  stats.resolutions = 0;
  stats.cacheHits = 0;
  stats.retries = 0;
  stats.fallbacks = 0;
  stats.deduped = 0;
  stats.cancellations = 0;
}

interface CacheEntry {
  stream: ResolvedStream;
  cachedAt: number;
}

const urlCache = new Map<string, CacheEntry>();
const inFlight = new Map<string, Promise<PlaybackResolution>>();

/**
 * Session-level provider health. A provider that keeps failing (a backend
 * transport that is down, an extraction identity YouTube refuses) is parked
 * for a while instead of being retried on every track: each parked attempt
 * otherwise adds seconds of retry latency ahead of the provider that actually
 * works. Any success clears the record; a user-pinned provider is never
 * parked (the pin is an explicit instruction).
 */
interface ProviderHealthEntry {
  failures: number;
  cooldownUntil: number;
}
const providerHealth = new Map<string, ProviderHealthEntry>();
const PROVIDER_FAILURES_BEFORE_COOLDOWN = 2;
const PROVIDER_COOLDOWN_BASE_MS = 60_000;
const PROVIDER_COOLDOWN_MAX_MS = 10 * 60_000;

function recordProviderFailure(providerId: string, now = Date.now()): void {
  const entry = providerHealth.get(providerId) ?? { failures: 0, cooldownUntil: 0 };
  entry.failures += 1;
  if (entry.failures >= PROVIDER_FAILURES_BEFORE_COOLDOWN) {
    const exponent = entry.failures - PROVIDER_FAILURES_BEFORE_COOLDOWN;
    entry.cooldownUntil = now + Math.min(
      PROVIDER_COOLDOWN_MAX_MS,
      PROVIDER_COOLDOWN_BASE_MS * 2 ** exponent,
    );
  }
  providerHealth.set(providerId, entry);
}

function recordProviderSuccess(providerId: string): void {
  providerHealth.delete(providerId);
}

function providerInCooldown(providerId: string, now = Date.now()): boolean {
  const entry = providerHealth.get(providerId);
  return Boolean(entry && entry.cooldownUntil > now);
}
const trackControllers = new Map<string, AbortController>();

/** True when a resolved stream can still be handed to the audio engine. */
export function isStreamUsable(stream: ResolvedStream, now = Date.now()): boolean {
  if (stream.expiresAtMs === null) {
    return now - stream.resolvedAt < UNKNOWN_EXPIRY_TTL_MS;
  }
  return stream.expiresAtMs - URL_SAFETY_MARGIN_MS > now;
}

function cacheKey(trackId: string, purpose: ResolvePurpose, quality: AudioQuality = "high"): string {
  return `${purpose}:${quality}:${trackId}`;
}

export function invalidateCachedStream(trackId: string): void {
  for (const key of [...urlCache.keys()]) {
    if (key.endsWith(`:${trackId}`) || key === trackId) urlCache.delete(key);
  }
}

/** Drops resolver-cached streams for every track belonging to an addon. */
export function invalidateCachedStreamsForAddon(addonId: string): void {
  const marker = `:addon:${addonId}:`;
  for (const key of [...urlCache.keys()]) {
    if (key.includes(marker)) urlCache.delete(key);
  }
}

registerAddonPlaybackCacheClearer(invalidateCachedStreamsForAddon);

export function getCachedStream(trackId: string, quality?: AudioQuality): ResolvedStream | null {
  const qualities: AudioQuality[] = quality
    ? [quality]
    : ["lossless", "high", "standard", "low"];
  const purposes: ResolvePurpose[] = ["playback", "preload"];
  for (const purpose of purposes) {
    for (const tier of qualities) {
      const entry = urlCache.get(cacheKey(trackId, purpose, tier));
      if (!entry) continue;
      if (!isStreamUsable(entry.stream)) {
        invalidateCachedStream(trackId);
        return null;
      }
      return entry.stream;
    }
  }
  return null;
}

function purgeStaleCacheEntries(now: number): void {
  for (const [key, entry] of urlCache) {
    if (!isStreamUsable(entry.stream, now) || now - entry.cachedAt > RESOLUTION_MAX_AGE_MS) {
      urlCache.delete(key);
    }
  }
}

function controllerFor(trackId: string): AbortController {
  const existing = trackControllers.get(trackId);
  if (existing && !existing.signal.aborted) {
    // A newer request for the same track supersedes the older one.
    stats.cancellations += 1;
    existing.abort();
  }
  const controller = new AbortController();
  trackControllers.set(trackId, controller);
  return controller;
}

function isCancelled(err: unknown, ...signals: Array<AbortSignal | undefined>): boolean {
  if (err instanceof SourceError && err.code === "cancelled") return true;
  if (err instanceof DOMException && err.name === "AbortError") return true;
  return signals.some((s) => s?.aborted);
}

function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) {
      reject(new SourceError("cancelled", "cancelled", "resolver"));
      return;
    }
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(new SourceError("cancelled", "cancelled", "resolver"));
    };
    signal.addEventListener("abort", onAbort, { once: true });
  });
}

/** Bounded exponential backoff with full jitter. */
export function computeBackoffDelay(attempt: number, random = Math.random): number {
  const capped = Math.min(RETRY_MAX_DELAY_MS, RETRY_BASE_DELAY_MS * 2 ** (attempt - 1));
  const jitter = 0.5 + random() * 0.5; // 50-100% of the capped delay
  return Math.round(capped * jitter);
}

function orderedProviders(
  track: Track,
  overrides?: SourceProvider[],
  quality: AudioQuality = "high",
): SourceProvider[] {
  const pool = overrides ?? customProviders ?? defaultSourceProviders;
  const healthy = pool.filter((provider) => !providerInCooldown(provider.id));
  const usable = healthy.length > 0 ? healthy : pool;
  const ranked = [...usable].sort((a, b) => b.priority - a.priority);
  if (quality !== "lossless") return ranked;
  // YouTube's best is ~256 kbps, so a lossless request has to try the Neritium
  // master first; the lossy providers stay as the fallback chain.
  return ranked.sort(
    (a, b) => Number(Boolean(b.losslessCapable)) - Number(Boolean(a.losslessCapable)),
  );
}

/**
 * Applies the user's chosen source (player store → `preferredSourceId`) on top
 * of the reliability ranking. The pick moves to the front; the rest of the
 * chain keeps its order behind it, so a preferred source that cannot serve the
 * track still falls through transparently.
 */
function applySourcePreference(
  track: Track,
  providers: SourceProvider[],
  quality: AudioQuality,
): { providers: SourceProvider[]; preferredAddonId?: string } {
  const preferred = usePlayerStore.getState().preferredSourceId;
  if (!preferred) return { providers };

  if (preferred.startsWith("addon:")) {
    const preferredAddonId = preferred.slice("addon:".length);
    const withoutAddon = providers.filter((provider) => provider !== addonProvider);
    return {
      providers: [addonProvider, ...withoutAddon],
      preferredAddonId,
    };
  }

  const index = providers.findIndex((provider) => provider.id === preferred);
  if (index === -1) {
    // The health tracker parked the pinned provider after failures; an explicit
    // user pick outranks that: resolve it anyway, ahead of the rest.
    const pool = customProviders ?? defaultSourceProviders;
    const pinned = pool.find((provider) => provider.id === preferred);
    if (!pinned) return { providers };
    return { providers: [pinned, ...providers] };
  }
  if (index <= 0) return { providers };
  const preferredProvider = providers[index];
  const rest = providers.filter((_, i) => i !== index);
  return { providers: [preferredProvider, ...rest] };
}

let customProviders: SourceProvider[] | null = null;

/** Test hook: replace the provider set without touching the network. */
export function __setCustomProviders(providers: SourceProvider[] | null): void {
  customProviders = providers;
}

/**
 * Verifies a provider actually resolved *this* recording before we play it.
 * A mismatching recording id is only acceptable when its metadata scores above
 * MIN_AUTO_MATCH_CONFIDENCE: otherwise playback falls through to the next
 * source instead of silently substituting a cover/live/remix.
 */
async function verifyRecordingIdentity(
  track: Track,
  stream: ResolvedStream,
  provider: SourceProvider,
): Promise<void> {
  if (stream.providerTrackId === track.id) return;

  // A provider that searched a foreign catalog already scored its candidate
  // against the requested recording; looking that id up in the YouTube
  // catalog would always fail and reject a valid stream.
  if (stream.matchConfidence !== undefined) {
    if (stream.matchConfidence >= MIN_AUTO_MATCH_CONFIDENCE) return;
    throw new SourceError(
      "unavailable",
      `Source returned a different recording (confidence ${stream.matchConfidence.toFixed(2)})`,
      provider.id,
    );
  }

  const confidence = provider.matchConfidence(track);
  if (confidence >= MIN_AUTO_MATCH_CONFIDENCE) return;

  // Provider flagged uncertainty: score the actual recording we got back.
  let candidate;
  try {
    const { api } = await import("@/shared/api");
    candidate = await api.getTrack(stream.providerTrackId);
  } catch (err) {
    // A failed *metadata lookup* is not evidence that the stream is the wrong
    // recording. Treating it as one marked perfectly good tracks unavailable
    // whenever the catalog request was slow/offline, so accept the stream the
    // provider already resolved and keep the failure in the log.
    log(
      "yellow",
      "sources",
      `could not verify recording identity for ${provider.id} (${err instanceof Error ? err.message : String(err)}); playing the resolved stream`,
    );
    return;
  }

  const score = scoreRecordingMatch(track, candidate);
  if (score.confidence >= MIN_AUTO_MATCH_CONFIDENCE) return;
  throw new SourceError(
    "unavailable",
    `Source returned a different recording (${score.reasons.join("; ") || "low match"})`,
    provider.id,
  );
}

async function resolveWithProviders(
  track: Track,
  purpose: ResolvePurpose,
  forceRefresh: boolean,
  signal: AbortSignal,
  quality: AudioQuality = "high",
  overrides?: SourceProvider[],
): Promise<PlaybackResolution> {
  const preference = applySourcePreference(
    track,
    orderedProviders(track, overrides, quality),
    quality,
  );
  const providers = preference.providers;
  const preferredAddonId = preference.preferredAddonId;
  let attempts = 0;
  let lastError: SourceError | null = null;
  let usedFallback = false;

  for (let index = 0; index < providers.length; index++) {
    const provider = providers[index];
    if (!provider.supports(track)) {
      // A user-picked native source cannot accept an addon's namespaced id
      // directly. Match the recording on the native catalog and resolve the
      // pick against the match before moving on.
      if (index === 0 && !preferredAddonId && track.addon) {
        const switched = await resolveNativeFallback(
          track,
          { track, purpose, signal, forceRefresh, quality },
          [provider],
        );
        if (switched) {
          return {
            stream: switched,
            providerId: provider.id,
            attempts: attempts + 1,
            fromCache: false,
          };
        }
      }
      log("yellow", "sources", `skip ${provider.id}: unsupported on this platform`);
      continue;
    }

    for (let attempt = 1; attempt <= RETRY_MAX_ATTEMPTS; attempt++) {
      if (signal.aborted) throw new SourceError("cancelled", "cancelled", provider.id);
      attempts += 1;
      try {
        const stream = await provider.resolve({
          track,
          purpose,
          signal,
          forceRefresh,
          quality,
          preferredAddonId,
        });
        recordProviderSuccess(provider.id);
        if (signal.aborted) throw new SourceError("cancelled", "cancelled", provider.id);
        if (!stream.url) {
          throw new SourceError("invalid_response", "empty stream url", provider.id);
        }
        await verifyRecordingIdentity(track, stream, provider);

        if (usedFallback) stats.fallbacks += 1;
        if (index > 0 || attempt > 1) {
          log(
            "cyan",
            "sources",
            `resolved via ${provider.id} (attempt ${attempt}, provider #${index + 1})`,
          );
        }
        return { stream, providerId: provider.id, attempts, fromCache: false };
      } catch (err) {
        if (isCancelled(err, signal)) {
          throw new SourceError("cancelled", "cancelled", provider.id);
        }
        const sourceErr =
          err instanceof SourceError
            ? err
            : new SourceError("network", (err as Error)?.message ?? String(err), provider.id);
        lastError = sourceErr;
        recordProviderFailure(provider.id);

        // Permanent for this provider → stop retrying it, move to next source.
        if (!isRetryableCode(sourceErr.code)) {
          log(
            "yellow",
            "sources",
            `${provider.id} → ${sourceErr.code}: ${sourceErr.message}`,
          );
          break;
        }

        // A 5xx is rarely a per-attempt flake worth two more round trips while
        // the user waits for sound: retry once, then hand over to the next
        // provider (which the health tracker also parks after repeat failures).
        const attemptCap = sourceErr.code === "server" ? 2 : RETRY_MAX_ATTEMPTS;
        if (attempt < attemptCap) {
          stats.retries += 1;
          const delay = computeBackoffDelay(attempt);
          log(
            "yellow",
            "sources",
            `${provider.id} transient ${sourceErr.code}, retry ${attempt}/${RETRY_MAX_ATTEMPTS - 1} in ${delay}ms`,
          );
          await sleep(delay, signal);
        }
      }
    }
    usedFallback = true;
  }

  if (lastError) throw lastError;
  throw new SourceError(
    "unsupported",
    "No supported playback source can play this track",
    "resolver",
  );
}

/**
 * Resolves a playable, unexpired stream for `track`.
 *
 * Concurrent calls for the same track share one in-flight request. A newer
 * request for the same track aborts the older one, so a rapid switching race
 * can never apply a stale stream.
 */
/** How long the songs-catalog lookup stays trusted per track id. */
const SONG_VERSION_TTL_MS = 24 * 60 * 60 * 1000;
const songVersionCache = new Map<string, { id: string | null; at: number }>();

/**
 * Finds the song release for a track that may point at its music video: a
 * songs-filter catalog search scored against the reference track, accepted
 * only when the identity is confident and the duration agrees. Applied at the
 * resolver so every YouTube provider (client extraction, session, proxy)
 * streams the release, not the film. Returns null when the track already is
 * the song (or no confident song exists).
 */
async function songVersionFor(track: Track, signal?: AbortSignal): Promise<Track> {
  const videoId = toVideoId(track.id);
  if (!videoId) return track;
  const cached = songVersionCache.get(track.id);
  if (cached && Date.now() - cached.at < SONG_VERSION_TTL_MS) {
    return cached.id ? { ...track, id: cached.id } : track;
  }

  const query = `${track.title} ${track.artists ?? ""}`.trim();
  const results = await searchRaw(query, "track", signal);
  let best: { id: string; confidence: number } | null = null;
  for (const item of results) {
    if (item.type !== "track") continue;
    if (toVideoId(item.id) === videoId) {
      // The requested id already is the song: nothing to upgrade.
      songVersionCache.set(track.id, { id: null, at: Date.now() });
      return track;
    }
    if (looksLikeMusicVideo(item.title)) continue;
    const candidate = {
      id: item.id,
      title: item.title,
      artists: item.artists.map((a) => ({ name: a.name })),
      durationMs: item.durationMs,
    };
    // Older catalog records (liner history) carry no duration; scoring with
    // the candidate's own duration lets title+artist identity decide, and
    // the songs-only filter plus the MV title guard keep covers out.
    const reference = track.durationMs > 0 ? track : { ...track, durationMs: item.durationMs };
    const score = scoreRecordingMatch(reference, candidate);
    if (score.confidence < MIN_AUTO_MATCH_CONFIDENCE) continue;
    if (track.durationMs > 0 && Math.abs(candidate.durationMs - track.durationMs) > 2500) continue;
    if (!best || score.confidence > best.confidence) best = { id: item.id, confidence: score.confidence };
  }
  const id = best?.id ?? null;
  songVersionCache.set(track.id, { id, at: Date.now() });
  if (id) log("cyan", "resolver", `song version for "${track.title}": ${videoId} -> ${id}`);
  return id ? { ...track, id } : track;
}

export function resolvePlayback(options: ResolvePlaybackOptions): Promise<PlaybackResolution> {
  const { track, purpose = "playback", forceRefresh = false, signal, quality = "high" } = options;
  if (!track?.id) {
    return Promise.reject(new SourceError("invalid_response", "track id missing", "resolver"));
  }

  purgeStaleCacheEntries(Date.now());

  if (!forceRefresh) {
    const cached = getCachedStream(track.id, quality);
    if (cached && (purpose === "playback" || isStreamUsable(cached))) {
      stats.cacheHits += 1;
      return Promise.resolve({
        stream: cached,
        providerId: cached.providerId,
        attempts: 0,
        fromCache: true,
      });
    }
  } else {
    invalidateCachedStream(track.id);
    // An explicit refresh supersedes any in-flight request for this track.
    cancelPendingResolution(track.id);
  }

  const key = cacheKey(track.id, purpose, quality);
  const existing = inFlight.get(key);
  if (existing) {
    stats.deduped += 1;
    return existing;
  }

  const controller = controllerFor(track.id);
  const controllerSignal = controller.signal;

  let promise!: Promise<PlaybackResolution>;
  promise = (async (): Promise<PlaybackResolution> => {
    const abort = () => controller.abort();
    if (signal) {
      if (signal.aborted) throw new SourceError("cancelled", "cancelled", "resolver");
      signal.addEventListener("abort", abort, { once: true });
    }
    try {
      stats.resolutions += 1;
      const resolveTrack = await songVersionFor(track, controllerSignal);
      const resolution = await resolveWithProviders(
        resolveTrack,
        purpose,
        forceRefresh,
        controllerSignal,
        quality,
      );
      urlCache.set(key, { stream: resolution.stream, cachedAt: Date.now() });
      return resolution;
    } finally {
      if (signal) signal.removeEventListener("abort", abort);
      if (inFlight.get(key) === promise) inFlight.delete(key);
      if (trackControllers.get(track.id) === controller) {
        trackControllers.delete(track.id);
      }
    }
  })();

  inFlight.set(key, promise);
  return promise;
}

/**
 * Pre-resolves the next queued track. Failures are swallowed on purpose: a
 * failed preload must never affect current playback.
 */
export function preResolveNext(track: Track, quality: AudioQuality = "high"): void {
  if (!track?.id || urlCache.has(cacheKey(track.id, "preload", quality))) return;
  void resolvePlayback({ track, purpose: "preload", quality }).catch((err) => {
    if (!(err instanceof SourceError) || err.code !== "cancelled") {
      log("yellow", "sources", `preload resolve failed for "${track.title}": ${err?.message ?? err}`);
    }
  });
}

/** Cancels any pending resolution for a track (e.g. it was removed). */
export function cancelPendingResolution(trackId: string): void {
  const controller = trackControllers.get(trackId);
  if (controller && !controller.signal.aborted) {
    stats.cancellations += 1;
    controller.abort();
  }
  for (const key of [...inFlight.keys()]) {
    if (key.endsWith(`:${trackId}`)) inFlight.delete(key);
  }
}

/** Test-only: clears caches and pending requests. */
export function __resetSourceResolverForTests(): void {
  for (const controller of trackControllers.values()) {
    try {
      controller.abort();
    } catch {
      /* noop */
    }
  }
  trackControllers.clear();
  inFlight.clear();
  urlCache.clear();
  customProviders = null;
  resetSourceResolutionStats();
}
