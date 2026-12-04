import { createHash, timingSafeEqual } from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { loadConfig } from "./config.js";
import { StemError, StemSeparator, safeTrackId } from "./separate.js";

/**
 * HTTP front door for Demucs.
 *
 * Implements exactly the contract `api-worker/src/stems.ts` proxies to:
 *
 *   GET  /health                                  → { ok, model, … }
 *   POST /separate   { trackId, audioUrl }        → { trackId, stems: [{name, url}] }
 *   GET  /stems/<trackId>/<file>                  → audio bytes (Range supported)
 *
 * The Worker cannot run the model itself (a 128 MB isolate vs. minutes of CPU
 * and gigabytes of RAM), so this process owns the GPU/CPU work and the files.
 */

const MAX_JSON_BYTES = 64 * 1024;
const MIME_TYPES = {
  ".wav": "audio/wav",
  ".mp3": "audio/mpeg",
  ".m4a": "audio/mp4",
  ".flac": "audio/flac",
  ".ogg": "audio/ogg",
  ".opus": "audio/ogg",
  ".weba": "audio/webm",
};

function sendJson(res, status, body) {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "content-length": Buffer.byteLength(payload),
    "cache-control": "no-store",
  });
  res.end(payload);
}

function errorBody(code, message) {
  return { error: { code, message } };
}

/** Constant-time bearer check; an unconfigured token means "no auth". */
function authorized(request, token) {
  if (!token) return true;
  const match = /^Bearer\s+(.+)$/i.exec(String(request.headers.authorization ?? "").trim());
  if (!match) return false;
  const given = createHash("sha256").update(match[1]).digest();
  const expected = createHash("sha256").update(token).digest();
  return given.length === expected.length && timingSafeEqual(given, expected);
}

async function readJson(request) {
  const chunks = [];
  let size = 0;
  for await (const chunk of request) {
    size += chunk.length;
    if (size > MAX_JSON_BYTES) {
      throw new StemError("invalid_input", "The request body is too large.", 413);
    }
    chunks.push(chunk);
  }
  const text = Buffer.concat(chunks).toString("utf8").trim();
  if (!text) return {};
  try {
    return JSON.parse(text);
  } catch {
    throw new StemError("invalid_input", "The request body must be JSON.", 400);
  }
}

/** Single-range parser; returns null for anything unservable (→ 416). */
export function parseRange(header, total) {
  const match = /^bytes=(\d*)-(\d*)$/.exec(String(header ?? "").trim());
  if (!match) return null;
  const [, rawStart, rawEnd] = match;
  if (rawStart === "" && rawEnd === "") return null;

  let start;
  let end;
  if (rawStart === "") {
    const suffix = Number(rawEnd);
    if (!Number.isFinite(suffix) || suffix <= 0) return null;
    start = Math.max(0, total - suffix);
    end = total - 1;
  } else {
    start = Number(rawStart);
    end = rawEnd === "" ? total - 1 : Number(rawEnd);
  }
  if (!Number.isFinite(start) || !Number.isFinite(end)) return null;
  if (start > end || start >= total) return null;
  return { start, end: Math.min(end, total - 1) };
}

/**
 * Streams a stem. HTMLAudioElement seeks with Range requests, and without 206
 * support the mixer's scrubber would reload from the start on every drag.
 */
function serveStemFile(request, response, filePath) {
  let stat;
  try {
    stat = fs.statSync(filePath);
  } catch {
    sendJson(response, 404, errorBody("NOT_FOUND", "No such stem."));
    return;
  }
  if (!stat.isFile()) {
    sendJson(response, 404, errorBody("NOT_FOUND", "No such stem."));
    return;
  }

  const total = stat.size;
  // A track's stems only change when its cache directory is cleared, so a
  // validator lets the mixer re-open them without re-downloading the bytes.
  const etag = `"${total.toString(16)}-${Math.trunc(stat.mtimeMs).toString(16)}"`;
  const headers = {
    "content-type": MIME_TYPES[path.extname(filePath).toLowerCase()] ?? "application/octet-stream",
    "accept-ranges": "bytes",
    "cache-control": "public, max-age=3600",
    etag,
    "last-modified": stat.mtime.toUTCString(),
  };

  const ifNoneMatch = String(request.headers["if-none-match"] ?? "");
  if (ifNoneMatch && ifNoneMatch.split(",").some((tag) => tag.trim() === etag)) {
    response.writeHead(304, headers);
    response.end();
    return;
  }

  const range = request.headers.range;
  if (!range) {
    response.writeHead(200, { ...headers, "content-length": total });
    if (request.method === "HEAD") {
      response.end();
      return;
    }
    pipeFile(filePath, response);
    return;
  }

  const parsed = parseRange(range, total);
  if (!parsed) {
    response.writeHead(416, { ...headers, "content-range": `bytes */${total}` });
    response.end();
    return;
  }

  const { start, end } = parsed;
  response.writeHead(206, {
    ...headers,
    "content-range": `bytes ${start}-${end}/${total}`,
    "content-length": end - start + 1,
  });
  if (request.method === "HEAD") {
    response.end();
    return;
  }
  pipeFile(filePath, response, { start, end });
}

/** A read error mid-body cannot become a status code; drop the socket. */
function pipeFile(filePath, response, options) {
  const stream = fs.createReadStream(filePath, options);
  stream.on("error", () => response.destroy());
  stream.pipe(response);
}

