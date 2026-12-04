import { spawn } from "node:child_process";
import fs from "node:fs";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";

/**
 * Demucs runner + on-disk cache.
 *
 * Stems are cached per track id (`<cacheDir>/<trackId>/vocals.wav`), exactly like
 * the Electron main process does, because separation costs minutes of CPU and
 * the audio URL the caller passes is a short-lived signed stream URL: keying the
 * cache on that URL would guarantee a cache miss on every request.
 */

export const STEM_NAMES = ["vocals", "drums", "bass", "other"];
const STEM_NAME_SET = new Set(STEM_NAMES);
const SAFE_TRACK_ID = /^[A-Za-z0-9_-]{1,80}$/;
const AUDIO_EXTENSIONS = new Set([
  "m4a",
  "mp3",
  "ogg",
  "wav",
  "weba",
  "webm",
  "flac",
  "opus",
  "aac",
  "mp4",
]);

const AUDIO_USER_AGENT =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36";

export class StemError extends Error {
  /**
   * @param {"invalid_input" | "demucs_missing" | "separate_failed" | "cancelled"} code
   * @param {string} message
   * @param {number} status
   */
  constructor(code, message, status = 502) {
    super(message);
    this.name = "StemError";
    this.code = code;
    this.status = status;
  }
}

/** Filesystem-safe id; also used as the URL path segment for cached stems. */
export function safeTrackId(trackId) {
  const slug = String(trackId ?? "")
    .trim()
    .replace(/[^A-Za-z0-9_-]/g, "_")
    .slice(0, 80);
  if (!SAFE_TRACK_ID.test(slug)) {
    throw new StemError("invalid_input", "A usable trackId is required.", 400);
  }
  return slug;
}

function extensionFor(url, contentType, fallback = "m4a") {
  const type = String(contentType ?? "").toLowerCase();
  if (type.includes("webm")) return "weba";
  if (type.includes("ogg")) return "ogg";
  if (type.includes("wav")) return "wav";
  if (type.includes("flac")) return "flac";
  if (type.includes("mp4") || type.includes("m4a") || type.includes("aac")) return "m4a";
  if (type.includes("mpeg") || type.includes("mp3")) return "mp3";
  try {
    const ext = path.extname(new URL(url).pathname).slice(1).toLowerCase();
    if (AUDIO_EXTENSIONS.has(ext)) return ext;
  } catch {
    // not a parsable URL; fall back below
  }
  return fallback;
}

/** Walks a directory tree without following symlinks. */
function walkFiles(dir, found = []) {
  let entries;
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return found;
  }
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walkFiles(full, found);
    else if (entry.isFile()) found.push(full);
  }
  return found;
}

/**
 * Finds this run's stems under Demucs' `<out>/<model>/<track>/<stem>.<ext>`
 * layout. Only the four mixer names are collected, preferring WAV when a model
 * writes several encodings.
 */
export function findStems(outDir) {
  const byName = new Map();
  for (const file of walkFiles(outDir)) {
    const base = path.parse(file).name.toLowerCase();
    if (!STEM_NAME_SET.has(base)) continue;
    const ext = path.extname(file).toLowerCase();
    const previous = byName.get(base);
    if (!previous || (previous.ext !== ".wav" && ext === ".wav")) {
      byName.set(base, { name: base, ext, file });
    }
  }
  return STEM_NAMES.filter((name) => byName.has(name)).map((name) => byName.get(name));
}

/** Runs at most `limit` jobs at once; Demucs is memory-hungry per process. */
class Semaphore {
  constructor(limit) {
    this.limit = limit;
    this.active = 0;
    this.waiters = [];
  }

  async run(task) {
    if (this.active >= this.limit) {
      await new Promise((resolve) => this.waiters.push(resolve));
    }
    this.active += 1;
    try {
      return await task();
    } finally {
      this.active -= 1;
      this.waiters.shift()?.();
    }
  }
}

export class StemSeparator {
  /**
   * @param {ReturnType<import("./config.js").loadConfig>} config
   * @param {(message: string) => void} [log]
   */
  constructor(config, log = () => {}) {
    this.config = config;
    this.log = log;
    this.semaphore = new Semaphore(config.maxConcurrent);
    /** @type {Map<string, Promise<{trackId: string, stems: unknown[], cached: boolean}>>} */
    this.inFlight = new Map();
    fs.mkdirSync(config.cacheDir, { recursive: true });
  }

