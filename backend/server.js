/**
 * Neritium self-hosted backend — one Node process for everything the
 * Cloudflare deployment runs across four Workers:
 *
 *   /v1/*            api-worker      (auth, library, playback, lyrics, …)
 *   /rooms /create   party-worker    (listen-party relay)
 *   /playlists/*     playlist-worker (shared playlists, D1 → sqlite)
 *   /activity /announcements /interactions /voice/* /health
 *                    discord-bot     (slash commands, presence DO, voice bridge)
 *
 * Replaced Cloudflare surfaces (see runtime/):
 *   Durable Objects → per-name class instances, sqlite storage + alarms
 *   D1              → sqlite (playlist-worker/migrations auto-applied)
 *   KV (BOT_STATE)  → sqlite
 *   crons           → setInterval (the bot's every-minute schedule)
 *   request.cf      → geo from reverse-proxy headers (see README)
 *
 * Run: `node server.js` (needs a bundled dist/ — `npm run build` first).
 */

import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { WebSocketServer } from "ws";
import { installUpgradeResponse } from "./runtime/response.js";
import { openStore, makeKv, makeD1 } from "./runtime/store.js";
import { makeDoNamespace, WebSocketPair } from "./runtime/durable.js";

installUpgradeResponse(WebSocketPair);

const here = path.dirname(fileURLToPath(import.meta.url));

// Minimal .env loader (KEY=VALUE, # comments, quoted values kept verbatim).
const envFile = path.join(here, ".env");
if (fs.existsSync(envFile)) {
  for (const line of fs.readFileSync(envFile, "utf8").split(/\r?\n/)) {
    const match = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/);
    if (!match || line.trim().startsWith("#")) continue;
    if (process.env[match[1]] === undefined) process.env[match[1]] = match[2];
  }
}

const env = process.env;
const PORT = Number(env.PORT || 8787);
const HOST = env.HOST || "127.0.0.1";
const selfBase = `http://127.0.0.1:${PORT}`;

if (!env.JWT_SECRET) {
  console.error("server: JWT_SECRET is required (see .env.example)");
  process.exit(1);
}

const db = openStore(path.join(env.DATA_DIR || path.join(here, "data"), "state.db"));

const [apiMod, partyMod, playlistsMod, botMod] = await Promise.all([
  import(pathToFileURL(path.join(here, "dist/api.js"))),
  import(pathToFileURL(path.join(here, "dist/party.js"))),
  import(pathToFileURL(path.join(here, "dist/playlists.js"))),
  import(pathToFileURL(path.join(here, "dist/bot.js"))),
]);
const apiHandler = apiMod.default;
const partyHandler = partyMod.default;
const playlistsHandler = playlistsMod.default;
const botHandler = botMod.default;

// ---------------------------------------------------------------------------
// Environments — one per worker, mirroring the bindings in each wrangler.toml
// ---------------------------------------------------------------------------

const apiEnv = {
  SUPABASE_URL: env.SUPABASE_URL,
  SUPABASE_SERVICE_ROLE_KEY: env.SUPABASE_SERVICE_ROLE_KEY,
  JWT_SECRET: env.JWT_SECRET,
  STREAM_SIGNING_SECRET: env.STREAM_SIGNING_SECRET || env.JWT_SECRET,
  TURNSTILE_MODE: env.TURNSTILE_MODE,
  TURNSTILE_SITE_KEY: env.TURNSTILE_SITE_KEY,
  TURNSTILE_SECRET: env.TURNSTILE_SECRET,
  ALLOWED_ORIGINS: env.ALLOWED_ORIGINS || "*",
  ACCESS_TOKEN_TTL_SECONDS: env.ACCESS_TOKEN_TTL_SECONDS || "900",
  REFRESH_TOKEN_TTL_DAYS: env.REFRESH_TOKEN_TTL_DAYS || "30",
  GEO_BLOCK_DISABLED: env.GEO_BLOCK_DISABLED,
  LOSSLESS_MASTER_BASE_URL: env.LOSSLESS_MASTER_BASE_URL,
  STEMS_SERVICE_URL: env.STEMS_SERVICE_URL,
  STEMS_SERVICE_TOKEN: env.STEMS_SERVICE_TOKEN,
  SPICY_LYRICS_API_KEY: env.SPICY_LYRICS_API_KEY,
  MUZO_API_KEY: env.MUZO_API_KEY,
  LRCRED_USER_AGENT: env.LRCRED_USER_AGENT,
  DISCORD_CLIENT_ID: env.DISCORD_CLIENT_ID,
  DISCORD_CLIENT_SECRET: env.DISCORD_CLIENT_SECRET,
  DISCORD_REDIRECT_URI: env.DISCORD_REDIRECT_URI,
};

