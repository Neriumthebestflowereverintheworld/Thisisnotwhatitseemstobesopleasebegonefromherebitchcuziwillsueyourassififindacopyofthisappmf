/**
 * Voice bridge Durable Object — holds the Node voice host's WebSocket so the
 * Worker can push jobs to it instantly (KV polling hit the daily list()
 * quota, so polling is gone entirely).
 *
 *   host --wss--> /voice/ws --> /connect (this DO, hibernation API)
 *   /play|/skip|/stop interaction --> /send {job} --> pushed over the socket
 *   host replies {type:"result",...} --> DO edits the slash-command reply
 *
 * Auth: the host's first message must be {"type":"auth","secret":...};
 * the authenticated flag persists across hibernation in storage.
 */

import { DISCORD_API } from "./discord";

interface BridgeEnv {
  DISCORD_BOT_TOKEN: string;
  VOICE_HOST_SECRET?: string;
  BOT_STATE: KVNamespace;
}

export class VoiceBridgeDO {
  private state: DurableObjectState;
  private env: BridgeEnv;

  constructor(state: DurableObjectState, env: BridgeEnv) {
    this.state = state;
    this.env = env;
  }

  private socket(): WebSocket | undefined {
    return this.state.getWebSockets()[0];
  }

  private async authenticated(): Promise<boolean> {
    return (await this.state.storage.get<boolean>("authed")) === true;
  }

  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);

    if (url.pathname === "/connect") {
      const existing = this.socket();
      if (existing) {
        // a new host session replaces a stale socket
        try {
          existing.close(4009, "replaced by a new host session");
        } catch {
          // already closing
        }
      }
      await this.state.storage.put("authed", false);
      const pair = new WebSocketPair();
      // Hibernation API: the runtime routes message/close events to
      // webSocketMessage/webSocketClose on this class, even across restarts.
      this.state.acceptWebSocket(pair[1]);
      return new Response(null, { status: 101, webSocket: pair[0] });
    }

    if (url.pathname === "/send") {
      const job = await request.json().catch(() => null);
      const ws = this.socket();
      if (!job || !ws) {
        return new Response(JSON.stringify({ sent: false, reason: "host offline" }), {
          status: 503,
          headers: { "content-type": "application/json" },
        });
      }
      if (!(await this.authenticated())) {
        return new Response(JSON.stringify({ sent: false, reason: "not authenticated" }), {
          status: 409,
          headers: { "content-type": "application/json" },
        });
      }
      const payload = job as {
        id: string;
        interactionToken?: string;
        applicationId?: string;
      };
      // remember how to edit the reply when the host reports back
      if (payload.interactionToken) {
        await this.env.BOT_STATE.put(`voice:reply:${payload.id}`, JSON.stringify({
          interactionToken: payload.interactionToken,
          applicationId: payload.applicationId,
        }), { expirationTtl: 1_200 });
      }
      ws.send(JSON.stringify({ type: "job", job: payload }));
      return new Response(JSON.stringify({ sent: true }), {
        headers: { "content-type": "application/json" },
      });
    }

    // The voice host's HTTP fallback when the socket is not ready.
    if (url.pathname === "/result") {
      if (
        this.env.VOICE_HOST_SECRET === undefined ||
        request.headers.get("x-voice-host-secret") !== this.env.VOICE_HOST_SECRET
      ) {
        return new Response("forbidden", { status: 403 });
      }
      const data = (await request.json().catch(() => null)) as
        | Record<string, unknown>
        | null;
      if (!data) return new Response("bad body", { status: 400 });
      await this.handleResult(data);
      return new Response(JSON.stringify({ ok: true }), {
        headers: { "content-type": "application/json" },
      });
    }

    return new Response("not found", { status: 404 });
  }

  async webSocketMessage(ws: WebSocket, message: string | ArrayBuffer): Promise<void> {
    if (typeof message !== "string") return;
    let data: Record<string, unknown>;
    try {
      data = JSON.parse(message);
    } catch {
      return;
    }

    if (data.type === "auth") {
      const ok =
        this.env.VOICE_HOST_SECRET !== undefined &&
        data.secret === this.env.VOICE_HOST_SECRET;
      await this.state.storage.put("authed", ok);
      if (!ok) {
        console.error("bridge auth FAILED");
        ws.close(4003, "bad secret");
        return;
      }
      console.log("voice host authenticated");
      ws.send(JSON.stringify({ type: "auth_ok" }));
      return;
    }

    if (!(await this.authenticated())) return;

    if (data.type === "ping") {
      ws.send(JSON.stringify({ type: "pong" }));
      return;
    }

    if (data.type === "result") {
      await this.handleResult(data);
      return;
    }
  }

  async webSocketClose(ws: WebSocket, code: number, reason: string): Promise<void> {
    console.log(`bridge socket closed: code=${code} reason=${reason}`);
    if (this.socket() === undefined) {
      await this.state.storage.put("authed", false);
    }
  }

  private async handleResult(data: Record<string, unknown>): Promise<void> {
    const jobId = typeof data.jobId === "string" ? data.jobId : null;
    if (!jobId) return;
    const replyKey = `voice:reply:${jobId}`;
    const meta = await this.env.BOT_STATE.get(replyKey);
    if (!meta) return;
    await this.env.BOT_STATE.delete(replyKey);
    const { interactionToken, applicationId } = JSON.parse(meta) as {
      interactionToken: string;
      applicationId: string;
    };
    const content = data.ok
      ? `▶️ Now playing **${data.title ?? "unknown"}**${data.author ? ` — ${data.author}` : ""}${data.requesterId ? ` (requested by <@${data.requesterId}>)` : ""}`
      : `❌ ${data.error ?? "Playback failed."}`;
    try {
      await fetch(
        `${DISCORD_API}/webhooks/${applicationId}/${interactionToken}/messages/@original`,
        {
          method: "PATCH",
          headers: {
            authorization: `Bot ${this.env.DISCORD_BOT_TOKEN}`,
            "content-type": "application/json",
          },
          body: JSON.stringify({ content }),
        },
      );
    } catch {
      // webhook expires after 15 minutes; best-effort
    }
  }
}
