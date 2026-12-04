import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { spawn, type SpawnOptions } from "node:child_process";
import {
  isNewerVersion,
  parseReleaseManifest,
  selectReleaseAsset,
  type ReleaseAsset,
  type ReleaseManifest,
} from "@/shared/release/manifest";

/**
 * Installer-download updater driven by the public release manifest.
 *
 * The app's old updater read electron-builder's `latest.yml` from the source
 * repository, which only works while that repository is public. Binaries now
 * live in a separate public repository next to `latest.json`, so the update
 * path is: read the manifest, compare versions, download the artifact for this
 * platform, verify its SHA-256, then hand it to the OS.
 *
 * Nothing here authenticates: the repository is public on purpose, and a
 * private token in a desktop binary would be a leak, not a security measure.
 */

export type ReleaseUpdaterEvent =
  | { type: "available"; version: string; notes: string; releaseDate?: string }
  | {
      type: "progress";
      percent: number;
      transferred: number;
      total: number;
      bytesPerSecond: number;
    }
  | { type: "downloaded"; version: string }
  | { type: "error"; message: string }
  /** The downloaded installer could not be launched; the app stays open. */
  | { type: "install-error"; message: string };

export interface ReleaseUpdaterOptions {
  manifestUrl: string;
  currentVersion: string;
  /** Where downloads are staged, normally `userData/updates`. */
  downloadDir: string;
  platform?: NodeJS.Platform;
  arch?: string;
  fetchImpl?: typeof fetch;
  spawnImpl?: (command: string, args: string[], options: SpawnOptions) => unknown;
  quit?: () => void;
  onEvent?: (event: ReleaseUpdaterEvent) => void;
  /** Manifest reads are small; a stuck CDN must not block the check forever. */
  manifestTimeoutMs?: number;
  /** How long to wait for the install script to prove it is running. */
  installReadyTimeoutMs?: number;
  log?: (message: string) => void;
}

export interface ReleaseCheckResult {
  available: boolean;
  version?: string;
  notes?: string;
  releaseDate?: string;
  error?: string;
}

export interface ReleaseDownloadResult {
  success: boolean;
  path?: string;
  error?: string;
}

interface PendingUpdate {
  manifest: ReleaseManifest;
  asset: ReleaseAsset;
}

const DEFAULT_MANIFEST_TIMEOUT_MS = 15_000;
const PROGRESS_INTERVAL_MS = 150;

export function sha256File(file: string): string {
  const hash = crypto.createHash("sha256");
  const fd = fs.openSync(file, "r");
  try {
    const buffer = Buffer.allocUnsafe(1024 * 1024);
    let read = 0;
    while ((read = fs.readSync(fd, buffer, 0, buffer.length, null)) > 0) {
      hash.update(buffer.subarray(0, read));
    }
  } finally {
    fs.closeSync(fd);
  }
  return hash.digest("hex");
}

/** Last path segment of an asset URL, without query or traversal. */
export function assetFileName(url: string): string {
  const name = path.basename(new URL(url).pathname).replace(/[^\w.+-]/g, "_");
  return name || "update";
}

export class ReleaseUpdater {
  private readonly manifestUrl: string;
  private readonly currentVersion: string;
  private readonly downloadDir: string;
  private readonly platform: NodeJS.Platform;
  private readonly arch: string;
  private readonly fetchImpl: typeof fetch;
  private readonly spawnImpl: (command: string, args: string[], options: SpawnOptions) => unknown;
  private readonly quit: () => void;
  private readonly onEvent?: (event: ReleaseUpdaterEvent) => void;
  private readonly manifestTimeoutMs: number;
  private readonly installReadyTimeoutMs: number;
  private readonly log: (message: string) => void;
  /** Unix ms of process start, derived from Node's own uptime counter. */
  private readonly startedAtMs = Date.now() - Math.round(process.uptime() * 1000);

  private pending: PendingUpdate | null = null;
  private downloaded: { version: string; path: string } | null = null;
  private inFlight = false;

