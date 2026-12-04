import { TIDAL_CLIENT_ID, TIDAL_CLIENT_SECRET } from "@/shared/config/oauthClients";
import type {
  AddonManifest,
  AddonSearchTrack,
  AddonStreamResponse,
} from "../types";
import { AddonError } from "../types";

/**
 * TIDAL catalog search and preview playback.
 *
 * The app-level client token can search TIDAL and request a 30-second
 * PREVIEW manifest, but full tracks need a user session. Everything here is
 * therefore deliberately labelled PREVIEW in the UI and falls back to the
 * native catalog when TIDAL cannot resolve a preview.
 */

export const TIDAL_API_BASE = "https://api.tidal.com/v1";
const TIDAL_TOKEN_URL = "https://auth.tidal.com/v1/oauth2/token";
const TIDAL_COUNTRY_CODE = "US";

const TOKEN_TIMEOUT_MS = 6_000;
const SEARCH_TIMEOUT_MS = 6_000;
const PLAYBACK_TIMEOUT_MS = 5_000;
const SEGMENT_TIMEOUT_MS = 12_000;
const MAX_PREVIEW_SEGMENTS = 128;

export const TIDAL_MANIFEST: AddonManifest = {
  id: "com.tidal.preview",
  name: "TIDAL (preview)",
  version: "1.0.0",
  description:
    "TIDAL catalog search with 30-second previews. Full playback needs a TIDAL session.",
  resources: ["search", "stream"],
  contentType: "music",
  settings: [],
};

export function isTidalBase(url: string): boolean {
  try {
    const parsed = new URL(url);
    const base = new URL(TIDAL_API_BASE);
    return (
      parsed.origin === base.origin &&
      parsed.pathname.replace(/\/+$/, "") === base.pathname.replace(/\/+$/, "")
    );
  } catch {
    return false;
  }
}

export function isTidalConfigured(): boolean {
  return Boolean(TIDAL_CLIENT_ID && TIDAL_CLIENT_SECRET);
}

interface TokenCache {
  value: string;
  expiresAt: number;
}

let tokenCache: TokenCache | null = null;
let tokenInflight: Promise<string> | null = null;
const previewBlobUrls = new Set<string>();
const MAX_REMEMBERED_PREVIEWS = 80;

/** Test-only reset. */
export function __resetTidalForTests(): void {
  tokenCache = null;
  tokenInflight = null;
  for (const url of previewBlobUrls) {
    try {
      URL.revokeObjectURL(url);
    } catch {
      // jsdom / tests may not implement blob URLs.
    }
  }
  previewBlobUrls.clear();
}

type RequestKind = "json" | "arrayBuffer";

interface RequestOptions {
  signal?: AbortSignal;
  timeoutMs: number;
  description: string;
  init?: RequestInit;
  kind?: RequestKind;
}

/**
 * Fetch with a caller-linked abort controller and a real timeout that also
 * covers reading the body. TIDAL's auth and media hosts can stall separately
 * from the catalog API, so each request gets its own budget.
 */
async function requestTidal<T>(url: string, options: RequestOptions): Promise<T> {
  const controller = new AbortController();
  let timedOut = false;

  const onAbort = () => controller.abort();
  if (options.signal) {
    if (options.signal.aborted) throw new DOMException("Aborted", "AbortError");
    options.signal.addEventListener("abort", onAbort, { once: true });
  }
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, options.timeoutMs);

  try {
    const response = await fetch(url, {
      ...options.init,
      signal: controller.signal,
    });
    if (!response.ok) {
      throw new AddonError(
        "http",
        `${options.description} returned HTTP ${response.status}.`,
        response.status,
      );
    }
    if (options.kind === "arrayBuffer") {
      return (await response.arrayBuffer()) as T;
    }
    try {
      return (await response.json()) as T;
    } catch {
      throw new AddonError("not_json", `${options.description} did not return JSON.`);
    }
  } catch (error) {
    if (error instanceof AddonError) throw error;
    if (options.signal?.aborted) throw new DOMException("Aborted", "AbortError");
    if (timedOut) {
      throw new AddonError(
        "timeout",
        `${options.description} timed out after ${Math.round(options.timeoutMs / 1000)}s.`,
      );
    }
    throw new AddonError(
      "unreachable",
      `Could not reach ${options.description} (${error instanceof Error ? error.message : String(error)}).`,
    );
  } finally {
    clearTimeout(timer);
    options.signal?.removeEventListener("abort", onAbort);
  }
}

