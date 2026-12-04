import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Track } from "@/shared/types";

const mocks = vi.hoisted(() => ({
  bridge: null as unknown,
  onNativeEvent: vi.fn(),
  getCachedStream: vi.fn(),
  resolvePlaybackStream: vi.fn(),
  convertToWav: vi.fn(),
}));

vi.mock("@/platform", () => ({
  getAndroidBridge: () => mocks.bridge,
  onNativeEvent: mocks.onNativeEvent,
}));

vi.mock("./playbackSource", () => ({
  getCachedStream: mocks.getCachedStream,
  resolvePlaybackStream: mocks.resolvePlaybackStream,
}));

vi.mock("./wavConvert", () => ({
  convertToWav: mocks.convertToWav,
}));

import { downloadFileName, downloadTrack } from "./downloadTrack";

const track: Track = {
  id: "abc123",
  title: "Song Title",
  artists: "Artist Name",
  coverUrl: "",
  durationMs: 180_000,
  playCount: 0,
};

const freshStream = {
  url: "https://redirector.example.com/videoplayback?id=abc123",
  mimeType: "audio/webm",
  codec: "opus",
  bitrate: 128_000,
  expiresAtMs: Date.now() + 600_000,
  providerId: "innertube-client",
  providerTrackId: "abc123",
  resolvedAt: Date.now(),
};

const losslessStream = {
  ...freshStream,
  url: "https://master.example.com/tracks/abc123.flac",
  mimeType: "audio/flac",
  codec: "flac",
};

describe("downloadFileName", () => {
  it("always uses the .wav extension", () => {
    expect(downloadFileName(track)).toBe("Song Title - Artist Name.wav");
  });

  it("sanitizes filesystem-hostile characters out of the name", () => {
    const hostile: Track = { ...track, title: "Song/Title", artists: "Artist: Name" };
    expect(downloadFileName(hostile)).toBe("Song Title - Artist Name.wav");
  });
});

