import { describe, expect, it, vi } from "vitest";
import type { Track } from "@/shared/types";

const mocks = vi.hoisted(() => ({ resolvePlayback: vi.fn() }));

vi.mock("../sources/sourceResolver", () => ({
  resolvePlayback: mocks.resolvePlayback,
}));

import { resolvePlaybackStream } from "./streamResolver";

const addonTrack: Track = {
  id: "addon:default-bitchord:mono_1",
  title: "Kesariya",
  artists: "Arijit Singh",
  durationMs: 268_000,
  coverUrl: "",
  playCount: 0,
  addon: {
    addonId: "default-bitchord",
    addonName: "BitChord Multi-Source Lossless Engine",
    trackId: "mono_1",
    codec: "flac",
    audioQuality: "LOSSLESS",
  },
};

describe("resolvePlaybackStream for addon tracks", () => {
  it("uses the provider resolver and preserves lossless stream metadata", async () => {
    mocks.resolvePlayback.mockResolvedValue({
      stream: {
        url: "https://gateway.example/audio/mono_1.flac",
        mimeType: "audio/flac",
        codec: "flac",
        bitrate: 1_411_200,
        bitDepth: 16,
        sampleRate: 44_100,
        audioQuality: "LOSSLESS",
        container: "flac",
        expiresAtMs: null,
        providerId: "addon",
        providerTrackId: addonTrack.id,
        resolvedAt: Date.now(),
      },
      providerId: "addon",
      attempts: 1,
      fromCache: false,
    });

    const stream = await resolvePlaybackStream(
      addonTrack,
      undefined,
      "lossless",
      true,
    );

    expect(mocks.resolvePlayback).toHaveBeenCalledWith({
      track: addonTrack,
      purpose: "playback",
      signal: undefined,
      quality: "lossless",
      forceRefresh: true,
    });
    expect(stream).toMatchObject({
      url: "https://gateway.example/audio/mono_1.flac",
      mimeType: "audio/flac",
      codec: "flac",
      bitDepth: 16,
      sampleRate: 44_100,
      providerId: "addon",
    });
  });
});