/**
 * @param {ReturnType<import("./config.js").loadConfig>} config
 * @param {{ log?: (message: string) => void }} [options]
 */
export function createStemsServer(config, { log = console.log } = {}) {
  const separator = new StemSeparator(config, log);
  const cacheRoot = path.resolve(config.cacheDir);

  const baseUrl = () => {
    if (config.publicBaseUrl) return config.publicBaseUrl;
    const address = server.address();
    const port = address && typeof address === "object" ? address.port : config.port;
    const host = /^(0\.0\.0\.0|::)$/.test(config.host) ? "127.0.0.1" : config.host;
    return `http://${host}:${port}`;
  };

  const handle = async (request, response) => {
    const url = new URL(request.url ?? "/", "http://127.0.0.1");
    const method = request.method ?? "GET";

    if ((method === "GET" || method === "HEAD") && (url.pathname === "/health" || url.pathname === "/healthz")) {
      sendJson(response, 200, {
        ok: true,
        model: config.model,
        device: config.device || "auto",
        demucs: config.demucs.join(" "),
        maxConcurrent: config.maxConcurrent,
        cacheDir: config.cacheDir,
      });
      return;
    }

    if (method === "GET" && url.pathname === "/") {
      sendJson(response, 200, {
        service: "neritium-stems",
        endpoints: ["GET /health", "POST /separate", "GET /stems/<trackId>/<file>"],
      });
      return;
    }

    if (method === "POST" && url.pathname === "/separate") {
      if (!authorized(request, config.token)) {
        sendJson(response, 401, errorBody("UNAUTHORIZED", "A valid bearer token is required."));
        return;
      }
      const body = await readJson(request);
      if (!body || typeof body !== "object") {
        throw new StemError("invalid_input", "The request body must be a JSON object.", 400);
      }
      const trackId = typeof body.trackId === "string" ? body.trackId : "";
      const audioUrl = typeof body.audioUrl === "string" ? body.audioUrl.trim() : "";
      if (!trackId.trim()) {
        throw new StemError("invalid_input", "A trackId is required.", 400);
      }
      if (!/^https?:\/\//i.test(audioUrl)) {
        throw new StemError("invalid_input", "A playable audioUrl is required.", 400);
      }

      const result = await separator.separate({ trackId, audioUrl });
      const origin = baseUrl();
      sendJson(response, 200, {
        trackId: result.trackId,
        cached: result.cached,
        stems: result.stems.map((stem) => ({
          name: stem.name,
          url: `${origin}/stems/${encodeURIComponent(result.trackId)}/${encodeURIComponent(
            `${stem.name}${stem.ext}`,
          )}`,
        })),
      });
      return;
    }

    if ((method === "GET" || method === "HEAD") && url.pathname.startsWith("/stems/")) {
      const segments = url.pathname.split("/").filter(Boolean);
      if (segments.length !== 3) {
        sendJson(response, 404, errorBody("NOT_FOUND", "No such stem."));
        return;
      }
      let trackId;
      let file;
      try {
        trackId = safeTrackId(decodeURIComponent(segments[1]));
        file = decodeURIComponent(segments[2]);
      } catch {
        sendJson(response, 404, errorBody("NOT_FOUND", "No such stem."));
        return;
      }
      // Both halves are validated, and the result must stay inside the cache.
      if (!/^[A-Za-z0-9._-]+$/.test(file)) {
        sendJson(response, 404, errorBody("NOT_FOUND", "No such stem."));
        return;
      }
      const filePath = path.resolve(cacheRoot, trackId, file);
      if (!filePath.startsWith(`${cacheRoot}${path.sep}`)) {
        sendJson(response, 404, errorBody("NOT_FOUND", "No such stem."));
        return;
      }
      serveStemFile(request, response, filePath);
      return;
    }

    sendJson(response, 404, errorBody("NOT_FOUND", "Unknown route."));
  };

  const server = http.createServer((request, response) => {
    handle(request, response).catch((error) => {
      const status =
        error instanceof StemError ? error.status : Number(error?.status) || 500;
      const code = error instanceof StemError ? error.code : "INTERNAL";
      const message =
        error instanceof Error ? error.message : "Stem separation failed.";
      if (status >= 500) log(`error: ${message}`);
      if (!response.headersSent) sendJson(response, status, errorBody(code, message));
      else response.end();
    });
  });

  return { server, separator, baseUrl };
}

/** Binds the server; resolves once it is accepting requests. */
export async function startStemsService(config = loadConfig()) {
  const created = createStemsServer(config);
  await new Promise((resolve, reject) => {
    created.server.once("error", reject);
    created.server.listen(config.port, config.host, () => {
      created.server.removeListener("error", reject);
      resolve(undefined);
    });
  });
  return created;
}

const isMain =
  Boolean(process.argv[1]) && pathToFileURL(process.argv[1]).href === import.meta.url;

if (isMain) {
  const config = loadConfig();
  const { server, baseUrl } = await startStemsService(config);
  console.log(`neritium stems service on ${baseUrl()}`);
  console.log(`  demucs: ${config.demucs.join(" ")} -n ${config.model}${config.device ? ` -d ${config.device}` : ""}`);
  console.log(`  cache:  ${config.cacheDir}`);
  console.log(`  auth:   ${config.token ? "bearer token required" : "open (set STEMS_SERVICE_TOKEN)"}`);

  const shutdown = () => {
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 5_000).unref();
  };
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
}
