import type { Track } from "@/shared/types";
import { api, toClientTrack } from "@/shared/api";
import { extractAudioStream } from "@/shared/api/innertubeClient";
import { toVideoId } from "@/shared/media/innertube";
import {
  YtMusicExtractError,
  extractYtMusicAudio,
  streamExpiryFromUrl,
  type YtMusicQuality,
  type YtMusicStream,
} from "@/shared/media/innertube/ytmusic";
import { isYtDlpAvailable, resolveYtDlpStream } from "@/shared/media/ytdlp";
import { resolvePipedAudio } from "@/shared/media/piped";
import {
  addonStreamMimeType,
  resolveAddonStream,
  searchAddon,
} from "@/features/addons/lib/addonClient";
import { getAddonSource } from "@/features/addons/store/addonStore";
import { usePlayerStore } from "../store/playerStore";
import { log } from "@/shared/utils/logger";
import {
  resolveJioSaavnMedia,
  searchJioSaavn,
  type JioSaavnCandidate,
} from "@/shared/media/jiosaavn";
import { searchLavalink } from "@/shared/media/lavalink";
import { resolveLavalinkAudio } from "./lavalinkAudio";
import { isCodecSupported, canExecuteDirectInnertubePlans } from "./codecSupport";
import { scoreRecordingMatch } from "./matchConfidence";
import {
  classifySourceError,
  resolveDirectInnertubeStream,
  resolveProxyInnertubeStream,
  resolveSessionStream,
  streamExpiryMs,
} from "../engine/streamResolverLegacy";
import {
  MIN_AUTO_MATCH_CONFIDENCE,
  SourceError,
  type ResolveContext,
  type ResolvedStream,
  type SourceProvider,
} from "./types";
import type { AudioQuality } from "../store/playerStore";

/**
 * Legitimate playback sources for Neritium.
 *
 * Every provider resolves streams through the app's existing signed playback
 * session API (`POST /v1/tracks/:id/playback`). No stream URL is invented and
 * no provider endpoint is scraped:
 *
 *  - `neritium-auto`         — one session request, server-selected transport and
 *                           codec. This is the app's historical behaviour and
 *                           the most reliable path.
 *  - `neritium-direct-aac`   — direct Innertube player request, MP4/AAC.
 *  - `neritium-direct-opus`  — direct Innertube player request, WebM/Opus.
 *  - `neritium-proxy-aac`    — Neritium's own proxy transport (explicit request).
 *
 * Providers are ranked by expected reliability and codec compatibility, so a
 * browser that cannot decode Opus (e.g. Safari) never receives an Opus stream.
 * Direct providers only run where the renderer may call youtube.com directly
 * (Electron / Android native bridge); elsewhere the proxy fallback serves.
 */

interface NeritiumProviderConfig {
  id: string;
  label: string;
  priority: number;
  /** The server can answer with the lossless master for this provider. */
  losslessCapable?: boolean;
  /** "auto" = let the server pick the transport in a single round-trip. */
  transport: "auto" | "direct" | "proxy";
  preferredCodec?: "aac" | "opus";
  /** mime/codec pair that must be decodable on this platform. */
  mime?: string;
  codec?: string;
  /** Direct execution requires a CORS-privileged renderer. */
  requiresDirectExecution?: boolean;
}

