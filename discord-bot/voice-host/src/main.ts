/**
 * Neritium voice host — runs on a machine with real UDP access (Workers
 * cannot join Discord voice channels). Pairs with the neritium-discord-bot
 * Worker:
 *
 *   Worker /play|/skip|/stop → KV job queue → this host polls /voice/next
 *   this host → /voice/result → Worker edits the slash-command reply
 *
 * The host resolves tracks through the same API the app uses
 * (POST /v1/tracks/:id/playback → signed /v1/stream/<token>), so what plays
 * in voice is what the app would play.
 *
 * Gateway sharding: this host connects as shard [0,2] — the Worker's presence
 * DO owns [1,2]. Guild event routing uses (guildId >> 22) % shardCount and
 * the support server maps to shard 0, so this session receives its events
 * (voice states). Do not change shardCount without moving the DO's shard.
 */

import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import { Readable } from "node:stream";
import { fileURLToPath } from "node:url";
import {
  ChannelType,
  Client,
  Events,
  GatewayIntentBits,
} from "discord.js";
import {
  AudioPlayer,
  AudioPlayerStatus,
  NoSubscriberBehavior,
  StreamType,
  VoiceConnectionStatus,
  createAudioPlayer,
  createAudioResource,
  entersState,
  joinVoiceChannel,
} from "@discordjs/voice";

const here = path.dirname(fileURLToPath(import.meta.url));

// --- tiny .env loader (no dotenv dependency) ---
const envFile = path.join(here, "..", ".env");
if (fs.existsSync(envFile)) {
  for (const line of fs.readFileSync(envFile, "utf-8").split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*"?([^"\n]*)"?\s*$/);
    if (m && !(m[1] in process.env)) process.env[m[1]] = m[2].trim();
  }
}

const {
  DISCORD_BOT_TOKEN,
  WORKER_URL = "https://api.neritium.xyz",
  VOICE_HOST_SECRET,
  SHARD_ID = "0",
  SHARD_COUNT = "2",
  POLL_MS = "2000",
  NERITIUM_API = "https://api.neritium.xyz",
} = process.env;

if (!DISCORD_BOT_TOKEN || !VOICE_HOST_SECRET) {
  console.error("DISCORD_BOT_TOKEN and VOICE_HOST_SECRET are required (voice-host/.env)");
  process.exit(1);
}

// single instance: two hosts split the gateway shard and steal each other's
// jobs, so a duplicate start exits immediately
const lock = net.createServer();
lock.once("error", () => {
  console.error("voice host is already running (single-instance lock held)");
  process.exit(0);
});
lock.listen(45637, "127.0.0.1", () => {
  lock.unref();
});

// ---------------------------------------------------------------------------
// Track resolution: YT Music search → Neritium playback endpoint → stream URL
// ---------------------------------------------------------------------------

interface FoundTrack {
  videoId: string;
  title: string;
  author: string;
}

async function ytMusicSearch(query: string): Promise<FoundTrack | null> {
  const body = {
    context: {
      client: {
        clientName: "WEB_REMIX",
        clientVersion: "1.20240101.01.00",
        hl: "en",
        gl: "US",
      },
    },
    query,
  };
  const res = await fetch(
    "https://music.youtube.com/youtubei/v1/search?prettyPrint=false",
    {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "user-agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) NeritiumVoiceHost/1.0",
        origin: "https://music.youtube.com",
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(10_000),
    },
  );
  if (!res.ok) throw new Error(`YT Music search HTTP ${res.status}`);
  const data = await res.json();

  // The musicResponsiveListItemRenderer's play button carries the videoId;
  // full songs (flexColumnCount >= 3) are preferred over videos.
  let fallback: FoundTrack | null = null;
  const found: FoundTrack | null | undefined = (function walk(node: unknown): FoundTrack | null | undefined {
    if (!node || typeof node !== "object") return undefined;
    const obj = node as Record<string, unknown>;
    if (obj.musicResponsiveListItemRenderer) {
      const item = obj.musicResponsiveListItemRenderer as Record<string, unknown>;
      const columns = (item.flexColumns as unknown[] | undefined)?.length ?? 0;
      const endpoint = item.overlay
        ?? item.playlistItemData
        ?? item.flexColumns;
      const videoId = findVideoId(endpoint);
      if (videoId) {
        const title = findText(item.flexColumns as unknown[]) ?? query;
        if (columns >= 3) return { videoId, title, author: "" };
        fallback ??= { videoId, title, author: "" };
      }
    }
    for (const value of Object.values(obj)) {
      const result = walk(value);
      if (result) return result;
    }
    return undefined;
  })(data);
  return found ?? fallback;
}

