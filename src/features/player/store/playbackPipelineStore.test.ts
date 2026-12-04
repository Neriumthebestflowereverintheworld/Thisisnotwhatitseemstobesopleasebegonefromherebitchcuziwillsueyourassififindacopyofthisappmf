import { beforeEach, describe, expect, it } from "vitest";
import type { Track } from "@/shared/types";
import { usePlaybackPipelineStore } from "./playbackPipelineStore";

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
    format: "flac",
    audioQuality: "LOSSLESS",
    quality: null,
    bitrate: 1411,
  },
};

beforeEach(() => {
  usePlaybackPipelineStore.getState().reset();
});

describe("playback pipeline store", () => {
  it("starts in resolving state with the addon source and its known codec", () => {
    usePlaybackPipelineStore.getState().begin(addonTrack, "lossless", "web");

    const state = usePlaybackPipelineStore.getState();
    expect(state.status).toBe("resolving");
    expect(state.trackId).toBe(addonTrack.id);
    expect(state.addonName).toBe("BitChord Multi-Source Lossless Engine");
    expect(state.codec).toBe("flac");
    expect(state.lossless).toBe(true);
    expect(state.output).toBe("web");
  });

  it("records a lossless hi-res stream with its depth and sample rate", () => {
    usePlaybackPipelineStore.getState().recordStream(
      addonTrack,
      {
        providerId: "addon",
        mimeType: "audio/flac",
        codec: "flac",
        bitrate: 2_304_000,
        bitDepth: 24,
        sampleRate: 96_000,
        audioQuality: "HI-RES",
      },
      "lossless",
      "web",
    );

    const state = usePlaybackPipelineStore.getState();
    expect(state.status).toBe("ready");
    expect(state.providerId).toBe("addon");
    expect(state.bitDepth).toBe(24);
    expect(state.sampleRate).toBe(96_000);
    expect(state.lossless).toBe(true);
    expect(state.hiRes).toBe(true);
  });

  it("labels a native fallback by provider instead of the addon name", () => {
    usePlaybackPipelineStore.getState().recordStream(
      addonTrack,
      {
        providerId: "neritium-auto",
        mimeType: "audio/mp4",
        codec: "aac",
        bitrate: 256_000,
      },
      "lossless",
      "native",
    );

    const state = usePlaybackPipelineStore.getState();
    expect(state.providerId).toBe("neritium-auto");
    expect(state.addonName).toBe("BitChord Multi-Source Lossless Engine");
    expect(state.lossless).toBe(false);
    expect(state.output).toBe("native");
  });

  it("records a local cache hit and keeps the codec", () => {
    usePlaybackPipelineStore.getState().recordCached(
      addonTrack,
      "audio/flac",
      "lossless",
      "web",
    );

    const state = usePlaybackPipelineStore.getState();
    expect(state.status).toBe("ready");
    expect(state.providerId).toBe("local-cache");
    expect(state.codec).toBe("flac");
    expect(state.lossless).toBe(true);
  });

  it("records a failed resolution without dropping the addon context", () => {
    usePlaybackPipelineStore
      .getState()
      .recordError(addonTrack, new Error("stream timed out"), "web");

    const state = usePlaybackPipelineStore.getState();
    expect(state.status).toBe("error");
    expect(state.error).toBe("stream timed out");
    expect(state.addonName).toBe("BitChord Multi-Source Lossless Engine");
  });
});
