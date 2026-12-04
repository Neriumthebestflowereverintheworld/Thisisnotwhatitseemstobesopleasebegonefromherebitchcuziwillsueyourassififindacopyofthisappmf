#!/usr/bin/env node
// Neritium TUI. Search YouTube Music directly, resolve audio with YouTube's
// device clients, play via mpv/ffplay, and fetch synced lyrics from LRCLIB.
// No Neritium API host or account credentials are required.

import readline from "node:readline";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import http from "node:http";
import { spawn, spawnSync } from "node:child_process";
import { isatty } from "node:tty";
import { fileURLToPath, pathToFileURL } from "node:url";

const VERSION = "0.2.0";
const INNERTUBE_CONTEXT = {
  client: {
    clientName: "WEB_REMIX",
    clientVersion: "1.20261117.06.00",
    hl: "en",
    gl: "US",
  },
};

const ESC = "\x1b[";
const style = {
  reset: `${ESC}0m`,
  bold: `${ESC}1m`,
  dim: `${ESC}2m`,
  accent: `${ESC}38;5;255m`,
  soft: `${ESC}38;5;250m`,
  muted: `${ESC}38;5;244m`,
  faint: `${ESC}38;5;240m`,
  panel: `${ESC}48;5;235m`,
  selected: `${ESC}48;5;238m`,
};
const PLAIN = process.platform === "win32";
const G = PLAIN
  ? {
      h: "-", v: "|", tl: "+", tr: "+", bl: "+", br: "+", tt: "+", bt: "+",
      barOn: "=", barOff: "-", cursor: "_", mark: ">", dot: "-",
      note: "*", arrow: "Up/Down", seek: "L/R", ellipsis: "...", open: '"', close: '"',
    }
  : {
      h: "─", v: "│", tl: "┌", tr: "┐", bl: "└", br: "┘",
      tt: "├", bt: "┤", barOn: "━", barOff: "─", cursor: "▏",
      mark: "›", dot: "·", note: "♫", arrow: "↑/↓", seek: "←→",
      ellipsis: "…", open: "“", close: "”",
    };

const esc = (value) => `${value}${style.reset}`;
const paint = (value, color) => `${color}${value}${style.reset}`;

// ---------------------------------------------------------------- search ---

function collectVideoId(item) {
  return (
    item?.playlistItemData?.videoId ??
    item?.flexColumns?.[0]?.musicResponsiveListItemFlexColumnRenderer?.text
      ?.runs?.[0]?.navigationEndpoint?.watchEndpoint?.videoId ??
    item?.overlay?.musicItemThumbnailOverlayRenderer?.content
      ?.musicPlayButtonRenderer?.playNavigationEndpoint?.watchEndpoint?.videoId ??
    null
  );
}

function runsText(runs) {
  return (runs ?? []).map((run) => run.text ?? "").join("").trim();
}

function parseDurationSeconds(text) {
  const match = /^(?:(\d+):)?(\d{1,2}):(\d{2})$/.exec((text ?? "").trim());
  if (!match) return null;
  const [, hours, minutes, seconds] = match;
  return (hours ? Number(hours) * 3600 : 0) + Number(minutes) * 60 + Number(seconds);
}

export async function searchTracks(query, limit = 20) {
  const userAgent =
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";
  const response = await fetch("https://music.youtube.com/youtubei/v1/search?prettyPrint=false", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      accept: "application/json",
      "user-agent": userAgent,
      "x-youtube-client-name": "67",
      "x-youtube-client-version": INNERTUBE_CONTEXT.client.clientVersion,
      "x-origin": "https://music.youtube.com",
    },
    body: JSON.stringify({ context: INNERTUBE_CONTEXT, query }),
    signal: AbortSignal.timeout(20_000),
  });
  if (!response.ok) throw new Error(`YouTube Music search returned HTTP ${response.status}`);
  const data = await response.json();
  const shelves =
    data?.contents?.tabbedSearchResultsRenderer?.tabs?.[0]?.tabRenderer
      ?.content?.sectionListRenderer?.contents ?? [];
  const results = [];
  const seen = new Set();

  const add = (id, title, artist, durationMs) => {
    if (!id || !title || seen.has(id) || results.length >= limit) return;
    seen.add(id);
    results.push({ id, title, artist: artist || "YouTube", durationMs: durationMs || 0 });
  };

  for (const shelf of shelves) {
    const card = shelf?.musicCardShelfRenderer;
    if (card) {
      const run = card.title?.runs?.[0];
      const parts = (card.subtitle?.content ?? runsText(card.subtitle?.runs ?? []))
        .split("•")
        .map((part) => part.trim());
      const seconds = parseDurationSeconds(parts.at(-1));
      add(run?.navigationEndpoint?.watchEndpoint?.videoId, run?.text, parts[1], seconds ? seconds * 1000 : 0);
    }

    const entries = [
      ...(shelf?.itemSectionRenderer?.contents ?? []),
      ...(shelf?.musicShelfRenderer?.contents ?? []),
    ];
    for (const entry of entries) {
      const item = entry?.musicResponsiveListItemRenderer;
      if (!item) continue;
      const videoId = collectVideoId(item);
      if (!videoId || seen.has(videoId)) continue;
      const columns = (item.flexColumns ?? [])
        .map((column) => column?.musicResponsiveListItemFlexColumnRenderer)
        .filter(Boolean);
      const title = runsText(columns[0]?.text?.runs);
      if (!title) continue;
      const metaRuns = columns.slice(1).flatMap((column) => column?.text?.runs ?? []);
      const metaText = metaRuns.map((run) => run?.text ?? "");
      const detail = metaText.find((text) => text.includes("•")) ?? "";
      const seconds = parseDurationSeconds(
        metaText.find((text) => /^(?:(\d+):)?(\d{1,2}):(\d{2})$/.test(text.trim())),
      );
      add(videoId, title, detail.split("•")[1]?.trim(), seconds ? seconds * 1000 : 0);
    }
    if (results.length >= limit) break;
  }
  return results;
}

// ---------------------------------------------------------- playback resolve

// Mirror the app extractor's client preference. VISIONOS needs no PO tokens;
// ANDROID_VR remains a fallback for videos the first profile cannot play.
const PLAYER_PROFILES = [
  {
    clientName: "VISIONOS",
    clientVersion: "1.04",
    clientIdHeader: "101",
    userAgent:
      "com.google.visionos.youtube/1.04(RealityDevice17,1; U; CPU visionOS 26_6_0 like Mac OS X; en_US)",
    extra: {
      osName: "visionOS",
      osVersion: "26.6.0.23O770",
      deviceMake: "Apple",
      deviceModel: "RealityDevice17,1",
      platform: "MOBILE",
    },
    wantsPlaybackContext: true,
  },
  {
    clientName: "ANDROID_VR",
    clientVersion: "1.65.10",
    clientIdHeader: "28",
    userAgent:
      "com.google.android.apps.youtube.vr.oculus/1.65.10 (Linux; U; Android 12L; eureka-user Build/SQ3A.220605.009.A1) gzip",
    extra: {
      osName: "Android",
      osVersion: "12L",
      deviceMake: "Oculus",
      deviceModel: "Quest 3",
      androidSdkVersion: 32,
      buildId: "SQ3A.220605.009.A1",
      packageName: "com.google.android.apps.youtube.vr.oculus",
    },
    wantsPlaybackContext: false,
  },
];
const VISITOR_PATTERN = /Cg[s-v][A-Za-z0-9_-]{20,}(?:%3D|=){0,2}/;

