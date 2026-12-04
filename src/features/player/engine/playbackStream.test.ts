import { describe, expect, it } from "vitest";
import type { NeritiumAudioStream } from "@/shared/media/neritium/neritiumPlayback";
import { fromNeritiumStream } from "./playbackStream";

const track = { id: "track-1", title: "Track", artists: "Artist", durationMs: 200_000 };

const stream = (overrides: Partial<NeritiumAudioStream> = {}): NeritiumAudioStream => ({
  url: "https://r2.example/track.flac",
  expiresAt: "2030-01-01T00:00:00.000Z",
  mimeType: "audio/flac",
  size: 3_200_000,
  ...overrides,
});

describe("fromNeritiumStream", () => {
  it("derives the bitrate from the byte size", () => {
    expect(fromNeritiumStream(stream(), track)).toMatchObject({
      url: "https://r2.example/track.flac",
      codec: "opus",
      bitrate: 128_000,
      contentLength: 3_200_000,
    });
  });

  it("never reports a NaN bitrate when the size is unknown", () => {
    // Regression: `size * 8 / seconds` with a missing size produced NaN, which
    // the player logged and then fed a `undefined` source to the audio element.
    expect(fromNeritiumStream(stream({ size: 0 }), track).bitrate).toBe(0);
  });

  it("prefers the bitrate the backend reported", () => {
    expect(fromNeritiumStream(stream({ bitrate: 320_000 }), track).bitrate).toBe(320_000);
  });
});
