import { app } from "electron";
import path from "node:path";
import fs from "node:fs";
import { pathToFileURL } from "node:url";
import { ipcMain } from "electron";
import { execFile, spawn } from "node:child_process";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import { promisify } from "node:util";
import { getApiBaseUrl } from "../src/shared/api/baseUrl";

/**
 * Stem cache (main process).
 *
 * Separated stems are expensive to produce, so they are written once under
 * `userData/stems/<trackId>/` and reused on every later play. The renderer only
 * receives local file paths: it never re-downloads, and nothing is kept in
 * memory between sessions.
 *
 * Downloading happens here rather than in the renderer because stem hosts are
 * arbitrary and would otherwise be at the mercy of CORS.
 */

export interface StemInput {
  name: string;
  url: string;
}

export interface CachedStem {
  name: string;
  path: string;
}

/**
 * The renderer feeds these paths straight into `HTMLAudioElement.src`, so
 * they must be URLs. An absolute OS path ("C:\\Users\\...") is parsed as a
 * relative URL and never loads: which made every cached stem silent.
 */
function toRendererStems(stems: CachedStem[]): CachedStem[] {
  return stems.map((stem) => ({ name: stem.name, path: pathToFileURL(stem.path).href }));
}

const STEM_NAMES = new Set(["vocals", "drums", "bass", "other"]);

function safeId(trackId: string): string {
  const id = trackId.replace(/[^A-Za-z0-9_-]/g, "_").slice(0, 80);
  // Never resolve to the `stems` root itself: clearing an empty id would
  // otherwise delete every cached track.
  return id || "_";
}

function stemDir(trackId: string): string {
  return path.join(app.getPath("userData"), "stems", safeId(trackId));
}

function extensionFor(url: string, contentType: string | null): string {
  const type = (contentType || "").toLowerCase();
  if (type.includes("webm")) return "weba";
  if (type.includes("mpeg") || type.includes("mp3")) return "mp3";
  if (type.includes("ogg")) return "ogg";
  if (type.includes("wav")) return "wav";
  const match = /\.(m4a|mp3|ogg|wav|weba|webm|flac)(?:\?|$)/i.exec(url);
  return match ? match[1].toLowerCase() : "m4a";
}

const AUDIO_USER_AGENT =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36";
const MAX_AUDIO_BYTES = 200 * 1024 * 1024;

/**
 * Streams a remote file to disk and returns its content type.
 *
 * `arrayBuffer()` on a 200 MB track doubles peak memory and stalls the main
 * process while it lands; the media element only ever reads the file anyway.
 */
async function downloadToFile(url: string, destination: string): Promise<string | null> {
  const response = await fetch(url, {
    headers: {
      // The same browser identity the playback path uses; YouTube's CDN
      // answers a bare Node fetch with 403.
      "user-agent": AUDIO_USER_AGENT,
      accept: "audio/*,*/*;q=0.8",
    },
  });
  if (!response.ok) {
    throw new Error(`Could not fetch the audio (HTTP ${response.status}).`);
  }
  const declared = Number(response.headers.get("content-length") ?? "");
  if (Number.isFinite(declared) && declared > MAX_AUDIO_BYTES) {
    throw new Error("The audio is larger than this app accepts.");
  }
  if (!response.body) throw new Error("The audio response was empty.");

  let size = 0;
  const limit = new Transform({
    transform(chunk: Buffer, _encoding, callback) {
      size += chunk.length;
      if (size > MAX_AUDIO_BYTES) {
        callback(new Error("The audio is larger than this app accepts."));
        return;
      }
      callback(null, chunk);
    },
  });

  try {
    await pipeline(
      Readable.fromWeb(response.body as unknown as Parameters<typeof Readable.fromWeb>[0]),
      limit,
      fs.createWriteStream(destination),
    );
    if (size === 0) throw new Error("The audio was empty.");
  } catch (error) {
    fs.rmSync(destination, { force: true });
    throw error;
  }
  return response.headers.get("content-type");
}

/**
 * Writes a finished stem set through a staging directory, then swaps it in.
 * A failure or crash mid-copy cannot leave two stems that later look like a
 * complete cache entry.
 */