function createNeritiumProvider(config: NeritiumProviderConfig): SourceProvider {
  return {
    id: config.id,
    priority: config.priority,
    label: config.label,
    losslessCapable: config.losslessCapable,

    supports(track: Track): boolean {
      if (!track?.id) return false;
      if (config.requiresDirectExecution && !canExecuteDirectInnertubePlans()) return false;
      if (config.mime && !isCodecSupported(config.mime, config.codec)) return false;
      return true;
    },

    matchConfidence(): number {
      // Streams are resolved by the exact catalog id we ask for, so any
      // returned recording is the requested one unless the provider says
      // otherwise (validated in the resolver via `providerTrackId`).
      return 1;
    },

    async resolve(ctx: ResolveContext): Promise<ResolvedStream> {
      const options = {
        signal: ctx.signal,
        preferredCodec: config.preferredCodec,
        providerId: config.id,
        quality: ctx.quality,
      };
      try {
        // The proxy transport is only for clients that cannot reach YouTube
        // themselves (a browser). On Electron/Android the backend's proxy
        // cannot fetch googlevideo — it is refused as a datacenter client — so
        // asking it for a stream just produces a 502 the player has to survive.
        if (config.transport === "proxy" && canExecuteDirectInnertubePlans()) {
          throw new SourceError(
            "unsupported",
            "Proxy playback is not used where the client can resolve streams itself",
            config.id,
          );
        }
        if (config.transport === "auto" && canExecuteDirectInnertubePlans()) {
          // Same reason: a native client resolves directly instead of taking
          // the server-selected proxy session.
          return await resolveDirectInnertubeStream(ctx.track, options);
        }
        if (config.transport === "auto") {
          // Let the server pick the transport — unless this renderer cannot
          // execute Innertube plans directly (plain browser, no CORS bypass),
          // in which case explicitly request the proxy transport.
          const transport = canExecuteDirectInnertubePlans() ? undefined : "proxy";
          const session = await api.createPlaybackSession(
            ctx.track.id,
            config.preferredCodec,
            ctx.signal,
            transport,
            ctx.quality,
          );
          return await resolveSessionStream(ctx.track, session, options);
        }
        if (config.transport === "proxy") {
          return await resolveProxyInnertubeStream(ctx.track, options);
        }
        return await resolveDirectInnertubeStream(ctx.track, options);
      } catch (err) {
        throw classifySourceError(err, config.id);
      }
    },
  };
}

/** Server-selected transport — one round-trip, handles either response shape. */
// The auto provider asks the server for the stream, so when the backend keeps a
// lossless master it is the only source that can serve it.
export const neritiumAutoProvider = createNeritiumProvider({
  id: "neritium-auto",
  label: "Neritium",
  priority: 100,
  transport: "auto",
  losslessCapable: true,
});

export const neritiumDirectAacProvider = createNeritiumProvider({
  id: "neritium-direct-aac",
  label: "Neritium (direct, MP4/AAC)",
  priority: 90,
  transport: "direct",
  preferredCodec: "aac",
  mime: "audio/mp4",
  codec: "mp4a.40.2",
  requiresDirectExecution: true,
});

export const neritiumDirectOpusProvider = createNeritiumProvider({
  id: "neritium-direct-opus",
  label: "Neritium (direct, WebM/Opus)",
  priority: 85,
  transport: "direct",
  preferredCodec: "opus",
  mime: "audio/webm",
  codec: "opus",
  requiresDirectExecution: true,
});

export const neritiumProxyAacProvider = createNeritiumProvider({
  id: "neritium-proxy-aac",
  label: "Neritium (proxy transport)",
  priority: 70,
  transport: "proxy",
  preferredCodec: "aac",
  mime: "audio/mp4",
  codec: "mp4a.40.2",
});

/** YouTube has no lossless tier; `lossless` resolves as `high`. */
function toYtQuality(quality: AudioQuality): YtMusicQuality {
  return quality === "low" ? "low" : quality === "standard" ? "standard" : "high";
}

function fromYtMusicStream(stream: YtMusicStream, ctx: ResolveContext): ResolvedStream {
  return {
    url: stream.url,
    headers: stream.headers,
    mimeType: stream.mimeType,
    codec: stream.codec,
    bitrate: stream.bitrate,
    itag: stream.itag,
    expiresAtMs: stream.expiresAtMs ?? streamExpiryFromUrl(stream.url),
    boundedRangeOnly: stream.boundedRangeOnly,
    providerId: "innertube-client",
    providerTrackId: ctx.track.id,
    quality: ctx.quality,
    resolvedAt: stream.resolvedAt,
  };
}

/**
 * Client-side Innertube extraction (the yt-dlp technique). Runs the Innertube
 * `player` request directly from the renderer, so it needs no Neritium backend and
 * keeps working when `api.tryliner.fun` is down. Highest priority: it resolves
 * from the exact videoId (track.id), so the recording is always the one asked
 * for. The Neritium providers below remain as fallbacks.
 *
 * The extraction itself is the Metrolist/InnerTubeX-style YouTube Music pipeline
 * (`shared/media/innertube/ytmusic`): alternative client configurations with
 * per-client request shapes and headers, signature deciphering + n-transform,
 * PO-token attestation where required, quality-tiered format selection over the
 * original audio track, signed-URL expiry, and intelligent retries with client
 * health tracking. The previous direct-client extraction is preserved as the
 * fallback so behaviour only ever widens.
 */
