import { platformFetch } from "@/platform/http";
import { isAbortError } from "@/shared/utils/abort";

/**
 * Public Lavalink nodes.
 *
 * Lavalink is an audio-sending node for Discord voice connections, not a CDN:
 * `loadTracks` returns metadata plus an opaque encoded track, never a playable
 * stream URL. What it *can* do without a Discord voice gateway is run the
 * source-manager search, which is useful because the nodes index catalogs the
 * app cannot query itself.
 *
 * YouTube is excluded on purpose. A YouTube hit from a node only says "this
 * video exists" — the same information InnerTube already gives, and replaying
 * that id through the YouTube extractor made the Lavalink step a slower,
 * volunteer-run duplicate of the YouTube provider rather than a second opinion.
 * The prefixes below are the non-YouTube catalogs, and `isYoutubeSource` filters
 * the node's own `search:` answers so a YouTube-configured node still cannot
 * leak a YouTube id back in.
 *
 * These are volunteer-run public nodes from the public Lavalink list. They are
 * tried in order, cooled down on failure, and skipped entirely for fifteen
 * minutes after all fail.
 */
export interface LavalinkNode {
  base: string;
  password: string;
}

export const LAVALINK_NODES: readonly LavalinkNode[] = [
  { base: "https://lavalink.jirayu.net", password: "youshallnotpass" },
  { base: "https://freelavalinkvinster.in", password: "youshallnotpass" },
  { base: "https://lava-v4.millohost.my.id", password: "https://discord.gg/mjS5J2K3ep" },
];

/**
 * Source-manager prefixes searched per node, mirroring `SEARCH_SOURCES` in the
 * Tauri shell's `src-tauri/src/lavalink.rs`. SoundCloud and Bandcamp are the
 * catalogs whose hits this app can play (SoundCloud through its own client, or
 * the media url a node reports for Bandcamp-style sources); `search:` asks the
 * node for everything else it has enabled, and Spotify/Deezer hits arrive
 * through it as metadata rather than costing a separate request.
 */
export const LAVALINK_SOURCES = ["scsearch", "bfsearch", "search"] as const;

const YOUTUBE_SOURCE_NAMES = new Set(["youtube", "youtubemusic", "ytmusic", "yt"]);
const YOUTUBE_HOSTS = new Set(["youtube.com", "music.youtube.com", "youtu.be"]);
const MEDIA_EXTENSIONS = new Set([
  "mp3",
  "m4a",
  "aac",
  "ogg",
  "opus",
  "webm",
  "flac",
  "wav",
  "mp4",
  "m4b",
  "aiff",
]);

export interface LavalinkTrack {
  identifier: string;
  title: string;
  author: string;
  lengthMs: number;
  uri: string | null;
  artworkUrl: string | null;
  sourceName: string;
  isStream: boolean;
  /** The node's `uri` when it is the media file itself rather than a web page. */
  directUrl: string | null;
}

interface LavalinkTrackPayload {
  info?: {
    identifier?: string;
    title?: string;
    author?: string;
    length?: number;
    uri?: string;
    artworkUrl?: string;
    sourceName?: string;
    isStream?: boolean;
  };
}

interface LavalinkResponse {
  loadType?: "track" | "search" | "playlist" | "empty" | "error";
  data?: LavalinkTrackPayload | LavalinkTrackPayload[];
}

const NODE_TIMEOUT_MS = 5_000;
const NODE_COOLDOWN_MS = 10 * 60_000;
const ALL_FAILED_COOLDOWN_MS = 15 * 60_000;
const health = new Map<string, number>();
let preferredNode: string | null = null;
let disabledUntil = 0;

function nodeOrder(): LavalinkNode[] {
  const now = Date.now();
  const live = LAVALINK_NODES.filter((node) => (health.get(node.base) ?? 0) <= now);
  if (preferredNode) {
    const preferred = live.find((node) => node.base === preferredNode);
    if (preferred) return [preferred, ...live.filter((node) => node.base !== preferredNode)];
  }
  return live.length > 0 ? live : [...LAVALINK_NODES];
}

function hostOf(value: string): string | null {
  try {
    return new URL(value).hostname.toLowerCase();
  } catch {
    return null;
  }
}

/** True when a node result is a YouTube or YouTube Music recording. */
export function isYoutubeSource(sourceName: string, uri: string | null): boolean {
  const normalized = sourceName.replace(/[^a-z0-9]/gi, "").toLowerCase();
  if (YOUTUBE_SOURCE_NAMES.has(normalized)) return true;
  const host = uri ? hostOf(uri) : null;
  return host !== null && (YOUTUBE_HOSTS.has(host) || host.endsWith(".youtube.com"));
}

