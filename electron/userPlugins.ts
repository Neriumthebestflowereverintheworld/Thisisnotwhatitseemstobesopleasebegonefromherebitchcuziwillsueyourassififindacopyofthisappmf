// In-app plugin authoring.
//
// A "plugin" is a user-written script that exports `search` and `stream`
// functions. The app hosts each saved plugin as a real addon endpoint on
// 127.0.0.1, so anything built with the editor behaves exactly like an
// installed addon: the manifest answers /manifest.json, /search returns the
// JSON the addon client already parses, /stream/<id> returns the stream.
//
// The script runs in a Node vm context with a small API surface (fetch, URL,
// console) and no require/process access — a plugin can reach the network and
// transform data, nothing else.

import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { readFile, writeFile } from "node:fs/promises";
import vm from "node:vm";

export const PLUGIN_DEFAULT_PORT = 51371;
export const PLUGIN_PORT_RANGE = 10;

/** A plugin definition as stored on disk and edited in the app. */
export interface UserPluginDef {
  /** Stable id, also the URL path segment. Slug-form, [a-z0-9-]. */
  id: string;
  name: string;
  version: string;
  description?: string;
  script: string;
  updatedAt: number;
}

interface PluginStore {
  port?: number;
  plugins: UserPluginDef[];
}

export class UserPluginError extends Error {
  readonly code: "invalid_plugin" | "not_found" | "http" | "script_error" | "timeout";

  constructor(code: UserPluginError["code"], message: string) {
    super(message);
    this.name = "UserPluginError";
    this.code = code;
  }
}

const ID_PATTERN = /^[a-z0-9][a-z0-9-]{1,62}$/;
/** Hard wall on sandboxed script execution and on each plugin function call. */
const SCRIPT_TIMEOUT_MS = 2_000;
const CALL_TIMEOUT_MS = 12_000;

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

export function normalizePluginId(input: string): string {
  const id = input
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 63);
  if (!ID_PATTERN.test(id)) {
    throw new UserPluginError("invalid_plugin", "Plugin id must be 2-63 letters, digits or dashes.");
  }
  return id;
}

