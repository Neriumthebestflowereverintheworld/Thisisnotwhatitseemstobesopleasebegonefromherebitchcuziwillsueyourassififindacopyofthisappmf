/**
 * Public release endpoints.
 *
 * Binaries never live in this (private) repository. They are published to a
 * separate public repository that holds artifacts and `latest.json` only, so
 * the website and installed apps can download without a token. Overriding
 * either value is possible at build time (`RELEASES_REPO`, or a full
 * `RELEASES_MANIFEST_URL`) for forks and staging.
 */

const DEFAULT_REPO = "Neritium/neritium-releases";
const DEFAULT_BRANCH = "main";

function readEnv(name: string): string {
  const scoped = (import.meta as { env?: Record<string, string | undefined> }).env;
  // Vite only exposes VITE_-prefixed variables through import.meta.env, so the
  // build-time override is spelled VITE_<NAME> while the source keeps its
  // plain name.
  const value = scoped?.[name] ?? scoped?.[`VITE_${name}`];
  if (typeof value === "string" && value.trim()) return value.trim();
  if (typeof process !== "undefined" && process.env?.[name]) {
    return String(process.env[name]).trim();
  }
  return "";
}

/** `owner/name` of the public releases repository. */
export const RELEASES_REPO = readEnv("RELEASES_REPO") || DEFAULT_REPO;
export const RELEASES_BRANCH = readEnv("RELEASES_BRANCH") || DEFAULT_BRANCH;

export const RELEASES_REPO_URL = `https://github.com/${RELEASES_REPO}`;
export const RELEASES_PAGE_URL = `${RELEASES_REPO_URL}/releases`;
export const RELEASES_LATEST_PAGE_URL = `${RELEASES_REPO_URL}/releases/latest`;

/**
 * Manifest read by the app's updater. `raw.githubusercontent.com` is a plain
 * public CDN read: no token, no API rate limit tied to the app.
 */
export const RELEASES_MANIFEST_URL =
  readEnv("RELEASES_MANIFEST_URL") ||
  `https://raw.githubusercontent.com/${RELEASES_REPO}/${RELEASES_BRANCH}/latest.json`;

/** Release download URL for an asset name on a version tag. */
export function releaseAssetUrl(version: string, assetName: string): string {
  const tag = version.startsWith("v") ? version : `v${version}`;
  return `${RELEASES_REPO_URL}/releases/download/${tag}/${encodeURIComponent(assetName)}`;
}

/** "What changed" link for an update prompt. */
export function releaseTagUrl(version: string): string {
  const tag = version.startsWith("v") ? version : `v${version}`;
  return `${RELEASES_REPO_URL}/releases/tag/${tag}`;
}