  constructor(options: ReleaseUpdaterOptions) {
    this.manifestUrl = options.manifestUrl;
    this.currentVersion = options.currentVersion;
    this.downloadDir = options.downloadDir;
    this.platform = options.platform ?? process.platform;
    this.arch = options.arch ?? process.arch;
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.spawnImpl =
      options.spawnImpl ??
      ((command, args, spawnOptions) => spawn(command, args, spawnOptions));
    this.quit = options.quit ?? (() => undefined);
    this.onEvent = options.onEvent;
    this.manifestTimeoutMs = options.manifestTimeoutMs ?? DEFAULT_MANIFEST_TIMEOUT_MS;
    this.installReadyTimeoutMs = options.installReadyTimeoutMs ?? 3_000;
    this.log = options.log ?? ((message) => console.log(`\x1b[32m updater \x1b[0m${message}`));
  }

  getCurrentVersion(): string {
    return this.currentVersion;
  }

  /** Reads the manifest and decides whether this client should update. */
  async check(): Promise<ReleaseCheckResult> {
    try {
      const response = await this.fetchImpl(this.manifestUrl, {
        cache: "no-store",
        headers: { accept: "application/json" },
        signal: AbortSignal.timeout(this.manifestTimeoutMs),
      });
      if (!response.ok) {
        throw new Error(`release manifest answered ${response.status}`);
      }
      const manifest = parseReleaseManifest(await response.json());
      if (!manifest) {
        throw new Error("release manifest is not usable (version, url or sha256 missing)");
      }
      const asset = selectReleaseAsset(manifest, this.platform, this.arch);
      if (!asset) {
        this.log(`no ${this.platform}/${this.arch} asset in ${manifest.version}`);
        this.pending = null;
        return { available: false };
      }
      if (!isNewerVersion(manifest.version, this.currentVersion)) {
        this.pending = null;
        return { available: false };
      }

      this.pending = { manifest, asset };
      this.downloaded = null;
      this.log(`v${manifest.version} available (running ${this.currentVersion})`);
      this.onEvent?.({
        type: "available",
        version: manifest.version,
        notes: manifest.notes,
        ...(manifest.pubDate ? { releaseDate: manifest.pubDate } : {}),
      });
      return {
        available: true,
        version: manifest.version,
        notes: manifest.notes,
        ...(manifest.pubDate ? { releaseDate: manifest.pubDate } : {}),
      };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.log(`check failed: ${message}`);
      this.onEvent?.({ type: "error", message });
      return { available: false, error: message };
    }
  }

  /** Downloads the pending asset and verifies its checksum. */
  async download(): Promise<ReleaseDownloadResult> {
    const pending = this.pending;
    if (!pending) return { success: false, error: "No update is available" };
    if (this.inFlight) return { success: false, error: "A download is already running" };
    this.inFlight = true;

    const target = path.join(this.downloadDir, assetFileName(pending.asset.url));
    const partial = `${target}.part`;
    try {
      fs.mkdirSync(this.downloadDir, { recursive: true });
      const response = await this.fetchImpl(pending.asset.url, { redirect: "follow" });
      if (!response.ok || !response.body) {
        throw new Error(`download answered ${response.status}`);
      }

      const total = Number(response.headers.get("content-length")) || pending.asset.size || 0;
      const started = Date.now();
      let transferred = 0;
      let lastEmit = 0;

      const out = fs.createWriteStream(partial);
      try {
        for await (const chunk of response.body as unknown as AsyncIterable<Uint8Array>) {
          transferred += chunk.byteLength;
          if (!out.write(chunk)) {
            await new Promise<void>((resolve) => out.once("drain", () => resolve()));
          }
          const now = Date.now();
          if (now - lastEmit >= PROGRESS_INTERVAL_MS) {
            lastEmit = now;
            this.emitProgress(transferred, total, started);
          }
        }
      } finally {
        await new Promise<void>((resolve, reject) => {
          out.end((error?: Error | null) => (error ? reject(error) : resolve()));
        });
      }
      this.emitProgress(transferred, total || transferred, started);

      const actual = sha256File(partial);
      if (actual !== pending.asset.sha256) {
        throw new Error(
          `checksum mismatch for ${path.basename(target)}: expected ${pending.asset.sha256}, got ${actual}`,
        );
      }

      fs.rmSync(target, { force: true });
      fs.renameSync(partial, target);
      this.downloaded = { version: pending.manifest.version, path: target };
      this.log(`v${pending.manifest.version} downloaded and verified (${actual.slice(0, 12)}…)`);
      this.onEvent?.({ type: "downloaded", version: pending.manifest.version });
      return { success: true, path: target };
    } catch (error) {
      fs.rmSync(partial, { force: true });
      const message = error instanceof Error ? error.message : String(error);
      this.log(`download failed: ${message}`);
      this.onEvent?.({ type: "error", message });
      return { success: false, error: message };
    } finally {
      this.inFlight = false;
    }
  }