export const innertubeClientProvider: SourceProvider = {
  id: "innertube-client",
  priority: 110,
  label: "YouTube Music (client extraction)",

  supports(track: Track): boolean {
    if (!track?.id) return false;
    // Extraction needs a real YouTube id. SoundCloud (`sc:…`) and local-file
    // tracks would otherwise burn an extraction attempt (and its timeout)
    // before falling through to a provider that can actually serve them.
    if (!toVideoId(track.id)) return false;
    // Only where the renderer may call Innertube directly (Electron / Android
    // native bridge); a plain browser would be blocked by CORS.
    return canExecuteDirectInnertubePlans();
  },

  matchConfidence(): number {
    // Resolved by the exact videoId, so it is the same recording.
    return 1;
  },

  async resolve(ctx: ResolveContext): Promise<ResolvedStream> {
    // Prefer Opus where the platform can decode it, otherwise AAC/MP4.
    const preferredCodec = isCodecSupported("audio/webm", "opus") ? "opus" : "aac";
    const videoId = toVideoId(ctx.track.id);
    if (!videoId) {
      throw new SourceError("unsupported", "Not a YouTube track", "innertube-client");
    }
    try {
      const stream = await extractYtMusicAudio(videoId, {
        signal: ctx.signal,
        preferredCodec,
        quality: toYtQuality(ctx.quality),
      });
      return fromYtMusicStream(stream, ctx);
    } catch (err) {
      if (err instanceof YtMusicExtractError && err.code === "cancelled") {
        throw classifySourceError(new DOMException("Resolution cancelled", "AbortError"), "innertube-client");
      }
      // The classic direct-client extraction (unciphered VISIONOS/ANDROID/IOS
      // URLs) stays wired as the safety net behind the YouTube Music pipeline.
      try {
        const result = await extractAudioStream(ctx.track.id, preferredCodec, ctx.signal);
        return {
          url: result.url,
          mimeType: result.mimeType,
          codec: result.codec,
          bitrate: result.bitrate,
          expiresAtMs: streamExpiryMs(result.url),
          boundedRangeOnly: (result as { boundedRangeOnly?: boolean }).boundedRangeOnly,
          providerId: "innertube-client",
          providerTrackId: ctx.track.id,
          quality: ctx.quality,
          resolvedAt: Date.now(),
        };
      } catch (legacyErr) {
        throw classifySourceError(legacyErr, "innertube-client");
      }
    }
  },
};

/**
 * Locally installed yt-dlp (desktop only).
 *
 * Runs after Innertube and the Neritium session because spawning a process is
 * slower, but before the derivative direct/proxy transports: it is an
 * independent extractor that keeps working when YouTube refuses our player
 * requests (bot check, stale client, missing PO token).
 */
export const ytDlpProvider: SourceProvider = {
  id: "ytdlp",
  priority: 95,
  label: "yt-dlp (local)",

  supports(track: Track): boolean {
    return Boolean(track?.id) && Boolean(toVideoId(track.id)) && isYtDlpAvailable();
  },

  matchConfidence(): number {
    return 1;
  },

  async resolve(ctx: ResolveContext): Promise<ResolvedStream> {
    const videoId = toVideoId(ctx.track.id);
    if (!videoId) {
      throw new SourceError("unsupported", "Not a YouTube track", "ytdlp");
    }
    const stream = await resolveYtDlpStream(videoId, ctx.signal);
    if (!stream) {
      throw new SourceError("unavailable", "yt-dlp could not resolve this track", "ytdlp");
    }
    return {
      url: stream.url,
      mimeType: stream.mimeType,
      codec: stream.codec ?? "aac",
      bitrate: stream.bitrate ?? 0,
      expiresAtMs: stream.expiresAtMs,
      providerId: "ytdlp",
      providerTrackId: ctx.track.id,
      quality: ctx.quality,
      resolvedAt: Date.now(),
    };
  },
};