async function requestToken(signal?: AbortSignal): Promise<string> {
  if (tokenCache && tokenCache.expiresAt > Date.now() + 60_000) {
    return tokenCache.value;
  }
  if (tokenInflight) return tokenInflight;
  if (!isTidalConfigured()) {
    throw new AddonError(
      "http",
      "TIDAL is not configured (missing TIDAL client credentials).",
    );
  }

  tokenInflight = (async () => {
    const basic = btoa(`${TIDAL_CLIENT_ID}:${TIDAL_CLIENT_SECRET}`);
    const payload = await requestTidal<{
      access_token?: unknown;
      expires_in?: unknown;
    }>(TIDAL_TOKEN_URL, {
      signal,
      timeoutMs: TOKEN_TIMEOUT_MS,
      description: "TIDAL authentication",
      init: {
        method: "POST",
        headers: {
          Authorization: `Basic ${basic}`,
          "Content-Type": "application/x-www-form-urlencoded",
          Accept: "application/json",
        },
        body: "grant_type=client_credentials",
      },
    });

    const token = typeof payload.access_token === "string" ? payload.access_token.trim() : "";
    if (!token) {
      throw new AddonError("invalid_response", "TIDAL authentication returned no token.");
    }
    const expiresIn =
      typeof payload.expires_in === "number" && Number.isFinite(payload.expires_in)
        ? payload.expires_in
        : 3_600;
    tokenCache = {
      value: token,
      expiresAt: Date.now() + Math.max(60, expiresIn) * 1_000,
    };
    return token;
  })().finally(() => {
    tokenInflight = null;
  });

  return tokenInflight;
}

async function tidalGet<T>(
  path: string,
  signal: AbortSignal | undefined,
  timeoutMs: number,
  description: string,
  retry = true,
): Promise<T> {
  const token = await requestToken(signal);
  try {
    return await requestTidal<T>(`${TIDAL_API_BASE}${path}`, {
      signal,
      timeoutMs,
      description,
      init: {
        headers: {
          Authorization: `Bearer ${token}`,
          Accept: "application/json",
        },
      },
    });
  } catch (error) {
    if (retry && error instanceof AddonError && error.status === 401) {
      tokenCache = null;
      return tidalGet(path, signal, timeoutMs, description, false);
    }
    throw error;
  }
}

interface TidalArtist {
  name?: string;
}

interface TidalTrack {
  id?: number | string;
  title?: string;
  duration?: number;
  artist?: TidalArtist;
  artists?: TidalArtist[];
  album?: {
    title?: string;
    cover?: string;
  };
  audioQuality?: string;
  audioMode?: string;
}

interface TidalSearchResponse {
  items?: TidalTrack[];
}

function tidalArtwork(cover: string | undefined): string | null {
  if (!cover) return null;
  return `https://resources.tidal.com/images/${cover.replace(/-/g, "/")}/640x640.jpg`;
}

/**
 * `GET /search/tracks` — TIDAL's public catalog. Results keep TIDAL's order and
 * are marked PREVIEW because the app-level token cannot request the master.
 */
export async function searchTidal(
  query: string,
  signal?: AbortSignal,
  limit = 20,
): Promise<AddonSearchTrack[]> {
  const trimmed = query.trim();
  if (!trimmed) return [];

  const params = new URLSearchParams({
    query: trimmed,
    limit: String(Math.max(1, Math.min(50, limit))),
    countryCode: TIDAL_COUNTRY_CODE,
  });
  const body = await tidalGet<TidalSearchResponse>(
    `/search/tracks?${params.toString()}`,
    signal,
    SEARCH_TIMEOUT_MS,
    "TIDAL search",
  );

  const items = Array.isArray(body.items) ? body.items : [];
  const tracks: AddonSearchTrack[] = [];
  for (const item of items) {
    if (!item || item.id === undefined || item.id === null) continue;
    if (typeof item.title !== "string" || !item.title.trim()) continue;

    const artist =
      (Array.isArray(item.artists) ? item.artists : [])
        .map((value) => (typeof value?.name === "string" ? value.name : ""))
        .filter(Boolean)
        .join(", ") ||
      (typeof item.artist?.name === "string" ? item.artist.name : "");

    tracks.push({
      id: String(item.id),
      title: item.title.trim(),
      artist,
      album: typeof item.album?.title === "string" ? item.album.title : undefined,
      duration:
        typeof item.duration === "number" && Number.isFinite(item.duration)
          ? item.duration
          : undefined,
      artworkURL: tidalArtwork(item.album?.cover),
      streamURL: null,
      // TIDAL may report LOSSLESS here, but playback is a 30-second AAC preview
      // until a user session exists. Never advertise the master as playable.
      format: "preview",
      codec: "aac",
      audioQuality: "PREVIEW",
      quality: "TIDAL 30s preview",
      bitrate: null,
      audioMode: typeof item.audioMode === "string" ? item.audioMode : "STEREO",
    });
  }
  return tracks;
}