async function getVisitorData() {
  const response = await fetch("https://www.youtube.com/sw.js_data", {
    headers: {
      "user-agent":
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
    },
    signal: AbortSignal.timeout(12_000),
  });
  if (!response.ok) return "";
  const text = await response.text();
  const body = text.startsWith(")]}'") ? text.slice(text.indexOf("\n") + 1) : text;
  try {
    const value = JSON.parse(body)?.[0]?.[2]?.[0]?.[0]?.[13];
    if (typeof value === "string" && VISITOR_PATTERN.test(value)) return value;
  } catch {
    // Older response shapes are handled by the token pattern below.
  }
  return body.match(VISITOR_PATTERN)?.[0] ?? "";
}

export async function resolvePlayback(trackId) {
  const visitorData = await getVisitorData();
  const failures = [];
  for (const profile of PLAYER_PROFILES) {
    let response;
    try {
      response = await fetch("https://www.youtube.com/youtubei/v1/player?prettyPrint=false", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "user-agent": profile.userAgent,
          "x-youtube-client-name": profile.clientIdHeader,
          "x-youtube-client-version": profile.clientVersion,
          "x-origin": "https://music.youtube.com",
          "x-goog-visitor-id": visitorData,
        },
        body: JSON.stringify({
          videoId: trackId,
          context: {
            client: {
              clientName: profile.clientName,
              clientVersion: profile.clientVersion,
              hl: "en",
              gl: "US",
              ...(visitorData ? { visitorData } : {}),
              ...profile.extra,
            },
          },
          contentCheckOk: true,
          racyCheckOk: true,
          ...(profile.wantsPlaybackContext
            ? { playbackContext: { contentPlaybackContext: { vis: 0, splay: false, lactMilliseconds: "-1" } } }
            : {}),
        }),
        signal: AbortSignal.timeout(15_000),
      });
    } catch (error) {
      failures.push(`${profile.clientName}: ${error.message}`);
      continue;
    }
    if (!response.ok) {
      failures.push(`${profile.clientName}: HTTP ${response.status}`);
      continue;
    }
    const payload = await response.json().catch(() => null);
    const status = payload?.playabilityStatus?.status;
    if (status && status !== "OK") {
      failures.push(`${profile.clientName}: ${status}${payload.playabilityStatus?.reason ? ` (${payload.playabilityStatus.reason})` : ""}`);
      continue;
    }
    const formats = [
      ...(payload?.streamingData?.adaptiveFormats ?? []),
      ...(payload?.streamingData?.formats ?? []),
    ];
    const audio = formats
      .filter((format) => typeof format?.url === "string" && format?.mimeType?.startsWith("audio/"))
      .sort((a, b) => (b.bitrate ?? 0) - (a.bitrate ?? 0));
    if (audio.length === 0) {
      failures.push(`${profile.clientName}: no direct audio format`);
      continue;
    }
    const format = audio[0];
    const clen = Number(new URL(format.url).searchParams.get("clen"));
    return {
      url: format.url,
      contentLength:
        Number(format.contentLength) > 0
          ? Number(format.contentLength)
          : Number.isFinite(clen) && clen > 0
            ? clen
            : 0,
      mimeType: format.mimeType,
    };
  }
  throw new Error(`No playable audio was returned (${failures.join("; ")}).`);
}

// --------------------------------------------------------------- proxy -----

const DOWNLOAD_ATTEMPTS = 4;

/**
 * Fetches a whole googlevideo file, resuming across dropped connections.
 *
 * These streams are throttled and cut off mid-body without a protocol error,
 * so `arrayBuffer()` can quietly return a prefix. The URL's `clen` param (or
 * the response's content-range) is the expected size; each attempt restarts
 * at the first missing byte and the result is only accepted when it is
 * complete.
 */
export async function downloadAudio(url, { attempts = DOWNLOAD_ATTEMPTS, onAttempt } = {}) {
  const expectedParam = Number(new URL(url).searchParams.get("clen"));
  const expectedFromUrl = Number.isFinite(expectedParam) && expectedParam > 0 ? expectedParam : 0;
  let expected = expectedFromUrl;
  const chunks = [];
  let received = 0;

  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    if (expected > 0 && received >= expected) break;
    try {
      const response = await fetch(url, {
        headers: { range: `bytes=${received}-` },
        signal: AbortSignal.timeout(120_000),
      });
      if (!response.ok && response.status !== 206) {
        throw new Error(`HTTP ${response.status}`);
      }
      const range = /bytes (\d+)-(\d+)\/(\d+)/.exec(response.headers.get("content-range") ?? "");
      if (expected === 0 && range) expected = Number(range[3]);
      const body = Buffer.from(await response.arrayBuffer());
      // A resumed request must continue exactly where the last one stopped.
      if (range && Number(range[1]) !== received) {
        throw new Error(`resume gap: expected byte ${received}, got ${range[1]}`);
      }
      if (body.length > 0) {
        chunks.push(body);
        received += body.length;
      }
      if (expected === 0 && body.length > 0 && !range) break; // no size to check
      onAttempt?.(received, expected);
    } catch (error) {
      onAttempt?.(received, expected, error);
      if (attempt === attempts) {
        throw new Error(`audio download failed after ${attempt} attempts (${received}${expected ? `/${expected}` : ""} bytes): ${error.message}`);
      }
    }
  }

  const buffer = Buffer.concat(chunks);
  if (buffer.length === 0) throw new Error("audio download returned an empty body");
  if (expected > 0 && buffer.length !== expected) {
    throw new Error(`audio download incomplete: ${buffer.length} of ${expected} bytes`);
  }
  return buffer;
}

export class StreamProxy {
  constructor() {
    this.server = null;
    this.port = 0;
    this.sources = new Map();
  }

  async start() {
    if (this.server) return;
    this.server = http.createServer((request, response) => this.serve(request, response));
    await new Promise((resolve, reject) => {
      this.server.once("error", reject);
      this.server.listen(0, "127.0.0.1", () => {
        this.port = this.server.address().port;
        resolve();
      });
    });
  }

  /**
   * Downloads the complete upstream file and serves it from memory.
   *
   * One open-ended range request, never bounded chunk stitching: some of
   * these URLs answer bounded ranges with 403 past their first ~1 MB (about
   * two minutes of audio), which is exactly where the old streaming proxy
   * went silent. The open-ended shape is served at full speed.
   *
   * The body is verified against the size the URL promises and resumed when
   * the connection drops early; a truncated file used to play until the cut
   * point and then "skip" to the next track.
   */
  async addBuffered(url, mimeType) {
    const buffer = await downloadAudio(url);
    const path = `/audio/${this.sources.size}`;
    this.sources.set(path, { buffer, mimeType });
    return `http://127.0.0.1:${this.port}${path}`;
  }

  stop() {
    if (!this.server) return;
    this.server.close();
    this.server = null;
    this.port = 0;
    this.sources.clear();
  }