/**
 * Piped — an independent YouTube frontend. It resolves a video id through a
 * community instance instead of YouTube's own player endpoint, which is the
 * useful part when every Innertube client identity is rate-limited or stale.
 *
 * Kept late in the chain: instances are volunteer-run, so a dead one must not
 * delay the normal YouTube path. Failed instances are cooled down inside the
 * client for ten minutes.
 */
export const pipedProvider: SourceProvider = {
  id: "piped",
  priority: 45,
  label: "Piped (YouTube frontend)",

  supports(track: Track): boolean {
    return Boolean(track?.id) && Boolean(toVideoId(track.id)) && canExecuteDirectInnertubePlans();
  },

  matchConfidence(): number {
    return 1;
  },

  async resolve(ctx: ResolveContext): Promise<ResolvedStream> {
    const videoId = toVideoId(ctx.track.id);
    if (!videoId) {
      throw new SourceError("unsupported", "Not a YouTube track", "piped");
    }
    try {
      const preferredCodec = isCodecSupported("audio/webm", "opus") ? "opus" : "aac";
      const stream = await resolvePipedAudio(videoId, preferredCodec, ctx.signal);
      return {
        url: stream.url,
        headers: {
          "User-Agent":
            "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
          Referer: "https://piped.video/",
        },
        mimeType: stream.mimeType,
        codec: stream.codec?.includes("opus") || stream.mimeType.includes("webm") ? "opus" : "mp4a.40.2",
        bitrate: stream.bitrate ?? 0,
        expiresAtMs: stream.expiresAtMs,
        providerId: "piped",
        providerTrackId: ctx.track.id,
        quality: ctx.quality,
        resolvedAt: Date.now(),
      };
    } catch (err) {
      throw classifySourceError(err, "piped");
    }
  },
};

function jioSaavnQuery(track: Track): string {
  return `${track.title} ${track.artists ?? ""}`.replace(/\s+/g, " ").trim();
}

function scoreJioSaavnCandidate(track: Track, candidate: JioSaavnCandidate): number {
  return scoreRecordingMatch(track, {
    id: candidate.id,
    title: candidate.title,
    artists: candidate.artists.join(", "),
    durationMs: candidate.durationMs,
    album: candidate.album ? { title: candidate.album } : null,
  }).confidence;
}

/**
 * JioSaavn — an independent licensed catalog with worldwide availability for
 * its Indian catalogue and some international titles. It is searched by
 * title/artist and only accepted when the candidate scores as the same
 * recording; a cover or remix never substitutes silently.
 *
 * It sits last because its catalog is narrower than YouTube's; it exists to
 * cover tracks YouTube refuses or cannot serve.
 */
export const jioSaavnProvider: SourceProvider = {
  id: "jiosaavn",
  priority: 40,
  label: "JioSaavn",

  supports(track: Track): boolean {
    return Boolean(track?.title) && Boolean(track?.id) && canExecuteDirectInnertubePlans();
  },

  matchConfidence(): number {
    // Real confidence is computed per candidate in resolve(); a track id from
    // JioSaavn is never the YouTube id, so this static value cannot be used.
    return 0;
  },

  async resolve(ctx: ResolveContext): Promise<ResolvedStream> {
    const query = jioSaavnQuery(ctx.track);
    const queries = query ? [query, ctx.track.title] : [ctx.track.title];
    let best: { candidate: JioSaavnCandidate; confidence: number } | null = null;
    try {
      for (const candidateQuery of queries) {
        const candidates = await searchJioSaavn(candidateQuery, ctx.signal);
        for (const candidate of candidates) {
          const confidence = scoreJioSaavnCandidate(ctx.track, candidate);
          if (
            confidence >= MIN_AUTO_MATCH_CONFIDENCE &&
            (!best || confidence > best.confidence)
          ) {
            best = { candidate, confidence };
          }
        }
        if (best?.confidence === 1) break;
      }
      if (!best) {
        throw new SourceError(
          "unavailable",
          "JioSaavn has no matching recording",
          "jiosaavn",
        );
      }
      const stream = resolveJioSaavnMedia(best.candidate);
      return {
        url: stream.url,
        headers: {
          "User-Agent":
            "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
          Referer: "https://www.jiosaavn.com/",
        },
        mimeType: stream.mimeType,
        codec: "mp4a.40.2",
        bitrate: stream.bitrate,
        expiresAtMs: stream.expiresAtMs,
        providerId: "jiosaavn",
        providerTrackId: best.candidate.id,
        matchConfidence: best.confidence,
        quality: ctx.quality,
        resolvedAt: Date.now(),
      };
    } catch (err) {
      if (err instanceof SourceError) throw err;
      throw classifySourceError(err, "jiosaavn");
    }
  },
};


