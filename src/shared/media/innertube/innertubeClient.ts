import { getClientVisitorData, resetClientVisitorData } from "@/shared/api/visitorSession";
import { platformFetch } from "@/platform/http";
import { getAccountAccessToken } from "./ytmusic/accountAuth";

export type InnertubeEndpoint = "search" | "browse" | "next" | "player";

export interface InnertubeProfile {
  clientName: string;
  clientVersion: string;
  clientIdHeader: string;
  origin: string;
  userAgent?: string;
  includeUserAgentInContext?: boolean;
  extraContext?: Record<string, string | number>;
}

const WEB_REMIX_USER_AGENT =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

export const WEB_REMIX_PROFILE: InnertubeProfile = {
  clientName: "WEB_REMIX",
  clientVersion: "1.20261117.06.00",
  clientIdHeader: "67",
  origin: "https://music.youtube.com",
  // Without this the request leaves Electron with its `Electron/...` user
  // agent, which YouTube treats as an automated client and answers with 403.
  // The main process turns the x-liner-user-agent header into the real one.
  userAgent: WEB_REMIX_USER_AGENT,
};

export const USER_AGENT_HEADER_OVERRIDE = "x-liner-user-agent";

/**
 * YouTube's anti-automation layer counts requests, not just sessions. The home
 * feed asks for a dozen catalogue rows at once, so a client that fires them in
 * parallel gets a 403 interstitial and then a visitor-session storm. Catalogue
 * requests are therefore serialized a short gap apart; player requests skip the
 * queue so starting a track is never stuck behind the home feed.
 */
const REQUEST_SPACING_MS = import.meta.env.MODE === "test" ? 0 : 250;
const RESPONSE_CACHE_TTL_MS = 60_000;
const RESPONSE_CACHE_LIMIT = 100;
const RESPONSE_CACHE_ENABLED = import.meta.env.MODE !== "test";
const RATE_LIMIT_COOLDOWN_MS = import.meta.env.MODE === "test" ? 0 : 60_000;
const CACHEABLE_ENDPOINTS: ReadonlySet<InnertubeEndpoint> = new Set(["search", "browse", "next"]);

let requestQueue: Promise<void> = Promise.resolve();
let lastRequestStartedAt = 0;
let catalogBlockedUntil = 0;
const responseCache = new Map<string, { expiresAt: number; payload: unknown }>();

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function scheduleRequest<T>(task: () => Promise<T>): Promise<T> {
  const run = requestQueue.then(async () => {
    const wait = lastRequestStartedAt + REQUEST_SPACING_MS - Date.now();
    if (wait > 0) await sleep(wait);
    lastRequestStartedAt = Date.now();
    return task();
  });
  requestQueue = run.then(
    () => undefined,
    () => undefined,
  );
  return run;
}

function cacheKey(
  endpoint: InnertubeEndpoint,
  profile: InnertubeProfile,
  body: Record<string, unknown>,
): string {
  return `${endpoint}:${profile.clientName}:${JSON.stringify(body)}`;
}

function throwIfAborted(signal?: AbortSignal): void {
  if (signal?.aborted) throw signal.reason ?? new DOMException("Aborted", "AbortError");
}

export class InnertubeError extends Error {
  constructor(
    message: string,
    public readonly status: number,
  ) {
    super(message);
    this.name = "InnertubeError";
  }
}

export interface InnertubeRequestOptions {
  profile?: InnertubeProfile;
  signal?: AbortSignal;
}

function buildClientContext(profile: InnertubeProfile, visitorData: string): Record<string, unknown> {
  return {
    clientName: profile.clientName,
    clientVersion: profile.clientVersion,
    hl: "en",
    gl: "US",
    ...(visitorData ? { visitorData } : {}),
    ...(profile.includeUserAgentInContext && profile.userAgent ? { userAgent: profile.userAgent } : {}),
    ...profile.extraContext,
  };
}