function findVideoId(node: unknown): string | null {
  if (!node || typeof node !== "object") return null;
  const obj = node as Record<string, unknown>;
  if (typeof obj.videoId === "string") return obj.videoId;
  for (const value of Object.values(obj)) {
    const found = findVideoId(value);
    if (found) return found;
  }
  return null;
}

function findText(node: unknown): string | null {
  if (!node || typeof node !== "object") return null;
  const obj = node as Record<string, unknown>;
  if (obj.text && typeof obj.text === "object") {
    const runs = (obj.text as Record<string, unknown>).runs as
      | Record<string, unknown>[]
      | undefined;
    if (runs?.length && typeof runs[0].text === "string") {
      return runs[0].text.slice(0, 100);
    }
  }
  for (const value of Object.values(obj)) {
    const found = findText(value);
    if (found) return found;
  }
  return null;
}

/**
 * Same profiles the app's server resolver uses — clients that return a
 * direct, playable audio URL with no signature cipher to solve. The host
 * resolves directly from YouTube first (residential IP, same as the app's
 * own client path) and falls back to the API proxy if that fails.
 */
const CLIENT_PROFILES = [
  {
    clientName: "ANDROID_VR",
    clientVersion: "1.62.27",
    extra: {
      deviceMake: "Oculus",
      deviceModel: "Quest 3",
      osName: "Android",
      osVersion: "12",
      androidSdkVersion: 32,
    },
    userAgent:
      "com.google.android.apps.youtube.vr.oculus/1.62.27 (Linux; U; Android 12; GB) gzip",
  },
  {
    clientName: "IOS",
    clientVersion: "20.10.4",
    extra: {
      deviceMake: "Apple",
      deviceModel: "iPhone16,2",
      osName: "iPhone",
      osVersion: "18.3.2.22D82",
    },
    userAgent:
      "com.google.ios.youtube/20.10.4 (iPhone16,2; U; CPU iOS 18_3_2 like Mac OS X;)",
  },
] as const;

interface DirectFormat {
  url: string;
  bitrate: number;
}

interface ResolvedStream {
  url: string;
  mimeType: string;
  /** googlevideo URLs are UA-locked to the client that minted them */
  fetchUserAgent?: string;
}

