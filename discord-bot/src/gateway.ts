/**
 * Gateway presence Durable Object.
 *
 * A Worker alone has no long-lived Discord Gateway socket, so the bot shows
 * as offline in the member list even while the HTTP bot works. This DO holds
 * one outbound Gateway WebSocket: it identifies with an online presence
 * ("Playing Neritium"), heartbeats, resumes after disconnects, and
 * reconnects through alarms. Every fetch to the worker (cron each minute,
 * /health, interactions) pokes /start so the socket self-heals.
 */

const GATEWAY_URL = "wss://gateway.discord.gg/?v=10&enc=json";

export class GatewayDO {
  private state: DurableObjectState;
  private token: string;
  private ws: WebSocket | null = null;
  private heartbeatTimer: ReturnType<typeof setInterval> | null = null;
  private lastSeq: number | null = null;
  private sessionId: string | null = null;
  private connectAttempts = 0;
  private connecting = false;

  constructor(state: DurableObjectState, env: { DISCORD_BOT_TOKEN: string }) {
    this.state = state;
    this.token = env.DISCORD_BOT_TOKEN;
  }

  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);
    if (url.pathname === "/start") {
      await this.ensureConnected();
      return new Response(JSON.stringify({ connected: this.ws !== null }), {
        headers: { "content-type": "application/json" },
      });
    }
    return new Response("not found", { status: 404 });
  }

  async alarm(): Promise<void> {
    await this.ensureConnected();
  }

  private async ensureConnected(): Promise<void> {
    if (this.ws !== null || this.connecting) return;
    await this.restoreSession();
    await this.connect();
  }

  private async restoreSession(): Promise<void> {
    this.sessionId = (await this.state.storage.get<string>("sessionId")) ?? null;
    this.lastSeq = (await this.state.storage.get<number>("lastSeq")) ?? null;
  }

  private async connect(): Promise<void> {
    if (this.connecting) return;
    this.connecting = true;
    try {
      // Outbound client sockets inside Durable Objects use new WebSocket().
      const socket = new WebSocket(GATEWAY_URL);
      this.ws = socket;

      socket.addEventListener("message", (event: MessageEvent) => {
        void this.handleGatewayMessage(String(event.data));
      });
      socket.addEventListener("close", (event: CloseEvent) => {
        this.ws = null;
        this.stopHeartbeat();
        void this.scheduleReconnect(event.code);
      });
      socket.addEventListener("error", () => {
        this.ws = null;
        this.stopHeartbeat();
        void this.scheduleReconnect(1006);
      });
    } catch (error) {
      console.error(
        "gateway connect failed:",
        error instanceof Error ? error.message : String(error),
      );
      await this.scheduleReconnect(0);
    } finally {
      this.connecting = false;
    }
  }

  private async scheduleReconnect(code: number): Promise<void> {
    // 4004 = invalid token: reconnecting will never work; back off an hour.
    const delayMs = code === 4004 ? 60 * 60_000 : Math.min(30_000, 1_000 * 2 ** this.connectAttempts);
    this.connectAttempts = Math.min(this.connectAttempts + 1, 5);
    await this.state.storage.setAlarm(Date.now() + delayMs);
  }

  private async handleGatewayMessage(raw: string): Promise<void> {
    let payload: { op: number; d?: unknown; s?: number; t?: string | null };
    try {
      payload = JSON.parse(raw);
    } catch {
      return;
    }

    switch (payload.op) {
      case 10: {
        // HELLO
        const hello = payload.d as { heartbeat_interval?: number } | undefined;
        const interval = hello?.heartbeat_interval ?? 41_250;
        this.startHeartbeat(interval);
        await this.identifyOrResume();
        break;
      }
      case 11:
        // HEARTBEAT_ACK — socket is healthy
        break;
      case 1: {
        // Server-requested heartbeat
        await this.sendHeartbeat();
        break;
      }
      case 7: {
        // RECONNECT: close and let the close handler reschedule
        this.ws?.close(4000, "gateway asked to reconnect");
        break;
      }
      case 9: {
        // INVALID_SESSION: drop the session and re-identify
        this.sessionId = null;
        this.lastSeq = null;
        await this.state.storage.delete("sessionId");
        await this.state.storage.delete("lastSeq");
        await this.identifyOrResume();
        break;
      }
      default:
        break;
    }

    if (typeof payload.s === "number") {
      this.lastSeq = payload.s;
      await this.state.storage.put("lastSeq", payload.s);
    }
    if (payload.t === "READY") {
      const ready = payload.d as { session_id?: string } | undefined;
      if (ready?.session_id) {
        this.sessionId = ready.session_id;
        await this.state.storage.put("sessionId", ready.session_id);
      }
      this.connectAttempts = 0;
    }
  }

  private startHeartbeat(intervalMs: number): void {
    this.stopHeartbeat();
    this.heartbeatTimer = setInterval(() => {
      void this.sendHeartbeat();
    }, intervalMs);
  }

  private stopHeartbeat(): void {
    if (this.heartbeatTimer !== null) {
      clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }
  }

  private async sendHeartbeat(): Promise<void> {
    try {
      this.ws?.send(JSON.stringify({ op: 1, d: this.lastSeq }));
    } catch {
      // A dead socket surfaces through its close event.
    }
  }

  private async identifyOrResume(): Promise<void> {
    if (this.sessionId && this.lastSeq !== null) {
      this.ws?.send(
        JSON.stringify({
          op: 6,
          d: {
            token: this.token,
            session_id: this.sessionId,
            seq: this.lastSeq,
          },
        }),
      );
      return;
    }
    this.ws?.send(
      JSON.stringify({
        op: 2,
        d: {
          token: this.token,
          intents: 0,
          // shard 1: the voice host owns shard 0 — guild event routing uses
          // (guildId >> 22) % shardCount, and our support server maps to 0
          shard: [1, 2],
          properties: {
            os: "cloudflare",
            browser: "neritium-bot",
            device: "neritium-bot",
          },
          presence: {
            status: "online",
            since: null,
            afk: false,
            activities: [{ name: "Neritium", type: 0, state: "Streaming for everyone · v1.2.10" }],
          },
        },
      }),
    );
  }
}