/**
 * Lavalink — public-node search fallback.
 *
 * Lavalink does not expose a playable URL: `loadTracks` returns metadata plus an
 * encoded track for a Discord voice connection. Its non-YouTube source managers
 * (`scsearch:`, `bfsearch:`, plain `search:`) are an independent catalog search,
 * and the matches they return are playable through SoundCloud or the media url
 * the node reports.
 *
 * YouTube is excluded. Re-resolving a node's YouTube id through the YouTube
 * extractor made this provider a duplicate of the one above it — and the worst
 * failure mode was a node hit that kept the YouTube chain from reaching the
 * catalog sources that actually have audio. See
 * `src/features/player/sources/lavalinkAudio.ts`.
 */
export const lavalinkProvider: SourceProvider = {
  id: "lavalink",
  priority: 35,
  label: "Lavalink (public node search)",

  supports(track: Track): boolean {
    return Boolean(track?.title) && Boolean(track?.id) && canExecuteDirectInnertubePlans();
  },

  matchConfidence(): number {
    // The candidate comes from a foreign search and is scored in resolve().
    return 0;
  },

  async resolve(ctx: ResolveContext): Promise<ResolvedStream> {
    const query = `${ctx.track.title} ${ctx.track.artists ?? ""}`
      .replace(/\s+/g, " ")
      .trim();
    try {
      const candidates = await searchLavalink(query, ctx.signal);
      const stream = await resolveLavalinkAudio(ctx.track, candidates, ctx.signal);
      if (!stream) {
        throw new SourceError("unavailable", "Lavalink found no playable recording", "lavalink");
      }
      return {
        ...stream,
        quality: ctx.quality,
        resolvedAt: Date.now(),
      };
    } catch (err) {
      if (err instanceof SourceError) throw err;
      throw classifySourceError(err, "lavalink");
    }
  },
};

const nativeSourceProviders: SourceProvider[] = [
  innertubeClientProvider,
  neritiumAutoProvider,
  ytDlpProvider,
  neritiumDirectAacProvider,
  neritiumDirectOpusProvider,
  neritiumProxyAacProvider,
  pipedProvider,
  jioSaavnProvider,
  lavalinkProvider,
];

const NATIVE_FALLBACK_BUDGET_MS = 15_000;

/**
 * Finds a native catalog recording for an addon track. Addon results do not
 * carry a YouTube/Spotify id, so transparent fallback searches the native
 * catalog by title/artist and only accepts a confident match.
 */
