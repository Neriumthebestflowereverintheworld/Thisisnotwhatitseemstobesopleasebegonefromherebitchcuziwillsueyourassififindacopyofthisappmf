import type { ClientImportedPlaylist, ClientImportedTrack } from "../../importTypes";
import { log } from "@/shared/utils/logger";
import { setAccountAccessTokenProvider } from "@/shared/media/innertube/ytmusic/accountAuth";

/**
 * Google / YouTube account import (desktop only).
 *
 * Same shape as the Spotify account importer (`spotifyAccount.ts`): the OAuth
 * PKCE handshake runs in the Electron main process (`electron/google-oauth.ts`),
 * the renderer only ever sees the scoped tokens, and they live in
 * `sessionStorage` — never written to IndexedDB, never in the diagnostics dump.
 * The main process also keeps one encrypted copy (`electron/google-session-store.ts`)
 * so the connection and account-bound playback survive a restart.
 *
 * Importing uses the YouTube Data API v3 with the user's own authorization, so
 * private playlists and liked videos are reachable. The access token is also
 * offered to the InnerTube player (`accountAuth.ts`) so playback resolves from
 * the account for better availability.
 */

const STORAGE_KEY = "neritium_google_account_v1";
const API_BASE = "https://www.googleapis.com/youtube/v3";
/** YouTube caps a page at 50; playlists can be thousands deep. */
const PAGE_SIZE = 50;
const MAX_PAGES = 200;

interface StoredAccount {
  accessToken: string;
  refreshToken: string;
  expiresAt: number;
}

export interface GoogleAccountPlaylist {
  id: string;
  name: string;
  description?: string;
  trackCount: number;
}

interface GoogleApiPlaylist {
  id?: string;
  snippet?: { title?: string; description?: string };
  contentDetails?: { itemCount?: number };
}

interface GoogleApiPlaylistItem {
  snippet?: {
    title?: string;
    videoOwnerChannelTitle?: string;
    channelTitle?: string;
  };
  contentDetails?: { videoId?: string };
}

interface GoogleApiVideo {
  id?: string;
  snippet?: { title?: string; channelTitle?: string };
  contentDetails?: { duration?: string };
}

interface GooglePage<T> {
  items?: T[];
  nextPageToken?: string | null;
}

