import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  addonQualityBadge,
  addonSourceFromManifest,
  normalizeAddonBase,
  probeAddon,
  resolveAddonStream,
  searchAddon,
} from "./addonClient";
import { clearAllAddonCaches } from "./addonCache";
import { AddonError, type AddonManifest, type AddonSource } from "../types";

function jsonResponse(body: unknown, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    text: async () => JSON.stringify(body),
  } as unknown as Response;
}

function textResponse(body: string, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    text: async () => body,
  } as unknown as Response;
}

const manifest: AddonManifest = {
  id: "com.bitchord.lossless",
  name: "BitChord Multi-Source Lossless Engine (Hi-Res FLAC)",
  version: "1.5.0",
  resources: ["search", "stream"],
  contentType: "music",
  catalogs: [],
  settings: [
    {
      key: "quality",
      type: "select",
      label: "Audio Quality",
      default: "lossless",
      options: [
        { value: "lossless", label: "Lossless" },
        { value: "high", label: "High" },
      ],
    },
  ],
};

function source(overrides: Partial<AddonSource> = {}): AddonSource {
  return {
    ...addonSourceFromManifest("https://host/a/lossless", manifest, "source-1"),
    ...overrides,
  };
}

beforeEach(() => {
  clearAllAddonCaches();
  vi.unstubAllGlobals();
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("normalizeAddonBase", () => {
  it("keeps the arbitrary /a/ token and drops a trailing slash", () => {
    expect(normalizeAddonBase("https://host/a/lossless/")).toBe("https://host/a/lossless");
    expect(normalizeAddonBase("https://host/a/flac")).toBe("https://host/a/flac");
    expect(normalizeAddonBase("https://host")).toBe("https://host");
  });

  it("accepts a pasted manifest URL", () => {
    expect(normalizeAddonBase("https://host/a/lossless/manifest.json")).toBe(
      "https://host/a/lossless",
    );
  });

  it("adds a missing scheme but rejects plain HTTP", () => {
    expect(normalizeAddonBase("host/a/lossless")).toBe("https://host/a/lossless");
    expect(() => normalizeAddonBase("http://host/a/lossless")).toThrowError(
      /must use HTTPS/,
    );
  });
});

describe("probeAddon", () => {
  it("stores the base that actually answered the manifest", async () => {
    const fetchMock = vi.fn(async (input: string) => {
      if (input.includes("/a/missing/")) return jsonResponse({ error: "nope" }, 404);
      return jsonResponse(manifest);
    });
    vi.stubGlobal("fetch", fetchMock);

    const result = await probeAddon("https://host/a/missing");

    expect(result.baseUrl).toBe("https://host");
    expect(result.manifest.name).toBe(manifest.name);
    expect(fetchMock.mock.calls.map(([url]) => url)).toEqual([
      "https://host/a/missing/manifest.json",
      "https://host/manifest.json",
    ]);
  });

  it("accepts the pasted base when it serves the manifest", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => jsonResponse(manifest)));
    const result = await probeAddon("https://host/a/lossless");
    expect(result.baseUrl).toBe("https://host/a/lossless");
  });

  it("rejects a non-JSON response with a clear message", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => textResponse("<html>nope</html>")));
    await expect(probeAddon("https://host/a/lossless")).rejects.toMatchObject({
      code: "not_json",
    });
    await expect(probeAddon("https://host/a/lossless")).rejects.toThrowError(
      /did not return JSON/,
    );
  });

  it("rejects a manifest without resources", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => jsonResponse({ id: "x", version: "1" })));
    await expect(probeAddon("https://host/a/lossless")).rejects.toMatchObject({
      code: "invalid_manifest",
    });
    await expect(probeAddon("https://host/a/lossless")).rejects.toThrowError(
      /no "resources" list/,
    );
  });

  it("rejects an unreachable host", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        throw new TypeError("Failed to fetch");
      }),
    );
    await expect(probeAddon("https://dead.example/a/lossless")).rejects.toMatchObject({
      code: "unreachable",
    });
  });

  it("reads manifest settings and defaults", () => {
    const built = addonSourceFromManifest("https://host/a/lossless", manifest, "id-1");
    expect(built.settings).toEqual({ quality: "lossless" });
    expect(built.settingDefs?.[0]?.options).toHaveLength(2);
  });
});