interface TidalPlaybackInfo {
  manifestMimeType?: string;
  manifest?: string;
  assetPresentation?: string;
  audioQuality?: string;
}

export interface TidalDashManifest {
  initializationUrl: string;
  mediaTemplate: string;
  startNumber: number;
  segmentCount: number;
  bandwidth?: number;
}

function decodeXml(value: string): string {
  return value
    .replace(/&amp;/g, "&")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">");
}

function attributeValue(xml: string, name: string): string | null {
  const match = xml.match(new RegExp(`\\b${name}="([^"]*)"`));
  return match ? decodeXml(match[1]) : null;
}

function segmentUrl(template: string, number: number): string {
  return template
    .replace(/\$Number%0(\d+)d\$/g, (_match, width: string) =>
      String(number).padStart(Number(width), "0"),
    )
    .replace(/\$Number\$/g, String(number));
}

/**
 * Parses the DASH manifest TIDAL returns for previews. The preview is a
 * fragmented MP4: one init segment followed by numbered media segments, each a
 * standalone fragment that can be concatenated into a playable file.
 */
export function parseTidalDashManifest(xml: string): TidalDashManifest {
  const initializationUrl = attributeValue(xml, "initialization");
  const mediaTemplate = attributeValue(xml, "media");
  if (!initializationUrl || !mediaTemplate) {
    throw new AddonError(
      "invalid_response",
      "TIDAL preview manifest has no DASH segments.",
    );
  }

  const startNumber = Number(attributeValue(xml, "startNumber") ?? "1");
  let segmentCount = 0;
  const timeline = xml.match(/<SegmentTimeline[\s\S]*?<\/SegmentTimeline>/)?.[0] ?? "";
  for (const match of timeline.matchAll(/<S\b([^>]*)\/?>/g)) {
    const repeat = Number(attributeValue(match[1], "r") ?? "0");
    segmentCount += 1 + (Number.isFinite(repeat) ? repeat : 0);
  }

  if (segmentCount === 0) {
    const duration = Number(attributeValue(xml, "duration") ?? "0");
    const total = parseIsoDuration(attributeValue(xml, "mediaPresentationDuration") ?? "");
    segmentCount = duration > 0 && total > 0 ? Math.ceil(total / duration) : 1;
  }

  const bandwidth = Number(attributeValue(xml, "bandwidth") ?? "0");
  return {
    initializationUrl,
    mediaTemplate,
    startNumber: Number.isFinite(startNumber) && startNumber > 0 ? startNumber : 1,
    segmentCount: Math.max(1, segmentCount),
    bandwidth: Number.isFinite(bandwidth) && bandwidth > 0 ? bandwidth : undefined,
  };
}

function parseIsoDuration(value: string): number {
  const match = value.match(
    /^PT(?:(\d+)H)?(?:(\d+)M)?(?:(\d+(?:\.\d+)?)S)?$/i,
  );
  if (!match) return 0;
  return (
    Number(match[1] ?? 0) * 3_600 +
    Number(match[2] ?? 0) * 60 +
    Number(match[3] ?? 0)
  );
}

function decodeBase64Utf8(value: string): string {
  const binary = atob(value);
  const bytes = Uint8Array.from(binary, (char) => char.charCodeAt(0));
  return new TextDecoder().decode(bytes);
}

function concatenate(chunks: Uint8Array[]): ArrayBuffer {
  const total = chunks.reduce((sum, chunk) => sum + chunk.byteLength, 0);
  const output = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    output.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return output.buffer as ArrayBuffer;
}

async function fetchSegment(
  url: string,
  signal: AbortSignal | undefined,
): Promise<Uint8Array> {
  const buffer = await requestTidal<ArrayBuffer>(url, {
    signal,
    timeoutMs: SEGMENT_TIMEOUT_MS,
    description: "TIDAL preview segment",
    kind: "arrayBuffer",
    init: { headers: { Accept: "*/*" } },
  });
  return new Uint8Array(buffer);
}