async function resolveDirect(videoId: string): Promise<ResolvedStream | null> {
  const failures: string[] = [];
  for (const profile of CLIENT_PROFILES) {
    try {
      const res = await fetch(
        "https://www.youtube.com/youtubei/v1/player?prettyPrint=false",
        {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "user-agent": profile.userAgent,
            origin: "https://www.youtube.com",
          },
          body: JSON.stringify({
            videoId,
            context: {
              client: {
                clientName: profile.clientName,
                clientVersion: profile.clientVersion,
                hl: "en",
                gl: "US",
                ...profile.extra,
              },
            },
            contentCheckOk: true,
            racyCheckOk: true,
          }),
          signal: AbortSignal.timeout(15_000),
        },
      );
      if (!res.ok) {
        failures.push(`${profile.clientName}: HTTP ${res.status}`);
        continue;
      }
      const data = (await res.json()) as {
        playabilityStatus?: { status?: string; reason?: string };
        streamingData?: { adaptiveFormats?: DirectFormat[] };
      };
      const formats = data.streamingData?.adaptiveFormats ?? [];
      const audio = formats
        .filter(
          (f) =>
            typeof f.url === "string" && f.url && typeof f.mimeType === "string" && f.mimeType.startsWith("audio/"),
        )
        // opus in webm first: Discord speaks opus natively, so those go to the
        // cheap WebmOpus demuxer instead of the fragile ffmpeg-ogg transcode
        .sort((a, b) => {
          const opusA = a.mimeType?.includes("opus") ? 1 : 0;
          const opusB = b.mimeType?.includes("opus") ? 1 : 0;
          if (opusA !== opusB) return opusB - opusA;
          return (b.bitrate ?? 0) - (a.bitrate ?? 0);
        })[0];
      if (!audio?.url) {
        failures.push(
          `${profile.clientName}: ${data.playabilityStatus?.reason ?? "no audio format"}`,
        );
        continue;
      }
      return { url: audio.url, mimeType: audio.mimeType ?? "", fetchUserAgent: profile.userAgent };
    } catch (error) {
      failures.push(
        `${profile.clientName}: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }
  console.log(`direct resolution failed (${failures.join("; ")}); trying API proxy`);
  return null;
}

async function resolveViaApi(videoId: string): Promise<ResolvedStream> {
  const res = await fetch(`${NERITIUM_API}/v1/tracks/${videoId}/playback`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({}),
    signal: AbortSignal.timeout(20_000),
  });
  if (!res.ok) {
    const detail = (await res.text().catch(() => "")).slice(0, 200);
    throw new Error(`Playback resolution failed (HTTP ${res.status})${detail ? `: ${detail}` : ""}`);
  }
  const data = (await res.json()) as { streamUrl?: string; mimeType?: string };
  if (!data.streamUrl) throw new Error("Playback resolution returned no stream");
  return {
    url: data.streamUrl.startsWith("http")
      ? data.streamUrl
      : `${NERITIUM_API}${data.streamUrl}`,
    mimeType: data.mimeType ?? "",
  };
}

async function resolveStream(videoId: string): Promise<ResolvedStream> {
  const direct = await resolveDirect(videoId);
  if (direct) return direct;
  return resolveViaApi(videoId);
}

// ---------------------------------------------------------------------------
// Voice state
// ---------------------------------------------------------------------------

const client = new Client({
  intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildVoiceStates],
  shards: [Number(SHARD_ID)],
  shardCount: Number(SHARD_COUNT),
});

const player: AudioPlayer = createAudioPlayer({
  behaviors: { noSubscriber: NoSubscriberBehavior.Play },
});

// loud diagnostics: silent playback usually hides inside one of these
player.on("error", (error) => {
  console.error("player error:", error.message, error.resource?.title ?? "");
});
player.on(AudioPlayerStatus.Buffering, () => console.log("player: buffering"));
player.on(AudioPlayerStatus.Playing, () => {
  const state = player.state as { playbackDuration?: number; resource?: { playStream?: { destroyed?: boolean; readableLength?: number } } };
  console.log(
    `player: playing (playbackMs=${state.playbackDuration ?? 0}, streamOpen=${state.resource?.playStream ? !state.resource.playStream.destroyed : "n/a"})`,
  );
});
player.on(AudioPlayerStatus.Idle, () => {
  const state = player.state as { playbackDuration?: number };
  console.log(`player: idle (played ${Math.round((state.playbackDuration ?? 0) / 1000)}s of audio)`);
});
// pacing watchdog: playbackDuration must advance ~1s per real second
setInterval(() => {
  if (player.state.status === "playing") {
    const state = player.state as { playbackDuration?: number };
    console.log(`player: pacing check playbackMs=${state.playbackDuration ?? "?"}`);
  }
}, 5000).unref();

let connection: ReturnType<typeof joinVoiceChannel> | null = null;

function currentChannelId(guildId: string): string | undefined {
  if (!connection) return undefined;
  const state = connection.joinConfig;
  return state.channelId && state.guildId === guildId ? state.channelId : undefined;
}

async function joinUserVoice(guildId, userId) {
  const guild = await client.guilds.fetch(guildId);
  const member = await guild.members.fetch(userId);
  const channel = member.voice.channel;
  if (!channel || !channel.joinable) {
    throw new Error(channel ? "I can't join that voice channel (permissions)." : "You need to be in a voice channel first.");
  }
  const existing = currentChannelId(guildId);
  if (existing === channel.id && connection) return channel;

  connection?.destroy();
  connection = joinVoiceChannel({
    channelId: channel.id,
    guildId,
    adapterCreator: guild.voiceAdapterCreator,
    selfDeaf: true,
  });
  await entersState(connection, VoiceConnectionStatus.Ready, 20_000);
  connection.subscribe(player);
  return channel;
}

async function playQuery(guildId: string, userId: string, query: string): Promise<{
  title: string;
  author: string;
}> {
  const track = await ytMusicSearch(query);
  if (!track) throw new Error(`No results for “${query}”.`);

  await joinUserVoice(guildId, userId);
  const streamUrl = await resolveStream(track.videoId);

  // ffmpeg reads the proxied stream (AAC/Opus in) and emits Opus 48k stereo.
  const resource = createAudioResource(streamUrl, {
    inputType: StreamType.Arbitrary,
    inlineVolume: false,
  });
  player.play(resource);
  await entersState(player, AudioPlayerStatus.Playing, 15_000);

  // keep the connection alive after the track ends
  player.on(AudioPlayerStatus.Idle, () => {
    // leave playing the next job; nothing to do here — jobs replace tracks
  });
  return { title: track.title, author: track.author };
}

function stopPlayback(): void {
  player.stop(true);
}

function leaveVoice(): void {
  stopPlayback();
  connection?.destroy();
  connection = null;
}

// ---------------------------------------------------------------------------
// Bridge socket: push channel from the Worker (no KV polling — the free KV
// tier has a 1,000/day list() quota and polling burned it)
// ---------------------------------------------------------------------------

interface VoiceJob {
  id: string;
  action: "play" | "skip" | "stop";
  query?: string;
  userId: string;
  guildId: string;
}

let bridge: WebSocket | null = null;
let bridgeReady = false;
let bridgeRetries = 0;

async function report(jobId: string, ok: boolean, extra: Record<string, unknown> = {}): Promise<void> {
  const message = JSON.stringify({ type: "result", jobId, ok, ...extra });
  if (bridge && bridgeReady) {
    try {
      bridge.send(message);
      return;
    } catch {
      // fall through to the HTTP fallback
    }
  }
  try {
    await fetch(`${WORKER_URL}/voice/result`, {
      method: "POST",
      headers: {
        "x-voice-host-secret": VOICE_HOST_SECRET!,
        "content-type": "application/json",
      },
      body: JSON.stringify({ jobId, ok, ...extra }),
    });
  } catch {
    // reply edit is best-effort
  }
}

let busy = false;

async function runJob(job: VoiceJob): Promise<void> {
  if (busy) {
    console.log(`job ${job.action} arrived while busy; ${job.action === "play" ? "replacing" : "applying anyway"}`);
  }
  try {
    switch (job.action) {
      case "skip": {
        stopPlayback();
        await report(job.id, true, { title: "Skipped", author: "", requesterId: job.userId });
        break;
      }
      case "stop": {
        leaveVoice();
        await report(job.id, true, { title: "Stopped", author: "", requesterId: job.userId });
        break;
      }
      case "play": {
        console.log(`play: searching "${job.query}"`);
        const track = await ytMusicSearch(job.query ?? "");
        if (!track) throw new Error(`No results for “${job.query}”.`);
        console.log(`play: found ${track.videoId}, joining voice`);
        await joinUserVoice(job.guildId, job.userId);
        console.log(`play: in voice, resolving stream`);
        const stream = await resolveStream(track.videoId);
        // voice 0.19 forces string inputs to Arbitrary (ffmpeg transcode), so
        // for opus/webm we fetch ourselves and demux the raw stream instead
        let input: string | Readable = stream.url;
        let inputType = StreamType.Arbitrary;
        if (/webm|opus/i.test(stream.mimeType)) {
          const upstream = await fetch(stream.url, {
            headers: {
              "user-agent": stream.fetchUserAgent ?? "Mozilla/5.0 NeritiumVoiceHost/1.0",
            },
          });
          if (!upstream.ok || !upstream.body) {
            throw new Error(`Stream fetch failed (HTTP ${upstream.status})`);
          }
          input = Readable.fromWeb(upstream.body as import("node:stream/web").ReadableStream);
          inputType = StreamType.WebmOpus;
        }
        console.log(`play: streaming (${stream.mimeType || "unknown"} → ${inputType})`);
        const resource = createAudioResource(input, {
          inputType,
          inlineVolume: false,
        });
        resource.playStream?.on("error", (error: Error) =>
          console.error("resource stream error:", error.message),
        );
        player.play(resource);
        await entersState(player, AudioPlayerStatus.Playing, 15_000);
        console.log(`play: now playing "${track.title}"`);
        await report(job.id, true, { title: track.title, author: track.author, requesterId: job.userId });
        break;
      }
    }
  } catch (error) {
    console.error(`job ${job.action} failed:`, error instanceof Error ? error.message : error);
    await report(job.id, false, {
      error: error instanceof Error ? error.message : String(error),
      requesterId: job.userId,
    });
  }
}

function connectBridge(): void {
  const url = new URL("/voice/ws", WORKER_URL);
  url.protocol = "wss:";
  console.log(`bridge: dialing ${url}`);
  const socket = new WebSocket(url);
  bridge = socket;

  socket.addEventListener("open", () => {
    console.log("bridge: socket open, sending auth");
    socket.send(JSON.stringify({ type: "auth", secret: VOICE_HOST_SECRET }));
    bridgeReady = false;
    bridgeRetries = 0;
  });
  socket.addEventListener("message", (event: MessageEvent) => {
    let data: Record<string, unknown>;
    try {
      data = JSON.parse(String(event.data));
    } catch {
      return;
    }
    if (data.type === "auth_ok") {
      console.log("bridge: authenticated");
      bridgeReady = true;
      console.log("bridge connected (push mode)");
      return;
    }
    if (data.type === "auth_fail") {
      console.error("bridge auth failed: check VOICE_HOST_SECRET on both sides");
      socket.close(1000, "auth failed");
      return;
    }
    if (data.type === "job" && data.job) {
      void runJob(data.job as VoiceJob);
    }
  });
  socket.addEventListener("close", (event) => {
    console.log(`bridge: closed code=${(event as CloseEvent).code}`);
    bridgeReady = false;
    bridge = null;
    if (bridgeRetries < 8) {
      const delay = 3_000 * 2 ** bridgeRetries;
      bridgeRetries++;
      console.log(`bridge closed; reconnecting in ${Math.round(delay / 1000)}s`);
      setTimeout(connectBridge, delay);
    } else {
      console.error("bridge reconnect gave up; restart the host");
    }
  });
  socket.addEventListener("error", () => {
    // close event follows and handles the retry
  });
}

// keep the worker's bridge DO from idling the socket out
setInterval(() => {
  if (bridge && bridgeReady) {
    try {
      bridge.send(JSON.stringify({ type: "ping" }));
    } catch {
      // close event handles reconnect
    }
  }
}, 25_000);

client.once(Events.ClientReady, () => {
  console.log(`voice host online as ${client.user?.tag} (shard ${SHARD_ID}/${SHARD_COUNT})`);
  connectBridge();
});

client.on(Events.Error, (error) => {
  console.error("gateway error:", error.message);
});

client.login(DISCORD_BOT_TOKEN);