const partyEnv = {
  ROOMS: makeDoNamespace(db, "room", partyMod.Room, () => ({})),
};

const playlistsEnv = {
  DB: makeD1(db, path.join(here, "..", "playlist-worker", "migrations")),
  // Auth = a /v1/me call against the same deployment (service binding → self).
  PRIMARY_API_URL: env.PRIMARY_API_URL || selfBase,
};

const botState = makeKv(db);
const gatewayNamespace = makeDoNamespace(db, "gateway", botMod.GatewayDO, () => ({
  DISCORD_BOT_TOKEN: env.DISCORD_BOT_TOKEN,
}));
const bridgeNamespace = makeDoNamespace(db, "bridge", botMod.VoiceBridgeDO, () => ({
  DISCORD_BOT_TOKEN: env.DISCORD_BOT_TOKEN,
  VOICE_HOST_SECRET: env.VOICE_HOST_SECRET,
  BOT_STATE: botState,
}));

const botEnv = {
  DISCORD_BOT_TOKEN: env.DISCORD_BOT_TOKEN,
  DISCORD_PUBLIC_KEY: env.DISCORD_PUBLIC_KEY,
  API_BASE: env.API_BASE || selfBase,
  RELEASES_LATEST:
    env.RELEASES_LATEST ||
    "https://raw.githubusercontent.com/Neritium/neritium-releases/main/latest.json",
  RELEASES_API:
    env.RELEASES_API ||
    "https://api.github.com/repos/Neritium/neritium-releases/releases",
  CHANGELOG_CHANNEL_ID: env.CHANGELOG_CHANNEL_ID,
  STATUS_CHANNEL_ID: env.STATUS_CHANNEL_ID,
  DOWNLOADS_CHANNEL_ID: env.DOWNLOADS_CHANNEL_ID,
  BOT_APPLICATION_ID: env.BOT_APPLICATION_ID,
  VOICE_HOST_SECRET: env.VOICE_HOST_SECRET,
  BOT_STATE: botState,
  GATEWAY_DO: gatewayNamespace,
  VOICE_BRIDGE_DO: bridgeNamespace,
};

// ---------------------------------------------------------------------------
// Dispatch — the four route tables are disjoint except /health, which the api
// owns (it reports real database health; the bot's gateway is poked by cron).
// ---------------------------------------------------------------------------

const BOT_PATHS = new Set([
  "/activity",
  "/announcements",
  "/interactions",
  "/voice/test",
  "/voice/result",
  "/voice/ws",
]);

function pick(url) {
  const p = url.pathname;
  if (BOT_PATHS.has(p)) return [botHandler, botEnv];
  if (p === "/rooms" || p === "/create" || p.startsWith("/rooms/")) {
    return [partyHandler, partyEnv];
  }
  if (p === "/playlists" || p.startsWith("/playlists/")) {
    return [playlistsHandler, playlistsEnv];
  }
  return [apiHandler, apiEnv];
}

const ctx = {
  waitUntil(promise) {
    void Promise.resolve(promise).catch(() => {});
  },
  passThroughOnException() {},
};

/**
 * Geo on a VPS: Cloudflare's `request.cf` does not exist here. When the VPS
 * sits behind a Cloudflare proxy, `cf-ipcountry` arrives on every request and
 * country blocking works as-is. A reverse proxy can also inject explicit
 * headers (GEO_COUNTRY_HEADER / GEO_ASN_HEADER). Without any of them the gate
 * allows everything — set GEO_BLOCK_DISABLED=1 to make that explicit.
 */
const COUNTRY_HEADER = (env.GEO_COUNTRY_HEADER || "cf-ipcountry").toLowerCase();
const ASN_HEADER = env.GEO_ASN_HEADER?.toLowerCase();


const HOP_HEADERS = new Set([
  "connection",
  "keep-alive",
  "upgrade",
  "proxy-authenticate",
  "proxy-authorization",
  "te",
  "trailer",
  "transfer-encoding",
  "host",
  "content-length",
]);

