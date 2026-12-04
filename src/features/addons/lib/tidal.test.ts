import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/shared/config/oauthClients", () => ({
  TIDAL_CLIENT_ID: "test-client-id",
  TIDAL_CLIENT_SECRET: "test-client-secret",
}));

import { probeAddon, searchAddon } from "./addonClient";
import type { AddonSource } from "../types";
import {
  __resetTidalForTests,
  parseTidalDashManifest,
  resolveTidalPreview,
  searchTidal,
} from "./tidal";

const realFetch = globalThis.fetch;
const createObjectURL = vi.fn((_blob: Blob) => "blob:tidal-preview");
const revokeObjectURL = vi.fn();

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function bytesResponse(bytes: number[]): Response {
  return new Response(new Uint8Array(bytes), {
    status: 200,
    headers: { "Content-Type": "audio/mp4" },
  });
}

function installBlobUrls(): void {
  Object.defineProperty(URL, "createObjectURL", {
    configurable: true,
    writable: true,
    value: createObjectURL,
  });
  Object.defineProperty(URL, "revokeObjectURL", {
    configurable: true,
    writable: true,
    value: revokeObjectURL,
  });
}

beforeEach(() => {
  __resetTidalForTests();
  createObjectURL.mockClear();
  revokeObjectURL.mockClear();
  installBlobUrls();
});

afterEach(() => {
  __resetTidalForTests();
  vi.unstubAllGlobals();
  globalThis.fetch = realFetch;
});