function commitStems(trackId: string, write: (stagingDir: string) => void): void {
  const target = stemDir(trackId);
  const staging = `${target}.staging-${process.pid}-${Date.now()}`;
  fs.rmSync(staging, { recursive: true, force: true });
  fs.mkdirSync(staging, { recursive: true });
  try {
    write(staging);
    fs.rmSync(target, { recursive: true, force: true });
    fs.renameSync(staging, target);
  } catch (error) {
    fs.rmSync(staging, { recursive: true, force: true });
    throw error;
  }
}

/** Demucs is memory-hungry; running one separation at a time keeps the app stable. */
let separationChain: Promise<unknown> = Promise.resolve();

function queueSeparation<T>(task: () => Promise<T>): Promise<T> {
  const run = separationChain.then(task, task);
  separationChain = run.then(
    () => undefined,
    () => undefined,
  );
  return run;
}

/** Existing stems for a track, or [] when it has never been separated. */
export function cachedStems(trackId: string): CachedStem[] {
  const dir = stemDir(trackId);
  if (!fs.existsSync(dir)) return [];
  const found: CachedStem[] = [];
  for (const entry of fs.readdirSync(dir)) {
    const parsed = path.parse(entry);
    if (!STEM_NAMES.has(parsed.name)) continue;
    // An interrupted download leaves `<stem>.part`; it is not playable and
    // must not count as a cached stem.
    if (!parsed.ext || parsed.ext === ".part") continue;
    found.push({ name: parsed.name, path: path.join(dir, entry) });
  }
  return found.sort((a, b) => a.name.localeCompare(b.name));
}

/**
 * Downloads any missing stem files and returns all four paths. Already-cached
 * stems are never fetched again.
 */
export async function ensureStems(
  trackId: string,
  stems: StemInput[],
): Promise<{ stems: CachedStem[]; cached: string[]; downloaded: string[] }> {
  const dir = stemDir(trackId);
  fs.mkdirSync(dir, { recursive: true });
  const before = new Set(cachedStems(trackId).map((stem) => stem.name));

  // Four independent files: fetching them together is the difference between
  // ~4× the download time and one round trip on a cold cache.
  const downloaded = await Promise.all(
    stems
      .filter(
        (stem) =>
          STEM_NAMES.has(stem.name) &&
          !before.has(stem.name) &&
          /^https?:\/\//i.test(stem.url),
      )
      .map(async (stem) => {
        const temp = path.join(dir, `${stem.name}.${process.pid}-${Date.now()}.part`);
        try {
          const contentType = await downloadToFile(stem.url, temp);
          fs.renameSync(temp, path.join(dir, `${stem.name}.${extensionFor(stem.url, contentType)}`));
        } catch (error) {
          fs.rmSync(temp, { force: true });
          throw new Error(
            `Stem "${stem.name}" download failed: ${
              error instanceof Error ? error.message : String(error)
            }`,
          );
        }
        return stem.name;
      }),
  );

  return {
    stems: cachedStems(trackId),
    cached: [...before],
    downloaded,
  };
}

/** Deletes cached stems for one track (or all of them). */
export function clearStems(trackId?: string): boolean {
  try {
    if (trackId) {
      fs.rmSync(stemDir(trackId), { recursive: true, force: true });
    } else {
      fs.rmSync(path.join(app.getPath("userData"), "stems"), { recursive: true, force: true });
    }
    return true;
  } catch {
    return false;
  }
}

export function registerStemCacheIpc(): void {
  ipcMain.handle("stems:cached", (_event, trackId: unknown) =>
    typeof trackId === "string" ? toRendererStems(cachedStems(trackId)) : [],
  );

  ipcMain.handle("stems:ensure", async (_event, trackId: unknown, stems: unknown) => {
    if (typeof trackId !== "string" || !Array.isArray(stems)) {
      return { ok: false as const, error: "A track id and stem list are required." };
    }
    try {
      const result = await ensureStems(
        trackId,
        stems.filter(
          (stem): stem is StemInput =>
            Boolean(stem) &&
            typeof (stem as StemInput).name === "string" &&
            typeof (stem as StemInput).url === "string",
        ),
      );
      return { ok: true as const, ...result, stems: toRendererStems(result.stems) };
    } catch (error) {
      return {
        ok: false as const,
        error: error instanceof Error ? error.message : "Could not cache stems",
      };
    }
  });

  ipcMain.handle("stems:clear", (_event, trackId: unknown) =>
    clearStems(typeof trackId === "string" ? trackId : undefined),
  );
}