/** The node's `uri` when it points at the media itself instead of a web page. */
export function directMediaUri(uri: string | null): string | null {
  if (!uri) return null;
  let url: URL;
  try {
    url = new URL(uri.trim());
  } catch {
    return null;
  }
  if (url.protocol !== "https:") return null;
  const file = url.pathname.split("/").filter(Boolean).pop();
  const extension = file?.slice(file.lastIndexOf(".") + 1).toLowerCase();
  return extension && extension.length <= 4 && MEDIA_EXTENSIONS.has(extension)
    ? url.toString()
    : null;
}

function toTrack(payload: LavalinkTrackPayload): LavalinkTrack | null {
  const info = payload.info;
  if (!info?.identifier || !info.title) return null;
  const uri = info.uri?.trim() || null;
  return {
    identifier: info.identifier,
    title: info.title,
    author: info.author ?? "",
    lengthMs: Math.max(0, Number(info.length) || 0),
    uri,
    artworkUrl: info.artworkUrl ?? null,
    sourceName: info.sourceName ?? "unknown",
    isStream: info.isStream === true,
    directUrl: directMediaUri(uri),
  };
}

/** Node results this client may act on: metadata only, and never a YouTube track. */
export function usableLavalinkTracks(payloads: LavalinkTrackPayload[]): LavalinkTrack[] {
  return payloads
    .map(toTrack)
    .filter((track): track is LavalinkTrack => track !== null)
    .filter((track) => !isYoutubeSource(track.sourceName, track.uri));
}

async function querySource(
  node: LavalinkNode,
  source: string,
  query: string,
  signal?: AbortSignal,
): Promise<LavalinkTrack[]> {
  const controller = new AbortController();
  const onAbort = () => controller.abort();
  signal?.addEventListener("abort", onAbort, { once: true });
  const timer = setTimeout(() => controller.abort(), NODE_TIMEOUT_MS);
  try {
    const identifier = encodeURIComponent(`${source}:${query}`);
    const response = await platformFetch(`${node.base}/v4/loadtracks?identifier=${identifier}`, {
      signal: controller.signal,
      headers: {
        Accept: "application/json",
        Authorization: node.password,
      },
    });
    if (!response.ok) throw new Error(`Lavalink ${node.base} answered HTTP ${response.status}`);
    const payload = (await response.json()) as LavalinkResponse;
    if (payload.loadType === "error") throw new Error("Lavalink source manager returned an error");
    if (payload.loadType === "empty" || !payload.data) return [];
    const rawTracks = Array.isArray(payload.data) ? payload.data : [payload.data];
    return usableLavalinkTracks(rawTracks);
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", onAbort);
  }
}

async function queryNode(
  node: LavalinkNode,
  query: string,
  signal?: AbortSignal,
): Promise<LavalinkTrack[]> {
  const attempts = await Promise.allSettled(
    LAVALINK_SOURCES.map((source) => querySource(node, source, query, signal)),
  );
  const merged: LavalinkTrack[] = [];
  const failures: unknown[] = [];
  for (const attempt of attempts) {
    if (attempt.status === "fulfilled") {
      for (const track of attempt.value) {
        const duplicate = merged.some(
          (existing) =>
            existing.sourceName === track.sourceName && existing.identifier === track.identifier,
        );
        if (!duplicate) merged.push(track);
      }
      continue;
    }
    if (isAbortError(attempt.reason, signal)) throw attempt.reason;
    failures.push(attempt.reason);
  }
  // A node that answered on any prefix is healthy even when that catalog has no
  // match; only a node that failed every request cools down. Public nodes are
  // routinely broken for one source (SoundCloud tokens expire) while the rest
  // of the catalog works.
  if (failures.length === attempts.length) throw failures[0] ?? new Error("Lavalink search failed");
  return merged;
}

/**
 * Searches public Lavalink nodes across their non-YouTube source managers.
 * Results are metadata (plus a direct media URL where a source publishes one);
 * the caller decides how to play the identified recording.
 */
export async function searchLavalink(
  query: string,
  signal?: AbortSignal,
): Promise<LavalinkTrack[]> {
  if (Date.now() < disabledUntil) {
    throw new Error("Lavalink nodes are cooling down after repeated failures");
  }
  let lastError: unknown = null;
  for (const node of nodeOrder()) {
    if (signal?.aborted) throw new DOMException("Aborted", "AbortError");
    try {
      const tracks = await queryNode(node, query, signal);
      preferredNode = node.base;
      health.delete(node.base);
      return tracks;
    } catch (error) {
      if (isAbortError(error, signal)) throw error;
      lastError = error;
      health.set(node.base, Date.now() + NODE_COOLDOWN_MS);
    }
  }
  disabledUntil = Date.now() + ALL_FAILED_COOLDOWN_MS;
  throw lastError instanceof Error ? lastError : new Error("Every Lavalink node failed");
}

/** Test hook: reset node preference, cooldowns and the circuit breaker. */
export function __resetLavalinkForTests(): void {
  preferredNode = null;
  health.clear();
  disabledUntil = 0;
}
