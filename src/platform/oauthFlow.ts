import {
  GOOGLE_OAUTH_CLIENT_ID,
  GOOGLE_OAUTH_CLIENT_SECRET,
  OAUTH_LOOPBACK_PORTS,
  SPOTIFY_CLIENT_ID,
} from "@/shared/config/oauthClients";

/**
 * OAuth connect flow shared by the Android and iOS hosts.
 *
 * The renderer orchestrates the whole Authorization Code + PKCE flow and only
 * needs two primitives from the host: open the system browser, and catch the
 * one-shot loopback redirect (`http://127.0.0.1:<port>/callback`). The token
 * exchange runs in the webview itself — both providers' token endpoints are
 * CORS-enabled — so tokens never touch the native side and live in
 * `sessionStorage` exactly like the desktop flow (electron/google-oauth.ts,
 * electron/spotify-oauth.ts).
 */

export interface OAuthTokenResult {
  accessToken: string;
  refreshToken: string;
  /** Epoch ms. */
  expiresAt: number;
  scope: string;
}

export interface NativeOAuthPort {
  /** Opens the system browser. */
  openExternal(url: string): void;
  /**
   * Starts the one-shot loopback listener and resolves with the callback
   * query string (`code=…&state=…`) or rejects on timeout/error. The result
   * arrives through the `oauthCallback` native event.
   */
  awaitCallback(requestId: string, port: number, path: string, timeoutMs: number): Promise<string>;
  /** Abandons a pending callback (timed out / cancelled). */
  cancel(requestId: string): void;
}

export interface OAuthProviderConfig {
  id: "google" | "spotify";
  authorizeUrl: string;
  tokenUrl: string;
  clientId: string;
  clientSecret?: string;
  scopes: string;
  redirectPort: number;
  redirectPath: string;
  extraAuthorizeParams?: Record<string, string>;
}

export const GOOGLE_OAUTH_CONFIG: OAuthProviderConfig = {
  id: "google",
  authorizeUrl: "https://accounts.google.com/o/oauth2/v2/auth",
  tokenUrl: "https://oauth2.googleapis.com/token",
  clientId: GOOGLE_OAUTH_CLIENT_ID,
  clientSecret: GOOGLE_OAUTH_CLIENT_SECRET || undefined,
  scopes: [
    "openid",
    "email",
    "profile",
    // Read-only: importing playlists/liked videos and account-bound playback
    // (viewing) are both covered by youtube.readonly — the "manage" scope is
    // never requested, so the consent screen only says "View your YouTube
    // account" and verification is a much lighter review.
    "https://www.googleapis.com/auth/youtube.readonly",
  ].join(" "),
  redirectPort: OAUTH_LOOPBACK_PORTS.google,
  redirectPath: "/callback",
  extraAuthorizeParams: {
    // Offline access so the session survives restarts; consent every time so
    // Google keeps handing out a refresh token on reconnects.
    access_type: "offline",
    prompt: "consent",
  },
};

export const SPOTIFY_OAUTH_CONFIG: OAuthProviderConfig = {
  id: "spotify",
  authorizeUrl: "https://accounts.spotify.com/authorize",
  tokenUrl: "https://accounts.spotify.com/api/token",
  clientId: SPOTIFY_CLIENT_ID,
  scopes: ["playlist-read-private", "playlist-read-collaborative", "user-library-read"].join(" "),
  redirectPort: OAUTH_LOOPBACK_PORTS.spotify,
  redirectPath: "/callback",
};

const AUTH_TIMEOUT_MS = 5 * 60 * 1000;

function base64Url(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

async function sha256Base64Url(input: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(input));
  return base64Url(new Uint8Array(digest));
}

function randomState(): string {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  return base64Url(bytes);
}

interface TokenResponse {
  access_token?: string;
  refresh_token?: string;
  expires_in?: number;
  scope?: string;
  error?: string;
  error_description?: string;
}

async function postToken(
  config: OAuthProviderConfig,
  params: Record<string, string>,
  fetchImpl: typeof fetch,
): Promise<OAuthTokenResult> {
  const body = new URLSearchParams(params);
  body.set("client_id", config.clientId);
  if (config.clientSecret) body.set("client_secret", config.clientSecret);

  const response = await fetchImpl(config.tokenUrl, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: body.toString(),
  });
  const payload = (await response.json().catch(() => ({}))) as TokenResponse;
  if (!response.ok || !payload.access_token) {
    throw new Error(
      payload.error_description ||
        payload.error ||
        `${config.id} token exchange failed (${response.status})`,
    );
  }
  return {
    accessToken: payload.access_token,
    refreshToken: payload.refresh_token ?? "",
    expiresAt: Date.now() + (payload.expires_in ?? 3600) * 1000,
    scope: payload.scope ?? config.scopes,
  };
}

/**
 * Full connect flow: open the system browser, catch the loopback callback,
 * exchange the code. Mirrors `connectSpotifyAccount` / `connectGoogleAccount`
 * in the Electron main process.
 */
export async function runOAuthFlow(
  config: OAuthProviderConfig,
  port: NativeOAuthPort,
  fetchImpl: typeof fetch = fetch,
): Promise<OAuthTokenResult> {
  if (!config.clientId) {
    throw new Error(
      config.id === "google"
        ? "Google sign-in is not configured: set GOOGLE_OAUTH_CLIENT_ID first."
        : "Spotify sign-in is not configured.",
    );
  }

  const bytes = new Uint8Array(64);
  crypto.getRandomValues(bytes);
  const verifier = base64Url(bytes);
  const challenge = await sha256Base64Url(verifier);
  const state = randomState();
  const redirectUri = `http://127.0.0.1:${config.redirectPort}${config.redirectPath}`;

  const authorizeUrl = new URL(config.authorizeUrl);
  authorizeUrl.searchParams.set("client_id", config.clientId);
  authorizeUrl.searchParams.set("response_type", "code");
  authorizeUrl.searchParams.set("redirect_uri", redirectUri);
  authorizeUrl.searchParams.set("code_challenge_method", "S256");
  authorizeUrl.searchParams.set("code_challenge", challenge);
  authorizeUrl.searchParams.set("scope", config.scopes);
  authorizeUrl.searchParams.set("state", state);
  for (const [key, value] of Object.entries(config.extraAuthorizeParams ?? {})) {
    authorizeUrl.searchParams.set(key, value);
  }

  const requestId = randomState();
  const callback = port.awaitCallback(requestId, config.redirectPort, config.redirectPath, AUTH_TIMEOUT_MS);
  port.openExternal(authorizeUrl.toString());

  let query: string;
  try {
    query = await callback;
  } catch (error) {
    port.cancel(requestId);
    throw error;
  }

  const params = new URLSearchParams(query);
  const error = params.get("error");
  if (error) throw new Error(`${config.id} authorization failed: ${error}`);
  if (params.get("state") !== state) {
    throw new Error(`${config.id} authorization returned an unexpected state.`);
  }
  const code = params.get("code");
  if (!code) throw new Error(`${config.id} returned no authorization code.`);

  return postToken(
    config,
    {
      grant_type: "authorization_code",
      code,
      redirect_uri: redirectUri,
      code_verifier: verifier,
    },
    fetchImpl,
  );
}

/** Exchanges a refresh token for a new access token. */
export async function refreshOAuthTokens(
  config: OAuthProviderConfig,
  refreshToken: string,
  fetchImpl: typeof fetch = fetch,
): Promise<OAuthTokenResult> {
  return postToken(
    config,
    { grant_type: "refresh_token", refresh_token: refreshToken },
    fetchImpl,
  );
}
