import type {
  AddonManifest,
  AddonSearchResponse,
  AddonSearchTrack,
  AddonSettingDefinition,
  AddonSettingOption,
  AddonSource,
  AddonStreamResponse,
  AddonTrack,
  AddonTrackRef,
} from "../types";
import { AddonError } from "../types";
import { addonCacheKey, addonSearchCache, addonStreamCache } from "./addonCache";
import {
  isTidalBase,
  resolveTidalPreview,
  searchTidal,
  TIDAL_MANIFEST,
} from "./tidal";

export const ADDON_MANIFEST_TIMEOUT_MS = 8_000;
export const ADDON_SEARCH_TIMEOUT_MS = 6_000;
export const ADDON_STREAM_TIMEOUT_MS = 5_000;

function abortError(): DOMException {
  return new DOMException("Aborted", "AbortError");
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

/** Loopback hosts may answer over plain http — the app itself hosts them. */
export function isLoopbackHost(hostname: string): boolean {
  const host = hostname.toLowerCase();
  return host === "127.0.0.1" || host === "localhost" || host === "[::1]" || host === "::1";
}

/**
 * Normalises whatever the user pasted into a candidate base URL. The path
 * segment after `/a/` is an arbitrary token, so it is preserved verbatim.
 */
export function normalizeAddonBase(input: string): string {
  const raw = input.trim();
  if (!raw) throw new AddonError("invalid_url", "Enter an addon URL.");

  const withScheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(raw) ? raw : `https://${raw}`;
  let parsed: URL;
  try {
    parsed = new URL(withScheme);
  } catch {
    throw new AddonError("invalid_url", `"${input.trim()}" is not a valid URL.`);
  }

  // The app's own in-app plugin host serves plain http on the loopback only.
  if (parsed.protocol !== "https:" && !(parsed.protocol === "http:" && isLoopbackHost(parsed.hostname))) {
    throw new AddonError("not_https", "Addon URLs must use HTTPS.");
  }
  if (!parsed.hostname) {
    throw new AddonError("invalid_url", `"${input.trim()}" is not a valid URL.`);
  }

  let pathname = parsed.pathname.replace(/\/+$/, "");
  // Pasting the probe URL itself works too.
  if (pathname.endsWith("/manifest.json")) {
    pathname = pathname.slice(0, -"/manifest.json".length).replace(/\/+$/, "");
  }
  return `${parsed.origin}${pathname}`;
}

interface RequestOptions {
  signal?: AbortSignal;
  timeoutMs: number;
  description: string;
}

async function requestJson<T>(url: string, options: RequestOptions): Promise<T> {
  const controller = new AbortController();
  let timedOut = false;

  const linkAbort = () => controller.abort();
  if (options.signal) {
    if (options.signal.aborted) throw abortError();
    options.signal.addEventListener("abort", linkAbort, { once: true });
  }
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, options.timeoutMs);

  try {
    const response = await fetch(url, {
      method: "GET",
      headers: { Accept: "application/json" },
      signal: controller.signal,
    });

    if (!response.ok) {
      throw new AddonError(
        "http",
        `${options.description} returned HTTP ${response.status}.`,
        response.status,
      );
    }

    const text = await response.text();
    try {
      return JSON.parse(text) as T;
    } catch {
      throw new AddonError("not_json", `${options.description} did not return JSON.`);
    }
  } catch (error) {
    if (error instanceof AddonError) throw error;
    if (options.signal?.aborted) throw abortError();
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
    options.signal?.removeEventListener("abort", linkAbort);
  }
}

function readSettingOptions(value: unknown): AddonSettingOption[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const options: AddonSettingOption[] = [];
  for (const item of value) {
    if (!isRecord(item)) continue;
    if (typeof item.value !== "string") continue;
    options.push({
      value: item.value,
      label: typeof item.label === "string" ? item.label : item.value,
    });
  }
  return options.length > 0 ? options : undefined;
}

function readSettingDefinitions(value: unknown): AddonSettingDefinition[] {
  if (!Array.isArray(value)) return [];
  const definitions: AddonSettingDefinition[] = [];
  for (const item of value) {
    if (!isRecord(item)) continue;
    if (typeof item.key !== "string" || typeof item.type !== "string") continue;
    definitions.push({
      key: item.key,
      type: item.type,
      label: typeof item.label === "string" ? item.label : item.key,
      default: typeof item.default === "string" ? item.default : undefined,
      options: readSettingOptions(item.options),
    });
  }
  return definitions;
}

