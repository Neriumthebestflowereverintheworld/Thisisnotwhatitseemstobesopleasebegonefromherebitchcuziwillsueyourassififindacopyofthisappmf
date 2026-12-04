import { createServer, type Server } from "node:http";
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import {
  GOOGLE_OAUTH_CLIENT_ID,
  GOOGLE_OAUTH_CLIENT_SECRET,
  OAUTH_LOOPBACK_PORTS,
} from "../src/shared/config/oauthClients";

/**
 * Google account connect (desktop only).
 *
 * Authorization Code + PKCE against the user's own Google account, on a fixed
 * loopback redirect like the Spotify flow (`electron/spotify-oauth.ts`). The
 * scopes are read-only: the YouTube account playlists and liked videos for
 * import, plus identity so the app can show who is connected. Nothing on the
 * account is changed.
 *
 * Google requires an exact redirect-URI match on the OAuth client. Register a
 * "Desktop app" OAuth client in Google Cloud Console (APIs: YouTube Data API
 * v3) and this redirect:
 *
 *   http://127.0.0.1:43822/callback
 *
 * Then provide the client credentials through GOOGLE_OAUTH_CLIENT_ID and
 * GOOGLE_OAUTH_CLIENT_SECRET (env, or the constants below). Google treats a
 * desktop-app client secret as non-confidential — it ships with the app, and
 * PKCE is what protects the code exchange.
 */

export const GOOGLE_REDIRECT_URI = `http://127.0.0.1:${OAUTH_LOOPBACK_PORTS.google}/callback`;
const CALLBACK_PORT = OAUTH_LOOPBACK_PORTS.google;
const CALLBACK_PATH = "/callback";

function googleClientId(): string {
  return GOOGLE_OAUTH_CLIENT_ID;
}

function googleClientSecret(): string {
  return GOOGLE_OAUTH_CLIENT_SECRET;
}

/**
 * Read-only imports (playlists, liked videos) and account-bound playability
 * (age-restricted / region-locked tracks) — viewing is covered by
 * youtube.readonly, so the consent screen only asks to "View your YouTube
 * account" — plus identity for the connected-account display. The "manage"
 * scope is never requested.
 */
const SCOPES = [
  "openid",
  "email",
  "profile",
  "https://www.googleapis.com/auth/youtube.readonly",
].join(" ");

const AUTHORIZE_URL = "https://accounts.google.com/o/oauth2/v2/auth";
const TOKEN_URL = "https://oauth2.googleapis.com/token";
const AUTH_TIMEOUT_MS = 5 * 60 * 1000;

export interface GoogleTokens {
  accessToken: string;
  refreshToken: string;
  /** Epoch ms. */
  expiresAt: number;
  scope: string;
}

interface TokenResponse {
  access_token?: string;
  refresh_token?: string;
  expires_in?: number;
  scope?: string;
  error?: string;
  error_description?: string;
}

let activeServer: Server | null = null;

function base64Url(buffer: Buffer): string {
  return buffer.toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function createPkcePair(): { verifier: string; challenge: string } {
  const verifier = base64Url(randomBytes(64));
  const challenge = base64Url(createHash("sha256").update(verifier).digest());
  return { verifier, challenge };
}

function safeEqual(a: string, b: string): boolean {
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  if (left.length !== right.length) return false;
  return timingSafeEqual(left, right);
}

function callbackPage(message: string): string {
  return (
    `<!doctype html><meta charset="utf-8"><title>Neritium</title>` +
    `<body style="font:16px system-ui;padding:32px;background:#101014;color:#f4f3f8">` +
    `<p>${message}</p></body>`
  );
}

function tokenBody(params: Record<string, string>): URLSearchParams {
  const body = new URLSearchParams(params);
  const secret = googleClientSecret();
  if (secret) body.set("client_secret", secret);
  return body;
}

async function exchangeCode(
  code: string,
  verifier: string,
  fetchImpl: typeof fetch,
): Promise<GoogleTokens> {
  const body = tokenBody({
    grant_type: "authorization_code",
    code,
    redirect_uri: GOOGLE_REDIRECT_URI,
    client_id: googleClientId(),
    code_verifier: verifier,
  });

  const response = await fetchImpl(TOKEN_URL, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: body.toString(),
  });
  const payload = (await response.json().catch(() => ({}))) as TokenResponse;
  if (!response.ok || !payload.access_token) {
    throw new Error(
      payload.error_description ||
        payload.error ||
        `Google token exchange failed (${response.status})`,
    );
  }
  return {
    accessToken: payload.access_token,
    // Google omits the refresh token on repeat consents; the caller keeps the
    // old one in that case (handled in googleAccount.ts).
    refreshToken: payload.refresh_token ?? "",
    expiresAt: Date.now() + (payload.expires_in ?? 3600) * 1000,
    scope: payload.scope ?? SCOPES,
  };
}

/**
 * Waits for the loopback callback and resolves with tokens, or rejects on
 * timeout, a mismatched `state`, or an OAuth error response.
 */
