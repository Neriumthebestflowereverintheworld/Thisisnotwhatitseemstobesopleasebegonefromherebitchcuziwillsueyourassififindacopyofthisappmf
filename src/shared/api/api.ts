import { noteServerBlock } from "@/features/access/serverBlock";
import {
  getAccessToken,
  getAuthSession,
  getSessionExpiryMs,
  getValidAccessToken,
  refreshAuthSession,
  setAuthSession,
  type AuthTokens,
  type AuthUser,
} from "./auth-session";
import { syncServerTime } from "./serverTime";
import { clientCatalog } from "./clientCatalog";
import { getLocalImportHandler } from "./localImports";
import type { Track } from "@/shared/contracts";
import type { PlaybackSession } from "@/shared/contracts/playback";
import {
  executePlaybackEndpoint as executeInnertubePlan,
  type InnertubePlan,
  type ExecutedInnertubeStream,
} from "./innertube";
import { telemetry } from "@/shared/telemetry";
import type {
  PublicUser,
  UpdateProfileInput,
  UserProfile,
  LeaderboardResponse,
  DailyMixesResponse,
  DiscordCloudStatus,
  DiscordLinkSession,
  DiscordLinkStatus,
  DiscordPresenceNotification,
  AddonCatalogResponse,
} from "@/shared/contracts";

import { usePlayerStore, type AudioQuality } from "@/features/player/store/playerStore";
import { showToast } from "@/shared/ui/Toast";
import { createTranslatorSync, getStoredLocale } from "@/languages";
import {
  isConnectivityFailure,
  isPlaybackPath,
  recordConnectivityFailure,
  statusOf,
  stripQuery,
} from "@/features/connectivity";

function translate(key: string, vars?: Record<string, string | number>) {
  try {
    return createTranslatorSync(getStoredLocale())(key, vars);
  } catch {
    return key;
  }
}

import { getApiBaseUrl } from "./baseUrl";
import { noteApiOutcome } from "./apiFailover";
import { streamLrclibLyrics } from "./lyricsFallback";
import {
  PowTimeoutError,
  SUPPORTED_POW_ALGORITHM,
  type PowChallenge,
  type PowSolution,
} from "./proofOfWork";
import { solvePow } from "./proofOfWorkRunner";
import {
  isHumanCheckMode,
  runHumanCheck,
  type HumanCheckAction,
} from "./humanCheck";
import { platformFetch } from "@/platform/http";


/**
 * Routes this backend has declared it does not implement.
 *
 * The self-hosted worker intentionally answers catalog, Discord-presence and
 * presence routes with `404 CLIENT_ONLY`. Retrying them on every render filled
 * the console with failures for features that simply do not exist here, so a
 * route is remembered after the first such answer and short-circuited offline.
 */
const unsupportedRoutes = new Set<string>();

function unsupportedKey(path: string): string {
  return stripQuery(path)
    // collapse ids so a per-track route is remembered once, not per track
    .replace(/\/[0-9a-f]{8}-[0-9a-f-]{20,}\//gi, "/:id/")
    .replace(/\/[A-Za-z0-9_-]{8,}\//g, "/:id/")
    .replace(/\/[A-Za-z0-9_-]{8,}$/g, "/:id");
}

function unsupportedRouteError(): ApiError {
  return new ApiError(404, "This backend does not provide this route.", "CLIENT_ONLY");
}

const CLIENT_VERSION =
  (import.meta.env.VITE_CLIENT_VERSION as string | undefined) || "1.0.4-desktop";

const DEFAULT_TIMEOUT_MS = 15000;

/**
 * Network failure toasts are user-facing surface. While the screen is off the
 * WebView's frozen requests fail in bursts (Android Doze holds the network),
 * and straight after unlock the radio needs a moment, so the same burst fires
 * visibly and reads as "connection lost". Toast only while the user is
 * actually looking at the app, never during the post-wake settle window, and
 * at most once every 20 seconds.
 */
let lastNetworkToastAt = 0;
let visibleSince = 0;
const NETWORK_TOAST_QUIET_MS = 20_000;
const WAKE_SETTLE_MS = 6_000;
if (typeof document !== "undefined") {
  visibleSince = document.visibilityState === "visible" ? 0 : -1;
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") {
      visibleSince = Date.now();
    } else {
      visibleSince = -1;
    }
  });
}
function shouldToastNetworkFailure(): boolean {
  if (typeof document === "undefined") return true;
  if (document.visibilityState !== "visible") return false;
  if (visibleSince > 0 && Date.now() - visibleSince < WAKE_SETTLE_MS) return false;
  if (Date.now() - lastNetworkToastAt < NETWORK_TOAST_QUIET_MS) return false;
  lastNetworkToastAt = Date.now();
  return true;
}

async function fetchWithTimeout(
  url: string,
  init?: RequestInit,
  timeoutMs = DEFAULT_TIMEOUT_MS,
  silent = false,
): Promise<Response> {
  const controller = new AbortController();
  const userSignal = init?.signal;
  let didTimeout = false;

  const timer = setTimeout(() => {
    didTimeout = true;
    controller.abort(new Error(`Request timed out after ${timeoutMs}ms`));
  }, timeoutMs);

  let onUserAbort: (() => void) | null = null;
  if (userSignal) {
    if (userSignal.aborted) {
      clearTimeout(timer);
      controller.abort(userSignal.reason);
    } else {
      onUserAbort = () => {
        clearTimeout(timer);
        controller.abort(userSignal.reason);
      };
      userSignal.addEventListener("abort", onUserAbort);
    }
  }

  try {
    const res = await platformFetch(url, {
      ...init,
      signal: controller.signal,
    });
    return res;
  } catch (err: any) {
    if (didTimeout) {
      if (!silent && shouldToastNetworkFailure()) {
        showToast(translate("common.error_timeout_title"), "error", {
          id: "network-timeout-toast",
          description: translate("common.error_network"),
        });
      }
      throw new ApiError(
        0,
        "Request timed out. Please check your network connection.",
        "TIMEOUT_ERROR",
      );
    }
    if (userSignal?.aborted) {
      throw err;
    }
    if (!silent && shouldToastNetworkFailure()) {
      showToast(translate("common.error_network_title"), "error", {
        id: "network-error-toast",
        description: translate("common.error_network"),
      });
    }
    throw new ApiError(
      0,
      "Network error. Unable to reach server.",
      "NETWORK_ERROR",
    );
  } finally {
    clearTimeout(timer);
    if (userSignal && onUserAbort) {
      userSignal.removeEventListener("abort", onUserAbort);
    }
  }
}

