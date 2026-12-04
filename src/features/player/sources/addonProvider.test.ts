import { afterEach, describe, expect, it, vi } from "vitest";
import type { Track } from "@/shared/types";

const mocks = vi.hoisted(() => ({
  resolveAddonStream: vi.fn(),
  getAddonSource: vi.fn(),
  search: vi.fn(),
  toClientTrack: vi.fn(),
  extractYtMusicAudio: vi.fn(),
}));

vi.mock("@/features/addons/lib/addonClient", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/features/addons/lib/addonClient")>();
  return { ...actual, resolveAddonStream: mocks.resolveAddonStream };
});

vi.mock("@/features/addons/store/addonStore", () => ({
  getAddonSource: mocks.getAddonSource,
}));

vi.mock("@/shared/api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/shared/api")>();
  return {
    ...actual,
    api: { ...actual.api, search: mocks.search },
    toClientTrack: mocks.toClientTrack,
  };
});

vi.mock("@/shared/media/innertube/ytmusic", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/shared/media/innertube/ytmusic")>();
  return { ...actual, extractYtMusicAudio: mocks.extractYtMusicAudio };
});

vi.mock("./codecSupport", () => ({
  canExecuteDirectInnertubePlans: () => true,
  isCodecSupported: () => true,
  resetCodecProbeCache: vi.fn(),
}));

import { addonProvider } from "./providers";
import type { ResolveContext } from "./types";

const addonTrack: Track = {
  id: "addon:source-1:mono_abc123",
  title: "Kesariya",
  artists: "Pritam, Arijit Singh",
  coverUrl: "",
  durationMs: 268_000,
  playCount: 0,
  addon: {
    addonId: "source-1",
    addonName: "BitChord",
    trackId: "mono_abc123",
    codec: "flac",
    audioQuality: "LOSSLESS",
  },
};

function context(track: Track = addonTrack): ResolveContext {
  return {
    track,
    purpose: "playback",
    signal: new AbortController().signal,
    forceRefresh: false,
    quality: "lossless",
  };
}

afterEach(() => {
  vi.clearAllMocks();
});

describe("addon playback provider", () => {
  it("uses the gateway stream URL directly", async () => {
    mocks.getAddonSource.mockReturnValue({ id: "source-1", enabled: true, name: "BitChord" });
    mocks.resolveAddonStream.mockResolvedValue({
      url: "https://gateway/audio/mono_abc123.flac",
      codec: "flac",
      container: "flac",
      bitrate: 1_411_200,
      audioQuality: "LOSSLESS",
    });

    const stream = await addonProvider.resolve(context());

    expect(mocks.resolveAddonStream).toHaveBeenCalledWith(
      expect.objectContaining({ id: "source-1" }),
      expect.objectContaining({ trackId: "mono_abc123" }),
      expect.any(AbortSignal),
      false,
    );
    expect(stream.url).toBe("https://gateway/audio/mono_abc123.flac");
    expect(stream.mimeType).toBe("audio/flac");
    expect(stream.codec).toBe("flac");
    expect(stream.expiresAtMs).toBeNull();
    expect(stream.providerId).toBe("addon");
    expect(mocks.search).not.toHaveBeenCalled();
  });

  it("falls through to a native recording when the addon stream fails", async () => {
    mocks.getAddonSource.mockReturnValue({ id: "source-1", enabled: true, name: "BitChord" });
    mocks.resolveAddonStream.mockRejectedValue(new Error("stream timed out"));

    const nativeTrack: Track = {
      id: "dQw4w9WgXcQ",
      title: addonTrack.title,
      artists: addonTrack.artists,
      coverUrl: "",
      durationMs: addonTrack.durationMs,
      playCount: 0,
    };
    mocks.search.mockResolvedValue({
      items: [{ type: "track", id: nativeTrack.id }],
    });
    mocks.toClientTrack.mockReturnValue(nativeTrack);
    mocks.extractYtMusicAudio.mockResolvedValue({
      url: "https://rr1.googlevideo.com/videoplayback?itag=251",
      headers: {},
      mimeType: "audio/webm",
      codec: "opus",
      bitrate: 135_000,
      itag: 251,
      expiresAtMs: Date.now() + 600_000,
      clientId: "WEB_REMIX",
      boundedRangeOnly: false,
      resolvedAt: Date.now(),
    });

    const stream = await addonProvider.resolve(context());

    expect(mocks.search).toHaveBeenCalled();
    expect(mocks.extractYtMusicAudio).toHaveBeenCalledWith(
      nativeTrack.id,
      expect.objectContaining({ quality: "high" }),
    );
    expect(stream.url).toContain("googlevideo.com");
    expect(stream.providerTrackId).toBe(nativeTrack.id);
    expect(stream.matchConfidence).toBeGreaterThanOrEqual(0.8);
  });

  it("only supports tracks that carry addon metadata", () => {
    expect(addonProvider.supports(addonTrack)).toBe(true);
    expect(
      addonProvider.supports({
        id: "dQw4w9WgXcQ",
        title: "Song",
        artists: "Artist",
        coverUrl: "",
        durationMs: 1000,
        playCount: 0,
      }),
    ).toBe(false);
  });
});
