import { resolveDirectAudioStream, toVideoId } from "@/shared/media/innertube";
import { extractYtMusicAudio, type YtMusicStream } from "@/shared/media/innertube/ytmusic";
import type { YtMusicQuality } from "@/shared/media/innertube/ytmusic";
import { resolveSoundCloudStream, toSoundCloudTrackId } from "@/shared/media/soundcloud";
import {
  isNeritiumProxyStreamUrl,
  resolveNeritiumStream,
} from "@/shared/media/neritium/neritiumPlayback";
import { isAbortError } from "@/shared/utils/abort";
import { log } from "@/shared/utils/logger";
import { canExecuteDirectInnertubePlans } from "../sources/codecSupport";
import { canCallYoutubeDirectly } from "@/platform/capabilities";
import { mintPoToken } from "@/shared/media/innertube/poTokenClient";
import { api, mediaUrl } from "@/shared/api";
import {
  fromInnertubeStream,
  fromNeritiumStream,
  fromSoundCloudStream,
  type PlayableTrack,
  type PlaybackStream,
} from "./playbackStream";
import { findYoutubeStandIn } from "./youtubeStandIn";
import { resolveYtDlpStream } from "@/shared/media/ytdlp";
import { resolvePipedAudio } from "@/shared/media/piped";
import {
  resolveJioSaavnMedia,
  searchJioSaavn,
  type JioSaavnCandidate,
} from "@/shared/media/jiosaavn";
import { searchLavalink } from "@/shared/media/lavalink";
import { resolveLavalinkAudio } from "@/features/player/sources/lavalinkAudio";
import { scoreRecordingMatch } from "../sources/matchConfidence";
import { resolvePlayback } from "../sources/sourceResolver";
import type { AudioQuality } from "../store/playerStore";
import type { Track } from "@/shared/types";

export type { BufferedPlaybackStream, PlayableTrack, PlaybackStream, UrlPlaybackStream } from "./playbackStream";

function toYtQuality(quality: AudioQuality): YtMusicQuality {
  return quality === "low" ? "low" : quality === "standard" ? "standard" : "high";
}

function fromYtMusicStream(stream: YtMusicStream): PlaybackStream {
  return {
    url: stream.url,
    headers: stream.headers,
    mimeType: stream.mimeType,
    codec: stream.codec,
    bitrate: stream.bitrate,
    itag: stream.itag,
    expiresAtMs: stream.expiresAtMs,
    providerId: "youtube",
    ...(stream.contentLength ? { contentLength: stream.contentLength } : {}),
  };
}

/**
 * Thrown when a browser cannot resolve audio at all: the renderer is not
 * allowed to call YouTube (CORS) and the backend has no resolver for it. This is
 * a capability failure, not a broken track, so the queue must not skip through
 * songs looking for one that works.
 */
export class WebPlaybackUnsupportedError extends Error {
  readonly code = "WEB_PLAYBACK_UNSUPPORTED";
  constructor(track: PlayableTrack) {
    super(
      `\"${track.title}\" cannot be resolved in a browser: YouTube blocks cross-origin requests and the API has no stream resolver. Use the desktop or Android app.`,
    );
    this.name = "WebPlaybackUnsupportedError";
  }
}

export function isWebPlaybackUnsupported(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    (error as { code?: string }).code === "WEB_PLAYBACK_UNSUPPORTED"
  );
}

/**
 * Resolves a track through the API's proxy transport. The Worker resolves the
 * media URL server-side and streams it, so the browser never talks to YouTube.
 *
 * A PO token is minted here first when the client can run the BotGuard VM:
 * without it, YouTube answers anonymous datacenter traffic with LOGIN_REQUIRED.
 */
async function resolveThroughBackend(
  track: PlayableTrack,
  signal?: AbortSignal,
  quality: AudioQuality = "high",
): Promise<PlaybackStream> {
  const integrity = canCallYoutubeDirectly() ? null : await mintPoToken(track.id).catch(() => null);
  const response = await api.createPlaybackSession(
    track.id,
    undefined,
    signal,
    "proxy",
    quality,
    integrity ?? undefined,
  );
  // The endpoint answers with either a proxy session or a direct plan; only the
  // proxy session carries a stream URL, and that is what this path asks for.
  const stream = response as {
    streamUrl?: string;
    mimeType?: string;
    codec?: string;
    bitrate?: number;
    expiresAt?: string;
  };
  if (!stream.streamUrl) {
    throw new Error("The backend returned no playable stream for this track.");
  }
  return {
    url: mediaUrl(stream.streamUrl),
    mimeType: stream.mimeType ?? "audio/mp4",
    codec: stream.codec === "opus" ? "opus" : "aac",
    bitrate: stream.bitrate ?? 160_000,
    expiresAtMs: stream.expiresAt ? Date.parse(stream.expiresAt) : null,
    providerId: "neritium-proxy",
  };
}