/**
 * Separation through the hosted Demucs API.
 *
 * That service takes a base64 song and returns four base64 mp3s inline, so the
 * work happens here in the main process: the renderer never handles multi-MB
 * payloads, nothing has to pass through the Worker's body limits, and the files
 * land in the cache directory so a track is separated exactly once.
 */

/** Override with LINER_DEMUCS_ENDPOINT; this is the public demo instance. */
const DEFAULT_DEMUCS_ENDPOINT = "https://demucs-api-hwbhnojdya-uc.a.run.app";
const DEMUCS_TIMEOUT_MS = 10 * 60 * 1000;
const LOCAL_DEMUCS_TIMEOUT_MS = 15 * 60 * 1000;
const execFileAsync = promisify(execFile);

/**
 * Test seam: every process execution the stems feature performs routes through
 * these two, so unit tests can fake python/demucs without fighting vi.mock's
 * builtin-module limits.
 */
export const processImpls = {
  exec: execFileAsync,
  spawn,
};

/**
 * Local Demucs (the real implementation of stem separation).
 *
 * When the `demucs` CLI is installed, separation runs on this machine: the
 * track is downloaded, split by `htdemucs` into vocals/drums/bass/other, and
 * the four stems land in the same on-disk cache the mixer already reads. No
 * account, no service and no upload: the audio never leaves the computer.
 *
 * `NERITIUM_DEMUCS_PATH` points at a specific executable (a venv, a wrapper);
 * otherwise `demucs` is looked up on PATH, then in the Python interpreter's
 * scripts dir: a pip install puts `demucs.exe` there and that dir is often NOT
 * on this process's PATH. A miss is retried after a minute so installing
 * Demucs while the app is open does not require a restart.
 */
let demucsProbe: Promise<string | null> | null = null;

function demucsCandidates(): string[] {
  const configured = process.env.NERITIUM_DEMUCS_PATH?.trim();
  return configured ? [configured] : ["demucs"];
}

async function probeDemucs(): Promise<string | null> {
  for (const candidate of demucsCandidates()) {
    try {
      await processImpls.exec(candidate, ["--version"], { timeout: 8_000, windowsHide: true });
      return candidate;
    } catch {
      // Try the next candidate.
    }
  }
  if (demucsCandidates().length === 1 && !process.env.NERITIUM_DEMUCS_PATH) {
    const viaPython = await demucsViaPython();
    if (viaPython) return viaPython;
  }
  return null;
}

/** Resolves the pip console script through the interpreter's scripts dir. */
async function demucsViaPython(): Promise<string | null> {
  const python = await findPython();
  if (!python) return null;
  const pyArgs = python === "py" ? ["-3"] : [];
  try {
    const { stdout } = await processImpls.exec(
      python,
      [...pyArgs, "-c", "import sysconfig; print(sysconfig.get_path('scripts'))"],
      { timeout: 10_000, windowsHide: true },
    );
    const runner = path.join(stdout.trim(), process.platform === "win32" ? "demucs.exe" : "demucs");
    await processImpls.exec(runner, ["--version"], { timeout: 8_000, windowsHide: true });
    return runner;
  } catch {
    return null;
  }
}

/** Path/command of a usable local Demucs, or null when it is not installed. */
export function findDemucs(): Promise<string | null> {
  if (!demucsProbe) {
    demucsProbe = probeDemucs().then((found) => {
      if (!found) {
        const retry = setTimeout(() => {
          demucsProbe = null;
        }, 60_000);
        retry.unref?.();
      }
      return found;
    });
  }
  return demucsProbe;
}

async function findPython(): Promise<string | null> {
  for (const candidate of ["python", "python3", "py"]) {
    try {
      await processImpls.exec(candidate, ["--version"], { timeout: 8_000, windowsHide: true });
      return candidate;
    } catch {
      // Try the next candidate.
    }
  }
  return null;
}

const DEMUCS_INSTALL_TIMEOUT_MS = 30 * 60 * 1000;

/**
 * One background install attempt per app run. Runs ~30 s after launch so a
 * cold start is never competing with it, and stays a no-op when Demucs is
 * already usable or no Python is present (the endpoint-first chain covers
 * those machines).
 */