describe("TIDAL catalog", () => {
  it("maps search results to addon tracks and marks them as previews", async () => {
    const calls: string[] = [];
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      calls.push(url);
      if (url.startsWith("https://auth.tidal.com/")) {
        return jsonResponse({ access_token: "token-1", expires_in: 3600 });
      }
      if (url.startsWith("https://api.tidal.com/v1/search/tracks")) {
        return jsonResponse({
          items: [
            {
              id: 1550546,
              title: "One More Time",
              duration: 320,
              artists: [{ name: "Daft Punk" }, { name: "Romanthony" }],
              album: {
                title: "Discovery",
                cover: "65d23ddc-7b3b-4b17-bc84-b02832ddc204",
              },
              audioMode: "STEREO",
              audioQuality: "LOSSLESS",
            },
            {
              id: "bad",
              title: "",
            },
          ],
        });
      }
      throw new Error(`unexpected fetch ${url}`);
    }) as typeof fetch;

    const tracks = await searchTidal("daft punk");

    expect(tracks).toHaveLength(1);
    expect(tracks[0]).toMatchObject({
      id: "1550546",
      title: "One More Time",
      artist: "Daft Punk, Romanthony",
      album: "Discovery",
      duration: 320,
      codec: "aac",
      audioQuality: "PREVIEW",
      quality: "TIDAL 30s preview",
    });
    expect(tracks[0].artworkURL).toBe(
      "https://resources.tidal.com/images/65d23ddc/7b3b/4b17/bc84/b02832ddc204/640x640.jpg",
    );

    const searchUrl = new URL(calls.find((url) => url.includes("/search/tracks"))!);
    expect(searchUrl.searchParams.get("query")).toBe("daft punk");
    expect(searchUrl.searchParams.get("countryCode")).toBe("US");
  });

  it("routes a TIDAL source through the catalog bridge", async () => {
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.startsWith("https://auth.tidal.com/")) {
        return jsonResponse({ access_token: "token-1", expires_in: 3600 });
      }
      return jsonResponse({
        items: [
          {
            id: 1550546,
            title: "One More Time",
            duration: 320,
            artists: [{ name: "Daft Punk" }],
            album: { title: "Discovery", cover: "7d3b9810-5634-400c-ad89-50609e0ce800" },
          },
        ],
      });
    }) as typeof fetch;

    const source: AddonSource = {
      id: "default-tidal",
      url: "https://api.tidal.com/v1",
      name: "TIDAL (preview)",
      version: "1.0.0",
      enabled: true,
      priority: 1,
      settings: {},
      addedAt: 0,
      lastCheckedAt: null,
      lastStatus: "ok",
    };

    const tracks = await searchAddon(source, "daft punk");
    expect(tracks).toHaveLength(1);
    expect(tracks[0]).toMatchObject({
      id: "addon:default-tidal:1550546",
      title: "One More Time",
      addon: {
        addonId: "default-tidal",
        trackId: "1550546",
        audioQuality: "PREVIEW",
      },
    });
  });

  it("probes TIDAL locally without making a network request", async () => {
    globalThis.fetch = vi.fn(() => {
      throw new Error("TIDAL probe must not fetch");
    }) as typeof fetch;

    const result = await probeAddon("https://api.tidal.com/v1");
    expect(result.baseUrl).toBe("https://api.tidal.com/v1");
    expect(result.manifest.id).toBe("com.tidal.preview");
  });

  it("reuses the client token across searches", async () => {
    let tokenRequests = 0;
    let searchRequests = 0;
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.startsWith("https://auth.tidal.com/")) {
        tokenRequests += 1;
        return jsonResponse({ access_token: "token-1", expires_in: 3600 });
      }
      searchRequests += 1;
      return jsonResponse({ items: [] });
    }) as typeof fetch;

    await searchTidal("first");
    await searchTidal("second");

    expect(tokenRequests).toBe(1);
    expect(searchRequests).toBe(2);
  });

  it("parses a DASH preview timeline", () => {
    const manifest = parseTidalDashManifest(
      `<?xml version="1.0"?><MPD mediaPresentationDuration="PT30S"><Period><AdaptationSet>` +
        `<Representation bandwidth="96920"><SegmentTemplate initialization="https://media/init.mp4" media="https://media/$Number$.mp4" startNumber="1">` +
        `<SegmentTimeline><S d="176128" r="6"/><S d="88064"/></SegmentTimeline>` +
        `</SegmentTemplate></Representation></AdaptationSet></Period></MPD>`,
    );

    expect(manifest).toMatchObject({
      initializationUrl: "https://media/init.mp4",
      mediaTemplate: "https://media/$Number$.mp4",
      startNumber: 1,
      segmentCount: 8,
      bandwidth: 96920,
    });
  });

  it("concatenates preview fragments into one playable blob", async () => {
    const dash = `<?xml version="1.0"?><MPD><Period><AdaptationSet><Representation bandwidth="96000">` +
      `<SegmentTemplate initialization="https://media/init.mp4" media="https://media/$Number$.mp4" startNumber="1">` +
      `<SegmentTimeline><S d="1" r="1"/></SegmentTimeline>` +
      `</SegmentTemplate></Representation></AdaptationSet></Period></MPD>`;
    const encoded = btoa(dash);

    globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.startsWith("https://auth.tidal.com/")) {
        return jsonResponse({ access_token: "token-1", expires_in: 3600 });
      }
      if (url.includes("/playbackinfo")) {
        return jsonResponse({
          manifestMimeType: "application/dash+xml",
          manifest: encoded,
          assetPresentation: "PREVIEW",
        });
      }
      if (url.endsWith("/init.mp4")) return bytesResponse([1, 2]);
      if (url.endsWith("/1.mp4")) return bytesResponse([3, 4]);
      if (url.endsWith("/2.mp4")) return bytesResponse([5, 6]);
      throw new Error(`unexpected fetch ${url}`);
    }) as typeof fetch;

    const stream = await resolveTidalPreview("1550546");

    expect(stream).toMatchObject({
      url: "blob:tidal-preview",
      codec: "aac",
      container: "mp4",
      audioQuality: "PREVIEW",
      bitrate: 96000,
    });
    expect(createObjectURL).toHaveBeenCalledTimes(1);
    const blob = createObjectURL.mock.calls[0][0] as Blob;
    expect(blob.size).toBe(6);
    expect([...new Uint8Array(await blob.arrayBuffer())]).toEqual([1, 2, 3, 4, 5, 6]);
  });
});
