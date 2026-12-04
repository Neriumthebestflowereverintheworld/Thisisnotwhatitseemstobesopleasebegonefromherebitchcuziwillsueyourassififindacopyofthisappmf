import { randomToken, type AccessUser } from "./auth";
import { HttpError, empty, getRequestId, json, requireEnv, type Env } from "./http";
import { Supabase } from "./supabase";

/**
 * Discord account linking.
 *
 * The client (Settings → Connections → Discord) asks the backend for a one-time
 * browser URL, the user completes Discord's OAuth consent in the browser, the
 * callback lands back here, and the client polls the session until it reports
 * "linked". The wire contract lives in `@/shared/contracts/discord`.
 *
 * Cloud *presence* (pushing what is playing to Discord without a local client)
 * still needs an always-on Discord Social SDK host, which a Worker is not; the
 * presence route accepts and validates the payload so clients keep a healthy
 * retry cycle, and the linked account + tokens are stored for when that host
 * exists. Desktop meanwhile keeps talking to the local Discord client directly.
 */

const LINK_TTL_MS = 10 * 60_000;
const PRODUCTION_API_ORIGIN = "https://api.neritium.xyz";
const TOKEN_URL = "https://discord.com/api/oauth2/token";
const AUTHORIZE_URL = "https://discord.com/oauth2/authorize";
const USERS_ME_URL = "https://discord.com/api/users/@me";

export function discordConfigured(env: Env): boolean {
  return Boolean(env.DISCORD_CLIENT_ID?.trim() && env.DISCORD_CLIENT_SECRET?.trim());
}

function clientId(env: Env): string {
  return env.DISCORD_CLIENT_ID?.trim() ?? "";
}

function redirectUri(env: Env, request: Request): string {
  const override = env.DISCORD_REDIRECT_URI?.trim();
  if (override) return override;
  // The redirect is pinned to the production domain so the Discord
  // application only ever whitelists one callback, whatever origin serves
  // the request (dev workers, tunnels, mirrors).
  return `${PRODUCTION_API_ORIGIN}/v1/discord/callback`;
}

interface LinkSessionRow {
  id: string;
  user_id: string;
  state: string;
  status: string;
  message: string | null;
  expires_at: string;
  discord_id: string | null;
  username: string | null;
}

interface DiscordTokenResponse {
  access_token?: string;
  refresh_token?: string;
  expires_in?: number;
  scope?: string;
  error?: string;
}

interface DiscordUserResponse {
  id?: string;
  username?: string;
  global_name?: string | null;
  avatar?: string | null;
}

function database(env: Env): Supabase {
  return new Supabase(
    requireEnv(env.SUPABASE_URL, "SUPABASE_URL"),
    requireEnv(env.SUPABASE_SERVICE_ROLE_KEY, "SUPABASE_SERVICE_ROLE_KEY"),
  );
}