function getPlatform(): string {
  if (typeof window !== "undefined") {
    // The native shells know exactly which platform they are; UA sniffing
    // reports Android as Linux and iOS as desktop/macOS.
    const native = (window as unknown as {
      NeritiumAndroid?: { getPlatform?: () => string };
    }).NeritiumAndroid?.getPlatform?.();
    if (native === "android" || native === "ios") return native;
    const shell = window.neritiumElectron?.platform;
    if (shell && shell !== "web" && shell !== "android" && shell !== "ios") {
      if (shell === "darwin") return "macos";
      if (shell === "win32") return "windows";
      if (shell === "linux") return "linux";
    }
  }
  if (typeof navigator === "undefined") return "desktop";
  const ua = navigator.userAgent.toLowerCase();
  if (ua.includes("android")) return "android";
  if (ua.includes("win")) return "windows";
  if (ua.includes("mac")) return "macos";
  if (ua.includes("linux")) return "linux";
  return "desktop";
}

function getActiveSessionId(): string | undefined {
  try {
    const state = usePlayerStore.getState();
    return state.currentTrack?.id || undefined;
  } catch {
    return undefined;
  }
}

function extractSubFromToken(token: string): string | undefined {
  try {
    const parts = token.split(".");
    if (parts.length < 2) return undefined;
    const base64 = parts[1].replace(/-/g, "+").replace(/_/g, "/");
    const json = decodeURIComponent(
      atob(base64)
        .split("")
        .map((c) => "%" + ("00" + c.charCodeAt(0).toString(16)).slice(-2))
        .join("")
    );
    const payload = JSON.parse(json);
    return typeof payload.sub === "string" && payload.sub.trim().length > 0 ? payload.sub.trim() : undefined;
  } catch {
    return undefined;
  }
}

export function mediaUrl(path: string): string {
  if (!path) return "";
  if (path.startsWith("http://") || path.startsWith("https://")) return path;
  return getApiBaseUrl() + (path.startsWith("/") ? path : "/" + path);
}

// upgrades youtube/google avatar artwork to maximum native resolution (=s0)
export function toMaxQualityAvatarUrl(url: string | undefined): string {
  if (!url) return "";
  if (!/(?:[a-zA-Z0-9_-]+\.googleusercontent\.com|[a-zA-Z0-9_-]+\.ggpht\.com)/i.test(url)) {
    return url;
  }
  if (/=w\d+-h\d+/.test(url)) {
    return url.replace(/=w\d+-h\d+(?:-[a-zA-Z0-9_-]+)*/, "=s0");
  }
  if (/=s\d+/.test(url)) {
    return url.replace(/=s\d+(?:-[a-zA-Z0-9_-]+)*/, "=s0");
  }
  return `${url}=s0`;
}

const inFlightGetRequests = new Map<string, Promise<unknown>>();

// an edge challenge never reaches the api: cloudflare answers with its own page,
// so a failed request can come back as html instead of json
function isEdgeChallengePage(text: string): boolean {
  if (!text.trimStart().startsWith("<")) return false;
  return /just a moment|attention required|cf-error-details|cloudflare/i.test(text);
}