  serve(request, response) {
    const source = this.sources.get(new URL(request.url, "http://localhost").pathname);
    if (!source) {
      response.writeHead(404).end();
      return;
    }
    const total = source.buffer.length;
    const requested = /bytes=(\d+)-(\d*)/.exec(request.headers.range ?? "");
    const start = requested ? Number(requested[1]) : 0;
    const end = requested && requested[2] ? Math.min(Number(requested[2]), total - 1) : total - 1;
    if (start >= total || end < start) {
      response.writeHead(416, { "content-range": `bytes */${total}` }).end();
      return;
    }
    const chunk = source.buffer.subarray(start, end + 1);
    response.writeHead(requested ? 206 : 200, {
      "content-type": source.mimeType || "audio/webm",
      "accept-ranges": "bytes",
      "content-length": String(chunk.length),
      ...(requested ? { "content-range": `bytes ${start}-${end}/${total}` } : {}),
    });
    response.end(request.method === "HEAD" ? undefined : chunk);
  }
}

// ---------------------------------------------------------------- lyrics ---

export function parseLrc(content) {
  const lines = [];
  for (const raw of (content ?? "").split("\n")) {
    const stamps = [...raw.matchAll(/\[(\d{1,2}):(\d{2})(?:\.(\d{1,3}))?\]/g)];
    const text = raw.replace(/\[[^\]]*\]/g, "").trim();
    if (!text) continue;
    for (const match of stamps) {
      const fraction = match[3] ? Number(match[3].padEnd(3, "0")) : 0;
      lines.push({ t: Number(match[1]) * 60_000 + Number(match[2]) * 1000 + fraction, text });
    }
  }
  return lines.sort((a, b) => a.t - b.t);
}

function normalizeText(value) {
  return (value ?? "").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
}

function rankLyricsResult(candidate, track) {
  const title = normalizeText(candidate.trackName);
  const artist = normalizeText(candidate.artistName);
  const wantedTitle = normalizeText(track.title);
  const wantedArtist = normalizeText(track.artist);
  let score = 0;
  if (title === wantedTitle) score += 5;
  else if (title.includes(wantedTitle) || wantedTitle.includes(title)) score += 2;
  if (artist === wantedArtist) score += 4;
  else if (artist.includes(wantedArtist) || wantedArtist.includes(artist)) score += 2;
  if (track.durationMs && candidate.duration) {
    score += Math.max(0, 2 - Math.abs(candidate.duration - track.durationMs / 1000) / 15);
  }
  if (candidate.syncedLyrics) score += 3;
  return score;
}

/** Public LRCLIB lookup, no app account or Neritium worker required. */
export async function fetchLyrics(track, timeoutMs = 12_000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const base = "https://lrclib.net/api";
  const headers = {
    accept: "application/json",
    "user-agent": "neritium-tui/0.2.0 (https://neritium.xyz)",
  };
  try {
    const params = new URLSearchParams({
      track_name: track.title,
      artist_name: track.artist,
      ...(track.durationMs ? { duration: String(Math.round(track.durationMs / 1000)) } : {}),
    });
    let response = await fetch(`${base}/get?${params}`, { headers, signal: controller.signal });
    let candidate = response.ok ? await response.json().catch(() => null) : null;
    if (!candidate?.syncedLyrics) {
      const search = new URLSearchParams({ q: `${track.title} ${track.artist}` });
      response = await fetch(`${base}/search?${search}`, { headers, signal: controller.signal });
      if (!response.ok) return null;
      const results = await response.json();
      candidate = (Array.isArray(results) ? results : [])
        .filter((entry) => entry?.syncedLyrics)
        .sort((a, b) => rankLyricsResult(b, track) - rankLyricsResult(a, track))[0];
    }
    const lines = parseLrc(candidate?.syncedLyrics);
    return lines.length ? { lines, provider: "LRCLIB" } : null;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

export function lyricLineAt(lines, elapsedMs) {
  let current = null;
  for (const line of lines ?? []) {
    if (line.t > elapsedMs) break;
    current = line;
  }
  return current;
}

function lyricIndexAt(lines, elapsedMs) {
  let index = -1;
  for (let i = 0; i < (lines?.length ?? 0); i++) {
    if (lines[i].t > elapsedMs) break;
    index = i;
  }
  return index;
}

// --------------------------------------------------------------- player ---

const PLAYERS = {
  mpv: ["--no-video", "--really-quiet", "--no-terminal"],
  ffplay: ["-nodisp", "-nostats", "-hide_banner", "-loglevel", "quiet", "-autoexit"],
};

function hasCommand(command) {
  const result = spawnSync(process.platform === "win32" ? "where" : "which", [command], {
    stdio: "ignore",
    windowsHide: true,
  });
  return result.status === 0;
}

function formatTime(ms) {
  if (!Number.isFinite(ms) || ms < 0) ms = 0;
  const seconds = Math.floor(ms / 1000);
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
}

function foldText(value) {
  // YouTube titles carry curly quotes and ellipses that legacy console
  // codepages turn into mojibake (won’Ct); fold them to plain ASCII.
  return String(value ?? "")
    .replace(/[\u2018\u2019\u201a\u201b]/g, "'")
    .replace(/[\u201c\u201d\u201e\u201f]/g, '"')
    .replace(/[\u2013\u2014]/g, "-")
    .replace(/\u2026/g, "...")
    .replace(/[\u00b7\u2022]/g, "-")
    .replace(/\u00a0/g, " ");
}

function truncate(value, width) {
  const text = foldText(value).replace(/[\r\n\t]/g, " ");
  if (width <= 0) return "";
  if (text.length <= width) return text;
  // Budget the real ellipsis width: it is "..." on plain consoles, so a
  // 1-char assumption made every clipped row 2 cells too wide.
  const ellipsis = G.ellipsis;
  if (width <= ellipsis.length) return ellipsis.slice(0, width);
  return `${text.slice(0, width - ellipsis.length)}${ellipsis}`;
}

// A frame line longer than the console wraps and shifts every later line,
// corrupting the whole frame. Clip by visible width, keeping ANSI intact.
function clipLine(text, max) {
  if (visibleLength(text) <= max) return text;
  let out = "";
  let visible = 0;
  let i = 0;
  while (i < text.length && visible < max) {
    if (text[i] === "\x1b") {
      const match = /^\x1b\[[0-9;?]*[A-Za-z]/.exec(text.slice(i));
      if (match) {
        out += match[0];
        i += match[0].length;
        continue;
      }
    }
    out += text[i++];
    visible += 1;
  }
  return `${out}${style.reset}`;
}

function pad(value, width) {
  return truncate(value, width).padEnd(Math.max(0, width));
}

function progressBar(progress, width) {
  const count = Math.max(1, width);
  const filled = Math.min(count, Math.max(0, Math.round(progress * count)));
  return `${style.accent}${G.barOn.repeat(filled)}${style.faint}${G.barOff.repeat(count - filled)}${style.reset}`;
}

// ------------------------------------------------------------ mpv bridge ---

/**
 * Control channel for the spawned mpv process.
 *
 * mpv listens on `--input-ipc-server`: a named pipe on Windows, a unix
 * socket elsewhere. It turns a fire-and-forget child into a player we can
 * pause, seek, and read a truthful position from. ffplay has no equivalent,
 * so everything that touches this class degrades to a status hint instead.
 */
export class MpvIpc {
  constructor(path) {
    this.path = path;
    this.socket = null;
    this.connected = false;
    this.buffer = "";
    this.nextId = 1;
    this.pending = new Map();
    this.paused = null;
    this.durationSec = null;
    this.positionSec = null;
  }

  connect(timeoutMs = 4_000) {
    const deadline = Date.now() + timeoutMs;
    return new Promise((resolve) => {
      const attempt = () => {
        const socket = net.connect(this.path);
        socket.once("connect", () => {
          this.socket = socket;
          this.connected = true;
          socket.on("data", (chunk) => {
            this.buffer += chunk.toString("utf8");
            const lines = this.buffer.split("\n");
            this.buffer = lines.pop();
            for (const line of lines) this.handleLine(line);
          });
          socket.on("error", () => {
            this.connected = false;
          });
          resolve(true);
        });
        socket.once("error", () => {
          socket.destroy();
          if (Date.now() < deadline) setTimeout(attempt, 150);
          else resolve(false);
        });
      };
      attempt();
    });
  }

  request(command, timeoutMs = 600) {
    if (!this.connected) return Promise.reject(new Error("mpv ipc not connected"));
    const request_id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(request_id);
        reject(new Error("mpv ipc timeout"));
      }, timeoutMs);
      this.pending.set(request_id, (value) => {
        clearTimeout(timer);
        resolve(value);
      });
      this.socket.write(`${JSON.stringify({ command, request_id })}\n`);
    });
  }

  handleLine(line) {
    const trimmed = (line ?? "").trim();
    if (!trimmed) return;
    let message;
    try {
      message = JSON.parse(trimmed);
    } catch {
      return; // mpv only speaks JSON lines; anything else is noise
    }
    if (message.request_id != null && this.pending.has(message.request_id)) {
      const settle = this.pending.get(message.request_id);
      this.pending.delete(message.request_id);
      settle(message.error === "success" ? message.data : null);
      return;
    }
    if (message.event === "property-change") {
      if (message.property === "pause") this.paused = Boolean(message.data);
      if (message.property === "duration" && typeof message.data === "number") {
        this.durationSec = message.data;
      }
    }
  }

  close() {
    this.connected = false;
    for (const settle of this.pending.values()) settle(null);
    this.pending.clear();
    this.socket?.destroy();
    this.socket = null;
    if (this.path && process.platform !== "win32") {
      try {
        fs.unlinkSync(this.path);
      } catch {
        // mpv may not have created the socket yet.
      }
    }
  }
}

