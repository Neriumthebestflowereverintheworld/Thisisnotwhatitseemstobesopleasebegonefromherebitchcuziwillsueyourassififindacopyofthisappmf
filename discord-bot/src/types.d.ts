// Minimal ambient types for the Workers runtime surface this bot uses —
// keeps the worker dependency-free while still typechecking under the DOM lib.

interface KVNamespace {
  get(key: string): Promise<string | null>;
  put(key: string, value: string, options?: { expirationTtl?: number }): Promise<void>;
  delete(key: string): Promise<void>;
  list(options?: { prefix?: string; limit?: number }): Promise<{
    keys: { name: string }[];
  }>;
}

interface ExportedHandler<E> {
  fetch?(request: Request, env: E, ctx: ExecutionContext): Promise<Response> | Response;
  scheduled?(controller: { cron: string }, env: E, ctx: ExecutionContext): Promise<void> | void;
}

interface ExecutionContext {
  waitUntil(promise: Promise<unknown>): void;
  passThroughOnException(): void;
}

interface DurableObjectState {
  acceptWebSocket(ws: WebSocket, tags?: string[]): void;
  getWebSockets(tags?: string[]): WebSocket[];
  storage: {
    get<T>(key: string): Promise<T | undefined>;
    put<T>(key: string, value: T): Promise<void>;
    delete(key: string): Promise<void>;
    setAlarm(time: number): Promise<void>;
  };
  blockConcurrencyWhile<T>(fn: () => Promise<T>): Promise<T>;
}

// workerd server-side WebSocket pair + 101 Response; DOM lib omits these.
interface ResponseInit {
  webSocket?: WebSocket;
}
interface WebSocketPair {
  0: WebSocket; // client half — returned in the 101 response
  1: WebSocket; // server half — accept() and listen
}
declare const WebSocketPair: { new (): WebSocketPair };

interface CloseEventInit { code?: number; reason?: string }
interface CloseEvent extends Event { code: number; reason: string }
declare function WebSocket_send_patch(): void;
interface WebSocket {
  accept(): void;
}
interface DurableObjectNamespace {
  idFromName(name: string): DurableObjectId;
  get(id: DurableObjectId): { fetch(request: Request): Promise<Response> };
}

interface DurableObjectId {
  toString(): string;
}
