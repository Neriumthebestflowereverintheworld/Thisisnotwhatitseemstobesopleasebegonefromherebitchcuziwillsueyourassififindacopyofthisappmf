// @vitest-environment node
import { afterAll, describe, expect, it } from "vitest";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { loadConfig, splitCommand } from "../src/config.js";
import { createStemsServer, parseRange } from "../src/server.js";

/**
 * The service is exercised against a fake `demucs` executable: this verifies the
 * contract the Worker depends on (status codes, JSON shape, cache reuse, Range
 * serving) without needing torch and a GPU in CI.
 */

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "neritium-stems-test-"));
const cacheDir = path.join(tmpRoot, "cache");
const counterPath = path.join(tmpRoot, "demucs-runs.txt");
const fakeScript = path.join(tmpRoot, "fake-demucs.mjs");

const FAKE_DEMUCS = `
import fs from "node:fs";
import path from "node:path";
const args = process.argv.slice(2);
const outIndex = args.indexOf("-o");
const outDir = args[outIndex + 1];
const input = args[args.length - 1];
const base = path.basename(input).replace(/\\.[^.]+$/, "");
const dir = path.join(outDir, "htdemucs", base);
fs.mkdirSync(dir, { recursive: true });
for (const name of ["vocals", "drums", "bass", "other"]) {
  fs.writeFileSync(path.join(dir, name + ".wav"), Buffer.from("RIFF" + name + "-" + "x".repeat(110)));
}
if (process.env.FAKE_DEMUCS_COUNTER) fs.appendFileSync(process.env.FAKE_DEMUCS_COUNTER, "1\\n");
`;

fs.writeFileSync(fakeScript, FAKE_DEMUCS);

function listen(server) {
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      server.removeListener("error", reject);
      resolve(server.address().port);
    });
  });
}

function close(server) {
  return new Promise((resolve) => server.close(() => resolve(undefined)));
}

const audioServer = http.createServer((request, response) => {
  if (request.url === "/big") {
    // Chunked, so there is no content-length to reject before the stream.
    response.writeHead(200, { "content-type": "audio/mpeg" });
    for (let index = 0; index < 8; index += 1) response.write(Buffer.alloc(256 * 1024));
    response.end();
    return;
  }
  response.writeHead(200, { "content-type": "audio/mpeg" });
  response.end(Buffer.from("fake-mp3-bytes"));
});

const servers = [audioServer];
let audioPort;

const service = createStemsServer(
  loadConfig({
    STEMS_DEMUCS_BIN: `"${process.execPath}" "${fakeScript}"`,
    STEMS_CACHE_DIR: cacheDir,
    STEMS_PORT: "0",
    STEMS_SERVICE_TOKEN: "secret",
  }),
);
servers.push(service.server);

let servicePort;

function postSeparate(body, token = "secret") {
  return fetch(`http://127.0.0.1:${servicePort}/separate`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      ...(token ? { authorization: `Bearer ${token}` } : {}),
    },
    body: JSON.stringify(body),
  });
}

afterAll(async () => {
  await Promise.all(servers.map(close));
  fs.rmSync(tmpRoot, { recursive: true, force: true });
});

describe("splitCommand", () => {
  it("splits a plain command line", () => {
    expect(splitCommand("python -m demucs")).toEqual(["python", "-m", "demucs"]);
  });

  it("keeps quoted paths with spaces intact", () => {
    expect(splitCommand(`"C:\\Program Files\\demucs.exe" -n htdemucs`)).toEqual([
      "C:\\Program Files\\demucs.exe",
      "-n",
      "htdemucs",
    ]);
  });

  it("rejects an unbalanced quote", () => {
    expect(() => splitCommand(`"oops`)).toThrow(/Unbalanced/);
  });

  it("passes extra demucs flags through", () => {
    const config = loadConfig({ STEMS_DEMUCS_ARGS: "--mp3 --mp3-bitrate 320" });
    expect(config.demucsArgs).toEqual(["--mp3", "--mp3-bitrate", "320"]);
  });
});

describe("parseRange", () => {
  it("parses an explicit range and a suffix range", () => {
    expect(parseRange("bytes=0-3", 100)).toEqual({ start: 0, end: 3 });
    expect(parseRange("bytes=-4", 100)).toEqual({ start: 96, end: 99 });
    expect(parseRange("bytes=90-", 100)).toEqual({ start: 90, end: 99 });
  });

  it("rejects unservable ranges", () => {
    expect(parseRange("bytes=200-300", 100)).toBeNull();
    expect(parseRange("bytes=-", 100)).toBeNull();
    expect(parseRange("items=0-1", 100)).toBeNull();
  });
});