function buildHeaders(
  profile: InnertubeProfile,
  visitorData: string,
  accountToken: string | null = null,
): Record<string, string> {
  return {
    "content-type": "application/json",
    accept: "application/json",
    "x-youtube-client-name": profile.clientIdHeader,
    "x-youtube-client-version": profile.clientVersion,
    "x-origin": profile.origin,
    ...(visitorData ? { "x-goog-visitor-id": visitorData } : {}),
    ...(profile.userAgent ? { [USER_AGENT_HEADER_OVERRIDE]: profile.userAgent } : {}),
    // A connected Google account makes the request carry the user's own
    // session, so imported playlists pointing at private/unlisted videos and
    // age- or region-gated tracks resolve instead of failing playability.
    ...(accountToken ? { authorization: `Bearer ${accountToken}`, "x-goog-authuser": "0" } : {}),
  };
}

function sendRequest(
  url: string,
  payload: Record<string, unknown>,
  profile: InnertubeProfile,
  visitorData: string,
  accountToken: string | null,
  signal?: AbortSignal,
): Promise<Response> {
  return platformFetch(url, {
    method: "POST",
    headers: buildHeaders(profile, visitorData, accountToken),
    body: JSON.stringify(payload),
    signal,
  });
}

function buildPayload(
  body: Record<string, unknown>,
  profile: InnertubeProfile,
  visitorData: string,
): Record<string, unknown> {
  return {
    ...body,
    context: {
      client: buildClientContext(profile, visitorData),
      user: { lockedSafetyMode: false },
    },
  };
}

/**
 * True when a `next` response still carries its queue. The soft-throttle
 * shape keeps the shell (watchNextTabbedResultsRenderer) but its
 * musicQueueRenderer.content comes back null.
 */
function nextResponseHasQueue(payload: unknown): boolean {
  try {
    const json = JSON.stringify(payload);
    return json.includes("playlistPanelVideoRenderer") || json.includes("musicResponsiveListItemRenderer");
  } catch {
    return true;
  }
}

/** A short human-readable reason from an error body, for the log line. */
function failureDetailFromText(raw: string): string {
  const text = raw.slice(0, 300);
  if (!text) return "";
  try {
    const parsed = JSON.parse(text) as { error?: { message?: string; status?: string } };
    const message = parsed.error?.message?.trim()
      ? parsed.error.message
      : parsed.error?.status?.trim() ?? "";
    if (message) return ` (${message.slice(0, 160)})`;
  } catch {
    // not JSON: fall through to the raw slice
  }
  return ` (${text.replace(/\s+/g, " ").slice(0, 120)})`;
}

async function failureDetail(response: Response): Promise<string> {
  try {
    return failureDetailFromText(await response.text());
  } catch {
    return "";
  }
}

