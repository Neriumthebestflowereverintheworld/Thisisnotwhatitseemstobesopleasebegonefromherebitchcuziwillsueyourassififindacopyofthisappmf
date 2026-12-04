/**
 * The backend in this repository (`api-worker/`) is the only API the app talks
 * to. Production runs self-hosted at api.neritium.xyz (see backend/README.md);
 * `VITE_API_URL` can point anywhere else (or `http://localhost:8787` while
 * running `pnpm dev:api`) without touching code.
 */
export const SELF_HOSTED_API = "https://api.neritium.xyz";

/**
 * The original hosted deployment. Both serve the same Supabase project, so
 * auth sessions are valid on either; apiFailover.ts switches between them
 * when the primary is unreachable.
 */
export const HOSTED_API_FALLBACK = "https://liner-api.fwzzy.workers.dev";

/** @deprecated Upstream hosted API. Kept only as a reference; not used. */
export const UPSTREAM_HOSTED_API = "https://api.tryliner.fun";

export const DEFAULT_PRIMARY_API = SELF_HOSTED_API;

const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);

export function isSecureBaseUrl(url: string): boolean {
  try {
    const { protocol, hostname } = new URL(url);
    return protocol === "https:" || (protocol === "http:" && LOOPBACK_HOSTS.has(hostname));
  } catch {
    return false;
  }
}

export function resolveApiBaseUrl(envUrl: string | undefined): string {
  const clean = envUrl?.trim().replace(/\/+$/, "");
  return clean && isSecureBaseUrl(clean) ? clean : DEFAULT_PRIMARY_API;
}

const configuredBase = resolveApiBaseUrl(import.meta.env.VITE_API_URL as string | undefined);
let activeBase = configuredBase;

export function getApiBaseUrl(): string {
  return activeBase;
}

/** True when the active base differs from what the build was configured with. */
export function isApiOnFallback(): boolean {
  return activeBase !== configuredBase;
}

/** Failover switch; guarded so only known-good hosts can be activated. */
export function setActiveApiBase(url: string): boolean {
  if (url === configuredBase || url === HOSTED_API_FALLBACK) {
    activeBase = url;
    return true;
  }
  return false;
}