function readManifest(value: unknown, manifestUrl: string): AddonManifest {
  if (!isRecord(value)) {
    throw new AddonError("invalid_manifest", `${manifestUrl} did not return a JSON object.`);
  }
  if (!Array.isArray(value.resources)) {
    throw new AddonError(
      "invalid_manifest",
      `${manifestUrl} is not a valid addon manifest: it has no "resources" list.`,
    );
  }
  if (typeof value.id !== "string" || !value.id.trim()) {
    throw new AddonError(
      "invalid_manifest",
      `${manifestUrl} is not a valid addon manifest: it has no "id".`,
    );
  }
  if (typeof value.version !== "string" || !value.version.trim()) {
    throw new AddonError(
      "invalid_manifest",
      `${manifestUrl} is not a valid addon manifest: it has no "version".`,
    );
  }

  return {
    ...value,
    id: value.id.trim(),
    name: typeof value.name === "string" && value.name.trim() ? value.name.trim() : value.id.trim(),
    version: value.version.trim(),
    description: typeof value.description === "string" ? value.description : undefined,
    resources: value.resources.filter((item): item is string => typeof item === "string"),
    contentType: typeof value.contentType === "string" ? value.contentType : undefined,
    catalogs: Array.isArray(value.catalogs) ? value.catalogs : [],
    settings: readSettingDefinitions(value.settings),
  };
}

export interface AddonProbeResult {
  /** Exact base that served the manifest, without a trailing slash. */
  baseUrl: string;
  manifest: AddonManifest;
}

/**
 * Validation probe. Tries the pasted base first and falls back to the origin,
 * accepting the first 200 JSON manifest with `id`, `version` and `resources`.
 */
export async function probeAddon(
  input: string,
  signal?: AbortSignal,
): Promise<AddonProbeResult> {
  const base = normalizeAddonBase(input);
  // TIDAL is a built-in virtual source: its "manifest" is local and its API
  // lives at a fixed base, so there is nothing to probe over the network.
  if (isTidalBase(base)) {
    return { baseUrl: base, manifest: TIDAL_MANIFEST };
  }
  const origin = new URL(base).origin;
  const candidates = base === origin ? [base] : [base, origin];

  let lastError: AddonError | null = null;
  for (const candidate of candidates) {
    const manifestUrl = `${candidate}/manifest.json`;
    try {
      const body = await requestJson<unknown>(manifestUrl, {
        signal,
        timeoutMs: ADDON_MANIFEST_TIMEOUT_MS,
        description: manifestUrl,
      });
      return { baseUrl: candidate, manifest: readManifest(body, manifestUrl) };
    } catch (error) {
      if (signal?.aborted) throw abortError();
      lastError =
        error instanceof AddonError
          ? error
          : new AddonError("unreachable", `Could not reach ${manifestUrl}.`);
      // A non-HTTPS input never gets here; every other failure may be fixed by
      // retrying the origin, so keep going.
    }
  }

  throw (
    lastError ??
    new AddonError("unreachable", `Could not load an addon manifest from ${base}.`)
  );
}

export function defaultAddonSettings(
  definitions: AddonSettingDefinition[] | undefined,
): Record<string, string> {
  const settings: Record<string, string> = {};
  for (const definition of definitions ?? []) {
    if (typeof definition.default === "string") {
      settings[definition.key] = definition.default;
    } else if (definition.options?.[0]) {
      settings[definition.key] = definition.options[0].value;
    }
  }
  return settings;
}

export function addonSourceFromManifest(
  baseUrl: string,
  manifest: AddonManifest,
  id: string,
): AddonSource {
  return {
    id,
    url: baseUrl,
    name: manifest.name,
    version: manifest.version,
    enabled: true,
    priority: 0,
    settings: defaultAddonSettings(manifest.settings),
    addedAt: Date.now(),
    lastCheckedAt: Date.now(),
    lastStatus: "ok",
    lastError: null,
    settingDefs: manifest.settings ?? [],
    contentType: manifest.contentType,
  };
}

function refFromWire(source: AddonSource, track: AddonSearchTrack): AddonTrackRef {
  return {
    addonId: source.id,
    addonName: source.name,
    trackId: track.id,
    streamURL: typeof track.streamURL === "string" ? track.streamURL : null,
    codec: typeof track.codec === "string" ? track.codec : null,
    format: typeof track.format === "string" ? track.format : null,
    audioQuality: typeof track.audioQuality === "string" ? track.audioQuality : null,
    quality: typeof track.quality === "string" ? track.quality : null,
    bitrate: typeof track.bitrate === "number" ? track.bitrate : null,
  };
}

function toAddonTrack(source: AddonSource, wire: AddonSearchTrack): AddonTrack | null {
  if (typeof wire.id !== "string" || !wire.id.trim()) return null;
  if (typeof wire.title !== "string" || !wire.title.trim()) return null;

  const durationSeconds = Number(wire.duration);
  const durationMs = Number.isFinite(durationSeconds)
    ? Math.max(0, Math.round(durationSeconds * 1000))
    : 0;
  const album = typeof wire.album === "string" && wire.album.trim() ? wire.album.trim() : "";

  return {
    // Namespaced so an addon id can never collide with a native catalog id.
    id: `addon:${source.id}:${wire.id}`,
    addon: refFromWire(source, wire),
    title: wire.title.trim(),
    artists: typeof wire.artist === "string" ? wire.artist : "",
    coverUrl: typeof wire.artworkURL === "string" ? wire.artworkURL : "",
    durationMs,
    playCount: 0,
    album: album ? { id: "", title: album } : undefined,
  };
}