/** A 403 asking for a fresh visitor session, not a rate-limit block. */
function isBotCheckResponse(text: string): boolean {
  return /LOGIN_REQUIRED|Sign in to confirm|confirm you(?:'|’)?re not a bot/i.test(text);
}

/** Google's interstitial for automated traffic; retrying it only prolongs it. */
function looksLikeRateLimit(text: string): boolean {
  return /<title>Sorry\.\.\.<\/title>|unusual traffic|automated queries/i.test(text);
}

export async function postInnertube(
  endpoint: InnertubeEndpoint,
  body: Record<string, unknown>,
  options: InnertubeRequestOptions = {},
): Promise<unknown> {
  const profile = options.profile ?? WEB_REMIX_PROFILE;
  const url = `${profile.origin}/youtubei/v1/${endpoint}?prettyPrint=false`;
  const cacheable = RESPONSE_CACHE_ENABLED && CACHEABLE_ENDPOINTS.has(endpoint);
  const key = cacheable ? cacheKey(endpoint, profile, body) : "";

  const cachedResponse = (): unknown | undefined => {
    if (!cacheable) return undefined;
    const cached = responseCache.get(key);
    if (cached && cached.expiresAt > Date.now()) return cached.payload;
    if (cached) responseCache.delete(key);
    return undefined;
  };

  const alreadyCached = cachedResponse();
  if (alreadyCached !== undefined) return alreadyCached;

  const execute = async (): Promise<unknown> => {
    throwIfAborted(options.signal);
    if (endpoint !== "player" && Date.now() < catalogBlockedUntil) {
      throw new InnertubeError(
        "YouTube Music is temporarily blocking automated requests. Try again in a minute.",
        429,
      );
    }
    // A duplicate may have completed while this request waited in the queue.
    const queuedCache = cachedResponse();
    if (queuedCache !== undefined) return queuedCache;

    let visitorData = await getClientVisitorData().catch(() => "");
    // Only the player request needs the account: catalog/radio endpoints are
    // anonymous and a session token there only adds ways to be refused.
    const accountToken = endpoint === "player" ? getAccountAccessToken() : null;

    let response: Response;
    try {
      response = await sendRequest(
        url,
        buildPayload(body, profile, visitorData),
        profile,
        visitorData,
        accountToken,
        options.signal,
      );
      // A revoked or rotated session must not take playback down with it: retry
      // the same request anonymously while the account service refreshes the
      // token in the background.
      if (accountToken && (response.status === 401 || response.status === 403)) {
        await response.body?.cancel().catch(() => undefined);
        response = await sendRequest(
          url,
          buildPayload(body, profile, visitorData),
          profile,
          visitorData,
          null,
          options.signal,
        );
      }
      if (response.status === 403) {
        const text = await response.text().catch(() => "");
        // 403 with a bot-check body means the visitor session is no longer
        // trusted: re-attest once. A 403 interstitial is instead a rate limit,
        // and resetting the session and retrying makes that block last longer.
        if (isBotCheckResponse(text)) {
          resetClientVisitorData();
          visitorData = await getClientVisitorData().catch(() => "");
          response = await sendRequest(
            url,
            buildPayload(body, profile, visitorData),
            profile,
            visitorData,
            null,
            options.signal,
          );
        } else if (looksLikeRateLimit(text)) {
          catalogBlockedUntil = Date.now() + RATE_LIMIT_COOLDOWN_MS;
          throw new InnertubeError(
            "YouTube Music is temporarily blocking automated requests. Try again in a minute.",
            429,
          );
        } else {
          throw new InnertubeError(
            `YouTube Music ${endpoint} failed with HTTP 403.${failureDetailFromText(text)}`,
            403,
          );
        }
      }
    } catch (error) {
      if (options.signal?.aborted) throw error;
      if (error instanceof InnertubeError) throw error;
      throw new InnertubeError("YouTube Music is unreachable.", 0);
    }

    if (!response.ok) {
      const detail = await failureDetail(response);
      throw new InnertubeError(
        `YouTube Music ${endpoint} failed with HTTP ${response.status}.${detail}`,
        response.status,
      );
    }

    let payload: unknown;
    try {
      payload = (await response.json()) as unknown;
    } catch {
      throw new InnertubeError(`YouTube Music ${endpoint} returned invalid JSON.`, 502);
    }

    // YouTube's soft throttle answers HTTP 200 with a queue that is null/empty.
    // Caching that would serve the poisoned response for the full TTL and
    // starve the radio; only cache responses that actually carry queue items.
    if (cacheable && !(endpoint === "next" && !nextResponseHasQueue(payload))) {
      if (responseCache.size >= RESPONSE_CACHE_LIMIT) {
        const oldest = responseCache.keys().next().value;
        if (oldest) responseCache.delete(oldest);
      }
      responseCache.set(key, { expiresAt: Date.now() + RESPONSE_CACHE_TTL_MS, payload });
    }
    return payload;
  };

  // Playback must not wait behind the home feed's catalogue burst.
  return endpoint === "player" ? execute() : scheduleRequest(execute);
}