describe("downloadTrack", () => {
  beforeEach(() => {
    mocks.bridge = null;
    mocks.onNativeEvent.mockReset();
    mocks.getCachedStream.mockReset().mockReturnValue(null);
    mocks.resolvePlaybackStream.mockReset().mockResolvedValue(freshStream);
    mocks.convertToWav
      .mockReset()
      .mockResolvedValue(new Blob(["wav-bytes"], { type: "audio/wav" }));

    // jsdom does not implement object URLs, so stub them like the runtime tests do
    if (!globalThis.URL.createObjectURL) {
      globalThis.URL.createObjectURL = vi.fn((_blob: Blob) => "blob:mock-audio-url");
    } else {
      vi.spyOn(globalThis.URL, "createObjectURL").mockReturnValue("blob:mock-audio-url");
    }
    if (!globalThis.URL.revokeObjectURL) {
      globalThis.URL.revokeObjectURL = vi.fn();
    } else {
      vi.spyOn(globalThis.URL, "revokeObjectURL").mockImplementation(() => {});
    }
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("downloads the lossless tier and saves a WAV through an anchor", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(new Blob(["audio-bytes"], { type: "audio/webm" }), { status: 200 }),
    );
    const anchor: { href?: string; download?: string } = {};
    vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (
      this: HTMLAnchorElement,
    ) {
      anchor.href = this.href;
      anchor.download = this.download;
    });

    const result = await downloadTrack(track);

    expect(result.success).toBe(true);
    expect(result.lossless).toBe(false);
    expect(result.sourceMimeType).toBe("audio/webm");
    expect(anchor.href).toBe("blob:mock-audio-url");
    expect(anchor.download).toBe("Song Title - Artist Name.wav");
    expect(mocks.resolvePlaybackStream).toHaveBeenCalledWith(
      track,
      undefined,
      "playback",
      "lossless",
    );
    expect(mocks.convertToWav).toHaveBeenCalledTimes(1);
    expect(mocks.convertToWav.mock.calls[0][0]).toBeInstanceOf(Blob);
  });

  it("marks a real lossless source as lossless", async () => {
    mocks.resolvePlaybackStream.mockResolvedValue(losslessStream);
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(new Blob(["flac-bytes"], { type: "audio/flac" }), { status: 200 }),
    );
    vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});

    const result = await downloadTrack(track);

    expect(result.success).toBe(true);
    expect(result.lossless).toBe(true);
    expect(result.sourceCodec).toBe("flac");
  });

  it("reuses a still-valid cached lossless stream instead of re-resolving", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response(new Blob(["x"]), { status: 200 }));
    vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
    mocks.getCachedStream.mockReturnValue({ ...losslessStream });

    const result = await downloadTrack(track);

    expect(result.success).toBe(true);
    expect(result.lossless).toBe(true);
    expect(mocks.getCachedStream).toHaveBeenCalledWith(track.id, "lossless");
    expect(mocks.resolvePlaybackStream).not.toHaveBeenCalled();
  });

  it("re-resolves when the cached stream URL has expired", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response(new Blob(["x"]), { status: 200 }));
    vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
    mocks.getCachedStream.mockReturnValue({ ...freshStream, expiresAtMs: Date.now() - 1_000 });

    const result = await downloadTrack(track);

    expect(result.success).toBe(true);
    expect(mocks.resolvePlaybackStream).toHaveBeenCalledWith(
      track,
      undefined,
      "playback",
      "lossless",
    );
  });

  it("surfaces the HTTP status when the browser fetch fails", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response("forbidden", { status: 403 }));

    const result = await downloadTrack(track);

    expect(result.success).toBe(false);
    expect(result.error).toContain("403");
  });

  it("surfaces a WAV conversion failure", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response(new Blob(["x"]), { status: 200 }));
    mocks.convertToWav.mockRejectedValue(new Error("cannot decode opus"));

    const result = await downloadTrack(track);

    expect(result.success).toBe(false);
    expect(result.error).toContain("cannot decode opus");
  });

  it("delegates to the native Android WAV download and resolves its event result", async () => {
    let listener: ((payload: unknown) => void) | null = null;
    mocks.onNativeEvent.mockImplementation(
      (_type: string, callback: (payload: unknown) => void) => {
        listener = callback;
        return () => {
          listener = null;
        };
      },
    );
    const downloadAudioWav = vi.fn((id: string) => {
      setTimeout(() => {
        listener?.({ id, success: true, filePath: "content://media/external/downloads/42" });
      }, 0);
    });
    mocks.bridge = { downloadAudioWav };

    const result = await downloadTrack(track);

    expect(downloadAudioWav).toHaveBeenCalledTimes(1);
    const args = downloadAudioWav.mock.calls[0] as unknown as string[];
    expect(args[1]).toBe(freshStream.url);
    expect(args[2]).toBe("Song Title - Artist Name.wav");
    expect(args[0].length).toBeGreaterThan(8);
    expect(result).toEqual({
      success: true,
      filePath: "content://media/external/downloads/42",
      lossless: false,
      sourceMimeType: "audio/webm",
      sourceCodec: "opus",
    });
  });

  it("propagates a native WAV download failure", async () => {
    let listener: ((payload: unknown) => void) | null = null;
    mocks.onNativeEvent.mockImplementation(
      (_type: string, callback: (payload: unknown) => void) => {
        listener = callback;
        return () => {
          listener = null;
        };
      },
    );
    const downloadAudioWav = vi.fn((id: string) => {
      setTimeout(() => {
        listener?.({ id, success: false, error: "Could not convert audio to WAV" });
      }, 0);
    });
    mocks.bridge = { downloadAudioWav };

    const result = await downloadTrack(track);

    expect(result.success).toBe(false);
    expect(result.error).toBe("Could not convert audio to WAV");
  });

  it("reports an actionable error when the native build has no WAV method", async () => {
    mocks.bridge = { downloadAudio: vi.fn() };

    const result = await downloadTrack(track);

    expect(result.success).toBe(false);
    expect(result.error).toContain("Update Neritium");
  });
});
