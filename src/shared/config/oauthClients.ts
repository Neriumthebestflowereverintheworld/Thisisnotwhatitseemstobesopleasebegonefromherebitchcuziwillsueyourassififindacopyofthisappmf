/**
 * OAuth client configuration, one place for every platform.
 *
 * The same Google "Desktop app" client and Spotify client serve desktop,
 * Android and iOS (loopback redirect).
 *
 * Fill the constants in once for release builds, or export
 * GOOGLE_OAUTH_CLIENT_ID / GOOGLE_OAUTH_CLIENT_SECRET when running from
 * source (the Electron main process reads those env names too).
 */

function readEnv(name: string): string {
  try {
    const proc = (globalThis as {
      process?: { env?: Record<string, string | undefined> };
    }).process;
    return proc?.env?.[name]?.trim() ?? "";
  } catch {
    return "";
  }
}

/**
 * `import.meta.env` is how Vite hands env files to the renderer and to the
 * Electron bundles; only `VITE_`-prefixed names survive the transform.
 */
function readViteEnv(name: string): string {
  try {
    const env = (import.meta as { env?: Record<string, string | undefined> }).env;
    return env?.[name]?.trim() ?? "";
  } catch {
    return "";
  }
}

/** Filled at build time by scripts/inject-oauth-env.mjs for release artifacts. */
const BAKED_GOOGLE_OAUTH_CLIENT_ID = "";
const BAKED_GOOGLE_OAUTH_CLIENT_SECRET = "";

/**
 * Google OAuth client (type: Desktop app). Redirect: http://127.0.0.1:43822/callback
 *
 * The values are NOT in git (GitHub push protection blocks OAuth credentials
 * in public repos). Release builds get them from the GOOGLE_OAUTH_CLIENT_ID /
 * GOOGLE_OAUTH_CLIENT_SECRET build env via `scripts/inject-oauth-env.mjs`,
 * which fills the constants below at build time. Local dev runs read the same
 * env names at runtime (Electron main) or show "not configured" otherwise.
 *
 * Google treats a desktop-app client secret as non-confidential — it ends up
 * in every shipped bundle, and PKCE is what protects the code exchange — but
 * keeping it out of a public repo still avoids quota abuse.
 */
export const GOOGLE_OAUTH_CLIENT_ID =
  readEnv("GOOGLE_OAUTH_CLIENT_ID") ||
  readEnv("VITE_GOOGLE_OAUTH_CLIENT_ID") ||
  readViteEnv("VITE_GOOGLE_OAUTH_CLIENT_ID") ||
  BAKED_GOOGLE_OAUTH_CLIENT_ID;
export const GOOGLE_OAUTH_CLIENT_SECRET =
  readEnv("GOOGLE_OAUTH_CLIENT_SECRET") ||
  readEnv("VITE_GOOGLE_OAUTH_CLIENT_SECRET") ||
  readViteEnv("VITE_GOOGLE_OAUTH_CLIENT_SECRET") ||
  BAKED_GOOGLE_OAUTH_CLIENT_SECRET;


/** Spotify client id (public; PKCE protects the exchange). */
export const SPOTIFY_CLIENT_ID = "6c8070649a5d44d3a11599a57510d654";

/**
 * TIDAL app credentials used for catalog search and 30-second previews.
 *
 * These are the TIDAL Android client credentials; they identify the app, not
 * the listener. Keep them out of git like the Google secret. Local builds read
 * VITE_TIDAL_CLIENT_ID / VITE_TIDAL_CLIENT_SECRET from .env.local; release
 * builds can inject TIDAL_CLIENT_ID / TIDAL_CLIENT_SECRET the same way.
 */
const BAKED_TIDAL_CLIENT_ID = "";
const BAKED_TIDAL_CLIENT_SECRET = "";

export const TIDAL_CLIENT_ID =
  readEnv("TIDAL_CLIENT_ID") ||
  readViteEnv("VITE_TIDAL_CLIENT_ID") ||
  BAKED_TIDAL_CLIENT_ID;
export const TIDAL_CLIENT_SECRET =
  readEnv("TIDAL_CLIENT_SECRET") ||
  readViteEnv("VITE_TIDAL_CLIENT_SECRET") ||
  BAKED_TIDAL_CLIENT_SECRET;

/** Fixed loopback ports (must match the registered redirect URIs). */
export const OAUTH_LOOPBACK_PORTS = {
  google: 43822,
  spotify: 43821,
} as const;
