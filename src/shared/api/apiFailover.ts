import {
  DEFAULT_PRIMARY_API,
  getApiBaseUrl,
  isApiOnFallback,
  setActiveApiBase,
  HOSTED_API_FALLBACK,
} from "./baseUrl";

/**
 * Automatic failover between the self-hosted API and the original hosted
 * deployment. Both backends share the same Supabase project, so a session
 * issued by one is valid on the other — switching is transparent to auth.
 *
 * The primary going down must not take the whole app with it: catalog, search
 * and the offline wall all key off API reachability, so a dead primary used to
 * look like "the app is broken / offline". After a short run of hard failures
 * the active base moves to the fallback; a background probe moves it back the
 * moment the primary answers again.
 */

const FAILURES_BEFORE_SWITCH = 3;
const PROBE_INTERVAL_MS = 60_000;
const PROBE_TIMEOUT_MS = 5_000;

let consecutiveFailures = 0;
let probeTimer: ReturnType<typeof setInterval> | null = null;

function armProbe(): void {
  if (probeTimer || typeof window === "undefined") return;
  probeTimer = setInterval(() => {
    void probePrimary();
  }, PROBE_INTERVAL_MS);
}

function disarmProbe(): void {
  if (probeTimer) {
    clearInterval(probeTimer);
    probeTimer = null;
  }
}

async function probePrimary(): Promise<void> {
  if (!isApiOnFallback()) {
    disarmProbe();
    return;
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), PROBE_TIMEOUT_MS);
  try {
    const res = await fetch(`${DEFAULT_PRIMARY_API}/health`, {
      signal: controller.signal,
      headers: { accept: "application/json" },
    });
    if (res.ok) {
      setActiveApiBase(DEFAULT_PRIMARY_API);
      consecutiveFailures = 0;
      disarmProbe();
    }
  } catch {
    // Primary still down; stay on the fallback and keep probing.
  } finally {
    clearTimeout(timer);
  }
}

/** Record the outcome of an API request; network errors pass status = null. */
export function noteApiOutcome(status: number | null): void {
  if (status !== null && status < 500) {
    consecutiveFailures = 0;
    return;
  }

  consecutiveFailures += 1;
  if (consecutiveFailures < FAILURES_BEFORE_SWITCH) return;
  if (isApiOnFallback()) return; // already on the fallback; probe handles return

  if (setActiveApiBase(HOSTED_API_FALLBACK)) {
    consecutiveFailures = 0;
    armProbe();
  }
}

/** Test helper. */
export function resetApiFailover(): void {
  consecutiveFailures = 0;
  disarmProbe();
}

/** Exposed for diagnostics screens. */
export function failoverState(): { onFallback: boolean; failures: number } {
  return { onFallback: isApiOnFallback(), failures: consecutiveFailures };
}

export function currentApiBase(): string {
  return getApiBaseUrl();
}