async function executeRequest<T>(
  path: string,
  init?: RequestInit,
  allowRefresh = true,
  timeoutMs = DEFAULT_TIMEOUT_MS,
  silent = false,
): Promise<T> {
  const startTime = performance.now();
  const method = (init?.method ?? "GET").toUpperCase();
  const currentSession = getAuthSession();
  let accessToken = allowRefresh ? await getValidAccessToken() : null;

  if (allowRefresh && currentSession?.accessToken && !accessToken && !path.startsWith("/v1/auth/")) {
    const expiryMs = getSessionExpiryMs(currentSession);
    if (expiryMs && expiryMs > Date.now()) {
      accessToken = currentSession.accessToken;
    } else {
      throw new ApiError(0, "Network error during token refresh.", "NETWORK_ERROR");
    }
  }

  const hasBody = init?.body != null;
  const extraHeaders = (init?.headers as Record<string, string>) ?? {};
  const { Authorization: _ignoredAuth, ...restHeaders } = extraHeaders;

  const requestId =
    extraHeaders["x-request-id"] ||
    extraHeaders["X-Request-Id"] ||
    (typeof crypto !== "undefined" && crypto.randomUUID
      ? crypto.randomUUID()
      : `req_${Date.now()}_${Math.random().toString(36).slice(2, 9)}`);
  const correlationHeaders: Record<string, string> = {
    "x-request-id": requestId,
    "x-client-version": CLIENT_VERSION,
    "x-platform": getPlatform(),
  };

  const userId = currentSession?.user?.id || (accessToken ? extractSubFromToken(accessToken) : undefined);
  if (userId) {
    correlationHeaders["x-user-id"] = userId;
  }
  if (currentSession?.user?.username) {
    correlationHeaders["x-user-name"] = currentSession.user.username;
  }

  const activeSessionId = getActiveSessionId();
  if (activeSessionId) {
    correlationHeaders["x-session-id"] = activeSessionId;
  }

  const routeKey = unsupportedKey(path);
  if (unsupportedRoutes.has(routeKey)) {
    throw unsupportedRouteError();
  }

  let res: Response;
  try {
    res = await fetchWithTimeout(
      getApiBaseUrl() + path,
      {
        ...init,
        headers: {
          ...(hasBody ? { "Content-Type": "application/json" } : {}),
          ...(accessToken ? { Authorization: `Bearer ${accessToken}` } : {}),
          ...correlationHeaders,
          ...restHeaders,
        },
      },
      timeoutMs,
      silent,
    );
  } catch (err: any) {
    if (init?.signal?.aborted || err?.name === "AbortError") {
      throw err;
    }
    const durationMs = Math.round(performance.now() - startTime);
    telemetry.trackNetwork(method, path, 0, durationMs, requestId);
    noteApiOutcome(null);
    if (isConnectivityFailure(err) && !isPlaybackPath(path)) {
      recordConnectivityFailure({
        method,
        path: stripQuery(path),
        status: statusOf(err),
        latencyMs: durationMs,
      });
    }
    throw err;
  }

  // sync server time offset from response Date header
  const dateHeader = res.headers?.get?.("date");
  if (dateHeader) {
    syncServerTime(dateHeader);
  }

  if (res.status === 403) {
    const marker = res.headers?.get?.("x-neritium-access");
    if (marker === "region_blocked" || marker === "vpn_blocked") {
      noteServerBlock(marker);
    }
  }

  if (res.status === 401 && allowRefresh && !path.startsWith("/v1/auth/")) {
    const currentSession = getAuthSession();
    // If the token in session store was already rotated by another parallel request,
    // retry immediately with the rotated token without firing duplicate refresh requests
    let nextToken =
      currentSession?.accessToken && currentSession.accessToken !== accessToken
        ? currentSession.accessToken
        : null;

    if (!nextToken && currentSession?.refreshToken) {
      const refreshed = await refreshAuthSession();
      nextToken = refreshed?.accessToken ?? null;
      if (!nextToken && getAuthSession()?.refreshToken) {
        throw new ApiError(
          0,
          "Failed to refresh auth session due to network issue",
          "NETWORK_ERROR",
        );
      }
    }

    if (!nextToken) {
      const durationMs = Math.round(performance.now() - startTime);
      telemetry.trackNetwork(method, path, res.status, durationMs, requestId);
      const body = (await res.json().catch(() => ({}))) as Record<
        string,
        unknown
      >;
      const code = typeof body?.code === "string" ? body.code : undefined;
      const message =
        typeof body?.message === "string"
          ? body.message
          : typeof body?.error === "string"
          ? body.error
          : "Unauthorized";
      throw new ApiError(res.status, message, code, requestId);
    }

    try {
      res = await fetchWithTimeout(
        getApiBaseUrl() + path,
        {
          ...init,
          headers: {
            ...(hasBody ? { "Content-Type": "application/json" } : {}),
            ...correlationHeaders,
            ...restHeaders,
            ...(nextToken ? { Authorization: `Bearer ${nextToken}` } : {}),
          },
        },
        timeoutMs,
        silent,
      );
      const retryDateHeader = res.headers?.get?.("date");
      if (retryDateHeader) {
        syncServerTime(retryDateHeader);
      }
    } catch (err) {
      const durationMs = Math.round(performance.now() - startTime);
      telemetry.trackNetwork(method, path, 0, durationMs, requestId);
      if (isConnectivityFailure(err) && !isPlaybackPath(path)) {
        recordConnectivityFailure({
          method,
          path: stripQuery(path),
          status: statusOf(err),
          latencyMs: durationMs,
        });
      }
      throw err;
    }
  }

  const durationMs = Math.round(performance.now() - startTime);
  telemetry.trackNetwork(method, path, res.status, durationMs, requestId);
  noteApiOutcome(res.status);

  if (!res.ok) {
    const raw = await res.text().catch(() => "");
    let body: Record<string, unknown> = {};
    try {
      body = raw ? (JSON.parse(raw) as Record<string, unknown>) : {};
    } catch {
      body = {};
    }
    const resRequestId =
      res.headers?.get?.("x-request-id") ||
      (typeof body.reqId === "string"
        ? body.reqId
        : typeof body.requestId === "string"
        ? body.requestId
        : undefined);

    if (res.status >= 500 && !silent) {
      showToast(translate("common.error_server_title"), "error", {
        id: `server-error-${res.status}`,
        description: translate("common.error_server"),
        requestId: resRequestId,
      });
    }

    if (res.status === 404 && body.code === "CLIENT_ONLY") {
      unsupportedRoutes.add(routeKey);
    }

    const edgeChallenge = isEdgeChallengePage(raw);
    const apiErr = new ApiError(
      res.status,
      edgeChallenge
        ? "Cloudflare blocked the request before it reached Neritium."
        : typeof body.message === "string"
          ? body.message
          : res.statusText,
      edgeChallenge
        ? "EDGE_CHALLENGE"
        : typeof body.code === "string"
          ? body.code
          : undefined,
      resRequestId,
    );
    if (isConnectivityFailure(apiErr) && !isPlaybackPath(path)) {
      recordConnectivityFailure({
        method,
        path: stripQuery(path),
        status: res.status,
        ...(apiErr.code ? { code: apiErr.code } : {}),
        latencyMs: durationMs,
      });
    }
    throw apiErr;
  }

  if (res.status === 204) return undefined as unknown as T;
  return res.json() as Promise<T>;
}

async function request<T>(
  path: string,
  init?: RequestInit,
  allowRefresh = true,
  timeoutMs = DEFAULT_TIMEOUT_MS,
  silent = false,
): Promise<T> {
  const method = (init?.method ?? "GET").toUpperCase();
  if (method === "GET" && !init?.signal) {
    const key = `${path}::${allowRefresh}`;
    const inFlight = inFlightGetRequests.get(key);
    if (inFlight) {
      return inFlight as Promise<T>;
    }
    const promise = executeRequest<T>(path, init, allowRefresh, timeoutMs, silent).finally(() => {
      inFlightGetRequests.delete(key);
    });
    inFlightGetRequests.set(key, promise);
    return promise;
  }
  return executeRequest<T>(path, init, allowRefresh, timeoutMs, silent);
}

export class ApiError extends Error {
  constructor(
    public readonly status: number,
    message: string,
    public readonly code?: string,
    public readonly requestId?: string,
  ) {
    super(message);
    this.name = "ApiError";
  }