function mapTracks(source: AddonSource, tracks: AddonSearchTrack[]): AddonTrack[] {
  const seen = new Set<string>();
  const mapped: AddonTrack[] = [];
  for (const track of tracks) {
    if (!isRecord(track)) continue;
    const result = toAddonTrack(source, track);
    if (!result) continue;
    // Dedupe by the upstream id, per addon, preserving server order.
    if (seen.has(result.addon.trackId)) continue;
    seen.add(result.addon.trackId);
    mapped.push(result);
  }
  return mapped;
}

/** `GET B/search?q=...` — results stay in the gateway's best-first order. */
export async function searchAddon(
  source: AddonSource,
  query: string,
  signal?: AbortSignal,
): Promise<AddonTrack[]> {
  const trimmed = query.trim();
  if (!trimmed) return [];

  const key = addonCacheKey(source.id, `search:${trimmed}`);
  const cached = addonSearchCache.get(key) as AddonSearchTrack[] | null;
  if (cached) return mapTracks(source, cached);

  if (isTidalBase(source.url)) {
    const tracks = await searchTidal(trimmed, signal);
    addonSearchCache.set(key, tracks);
    return mapTracks(source, tracks);
  }

  const url = `${source.url}/search?q=${encodeURIComponent(trimmed)}`;
  const body = await requestJson<unknown>(url, {
    signal,
    timeoutMs: ADDON_SEARCH_TIMEOUT_MS,
    description: `${source.name} search`,
  });
  if (!isRecord(body) || !Array.isArray((body as AddonSearchResponse).tracks)) {
    throw new AddonError(
      "invalid_response",
      `${source.name} returned an invalid search response.`,
    );
  }

  const tracks = ((body as AddonSearchResponse).tracks ?? []).filter(
    (item): item is AddonSearchTrack => isRecord(item),
  );
  addonSearchCache.set(key, tracks);
  return mapTracks(source, tracks);
}

/** `GET B/stream/<urlencoded id>` — the id is opaque and never rewritten. */
export async function resolveAddonStream(
  source: AddonSource,
  ref: Pick<AddonTrackRef, "trackId">,
  signal?: AbortSignal,
  forceRefresh = false,
): Promise<AddonStreamResponse> {
  const key = addonCacheKey(source.id, `stream:${ref.trackId}`);
  const cached = forceRefresh ? null : (addonStreamCache.get(key) as AddonStreamResponse | null);
  if (cached) return cached;

  if (isTidalBase(source.url)) {
    // TIDAL previews are concatenated into a blob URL. Cache them in the
    // resolver instead of the generic addon stream cache so replacing a
    // preview can revoke the old blob deterministically.
    return resolveTidalPreview(ref.trackId, signal);
  }

  const url = `${source.url}/stream/${encodeURIComponent(ref.trackId)}`;
  const body = await requestJson<unknown>(url, {
    signal,
    timeoutMs: ADDON_STREAM_TIMEOUT_MS,
    description: `${source.name} stream`,
  });
  if (!isRecord(body) || typeof body.url !== "string" || !body.url.trim()) {
    throw new AddonError(
      "invalid_response",
      `${source.name} returned no playable stream URL.`,
    );
  }
  if (!/^https?:\/\//i.test(body.url.trim())) {
    throw new AddonError(
      "invalid_response",
      `${source.name} returned a non-absolute stream URL.`,
    );
  }
  if (body.encrypted === true) {
    throw new AddonError(
      "invalid_response",
      `${source.name} returned an encrypted stream.`,
    );
  }

  const stream = body as unknown as AddonStreamResponse;
  addonStreamCache.set(key, stream);
  return stream;
}

export function addonStreamMimeType(stream: AddonStreamResponse): string {
  const codec = (stream.codec ?? "").toLowerCase();
  const container = (stream.container ?? stream.format ?? "").toLowerCase();
  if (codec === "flac" || container.includes("flac")) return "audio/flac";
  if (codec === "aac" || container.includes("mp4") || container.includes("m4a")) {
    return "audio/mp4";
  }
  if (codec === "mp3" || container.includes("mpeg")) return "audio/mpeg";
  if (codec === "ogg" || codec === "opus" || container.includes("ogg")) return "audio/ogg";
  return "audio/flac";
}

export interface AddonQualityBadge {
  label: "LOSSLESS" | "HI-RES";
  lossless: boolean;
}

/**
 * Badge for a search result. The upstream `format` field lies on AAC fallbacks,
 * so only `codec`/`audioQuality` are trusted here.
 */
export function addonQualityBadge(track: AddonTrack): AddonQualityBadge | null {
  const { addon } = track;
  if ((addon.codec ?? "").toLowerCase() !== "flac") return null;
  const text = `${addon.quality ?? ""} ${addon.audioQuality ?? ""}`;
  // "16/24-bit" is ambiguous, so only a standalone 24-bit marker earns HI-RES.
  const has24Bit = /(^|[^/\d])24\s*-?\s*bit/i.test(text);
  return { label: has24Bit ? "HI-RES" : "LOSSLESS", lossless: true };
}

export function addonErrorMessage(error: unknown): string {
  if (error instanceof AddonError) return error.message;
  if (error instanceof Error && error.message) return error.message;
  return String(error);
}