function rememberPreviewUrl(url: string): void {
  if (!url.startsWith("blob:")) return;
  previewBlobUrls.add(url);
  while (previewBlobUrls.size > MAX_REMEMBERED_PREVIEWS) {
    const oldest = previewBlobUrls.values().next().value;
    if (!oldest) break;
    previewBlobUrls.delete(oldest);
    try {
      URL.revokeObjectURL(oldest);
    } catch {
      // The environment has no object-URL support. Nothing to release.
    }
  }
}

/**
 * Resolves the PREVIEW manifest to a local blob. The whole 30-second preview is
 * a few hundred kilobytes, so concatenating the fragments is cheaper than
 * teaching the player a DASH pipeline just for previews.
 */
export async function resolveTidalPreview(
  trackId: string,
  signal?: AbortSignal,
): Promise<AddonStreamResponse> {
  const id = String(trackId).trim();
  if (!id) throw new AddonError("invalid_response", "TIDAL returned an empty track id.");

  const params = new URLSearchParams({
    audioquality: "LOW",
    playbackmode: "STREAM",
    assetpresentation: "FULL",
    countryCode: TIDAL_COUNTRY_CODE,
  });
  const info = await tidalGet<TidalPlaybackInfo>(
    `/tracks/${encodeURIComponent(id)}/playbackinfo?${params.toString()}`,
    signal,
    PLAYBACK_TIMEOUT_MS,
    "TIDAL preview",
  );

  if (typeof info.manifest !== "string" || !info.manifest.trim()) {
    throw new AddonError("invalid_response", "TIDAL returned no preview manifest.");
  }

  const mime = (info.manifestMimeType ?? "").toLowerCase();
  const text = decodeBase64Utf8(info.manifest);
  let url: string;
  let codec = "aac";
  let container = "mp4";
  let bitrate: number | undefined;

  if (mime.includes("dash") || text.includes("<MPD")) {
    const manifest = parseTidalDashManifest(text);
    if (manifest.segmentCount > MAX_PREVIEW_SEGMENTS) {
      throw new AddonError(
        "invalid_response",
        "TIDAL preview manifest is unexpectedly long.",
      );
    }
    const segmentUrls = [
      manifest.initializationUrl,
      ...Array.from({ length: manifest.segmentCount }, (_value, index) =>
        segmentUrl(manifest.mediaTemplate, manifest.startNumber + index),
      ),
    ];
    const chunks = await Promise.all(segmentUrls.map((segment) => fetchSegment(segment, signal)));
    const blob = new Blob([concatenate(chunks)], { type: "audio/mp4" });
    url = URL.createObjectURL(blob);
    bitrate = manifest.bandwidth;
    codec = "aac";
    container = "mp4";
  } else if (mime.includes("bts") || text.trimStart().startsWith("{")) {
    let payload: {
      urls?: unknown;
      encryptionKey?: unknown;
      codecs?: unknown;
      mimeType?: unknown;
    };
    try {
      payload = JSON.parse(text) as typeof payload;
    } catch {
      throw new AddonError("invalid_response", "TIDAL preview manifest is unreadable.");
    }
    if (payload.encryptionKey) {
      throw new AddonError("invalid_response", "TIDAL preview is encrypted.");
    }
    const urls = Array.isArray(payload.urls)
      ? payload.urls.filter((value): value is string => typeof value === "string" && Boolean(value))
      : [];
    if (urls.length === 0) {
      throw new AddonError("invalid_response", "TIDAL preview manifest has no media URLs.");
    }
    const mediaCodec = typeof payload.codecs === "string" ? payload.codecs.toLowerCase() : "";
    const mediaMime = typeof payload.mimeType === "string" ? payload.mimeType.toLowerCase() : "";
    codec = mediaCodec.includes("flac") ? "flac" : "aac";
    container = mediaMime.includes("flac") ? "flac" : "mp4";

    if (urls.length === 1) {
      url = urls[0];
    } else {
      const chunks = await Promise.all(urls.map((segment) => fetchSegment(segment, signal)));
      const blob = new Blob([concatenate(chunks)], {
        type: container === "flac" ? "audio/flac" : "audio/mp4",
      });
      url = URL.createObjectURL(blob);
    }
  } else {
    throw new AddonError("invalid_response", "TIDAL returned an unsupported preview format.");
  }

  rememberPreviewUrl(url);

  return {
    url,
    codec,
    container,
    format: "preview",
    bitDepth: null,
    sampleRate: null,
    audioQuality: "PREVIEW",
    quality: "TIDAL 30s preview",
    bitrate: bitrate ?? null,
    encrypted: false,
  };
}