  get traceInfo(): string | undefined {
    return this.requestId ? `[reqId: ${this.requestId}]` : undefined;
  }
}

// maps any thrown error to a localized human-friendly message.
// never surfaces raw api bodies, statuses, or technical jargon.
export function resolveApiErrorMessage(
  err: unknown,
  t: (key: string) => string,
  fallbackKey: string,
): string {
  if (err instanceof ApiError) {
    if (err.status === 0) return t("common.error_network");
    if (err.status === 401 || err.status === 403)
      return t("common.error_session_expired");
    if (err.status === 404) return t("common.error_not_found");
    if (err.status === 429) return t("common.error_too_many");
    if (err.status >= 500) return t("common.error_server");
    return t(fallbackKey);
  }
  return t(fallbackKey);
}

// ---- Types from @neritium/contracts --------------------------------------------

export type {
  SearchType,
  Cover,
  ApiCover,
  TrackArtist as ApiTrackArtist,
  TrackAlbum as ApiTrackAlbum,
  Track as ApiTrackBase,
  ApiTrack,
  TrackDetails as ApiTrackDetails,
  SearchArtistItem as ApiArtist,
  SearchAlbumItem as ApiAlbum,
  SearchPlaylistItem as ApiPlaylist,
  SearchResult as ApiSearchItem,
  SearchResponse,
  ArtistAlbum as ApiArtistAlbum,
  ArtistRelease as ApiArtistRelease,
  ArtistDetails as ApiArtistDetails,
  AlbumDetails as ApiAlbumDetails,
  CatalogPlaylistDetails as ApiCatalogPlaylistDetails,
  RadioTrack as ApiRadioTrack,
  RadioResponse,
  PlaylistSummary as ApiPlaylistSummary,
  PlaylistDetails as ApiPlaylistDetails,
  UserPlaylist as ApiUserPlaylist,
  UserPlaylistItem as ApiUserPlaylistItem,
  LikedTracksPage as ApiLikedTracksPage,
  LyricsFormat,
  LyricsContentKind,
  LyricsSyncLevel,
  LyricsQuality,
  RawLyricsCandidate,
  LyricsCandidate,
  LyricsStreamEvent,
  ImportReviewReason,
  ImportReview,
  ImportReviewDecision,
  ImportSource,
  ImportJobStatus,
  ImportResult,
  ImportJob,
  ImportedTrack,
  ImportedPlaylist,
  PublicUser,
  UserProfile,
  UpdateProfileInput,
  UserPrivacySettings,
  LeaderboardResponse,
  LeaderboardEntry,
  LeaderboardPeriod,
  LeaderboardType,
  AuthTokens,
  AuthResult,
  PlaybackContextType,
  PlaybackContext,
  RecordPlaybackEventRequest,
  PlaybackHistoryItem,
  PlaybackHistoryResponse,
  PopularTimeWindow,
  PopularTrackItem,
  PopularTracksResponse,
} from "../contracts";

import type {
  SearchType,
  SearchResponse,
  Track as ApiTrackBase,
  ApiTrackDetails,
  RadioResponse,
  ApiAlbumDetails,
  ApiArtistDetails,
  ApiCatalogPlaylistDetails,
  ApiLikedTracksPage,
  ApiUserPlaylist,
  ApiUserPlaylistItem,
  LyricsStreamEvent,
  ImportJob,
  ImportReview,
  ImportReviewDecision,
  RecordPlaybackEventRequest,
  PlaybackHistoryResponse,
  PopularTimeWindow,
  PopularTracksResponse,
} from "../contracts";

// ---- Endpoints --------------------------------------------------------------

const RETRYABLE_POW_CODES = new Set(["POW_EXPIRED", "POW_REUSED"]);

interface AuthProof {
  pow?: PowSolution;
  turnstile?: string;
  edge?: boolean;
}

function authBody(proof: AuthProof) {
  return { pow: proof.pow, turnstile: proof.turnstile };
}

function authInit(proof: AuthProof, body: unknown): RequestInit {
  return {
    method: "POST",
    body: JSON.stringify(body),
    ...(proof.edge ? { credentials: "include" as const } : {}),
  };
}

// a request that never reached our API (blocked by the edge, offline, CORS)
function blockedBeforeOurServer(error: unknown): boolean {
  return error instanceof TypeError || statusOf(error) === 0;
}

async function humanCheck(
  challenge: PowChallenge,
  purpose: HumanCheckAction,
  hosted: boolean,
): Promise<string | undefined> {
  const requested = challenge.turnstile?.mode;
  const mode = isHumanCheckMode(requested) ? requested : "off";
  const edge = hosted || challenge.turnstile?.edge === true;
  if (mode === "off" && !edge) return undefined;
  return runHumanCheck(
    purpose,
    mode === "off" ? "optional" : mode,
    edge,
    challenge.turnstile?.siteKey,
  );
}

// solves the argon2id challenge and collects the human check token; the proof is
// optional so an older server that answers 404 still signs users in
async function authProofFor(
  purpose: HumanCheckAction,
  email: string,
  hosted = false,
): Promise<AuthProof> {
  let challenge: PowChallenge;
  let usedHosted = hosted;
  try {
    challenge = await request<PowChallenge>(
      "/v1/auth/challenge",
      {
        method: "POST",
        body: JSON.stringify({ purpose, email }),
        ...(hosted ? { credentials: "include" as const } : {}),
      },
      false,
    );
  } catch (error) {
    if (error instanceof ApiError && error.status === 404) return {};
    if (!hosted && error instanceof ApiError && error.code === "EDGE_CHALLENGE") {
      // The edge blocked even the challenge. The hosted page runs on the api
      // origin, so solving it there mints the clearance cookie the retry needs.
      await runHumanCheck(purpose, "optional", true);
      usedHosted = true;
      challenge = await request<PowChallenge>(
        "/v1/auth/challenge",
        {
          method: "POST",
          body: JSON.stringify({ purpose, email }),
          credentials: "include",
        },
        false,
      );
    } else {
      throw error;
    }
  }
  const work =
    challenge.mode === "off" || challenge.algorithm !== SUPPORTED_POW_ALGORITHM
      ? undefined
      : solvePow(challenge);
  void work?.catch(() => undefined);
  const turnstile = await humanCheck(challenge, purpose, usedHosted);
  return {
    pow: await work,
    turnstile,
    edge: usedHosted || challenge.turnstile?.edge === true,
  };
}