let installStarted = false;
export async function ensureDemucsInstalled(): Promise<string | null> {
  if (installStarted) return null;
  installStarted = true;
  if (await findDemucs()) return null;
  return installDemucs();
}

/**
 * Installs Demucs into the machine's Python environment (one-time; the torch
 * wheel alone is roughly 2 GB). Returns the demucs runner path, or null when
 * no usable Python exists. The console script lands in the interpreter's
 * scripts dir, which is often NOT on this process's PATH (fresh installs), so
 * the runner is resolved through sysconfig instead of a bare command name.
 */
export async function installDemucs(): Promise<string | null> {
  const python = await findPython();
  if (!python) return null;
  const pyArgs = python === "py" ? ["-3"] : [];
  for (const args of [[], ["--user"]]) {
    try {
      await processImpls.exec(python, [...pyArgs, "-m", "pip", "install", ...args, "demucs"], {
        timeout: DEMUCS_INSTALL_TIMEOUT_MS,
        windowsHide: true,
      });
      break;
    } catch {
      // Some environments (PEP 668, no user site) refuse the first form.
    }
  }
  try {
    const { stdout } = await processImpls.exec(
      python,
      [
        ...pyArgs,
        "-c",
        "import sysconfig; print(sysconfig.get_path('scripts'))",
      ],
      { timeout: 10_000, windowsHide: true },
    );
    const scriptsDir = stdout.trim();
    const runner = path.join(scriptsDir, process.platform === "win32" ? "demucs.exe" : "demucs");
    if (fs.existsSync(runner)) {
      return runner;
    }
  } catch {
    // Fall through to a PATH probe.
  }
  // The probe cache may still hold the pre-install "not found".
  demucsProbe = null;
  return findDemucs();
}