function ipcPipePath() {
  const id = `${process.pid}-${Date.now().toString(36)}`;
  return process.platform === "win32"
    ? `\\\\.\\pipe\\neritium-tui-${id}`
    : `${os.tmpdir()}/neritium-tui-${id}.sock`;
}

// -------------------------------------------------------- queue helpers ---

export function moveQueueItem(queue, index, delta) {
  const target = index + delta;
  if (index < 0 || index >= queue.length || target < 0 || target >= queue.length) {
    return { queue: [...queue], selected: index };
  }
  const next = [...queue];
  const [item] = next.splice(index, 1);
  next.splice(target, 0, item);
  return { queue: next, selected: target };
}

export function shuffleQueue(queue) {
  const next = [...queue];
  for (let i = next.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [next[i], next[j]] = [next[j], next[i]];
  }
  return next;
}

export class NeritiumTui {
  constructor() {
    this.query = "";
    this.searchFocus = true;
    this.results = [];
    this.selectedResult = 0;
    this.queue = [];
    this.selectedQueue = 0;
    this.activePane = "results";
    this.current = null;
    this.statusMessage = "Type an artist, track, or album, then press Enter."
    this.lyricsEnabled = true;
    this.helpOpen = false;
    this.repeatQueue = false;
    this.loading = false;
    this.exiting = false;
    this.running = false;
    this.terminalEnabled = false;
    this.resizeTimer = null;
    this.volume = null;
    this.proxy = new StreamProxy();
    this._resolvedPlayer = undefined;
    this.lastLyric = "";
    this.stdinIsTty = Boolean(process.stdin.isTTY && process.stdout.isTTY);
    this.input = null; // created in runPiped; grabbing stdin here kept test processes alive
  }

  write(text) {
    try {
      fs.writeSync(1, text);
    } catch {
      // The terminal may have closed while an async request was settling.
    }
  }

  /** Truthful elapsed time: mpv's own clock when the IPC link is up. */
  playbackElapsedMs() {
    const current = this.current;
    if (!current) return 0;
    if (current.ipc?.connected && current.ipc.positionSec != null) {
      return current.ipc.positionSec * 1000;
    }
    return Date.now() - current.startedAt;
  }

