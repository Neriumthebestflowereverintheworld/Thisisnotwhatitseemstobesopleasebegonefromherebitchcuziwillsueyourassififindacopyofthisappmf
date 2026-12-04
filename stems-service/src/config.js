import path from "node:path";

/**
 * Configuration for the stem-separation service.
 *
 * Everything is read from the environment so the same file runs on a laptop
 * (`node src/server.js`) and in the container (`STEMS_HOST=0.0.0.0`). Nothing is
 * required: the defaults bind to loopback and look for `demucs` on PATH.
 */

export const DEFAULT_PORT = 8788;
export const DEFAULT_MODEL = "htdemucs";
export const DEFAULT_MAX_CONCURRENT = 1;
export const DEFAULT_JOB_TIMEOUT_MS = 10 * 60 * 1000;
export const DEFAULT_DOWNLOAD_TIMEOUT_MS = 2 * 60 * 1000;
export const DEFAULT_MAX_AUDIO_BYTES = 200 * 1024 * 1024;

/**
 * Splits a command line into an executable + arguments.
 *
 * `STEMS_DEMUCS_BIN` has to accept things people actually type, such as
 * `python -m demucs` or `"C:\Program Files\demucs\demucs.exe"`, so this honours
 * single and double quotes instead of splitting on every space.
 */
export function splitCommand(input) {
  const text = String(input ?? "").trim();
  if (!text) throw new Error("The demucs command is empty.");

  const parts = [];
  let current = "";
  let quote = null;

  for (const char of text) {
    if (quote) {
      if (char === quote) quote = null;
      else current += char;
      continue;
    }
    if (char === '"' || char === "'") {
      quote = char;
      continue;
    }
    if (/\s/.test(char)) {
      if (current) {
        parts.push(current);
        current = "";
      }
      continue;
    }
    current += char;
  }

  if (quote) throw new Error(`Unbalanced ${quote} in "${text}".`);
  if (current) parts.push(current);
  if (parts.length === 0) throw new Error(`"${text}" is not a command.`);
  return parts;
}

function clampInt(value, min, max, fallback) {
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.min(max, Math.max(min, Math.trunc(parsed)));
}

function trimTrailingSlash(value) {
  return value.replace(/\/+$/, "");
}

/** Normalises `process.env` (or any object) into the service's settings. */
export function loadConfig(env = process.env) {
  const port = clampInt(env.STEMS_PORT ?? env.PORT, 0, 65535, DEFAULT_PORT);
  return {
    host: env.STEMS_HOST?.trim() || "127.0.0.1",
    port,
    cacheDir: path.resolve(env.STEMS_CACHE_DIR?.trim() || path.join(process.cwd(), ".stems-cache")),
    demucs: splitCommand(env.STEMS_DEMUCS_BIN?.trim() || "demucs"),
    /** Extra Demucs flags, e.g. `--mp3 --mp3-bitrate 320` for smaller stems. */
    demucsArgs: env.STEMS_DEMUCS_ARGS?.trim() ? splitCommand(env.STEMS_DEMUCS_ARGS) : [],
    model: env.STEMS_DEMUCS_MODEL?.trim() || DEFAULT_MODEL,
    device: env.STEMS_DEMUCS_DEVICE?.trim() || "",
    /** Shared secret the Worker sends as `Authorization: Bearer …`. */
    token: env.STEMS_SERVICE_TOKEN?.trim() || "",
    /** Origin stem URLs point at; defaults to the address the server bound to. */
    publicBaseUrl: trimTrailingSlash(env.STEMS_PUBLIC_BASE_URL?.trim() || ""),
    maxConcurrent: clampInt(
      env.STEMS_MAX_CONCURRENT,
      1,
      8,
      DEFAULT_MAX_CONCURRENT,
    ),
    jobTimeoutMs: clampInt(
      env.STEMS_JOB_TIMEOUT_MS,
      60_000,
      60 * 60 * 1000,
      DEFAULT_JOB_TIMEOUT_MS,
    ),
    downloadTimeoutMs: clampInt(
      env.STEMS_DOWNLOAD_TIMEOUT_MS,
      5_000,
      60 * 60 * 1000,
      DEFAULT_DOWNLOAD_TIMEOUT_MS,
    ),
    maxAudioBytes: clampInt(
      env.STEMS_MAX_AUDIO_MB,
      1,
      2_000,
      DEFAULT_MAX_AUDIO_BYTES / (1024 * 1024),
    ) * 1024 * 1024,
  };
}