async function toWebRequest(req, url) {
  const headers = new Headers();
  for (const [name, value] of Object.entries(req.headers)) {
    if (!HOP_HEADERS.has(name.toLowerCase())) headers.set(name, value);
  }
  const init = { method: req.method, headers };
  if (req.method !== "GET" && req.method !== "HEAD") {
    init.body = Buffer.concat(await readBody(req));
    init.duplex = "half";
  }
  const request = new Request(url, init);
  const country = headers.get(COUNTRY_HEADER) || undefined;
  const asn = ASN_HEADER
    ? Number.parseInt(headers.get(ASN_HEADER) || "", 10) || undefined
    : undefined;
  if (country !== undefined || asn !== undefined) {
    Object.defineProperty(request, "cf", { value: { country, asn } });
  }
  return request;
}

function readBody(req) {
  const chunks = [];
  return new Promise((resolve, reject) => {
    req.on("data", (chunk) => chunks.push(chunk));
    req.on("end", () => resolve(chunks));
    req.on("error", reject);
  });
}

const server = http.createServer(async (req, resp) => {
  const url = new URL(req.url, selfBase);
  try {
    const [handler, handlerEnv] = pick(url);
    const request = await toWebRequest(req, url);
    const response = await handler.fetch(request, handlerEnv, ctx);
    if (response && response.__neritiumUpgrade) {
      // Upgrades arrive through the `upgrade` event; a normal request should
      // never produce one.
      resp.statusCode = 500;
      resp.end("expected a websocket upgrade");
      return;
    }
    const headers = Object.fromEntries(response.headers.entries());
    resp.writeHead(response.status, headers);
    if (response.body) {
      for await (const chunk of response.body) resp.write(chunk);
    }
    resp.end();
  } catch (error) {
    console.error(`http ${req.method} ${url.pathname}:`, error);
    if (!resp.headersSent) {
      resp.writeHead(500, { "content-type": "application/json" });
    }
    resp.end(JSON.stringify({ error: "internal error" }));
  }
});

// ---------------------------------------------------------------------------
// WebSocket upgrades — the only inbound socket is /voice/ws (the voice host).
// The bot handler routes it into the voice-bridge DO, which returns a
// 101-flavored Response carrying the DoSocket half; we complete the real
// handshake here and bridge the two.
// ---------------------------------------------------------------------------

const wss = new WebSocketServer({ noServer: true });

server.on("upgrade", async (req, socket, head) => {
  const url = new URL(req.url, selfBase);
  if (url.pathname !== "/voice/ws") {
    socket.destroy();
    return;
  }
  try {
    const request = await toWebRequest(req, url);
    const response = await botHandler.fetch(request, botEnv, ctx);
    const socketHalf = response?.__neritiumUpgrade?.webSocket;
    if (!(socketHalf instanceof Object) || !socketHalf.__doInstance) {
      socket.write("HTTP/1.1 500 Internal Server Error\r\n\r\n");
      socket.destroy();
      return;
    }
    wss.handleUpgrade(req, socket, head, (real) => {
      socketHalf.__real = real;
      real.on("message", (data, isBinary) => {
        void socketHalf.__doInstance.run("webSocketMessage", [
          socketHalf,
          isBinary ? data : data.toString(),
        ]);
      });
      real.on("close", (code, reason) => {
        const sockets = socketHalf.__doState.__instance.sockets;
        const index = sockets.indexOf(socketHalf);
        if (index >= 0) sockets.splice(index, 1);
        socketHalf.__emitClose(code, String(reason ?? ""));
        void socketHalf.__doInstance.run("webSocketClose", [
          socketHalf,
          code,
          String(reason ?? ""),
        ]);
      });
      console.log("voice bridge: host connected");
    });
  } catch (error) {
    console.error("voice bridge upgrade failed:", error);
    socket.destroy();
  }
});

// ---------------------------------------------------------------------------
// Cron — the bot worker's every-minute schedule (release cards + gateway poke).
// ---------------------------------------------------------------------------

async function runCron() {
  if (!botHandler.scheduled) return;
  if (!env.DISCORD_BOT_TOKEN) return; // bot not configured on this host
  try {
    await botHandler.scheduled({ cron: "* * * * *" }, botEnv, ctx);
  } catch (error) {
    console.error("cron failed:", error);
  }
}

const dataDir = env.DATA_DIR || path.join(here, "data");

server.listen(PORT, HOST, () => {
  console.log(`server: listening on ${HOST}:${PORT}`);
  console.log(`server: data dir ${dataDir}`);
  // Warm the gateway a few seconds in, then keep the every-minute cadence.
  setTimeout(() => void runCron(), 5000).unref();
  setInterval(() => void runCron(), 60_000).unref();
});
