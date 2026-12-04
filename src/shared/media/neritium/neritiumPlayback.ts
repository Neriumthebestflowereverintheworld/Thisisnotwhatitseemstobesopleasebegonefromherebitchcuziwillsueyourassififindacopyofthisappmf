import { getAuthSession, getValidAccessToken } from "@/shared/api/auth-session";
import { getApiBaseUrl } from "@/shared/api/baseUrl";
import type { AudioQuality } from "@/features/player/store/playerStore";
import { isAbortError } from "@/shared/utils/abort";
import { log } from "@/shared/utils/logger";

export interface NeritiumAudioStream {
  url: string;
  expiresAt: string;
  mimeType: string;
  codec?: string;
  size: number;
  /** Some responses carry the bitrate directly instead of a byte size. */
  bitrate?: number;
  /** YouTube itag the backend proxied, when it reports one. */
  itag?: number;
  /** The server served a lossless master instead of YouTube audio. */
  lossless?: boolean;
}

const REQUEST_TIMEOUT_MS = 5_000;
const UNAVAILABLE_BACKOFF_MS = 10 * 60_000;
/** Gateway failures are usually the backend's upstream hiccuping, not a dead API. */
const TRANSIENT_BACKOFF_MS = 60_000;

let pausedUntil = 0;

function pause(ms: number, reason: string): void {
  pausedUntil = Date.now() + ms;
  log("yellow", "playback", `neritium audio paused for ${Math.round(ms / 1000)}s: ${reason}`);
}

/**
 * The endpoint answers with `streamUrl` as a path on the API itself
 * (`/v1/stream/<token>`, the proxy transport), so a relative value is valid —
 * it just has to be attached to the API origin. Anything that does not resolve
 * to http(s) is not a stream.
 */
function absoluteStreamUrl(value: unknown): string | null {
  if (typeof value !== "string" || !value) return null;
  try {
    const url = new URL(value, `${getApiBaseUrl()}/`);
    return url.protocol === "https:" || url.protocol === "http:" ? url.toString() : null;
  } catch {
    return null;
  }
}

function positiveNumber(value: unknown): number | undefined {
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : undefined;
}

/**
 * A 200 does not always mean "here is a stream": the backend reports
 * `PLAYBACK_UNAVAILABLE` with a null/absent URL when its own YouTube lookup was
 * bot-checked. Handing that to the audio element failed the track with a format
 * error instead of falling back to the device's own resolver.
 */
export function normalizeNeritiumStream(body: unknown): NeritiumAudioStream | null {
  if (!body || typeof body !== "object") return null;
  const record = body as Record<string, unknown>;
  const url = [record.url, record.streamUrl].map(absoluteStreamUrl).find(Boolean);
  if (!url) return null;
  const codec = typeof record.codec === "string" && record.codec ? record.codec : undefined;
  const itag = positiveNumber(record.itag);
  const bitrate = positiveNumber(record.bitrate);
  return {
    url,
    expiresAt: typeof record.expiresAt === "string" ? record.expiresAt : "",
    mimeType:
      typeof record.mimeType === "string" && record.mimeType ? record.mimeType : "audio/mp4",
    ...(codec ? { codec } : {}),
    size: positiveNumber(record.size) ?? positiveNumber(record.contentLength) ?? 0,
    ...(bitrate ? { bitrate } : {}),
    ...(itag ? { itag } : {}),
    ...(record.lossless === true ? { lossless: true } : {}),
  };
}

function pauseUnavailable(reason: string): void {
  pause(TRANSIENT_BACKOFF_MS, reason);
}

/** True for a stream that plays through the API's `/v1/stream/<token>` proxy. */
export function isNeritiumProxyStreamUrl(url: string): boolean {
  return typeof url === "string" && url.startsWith(`${getApiBaseUrl()}/v1/stream/`);
}