/** Compiles `script` and hands back its exports, or a precise failure. */
function evaluateScript(script: string): { exports: Record<string, unknown> } {
  if (typeof script !== "string" || !script.trim()) {
    throw new UserPluginError("invalid_plugin", "The plugin has no script.");
  }
  const sandboxConsole = {
    log: () => {},
    warn: () => {},
    error: () => {},
  };
  const sandboxModule: { exports: Record<string, unknown> } = { exports: {} };
  const sandbox = {
    module: sandboxModule,
    exports: sandboxModule.exports,
    console: sandboxConsole,
    fetch: globalThis.fetch,
    URL,
    URLSearchParams,
    TextDecoder,
    AbortController,
    setTimeout,
    clearTimeout,
    structuredClone,
  };
  try {
    const scriptExports = vm.runInNewContext(
      "(function (module, exports) { \"use strict\";\n" + script + "\n})",
      sandbox,
      { timeout: SCRIPT_TIMEOUT_MS },
    ) as (module: unknown, exports: unknown) => void;
    scriptExports(sandboxModule, sandboxModule.exports);
  } catch (error) {
    throw new UserPluginError(
      "script_error",
      `Plugin script failed: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  if (!isRecord(sandboxModule.exports)) {
    throw new UserPluginError("invalid_plugin", "The script must set module.exports.");
  }
  const hasSearch = typeof sandboxModule.exports.search === "function";
  const hasStream = typeof sandboxModule.exports.stream === "function";
  if (!hasSearch && !hasStream) {
    throw new UserPluginError(
      "invalid_plugin",
      "The script must export a search() and/or a stream() function.",
    );
  }
  return { exports: sandboxModule.exports };
}

async function callPluginFn(
  exports: Record<string, unknown>,
  name: "search" | "stream",
  args: unknown[],
): Promise<unknown> {
  const fn = exports[name];
  if (typeof fn !== "function") {
    throw new UserPluginError(
      "invalid_plugin",
      `The script does not export a ${name}() function.`,
    );
  }
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      Promise.resolve().then(() => fn(...args)),
      new Promise((_, reject) => {
        timer = setTimeout(
          () => reject(new UserPluginError("timeout", `${name}() timed out after ${CALL_TIMEOUT_MS / 1000}s`)),
          CALL_TIMEOUT_MS,
        );
      }),
    ]);
  } catch (error) {
    if (error instanceof UserPluginError) throw error;
    throw new UserPluginError(
      "script_error",
      `${name}() failed: ${error instanceof Error ? error.message : String(error)}`,
    );
  } finally {
    if (timer) clearTimeout(timer);
  }
}

export function manifestForPlugin(plugin: UserPluginDef): Record<string, unknown> {
  return {
    id: plugin.id,
    name: plugin.name,
    version: plugin.version,
    description: plugin.description ?? "",
    resources: ["search", "stream"],
    contentType: "audio/music",
    neritium: { localPlugin: true },
  };
}

/** Hosts saved plugins over a loopback HTTP server. */
export class UserPluginHost {
  private server: Server | null = null;
  private store: PluginStore = { plugins: [] };
  private actualPort: number | null = null;

  constructor(
    private readonly storePath: string,
    private readonly log: (message: string) => void = () => {},
  ) {}

  async load(): Promise<void> {
    try {
      const raw = await readFile(this.storePath, "utf8");
      const parsed = JSON.parse(raw) as Partial<PluginStore>;
      this.store = {
        port: typeof parsed.port === "number" ? parsed.port : undefined,
        plugins: Array.isArray(parsed.plugins)
          ? parsed.plugins.filter(
              (plugin): plugin is UserPluginDef =>
                isRecord(plugin) &&
                typeof plugin.id === "string" &&
                typeof plugin.name === "string" &&
                typeof plugin.script === "string",
            )
          : [],
      };
    } catch {
      this.store = { plugins: [] };
    }
  }

  private async persist(): Promise<void> {
    await writeFile(this.storePath, JSON.stringify(this.store, null, 2), "utf8");
  }

  list(): UserPluginDef[] {
    return [...this.store.plugins];
  }

  get(id: string): UserPluginDef | null {
    return this.store.plugins.find((plugin) => plugin.id === id) ?? null;
  }

  /** Validates (id + script compile) and upserts. Returns the stored def. */
  async savePlugin(input: Partial<UserPluginDef>): Promise<UserPluginDef> {
    const id = normalizePluginId(String(input.id ?? ""));
    const name = String(input.name ?? "").trim();
    if (!name) throw new UserPluginError("invalid_plugin", "The plugin needs a name.");
    const version = String(input.version ?? "").trim() || "1.0.0";
    const description = String(input.description ?? "").trim();
    const script = String(input.script ?? "");
    // Compiling here means Save always stores something that can run.
    evaluateScript(script);
    const def: UserPluginDef = { id, name, version, description, script, updatedAt: Date.now() };
    this.store.plugins = [...this.store.plugins.filter((p) => p.id !== id), def];
    await this.persist();
    return def;
  }

  async deletePlugin(id: string): Promise<void> {
    this.store.plugins = this.store.plugins.filter((plugin) => plugin.id !== id);
    await this.persist();
  }

  /** Starts the loopback server on the preferred port, falling back upward. */
  async start(preferredPort = this.store.port ?? PLUGIN_DEFAULT_PORT): Promise<number> {
    if (this.server) return this.actualPort ?? preferredPort;
    let lastError: unknown = null;
    for (let attempt = 0; attempt < PLUGIN_PORT_RANGE; attempt += 1) {
      const port = preferredPort + attempt;
      try {
        await new Promise<void>((resolve, reject) => {
          const server = createServer((req, res) => void this.handle(req, res));
          server.on("error", reject);
          server.listen(port, "127.0.0.1", () => {
            server.removeAllListeners("error");
            this.server = server;
            this.actualPort = port;
            resolve();
          });
        });
        if (port !== preferredPort) {
          this.store.port = port;
          await this.persist().catch(() => undefined);
        }
        this.log(`user plugin host listening on 127.0.0.1:${port}`);
        return port;
      } catch (error) {
        lastError = error;
      }
    }
    throw new UserPluginError(
      "http",
      `Could not start the plugin host: ${lastError instanceof Error ? lastError.message : String(lastError)}`,
    );
  }

  async stop(): Promise<void> {
    const server = this.server;
    this.server = null;
    this.actualPort = null;
    if (!server) return;
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }

  /** The base every plugin URL hangs off of, e.g. http://127.0.0.1:51371 */
  baseUrl(): string {
    if (this.actualPort === null) throw new UserPluginError("http", "The plugin host is not running.");
    return `http://127.0.0.1:${this.actualPort}`;
  }

  pluginUrl(id: string): string {
    return `${this.baseUrl()}/${normalizePluginId(id)}`;
  }

  private send(res: ServerResponse, status: number, body: unknown): void {
    if (res.writableEnded) return;
    const payload = typeof body === "string" ? body : JSON.stringify(body);
    res.writeHead(status, { "content-type": "application/json; charset=utf-8" });
    res.end(payload);
  }

  private async handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    try {
      const url = new URL(req.url ?? "/", "http://127.0.0.1");
      // /<id>/manifest.json | /<id>/search?q= | /<id>/stream/<trackId>
      const segments = url.pathname.split("/").filter(Boolean);
      const pluginId = normalizePluginId(segments[0] ?? "");
      const plugin = this.get(pluginId);
      if (!plugin) {
        this.send(res, 404, { error: "No such plugin" });
        return;
      }
      if (req.method !== "GET") {
        this.send(res, 405, { error: "GET only" });
        return;
      }
      if (segments[1] === "manifest.json" && segments.length === 2) {
        this.send(res, 200, manifestForPlugin(plugin));
        return;
      }
      const { exports } = evaluateScript(plugin.script);
      if (segments[1] === "search") {
        const query = url.searchParams.get("q") ?? "";
        const page = Number(url.searchParams.get("page") ?? "1") || 1;
        const result = await callPluginFn(exports, "search", [query, page]);
        this.send(res, 200, result ?? {});
        return;
      }
      if (segments[1] === "stream" && segments.length >= 3) {
        const trackId = segments.slice(2).join("/");
        const result = await callPluginFn(exports, "stream", [trackId]);
        this.send(res, 200, result ?? {});
        return;
      }
      this.send(res, 404, { error: "Unknown route" });
    } catch (error) {
      const status =
        error instanceof UserPluginError && (error.code === "invalid_plugin" || error.code === "script_error")
          ? 500
          : 400;
      this.send(res, status, { error: error instanceof Error ? error.message : String(error) });
    }
  }
}