  render() {
    if (!this.stdinIsTty || this.exiting) return;
    const columns = Math.max(56, process.stdout.columns || 80);
    const rows = Math.max(16, process.stdout.rows || 24);
    // Cap the frame so a wide terminal shows two tidy panes, not empty space.
    const width = Math.min(columns, 110);
    const gap = 1;
    const leftWidth = Math.floor((width - gap - 1) * 0.62);
    const rightWidth = width - leftWidth - gap;
    const lines = [];

    lines.push(`${style.accent}${style.bold}NERITIUM${style.reset}  ${style.muted}terminal player${style.reset}${style.faint}  /  YouTube Music${style.reset}`);
    lines.push(`${style.faint}${G.h.repeat(width)}${style.reset}`);
    const searchLabel = this.searchFocus ? `${style.accent}SEARCH${style.reset}` : `${style.muted}SEARCH${style.reset}`;
    const queryText = this.query || (this.searchFocus ? `Start typing to search${G.ellipsis}` : "Press / to search");
    lines.push(`${searchLabel}  ${this.searchFocus ? style.soft : style.muted}${this.searchFocus ? queryText : truncate(queryText, width - 12)}${this.searchFocus ? G.cursor : ""}${style.reset}`);
    lines.push(`${style.faint}${G.h.repeat(width)}${style.reset}`);

    const bodyRows = Math.max(4, rows - 14);
    const leftInner = leftWidth - 2;
    const rightInner = rightWidth - 2;
    const listTitle = this.helpOpen
      ? "KEYS"
      : this.loading
        ? "SEARCHING"
        : this.results.length
          ? `RESULTS  ${String(this.results.length).padStart(2, "0")}`
          : "RESULTS";
    lines.push(`${style.faint}${G.tl}${G.h.repeat(leftInner)}${G.tr}${style.reset}${" ".repeat(gap)}${style.faint}${G.tl}${G.h.repeat(rightInner)}${G.tr}${style.reset}`);
    lines.push(`${style.faint}${G.v}${style.reset} ${style.bold}${listTitle}${style.reset}${" ".repeat(Math.max(0, leftInner - listTitle.length - 1))}${style.faint}${G.v}${style.reset}${" ".repeat(gap)}${style.faint}${G.v}${style.reset} ${style.bold}UP NEXT${style.reset}${" ".repeat(Math.max(0, rightInner - 8))}${style.faint}${G.v}${style.reset}`);
    lines.push(`${style.faint}${G.tt}${G.h.repeat(leftInner)}${G.bt}${style.reset}${" ".repeat(gap)}${style.faint}${G.tt}${G.h.repeat(rightInner)}${G.bt}${style.reset}`);

    // Boxes grow with their content, then stop; leftover rows stay blank.
    const helpBindings = this.helpBindings();
    const wantRows = this.helpOpen ? helpBindings.length : Math.max(this.results.length, this.queue.length);
    const contentRows = Math.min(Math.max(1, bodyRows - 3), Math.max(4, wantRows));
    const resultOffset = this.windowOffset(this.selectedResult, this.results.length, contentRows);
    const queueOffset = this.windowOffset(this.selectedQueue, this.queue.length, contentRows);
    for (let row = 0; row < contentRows; row++) {
      const resultIndex = resultOffset + row;
      let resultText = "";
      if (this.helpOpen) {
        const item = helpBindings[resultIndex];
        if (item) {
          resultText = `${style.accent}${pad(item[0], 7)}${style.reset} ${style.soft}${truncate(item[1], Math.max(0, leftInner - 13))}${style.reset}`;
        }
      } else if (resultIndex < this.results.length) {
        const track = this.results[resultIndex];
        const selected = resultIndex === this.selectedResult;
        const marker = selected ? (this.activePane === "results" ? G.mark : G.dot) : " ";
        const number = String(resultIndex + 1).padStart(2, "0");
        const duration = track.durationMs ? formatTime(track.durationMs) : "";
        // Exact pane budget: prefix(5) + title + gap(2) + artist + suffix fits
        // leftInner - 2 to the character, so the duration never gets clipped.
        const prefixWidth = 5; // "> 01 "
        const suffixWidth = duration ? duration.length + 1 : 0;
        const middle = Math.max(4, leftInner - 2 - prefixWidth - 2 - suffixWidth);
        const titleWidth = Math.max(3, Math.ceil(middle * 0.62));
        const title = truncate(track.title, titleWidth);
        const meta = truncate(track.artist, Math.max(2, middle - titleWidth));
        resultText = `${selected ? style.accent + style.bold : style.soft}${marker} ${number} ${title}${style.reset}  ${style.muted}${meta}${style.reset}${duration ? ` ${style.faint}${duration}${style.reset}` : ""}`;
        if (selected) resultText = `${style.selected}${resultText}${" ".repeat(Math.max(0, leftInner - 2 - visibleLength(resultText)))}${style.reset}`;
      } else if (this.results.length === 0 && row === 0) {
        resultText = this.loading
          ? `${style.muted}Waiting for YouTube Music${G.ellipsis}${style.reset}`
          : `${style.faint}Search results will land here.${style.reset}`;
      }
      lines.push(`${style.faint}${G.v}${style.reset} ${padAnsi(resultText, leftInner - 2)} ${style.faint}${G.v}${style.reset}${" ".repeat(gap)}${style.faint}${G.v}${style.reset} ${padAnsi(this.queueLine(queueOffset + row, rightInner - 2), rightInner - 2)} ${style.faint}${G.v}${style.reset}`);
    }
    lines.push(`${style.faint}${G.bl}${G.h.repeat(leftInner)}${G.br}${style.reset}${" ".repeat(gap)}${style.faint}${G.bl}${G.h.repeat(rightInner)}${G.br}${style.reset}`);

    lines.push("");
    if (this.current) {
      const elapsed = this.playbackElapsedMs();
      const ipcDuration = this.current.ipc?.durationSec ? this.current.ipc.durationSec * 1000 : 0;
      const duration = ipcDuration || this.current.track.durationMs || 0;
      const fraction = duration ? Math.min(1, elapsed / duration) : 0;
      const trackName = `${this.current.track.title}  /  ${this.current.track.artist}`;
      const time = `${formatTime(elapsed)}${duration ? ` / ${formatTime(duration)}` : ""}`;
      const barWidth = Math.max(4, width - time.length - 4);
      const paused = this.current.ipc?.paused === true;
      const stateLabel = paused ? `${style.accent}PAUSED${style.reset}` : `${style.accent}${style.bold}NOW PLAYING${style.reset}`;
      lines.push(`${stateLabel}  ${style.soft}${truncate(trackName, Math.max(8, width - 20))}${style.reset}`);
      lines.push(`${progressBar(fraction, barWidth)}  ${style.muted}${time}${style.reset}`);
    } else {
      lines.push(`${style.muted}NOTHING PLAYING${style.reset}  ${style.faint}Select a result and press Enter.${style.reset}`);
      lines.push(`${style.faint}${G.h.repeat(width)}${style.reset}`);
    }

    lines.push(this.lyricsRow(width));
    const footer = this.helpOpen
      ? "? close key list   ·   d removes selected queue item"
      : `${G.arrow} move   Enter play/search   a add   Tab pane   n next   s stop   space pause   ${G.seek} seek   + vol   r repeat   z shuffle   l lyrics   / search   ? keys   x quit`;
    lines.push(`${style.faint}${G.h.repeat(width)}${style.reset}`);
    lines.push(`${style.muted}${truncate(this.statusMessage, width - 1)}${style.reset}`);
    lines.push(`${style.faint}${truncate(footer, width)}${style.reset}`);

    const padded = lines.slice(0, rows);
    while (padded.length < rows) padded.push("");
    // Clip every line to the console width: one line that wraps in cmd.exe
    // shifts all later rows and corrupts the whole frame.
    const leftMargin = columns > width ? " ".repeat(Math.floor((columns - width) / 2)) : "";
    const frame = padded.map((line) => clipLine(leftMargin + line, columns - 1));
    // CRLF between rows, and erase-to-EOL after each one. Terminals that
    // feed a bare LF to the next row without a carriage return (seen on
    // Windows) used to paint the whole frame diagonally; ESC[K also kills
    // residue a longer earlier frame left at a row's tail.
    const clean = frame.map((line) => `${line}${ESC}K`);
    this.write(`${ESC}?25l${ESC}H${clean.join("\r\n")}\r\n${ESC}J${ESC}?25h`);
  }

  windowOffset(selected, total, visible) {
    if (total <= visible) return 0;
    return Math.min(Math.max(0, selected - visible + 1), total - visible);
  }

  helpBindings() {
    return [
      ["type", "Search YouTube Music"],
      [G.arrow, "Move through the active list"],
      ["Enter", "Play selection or run search"],
      ["a", "Add selected track to queue"],
      ["Tab", "Switch results / queue"],
      ["n", "Skip to next queued track"],
      ["space", "Pause or resume (mpv)"],
      [G.seek, "Seek 10 seconds (mpv)"],
      ["+/=", "Volume up"],
      ["-/_", "Volume down"],
      ["j/k", "Move selected queue item"],
      ["r", `Repeat queue ${this.repeatQueue ? "on" : "off"}`],
      ["z", "Shuffle the queue"],
      ["s", "Stop playback"],
      ["l", "Show or hide lyrics"],
      ["/", "Focus the search field"],
      ["x", "Exit player"],
    ];
  }