describe("stems service", () => {
  it("rejects requests without the bearer token", async () => {
    servicePort = await listen(service.server);
    audioPort = await listen(audioServer);
    await postSeparate({ trackId: "track-1", audioUrl: `http://127.0.0.1:${audioPort}/a.mp3` }, "").then(
      async (response) => {
        expect(response.status).toBe(401);
        const body = await response.json();
        expect(body.error.code).toBe("UNAUTHORIZED");
      },
    );
  });

  it("separates a track and serves the four stems", async () => {
    process.env.FAKE_DEMUCS_COUNTER = counterPath;
    const response = await postSeparate({
      trackId: "track-1",
      audioUrl: `http://127.0.0.1:${audioPort}/a.mp3`,
    });
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.trackId).toBe("track-1");
    expect(body.cached).toBe(false);
    expect(body.stems.map((stem) => stem.name)).toEqual(["vocals", "drums", "bass", "other"]);
    for (const stem of body.stems) {
      expect(stem.url).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/stems\/track-1\/.+\.wav$/);
    }

    const audio = await fetch(body.stems[0].url);
    expect(audio.status).toBe(200);
    expect(audio.headers.get("content-type")).toBe("audio/wav");
    const bytes = Buffer.from(await audio.arrayBuffer());
    expect(bytes.subarray(0, 4).toString()).toBe("RIFF");
    expect(bytes.toString()).toContain("vocals");
  });

  it("reuses the on-disk cache instead of separating twice", async () => {
    const response = await postSeparate({
      trackId: "track-1",
      audioUrl: `http://127.0.0.1:${audioPort}/a.mp3`,
    });
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.cached).toBe(true);
    expect(fs.readFileSync(counterPath, "utf8").trim().split("\n")).toHaveLength(1);
  });

  it("answers range requests for seeking", async () => {
    const response = await fetch(
      `http://127.0.0.1:${servicePort}/stems/track-1/vocals.wav`,
      { headers: { range: "bytes=0-3" } },
    );
    expect(response.status).toBe(206);
    expect(response.headers.get("content-range")).toMatch(/^bytes 0-3\/\d+$/);
    expect(Buffer.from(await response.arrayBuffer()).toString()).toBe("RIFF");
  });

  it("revalidates cached stems with an ETag", async () => {
    const url = `http://127.0.0.1:${servicePort}/stems/track-1/vocals.wav`;
    const first = await fetch(url);
    const etag = first.headers.get("etag");
    expect(etag).toBeTruthy();

    const second = await fetch(url, { headers: { "if-none-match": etag } });
    expect(second.status).toBe(304);
    expect(await second.text()).toBe("");
  });

  it("rejects malformed bodies", async () => {
    const missingUrl = await postSeparate({ trackId: "track-2" });
    expect(missingUrl.status).toBe(400);
    expect((await missingUrl.json()).error.code).toBe("invalid_input");

    const notHttp = await postSeparate({ trackId: "track-2", audioUrl: "file:///etc/passwd" });
    expect(notHttp.status).toBe(400);

    const noTrack = await postSeparate({ audioUrl: `http://127.0.0.1:${audioPort}/a.mp3` });
    expect(noTrack.status).toBe(400);
  });

  it("does not serve files outside the cache", async () => {
    const response = await fetch(
      `http://127.0.0.1:${servicePort}/stems/track-1/..%2F..%2Fdemucs-runs.txt`,
    );
    expect(response.status).toBe(404);
  });

  it("stops an oversized streamed download", async () => {
    const limited = createStemsServer(
      loadConfig({
        STEMS_DEMUCS_BIN: `"${process.execPath}" "${fakeScript}"`,
        STEMS_CACHE_DIR: path.join(tmpRoot, "cache-limit"),
        STEMS_PORT: "0",
        STEMS_MAX_AUDIO_MB: "1",
      }),
    );
    servers.push(limited.server);
    const port = await listen(limited.server);
    const response = await fetch(`http://127.0.0.1:${port}/separate`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        trackId: "big-1",
        audioUrl: `http://127.0.0.1:${audioPort}/big`,
      }),
    });
    expect(response.status).toBe(502);
    const body = await response.json();
    expect(body.error.message).toContain("larger");
  });

  it("explains a missing demucs install instead of hanging", async () => {
    const broken = createStemsServer(
      loadConfig({
        STEMS_DEMUCS_BIN: path.join(tmpRoot, "definitely-not-installed"),
        STEMS_CACHE_DIR: path.join(tmpRoot, "cache-broken"),
        STEMS_PORT: "0",
      }),
    );
    servers.push(broken.server);
    const port = await listen(broken.server);
    const response = await fetch(`http://127.0.0.1:${port}/separate`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        trackId: "track-3",
        audioUrl: `http://127.0.0.1:${audioPort}/a.mp3`,
      }),
    });
    expect(response.status).toBe(503);
    const body = await response.json();
    expect(body.error.code).toBe("demucs_missing");
    expect(body.error.message).toContain("Install Demucs");
  });

  it("reports health without auth", async () => {
    const response = await fetch(`http://127.0.0.1:${servicePort}/health`);
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ ok: true, model: "htdemucs" });
  });
});