  /**
   * Runs the verified installer for this platform. Windows is silent; macOS and
   * a non-AppImage Linux build open the package for the user to finish.
   */
  install(): { success: boolean; error?: string } {
    const downloaded = this.downloaded;
    if (!downloaded) return { success: false, error: "No downloaded update to install" };
    if (!fs.existsSync(downloaded.path)) {
      this.log(`installer vanished: ${downloaded.path}`);
      return {
        success: false,
        error: "The downloaded installer is missing. Download the update again.",
      };
    }
    this.log(`installing v${downloaded.version} from ${downloaded.path}`);

    try {
      if (this.platform === "win32") {
        this.installWindows(downloaded.path, downloaded.version);
        return { success: true };
      }
      if (this.platform === "darwin") {
        this.spawnImpl("open", [downloaded.path], { detached: true, stdio: "ignore" });
        this.quit();
        return { success: true };
      }
      const appImage = process.env.APPIMAGE;
      if (this.platform === "linux" && appImage && fs.existsSync(appImage)) {
        this.replaceAppImage(downloaded.path, appImage);
        return { success: true };
      }
      // .deb and friends need their package manager; show the file instead of
      // pretending the app can install it.
      this.spawnImpl("xdg-open", [path.dirname(downloaded.path)], {
        detached: true,
        stdio: "ignore",
      });
      return {
        success: false,
        error: "Install the downloaded package, then restart Neritium",
      };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.log(`install failed: ${message}`);
      return { success: false, error: message };
    }
  }