async function resolveYoutubeStandIn(track: PlayableTrack, signal?: AbortSignal): Promise<PlaybackStream> {
  const videoId = await findYoutubeStandIn(track, signal);
  if (!videoId) throw new Error("No matching YouTube track found");
  log("cyan", "playback", `playing youtube stand-in ${videoId} for "${track.title}"`);
  if (!canExecuteDirectInnertubePlans()) {
    return resolveThroughBackend({ ...track, id: videoId }, signal);
  }
  return fromInnertubeStream(await resolveDirectAudioStream(videoId, { signal }));
}

async function resolveSoundCloud(track: PlayableTrack, signal?: AbortSignal): Promise<PlaybackStream> {
  try {
    return fromSoundCloudStream(await resolveSoundCloudStream(track.id, { signal }));
  } catch (soundCloudError) {
    if (isAbortError(soundCloudError, signal)) throw soundCloudError;
    log("yellow", "playback", `soundcloud resolution failed, searching youtube: ${String(soundCloudError)}`);
    try {
      return await resolveYoutubeStandIn(track, signal);
    } catch (standInError) {
      if (isAbortError(standInError, signal)) throw standInError;
      // A SoundCloud import can fall through to an independent catalog when
      // YouTube has no matching recording either.
      const independent = await resolveIndependentCatalog(track, null, signal);
      if (independent) return independent;
      throw soundCloudError;
    }
  }
}


/**
 * Independent catalogs used when YouTube has no playable stream.
 *
 * Piped resolves the same video id through a YouTube frontend; JioSaavn is a
 * separate licensed catalog and is only accepted when its candidate scores as
 * the same recording. Both are gated to native shells because a browser cannot
 * call their APIs cross-origin.
 */
async function resolveIndependentCatalog(
  track: PlayableTrack,
  videoId: string | null,
  signal?: AbortSignal,
): Promise<PlaybackStream | null> {
  if (!canCallYoutubeDirectly()) return null;

  if (videoId) {
    try {
      const stream = await resolvePipedAudio(
        videoId,
        canExecuteDirectInnertubePlans() ? "opus" : "aac",
        signal,
      );
      log("cyan", "playback", `playing Piped audio for "${track.title}"`);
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
      };
    } catch (error) {
      if (isAbortError(error, signal)) throw error;
      log("yellow", "playback", `Piped failed for "${track.title}": ${String(error)}`);
    }
  }

  const artistQuery = `${track.title} ${track.artists ?? ""}`.replace(/\s+/g, " ").trim();
  try {
    let best: { candidate: JioSaavnCandidate; confidence: number } | null = null;
    for (const query of artistQuery ? [artistQuery, track.title] : [track.title]) {
      const candidates = await searchJioSaavn(query, signal);
      for (const candidate of candidates) {
        const confidence = scoreRecordingMatch(track, {
          id: candidate.id,
          title: candidate.title,
          artists: candidate.artists.join(", "),
          durationMs: candidate.durationMs,
          album: candidate.album ? { title: candidate.album } : null,
        }).confidence;
        if (confidence >= 0.8 && (!best || confidence > best.confidence)) {
          best = { candidate, confidence };
        }
      }
      if (best?.confidence === 1) break;
    }
    if (best) {
      const stream = resolveJioSaavnMedia(best.candidate);
      log("cyan", "playback", `playing JioSaavn audio for "${track.title}"`);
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
      };
    }
  } catch (error) {
    if (isAbortError(error, signal)) throw error;
    log("yellow", "playback", `JioSaavn failed for "${track.title}": ${String(error)}`);
  }

  // Lavalink public nodes are searched with non-YouTube source managers only.
  // A node hit is played from the node's own media url or through the
  // SoundCloud client, never by re-resolving a YouTube video id.
  try {
    const lavalinkQuery = `${track.title} ${track.artists ?? ""}`
      .replace(/\s+/g, " ")
      .trim();
    const candidates = await searchLavalink(lavalinkQuery, signal);
    const stream = await resolveLavalinkAudio(track, candidates, signal);
    if (stream) {
      log(
        "cyan",
        "playback",
        `playing Lavalink match "${stream.providerTrackId}" for "${track.title}"`,
      );
      return stream;
    }
  } catch (error) {
    if (isAbortError(error, signal)) throw error;
    log("yellow", "playback", `Lavalink failed for "${track.title}": ${String(error)}`);
  }
  return null;
}

