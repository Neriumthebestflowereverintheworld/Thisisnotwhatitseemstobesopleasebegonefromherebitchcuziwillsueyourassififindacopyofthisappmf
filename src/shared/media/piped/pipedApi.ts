import { platformFetch } from "@/platform/http";
import { isAbortError } from "@/shared/utils/abort";

/**
 * Piped is an independent YouTube frontend. Its API resolves audio streams for
 * a video id without going through YouTube's player endpoint, so it is useful
 * when Innertube is bot-checked or a client identity is stale.
 *
 * Piped instances are community-run and disappear without notice, so the list
 * is tried in order and the last healthy instance is preferred for the rest of
 * the session. A dead instance is cooled down instead of being retried on
 * every track.
 */
export const PIPED_INSTANCES = [
  "https://pipedapi.kavin.rocks",
  "https://pipedapi.adminforge.de",
  "https://pipedapi.reallyaweso.me",
  "https://pipedapi.orangenet.cc",
] as const;

export interface PipedAudioStream {
  url: string;
  mimeType: string;
  codec?: string;
  bitrate?: number;
  isOriginal?: boolean;
  audioTrackType?: string;
  expiresAtMs: number | null;
}

interface PipedStreamResponse {
  audioStreams?: Array<{
    url?: string;
    proxyUrl?: string;
    mimeType?: string;
    codec?: string;
    bitrate?: number;
    isOriginal?: boolean;
    audioTrackType?: string;
  }>;
  error?: string;
  message?: string;
}

const INSTANCE_COOLDOWN_MS = 10 * 60_000;
const INSTANCE_TIMEOUT_MS = 3_500;
const ALL_FAILED_COOLDOWN_MS = 15 * 60_000;
const instanceHealth = new Map<string, number>();
let preferredInstance: string | null = null;
/**
 * When every instance is down, stop paying the instance timeouts on every
 * track. The whole frontend is retried after a quarter of an hour.
 */
let disabledUntil = 0;

function parseExpiry(url: string): number | null {
  try {
    const expire = new URL(url).searchParams.get("expire");
    if (!expire) return null;
    const seconds = Number(expire);
    return Number.isFinite(seconds) && seconds > 0 ? seconds * 1000 : null;
  } catch {
    return null;
  }
}

function absoluteUrl(base: string, value: string): string {
  if (/^https?:\/\//i.test(value)) return value;
  if (value.startsWith("//")) return `https:${value}`;
  if (value.startsWith("/")) return `${base}${value}`;
  return value;
}

function isSupportedCodec(codec: string | undefined, mimeType: string): boolean {
  const lowered = `${codec ?? ""} ${mimeType}`.toLowerCase();
  if (lowered.includes("opus") || lowered.includes("webm")) {
    return typeof MediaSource !== "undefined" && MediaSource.isTypeSupported('audio/webm; codecs="opus"');
  }
  return true;
}

function instanceOrder(): string[] {
  const now = Date.now();
  const live: string[] = PIPED_INSTANCES.filter(
    (base) => (instanceHealth.get(base) ?? 0) <= now,
  );
  if (preferredInstance && live.includes(preferredInstance)) {
    return [preferredInstance, ...live.filter((base) => base !== preferredInstance)];
  }
  return live.length > 0 ? live : [...PIPED_INSTANCES];
}

async function fetchInstance(base: string, videoId: string, signal?: AbortSignal): Promise<PipedStreamResponse> {
  const controller = new AbortController();
  const onAbort = () => controller.abort();
  signal?.addEventListener("abort", onAbort, { once: true });
  const timer = setTimeout(() => controller.abort(), INSTANCE_TIMEOUT_MS);
  try {
    const response = await platformFetch(`${base}/streams/${encodeURIComponent(videoId)}`, {
      signal: controller.signal,
      headers: { Accept: "application/json", "User-Agent": "Mozilla/5.0" },
    });
    if (!response.ok) throw new Error(`Piped ${base} answered HTTP ${response.status}`);
    return (await response.json()) as PipedStreamResponse;
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", onAbort);
  }
}

export async function resolvePipedAudio(
  videoId: string,
  preferredCodec: "aac" | "opus" = "aac",
  signal?: AbortSignal,
): Promise<PipedAudioStream> {
  if (Date.now() < disabledUntil) {
    throw new Error("Piped instances are cooling down after repeated failures");
  }
  let lastError: unknown = null;
  for (const base of instanceOrder()) {
    if (signal?.aborted) throw new DOMException("Aborted", "AbortError");
    try {
      const payload = await fetchInstance(base, videoId, signal);
      if (payload.error || payload.message) {
        throw new Error(payload.error || payload.message);
      }
      const streams = (payload.audioStreams ?? [])
        .map((stream): PipedAudioStream | null => {
          const raw = stream.url || stream.proxyUrl;
          if (!raw) return null;
          const url = absoluteUrl(base, raw);
          if (!/^https?:\/\//i.test(url)) return null;
          return {
            url,
            mimeType: stream.mimeType || (stream.codec?.includes("opus") ? "audio/webm" : "audio/mp4"),
            codec: stream.codec,
            bitrate: stream.bitrate ?? 0,
            isOriginal: stream.isOriginal !== false,
            audioTrackType: stream.audioTrackType,
            expiresAtMs: parseExpiry(url),
          } satisfies PipedAudioStream;
        })
        .filter((stream): stream is PipedAudioStream => stream !== null)
        .filter((stream) => isSupportedCodec(stream.codec, stream.mimeType))
        .filter((stream) => !stream.audioTrackType || stream.audioTrackType === "ORIGINAL");

      if (streams.length === 0) throw new Error("Piped returned no audio streams");
      const wantsOpus = preferredCodec === "opus";
      const rank = (stream: PipedAudioStream) => {
        const codecScore = wantsOpus
          ? Number((stream.codec ?? "").toLowerCase().includes("opus"))
          : Number(!(stream.codec ?? "").toLowerCase().includes("opus"));
        return codecScore * 10_000_000 + Number(stream.isOriginal) * 1_000_000 + (stream.bitrate ?? 0);
      };
      const best = streams.sort((a, b) => rank(b) - rank(a))[0];
      preferredInstance = base;
      instanceHealth.delete(base);
      return best;
    } catch (error) {
      if (isAbortError(error, signal)) throw error;
      lastError = error;
      instanceHealth.set(base, Date.now() + INSTANCE_COOLDOWN_MS);
    }
  }
  disabledUntil = Date.now() + ALL_FAILED_COOLDOWN_MS;
  throw lastError instanceof Error ? lastError : new Error("Every Piped instance failed");
}

/** Test hook: clear instance preference/cooldowns. */
export function __resetPipedInstancesForTests(): void {
  preferredInstance = null;
  instanceHealth.clear();
  disabledUntil = 0;
}