async function withAuthProof<T>(
  purpose: HumanCheckAction,
  email: string,
  send: (proof: AuthProof) => Promise<T>,
): Promise<T> {
  let proof: AuthProof | undefined;
  let hosted = false;
  try {
    proof = await authProofFor(purpose, email, hosted);
    return await send(proof);
  } catch (error) {
    const blockedByEdge = error instanceof ApiError && error.code === "EDGE_CHALLENGE";
    const retryable =
      error instanceof PowTimeoutError ||
      (error instanceof ApiError &&
        !!error.code &&
        RETRYABLE_POW_CODES.has(error.code)) ||
      (proof?.edge === true && blockedBeforeOurServer(error)) ||
      (blockedByEdge && !hosted);
    if (!retryable) throw error;
    // the edge rejected the request, so the next round has to go through the api's
    // own check page: only that origin can be issued the clearance cookie
    const nextHosted = hosted || blockedByEdge;
    return send(await authProofFor(purpose, email, nextHosted));
  }
}

export interface SyncedPreferencesDocument {
  preferences: Record<string, unknown>;
  updatedAt: string | null;
}

/**
 * History reads are the most re-requested endpoint (recap scans, home rails,
 * auto-sync all paginate it). Cache short-lived responses, merge concurrent
 * identical requests, and pace actual network calls so a pagination loop can
 * never hammer the backend.
 */
const HISTORY_CACHE_TTL_MS = 15_000;
const HISTORY_MIN_GAP_MS = 700;
const historyInflight = new Map<
  string,
  { at: number; promise: Promise<PlaybackHistoryResponse> }
>();
let historyLastRequestAt = 0;

function throttledGetHistory(
  cursor: string | undefined,
  limit: number,
): Promise<PlaybackHistoryResponse> {
  const key = `${cursor ?? ""}|${limit}`;
  const now = Date.now();
  for (const [k, v] of historyInflight) {
    if (now - v.at >= HISTORY_CACHE_TTL_MS) historyInflight.delete(k);
  }
  const entry = historyInflight.get(key);
  if (entry && now - entry.at < HISTORY_CACHE_TTL_MS) return entry.promise;

  const startedAt = Date.now();
  const promise = (async () => {
    const gap = historyLastRequestAt + HISTORY_MIN_GAP_MS - Date.now();
    if (gap > 0) await new Promise((resolve) => setTimeout(resolve, gap));
    try {
      const params = new URLSearchParams({ limit: String(limit) });
      if (cursor) params.set("cursor", cursor);
      historyLastRequestAt = Date.now();
      return await request<PlaybackHistoryResponse>(`/v1/me/history?${params}`);
    } catch (cause) {
      const stale = historyInflight.get(key);
      if (stale?.at === startedAt) historyInflight.delete(key);
      throw cause;
    }
  })();
  promise.then(
    () => {},
    () => {},
  );
  historyInflight.set(key, { at: startedAt, promise });
  return promise;
}

