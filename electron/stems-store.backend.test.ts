import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

const userData = fs.mkdtempSync(path.join(os.tmpdir(), "neritium-stems-"));

vi.mock("electron", () => ({
  app: { getPath: vi.fn(() => userData) },
  ipcMain: { handle: vi.fn() },
}));

// Point the API base at a test host before importing the store.
process.env.VITE_API_URL = "https://api.test";
const { separateViaBackend } = await import("./stems-store");

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

/** A header-shaped buffer so downloads look like audio. */
function wav(): Buffer {
  const buf = Buffer.alloc(64);
  buf.write("RIFF", 0);
  buf.write("WAVE", 8);
  return buf;
}

function mockFetch(replies: Map<string, () => Response>) {
  return vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input);
    for (const [needle, reply] of replies) {
      if (url.includes(needle)) return reply();
    }
    return new Response("", { status: 404 });
  });
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("separateViaBackend (desktop fallback)", () => {
  it("asks the backend, downloads the stems, and caches them on disk", async () => {
    const fetchImpl = mockFetch(
      new Map([
        ["/v1/tracks/abc/stems", () =>
          json(200, {
            trackId: "abc",
            stems: [
              { name: "vocals", url: "https://stems.test/stem/vocals.wav" },
              { name: "drums", url: "https://stems.test/stem/drums.wav" },
            ],
          })],
        ["stems.test/stem/vocals.wav", () =>
          new Response(new Uint8Array(wav()), { status: 200, headers: { "content-type": "audio/wav" } })],
        ["stems.test/stem/drums.wav", () =>
          new Response(new Uint8Array(wav()), { status: 200, headers: { "content-type": "audio/wav" } })],
      ]),
    );
    vi.stubGlobal("fetch", fetchImpl);

    const stems = await separateViaBackend("abc", "https://example.com/song.m4a");

    expect(stems.map((stem) => stem.name).sort()).toEqual(["drums", "vocals"]);
    for (const stem of stems) {
      // Cached on disk under userData/stems/<trackId>/.
      expect(fs.existsSync(stem.path)).toBe(true);
      expect(stem.path).toContain(path.join("stems", "abc"));
    }
    // The backend got the audio URL to separate.
    const calls = fetchImpl.mock.calls.filter(
      ([input]) => String(input).includes("/v1/tracks/abc/stems"),
    );
    expect(calls).toHaveLength(1);
    const init = (calls[0] as unknown[])[1] as RequestInit;
    expect(init.body).toBe(JSON.stringify({ audioUrl: "https://example.com/song.m4a" }));
  });

  it("surfaces the 501 from a server without a configured service", async () => {
    vi.stubGlobal(
      "fetch",
      mockFetch(new Map([
        ["/v1/tracks/abc/stems", () =>
          json(501, {
            code: "STEMS_UNAVAILABLE",
            message: "Stem separation is not configured on this server.",
          })],
      ])),
    );

    await expect(
      separateViaBackend("abc", "https://example.com/song.m4a"),
    ).rejects.toThrow("no stem separation configured");
  });

  it("reports upstream failures instead of pretending to succeed", async () => {
    vi.stubGlobal(
      "fetch",
      mockFetch(new Map([
        ["/v1/tracks/abc/stems", () =>
          json(502, { code: "STEMS_SERVICE_FAILED", message: "Separation service returned HTTP 401" })],
      ])),
    );

    await expect(
      separateViaBackend("abc", "https://example.com/song.m4a"),
    ).rejects.toThrow("HTTP 502");
  });
});