export async function resolveNativeFallback(
  track: Track,
  ctx: ResolveContext,
  /** Restrict the native chain (used when the user picked a specific source). */
  onlyProviders?: SourceProvider[],
): Promise<ResolvedStream | null> {
  const query = `${track.title} ${track.artists ?? ""}`.replace(/\s+/g, " ").trim();
  if (!query) return null;

  const controller = new AbortController();
  const onAbort = () => controller.abort();
  if (ctx.signal.aborted) return null;
  ctx.signal.addEventListener("abort", onAbort, { once: true });
  const timer = setTimeout(() => controller.abort(), NATIVE_FALLBACK_BUDGET_MS);

  try {
    let best: { candidate: Track; confidence: number } | null = null;
    try {
      const result = await api.search(query, "track");
      for (const item of result.items) {
        if (item.type !== "track") continue;
        const candidate = toClientTrack(item);
        if (!candidate.id) continue;
        const confidence = scoreRecordingMatch(track, candidate).confidence;
        if (
          confidence >= MIN_AUTO_MATCH_CONFIDENCE &&
          (!best || confidence > best.confidence)
        ) {
          best = { candidate, confidence };
        }
      }
    } catch (err) {
      log(
        "yellow",
        "addons",
        `native fallback search failed for "${track.title}": ${err instanceof Error ? err.message : String(err)}`,
      );
      return null;
    }

    if (!best) return null;

    const providers = (onlyProviders ?? [...nativeSourceProviders]).sort(
      (a, b) => b.priority - a.priority,
    );
    for (const provider of providers) {
      if (!provider.supports(best.candidate)) continue;
      try {
        const stream = await provider.resolve({
          track: best.candidate,
          purpose: ctx.purpose,
          signal: controller.signal,
          forceRefresh: true,
          quality: ctx.quality,
        });
        return {
          ...stream,
          providerTrackId: stream.providerTrackId || best.candidate.id,
          matchConfidence: stream.matchConfidence ?? best.confidence,
        };
      } catch (err) {
        if (ctx.signal.aborted) return null;
        log(
          "yellow",
          "addons",
          `native fallback via ${provider.id} failed: ${err instanceof Error ? err.message : String(err)}`,
        );
      }
    }
    return null;
  } finally {
    clearTimeout(timer);
    ctx.signal.removeEventListener("abort", onAbort);
  }
}

/**
 * Resolves the current recording through a user-pinned addon source.
 *
 * The pin may name a different addon than the track's own, or an addon at all
 * for a native-catalog track. Either way the recording is matched on that
 * source's catalog by title/artist/duration (same `MIN_AUTO_MATCH_CONFIDENCE`
 * bar as the native fallback) and streamed from there.
 */
async function resolveViaPinnedAddon(
  ctx: ResolveContext,
  addonId: string,
): Promise<ResolvedStream | null> {
  const source = getAddonSource(addonId);
  if (!source || !source.enabled) {
    log(
      "yellow",
      "addons",
      `pinned source ${addonId} is missing or disabled; ignoring the pin for "${ctx.track.title}"`,
    );
    return null;
  }

  const query = `${ctx.track.title} ${ctx.track.artists ?? ""}`
    .replace(/\s+/g, " ")
    .trim();
  if (!query) return null;

  try {
    const candidates = await searchAddon(source, query, ctx.signal);
    let best: { candidate: Track; confidence: number } | null = null;
    for (const candidate of candidates) {
      const confidence = scoreRecordingMatch(ctx.track, candidate).confidence;
      if (
        confidence >= MIN_AUTO_MATCH_CONFIDENCE &&
        (!best || confidence > best.confidence)
      ) {
        best = { candidate, confidence };
      }
    }
    if (!best) {
      log(
        "yellow",
        "addons",
        `pinned source "${source.name}" has no confident match for "${ctx.track.title}"`,
      );
      return null;
    }

    const addonRef = best.candidate.addon;
    if (!addonRef) return null;
    const stream = await resolveAddonStream(
      source,
      addonRef,
      ctx.signal,
      ctx.forceRefresh,
    );
    log(
      "cyan",
      "addons",
      `played "${ctx.track.title}" from pinned source "${source.name}"`,
    );
    return {
      url: stream.url,
      mimeType: addonStreamMimeType(stream),
      codec: (stream.codec ?? addonRef.codec ?? "flac") || "flac",
      bitrate: stream.bitrate ?? addonRef.bitrate ?? undefined,
      bitDepth: typeof stream.bitDepth === "number" ? stream.bitDepth : undefined,
      sampleRate:
        typeof stream.sampleRate === "number" ? stream.sampleRate : undefined,
      audioQuality:
        stream.audioQuality ?? stream.quality ?? addonRef.audioQuality ?? undefined,
      container: stream.container ?? undefined,
      // Addon URLs are not signed with a known expiry; the resolver applies
      // its conservative unknown-expiry TTL.
      expiresAtMs: null,
      providerId: "addon",
      providerTrackId: ctx.track.id,
      matchConfidence: 1,
      quality: ctx.quality,
      resolvedAt: Date.now(),
    };
  } catch (err) {
    if (ctx.signal.aborted) throw classifySourceError(err, "addon");
    log(
      "yellow",
      "addons",
      `pinned source "${source.name}" failed for "${ctx.track.title}": ${err instanceof Error ? err.message : String(err)}`,
    );
    return null;
  }
}