  /** `<cacheDir>/<trackId>` — the directory `/stems/<trackId>/…` serves from. */
  jobDir(trackId) {
    return path.join(this.config.cacheDir, safeTrackId(trackId));
  }

  /** Already-separated stems for a track, in mixer order. */
  cachedStems(trackId) {
    const dir = this.jobDir(trackId);
    if (!fs.existsSync(dir)) return [];
    const found = [];
    for (const entry of fs.readdirSync(dir)) {
      const parsed = path.parse(entry);
      const name = parsed.name.toLowerCase();
      if (!STEM_NAME_SET.has(name)) continue;
      found.push({
        name,
        ext: parsed.ext.toLowerCase(),
        file: entry,
        path: path.join(dir, entry),
      });
    }
    return STEM_NAMES.filter((name) => found.some((stem) => stem.name === name))
      .map((name) => found.find((stem) => stem.name === name));
  }

  /**
   * Copies a finished separation into the cache atomically.
   *
   * Stems are staged in a sibling directory and renamed into place, so a crash
   * (or a full disk) can never leave a half-written track that later requests
   * mistake for a complete cache entry.
   */
  async commitStems(trackId, stems) {
    const target = this.jobDir(trackId);
    const staging = `${target}.staging-${process.pid}-${Date.now()}`;
    await fsp.rm(staging, { recursive: true, force: true });
    await fsp.mkdir(staging, { recursive: true });
    try {
      await Promise.all(
        stems.map((stem) =>
          fsp.copyFile(stem.file, path.join(staging, `${stem.name}${stem.ext}`)),
        ),
      );
      await fsp.rm(target, { recursive: true, force: true });
      await fsp.rename(staging, target);
    } catch (error) {
      await fsp.rm(staging, { recursive: true, force: true }).catch(() => undefined);
      throw error;
    }
  }

  /**
   * Separates `audioUrl` into the four stems, or returns the cached ones.
   * Concurrent requests for the same track share one job.
   */
  async separate({ trackId, audioUrl, signal }) {
    const id = safeTrackId(trackId);
    const cached = this.cachedStems(id);
    if (cached.length >= 2) return { trackId: id, stems: cached, cached: true };

    const running = this.inFlight.get(id);
    if (running) return running;

    const job = this.semaphore
      .run(() => this.runJob(id, audioUrl, signal))
      .finally(() => this.inFlight.delete(id));
    this.inFlight.set(id, job);
    return job;
  }

  async runJob(id, audioUrl, signal) {
    // Another request may have finished while this one waited in the queue.
    const cached = this.cachedStems(id);
    if (cached.length >= 2) return { trackId: id, stems: cached, cached: true };

    const workDir = await fsp.mkdtemp(path.join(os.tmpdir(), "neritium-stems-"));
    try {
      this.log(`separating ${id}`);
      const download = path.join(workDir, "audio");
      const ext = await this.downloadAudio(audioUrl, download, signal);
      // Keep a real extension: Demucs sniffs the container before decoding.
      const input = path.join(workDir, `audio.${ext}`);
      await fsp.rename(download, input);

      const outDir = path.join(workDir, "out");
      await fsp.mkdir(outDir, { recursive: true });
      await this.runDemucs(input, outDir, signal);

      const stems = findStems(outDir);
      if (stems.length < 2) {
        throw new StemError(
          "separate_failed",
          "Demucs produced fewer than two stems; check the service logs.",
        );
      }

      await this.commitStems(id, stems);
      this.log(`cached ${stems.length} stems for ${id}`);
      return { trackId: id, stems: this.cachedStems(id), cached: false };
    } finally {
      await fsp.rm(workDir, { recursive: true, force: true }).catch(() => undefined);
    }
  }

