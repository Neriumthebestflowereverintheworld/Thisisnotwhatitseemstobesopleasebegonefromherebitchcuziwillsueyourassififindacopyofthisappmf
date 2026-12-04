import { create } from "zustand";
import { onNativeEvent } from "@/platform";
import { DIAG_ENDPOINTS, runAllChecks, type DiagnosticsResult } from "../lib/diagnostics";
import { isPlaybackPath } from "../lib/failureKind";
import { buildOfflineDump, downloadDump, type SaveDumpResult } from "../lib/dump";

export const TRIP_COUNT = 3;
export const TRIP_WINDOW_MS = 60_000;
export const MAX_FAILURES = 20;
// Right after the screen comes back on, Android's radio may not have a data
// path yet while the frozen WebView drains its queued requests; those
// failures say nothing about the connection. They are recorded (for the
// diagnostics dump) but never trip the wall during this grace window.
export const WAKE_GRACE_MS = 5_000;

export interface FailureEntry {
  at: number;
  method: string;
  path: string;
  status?: number;
  code?: string;
  latencyMs: number;
}

interface ConnectivityState {
  tripped: boolean;
  visible: boolean;
  running: boolean;
  checks: DiagnosticsResult["checks"];
  main: DiagnosticsResult["main"];
  failures: FailureEntry[];
  lastRunAt?: number;
  lastSavedDumpPath: string | null;
  lastWakeAt: number;
  recordFailure: (entry: Omit<FailureEntry, "at">) => void;
  runDiagnostics: () => Promise<void>;
  recheckOnWake: () => Promise<void>;
  retry: () => Promise<void>;
  runAndSaveDump: () => Promise<SaveDumpResult>;
  reset: () => void;
}

export const useConnectivityStore = create<ConnectivityState>((set, get) => ({
  tripped: false,
  visible: false,
  running: false,
  checks: [],
  main: null,
  failures: [],
  lastRunAt: undefined,
  lastSavedDumpPath: null,
  lastWakeAt: 0,

  recordFailure: (entry) => {
    if (isPlaybackPath(entry.path)) return;
    const at = Date.now();
    const failures = [...get().failures, { ...entry, at }].slice(-MAX_FAILURES);
    const recent = failures.filter((f) => at - f.at <= TRIP_WINDOW_MS).length;
    const inWakeGrace = at - get().lastWakeAt < WAKE_GRACE_MS;
    // While the page is hidden (Android Doze throttles the WebView's network),
    // failures are recorded but must not trip the wall: the user is not looking
    // at the app, and the burst a frozen renderer fires during a maintenance
    // window is not a connection loss they can act on. The wake check below
    // runs a fresh diagnostic the moment the app returns to the foreground and
    // shows the wall only if the connection genuinely still fails.
    if (
      recent >= TRIP_COUNT &&
      !inWakeGrace &&
      typeof document !== "undefined" &&
      document.visibilityState === "visible"
    ) {
      set({ failures, tripped: true, visible: true });
      void get().runDiagnostics();
    } else {
      set({ failures });
    }
  },

  /**
   * Fresh diagnostic on return to the foreground. Clears a stale trip (the
   * frozen WebView's old failures) or shows the wall when the connection
   * actually fails now: never leaves an 18-minute-old snapshot on screen.
   *
   * The check waits out the radio's reconnection window after unlock and
   * retries once before judging: the first probe straight after wake often
   * fails while Doze releases the network, and showing the wall for that is
   * exactly the false "connection lost" users report.
   */
  recheckOnWake: async () => {
    if (typeof document !== "undefined" && document.visibilityState !== "visible") return;
    const state = get();
    if (!state.tripped && !state.visible && state.failures.length === 0) return;
    await new Promise((resolve) => setTimeout(resolve, 2_000));
    if (typeof document !== "undefined" && document.visibilityState !== "visible") return;
    await state.runDiagnostics();
    const after = get();
    const apiOk = after.checks.some((c) => c.id === "api" && c.status === "ok");
    if (apiOk) {
      set({ tripped: false, visible: false, failures: [] });
      return;
    }
    // Radio may still be negotiating: one settled retry before judging.
    await new Promise((resolve) => setTimeout(resolve, 3_000));
    if (typeof document !== "undefined" && document.visibilityState !== "visible") return;
    await get().runDiagnostics();
    const settled = get();
    const apiOkNow = settled.checks.some((c) => c.id === "api" && c.status === "ok");
    if (apiOkNow) {
      set({ tripped: false, visible: false, failures: [] });
    } else if (!settled.visible) {
      set({ tripped: true, visible: true });
    }
  },

  runDiagnostics: async () => {
    if (get().running) return;
    set({ running: true });
    try {
      const { checks, main } = await runAllChecks();
      set({ checks, main, lastRunAt: Date.now() });
      const apiOk = checks.some((c) => c.id === "api" && c.status === "ok");
      if (apiOk && get().tripped) {
        set({ tripped: false, visible: false, failures: [] });
      }
    } finally {
      set({ running: false });
    }
  },

  retry: async () => {
    await get().runDiagnostics();
    const apiOk = get().checks.some((c) => c.id === "api" && c.status === "ok");
    if (apiOk) {
      set({ tripped: false, visible: false, failures: [] });
    }
  },

  // manual trigger from settings: runs every probe and saves the dump file
  // straight away, without showing the wall.
  runAndSaveDump: async () => {
    await get().runDiagnostics();
    const state = get();
    try {
      const result = await downloadDump(
        buildOfflineDump({
          checks: state.checks,
          failures: state.failures,
          main: state.main,
          endpoints: DIAG_ENDPOINTS,
        }),
      );
      if (result.filePath) {
        set({ lastSavedDumpPath: result.filePath });
      }
      return result;
    } catch (err) {
      return { success: false, error: String(err) };
    }
  },

  reset: () => {
    set({
      tripped: false,
      visible: false,
      failures: [],
      lastWakeAt: 0,
    });
  },
}));

export function recordConnectivityFailure(entry: Omit<FailureEntry, "at">): void {
  if (isPlaybackPath(entry.path)) return;
  try {
    useConnectivityStore.getState().recordFailure(entry);
  } catch {
  }
}

// The WebView freezes with the screen off (Android Doze), so "visibilitychange"
// is not guaranteed to fire the moment the user unlocks; the native side emits
// an explicit "appResumed". Both paths re-run diagnostics so the wall never
// shows a stale snapshot.
function armWakeCheck(): void {
  if (typeof document === "undefined") return;
  let rechecking = false;
  const run = () => {
    useConnectivityStore.setState({ lastWakeAt: Date.now() });
    if (rechecking) return;
    rechecking = true;
    void useConnectivityStore
      .getState()
      .recheckOnWake()
      .finally(() => {
        rechecking = false;
      });
  };
  // Mark the wake even before the checks so failures arriving in the same
  // tick as the unlock fall inside the grace window.
  useConnectivityStore.setState({ lastWakeAt: Date.now() });
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") run();
  });
  try {
    onNativeEvent("appResumed", run);
  } catch {
  }
}

armWakeCheck();