export const api = {
  async login(email: string, password: string): Promise<AuthTokens> {
    const result = await withAuthProof("login", email, (proof) =>
      request<AuthTokens>(
        "/v1/auth/login",
        authInit(proof, { email, password, ...authBody(proof) }),
        false,
      ),
    );
    setAuthSession(result);
    return result;
  },

  async register(
    email: string,
    password: string,
    username: string,
    displayName: string,
  ): Promise<AuthTokens> {
    const result = await withAuthProof("register", email, (proof) =>
      request<AuthTokens>(
        "/v1/auth/register",
        authInit(proof, {
          email,
          password,
          username: username.trim().toLowerCase(),
          displayName: displayName.trim(),
          ...authBody(proof),
        }),
        false,
      ),
    );
    setAuthSession(result);
    return result;
  },

  // one-time links Neritium support emails (neritium://reset-password?id=<token>)
  getPasswordReset(
    token: string,
  ): Promise<{ maskedEmail: string; expiresAt: string }> {
    return request(
      `/v1/auth/password-reset/${encodeURIComponent(token)}`,
      undefined,
      false,
    );
  },

  completePasswordReset(
    token: string,
    password: string,
  ): Promise<{ success: true }> {
    return request(
      `/v1/auth/password-reset/${encodeURIComponent(token)}`,
      { method: "POST", body: JSON.stringify({ password }) },
      false,
    );
  },

  getMe(): Promise<AuthUser> {
    return request<AuthUser>("/v1/me");
  },

  updateProfile(data: UpdateProfileInput): Promise<PublicUser> {
    return request<PublicUser>("/v1/users/me", {
      method: "PATCH",
      body: JSON.stringify(data),
    });
  },

  getPreferences(): Promise<SyncedPreferencesDocument> {
    return request<SyncedPreferencesDocument>(
      "/v1/me/preferences",
      undefined,
      true,
      DEFAULT_TIMEOUT_MS,
      true,
    );
  },

  updatePreferences(
    preferences: Record<string, unknown>,
  ): Promise<{ updatedAt: string }> {
    return request<{ updatedAt: string }>(
      "/v1/me/preferences",
      { method: "PUT", body: JSON.stringify({ preferences }) },
      true,
      DEFAULT_TIMEOUT_MS,
      true,
    );
  },

  getUserProfile(idOrUsername: string): Promise<UserProfile> {
    return request<UserProfile>(`/v1/users/${encodeURIComponent(idOrUsername)}`);
  },

  searchUsers(query: string): Promise<UserProfile[]> {
    const params = new URLSearchParams({ q: query });
    return request<UserProfile[]>(`/v1/users/search?${params}`);
  },

  followUser(idOrUsername: string): Promise<void> {
    return request<void>(`/v1/users/${encodeURIComponent(idOrUsername)}/follow`, {
      method: "POST",
    });
  },

  unfollowUser(idOrUsername: string): Promise<void> {
    return request<void>(`/v1/users/${encodeURIComponent(idOrUsername)}/follow`, {
      method: "DELETE",
    });
  },

  getUserFollowers(idOrUsername: string): Promise<UserProfile[]> {
    return request<UserProfile[]>(`/v1/users/${encodeURIComponent(idOrUsername)}/followers`);
  },

  getUserFollowing(idOrUsername: string): Promise<UserProfile[]> {
    return request<UserProfile[]>(`/v1/users/${encodeURIComponent(idOrUsername)}/following`);
  },

  getUserPlaylists(idOrUsername: string): Promise<{ items: ApiUserPlaylist[] }> {
    return request<{ items: ApiUserPlaylist[] }>(`/v1/users/${encodeURIComponent(idOrUsername)}/playlists`);
  },

  getUserHistory(idOrUsername: string, cursor?: string, limit?: string): Promise<PlaybackHistoryResponse> {
    const params = new URLSearchParams();
    if (cursor) params.set("cursor", cursor);
    if (limit) params.set("limit", limit);
    return request<PlaybackHistoryResponse>(`/v1/users/${encodeURIComponent(idOrUsername)}/history?${params}`);
  },

  getArtistLeaderboard(artistId: string, period = "monthly", limit = 10): Promise<LeaderboardResponse> {
    const params = new URLSearchParams({ period, limit: String(limit) });
    return request<LeaderboardResponse>(`/v1/leaderboards/artist/${encodeURIComponent(artistId)}?${params}`);
  },

  getGlobalLeaderboard(period = "weekly", limit = 20): Promise<LeaderboardResponse> {
    const params = new URLSearchParams({ period, limit: String(limit) });
    return request<LeaderboardResponse>(`/v1/leaderboards/global?${params}`);
  },
  getAddonCatalog(): Promise<AddonCatalogResponse> {
    // Public route: never prompt a token refresh for catalog metadata.
    return request<AddonCatalogResponse>(
      "/v1/addons",
      undefined,
      false,
      DEFAULT_TIMEOUT_MS,
      true,
    );
  },

  search(q: string, type: SearchType = "all"): Promise<SearchResponse> {
    const params = new URLSearchParams({ q, type });
    return clientCatalog.search(q, type, () => request<SearchResponse>(`/v1/search?${params}`));
  },

  getTrack(id: string): Promise<ApiTrackDetails> {
    return clientCatalog.getTrack(id, () =>
      request<ApiTrackDetails>(`/v1/tracks/${encodeURIComponent(id)}`),
    );
  },

  getRadio(
    id: string,
    options?: {
      history?: string[];
      k?: number;
      drift_rate?: number;
      temperature?: number;
      wave_id?: string;
    },
  ): Promise<RadioResponse> {
    const history = new Set(options?.history ?? []);
    return clientCatalog
      .getRadio(id, options?.k, () => api.getServerRadio(id, options))
      .then((response) => ({ items: response.items.filter((item) => !history.has(item.id)) }));
  },

  getServerRadio(
    id: string,
    options?: {
      history?: string[];
      k?: number;
      drift_rate?: number;
      temperature?: number;
      wave_id?: string;
    },
  ): Promise<RadioResponse> {
    if (options?.history && options.history.length > 0) {
      return request<RadioResponse>(
        `/v1/tracks/${encodeURIComponent(id)}/radio`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(options),
        },
      );
    }
    const params = new URLSearchParams();
    if (options?.k) params.set("k", String(options.k));
    if (options?.drift_rate) params.set("drift_rate", String(options.drift_rate));
    if (options?.temperature) params.set("temperature", String(options.temperature));
    if (options?.wave_id) params.set("wave_id", options.wave_id);
    const qs = params.toString();
    return request<RadioResponse>(
      `/v1/tracks/${encodeURIComponent(id)}/radio${qs ? `?${qs}` : ""}`,
    );
  },

  getAlbum(id: string): Promise<ApiAlbumDetails> {
    return clientCatalog.getAlbum(id, () =>
      request<ApiAlbumDetails>(`/v1/albums/${encodeURIComponent(id)}`),
    );
  },

  getArtistImage(id: string): Promise<string | undefined> {
    return clientCatalog.getArtistImage(id);
  },

  getArtist(id: string): Promise<ApiArtistDetails> {
    return clientCatalog.getArtist(id, () =>
      request<ApiArtistDetails>(`/v1/artists/${encodeURIComponent(id)}`),
    );
  },

  getPlaylist(id: string): Promise<ApiCatalogPlaylistDetails> {
    return clientCatalog.getPlaylist(id, () =>
      request<ApiCatalogPlaylistDetails>(`/v1/playlists/${encodeURIComponent(id)}`),
    );
  },

  listLikedTracks(limit = 100, cursor?: string): Promise<ApiLikedTracksPage> {
    const params = new URLSearchParams({ limit: String(limit) });
    if (cursor) params.set("cursor", cursor);
    return request<ApiLikedTracksPage>(`/v1/me/library/tracks?${params}`);
  },

  async likeTrack(id: string): Promise<void> {
    const track = await clientCatalog.resolveSnapshot(id);
    return request<void>(
      `/v1/me/library/tracks/${encodeURIComponent(id)}`,
      { method: "PUT", ...(track ? { body: JSON.stringify({ track, trackSnapshot: track }) } : {}) },
    );
  },

  unlikeTrack(id: string): Promise<void> {
    return request<void>(
      `/v1/me/library/tracks/${encodeURIComponent(id)}`,
      { method: "DELETE" },
    );
  },

  listSavedCollections(
    type: "albums" | "artists" | "playlists",
  ): Promise<{ items: unknown[] }> {
    return request<{ items: unknown[] }>(`/v1/me/library/${type}`);
  },

  // the catalog lives on the client now, so the server can't look a collection up by
  // id any more: send what we know (name / title, cover) or the library shows a blank tile
  saveCollection(
    type: "albums" | "artists" | "playlists",
    id: string,
    snapshot?: Record<string, unknown>,
  ): Promise<void> {
    return request<void>(
      `/v1/me/library/${type}/${encodeURIComponent(id)}`,
      { method: "PUT", ...(snapshot ? { body: JSON.stringify({ snapshot }) } : {}) },
    );
  },

  removeCollection(type: "albums" | "artists" | "playlists", id: string): Promise<void> {
    return request<void>(
      `/v1/me/library/${type}/${encodeURIComponent(id)}`,
      { method: "DELETE" },
    );
  },

  listPlaylists(): Promise<{ items: ApiUserPlaylist[] }> {
    return request<{ items: ApiUserPlaylist[] }>("/v1/me/playlists");
  },

  getUserPlaylist(
    id: string,
  ): Promise<{ playlist: ApiUserPlaylist; items: ApiUserPlaylistItem[] }> {
    return request<{
      playlist: ApiUserPlaylist;
      items: ApiUserPlaylistItem[];
    }>(`/v1/me/playlists/${encodeURIComponent(id)}`);
  },

  createPlaylist(input: {
    title: string;
    description?: string;
    isPublic?: boolean;
  }): Promise<ApiUserPlaylist> {
    return request<ApiUserPlaylist>("/v1/me/playlists", {
      method: "POST",
      body: JSON.stringify(input),
    });
  },

  updatePlaylist(
    id: string,
    input: { title?: string; description?: string | null; isPublic?: boolean },
  ): Promise<ApiUserPlaylist> {
    return request<ApiUserPlaylist>(
      `/v1/me/playlists/${encodeURIComponent(id)}`,
      { method: "PATCH", body: JSON.stringify(input) },
    );
  },

  deletePlaylist(id: string): Promise<void> {
    return request<void>(`/v1/me/playlists/${encodeURIComponent(id)}`, {
      method: "DELETE",
    });
  },

  async addPlaylistTrack(
    playlistId: string,
    trackId: string,
    snapshot?: ApiTrackBase,
  ): Promise<ApiUserPlaylistItem> {
    const track = snapshot ?? (await clientCatalog.resolveSnapshot(trackId));
    return request<ApiUserPlaylistItem>(
      `/v1/me/playlists/${encodeURIComponent(playlistId)}/tracks/${encodeURIComponent(trackId)}`,
      { method: "POST", ...(track ? { body: JSON.stringify({ track, trackSnapshot: track }) } : {}) },
    );
  },

  addPlaylistTrackSnapshots(
    playlistId: string,
    tracks: ApiTrackBase[],
  ): Promise<{ items: ApiUserPlaylistItem[]; added: number; rejected: number }> {
    return request<{ items: ApiUserPlaylistItem[]; added: number; rejected: number }>(
      `/v1/me/playlists/${encodeURIComponent(playlistId)}/tracks`,
      { method: "POST", body: JSON.stringify({ tracks }) },
      true,
      60_000,
    );
  },

  removePlaylistItem(playlistId: string, itemId: string): Promise<void> {
    return request<void>(
      `/v1/me/playlists/${encodeURIComponent(playlistId)}/items/${encodeURIComponent(itemId)}`,
      { method: "DELETE" },
    );
  },

  movePlaylistItem(
    playlistId: string,
    itemId: string,
    beforeItemId: string | null,
    revision: number,
  ): Promise<{ playlist: ApiUserPlaylist; items: ApiUserPlaylistItem[] }> {
    return request<{
      playlist: ApiUserPlaylist;
      items: ApiUserPlaylistItem[];
    }>(
      `/v1/me/playlists/${encodeURIComponent(playlistId)}/items/${encodeURIComponent(itemId)}/move`,
      {
        method: "POST",
        body: JSON.stringify({ beforeItemId, revision }),
      },
    );
  },

  getPlaylistImport(
    importId: string,
  ): Promise<ImportJob> {
    const job = getLocalImportHandler().getJob(importId);
    return job ? Promise.resolve(job) : Promise.reject(new ApiError(404, "Import was not found."));
  },

  getPlaylistImportReview(
    importId: string,
  ): Promise<{ items: ImportReview[] }> {
    return Promise.resolve({ items: getLocalImportHandler().getReview(importId) });
  },

  decidePlaylistImportReview(
    importId: string,
    decisions: ImportReviewDecision[],
    tracks?: Track[],
    title?: string,
    description?: string,
  ): Promise<{ approved: string[]; denied: string[]; finalized?: boolean }> {
    return getLocalImportHandler()
      .finalize(importId, tracks ?? [], title, description)
      .then(({ finalized }) => ({
        approved: decisions.filter((d) => d.decision === "approve").map((d) => d.reviewId),
        denied: decisions.filter((d) => d.decision === "deny").map((d) => d.reviewId),
        finalized,
      }));
  },

  skipPlaylistImportReview(
    importId: string,
    tracks?: Track[],
    title?: string,
    description?: string,
  ): Promise<{ denied: "all"; finalized: boolean }> {
    return getLocalImportHandler()
      .finalize(importId, tracks ?? [], title, description)
      .then(({ finalized }) => ({ denied: "all" as const, finalized }));
  },

  /**
   * Signed playback session for a track (server-selected transport and codec).
   * The backend route may be absent on partial deployments; callers fall back
   * to the client-side Innertube resolvers when this rejects.
   */
  createPlaybackSession(
    id: string,
    preferredCodec?: "opus" | "aac",
    signal?: AbortSignal,
    transport?: "proxy" | "direct_innertube",
    quality?: AudioQuality,
    integrity?: { poToken?: string; visitorData?: string },
  ): Promise<PlaybackSession> {
    return request<PlaybackSession>(
      `/v1/tracks/${encodeURIComponent(id)}/playback`,
      {
        method: "POST",
        signal,
        body: JSON.stringify({
          ...(transport ? { transport } : {}),
          ...(preferredCodec ? { preferredCodec } : {}),
          // "high" is the historical default and stays implicit; other tiers ask
          // the server for a specific master (lossless = FLAC/ALAC).
          ...(quality && quality !== "high" ? { quality } : {}),
          // A PO token proves the request came from a real client; the desktop
          // app mints one per track and the browser does the same through the
          // API's integrity relays.
          ...(integrity?.poToken ? { poToken: integrity.poToken } : {}),
          ...(integrity?.visitorData ? { visitorData: integrity.visitorData } : {}),
        }),
      },
    );
  },

  /**
   * Executes a signed direct_innertube plan returned by `createPlaybackSession`
   * from the client. The signed plan is posted to Innertube verbatim; the
   * resulting media URL is played directly (never proxied through Neritium).
   */
  executePlaybackEndpoint(
    plan: InnertubePlan,
    signal?: AbortSignal,
  ): Promise<ExecutedInnertubeStream> {
    return executeInnertubePlan(plan, signal);
  },

  async *streamLyrics(
    id: string,
    signal?: AbortSignal,
    hint?: { title: string; artist: string; durationMs?: number },
  ): AsyncGenerator<LyricsStreamEvent> {
    const hintParams =
      hint?.title.trim() && hint.artist.trim()
        ? new URLSearchParams({
            title: hint.title.trim(),
            artist: hint.artist.trim(),
            ...(hint.durationMs && hint.durationMs > 0 ? { durationMs: String(Math.round(hint.durationMs)) } : {}),
          }).toString()
        : "";
    const path = `/v1/tracks/${encodeURIComponent(id)}/lyrics${hintParams ? `?${hintParams}` : ""}`;
    const accessToken = await getValidAccessToken();
    const requestId =
      typeof crypto !== "undefined" && crypto.randomUUID
        ? crypto.randomUUID()
        : `req_${Date.now()}_${Math.random().toString(36).slice(2, 9)}`;

    const correlationHeaders: Record<string, string> = {
      "x-request-id": requestId,
      "x-client-version": CLIENT_VERSION,
      "x-platform": getPlatform(),
      "x-session-id": id,
    };

    let res: Response;
    try {
      res = await fetch(
        `${getApiBaseUrl()}${path}`,
        {
          signal,
          headers: {
            ...(accessToken ? { Authorization: `Bearer ${accessToken}` } : {}),
            ...correlationHeaders,
          },
        },
      );
    } catch (fetchErr: any) {
      if (signal?.aborted || fetchErr?.name === "AbortError") {
        throw fetchErr;
      }
      throw fetchErr;
    }

    const lyricsDateHeader = res.headers?.get?.("date");
    if (lyricsDateHeader) {
      syncServerTime(lyricsDateHeader);
    }

    if (!res.ok || !res.body) {
      const respReqId = res.headers?.get?.("x-request-id") || requestId;
      // A backend that leaves lyrics to the client (the self-hosted Worker
      // answers CLIENT_ONLY) must not leave the player lyric-less: fall back to
      // a public provider the browser can reach directly.
      if (res.status === 404) {
        yield* streamLrclibLyrics(id, hint, signal);
        return;
      }
      throw new ApiError(res.status, res.statusText, undefined, respReqId);
    }

    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";

    const flushEvent = (): LyricsStreamEvent | null => {
      const sep = buffer.indexOf("\n\n");
      if (sep === -1) return null;
      const rawEvent = buffer.slice(0, sep);
      buffer = buffer.slice(sep + 2);

      const dataLines: string[] = [];
      for (const line of rawEvent.split("\n")) {
        if (line.startsWith("data:")) {
          dataLines.push(line.slice(5).trim());
        }
      }

      if (dataLines.length === 0) return null;
      try {
        return JSON.parse(dataLines.join("\n")) as LyricsStreamEvent;
      } catch {
        return null;
      }
    };

    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });

        let event = flushEvent();
        while (event) {
          yield event;
          event = flushEvent();
        }
      }

      buffer += decoder.decode();
      let event = flushEvent();
      while (event) {
        yield event;
        event = flushEvent();
      }
    } finally {
      reader.releaseLock();
    }
  },


  recordPlaybackEvent(payload: RecordPlaybackEventRequest): Promise<void> {
    return request<void>("/v1/me/playback/events", {
      method: "POST",
      body: JSON.stringify(payload),
    });
  },

  getHistory(cursor?: string, limit = 30): Promise<PlaybackHistoryResponse> {
    return throttledGetHistory(cursor, limit);
  },

  getPopularTracks(
    window: PopularTimeWindow = "7d",
    limit = 50,
  ): Promise<PopularTracksResponse> {
    const params = new URLSearchParams({ window, limit: String(limit) });
    return request<PopularTracksResponse>(`/v1/explore/popular?${params}`);
  },

  getDailyMixes(): Promise<DailyMixesResponse> {
    return request<DailyMixesResponse>("/v1/me/recommendations/daily-mixes");
  },

  // ---- Discord cloud presence -------------------------------------------------
  // Mobile apps cannot reach Discord's local RPC (it only exists on the desktop
  // client), so linked accounts report playback here and the backend keeps the
  // presence through the Discord Social SDK. Contract: @/shared/contracts/discord.

  getDiscordCloudStatus(): Promise<DiscordCloudStatus> {
    return request<DiscordCloudStatus>("/v1/me/discord");
  },

  startDiscordLink(): Promise<DiscordLinkSession> {
    return request<DiscordLinkSession>("/v1/me/discord/link", { method: "POST" });
  },

  getDiscordLinkStatus(id: string): Promise<DiscordLinkStatus> {
    return request<DiscordLinkStatus>(`/v1/me/discord/link/${encodeURIComponent(id)}`);
  },

  unlinkDiscord(): Promise<void> {
    return request<void>("/v1/me/discord", { method: "DELETE" });
  },

  sendDiscordPresence(notification: DiscordPresenceNotification): Promise<void> {
    return request<void>("/v1/me/discord/presence", {
      method: "POST",
      body: JSON.stringify(notification),
    });
  },
};