async function downloadAudioFile(audioUrl: string, destination: string): Promise<void> {
  try {
    await downloadToFile(audioUrl, destination);
  } catch (error) {
    throw new Error(
      `Could not fetch the track audio: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
}

function runDemucs(runner: string, input: string, outDir: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = processImpls.spawn(runner, ["-n", "htdemucs", "-o", outDir, input], {
      windowsHide: true,
    });
    let stderr = "";
    const timer = setTimeout(() => {
      child.kill();
      reject(new Error("Local Demucs timed out after 15 minutes."));
    }, LOCAL_DEMUCS_TIMEOUT_MS);
    child.stderr?.on("data", (chunk: Buffer) => {
      stderr = (stderr + chunk.toString()).slice(-4_000);
    });
    child.on("error", (error) => {
      clearTimeout(timer);
      reject(new Error(`Could not run demucs: ${error.message}`));
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      if (code === 0) resolve();
      else reject(new Error(`Demucs exited with code ${code}${stderr ? `: ${stderr.trim()}` : ""}`));
    });
  });
}

/**
 * Separates with the local CLI and copies the four stems into the cache.
 * Demucs writes `<outDir>/htdemucs/<input name>/<stem>.wav`; any of the four
 * names it produces is cached, so a model that only finds three stems still
 * yields a usable mixer.
 */
export async function separateWithLocalDemucs(
  trackId: string,
  audioUrl: string,
  runner: string,
): Promise<CachedStem[]> {
  if (!/^https?:\/\//i.test(audioUrl)) {
    throw new Error("A playable audio URL is required for separation.");
  }
  const workDir = fs.mkdtempSync(path.join(app.getPath("temp"), "neritium-demucs-"));
  try {
    // Keep a real extension: torchaudio/ffmpeg sniffers are unreliable on an
    // extension-less stream, and Demucs needs to load the file before splitting.
    const input = path.join(workDir, `input${extensionFor(audioUrl, null)}`);
    await downloadAudioFile(audioUrl, input);
    const outDir = path.join(workDir, "out");
    await runDemucs(runner, input, outDir);

    const modelDir = path.join(outDir, "htdemucs");
    commitStems(trackId, (staging) => {
      let written = 0;
      if (fs.existsSync(modelDir)) {
        for (const entry of fs.readdirSync(modelDir)) {
          const folder = path.join(modelDir, entry);
          if (!fs.statSync(folder).isDirectory()) continue;
          for (const file of fs.readdirSync(folder)) {
            const name = path.parse(file).name;
            if (!STEM_NAMES.has(name)) continue;
            fs.copyFileSync(
              path.join(folder, file),
              path.join(staging, `${name}${path.extname(file)}`),
            );
            written += 1;
          }
        }
      }
      if (written < 2) throw new Error("Demucs produced fewer than two stems.");
    });
    return cachedStems(trackId);
  } finally {
    fs.rmSync(workDir, { recursive: true, force: true });
  }
}

function demucsEndpoint(): string {
  const configured = process.env.LINER_DEMUCS_ENDPOINT?.trim();
  return (configured && /^https?:\/\//i.test(configured) ? configured : DEFAULT_DEMUCS_ENDPOINT).replace(
    /\/+$/,
    "",
  );
}

function hasConfiguredDemucsEndpoint(): boolean {
  const configured = process.env.LINER_DEMUCS_ENDPOINT?.trim();
  return Boolean(configured && /^https?:\/\//i.test(configured));
}

interface DemucsResponse {
  drums?: string;
  bass?: string;
  other?: string;
  vocals?: string;
}

/**
 * Separation through the app's own backend (`POST /v1/tracks/:id/stems`).
 * The backend fronts whatever Demucs service the deployment configured
 * (STEMS_SERVICE_URL) and hands back stem URLs; they are downloaded into the
 * same on-disk cache local Demucs fills. This is the fallback for machines
 * without the CLI: the old public /predict demo this slot used to call is
 * gone (it answers 404), so the backend is the supported path.
 */
export async function separateViaBackend(trackId: string, audioUrl: string): Promise<CachedStem[]> {
  if (!/^https?:\/\//i.test(audioUrl)) {
    throw new Error("A playable audio URL is required for separation.");
  }
  const response = await fetch(
    `${getApiBaseUrl()}/v1/tracks/${encodeURIComponent(trackId)}/stems`,
    {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ audioUrl }),
    },
  );
  if (response.status === 501) {
    throw new Error("This server has no stem separation configured (STEMS_SERVICE_URL).");
  }
  if (!response.ok) {
    const detail = await response.text().catch(() => "");
    throw new Error(
      `Stem separation failed (HTTP ${response.status})${detail ? `: ${detail.slice(0, 160)}` : ""}`,
    );
  }
  const payload = (await response.json().catch(() => ({}))) as {
    stems?: { name?: unknown; url?: unknown }[];
  };
  const byName = new Map<string, string>();
  for (const stem of payload.stems ?? []) {
    if (typeof stem?.url !== "string" || !/^https?:\/\//i.test(stem.url)) continue;
    const name = typeof stem.name === "string" && STEM_NAMES.has(stem.name) ? stem.name : "other";
    if (!byName.has(name)) byName.set(name, stem.url);
  }
  if (byName.size < 2) {
    throw new Error("The server's separation service returned fewer than two stems.");
  }

  // Download the complete set into a temp dir first; a failure mid-way must
  // not leave a half-written cache entry that later reads as complete.
  const workDir = `${stemDir(trackId)}.download-${process.pid}-${Date.now()}`;
  fs.mkdirSync(workDir, { recursive: true });
  try {
    const files = await Promise.all(
      [...byName.entries()].map(async ([name, url]) => {
        const dest = path.join(workDir, `${name}.${extensionFor(url, null)}`);
        await downloadToFile(url, dest);
        return dest;
      }),
    );
    commitStems(trackId, (staging) => {
      for (const file of files) {
        fs.copyFileSync(file, path.join(staging, path.basename(file)));
      }
    });
  } finally {
    fs.rmSync(workDir, { recursive: true, force: true });
  }
  return cachedStems(trackId);
}

export async function separateWithDemucs(
  trackId: string,
  audioUrl: string,
  endpoint = demucsEndpoint(),
): Promise<CachedStem[]> {
  if (!/^https?:\/\//i.test(audioUrl)) {
    throw new Error("A playable audio URL is required for separation.");
  }

  const audioResponse = await fetch(audioUrl, {
    headers: {
      "user-agent": AUDIO_USER_AGENT,
      accept: "audio/*,*/*;q=0.8",
    },
  });
  if (!audioResponse.ok) {
    throw new Error(`Could not fetch the track audio (HTTP ${audioResponse.status})`);
  }
  const declared = Number(audioResponse.headers.get("content-length") ?? "");
  if (Number.isFinite(declared) && declared > MAX_AUDIO_BYTES) {
    throw new Error("The track audio is larger than this app accepts.");
  }
  const audioBytes = Buffer.from(await audioResponse.arrayBuffer());
  if (audioBytes.byteLength === 0) throw new Error("The track audio was empty.");
  if (audioBytes.byteLength > MAX_AUDIO_BYTES) {
    throw new Error("The track audio is larger than this app accepts.");
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), DEMUCS_TIMEOUT_MS);
  let payload: DemucsResponse;
  try {
    const response = await fetch(`${endpoint}/predict`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ instances: [{ b64: audioBytes.toString("base64") }] }),
      signal: controller.signal,
    });
    if (!response.ok) {
      const detail = await response.text().catch(() => "");
      throw new Error(
        `Demucs returned HTTP ${response.status}${detail ? `: ${detail.slice(0, 160)}` : ""}`,
      );
    }
    payload = (await response.json()) as DemucsResponse;
  } finally {
    clearTimeout(timer);
  }

  commitStems(trackId, (staging) => {
    let written = 0;
    for (const name of ["vocals", "drums", "bass", "other"] as const) {
      const encoded = payload[name];
      if (typeof encoded !== "string" || encoded.length === 0) continue;
      const bytes = Buffer.from(encoded, "base64");
      if (bytes.byteLength === 0) continue;
      fs.writeFileSync(path.join(staging, `${name}.mp3`), bytes);
      written += 1;
    }
    if (written < 2) throw new Error("Demucs returned fewer than two stems.");
  });
  return cachedStems(trackId);
}

export function registerDemucsIpc(): void {
  ipcMain.handle(
    "stems:separate",
    async (_event, trackId: unknown, audioUrl: unknown, endpoint: unknown) => {
      if (typeof trackId !== "string" || typeof audioUrl !== "string") {
        return { ok: false as const, error: "A track id and audio URL are required." };
      }

      // One Demucs process at a time: two concurrent runs can exhaust memory
      // on a laptop and make both fail.
      return queueSeparation(async () => {
        // A track is separated exactly once: reuse the cache before spending
        // minutes (local) or a large upload (remote) on it again.
        const alreadyCached = cachedStems(trackId);
        if (alreadyCached.length >= 2) {
          return { ok: true as const, stems: toRendererStems(alreadyCached), cached: true as const };
        }

        // The deployment's endpoint first: no local Python, no 2 GB download,
        // and the server's GPU-class setup beats a laptop CPU. If it is not
        // available, fall back to a local Demucs: installed on the fly the
        // first time this machine needs it. The base64 /predict shape stays as
        // a last resort for an explicitly configured LINER_DEMUCS_ENDPOINT:
        // the default instance behind it is retired (404), so it is skipped
        // unless the user points somewhere.
        let backendMessage: string | null = null;
        try {
          const stems = await separateViaBackend(trackId, audioUrl);
          return { ok: true as const, stems: toRendererStems(stems), cached: false as const };
        } catch (backendError) {
          backendMessage =
            backendError instanceof Error ? backendError.message : String(backendError);
        }

        let runner = await findDemucs();
        if (!runner) runner = await installDemucs();
        if (runner) {
          try {
            const stems = await separateWithLocalDemucs(trackId, audioUrl, runner);
            return { ok: true as const, stems: toRendererStems(stems), cached: false as const };
          } catch (localError) {
            const localMessage =
              localError instanceof Error ? localError.message : "Local Demucs failed";
            return {
              ok: false as const,
              error: `${backendMessage} / local separation also failed: ${localMessage}`,
            };
          }
        }

        if (hasConfiguredDemucsEndpoint()) {
          try {
            const stems = await separateWithDemucs(trackId, audioUrl, demucsEndpoint());
            return { ok: true as const, stems: toRendererStems(stems), cached: false as const };
          } catch (remoteError) {
            return {
              ok: false as const,
              error: `${backendMessage} / hosted separation also failed: ${
                remoteError instanceof Error ? remoteError.message : String(remoteError)
              }`,
            };
          }
        }

        return {
          ok: false as const,
          error: `${backendMessage}. Local separation needs Python with Demucs (pip install demucs): none was found on this machine.`,
        };
      });
    },
  );
}
