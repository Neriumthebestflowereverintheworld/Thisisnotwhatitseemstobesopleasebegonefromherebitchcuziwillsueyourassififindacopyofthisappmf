/**
 * Turning a Lavalink hit into audio, without YouTube.
 *
 * A public node returns catalog metadata for sources the app cannot search
 * itself. Two of those answers are playable here: a SoundCloud recording, which
 * the app's own SoundCloud client resolves (progressive MP3 or the HLS variant
 * it can play), and a node that hands back the media file directly (the `uri` of
 * a Bandcamp-style source ends in .mp3/.ogg/.m4a).
 *
 * A YouTube result is refused. The node's YouTube hit is the same video id the
 * InnerTube provider already searches, so replaying it would route playback
 * through YouTube's bot-gated InnerTube extractor rather than add a source.
 *
 * The node's `encoded` track string is deliberately never used: it is an opaque
 * payload meant to be sent to a Discord voice connection.
 */
import { isYoutubeSource, type LavalinkTrack } from "@/shared/media/lavalink";
import { resolveSoundCloudStream, toSoundCloudTrackId } from "@/shared/media/soundcloud";
import {
  fromSoundCloudStream,
  type PlayableTrack,
  type UrlPlaybackStream,
} from "@/features/player/engine/playbackStream";
import { scoreRecordingMatch } from "@/features/player/sources/matchConfidence";
import { isAbortError } from "@/shared/utils/abort";

/** Minimum title/artist agreement before a node hit is treated as the same recording. */
const MIN_AUTO_MATCH_CONFIDENCE = 0.8;

/** A node match the app can act on, with the confidence that justified it. */
export interface LavalinkAudioCandidate {
  track: LavalinkTrack;
  confidence: number;
}

/**
 * A node match this app can play. Providers hand `url` to the media element, so
 * a buffered (blob) SoundCloud result is not returned here — the caller keeps
 * looking instead of inventing an object URL nobody revokes.
 */
export interface LavalinkAudioStream extends UrlPlaybackStream {
  providerId: "lavalink";
  providerTrackId: string;
  matchConfidence: number;
}

/** Media containers the media element plays without a transcode step. */
const DIRECT_FORMATS: Record<string, { mimeType: string; codec: string }> = {
  mp3: { mimeType: "audio/mpeg", codec: "mp3" },
  m4a: { mimeType: "audio/mp4", codec: "aac" },
  aac: { mimeType: "audio/aac", codec: "aac" },
  mp4: { mimeType: "audio/mp4", codec: "aac" },
  opus: { mimeType: "audio/ogg", codec: "opus" },
  ogg: { mimeType: "audio/ogg", codec: "vorbis" },
  webm: { mimeType: "audio/webm", codec: "opus" },
  flac: { mimeType: "audio/flac", codec: "flac" },
  wav: { mimeType: "audio/wav", codec: "pcm" },
};

function directStream(track: LavalinkTrack, url: string): LavalinkAudioStream {
  const extension = new URL(url).pathname.split(".").pop()?.toLowerCase() ?? "";
  const format = DIRECT_FORMATS[extension] ?? { mimeType: "audio/mpeg", codec: "mp3" };
  return {
    url,
    mimeType: format.mimeType,
    codec: format.codec,
    bitrate: 0,
    expiresAtMs: null,
    providerId: "lavalink",
    providerTrackId: track.identifier,
    matchConfidence: 1,
  };
}

/** Node hits the app may act on: metadata only, ranked, and never a YouTube track. */
export function rankLavalinkCandidates(
  track: PlayableTrack,
  candidates: readonly LavalinkTrack[],
): LavalinkAudioCandidate[] {
  const ranked: LavalinkAudioCandidate[] = [];
  for (const candidate of candidates) {
    if (isYoutubeSource(candidate.sourceName, candidate.uri)) continue;
    const score = scoreRecordingMatch(track, {
      id: candidate.identifier,
      title: candidate.title,
      artists: candidate.author,
      durationMs: candidate.lengthMs,
      album: null,
    });
    if (score.confidence >= MIN_AUTO_MATCH_CONFIDENCE) {
      ranked.push({ track: candidate, confidence: score.confidence });
    }
  }
  return ranked.sort((a, b) => b.confidence - a.confidence);
}

/**
 * Resolves the best non-YouTube node match, or null when nothing playable was
 * found. Aborts re-throw; a candidate that cannot be played is a miss, not an
 * error, so the caller can keep its own chain going.
 */
export async function resolveLavalinkAudio(
  track: PlayableTrack,
  candidates: readonly LavalinkTrack[],
  signal?: AbortSignal,
): Promise<LavalinkAudioStream | null> {
  const ranked = rankLavalinkCandidates(track, candidates);
  let lastError: unknown = null;

  for (const { track: candidate, confidence } of ranked) {
    if (signal?.aborted) throw new DOMException("Aborted", "AbortError");
    const source = candidate.sourceName.toLowerCase();
    try {
      if (source === "soundcloud") {
        const id = toSoundCloudTrackId(candidate.identifier);
        if (!id) continue;
        const stream = fromSoundCloudStream(await resolveSoundCloudStream(id, { signal }));
        if (!stream.url) continue;
        return {
          ...stream,
          url: stream.url,
          providerId: "lavalink",
          providerTrackId: id,
          matchConfidence: confidence,
        };
      }

      if (candidate.directUrl) {
        return { ...directStream(candidate, candidate.directUrl), matchConfidence: confidence };
      }
    } catch (error) {
      if (isAbortError(error, signal)) throw error;
      lastError = error;
    }
  }

  if (lastError) console.warn("Lavalink audio resolution failed:", lastError);
  return null;
}
