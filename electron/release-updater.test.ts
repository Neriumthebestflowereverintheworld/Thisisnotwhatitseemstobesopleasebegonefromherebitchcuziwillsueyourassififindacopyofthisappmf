import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  ReleaseUpdater,
  assetFileName,
  sha256File,
  type ReleaseUpdaterEvent,
  type ReleaseUpdaterOptions,
} from "./release-updater";

const payload = Buffer.from("neritium installer bytes");
const sha = crypto.createHash("sha256").update(payload).digest("hex");

const manifest = {
  version: "0.9.1",
  pub_date: "2026-11-19T10:00:00.000Z",
  notes: "Fixed radio refills.",
  assets: {
    "windows-x64": {
      url: "https://github.com/Neritium/neritium-releases/releases/download/v0.9.1/Neritium-Setup-0.9.1.exe",
      sha256: sha,
      size: payload.length,
    },
  },
};

describe("ReleaseUpdater", () => {
  let dir: string;

  const updater = (options: Partial<ReleaseUpdaterOptions> = {}) =>
    new ReleaseUpdater({
      manifestUrl: "https://example.test/latest.json",
      currentVersion: "0.9.0",
      downloadDir: dir,
      platform: "win32",
      arch: "x64",
      quit: vi.fn(),
      ...options,
    });

  /** Serves the manifest at `latest.json` and the artifact everywhere else. */
  function serve(body: unknown = manifest, bytes: Buffer = payload): typeof fetch {
    return (async (input: RequestInfo | URL) => {
      if (String(input).endsWith("latest.json")) {
        return new Response(JSON.stringify(body), {
          headers: { "content-type": "application/json" },
        });
      }
      return new Response(new Uint8Array(bytes), {
        headers: { "content-length": String(bytes.length) },
      });
    }) as typeof fetch;
  }

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "neritium-updates-"));
  });

  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
    vi.restoreAllMocks();
  });

  it("offers a newer release and reports it once", async () => {
    const events: string[] = [];
    const instance = updater({
      fetchImpl: serve(),
      onEvent: (event: ReleaseUpdaterEvent) => events.push(event.type),
    });

    const result = await instance.check();

    expect(result).toMatchObject({ available: true, version: "0.9.1" });
    expect(result.notes).toContain("radio refills");
    expect(events).toEqual(["available"]);
  });

  it("treats the running version and older ones as up to date", async () => {
    for (const currentVersion of ["0.9.1", "1.0.0"]) {
      const instance = updater({ currentVersion, fetchImpl: serve() });
      await expect(instance.check()).resolves.toMatchObject({ available: false });
    }
  });

  it("fails the check when the manifest or the platform asset is missing", async () => {
    await expect(
      updater({ fetchImpl: serve({ ...manifest, assets: {} }) }).check(),
    ).resolves.toMatchObject({ available: false, error: expect.stringContaining("not usable") });

    await expect(
      updater({ platform: "linux", arch: "arm64", fetchImpl: serve() }).check(),
    ).resolves.toMatchObject({ available: false });
  });

  it("downloads the asset and verifies its checksum before reporting success", async () => {
    const instance = updater({ fetchImpl: serve() });
    await instance.check();

    const result = await instance.download();

    expect(result.success).toBe(true);
    const file = result.path!;
    expect(fs.readFileSync(file).equals(payload)).toBe(true);
    expect(sha256File(file)).toBe(sha);
    expect(fs.existsSync(`${file}.part`)).toBe(false);
  });

  it("discards a download whose bytes do not match the manifest checksum", async () => {
    const tampered = Buffer.from("neritium installer bytes but tampered");
    const instance = updater({ fetchImpl: serve(manifest, tampered) });
    await instance.check();

    const result = await instance.download();

    expect(result.success).toBe(false);
    expect(result.error).toContain("checksum mismatch");
    expect(fs.readdirSync(dir)).toEqual([]);
  });

  it("refuses to install anything that was not verified", () => {
    const instance = updater({ fetchImpl: serve() });
    expect(instance.install()).toMatchObject({ success: false });
  });

  it("waits for the app to exit before running the verified installer", async () => {
    const spawnImpl = vi.fn();
    const quit = vi.fn();
    const instance = updater({ fetchImpl: serve(), spawnImpl, quit });
    await instance.check();
    const { path: file } = await instance.download();

    expect(instance.install()).toMatchObject({ success: true });
    expect(spawnImpl).toHaveBeenCalledWith(
      "wscript.exe",
      [expect.stringContaining("launch-install.vbs")],
      expect.objectContaining({ detached: true, windowsHide: true }),
    );
    expect(quit).toHaveBeenCalled();

    const launcher = (spawnImpl.mock.calls[0][1] as string[])[0];
    const vbs = fs.readFileSync(launcher, "utf8");
    expect(vbs).toContain("install-update.ps1");
    expect(vbs).toContain(String(process.pid));
    expect(vbs).toContain(file);
    const script = fs.readFileSync(path.join(dir, "install-update.ps1"), "utf8");
    expect(script).toContain("Get-Process -Id $neritiumPid");
    // Without /D a silent assisted install removes the old files, registers
    // the new version and writes nothing; the target must be explicit, and
    // must not be the running copy (NSIS can delete that and stop).
    expect(script).toContain("$silentArgs = '/S /D=' + $installDir");
    expect(script).toContain("'Programs\\neritium'") ;
    expect(script).not.toContain("$installDir = Split-Path -Parent $app");
    expect(script).toContain("Start-Process -FilePath $installer -ArgumentList $silentArgs -Wait");
    // A single candidate unrolls to a string, so [0] relaunched "C".
    expect(script).toContain("$candidates = @(@(");
    expect(script).toContain("Start-Process -FilePath $relaunchPath");
    expect(script).toContain("$targetVersion = [string]$args[4]");
    expect(script).toContain("-ge ([version]$targetVersion)");
    // Guard against another install (or a dev instance) suppressing relaunch.
    expect(script).toContain("$appPath = [System.IO.Path]::GetFullPath($app)");
    expect(script).toContain("$_.Path");
    expect(script).not.toContain("if (Get-Process neritium -ErrorAction SilentlyContinue)");
    // Relaunch keeps the original args (e.g. an isolated --user-data-dir).
    expect(script).toContain("$relaunchArgs = @(");
    expect(script).toContain("-ArgumentList $argLine");
  });

  it("does not quit before the install script is actually running", async () => {
    // regression: quitting on the spawn event let the app exit before Windows
    // finished creating powershell, so the installer never ran. The app must
    // wait for the script's first log line.
    let fireSpawn: (() => void) | undefined;
    const spawnImpl = vi.fn(() => ({
      on: (event: string, listener: () => void) => {
        if (event === "spawn") fireSpawn = listener;
      },
    }));
    const quit = vi.fn();
    const instance = updater({
      fetchImpl: serve(),
      spawnImpl,
      quit,
      installReadyTimeoutMs: 2_000,
    });
    await instance.check();
    const { path: file } = await instance.download();

    expect(instance.install()).toMatchObject({ success: true });
    expect(quit).not.toHaveBeenCalled();

    if (fireSpawn) fireSpawn();
    fs.writeFileSync(path.join(dir, "install.log"), "script started 2026-01-01T00:00:00Z\n");
    await vi.waitFor(() => expect(quit).toHaveBeenCalled());
    expect(spawnImpl).toHaveBeenCalledWith(
      "wscript.exe",
      [expect.stringContaining("launch-install.vbs")],
      expect.anything(),
    );
  });

  it("surfaces an error instead of quitting when the installer process cannot start", async () => {
    let fireError: (() => void) | undefined;
    const spawnImpl = vi.fn(() => ({
      on: (event: string, listener: () => void) => {
        if (event === "error") fireError = listener;
      },
    }));
    const quit = vi.fn();
    const events: ReleaseUpdaterEvent[] = [];
    const instance = updater({
      fetchImpl: serve(),
      spawnImpl,
      quit,
      installReadyTimeoutMs: 200,
      onEvent: (event) => events.push(event),
    });
    await instance.check();
    await instance.download();

    expect(instance.install()).toMatchObject({ success: true });
    if (fireError) fireError();
    expect(quit).not.toHaveBeenCalled();
    expect(events).toContainEqual({
      type: "install-error",
      message: expect.stringMatching(/installer did not start/i),
    });
  });

  it("surfaces an error instead of quitting when the script never logs readiness", async () => {
    let fireSpawn: (() => void) | undefined;
    const spawnImpl = vi.fn(() => ({
      on: (event: string, listener: () => void) => {
        if (event === "spawn") fireSpawn = listener;
      },
    }));
    const quit = vi.fn();
    const events: ReleaseUpdaterEvent[] = [];
    const instance = updater({
      fetchImpl: serve(),
      spawnImpl,
      quit,
      installReadyTimeoutMs: 100,
      onEvent: (event) => events.push(event),
    });
    await instance.check();
    await instance.download();

    expect(instance.install()).toMatchObject({ success: true });
    if (fireSpawn) fireSpawn();
    await vi.waitFor(() =>
      expect(events).toContainEqual({
        type: "install-error",
        message: expect.stringMatching(/installer did not start/i),
      }),
    );
    expect(quit).not.toHaveBeenCalled();
  });

  it("opens the package instead of pretending it can install it elsewhere", async () => {
    const spawnImpl = vi.fn();
    const macManifest = {
      ...manifest,
      assets: {
        "macos-x64": {
          url: "https://github.com/Neritium/neritium-releases/releases/download/v0.9.1/Neritium-0.9.1.dmg",
          sha256: sha,
          size: payload.length,
        },
      },
    };
    const instance = updater({
      platform: "darwin",
      arch: "x64",
      fetchImpl: serve(macManifest),
      spawnImpl,
      quit: vi.fn(),
    });
    await instance.check();
    const { path: file } = await instance.download();

    expect(instance.install()).toMatchObject({ success: true });
    expect(spawnImpl).toHaveBeenCalledWith("open", [file], expect.objectContaining({ detached: true }));
  });

  it("derives a safe file name from the asset url", () => {
    expect(assetFileName(manifest.assets["windows-x64"].url)).toBe("Neritium-Setup-0.9.1.exe");
    expect(assetFileName("https://example.test/a/../../etc/passwd?x=1")).toBe("passwd");
  });
});