/**
 * Addon playback provider.
 *
 * Resolves the stored source's `/stream/<id>` endpoint and hands the returned
 * URL to the player untouched. That URL is the gateway's byte-range proxy for
 * `mono_` ids, so the media element can seek normally. Any failure (missing or
 * disabled source, timeout, HTTP error, empty response) falls through to the
 * native catalog without surfacing an error dialog.
 */
export const addonProvider: SourceProvider = {
  id: "addon",
  // Client extraction normally ranks first, but it only accepts real YouTube
  // ids and therefore never competes for an addon track. This stays above every
  // provider that would accept one, so addon playback is tried first.
  priority: 105,
  label: "Addon",
  losslessCapable: true,

  supports(track: Track): boolean {
    if (track?.addon?.addonId) return true;
    // A pinned addon source must stay selectable even for native-catalog
    // tracks: the resolver matches the recording on that source first.
    const preferred = usePlayerStore.getState().preferredSourceId;
    return Boolean(preferred?.startsWith("addon:"));
  },

  matchConfidence(): number {
    return 1;
  },

  async resolve(ctx: ResolveContext): Promise<ResolvedStream> {
    const ref = ctx.track.addon;
    let lastError: unknown = null;

    // Cross-source switch: the user pinned a different addon than the one the
    // track came from (or pinned an addon for a native track). Match the
    // recording on that source with the same scoring the native fallback uses;
    // a failure falls back to the track's own chain.
    if (ctx.preferredAddonId && ctx.preferredAddonId !== ref?.addonId) {
      const pinned = await resolveViaPinnedAddon(ctx, ctx.preferredAddonId);
      if (pinned) return pinned;
    }

    if (ref) {
      const source = getAddonSource(ref.addonId);
      if (!source) {
        log(
          "yellow",
          "addons",
          `source ${ref.addonId} is no longer configured; falling back to native for "${ctx.track.title}"`,
        );
      } else if (!source.enabled) {
        log(
          "yellow",
          "addons",
          `source "${source.name}" is disabled; falling back to native for "${ctx.track.title}"`,
        );
      } else {
        try {
          const stream = await resolveAddonStream(source, ref, ctx.signal, ctx.forceRefresh);
          return {
            url: stream.url,
            mimeType: addonStreamMimeType(stream),
            codec: (stream.codec ?? ref.codec ?? "flac") || "flac",
            bitrate: stream.bitrate ?? ref.bitrate ?? undefined,
            bitDepth: typeof stream.bitDepth === "number" ? stream.bitDepth : undefined,
            sampleRate:
              typeof stream.sampleRate === "number" ? stream.sampleRate : undefined,
            audioQuality:
              stream.audioQuality ?? stream.quality ?? ref.audioQuality ?? undefined,
            container: stream.container ?? undefined,
            // Addon URLs are not signed with a known expiry; the resolver
            // applies its conservative unknown-expiry TTL.
            expiresAtMs: null,
            providerId: "addon",
            providerTrackId: ctx.track.id,
            matchConfidence: 1,
            quality: ctx.quality,
            resolvedAt: Date.now(),
          };
        } catch (err) {
          if (ctx.signal.aborted) throw classifySourceError(err, "addon");
          lastError = err;
          log(
            "yellow",
            "addons",
            `stream resolve failed for "${ctx.track.title}" via "${source.name}": ${err instanceof Error ? err.message : String(err)}; falling back to native`,
          );
        }
      }
    }

    const fallback = await resolveNativeFallback(ctx.track, ctx);
    if (fallback) {
      log(
        "cyan",
        "addons",
        `played "${ctx.track.title}" from native fallback (${fallback.providerId})`,
      );
      return fallback;
    }

    throw new SourceError(
      "unavailable",
      `Addon source could not play this track${lastError instanceof Error ? `: ${lastError.message}` : ""}`,
      "addon",
    );
  },
};

/** Default ordered provider list. Ordering is by priority (descending). */
export const defaultSourceProviders: SourceProvider[] = [
  addonProvider,
  ...nativeSourceProviders,
];
