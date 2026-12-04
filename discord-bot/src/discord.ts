/**
 * Minimal Discord REST client over fetch — no runtime dependencies.
 */

export const DISCORD_API = "https://discord.com/api/v10";

export interface DiscordEmbed {
  title?: string;
  description?: string;
  color?: number;
  fields?: { name: string; value: string; inline?: boolean }[];
  footer?: { text: string };
  timestamp?: string;
  url?: string;
}

export interface InteractionResponse {
  type: 4 | 5;
  data?: {
    content?: string;
    embeds?: DiscordEmbed[];
    flags?: number;
  };
}

export class DiscordApiError extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(`Discord API ${status}: ${message}`);
  }
}

/**
 * Error bodies are sometimes full HTML pages (Cloudflare's 502/504 shells
 * during Discord-side hiccups); the tags carry no information and flood the
 * bot's log, so keep the readable text only.
 */
function cleanErrorBody(body: string): string {
  if (!/<[a-z!/]/i.test(body)) return body.slice(0, 300);
  const text = body
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<[^>]*>/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  return text.slice(0, 200);
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * REST call with light retry. Discord's edge occasionally answers 502/504
 * (Cloudflare shell) or a 429; those are transient and a refresh that runs
 * every tick should ride them out instead of failing the card. Network
 * hiccups get the same treatment. 4xx responses are never retried.
 */
async function discordFetch(
  token: string,
  path: string,
  init: RequestInit = {},
): Promise<Response> {
  const url = `${DISCORD_API}${path}`;
  let lastError: DiscordApiError | null = null;
  let rateLimitWaits = 0;
  for (let attempt = 0; attempt < 4; attempt++) {
    if (attempt > 0) await sleep(Math.min(1000 * 2 ** (attempt - 1), 4000));
    let res: Response;
    try {
      res = await fetch(url, {
        ...init,
        headers: {
          authorization: `Bot ${token}`,
          "content-type": "application/json",
          ...(init.headers ?? {}),
        },
      });
    } catch {
      lastError = new DiscordApiError(0, "network error");
      continue;
    }
    if (res.ok) return res;
    const raw = await res.text().catch(() => "");
    if (res.status === 429 && rateLimitWaits < 3) {
      rateLimitWaits += 1;
      let retryAfter: unknown = undefined;
      try {
        retryAfter = (JSON.parse(raw) as { retry_after?: unknown }).retry_after;
      } catch {}
      const seconds = typeof retryAfter === "number" ? retryAfter : 1;
      await sleep(Math.min(Math.max(seconds, 1) * 1000, 10_000));
      attempt--; // the wait does not consume one of the real attempts
      continue;
    }
    if (res.status >= 500 && attempt < 3) {
      lastError = new DiscordApiError(res.status, cleanErrorBody(raw));
      continue;
    }
    throw new DiscordApiError(res.status, cleanErrorBody(raw));
  }
  throw lastError ?? new DiscordApiError(0, "unreachable");
}

export async function createMessage(
  token: string,
  channelId: string,
  payload: { content?: string; embeds?: DiscordEmbed[] },
): Promise<{ id: string }> {
  const res = await discordFetch(token, `/channels/${channelId}/messages`, {
    method: "POST",
    body: JSON.stringify(payload),
  });
  return (await res.json()) as { id: string };
}

export async function editMessage(
  token: string,
  channelId: string,
  messageId: string,
  payload: { content?: string; embeds?: DiscordEmbed[] },
): Promise<void> {
  await discordFetch(token, `/channels/${channelId}/messages/${messageId}`, {
    method: "PATCH",
    body: JSON.stringify(payload),
  });
}

/**
 * Keeps exactly one status card in a channel: patches the newest bot-authored
 * message that carries the marker, or posts a fresh one when none exists.
 */
export async function upsertStatusMessage(
  token: string,
  channelId: string,
  botUserId: string,
  marker: string,
  payload: { content?: string; embeds?: DiscordEmbed[] },
): Promise<"updated" | "posted"> {
  const res = await discordFetch(
    token,
    `/channels/${channelId}/messages?limit=10`,
  );
  const messages = (await res.json()) as {
    id: string;
    author: { id: string };
    content: string;
  }[];
  const ours = messages.find(
    (m) => m.author.id === botUserId && m.content.includes(marker),
  );
  if (ours) {
    await editMessage(token, channelId, ours.id, payload);
    return "updated";
  }
  await createMessage(token, channelId, {
    ...payload,
    content: `${marker}\n${payload.content ?? ""}`.trim(),
  });
  return "posted";
}

/** Follow-up message for a deferred interaction. */
export async function sendFollowup(
  token: string,
  applicationId: string,
  interactionToken: string,
  payload: { content?: string; embeds?: DiscordEmbed[]; flags?: number },
): Promise<void> {
  await discordFetch(token, `/webhooks/${applicationId}/${interactionToken}`, {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

export async function registerCommands(
  token: string,
  applicationId: string,
  commands: unknown[],
): Promise<number> {
  const res = await discordFetch(
    token,
    `/applications/${applicationId}/commands`,
    {
      method: "PUT",
      body: JSON.stringify(commands),
    },
  );
  const list = (await res.json()) as unknown[];
  return list.length;
}

/** Recent channel messages (for version-dedup checks). */
export async function listMessages(
  token: string,
  channelId: string,
  limit: number,
): Promise<{ id: string; author: { id: string }; content: string; embeds: { title?: string }[] }[]> {
  const res = await discordFetch(token, `/channels/${channelId}/messages?limit=${limit}`);
  return (await res.json()) as never;
}