function awaitCallback(
  fetchImpl: typeof fetch,
  verifier: string,
  state: string,
): Promise<GoogleTokens> {
  return new Promise<GoogleTokens>((resolve, reject) => {
    let settled = false;
    let timer: ReturnType<typeof setTimeout> | null = null;

    const close = () => {
      if (timer) clearTimeout(timer);
      timer = null;
      if (activeServer) {
        try {
          activeServer.close();
        } catch {
          // already closed
        }
        activeServer = null;
      }
    };
    const fail = (error: Error) => {
      if (settled) return;
      settled = true;
      close();
      reject(error);
    };
    const succeed = (tokens: GoogleTokens) => {
      if (settled) return;
      settled = true;
      close();
      resolve(tokens);
    };

    const server = createServer((request, response) => {
      const url = new URL(request.url ?? "/", GOOGLE_REDIRECT_URI);
      if (url.pathname !== CALLBACK_PATH) {
        response.writeHead(404).end();
        return;
      }

      const respond = (status: number, message: string) => {
        response.writeHead(status, { "content-type": "text/html; charset=utf-8" });
        response.end(callbackPage(message));
      };

      const error = url.searchParams.get("error");
      if (error) {
        respond(400, "Google did not authorize this request. You can close this tab.");
        fail(new Error(`Google authorization failed: ${error}`));
        return;
      }

      if (!safeEqual(url.searchParams.get("state") ?? "", state)) {
        respond(400, "State mismatch. Close this tab and start again from Neritium.");
        fail(new Error("Google authorization returned an unexpected state."));
        return;
      }

      const code = url.searchParams.get("code");
      if (!code) {
        respond(400, "Google returned no authorization code.");
        fail(new Error("Google returned no authorization code."));
        return;
      }

      respond(200, "Connected. You can close this tab and return to Neritium.");
      exchangeCode(code, verifier, fetchImpl).then(succeed, fail);
    });

    activeServer = server;
    server.on("error", (error: NodeJS.ErrnoException) => {
      fail(
        new Error(
          error.code === "EADDRINUSE"
            ? `Port ${CALLBACK_PORT} is already in use; close whatever is using it and try again.`
            : `Could not start the Google callback listener: ${error.message}`,
        ),
      );
    });
    server.listen(CALLBACK_PORT, "127.0.0.1");

    timer = setTimeout(() => fail(new Error("Google authorization timed out.")), AUTH_TIMEOUT_MS);
  });
}

/**
 * Runs the full connect flow: opens the browser, waits for the loopback
 * callback, exchanges the code. `openExternal` is injected so this module does
 * not depend on Electron and can be tested without a browser.
 */
export async function connectGoogleAccount(options: {
  openExternal: (url: string) => void | Promise<void>;
  fetchImpl?: typeof fetch;
  /** Test hooks: pin the PKCE verifier and state. */
  verifier?: string;
  state?: string;
}): Promise<GoogleTokens> {
  const clientId = googleClientId();
  if (!clientId) {
    throw new Error(
      "Google sign-in is not configured: set GOOGLE_OAUTH_CLIENT_ID (and GOOGLE_OAUTH_CLIENT_SECRET) first.",
    );
  }
  const fetchImpl = options.fetchImpl ?? fetch;
  const verifier = options.verifier ?? createPkcePair().verifier;
  const challenge = base64Url(createHash("sha256").update(verifier).digest());
  const state = options.state ?? base64Url(randomBytes(16));

  const tokens = awaitCallback(fetchImpl, verifier, state);

  const authorizeUrl = new URL(AUTHORIZE_URL);
  authorizeUrl.searchParams.set("client_id", clientId);
  authorizeUrl.searchParams.set("response_type", "code");
  authorizeUrl.searchParams.set("redirect_uri", GOOGLE_REDIRECT_URI);
  authorizeUrl.searchParams.set("code_challenge_method", "S256");
  authorizeUrl.searchParams.set("code_challenge", challenge);
  authorizeUrl.searchParams.set("scope", SCOPES);
  authorizeUrl.searchParams.set("state", state);
  // Offline access so the session survives restarts; consent every time so
  // Google keeps handing out a refresh token on reconnects.
  authorizeUrl.searchParams.set("access_type", "offline");
  authorizeUrl.searchParams.set("prompt", "consent");

  await options.openExternal(authorizeUrl.toString());
  return tokens;
}

/** Exchanges a refresh token for a new access token. */
export async function refreshGoogleTokens(
  refreshToken: string,
  fetchImpl: typeof fetch = fetch,
): Promise<GoogleTokens> {
  const body = tokenBody({
    grant_type: "refresh_token",
    refresh_token: refreshToken,
    client_id: googleClientId(),
  });
  const response = await fetchImpl(TOKEN_URL, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: body.toString(),
  });
  const payload = (await response.json().catch(() => ({}))) as TokenResponse;
  if (!response.ok || !payload.access_token) {
    throw new Error(
      payload.error_description ||
        payload.error ||
        `Google token refresh failed (${response.status})`,
    );
  }
  return {
    accessToken: payload.access_token,
    refreshToken: payload.refresh_token ?? refreshToken,
    expiresAt: Date.now() + (payload.expires_in ?? 3600) * 1000,
    scope: payload.scope ?? SCOPES,
  };
}