describe("searchAddon", () => {
  const wire = {
    tracks: [
      {
        id: "mono_abc123",
        title: "Kesariya",
        artist: "Pritam, Arijit Singh",
        duration: 268,
        artworkURL: "https://img.example/kesariya.jpg",
        format: "flac",
        codec: "flac",
        audioQuality: "LOSSLESS",
        quality: "Hi-Res Lossless (16/24-bit FLAC)",
        bitrate: 1411200,
      },
      {
        id: "saavn_xyz",
        title: "Kesariya (CD)",
        artist: "Pritam",
        duration: 268,
        format: "flac",
        codec: "aac",
        audioQuality: "HIGH",
        bitrate: 320000,
      },
    ],
    page: 1,
    hasMore: false,
  };

  it("preserves server order, namespaces ids and caches the response", async () => {
    const fetchMock = vi.fn(async () => jsonResponse(wire));
    vi.stubGlobal("fetch", fetchMock);

    const addon = source();
    const first = await searchAddon(addon, "Kesariya");
    const second = await searchAddon(addon, "Kesariya");

    expect(first.map((track) => track.addon.trackId)).toEqual(["mono_abc123", "saavn_xyz"]);
    expect(first[0].id).toBe("addon:source-1:mono_abc123");
    expect(first[0].durationMs).toBe(268_000);
    expect(first[0].coverUrl).toBe("https://img.example/kesariya.jpg");
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(second[0].id).toBe(first[0].id);
  });

  it("encodes the query and never rewrites opaque ids", async () => {
    const fetchMock = vi.fn(async (_input: string) =>
      jsonResponse({ tracks: [{ id: "abc/def~m123", title: "Song", artist: "Artist" }] }),
    );
    vi.stubGlobal("fetch", fetchMock);

    const addon = source();
    const tracks = await searchAddon(addon, "Kesariya & Brahmastra");
    expect(fetchMock.mock.calls[0][0]).toBe(
      "https://host/a/lossless/search?q=Kesariya%20%26%20Brahmastra",
    );
    expect(tracks[0].addon.trackId).toBe("abc/def~m123");

    await resolveAddonStream(addon, tracks[0].addon).catch(() => {});
    expect(fetchMock.mock.calls[1][0]).toBe(
      "https://host/a/lossless/stream/abc%2Fdef~m123",
    );
  });
});

describe("resolveAddonStream", () => {
  it("returns and caches the gateway URL", async () => {
    const fetchMock = vi.fn(async () =>
      jsonResponse({
        url: "https://host/audio/mono_abc123.flac",
        codec: "flac",
        container: "flac",
        bitDepth: 16,
        sampleRate: 44100,
        audioQuality: "LOSSLESS",
        encrypted: false,
      }),
    );
    vi.stubGlobal("fetch", fetchMock);

    const addon = source();
    const first = await resolveAddonStream(addon, { trackId: "mono_abc123" });
    const second = await resolveAddonStream(addon, { trackId: "mono_abc123" });

    expect(first.url).toBe("https://host/audio/mono_abc123.flac");
    expect(second).toBe(first);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("rejects an encrypted or empty stream", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => jsonResponse({ url: "", encrypted: false })));
    await expect(
      resolveAddonStream(source(), { trackId: "mono_abc123" }),
    ).rejects.toBeInstanceOf(AddonError);

    clearAllAddonCaches();
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        jsonResponse({ url: "https://host/a.flac", encrypted: true }),
      ),
    );
    await expect(
      resolveAddonStream(source(), { trackId: "mono_abc123" }),
    ).rejects.toThrowError(/encrypted/);
  });
});

describe("addonQualityBadge", () => {
  it("trusts codec over the format field", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        jsonResponse({
          tracks: [
            {
              id: "mono_a",
              title: "A",
              artist: "X",
              format: "flac",
              codec: "flac",
              audioQuality: "LOSSLESS",
            },
            {
              id: "saavn_b",
              title: "B",
              artist: "X",
              format: "flac",
              codec: "aac",
              audioQuality: "HIGH",
            },
            {
              id: "mono_c",
              title: "C",
              artist: "X",
              codec: "flac",
              audioQuality: "LOSSLESS",
              quality: "24-bit FLAC",
            },
          ],
        }),
      ),
    );
    const tracks = await searchAddon(source(), "anything");
    expect(addonQualityBadge(tracks[0])?.label).toBe("LOSSLESS");
    expect(addonQualityBadge(tracks[1])).toBeNull();
    expect(addonQualityBadge(tracks[2])?.label).toBe("HI-RES");
  });
});
