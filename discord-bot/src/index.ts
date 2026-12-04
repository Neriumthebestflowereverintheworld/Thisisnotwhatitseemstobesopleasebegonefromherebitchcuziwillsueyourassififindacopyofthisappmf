/**
 * Neritium Discord bot — Cloudflare Worker.
 *
 * Stateless pieces run here:
 *  - POST /interactions   slash commands (/status, /downloads, /changelog, /play)
 *  - cron (every 10 min)  detects a new release in latest.json and posts the
 *                         downloads embed + changelog to their channels, then
 *                         refreshes the single status card in #status.
 *
 * Secrets: DISCORD_BOT_TOKEN, DISCORD_PUBLIC_KEY (wrangler secret put).
 */

import { activityPage } from "./activity";
import { VoiceBridgeDO } from "./bridge";
import { GatewayDO } from "./gateway";
import {
  type DiscordEmbed,
  type InteractionResponse,
  createMessage,
  editMessage,
  listMessages,
  sendFollowup,
  upsertStatusMessage,
} from "./discord";
import {
  changelogEmbed,
  checkApiHealth,
  checkWebsites,
  downloadsEmbed,
  fetchLatestRelease,
  statusEmbed,
  type LatestRelease,
} from "./releases";

export interface Env {
  DISCORD_BOT_TOKEN: string;
  DISCORD_PUBLIC_KEY: string;
  API_BASE: string;
  RELEASES_LATEST: string;
  RELEASES_API: string;
  CHANGELOG_CHANNEL_ID: string;
  STATUS_CHANNEL_ID: string;
  DOWNLOADS_CHANNEL_ID: string;
  BOT_APPLICATION_ID: string;
  VOICE_HOST_SECRET?: string;
  BOT_STATE: KVNamespace;
  GATEWAY_DO: DurableObjectNamespace;
  VOICE_BRIDGE_DO: DurableObjectNamespace;
}

interface DiscordInteraction {
  type: number; // 1 ping, 2 command
  token: string;
  id: string;
  application_id: string;
  guild_id?: string;
  channel_id?: string;
  member?: {
    user?: { id: string; username?: string };
    permissions?: string;
  };
  user?: { id: string; username?: string; permissions?: string };
  data?: {
    name: string;
    options?: { name: string; value: string }[];
    resolved?: {
      channels?: Record<string, { id: string; name?: string; type?: number }>;
    };
  };
}

/** One unit of voice work for the Node host: play a query, skip, or stop. */
interface VoiceJob {
  id: string;
  action: "play" | "skip" | "stop";
  query?: string;
  userId: string;
  guildId: string;
  interactionToken: string;
  applicationId: string;
}

const STATUS_MARKER = "🟢 Live status";
const DOWNLOADS_MARKER = "📥 Latest downloads";

/** Keep the gateway-presence Durable Object alive. */
function pokeGateway(env: Env): void {
  env.GATEWAY_DO.get(env.GATEWAY_DO.idFromName("gateway"))
    .fetch(new Request("https://do/start"))
    .catch(() => {}); // reconnect scheduling lives inside the DO
}