  /** One frame row: the sung line accented, the next line as a dim preview. */
  lyricsRow(width) {
    const waiting = this.current && this.lyricsEnabled
      ? `${G.note}  Finding synced lyrics${G.ellipsis}`
      : `${G.note}  Lyrics appear here while a synced track plays.`;
    if (!this.current?.lyrics || !this.lyricsEnabled) {
      return `${style.faint}${waiting}${style.reset}`;
    }
    const lines = this.current.lyrics.lines;
    const index = lyricIndexAt(lines, this.playbackElapsedMs());
    const sung = index >= 0 ? lines[index].text : null;
    if (!sung) return `${style.faint}${waiting}${style.reset}`;
    const next = lines[index + 1]?.text ?? null;
    if (!next) {
      return `${style.accent}${style.bold}${G.note}  ${truncate(sung, width - 5)}${style.reset}`;
    }
    // Split the row: the sung line gets priority, the preview only what fits.
    const sungWidth = Math.max(8, Math.floor((width - 7) * 0.6));
    const nextWidth = Math.max(0, width - 7 - sungWidth - 3);
    return `${style.accent}${style.bold}${G.note}  ${truncate(sung, sungWidth)}${style.reset}  ${style.faint}${G.dot} ${truncate(next, nextWidth)}${style.reset}`;
  }

  queueLine(index, innerWidth) {
    const w = innerWidth ?? Math.max(8, this.rightColumnWidth() - 4);
    if (index >= this.queue.length) {
      return index === 0 && this.queue.length === 0
        ? `${style.faint}${truncate("Queue is empty. Press a to add a track.", w)}${style.reset}`
        : "";
    }
    const track = this.queue[index];
    const selected = this.activePane === "queue" && index === this.selectedQueue;
    const marker = selected ? `${style.accent}${G.mark}${style.reset}` : " ";
    const number = String(index + 1).padStart(2, "0");
    const textBudget = Math.max(4, w - 4 - 2);
    const title = truncate(track.title, Math.max(3, Math.floor(textBudget * 0.7)));
    const meta = truncate(track.artist, Math.max(2, textBudget - title.length));
    return `${marker}${style.soft}${number} ${title}${style.reset} ${style.muted}${meta}${style.reset}`;
  }

  rightColumnWidth() {
    const columns = Math.max(56, process.stdout.columns || 80);
    return columns - Math.floor((columns - 2) * 0.62) - 1;
  }

  async search() {
    const query = this.query.trim();
    if (!query || this.loading) return;
    this.loading = true;
    this.statusMessage = `Looking for ${G.open}${query}${G.close}${G.ellipsis}`;
    this.render();
    try {
      this.results = await searchTracks(query);
      this.selectedResult = 0;
      this.activePane = "results";
      this.searchFocus = false;
      this.statusMessage = this.results.length
        ? `${this.results.length} tracks found. Enter plays, a adds to the queue.`
        : "No playable tracks found. Try a different search.";
    } catch (error) {
      this.statusMessage = `Search failed: ${error.message}`;
      this.results = [];
    } finally {
      this.loading = false;
      this.render();
    }
  }

  select(delta) {
    const count = this.activePane === "queue" ? this.queue.length : this.results.length;
    if (!count) return;
    if (this.activePane === "queue") {
      this.selectedQueue = (this.selectedQueue + delta + count) % count;
    } else {
      this.selectedResult = (this.selectedResult + delta + count) % count;
    }
    this.render();
  }

  selectedTrack() {
    return this.activePane === "queue"
      ? this.queue[this.selectedQueue]
      : this.results[this.selectedResult];
  }

  async addSelected() {
    const track = this.selectedTrack();
    if (!track) return;
    if (this.current?.track.id === track.id || this.queue.some((item) => item.id === track.id)) {
      this.statusMessage = "Already playing or queued.";
    } else {
      this.queue.push(track);
      this.statusMessage = `Added ${G.open}${track.title}${G.close} to the queue.`;
    }
    this.render();
  }

  async playSelected() {
    const track = this.selectedTrack();
    if (!track) return;
    if (this.activePane === "queue") {
      this.queue.splice(this.selectedQueue, 1);
      this.selectedQueue = Math.max(0, Math.min(this.selectedQueue, this.queue.length - 1));
    } else {
      this.queue = this.queue.filter((item) => item.id !== track.id);
    }
    await this.start(track);
  }

  async start(track) {
    this.stop(false);
    this.statusMessage = `Resolving ${G.open}${track.title}${G.close}${G.ellipsis}`;
    this.render();
    let source;
    try {
      source = await resolvePlayback(track.id);
    } catch (error) {
      this.statusMessage = error.message;
      this.render();
      this.playNext();
      return;
    }

    let player = this.pickPlayer();
    if (!player) {
      this.statusMessage = "Install mpv or FFmpeg (ffplay), then reopen Neritium TUI.";
      this.render();
      return;
    }
    await this.proxy.start();
    let streamUrl;
    try {
      streamUrl = await this.proxy.addBuffered(source.url, source.mimeType);
    } catch (error) {
      this.statusMessage = `Audio download failed: ${error.message}`;
      this.render();
      this.playNext();
      return;
    }
    const [command, args] = player;
    const ipc = command === "mpv" ? new MpvIpc(ipcPipePath()) : null;
    const volumeArgs = this.volume == null
      ? []
      : command === "mpv"
        ? [`--volume=${this.volume}`]
        : ["-volume", String(this.volume)];
    const child = spawn(
      command,
      [
        ...args,
        ...(ipc ? [`--input-ipc-server=${ipc.path}`] : []),
        ...volumeArgs,
        streamUrl,
      ],
      { stdio: "ignore", windowsHide: true },
    );
    this.current = {
      track,
      child,
      startedAt: Date.now(),
      lyrics: null,
      ipc,
    };
    if (ipc) {
      ipc.connect().then((ok) => {
        if (!ok || this.current?.ipc !== ipc) return;
        ipc.request(["observe_property", 1, "pause"]).catch(() => {});
        ipc.request(["observe_property", 2, "duration"]).catch(() => {});
        if (this.volume != null) ipc.request(["set_property", "volume", this.volume]).catch(() => {});
        this.render();
      });
    }
    this.lastLyric = "";
    this.statusMessage = `Playing ${track.title}.`;
    fetchLyrics(track).then((lyrics) => {
      if (this.current?.track.id === track.id) {
        this.current.lyrics = lyrics;
        this.render();
      }
    });
    child.once("exit", () => {
      if (this.current?.child !== child) return;
      this.current.ipc?.close();
      this.current = null;
      this.statusMessage = `Finished ${G.open}${track.title}${G.close}.`;
      this.playNext();
    });
    child.once("error", () => {
      if (this.current?.child !== child) return;
      this.current = null;
      this.statusMessage = `Could not start ${command}. Check that it is on PATH.`;
      this.render();
    });
    this.render();
  }

  pickPlayer() {
    if (this._resolvedPlayer !== undefined) return this._resolvedPlayer;
    this._resolvedPlayer = hasCommand("mpv")
      ? ["mpv", PLAYERS.mpv]
      : hasCommand("ffplay")
        ? ["ffplay", PLAYERS.ffplay]
        : null;
    return this._resolvedPlayer;
  }

