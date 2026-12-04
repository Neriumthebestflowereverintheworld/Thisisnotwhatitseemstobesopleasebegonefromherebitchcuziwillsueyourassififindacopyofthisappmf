// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  disconnectGoogleAccount,
  isGoogleAccountConnected,
  listGooglePlaylists,
} from "./googleAccount";

const STORAGE_KEY = "neritium_google_account_v1";

function seedAccount(): void {
  sessionStorage.setItem(
    STORAGE_KEY,
    JSON.stringify({
      accessToken: "tok",
      refreshToken: "r",
      expiresAt: Date.now() + 3_600_000,
    }),
  );
}

beforeEach(() => {
  sessionStorage.clear();
  vi.unstubAllGlobals();
});

describe("googleAccount API errors", () => {
  it("surfaces Google's reason instead of a bare status", async () => {
    seedAccount();
    vi.stubGlobal(
      "fetch",
      vi.fn(
        async () =>
          new Response(
            JSON.stringify({
              error: {
                code: 403,
                message:
                  "YouTube Data API v3 has not been used in project 743244563695 before or it is disabled. Enable it by visiting https://console.developers.google.com/apis/api/youtube.googleapis.com/overview then retry.",
                errors: [{ reason: "accessNotConfigured" }],
                status: "PERMISSION_DENIED",
              },
            }),
            { status: 403, headers: { "content-type": "application/json" } },
          ),
      ),
    );

    await expect(listGooglePlaylists()).rejects.toThrow(
      /YouTube request failed \(403\): accessNotConfigured: YouTube Data API v3 has not been used/,
    );
  });

  it("falls back to the bare status on non-JSON error bodies", async () => {
    seedAccount();
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response("<html>proxy error</html>", { status: 502 })),
    );

    await expect(listGooglePlaylists()).rejects.toThrow(/YouTube request failed \(502\)/);
  });

  it("clears the session and asks to reconnect on 401", async () => {
    seedAccount();
    vi.stubGlobal("fetch", vi.fn(async () => new Response("{}", { status: 401 })));

    await expect(listGooglePlaylists()).rejects.toThrow(/reconnect your account/i);
    expect(isGoogleAccountConnected()).toBe(false);
    expect(sessionStorage.getItem(STORAGE_KEY)).toBeNull();
    disconnectGoogleAccount();
  });
});

interface GoogleSessionBridge {
  googleConnect?: () => Promise<{
    ok: boolean;
    tokens?: { accessToken: string; refreshToken: string; expiresAt: number; scope: string };
    error?: string;
  }>;
  googleSessionLoad?: () => Promise<{
    accessToken: string;
    refreshToken: string;
    expiresAt: number;
  } | null>;
  googleSessionSave?: (session: {
    accessToken: string;
    refreshToken: string;
    expiresAt: number;
  }) => Promise<boolean>;
  googleSessionClear?: () => Promise<boolean>;
}

function installBridge(bridge: GoogleSessionBridge): void {
  (window as unknown as { neritiumElectron: GoogleSessionBridge }).neritiumElectron = bridge;
}

/** Fresh module instance, so the one-shot hydration cache starts empty. */
async function freshModule(): Promise<typeof import("./googleAccount")> {
  vi.resetModules();
  return import("./googleAccount");
}

describe("googleAccount session persistence", () => {
  afterEach(() => {
    delete (window as unknown as { neritiumElectron?: GoogleSessionBridge }).neritiumElectron;
    sessionStorage.clear();
    vi.resetModules();
  });

  it("restores a persisted session on startup", async () => {
    const expiresAt = Date.now() + 3_600_000;
    installBridge({
      googleSessionLoad: async () => ({
        accessToken: "restored",
        refreshToken: "refresh-restored",
        expiresAt,
      }),
    });

    const account = await freshModule();
    await account.ensureGoogleAccountLoaded();
    expect(account.isGoogleAccountConnected()).toBe(true);
    expect(JSON.parse(sessionStorage.getItem(STORAGE_KEY) ?? "{}")).toEqual({
      accessToken: "restored",
      refreshToken: "refresh-restored",
      expiresAt,
    });
  });

  it("does not overwrite a session connected in this window", async () => {
    sessionStorage.setItem(
      STORAGE_KEY,
      JSON.stringify({ accessToken: "live", refreshToken: "r", expiresAt: Date.now() + 3_600_000 }),
    );
    const load = vi.fn(async () => ({
      accessToken: "from-disk",
      refreshToken: "r",
      expiresAt: Date.now() + 3_600_000,
    }));
    installBridge({ googleSessionLoad: load });

    const account = await freshModule();
    await account.ensureGoogleAccountLoaded();

    expect(load).not.toHaveBeenCalled();
    expect(JSON.parse(sessionStorage.getItem(STORAGE_KEY) ?? "{}").accessToken).toBe("live");
  });

  it("persists the session on connect and removes it on disconnect", async () => {
    const save = vi.fn(async () => true);
    const clear = vi.fn(async () => true);
    const expiresAt = Date.now() + 3_600_000;
    installBridge({
      googleConnect: async () => ({
        ok: true,
        tokens: { accessToken: "fresh", refreshToken: "refresh-fresh", expiresAt, scope: "" },
      }),
      googleSessionSave: save,
      googleSessionClear: clear,
    });

    const account = await freshModule();
    await account.connectGoogleAccount();

    expect(save).toHaveBeenCalledWith({
      accessToken: "fresh",
      refreshToken: "refresh-fresh",
      expiresAt,
    });

    account.disconnectGoogleAccount();
    expect(clear).toHaveBeenCalled();
    expect(account.isGoogleAccountConnected()).toBe(false);
  });

  it("keeps working when the host has no durable store", async () => {
    const account = await freshModule();
    await expect(account.ensureGoogleAccountLoaded()).resolves.toBeUndefined();
    expect(account.isGoogleAccountConnected()).toBe(false);
  });
});