function hexToBytes(hex: string): Uint8Array<ArrayBuffer> {
  const clean = hex.trim();
  const out = new Uint8Array(new ArrayBuffer(clean.length / 2));
  for (let i = 0; i < out.length; i++) {
    out[i] = parseInt(clean.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

async function verifyInteractionSignature(
  request: Request,
  env: Env,
): Promise<boolean> {
  const signature = request.headers.get("x-signature-ed25519");
  const timestamp = request.headers.get("x-signature-timestamp");
  if (!signature || !timestamp) return false;
  try {
    const body = await request.clone().text();
    // Ed25519 lives in Workers' WebCrypto; the DOM lib typings here predate it,
    // hence the casts.
    const algorithm = { name: "Ed25519" } as unknown as AlgorithmIdentifier;
    const key = await crypto.subtle.importKey(
      "raw",
      hexToBytes(env.DISCORD_PUBLIC_KEY),
      algorithm,
      false,
      ["verify"],
    );
    const data = new TextEncoder().encode(timestamp + body);
    return await crypto.subtle.verify(algorithm, key, hexToBytes(signature), data);
  } catch {
    return false;
  }
}

function reply(response: InteractionResponse): Response {
  return new Response(JSON.stringify(response), {
    headers: { "content-type": "application/json" },
  });
}

const deferred: InteractionResponse = { type: 5 };

async function buildStatus(env: Env): Promise<DiscordEmbed> {
  const [release, health, sites] = await Promise.all([
    fetchLatestRelease(env.RELEASES_LATEST),
    checkApiHealth(env.API_BASE),
    checkWebsites(),
  ]);
  return statusEmbed(release, health, sites);
}

async function buildDownloads(env: Env): Promise<DiscordEmbed> {
  const release = await fetchLatestRelease(env.RELEASES_LATEST);
  return downloadsEmbed(release);
}

async function buildChangelog(env: Env): Promise<DiscordEmbed> {
  const release = await fetchLatestRelease(env.RELEASES_LATEST);
  return changelogEmbed(release, env.RELEASES_API);
}

/** Administrators only (also enforced by default_member_permissions). */
const ADMINISTRATOR_PERMISSION = 0x8n;

/** A broadcast pushed to the app's notification center via /announce. */
export interface StoredAnnouncement {
  id: string;
  title: string;
  body?: string;
  createdAt: string;
  author?: string;
}

/** Cap so one bad day in the announce channel can't grow KV forever. */
const MAX_ANNOUNCEMENTS = 50;

/** Push an announcement to the app store (newest first, capped). */
async function storeAnnouncement(
  env: Env,
  announcement: StoredAnnouncement,
): Promise<void> {
  const raw = await env.BOT_STATE.get("app_announcements");
  const items = raw ? (JSON.parse(raw) as StoredAnnouncement[]) : [];
  items.unshift(announcement);
  await env.BOT_STATE.put(
    "app_announcements",
    JSON.stringify(items.slice(0, MAX_ANNOUNCEMENTS)),
  );
}

async function handleCommand(
  interaction: DiscordInteraction,
  env: Env,
): Promise<InteractionResponse | null> {
  if (interaction.data?.name !== "announce") return null;

  const options = interaction.data.options ?? [];
  const arg = (n: string) => options.find((o) => o.name === n)?.value;
  const message = (arg("message") ?? "").trim();
  if (!message) {
    return { type: 4, data: { content: "Say what to announce.", flags: 1 << 6 } };
  }

  const permissions = BigInt(interaction.member?.permissions ?? interaction.user?.permissions ?? "0");
  if (!(permissions & ADMINISTRATOR_PERMISSION)) {
    return {
      type: 4,
      data: { content: "Only server administrators can announce.", flags: 1 << 6 },
    };
  }

  const who = interaction.member?.user ?? interaction.user;
  const title = (arg("title") ?? "").trim();
  const announcement: StoredAnnouncement = {
    id: interaction.id,
    title: title.slice(0, 120),
    body: message.slice(0, 2000),
    createdAt: new Date().toISOString(),
    author: who?.username ? `@${who.username}` : undefined,
  };

  try {
    await storeAnnouncement(env, announcement);
    return {
      type: 4,
      data: {
        content: `✅ Announced to every Neritium user's notification center.`,
        flags: 1 << 6,
      },
    };
  } catch (err) {
    return {
      type: 4,
      data: {
        content: `Could not store the announcement: ${err instanceof Error ? err.message : String(err)}`,
        flags: 1 << 6,
      },
    };
  }
}

function voiceHostOffline(): InteractionResponse {
  return {
    type: 4,
    data: {
      content: "❌ The voice host isn't connected. Start it on the machine with audio: `cd discord-bot/voice-host && pnpm start`",
      flags: 1 << 6,
    },
  };
}

/** Push a job to the Node host over the bridge WebSocket. */
async function sendVoiceJob(
  env: Env,
  job: {
    action: "play" | "skip" | "stop";
    query?: string;
    userId: string;
    guildId: string;
    interactionToken?: string;
    applicationId?: string;
  },
): Promise<boolean> {
  try {
    const stub = env.VOICE_BRIDGE_DO.get(env.VOICE_BRIDGE_DO.idFromName("bridge-v2"));
    const res = await stub.fetch(new Request("https://do/send", {
      method: "POST",
      body: JSON.stringify({ ...job, id: crypto.randomUUID() }),
    }));
    if (!res.ok) return false;
    return ((await res.json()) as { sent?: boolean }).sent === true;
  } catch {
    return false;
  }
}

// ---------------------------------------------------------------------------
// Voice host bridge (push-based; see src/bridge.ts. The old KV-polling queue
// is gone: KV list() has a 1,000/day free quota and 2s polling burned it.)
// ---------------------------------------------------------------------------

export const SLASH_COMMANDS = [
  {
    name: "announce",
    description: "Broadcast a message to Neritium users in-app",
    default_member_permissions: "8", // Administrator
    options: [
      {
        name: "message",
        description: "The announcement text",
        type: 3, // string
        required: true,
        max_length: 2000,
      },
      {
        name: "title",
        description: "Short headline (optional)",
        type: 3, // string
        required: false,
        max_length: 120,
      },

    ],
  },
];

export { GatewayDO, VoiceBridgeDO };

export async function refreshStatusCard(env: Env): Promise<void> {
  const embed = await buildStatus(env);
  const me = await whoAmI(env.DISCORD_BOT_TOKEN);
  await upsertStatusMessage(
    env.DISCORD_BOT_TOKEN,
    env.STATUS_CHANNEL_ID,
    me,
    STATUS_MARKER,
    { embeds: [embed] },
  );
}

/** The bot's own id never changes; the probe only runs once per process. */
let cachedBotUserId: string | null = null;

async function whoAmI(token: string): Promise<string> {
  if (cachedBotUserId) return cachedBotUserId;
  const res = await fetch("https://discord.com/api/v10/users/@me", {
    headers: { authorization: `Bot ${token}` },
  });
  if (!res.ok) throw new Error(`Discord users/@me ${res.status}`);
  cachedBotUserId = ((await res.json()) as { id: string }).id;
  return cachedBotUserId;
}

/** Cron: post a new release once, then refresh the status card. */
export async function runScheduled(env: Env): Promise<void> {
  let release: LatestRelease;
  try {
    release = await fetchLatestRelease(env.RELEASES_LATEST);
  } catch {
    // latest.json unreachable: leave channels untouched, refresh next tick.
    return;
  }

  if ((await env.BOT_STATE.get("posted_version")) !== release.version) {
    const me = await whoAmI(env.DISCORD_BOT_TOKEN);
    // downloads: single editable card, safe to run every tick
    try {
      await upsertStatusMessage(
        env.DISCORD_BOT_TOKEN,
        env.DOWNLOADS_CHANNEL_ID,
        me,
        DOWNLOADS_MARKER,
        { embeds: [downloadsEmbed(release)] },
      );
    } catch (err) {
      console.error("downloads card failed:", err instanceof Error ? err.message : String(err));
    }

    // changelog: exactly one post per version. KV is the fast path but it is
    // eventually consistent and later steps could fail after a successful
    // post — so also check the channel itself before sending.
    const changelogKey = `changelog_posted:${release.version}`;
    try {
      const alreadyFlagged = (await env.BOT_STATE.get(changelogKey)) === "1";
      let alreadyInChannel = false;
      if (!alreadyFlagged) {
        const recent = await listMessages(env.DISCORD_BOT_TOKEN, env.CHANGELOG_CHANNEL_ID, 25);
        alreadyInChannel = recent.some(
          (m) =>
            m.author.id === me &&
            m.embeds?.some?.((e) => e.title === `What's new in Neritium ${release.version}`),
        );
      }
      if (!alreadyFlagged && !alreadyInChannel) {
        const changelog = await changelogEmbed(release, env.RELEASES_API);
        await createMessage(env.DISCORD_BOT_TOKEN, env.CHANGELOG_CHANNEL_ID, {
          embeds: [changelog],
        });
        await env.BOT_STATE.put(changelogKey, "1");
      } else {
        await env.BOT_STATE.put(changelogKey, "1");
      }
      await env.BOT_STATE.put("posted_version", release.version);
    } catch (err) {
      console.error("changelog post failed:", err instanceof Error ? err.message : String(err));
    }
  }

  try {
    const me = await whoAmI(env.DISCORD_BOT_TOKEN);
    await upsertStatusMessage(
      env.DISCORD_BOT_TOKEN,
      env.DOWNLOADS_CHANNEL_ID,
      me,
      DOWNLOADS_MARKER,
      { embeds: [downloadsEmbed(release)] },
    );
  } catch (err) {
    console.error("downloads card refresh failed:", err instanceof Error ? err.message : String(err));
  }

  try {
    await refreshStatusCard(env);
  } catch (err) {
    console.error("status refresh failed:", err instanceof Error ? err.message : String(err));
  }
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);

    // The embedded-app page Discord loads when someone launches the activity.
    if (url.pathname === "/activity") {
      return activityPage(env.API_BASE);
    }

    if (url.pathname === "/health") {
      pokeGateway(env);
      return new Response(JSON.stringify({ ok: true }), {
        headers: { "content-type": "application/json" },
      });
    }

    // The app polls this for broadcasts sent via /announce.
    if (url.pathname === "/announcements" && request.method === "GET") {
      const raw = await env.BOT_STATE.get("app_announcements");
      const items = raw ? (JSON.parse(raw) as StoredAnnouncement[]) : [];
      return new Response(JSON.stringify({ announcements: items }), {
        headers: {
          "content-type": "application/json",
          "cache-control": "no-store",
          "access-control-allow-origin": "*",
        },
      });
    }

    if (url.pathname === "/interactions" && request.method === "POST") {
      if (!(await verifyInteractionSignature(request, env))) {
        return new Response("invalid signature", { status: 401 });
      }
      const interaction = (await request.json()) as DiscordInteraction;
      if (interaction.type === 1) {
        return reply({ type: 1 } as unknown as InteractionResponse); // PING
      }
      if (interaction.type === 2 && interaction.data) {
        const response = await handleCommand(interaction, env);
        return reply(response ?? { type: 4, data: { content: "Unknown command." } });
      }
      return new Response(null, { status: 204 });
    }

    // Dev/testing: push a synthetic voice job (same path an interaction uses).
    if (url.pathname === "/voice/test" && request.method === "POST") {
      if (!env.VOICE_HOST_SECRET || request.headers.get("x-voice-host-secret") !== env.VOICE_HOST_SECRET) {
        return new Response("forbidden", { status: 403 });
      }
      const body = (await request.json().catch(() => ({}))) as {
        query?: string;
        userId?: string;
        guildId?: string;
      };
      if (!body.query || !body.userId || !body.guildId) {
        return new Response("query, userId, guildId required", { status: 400 });
      }
      const sent = await sendVoiceJob(env, {
        action: "play",
        query: body.query.slice(0, 200),
        userId: body.userId,
        guildId: body.guildId,
      });
      return new Response(JSON.stringify({ sent }), {
        status: sent ? 200 : 503,
        headers: { "content-type": "application/json" },
      });
    }

    // The Node voice host's push channel — the bridge DO holds the socket.
    if (url.pathname === "/voice/ws") {
      return env.VOICE_BRIDGE_DO
        .get(env.VOICE_BRIDGE_DO.idFromName("bridge-v2"))
        .fetch(new Request("https://do/connect", request));
    }

    // HTTP fallback for job results when the bridge socket is down.
    if (url.pathname === "/voice/result" && request.method === "POST") {
      return env.VOICE_BRIDGE_DO
        .get(env.VOICE_BRIDGE_DO.idFromName("bridge-v2"))
        .fetch(new Request("https://do/result", request));
    }

    return new Response("not found", { status: 404 });
  },

  async scheduled(_controller: unknown, env: Env): Promise<void> {
    pokeGateway(env);
    await runScheduled(env);
  },
} satisfies ExportedHandler<Env>;