/**
 * Called when audio that came from the proxy failed to load (the Worker answers
 * 502 for its own upstream). Stops the next resolution — including the player's
 * one-shot error recovery — from picking the same broken transport again.
 */
export function markNeritiumPlaybackUnavailable(reason: string): void {
  pauseUnavailable(reason);
}

const PROBE_TIMEOUT_MS = 4_000;

/**
 * The proxy route resolves a master through the Worker, which itself proxies
 * googlevideo. When that upstream fails the Worker answers 502 and the audio
 * element only reports "Format error", after which the track is skipped. A
 * one-byte range request detects that up front so the track resolves on the
 * device instead of burning a recovery attempt.
 */
async function proxyStreamReachable(url: string, signal?: AbortSignal): Promise<boolean> {
  const timeout = AbortSignal.timeout(PROBE_TIMEOUT_MS);
  try {
    const response = await fetch(url, {
      headers: { range: "bytes=0-1" },
      signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
    });
    await response.body?.cancel().catch(() => undefined);
    return response.ok;
  } catch (error) {
    if (isAbortError(error, signal) && signal?.aborted) throw error;
    return false;
  }
}

// presigned r2 url (or the api's own /v1/stream proxy path), or null so the
// caller falls back to youtube
export async function resolveNeritiumStream(
  videoId: string,
  signal?: AbortSignal,
  quality?: AudioQuality,
): Promise<NeritiumAudioStream | null> {
  if (Date.now() < pausedUntil || !getAuthSession()?.accessToken) return null;
  const timeout = AbortSignal.timeout(REQUEST_TIMEOUT_MS);
  try {
    const token = await getValidAccessToken();
    if (!token) return null;
    // "high" is the historical default (no body at all); only other tiers ask
    // the backend for a specific master, so existing requests stay untouched.
    const wantsTier = Boolean(quality && quality !== "high");
    const res = await fetch(`${getApiBaseUrl()}/v1/tracks/${encodeURIComponent(videoId)}/playback`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${token}`,
        ...(wantsTier ? { "content-type": "application/json" } : {}),
      },
      ...(wantsTier ? { body: JSON.stringify({ quality }) } : {}),
      signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
    });
    if (res.ok) {
      const payload = await res.json().catch(() => null);
      const stream = normalizeNeritiumStream(payload);
      if (stream) {
        if (isNeritiumProxyStreamUrl(stream.url) && !(await proxyStreamReachable(stream.url, signal))) {
          pauseUnavailable("stream proxy rejected the audio request");
          return null;
        }
        return stream;
      }
      const code = (payload as { code?: unknown } | null)?.code;
      if (code === "PLAYBACK_UNAVAILABLE") {
        // The backend's own YouTube lookup was bot-checked (datacenter IP):
        // stop asking for a minute and let the device resolve the track.
        pauseUnavailable("upstream has no playable stream");
      } else {
        log(
          "yellow",
          "playback",
          `neritium audio answered without a playable url for ${videoId}, using youtube`,
        );
      }
      return null;
    }

    const body = (await res.json().catch(() => ({}))) as { code?: string; retryAfterSeconds?: number };
    if (res.status === 404 && body.code === "PLAYBACK_NOT_FOUND") return null;
    if (res.status === 429) pause(Math.max(1, body.retryAfterSeconds ?? 60) * 1000, "rate limited");
    else if (res.status === 404 || res.status === 503) pause(UNAVAILABLE_BACKOFF_MS, `api answered ${res.status}`);
    else if (res.status === 500 || res.status === 502 || res.status === 504) {
      pauseUnavailable(`api answered ${res.status}`);
    }
    return null;
  } catch (error) {
    if (isAbortError(error, signal) && signal?.aborted) throw error;
    log("yellow", "playback", `neritium audio lookup failed, using youtube: ${String(error)}`);
    return null;
  }
}

export function resetNeritiumPlaybackPause(): void {
  pausedUntil = 0;
}
