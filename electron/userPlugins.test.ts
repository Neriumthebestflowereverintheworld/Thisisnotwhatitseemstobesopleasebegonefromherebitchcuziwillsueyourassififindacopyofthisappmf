import { afterEach, describe, expect, it } from "vitest";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  manifestForPlugin,
  normalizePluginId,
  UserPluginError,
  UserPluginHost,
} from "./userPlugins";

const SEARCH_SCRIPT = `
module.exports = {
  async search(query) {
    return { tracks: [{ id: "t-1", title: query.toUpperCase(), artist: "Test" }], hasMore: false };
  },
  async stream(trackId) {
    if (trackId === "boom") throw new Error("kaboom");
    return { url: "https://example.com/" + trackId + ".mp3", codec: "mp3" };
  },
};
`;

async function makeHost(): Promise<{ host: UserPluginHost; path: string }> {
  const dir = await mkdtemp(join(tmpdir(), "neritium-plugins-"));
  const path = join(dir, "user-plugins.json");
  const host = new UserPluginHost(path);
  await host.load();
  return { host, path };
}

afterEach(async () => {
  // nothing to clean globally; temp dirs are removed per test below
});

describe("normalizePluginId", () => {
  it("slugs arbitrary names into safe ids", () => {
    expect(normalizePluginId("My Cool Plugin!")).toBe("my-cool-plugin");
  });

  it("rejects empty results", () => {
    expect(() => normalizePluginId("///")).toThrow(UserPluginError);
  });
});

describe("UserPluginHost", () => {
  it("saves a plugin that compiles and persists it to disk", async () => {
    const { host, path } = await makeHost();
    const def = await host.savePlugin({
      id: "demo",
      name: "Demo",
      version: "1.0.0",
      script: SEARCH_SCRIPT,
    });
    expect(def.id).toBe("demo");
    const raw = JSON.parse(await readFile(path, "utf8"));
    expect(raw.plugins).toHaveLength(1);
    expect(raw.plugins[0].script).toContain("search");
    await rm(path, { force: true });
  });

  it("rejects scripts that do not compile", async () => {
    const { host } = await makeHost();
    await expect(host.savePlugin({ id: "bad", name: "Bad", script: "module.exports = {" })).rejects.toThrow(
      UserPluginError,
    );
    expect(host.list()).toHaveLength(0);
  });

  it("rejects scripts without module.exports", async () => {
    const { host } = await makeHost();
    await expect(host.savePlugin({ id: "noop", name: "Noop", script: "const x = 1;" })).rejects.toThrow(
      /search\(\) and\/or a stream\(\)/,
    );
  });

  it("serves manifest, search and stream over the loopback server", async () => {
    const { host } = await makeHost();
    await host.savePlugin({ id: "demo", name: "Demo", version: "1.0.0", script: SEARCH_SCRIPT });
    const port = await host.start();
    try {
      const base = host.baseUrl();
      expect(base).toBe(`http://127.0.0.1:${port}`);

      const manifest = await (await fetch(`${base}/demo/manifest.json`)).json();
      expect(manifest).toMatchObject(manifestForPlugin(host.get("demo")!));
      expect(manifest.neritium).toEqual({ localPlugin: true });

      const search = await (await fetch(`${base}/demo/search?q=hello`)).json();
      expect(search.tracks).toEqual([
        { id: "t-1", title: "HELLO", artist: "Test" },
      ]);

      const stream = await (await fetch(`${base}/demo/stream/t-1`)).json();
      expect(stream.url).toBe("https://example.com/t-1.mp3");

      const missing = await fetch(`${base}/nope/manifest.json`);
      expect(missing.status).toBe(404);
    } finally {
      await host.stop();
    }
  });

  it("reports script errors and falls back upward when the port is taken", async () => {
    const { host } = await makeHost();
    await host.savePlugin({ id: "demo", name: "Demo", version: "1.0.0", script: SEARCH_SCRIPT });
    const port = await host.start();
    try {
      const boom = await fetch(`${host.baseUrl()}/demo/stream/boom`);
      expect(boom.status).toBe(500);
      const body = (await boom.json()) as { error: string };
      expect(body.error).toContain("kaboom");
    } finally {
      await host.stop();
    }

    // Occupy the preferred port, then start again on the next one.
    const { createServer } = await import("node:http");
    const blocker = createServer().listen(port, "127.0.0.1");
    try {
      await new Promise<void>((resolve) => blocker.on("listening", () => resolve()));
      const second = await makeHost();
      const nextPort = await second.host.start(port);
      expect(nextPort).toBeGreaterThan(port);
      await second.host.stop();
    } finally {
      await new Promise<void>((resolve) => blocker.close(() => resolve()));
    }
  });
});