/** The browser lands here after Discord's consent screen. */
export function linkResultPage(ok: boolean, detail: string, requestId: string): Response {
  const html = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Neritium · Discord ${ok ? "linked" : "link failed"}</title>
<style>
  :root { color-scheme: light dark; }
  html, body { margin: 0; min-height: 100%; display: flex; align-items: center; justify-content: center; }
  body { font-family: system-ui, sans-serif; padding: 24px; }
  .card { max-width: 420px; text-align: center; }
  h1 { font-size: 20px; margin: 0 0 8px; }
  p { margin: 0; opacity: 0.75; font-size: 14px; line-height: 1.5; }
</style>
</head>
<body>
<div class="card">
  <h1>${ok ? "Discord linked" : "Discord link failed"}</h1>
  <p>${detail}</p>
</div>
<script>setTimeout(() => { try { window.close(); } catch (_) {} }, 4000);</script>
</body>
</html>`;
  return new Response(html, {
    status: ok ? 200 : 400,
    headers: {
      "content-type": "text/html; charset=utf-8",
      "cache-control": "no-store",
      "referrer-policy": "no-referrer",
      "content-security-policy": "default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'",
      "x-request-id": requestId,
    },
  });
}

async function readLinkSession(
  env: Env,
  id: string,
): Promise<LinkSessionRow | null> {
  const rows = await database(env).first<LinkSessionRow>(
    "discord_link_sessions",
    `id=eq.${encodeURIComponent(id)}&select=*`,
  );
  return rows;
}

export async function handleStartDiscordLink(
  request: Request,
  env: Env,
  user: AccessUser,
): Promise<Response> {
  if (!discordConfigured(env)) {
    throw new HttpError(
      501,
      "DISCORD_UNAVAILABLE",
      "Discord linking is not configured on this backend.",
    );
  }

  const db = database(env);
  const id = randomToken(18);
  const state = randomToken(32);
  const expiresAt = new Date(Date.now() + LINK_TTL_MS).toISOString();

  await db.insert(
    "discord_link_sessions",
    [
      {
        id,
        user_id: user.id,
        state,
        status: "pending",
        expires_at: expiresAt,
      },
    ],
    { returning: false },
  );

  const authorize = new URL(AUTHORIZE_URL);
  authorize.searchParams.set("client_id", clientId(env));
  authorize.searchParams.set("response_type", "code");
  authorize.searchParams.set("redirect_uri", redirectUri(env, request));
  authorize.searchParams.set("scope", "identify");
  authorize.searchParams.set("state", state);
  authorize.searchParams.set("prompt", "consent");

  return json({ id, url: authorize.toString(), expiresInMs: LINK_TTL_MS }, request, env);
}

export async function handleDiscordCallback(
  request: Request,
  env: Env,
  url: URL,
): Promise<Response> {
  const requestId = getRequestId(request);
  if (!discordConfigured(env)) {
    return linkResultPage(false, "Discord linking is not configured on this backend.", requestId);
  }

  const state = url.searchParams.get("state") ?? "";
  const code = url.searchParams.get("code");
  const oauthError = url.searchParams.get("error");

  if (!state) {
    return linkResultPage(false, "The link request is missing its state.", requestId);
  }
  const session = await database(env).first<LinkSessionRow>(
    "discord_link_sessions",
    `state=eq.${encodeURIComponent(state)}&select=*`,
  );
  if (!session || session.status !== "pending" || Date.parse(session.expires_at) < Date.now()) {
    return linkResultPage(false, "This link request expired. Start it again from Neritium.", requestId);
  }
  const db = database(env);

  if (oauthError) {
    await db.update(
      "discord_link_sessions",
      `id=eq.${encodeURIComponent(session.id)}`,
      { status: "error", message: oauthError },
    );
    return linkResultPage(false, "Discord sign-in was cancelled.", requestId);
  }
  if (!code) {
    return linkResultPage(false, "Discord did not return an authorization code.", requestId);
  }

  const token: DiscordTokenResponse = await exchangeCode(env, request, code).catch(
    (err: unknown): DiscordTokenResponse => ({
      error: err instanceof Error ? err.message : String(err),
    }),
  );
  if (!token.access_token) {
    await db.update(
      "discord_link_sessions",
      `id=eq.${encodeURIComponent(session.id)}`,
      { status: "error", message: token.error ?? "token_exchange_failed" },
    );
    return linkResultPage(
      false,
      "Discord did not accept the authorization. Try again in a minute.",
      requestId,
    );
  }

  const profile = await fetch(USERS_ME_URL, {
    headers: { authorization: `Bearer ${token.access_token}` },
  }).then((res) => (res.ok ? (res.json() as Promise<DiscordUserResponse>) : null))
    .catch(() => null);

  const discordId = profile?.id;
  const username = (profile?.global_name || profile?.username || "").trim();
  if (!discordId || !username) {
    await db.update(
      "discord_link_sessions",
      `id=eq.${encodeURIComponent(session.id)}`,
      { status: "error", message: "profile_fetch_failed" },
    );
    return linkResultPage(false, "Could not read the Discord profile. Try again.", requestId);
  }

  const avatarUrl = profile?.avatar
    ? `https://cdn.discordapp.com/avatars/${discordId}/${profile.avatar}.png?size=128`
    : null;
  const tokenExpiresAt = new Date(
    Date.now() + Math.max(0, (token.expires_in ?? 604_800) * 1000),
  ).toISOString();

  await db.upsert(
    "discord_links",
    [
      {
        user_id: session.user_id,
        discord_id: discordId,
        username,
        avatar_url: avatarUrl,
        access_token: token.access_token,
        refresh_token: token.refresh_token ?? null,
        token_expires_at: tokenExpiresAt,
        linked_at: new Date().toISOString(),
      },
    ],
    "user_id",
  );
  await db.update(
    "discord_link_sessions",
    `id=eq.${encodeURIComponent(session.id)}`,
    { status: "linked", discord_id: discordId, username },
  );

  return linkResultPage(true, `Linked as ${username}. You can close this window.`, requestId);
}