  stop(announce = true) {
    if (this.current?.child) {
      const child = this.current.child;
      this.current.ipc?.close();
      this.current = null;
      child.removeAllListeners("exit");
      child.kill();
    }
    if (announce) {
      this.statusMessage = "Playback stopped.";
      this.render();
    }
  }

  async next() {
    if (this.current) this.stop(false);
    await this.playNext();
  }

  async playNext() {
    const track = this.queue.shift();
    if (track && this.repeatQueue) this.queue.push(track);
    if (!track) {
      if (!this.current) this.statusMessage = "Queue is empty. Search for something to play.";
      this.render();
      return;
    }
    this.activePane = "results";
    await this.start(track);
  }

  async togglePause() {
    const ipc = this.current?.ipc;
    if (!ipc?.connected) {
      this.statusMessage = "Pause and resume need mpv; ffplay cannot be controlled.";
      this.render();
      return;
    }
    await ipc.request(["cycle", "pause"]).catch(() => {});
  }

  async seekBy(deltaSeconds) {
    const ipc = this.current?.ipc;
    if (!ipc?.connected) {
      this.statusMessage = "Seeking needs mpv; ffplay cannot be controlled.";
      this.render();
      return;
    }
    await ipc.request(["seek", deltaSeconds]).catch(() => {});
    // Refresh the bar right away instead of waiting for the next tick.
    ipc.request(["get_property", "time-pos"])
      .then((value) => {
        if (typeof value === "number" && this.current?.ipc === ipc) ipc.positionSec = value;
        this.render();
      })
      .catch(() => {});
  }

  async changeVolume(delta) {
    this.volume = Math.min(130, Math.max(0, (this.volume ?? 100) + delta));
    await this.current?.ipc?.request(["set_property", "volume", this.volume]).catch(() => {});
    this.statusMessage = `Volume ${this.volume}.`;
    this.render();
  }

  moveQueueSelection(delta) {
    if (this.activePane !== "queue" || !this.queue.length) return false;
    const moved = moveQueueItem(this.queue, this.selectedQueue, delta);
    this.queue = moved.queue;
    this.selectedQueue = moved.selected;
    this.render();
    return true;
  }

  shuffle() {
    if (this.queue.length < 2) {
      this.statusMessage = "Nothing to shuffle yet.";
      this.render();
      return;
    }
    this.queue = shuffleQueue(this.queue);
    this.statusMessage = `Shuffled ${this.queue.length} queued tracks.`;
    this.render();
  }

  toggleRepeat() {
    this.repeatQueue = !this.repeatQueue;
    this.statusMessage = `Repeat ${this.repeatQueue ? "on: the queue loops" : "off"}.`;
    this.render();
  }

  async handleKey(sequence, key = {}) {
    if (key.ctrl && key.name === "c") return this.shutdown();
    if (key.name === "up") return this.select(-1);
    if (key.name === "down") {
      if (this.searchFocus && this.results.length) {
        this.searchFocus = false;
        this.activePane = "results";
        this.selectedResult = 0;
        this.render();
        return;
      }
      return this.select(1);
    }
    if (key.name === "tab") {
      this.searchFocus = false;
      this.activePane = this.activePane === "results" ? "queue" : "results";
      this.render();
      return;
    }
    if (key.name === "return") {
      if (this.searchFocus) return this.search();
      return this.playSelected();
    }
    if (key.name === "backspace") {
      if (this.searchFocus) this.query = this.query.slice(0, -1);
      this.render();
      return;
    }
    if (key.name === "escape") {
      if (this.helpOpen) this.helpOpen = false;
      else if (this.searchFocus) this.searchFocus = false;
      else this.query = "";
      this.render();
      return;
    }
    if (this.searchFocus) {
      if (key.name === "space") this.query += " ";
      else if (sequence && !key.ctrl && !key.meta && sequence.length === 1 && sequence >= " ") this.query += sequence;
      this.render();
      return;
    }

    switch (key.name ?? sequence) {
      case "x":
      case "q":
        this.shutdown();
        break;
      case "a":
        await this.addSelected();
        break;
      case "d":
        if (this.activePane === "queue" && this.queue.length) {
          const [removed] = this.queue.splice(this.selectedQueue, 1);
          this.selectedQueue = Math.max(0, Math.min(this.selectedQueue, this.queue.length - 1));
          this.statusMessage = `Removed ${G.open}${removed.title}${G.close} from the queue.`;
          this.render();
        }
        break;
      case "n":
        await this.next();
        break;
      case "s":
        this.stop();
        break;
      case "l":
        this.lyricsEnabled = !this.lyricsEnabled;
        this.statusMessage = `Lyrics ${this.lyricsEnabled ? "shown" : "hidden"}.`;
        this.render();
        break;
      case "space":
      case "p":
        await this.togglePause();
        break;
      case "left":
        await this.seekBy(-10);
        break;
      case "right":
        await this.seekBy(10);
        break;
      // Plain +/=/- come through with key.name undefined, so the match is
      // on the sequence; numpad variants arrive as named keys.
      case "+":
      case "=":
      case "plus":
        await this.changeVolume(5);
        break;
      case "-":
      case "_":
      case "minus":
        await this.changeVolume(-5);
        break;
      case "j":
      case "k":
        // j/k reorder the queue when the queue pane is active; otherwise
        // they are just characters someone may want to search for.
        if (this.activePane === "queue") {
          this.moveQueueSelection(key.name === "j" ? 1 : -1);
        } else {
          this.beginSearchTyping(sequence);
        }
        break;
      case "r":
        this.toggleRepeat();
        break;
      case "z":
        this.shuffle();
        break;
      case "/":
        this.searchFocus = true;
        this.render();
        break;
      case "?":
        this.helpOpen = !this.helpOpen;
        this.statusMessage = this.helpOpen
          ? "Key list shown in the results pane. Press ? again to close."
          : "Help closed.";
        this.render();
        break;
      default:
        this.beginSearchTyping(sequence);
    }
  }

  beginSearchTyping(sequence) {
    if (sequence && sequence.length === 1 && sequence >= " ") {
      this.searchFocus = true;
      this.query += sequence;
      this.render();
    }
  }

  startTicker() {
    // Clear any previous interval first so a stray second call can never
    // double-render the frame twice per tick.
    if (this.ticker) clearInterval(this.ticker);
    this.ticker = setInterval(() => {
      const ipc = this.current?.ipc;
      if (ipc?.connected) {
        ipc.request(["get_property", "time-pos"])
          .then((value) => {
            if (typeof value === "number" && this.current?.ipc === ipc) ipc.positionSec = value;
          })
          .catch(() => {});
      }
      if (this.current || this.stdinIsTty) this.render();
    }, 500);
  }