  /**
   * NSIS cannot replace an executable that is still running, and spawning the
   * installer before quitting makes the silent install fail on locked files.
   * A detached PowerShell script waits for this process to exit, runs the
   * verified installer with `/S`, then launches the updated app again.
   */
  private installWindows(installer: string, version: string): void {
    const script = path.join(this.downloadDir, "install-update.ps1");
    const logPath = path.join(this.downloadDir, "install.log");
    const relaunchArgsLiteral = process.argv
      .slice(1)
      .map((arg) => `'${arg.replace(/'/g, "''")}'`)
      .join(", ");
    fs.writeFileSync(
      script,
      [
        "$ErrorActionPreference = 'Stop'",
        "$neritiumPid = [int]$args[0]",
        "$installer = [string]$args[1]",
        "$app = [string]$args[2]",
        "$targetVersion = [string]$args[4]",
        "$log = Join-Path (Split-Path -Parent $installer) 'install.log'",
        "function Note($message) { $message | Out-File -FilePath $log -Append -Encoding utf8 }",
        "Note (\"script started \" + (Get-Date -Format o))",
        "$startedAtMs = [long]$args[3]",
        "$deadline = (Get-Date).AddMinutes(10)",
        "while ((Get-Date) -lt $deadline) {",
        "  $p = Get-Process -Id $neritiumPid -ErrorAction SilentlyContinue",
        "  if (-not $p) { break }",
        "  # Windows reuses PIDs aggressively: if the pid now belongs to a",
        "  # different process (start time far from ours), the app is gone.",
        "  $created = [DateTimeOffset]::FromUnixTimeMilliseconds($startedAtMs).LocalDateTime",
        "  if ([Math]::Abs(($p.StartTime - $created).TotalSeconds) -gt 15) { break }",
        "  Start-Sleep -Milliseconds 250",
        "}",
        "Note \"app closed; running silent installer\"",
        "# A silent assisted install has to name its target. Without /D it",
        "# removes the old files, registers the new version and writes nothing.",
        "# Install into the standard location the installer itself uses, or the",
        "# per-machine one when that is where this copy came from. Never use the",
        "# running exe's directory: NSIS can treat it as the old install, delete",
        "# it and stop.",
        "$perMachineDir = Join-Path ${env:ProgramFiles} 'Neritium'",
        "$installDir = if (Test-Path -LiteralPath (Join-Path $perMachineDir 'neritium.exe')) { $perMachineDir } else { Join-Path $env:LOCALAPPDATA 'Programs\\neritium' }",
        "$silentArgs = '/S /D=' + $installDir",
        "$exitCode = 1",
        "try {",
        "  $p = Start-Process -FilePath $installer -ArgumentList $silentArgs -Wait -PassThru",
        "  $exitCode = $p.ExitCode",
        "  Note (\"silent install exit code \" + $exitCode)",
        "} catch {",
        "  $exitCode = 1",
        "  Note (\"silent install threw: \" + $_.Exception.Message)",
        "}",
        "if ($exitCode -ne 0) {",
        "  Note \"retrying elevated (UAC prompt)\"",
        "  try {",
        "    Start-Process -FilePath $installer -ArgumentList $silentArgs -Verb RunAs -Wait",
        "    Note \"elevated install finished\"",
        "  } catch { Note (\"elevated install failed: \" + $_.Exception.Message) }",
        "}",
        "Start-Sleep -Milliseconds 750",
        "# The installer may have launched the app itself (runAfterFinish);",
        "# don't double-start that copy. Compare executable paths: another",
        "# Neritium install (or a dev instance) must not suppress this relaunch.",
        "$appPath = [System.IO.Path]::GetFullPath($app)",
        "$existing = Get-Process neritium -ErrorAction SilentlyContinue | Where-Object {",
        "  try { $_.Path -and ([System.IO.Path]::GetFullPath($_.Path) -ieq $appPath) } catch { $false }",
        "}",
        "if ($existing) { Note \"app already running after install\"; exit 0 }",
        "# The installer may write the new version to a different directory than",
        "# the old copy, so look at the standard locations too. Wrap the",
        "# pipeline in @(): one match unrolls to a string, and indexing that",
        "# string relaunches the drive letter 'C' instead of the app.",
        "$candidates = @(@(",
        "  (Join-Path $env:LOCALAPPDATA 'Programs\\neritium\\neritium.exe'),",
        "  (Join-Path ${env:ProgramFiles} 'Neritium\\neritium.exe'),",
        "  $app) | Where-Object { $_ -and (Test-Path -LiteralPath $_) })",
        "if ($candidates.Count -gt 0) {",
        "  # Prefer the copy that reports the version this run installed.",
        "  $updated = @($candidates | Where-Object {",
        "    # ProductVersion carries a trailing .0, so compare versions.",
        "    try { ([version](Get-Item -LiteralPath $_).VersionInfo.ProductVersion) -ge ([version]$targetVersion) } catch { $false }",
        "  })",
        "  $relaunchPath = if ($updated.Count -gt 0) { $updated[0] } else { $candidates[0] }",
        "  if ($updated.Count -eq 0) { Note (\"installer did not update any known exe to \" + $targetVersion) }",
        "  Note (\"relaunching \" + $relaunchPath)",
        "  # Keep the launch arguments (for example an isolated --user-data-dir),",
        "  # otherwise the app restarts against a different profile than it had.",
        "  $relaunchArgs = @(" + relaunchArgsLiteral + ")",
        "  if ($relaunchArgs.Count -gt 0) {",
        "    $argLine = ($relaunchArgs | ForEach-Object { if ($_ -match '\\s') { '\"' + $_ + '\"' } else { $_ } }) -join ' '",
        "    Note (\"relaunch args \" + $argLine)",
        "    Start-Process -FilePath $relaunchPath -ArgumentList $argLine",
        "  } else {",
        "    Start-Process -FilePath $relaunchPath",
        "  }",
        "} else { Note \"no installed exe found to relaunch\" }",
        "",
      ].join("\n"),
      "utf8",
    );
    // Detached powershell.exe exits 0 without running the script on Windows,
    // and a non-detached child is killed when Electron quits. A detached
    // wscript launcher starts PowerShell through the shell and survives both,
    // so the script is still alive to wait for this process and install.
    // Do not quit on the spawn event either — wait for the script's first log
    // line (a fresh file, so a previous install cannot signal readiness) and
    // surface an error instead of quitting into a silent no-op.
    fs.rmSync(logPath, { force: true });
    const launcher = path.join(this.downloadDir, "launch-install.vbs");
    const vbsQuote = (value: string) => value.replace(/"/g, '""');
    fs.writeFileSync(
      launcher,
      [
        'Set sh = CreateObject("WScript.Shell")',
        `sh.Run "powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -WindowStyle Hidden -File " & Chr(34) & "${vbsQuote(script)}" & Chr(34) & " ${process.pid} " & Chr(34) & "${vbsQuote(installer)}" & Chr(34) & " " & Chr(34) & "${vbsQuote(process.execPath)}" & Chr(34) & " ${this.startedAtMs} " & Chr(34) & "${vbsQuote(version)}" & Chr(34), 0, False`,
        "",
      ].join("\r\n"),
      "utf8",
    );
    const child = this.spawnImpl("wscript.exe", [launcher], {
      detached: true,
      stdio: "ignore",
      windowsHide: true,
    }) as
      | { on?: (event: string, listener: () => void) => void; unref?: () => void }
      | undefined;
    const failureMessage =
      "The installer did not start. Download the update again, or install it from the releases page.";
    let settled = false;
    let readyPoll: NodeJS.Timeout | undefined;
    let deadline: NodeJS.Timeout | undefined;
    const clearTimers = () => {
      if (readyPoll) clearInterval(readyPoll);
      if (deadline) clearTimeout(deadline);
    };
    const finish = () => {
      if (settled) return;
      settled = true;
      clearTimers();
      this.quit();
    };
    const fail = (message: string) => {
      if (settled) return;
      settled = true;
      clearTimers();
      this.log(`install failed: ${message}`);
      this.onEvent?.({ type: "install-error", message });
    };
    if (child && typeof child.on === "function") {
      child.on("spawn", () => {
        child.unref?.();
        readyPoll = setInterval(() => {
          let body = "";
          try {
            body = fs.readFileSync(logPath, "utf8");
          } catch {}
          if (body.includes("script started")) finish();
        }, 100);
        readyPoll.unref?.();
      });
      child.on("error", () => fail(failureMessage));
      deadline = setTimeout(() => fail(failureMessage), this.installReadyTimeoutMs);
      deadline.unref?.();
    } else {
      // A stub without process events (tests) has nothing to wait for.
      finish();
    }
  }

  /**
   * An AppImage cannot overwrite itself while it runs: a detached script waits
   * for this process to exit, swaps the file and relaunches it.
   */
  private replaceAppImage(downloaded: string, appImage: string): void {
    const script = path.join(this.downloadDir, "swap-appimage.sh");
    fs.chmodSync(downloaded, 0o755);
    fs.writeFileSync(
      script,
      [
        "#!/bin/sh",
        `while kill -0 ${process.pid} 2>/dev/null; do sleep 0.3; done`,
        `mv -f "${downloaded}" "${appImage}"`,
        `chmod +x "${appImage}"`,
        `exec "${appImage}" >/dev/null 2>&1 &`,
        "",
      ].join("\n"),
      { mode: 0o755 },
    );
    this.spawnImpl("/bin/sh", [script], { detached: true, stdio: "ignore" });
    this.quit();
  }

  private emitProgress(transferred: number, total: number, started: number): void {
    const elapsed = Math.max(1, Date.now() - started) / 1000;
    this.onEvent?.({
      type: "progress",
      percent: total > 0 ? Math.min(100, Math.round((transferred / total) * 1000) / 10) : 0,
      transferred,
      total,
      bytesPerSecond: Math.round(transferred / elapsed),
    });
  }
}