  /** Downloads the playable stream; returns the extension to save it under. */
  async downloadAudio(url, destination, signal) {
    if (!/^https?:\/\//i.test(String(url ?? ""))) {
      throw new StemError("invalid_input", "audioUrl must be an http(s) URL.", 400);
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.config.downloadTimeoutMs);
    const onAbort = () => controller.abort();
    if (signal) {
      if (signal.aborted) controller.abort();
      else signal.addEventListener("abort", onAbort, { once: true });
    }

    try {
      const response = await fetch(url, {
        headers: {
          // YouTube's CDN answers a bare fetch with 403; use a browser identity.
          "user-agent": AUDIO_USER_AGENT,
          accept: "audio/*,*/*;q=0.8",
        },
        signal: controller.signal,
        redirect: "follow",
      });
      if (!response.ok) {
        throw new StemError(
          "separate_failed",
          `Could not fetch the track audio (HTTP ${response.status}).`,
        );
      }
      const declared = Number(response.headers.get("content-length") ?? "");
      const maxBytes = this.config.maxAudioBytes;
      if (Number.isFinite(declared) && declared > maxBytes) {
        throw new StemError("separate_failed", "The track audio is larger than this service accepts.");
      }
      if (!response.body) {
        throw new StemError("separate_failed", "The track audio was empty.");
      }

      // Stream straight to disk: a 200 MB track must not sit in the service's
      // heap (and a chunked response has no content-length to check up front).
      let written = 0;
      const limit = new Transform({
        transform(chunk, _encoding, callback) {
          written += chunk.length;
          if (written > maxBytes) {
            callback(
              new StemError(
                "separate_failed",
                "The track audio is larger than this service accepts.",
              ),
            );
            return;
          }
          callback(null, chunk);
        },
      });
      await pipeline(
        Readable.fromWeb(response.body),
        limit,
        fs.createWriteStream(destination),
      );
      if (written === 0) {
        throw new StemError("separate_failed", "The track audio was empty.");
      }
      return extensionFor(url, response.headers.get("content-type"));
    } catch (error) {
      if (error instanceof StemError) throw error;
      if (controller.signal.aborted && !signal?.aborted) {
        throw new StemError("separate_failed", "Downloading the track audio timed out.");
      }
      if (signal?.aborted) throw new StemError("cancelled", "The request was cancelled.", 499);
      throw new StemError(
        "separate_failed",
        `Could not fetch the track audio (${error instanceof Error ? error.message : String(error)}).`,
      );
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
    }
  }

  /** Spawns `<STEMS_DEMUCS_BIN> -n <model> [-d <device>] -o <out> <input>`. */
  runDemucs(inputPath, outDir, signal) {
    const [binary, ...prefix] = this.config.demucs;
    const args = [...prefix, "-n", this.config.model];
    if (this.config.device) args.push("-d", this.config.device);
    // Operator-supplied flags last, so they can tune quality/output (e.g.
    // `--mp3`) without the service hard-coding a format.
    args.push(...this.config.demucsArgs, "-o", outDir, inputPath);

    return new Promise((resolve, reject) => {
      const child = spawn(binary, args, { windowsHide: true });
      let stderr = "";
      let settled = false;

      const finish = (error) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        signal?.removeEventListener("abort", onAbort);
        if (error) reject(error);
        else resolve(undefined);
      };

      const timer = setTimeout(() => {
        child.kill();
        finish(
          new StemError(
            "separate_failed",
            `Demucs timed out after ${Math.round(this.config.jobTimeoutMs / 60000)} minutes.`,
          ),
        );
      }, this.config.jobTimeoutMs);

      const onAbort = () => {
        child.kill();
        finish(new StemError("cancelled", "The request was cancelled.", 499));
      };
      signal?.addEventListener("abort", onAbort, { once: true });
      if (signal?.aborted) onAbort();

      child.stderr?.on("data", (chunk) => {
        stderr = (stderr + chunk.toString()).slice(-4_000);
      });
      child.on("error", (error) => {
        const missing = /** @type {NodeJS.ErrnoException} */ (error).code === "ENOENT";
        finish(
          missing
            ? new StemError(
                "demucs_missing",
                `Could not run "${binary}". Install Demucs (pip install demucs) or set STEMS_DEMUCS_BIN.`,
                503,
              )
            : new StemError("separate_failed", `Could not run Demucs: ${error.message}`),
        );
      });
      child.on("close", (code) => {
        if (code === 0) finish();
        else {
          finish(
            new StemError(
              "separate_failed",
              `Demucs exited with code ${code}${stderr ? `: ${stderr.trim()}` : ""}`,
            ),
          );
        }
      });
    });
  }
}