async function exchangeCode(
  env: Env,
  request: Request,
  code: string,
): Promise<DiscordTokenResponse> {
  const body = new URLSearchParams({
    client_id: clientId(env),
    client_secret: env.DISCORD_CLIENT_SECRET!.trim(),
    grant_type: "authorization_code",
    code,
    redirect_uri: redirectUri(env, request),
  });
  const response = await fetch(TOKEN_URL, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body,
  }).catch((error: unknown) => {
    throw new Error(error instanceof Error ? error.message : String(error));
  });
  const payload = (await response.json().catch(() => ({}))) as DiscordTokenResponse;
  if (!response.ok) {
    return { error: payload.error ?? `HTTP ${response.status}` };
  }
  return payload;
}

export async function handleDiscordLinkStatus(
  request: Request,
  env: Env,
  user: AccessUser,
  id: string,
): Promise<Response> {
  const session = await readLinkSession(env, id);
  // Another user's session id must look exactly like a nonexistent one.
  if (!session || session.user_id !== user.id) {
    throw new HttpError(404, "NOT_FOUND", "This link session does not exist.");
  }
  if (session.status === "linked") {
    return json({ status: "linked", username: session.username ?? undefined }, request, env);
  }
  if (session.status === "error") {
    return json({ status: "error", message: session.message ?? undefined }, request, env);
  }
  if (Date.parse(session.expires_at) < Date.now()) {
    return json({ status: "expired" }, request, env);
  }
  return json({ status: "pending" }, request, env);
}

interface DiscordStatusRow {
  user_id: string;
  discord_id: string;
  username: string | null;
}

export async function handleDiscordStatus(
  request: Request,
  env: Env,
  user: AccessUser,
): Promise<Response> {
  const link = await database(env).first<DiscordStatusRow>(
    "discord_links",
    `user_id=eq.${encodeURIComponent(user.id)}&select=user_id,discord_id,username`,
  );
  return json(
    {
      linked: Boolean(link),
      ...(link?.username ? { username: link.username } : {}),
      available: discordConfigured(env),
    },
    request,
    env,
  );
}

export async function handleDiscordUnlink(
  request: Request,
  env: Env,
  user: AccessUser,
): Promise<Response> {
  await database(env).delete("discord_links", `user_id=eq.${encodeURIComponent(user.id)}`);
  return empty(request, env);
}

export async function handleDiscordPresence(
  request: Request,
  env: Env,
  user: AccessUser,
): Promise<Response> {
  const link = await database(env).first<{ user_id: string; discord_id: string }>(
    "discord_links",
    `user_id=eq.${encodeURIComponent(user.id)}&select=user_id,discord_id`,
  );
  if (!link) {
    throw new HttpError(404, "NOT_LINKED", "Link a Discord account first.");
  }
  // Validating the payload keeps the client's contract exercised; actually
  // pushing the activity to Discord needs an always-on Social SDK host, which
  // this Worker is not. The accepted payload is intentionally not stored.
  const body = (await request.json().catch(() => null)) as {
    status?: unknown;
    track?: unknown;
    settings?: unknown;
  } | null;
  if (!body || typeof body.status !== "string" || typeof body.settings !== "object") {
    throw new HttpError(400, "INVALID_INPUT", "A presence notification object is required.");
  }
  return empty(request, env);
}

// ---------------------------------------------------------------------------
// Embedded-app (Discord Activity) token exchange
// ---------------------------------------------------------------------------

/**
 * Exchanges the code produced by the embedded SDK's `authorize()` for an
 * access token. No redirect_uri: the embedded client hands over the code
 * directly, and the activity's token endpoint is ours.
 */
export async function handleActivityToken(
  request: Request,
  env: Env,
): Promise<Response> {
  if (!discordConfigured(env)) {
    return json(
      { error: "Discord linking is not configured on this backend." },
      request,
      env,
      503,
    );
  }
  const body = (await request.json().catch(() => ({}))) as { code?: string };
  const code = typeof body.code === "string" ? body.code.trim() : "";
  if (!code) {
    return json({ error: "code is required" }, request, env, 400);
  }
  try {
    const response = await fetch(TOKEN_URL, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        client_id: clientId(env),
        client_secret: env.DISCORD_CLIENT_SECRET!.trim(),
        grant_type: "authorization_code",
        code,
      }),
    });
    const payload = (await response.json().catch(() => ({}))) as Record<string, unknown>;
    if (!response.ok) {
      return json(
        { error: "token_exchange_failed", detail: payload },
        request,
        env,
        response.status,
      );
    }
    return json(payload, request, env);
  } catch (error) {
    return json(
      { error: error instanceof Error ? error.message : String(error) },
      request,
      env,
      502,
    );
  }
}