  enableTerminal() {
    // A re-entrant call (double launch, resize storm handler) would stack a
    // second keypress listener: every key would act twice per press.
    if (this.terminalEnabled) return;
    this.terminalEnabled = true;
    // Only wires keypresses on a real terminal. On a piped stdin (inline
    // `node -e`, test runners) emitKeypressEvents starts a read loop the
    // harness never closes, holding the process open until it is killed.
    if (!process.stdin.isTTY) {
      this.stdinIsTty = false;
      return;
    }
    readline.emitKeypressEvents(process.stdin);
    if (process.stdin.isTTY) process.stdin.setRawMode(true);
    this.onKeypress = (sequence, key) => {
      this.handleKey(sequence, key).catch((error) => {
        this.statusMessage = error.message;
        this.render();
      });
    };
    process.stdin.on("keypress", this.onKeypress);
    // A paused stdin stays unreferenced; when the terminal feeds keys the
    // listener above handles them without ever resuming the stream.
    this.onResize = () => {
      // A taller earlier frame leaves rows behind on shrink; repaint clean.
      // Debounced: resize storms fire dozens of events per gesture.
      if (this.resizeTimer) clearTimeout(this.resizeTimer);
      this.resizeTimer = setTimeout(() => {
        this.write(`${ESC}2J${ESC}H`);
        this.render();
      }, 80);
    };
    process.stdout.on("resize", this.onResize);
  }

  runInteractive() {
    this.enableTerminal();
    // Start from a blank console: whatever the shell printed before, or a
    // frame from an earlier run, must not bleed through the first paint.
    this.write(`${ESC}2J${ESC}H`);
    this.startTicker();
    this.render();
  }

  runPiped() {
    this.write(`Neritium TUI ${VERSION}\nSearch YouTube Music, play a result by number. Commands: help, next, pause, resume, seek <sec>, vol <n>, repeat, shuffle, stop, queue, quit.\n\n`);
    this.input = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
    this.input.on("line", async (line) => {
      const value = line.trim();
      if (!value) return;
      if (/^\d+$/.test(value)) {
        const index = Number(value) - 1;
        const track = this.results[index];
        if (!track) return this.write(`No result ${value}. Search first.\n`);
        await this.start(track);
        return;
      }
      if (["quit", "exit", "x"].includes(value.toLowerCase())) return this.shutdown();
      if (["next", "n"].includes(value.toLowerCase())) return this.next();
      if (["stop", "s"].includes(value.toLowerCase())) return this.stop();
      if (["pause"].includes(value.toLowerCase())) return this.togglePause();
      if (["resume", "play"].includes(value.toLowerCase())) {
        if (this.current?.ipc?.connected) return this.togglePause();
        this.write("Nothing playing with a controllable player (mpv).\n");
        return;
      }
      if (/^seek\s+(-?\d+)s?$/i.test(value)) {
        return this.seekBy(Number(/seek\s+(-?\d+)/i.exec(value)[1]));
      }
      if (/^vol(?:ume)?\s+(\d+)$/i.test(value)) {
        this.volume = Math.min(130, Math.max(0, Number(/^vol(?:ume)?\s+(\d+)$/i.exec(value)[1])));
        await this.current?.ipc?.request(["set_property", "volume", this.volume]).catch(() => {});
        this.write(`Volume ${this.volume}.\n`);
        return;
      }
      if (["repeat", "r"].includes(value.toLowerCase())) {
        this.toggleRepeat();
        this.write(`Repeat ${this.repeatQueue ? "on: the queue loops" : "off"}.\n`);
        return;
      }
      if (["shuffle", "z"].includes(value.toLowerCase())) {
        this.shuffle();
        this.write(this.queue.length ? `Shuffled ${this.queue.length} queued tracks.\n` : "Nothing to shuffle yet.\n");
        return;
      }
      if (["queue", "q"].includes(value.toLowerCase())) {
        this.write(this.queue.length
          ? this.queue.map((track, index) => `${index + 1}. ${track.title} / ${track.artist}`).join("\n") + "\n"
          : "Queue is empty.\n");
        return;
      }
      if (value.toLowerCase() === "help") {
        this.write("Enter a search, then a result number to play. Commands: next, stop, queue, quit.\n");
        return;
      }
      try {
        this.query = value;
        this.loading = true;
        this.write(`Searching YouTube Music for “${value}”…\n`);
        this.results = await searchTracks(value);
        this.loading = false;
        this.write(this.results.length
          ? this.results.map((track, index) => `${index + 1}. ${track.title} / ${track.artist}${track.durationMs ? ` / ${formatTime(track.durationMs)}` : ""}`).join("\n") + "\n"
          : "No playable tracks found.\n");
      } catch (error) {
        this.loading = false;
        this.write(`Search failed: ${error.message}\n`);
      }
    });
    this.input.on("close", () => this.shutdown());
  }

  shutdown() {
    if (this.exiting) return;
    this.exiting = true;
    NeritiumTui.running = null;
    clearInterval(this.ticker);
    this.ticker = null;
    if (this.resizeTimer) {
      clearTimeout(this.resizeTimer);
      this.resizeTimer = null;
    }
    if (this.onKeypress) {
      process.stdin.removeListener("keypress", this.onKeypress);
      this.onKeypress = null;
    }
    if (this.onResize) {
      process.stdout.removeListener("resize", this.onResize);
      this.onResize = null;
    }
    this.stop(false);
    this.proxy.stop();
    if (process.stdin.isTTY && process.stdin.isRaw) process.stdin.setRawMode(false);
    this.write(`${ESC}?25h${ESC}0m${ESC}2J${ESC}H`);
    this.input?.close();
    if (!this.stdinIsTty) {
      process.exitCode = 0;
    }
  }

  run() {
    // A second invocation (double-launch, test double-run, re-entry) would
    // stack tickers, keypress listeners, and proxy servers on one console and
    // smear two frames over each other. One live instance per process.
    if (NeritiumTui.running && NeritiumTui.running !== this) {
      this.write(`Neritium TUI is already running in this process.\n`);
      process.exitCode = 1;
      return;
    }
    if (this.exiting || this.running) return;
    this.running = true;
    NeritiumTui.running = this;
    if (this.stdinIsTty) this.runInteractive();
    else this.runPiped();
  }
}

function visibleLength(text) {
  return String(text).replace(/\x1b\[[0-9;]*m/g, "").length;
}

function padAnsi(text, width) {
  // clip first so styled content can never spill past its pane
  const clipped = clipLine(text, width);
  return `${clipped}${" ".repeat(Math.max(0, width - visibleLength(clipped)))}`;
}

export function main(argv = process.argv.slice(2)) {
  if (argv.includes("--version") || argv.includes("-v")) {
    process.stdout.write(`neritium-tui ${VERSION}\n`);
    return;
  }
  if (argv.includes("--help") || argv.includes("-h")) {
    process.stdout.write(`Neritium TUI ${VERSION}\n\nRun without flags for the keyboard interface.\n\nKeys: arrows move, Enter play/search, a queue, Tab switch panes, n next, space pause, left/right seek, +/- volume, j/k move queue item, r repeat, z shuffle, s stop, / search, l lyrics, x quit.\n\nAudio requires mpv or ffplay on PATH. Pause, seek, volume, and the true progress bar need mpv.\n\nPiped mode also accepts: pause, resume, seek <sec>, vol <n>, repeat, shuffle.\n`);
    return;
  }
  new NeritiumTui().run();
}

const invoked = (() => {
  if (!process.argv[1]) return false;
  try {
    const argvPath = fileURLToPath(pathToFileURL(process.argv[1]).href);
    return fs.realpathSync(argvPath) === fs.realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
})();
if (invoked) main();