function readAccount(): StoredAccount | null {
  try {
    const raw = sessionStorage.getItem(STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<StoredAccount>;
    if (!parsed.accessToken) return null;
    return {
      accessToken: parsed.accessToken,
      refreshToken: parsed.refreshToken ?? "",
      expiresAt: Number(parsed.expiresAt) || 0,
    };
  } catch {
    return null;
  }
}

function cacheAccount(account: StoredAccount | null): void {
  try {
    if (!account) sessionStorage.removeItem(STORAGE_KEY);
    else sessionStorage.setItem(STORAGE_KEY, JSON.stringify(account));
  } catch {
    // private mode: the connection simply lasts for this session only
  }
}

function writeAccount(account: StoredAccount | null): void {
  cacheAccount(account);
  persistAccount(account);
}

/**
 * Mirrors the session into the main-process store so it outlives the window.
 * `sessionStorage` stays the source the renderer reads (it is synchronous, and
 * playback headers are built synchronously); the persisted copy is what gets
 * restored on the next launch. Hosts without a store (web, tests) just skip it.
 */
function persistAccount(account: StoredAccount | null): void {
  const bridge = typeof window === "undefined" ? undefined : window.neritiumElectron;
  try {
    if (!account) {
      void bridge?.googleSessionClear?.().catch(() => undefined);
      return;
    }
    void bridge
      ?.googleSessionSave?.({
        accessToken: account.accessToken,
        refreshToken: account.refreshToken,
        expiresAt: account.expiresAt,
      })
      .catch(() => undefined);
  } catch {
    // Persistence is best effort; the in-memory session still works.
  }
}

let hydration: Promise<void> | null = null;

// ── Account-bound playback ──────────────────────────────────────────────────

let cachedAccessToken: string | null = null;
let refreshInFlight: Promise<void> | null = null;

function primeAccessToken(): void {
  const account = readAccount();
  cachedAccessToken =
    account && Date.now() < account.expiresAt - 60_000 ? account.accessToken : null;
}

/** Synchronous token view for the InnerTube player (null = anonymous playback). */
function playbackToken(): string | null {
  if (cachedAccessToken) return cachedAccessToken;
  primeAccessToken();
  if (cachedAccessToken) return cachedAccessToken;
  // Stale: refresh in the background so the next track plays from the account.
  if (readAccount()?.refreshToken && !refreshInFlight) {
    refreshInFlight = refreshAccessToken()
      .catch(() => {})
      .then(() => {
        refreshInFlight = null;
      });
  }
  return null;
}

setAccountAccessTokenProvider(playbackToken);

/**
 * Restores the persisted session once per page load. Resolves immediately on
 * hosts without durable storage, and never overwrites a session the renderer
 * already holds (e.g. the user connected in this window).
 */
export function ensureGoogleAccountLoaded(): Promise<void> {
  if (!hydration) {
    hydration = (async () => {
      if (readAccount()) return;
      const bridge = typeof window === "undefined" ? undefined : window.neritiumElectron;
      if (typeof bridge?.googleSessionLoad !== "function") return;
      try {
        const stored = await bridge.googleSessionLoad();
        if (!stored?.accessToken) return;
        // A connect/refresh may have landed while the disk read was in flight.
        if (readAccount()) return;
        cacheAccount({
          accessToken: stored.accessToken,
          refreshToken: stored.refreshToken ?? "",
          expiresAt: Number(stored.expiresAt) || 0,
        });
        primeAccessToken();
      } catch {
        // A broken store must not block the app from starting.
      }
    })();
  }
  return hydration;
}

// Kick the restore off at import time so the very first resolved track already
// plays from the connected account instead of the anonymous visitor session.
void ensureGoogleAccountLoaded();

// ── Connection lifecycle ────────────────────────────────────────────────────

export function isGoogleAccountAvailable(): boolean {
  return typeof window !== "undefined" && typeof window.neritiumElectron?.googleConnect === "function";
}

export function isGoogleAccountConnected(): boolean {
  return readAccount() !== null;
}

export function disconnectGoogleAccount(): void {
  cachedAccessToken = null;
  writeAccount(null);
}

/** Connects (or reconnects) the account and stores the session tokens. */
export async function connectGoogleAccount(): Promise<void> {
  const bridge = window.neritiumElectron;
  if (!bridge?.googleConnect) {
    throw new Error("Connecting a Google account is only available in the desktop app.");
  }
  const result = await bridge.googleConnect();
  if (!result.ok) throw new Error(result.error);
  writeAccount({
    accessToken: result.tokens.accessToken,
    // Google omits the refresh token on repeat consents; keep the old one.
    refreshToken: result.tokens.refreshToken || readAccount()?.refreshToken || "",
    expiresAt: result.tokens.expiresAt,
  });
  cachedAccessToken = result.tokens.accessToken;
}

async function refreshAccessToken(): Promise<void> {
  const account = readAccount();
  if (!account) throw new Error("Connect your Google account first.");
  if (!account.refreshToken) {
    writeAccount(null);
    throw new Error("Google session expired; reconnect the account.");
  }
  const bridge = window.neritiumElectron;
  if (!bridge?.googleRefresh) throw new Error("Google session expired; reconnect the account.");
  const refreshed = await bridge.googleRefresh(account.refreshToken);
  if (!refreshed.ok) {
    writeAccount(null);
    cachedAccessToken = null;
    throw new Error(refreshed.error);
  }
  writeAccount({
    accessToken: refreshed.tokens.accessToken,
    refreshToken: refreshed.tokens.refreshToken || account.refreshToken,
    expiresAt: refreshed.tokens.expiresAt,
  });
  cachedAccessToken = refreshed.tokens.accessToken;
}

async function accessToken(): Promise<string> {
  const account = readAccount();
  if (!account) throw new Error("Connect your Google account first.");
  if (Date.now() < account.expiresAt - 60_000) {
    cachedAccessToken = account.accessToken;
    return account.accessToken;
  }
  await refreshAccessToken();
  return readAccount()?.accessToken ?? "";
}

// ── YouTube Data API ────────────────────────────────────────────────────────

async function googleGet<T>(pathOrUrl: string): Promise<T> {
  const token = await accessToken();
  const url = pathOrUrl.startsWith("http") ? pathOrUrl : `${API_BASE}${pathOrUrl}`;
  const response = await fetch(url, {
    headers: { authorization: `Bearer ${token}`, accept: "application/json" },
  });
  if (response.status === 401) {
    writeAccount(null);
    cachedAccessToken = null;
    throw new Error("Google rejected the session; reconnect your account.");
  }
  if (!response.ok) {
    // Surface Google's own diagnostic (e.g. "YouTube Data API v3 has not been
    // used in project … before or it is disabled. Enable it by visiting …") —
    // a bare status code hides the actionable fix.
    let detail = "";
    try {
      const body = (await response.json()) as {
        error?: { message?: string; errors?: Array<{ reason?: string }> };
      };
      const reason = body.error?.errors?.find((entry) => entry.reason)?.reason ?? "";
      const message = body.error?.message?.trim() ?? "";
      detail =
        reason && message && !message.includes(reason)
          ? `${reason}: ${message}`
          : message || reason;
    } catch {
      // Non-JSON error body (e.g. HTML from a proxy) — fall back to the status.
    }
    throw new Error(`YouTube request failed (${response.status})${detail ? `: ${detail}` : ""}`);
  }
  return (await response.json()) as T;
}

function iso8601DurationMs(duration: string | undefined): number | undefined {
  if (!duration) return undefined;
  const match = /^P(?:\d+D)?T?(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?$/.exec(duration);
  if (!match) return undefined;
  const [, hours, minutes, seconds] = match;
  const ms =
    (Number(hours) || 0) * 3_600_000 +
    (Number(minutes) || 0) * 60_000 +
    (Number(seconds) || 0) * 1_000;
  return ms > 0 ? ms : undefined;
}

async function readAllPages<T>(firstPath: string): Promise<T[]> {
  const items: T[] = [];
  let next: string | null = firstPath;
  let pages = 0;
  while (next && pages < MAX_PAGES) {
    const page: GooglePage<T> = await googleGet<GooglePage<T>>(next);
    items.push(...(page.items ?? []));
    next = page.nextPageToken
      ? `${next.split("&pageToken=")[0]}&pageToken=${encodeURIComponent(page.nextPageToken)}`
      : null;
    pages += 1;
  }
  if (next) log("yellow", "import", `google: stopped paging after ${MAX_PAGES} pages`);
  return items;
}

/** Durations for a batch of video ids (the API takes 50 per call). */
async function videoDurations(ids: string[]): Promise<Map<string, number>> {
  const durations = new Map<string, number>();
  for (let i = 0; i < ids.length; i += 50) {
    const batch = ids.slice(i, i + 50);
    const page = await googleGet<GooglePage<GoogleApiVideo>>(
      `/videos?part=contentDetails&id=${batch.join(",")}`,
    );
    for (const video of page.items ?? []) {
      const ms = iso8601DurationMs(video.contentDetails?.duration);
      if (video.id && ms) durations.set(video.id, ms);
    }
  }
  return durations;
}

function toTrack(
  entry: GoogleApiPlaylistItem,
  durations: Map<string, number>,
): ClientImportedTrack | null {
  const videoId = entry.contentDetails?.videoId;
  const title = entry.snippet?.title?.trim();
  if (!videoId || !title || title === "Deleted video" || title === "Private video") return null;
  const artist =
    entry.snippet?.videoOwnerChannelTitle?.trim() || entry.snippet?.channelTitle?.trim() || "";
  return {
    // YouTube video ids are the stable cross-reference for matching.
    sourceId: videoId,
    title,
    artists: artist ? [artist] : [],
    ...(durations.get(videoId) ? { durationMs: durations.get(videoId) } : {}),
    coverUrl: `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`,
  };
}

export async function listGooglePlaylists(): Promise<GoogleAccountPlaylist[]> {
  const playlists = await readAllPages<GoogleApiPlaylist>(
    `/playlists?part=snippet,contentDetails&mine=true&maxResults=${PAGE_SIZE}`,
  );

  return playlists.flatMap((playlist) => {
    if (!playlist.id) return [];
    return [
      {
        id: playlist.id,
        name: playlist.snippet?.title?.trim() || "Untitled playlist",
        ...(playlist.snippet?.description?.trim()
          ? { description: playlist.snippet.description.trim() }
          : {}),
        trackCount: playlist.contentDetails?.itemCount ?? 0,
      },
    ];
  });
}

async function importYouTubePlaylistItems(
  playlistId: string,
  title: string,
  sourceUrl: string,
): Promise<ClientImportedPlaylist> {
  const entries = await readAllPages<GoogleApiPlaylistItem>(
    `/playlistItems?part=snippet,contentDetails&playlistId=${encodeURIComponent(playlistId)}&maxResults=${PAGE_SIZE}`,
  );
  const ids = entries
    .map((entry) => entry.contentDetails?.videoId)
    .filter((id): id is string => Boolean(id));
  const durations = await videoDurations(ids);
  const tracks = entries
    .map((entry) => toTrack(entry, durations))
    .filter((track): track is ClientImportedTrack => track !== null);

  if (tracks.length === 0) {
    throw new Error("That playlist has no importable tracks.");
  }
  return {
    source: "youtube",
    sourceUrl,
    title,
    tracks,
  };
}

export async function importGoogleAccountPlaylist(
  playlistId: string,
  playlistName?: string,
): Promise<ClientImportedPlaylist> {
  return importYouTubePlaylistItems(
    playlistId,
    playlistName?.trim() || "Imported YouTube playlist",
    `https://www.youtube.com/playlist?list=${encodeURIComponent(playlistId)}`,
  );
}

/** Liked videos, as a playlist-shaped import so it flows through the same path. */
export async function importGoogleLikedSongs(): Promise<ClientImportedPlaylist> {
  return importYouTubePlaylistItems(
    "LL",
    "YouTube liked videos",
    "https://www.youtube.com/playlist?list=LL",
  );
}