async function resolveYoutubeTrack(
  track: PlayableTrack,
  videoId: string,
  signal?: AbortSignal,
  quality: AudioQuality = "high",
): Promise<PlaybackStream> {
  // A browser cannot call Innertube (CORS) and a googlevideo URL is bound to the
  // IP that resolved it, so the backend's proxy is the only resolver there.
  if (!canExecuteDirectInnertubePlans()) {
    const webStream = await resolveNeritiumStream(videoId, signal, quality);
    if (webStream) {
      log("cyan", "playback", `playing neritium audio for "${track.title}" (${quality})`);
      return fromNeritiumStream(webStream, track);
    }
    try {
      return await resolveThroughBackend(track, signal, quality);
    } catch (error) {
      if (isAbortError(error, signal)) throw error;
      log(
        "yellow",
        "playback",
        `backend stream resolution failed for "${track.title}": ${error instanceof Error ? error.message : String(error)}`,
      );
      throw new WebPlaybackUnsupportedError(track);
    }
  }
  // A lossless master can only come from the backend's own store; YouTube never
  // serves one, so that tier has to ask the API first. A proxied answer is the
  // Worker's YouTube relay, not a master: it would be IP-bound to the Worker's
  // datacenter egress and 502 on the media request, so it does not count.
  if (quality === "lossless") {
    const master = await resolveNeritiumStream(videoId, signal, quality);
    // A lossless master is served through the Worker's range proxy because the
    // bucket itself may not be CORS- or device-allowlisted. Only the server can
    // vouch for it (`lossless: true`); a proxied YouTube relay still does not
    // count as a master and would 502 on the media request.
    if (master && (master.lossless === true || !isNeritiumProxyStreamUrl(master.url))) {
      log("cyan", "playback", `playing neritium master for "${track.title}" (${quality})`);
      return fromNeritiumStream(master, track);
    }
    if (master) {
      log("yellow", "playback", `no lossless master for "${track.title}", resolving on the device`);
    }
  }
  // Native shells resolve the track themselves. This has to stay first: the
  // Worker resolves from datacenter egress, which YouTube bot-checks, so asking
  // it up front cost a 502 round trip (and a minute of backoff) before every
  // track that the device could play immediately.
  try {
    return fromInnertubeStream(await resolveDirectAudioStream(track.id, { signal }));
  } catch (error) {
    if (isAbortError(error, signal)) throw error;
    // The YouTube Music extractor (Metrolist/InnerTubeX-style) knows more
    // client identities than the profile chain above — WEB_REMIX with signature
    // deciphering and PO-token attestation, plus alternative mobile clients —
    // so it is the next recovery step before spawning a process.
    try {
      const music = await extractYtMusicAudio(videoId, { signal, quality: toYtQuality(quality) });
      log("cyan", "playback", `playing YouTube Music extraction for "${track.title}" via ${music.clientId}`);
      return fromYtMusicStream(music);
    } catch (musicError) {
      if (isAbortError(musicError, signal)) throw musicError;
    }
    // The API's proxied transport is deliberately not part of this chain: the
    // Worker relays googlevideo from Cloudflare's egress, which is exactly what
    // YouTube refuses for the media request, so it answers 502 however well the
    // device resolves the same track.
    // Innertube can be refused (bot check / missing PO token) while a locally
    // installed yt-dlp still resolves the same video. It is the last resort
    // because spawning a process is slower than an in-renderer request.
    const ytDlp = await resolveYtDlpStream(videoId, signal);
    if (ytDlp) {
      log("cyan", "playback", `playing yt-dlp audio for "${track.title}"`);
      return {
        url: ytDlp.url,
        mimeType: ytDlp.mimeType,
        codec: ytDlp.codec ?? "aac",
        bitrate: ytDlp.bitrate ?? 0,
        expiresAtMs: ytDlp.expiresAtMs,
        providerId: "yt-dlp",
      };
    }
    const independent = await resolveIndependentCatalog(track, videoId, signal);
    if (independent) return independent;
    throw error;
  }
}

export async function resolvePlaybackStream(
  track: Track,
  signal?: AbortSignal,
  quality: AudioQuality = "high",
  forceRefresh = false,
): Promise<PlaybackStream> {
  // Addon tracks do not have a YouTube/SoundCloud id. They go through the
  // provider resolver, which tries the addon gateway first and falls back to a
  // native match. Everything else keeps the legacy resolver below (including
  // SoundCloud's in-memory blob path).
  if (track.addon?.addonId) {
    const { stream } = await resolvePlayback({
      track,
      purpose: "playback",
      signal,
      quality,
      forceRefresh,
    });
    return {
      url: stream.url,
      mimeType: stream.mimeType,
      codec: stream.codec ?? "flac",
      bitrate: stream.bitrate ?? 0,
      expiresAtMs: stream.expiresAtMs,
      ...(stream.headers ? { headers: stream.headers } : {}),
      ...(stream.itag ? { itag: stream.itag } : {}),
      providerId: stream.providerId,
      ...(stream.bitDepth ? { bitDepth: stream.bitDepth } : {}),
      ...(stream.sampleRate ? { sampleRate: stream.sampleRate } : {}),
      ...(stream.audioQuality ? { audioQuality: stream.audioQuality } : {}),
      ...(stream.container ? { container: stream.container } : {}),
    };
  }

  if (toSoundCloudTrackId(track.id)) return resolveSoundCloud(track, signal);
  const videoId = toVideoId(track.id);
  if (videoId) return resolveYoutubeTrack(track, videoId, signal, quality);
  const independent = await resolveIndependentCatalog(track, null, signal);
  if (independent) return independent;
  return resolveYoutubeStandIn(track, signal);
}
