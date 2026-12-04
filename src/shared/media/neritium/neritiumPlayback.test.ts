import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/shared/api/auth-session", () => ({
  getAuthSession: () => ({ accessToken: "token" }),
  getValidAccessToken: async () => "token",
}));
vi.mock("@/shared/api/baseUrl", () => ({
  getApiBaseUrl: () => "https://api.test",
}));

import { resetNeritiumPlaybackPause, resolveNeritiumStream } from "./neritiumPlayback";

const fetchMock = vi.fn();

const streamBody = {
  url: "https://r2.example/track.flac",
  expiresAt: "2030-01-01T00:00:00.000Z",
  mimeType: "audio/flac",
  codec: "flac",
  size: 1234,
};

describe("resolveNeritiumStream quality", () => {
  beforeEach(() => {
    resetNeritiumPlaybackPause();
    fetchMock.mockReset();
    vi.stubGlobal("fetch", fetchMock);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("asks for the lossless master when the tier is lossless", async () => {
    fetchMock.mockResolvedValue(new Response(JSON.stringify(streamBody), { status: 200 }));

    const stream = await resolveNeritiumStream("dQw4w9WgXcQ", undefined, "lossless");

    expect(stream?.codec).toBe("flac");
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe("https://api.test/v1/tracks/dQw4w9WgXcQ/playback");
    expect(init.method).toBe("POST");
    expect(JSON.parse(init.body)).toEqual({ quality: "lossless" });
  });

  it("keeps the bodyless request for the default and high tiers", async () => {
    fetchMock.mockResolvedValue(new Response(JSON.stringify(streamBody), { status: 200 }));

    await resolveNeritiumStream("dQw4w9WgXcQ");
    await resolveNeritiumStream("dQw4w9WgXcQ", undefined, "high");

    expect(fetchMock.mock.calls[0][1].body).toBeUndefined();
    expect(fetchMock.mock.calls[1][1].body).toBeUndefined();
  });

  it("sends the tier for the lower qualities too", async () => {
    fetchMock.mockResolvedValue(new Response(JSON.stringify(streamBody), { status: 200 }));

    await resolveNeritiumStream("dQw4w9WgXcQ", undefined, "standard");

    expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toEqual({ quality: "standard" });
  });

  it("accepts the streamUrl alias and a contentLength size", async () => {
    fetchMock.mockResolvedValue(
      new Response(
        JSON.stringify({
          streamUrl: "https://r2.example/track.flac",
          mimeType: "audio/flac",
          contentLength: 4321,
          bitrate: 1_411_200,
        }),
        { status: 200 },
      ),
    );

    const stream = await resolveNeritiumStream("dQw4w9WgXcQ");

    expect(stream).toMatchObject({
      url: "https://r2.example/track.flac",
      size: 4321,
      bitrate: 1_411_200,
    });
  });

  it("reports no master when the answer has no playable url", async () => {
    // Regression: a 200 without a URL used to be handed to the audio element as
    // `undefined`, which failed the track with a format error instead of
    // falling back to the YouTube stream.
    fetchMock.mockResolvedValue(
      new Response(JSON.stringify({ mimeType: "audio/flac" }), { status: 200 }),
    );

    await expect(resolveNeritiumStream("dQw4w9WgXcQ")).resolves.toBeNull();
  });

  it("attaches the api origin to the proxy stream path", async () => {
    // The backend answers `{ transport: "proxy", streamUrl: "/v1/stream/<token>" }`;
    // a relative value handed to the audio element resolved against the app
    // bundle and failed with a format error.
    fetchMock
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            trackId: "dQw4w9WgXcQ",
            transport: "proxy",
            streamUrl: "/v1/stream/abc123",
            mimeType: 'audio/webm; codecs="opus"',
            codec: "opus",
            bitrate: 145_616,
            itag: 251,
            expiresAt: "2030-01-01T00:00:00.000Z",
          }),
          { status: 200 },
        ),
      )
      .mockResolvedValueOnce(new Response("", { status: 206 }));

    const stream = await resolveNeritiumStream("dQw4w9WgXcQ");

    expect(stream).toMatchObject({
      url: "https://api.test/v1/stream/abc123",
      codec: "opus",
      bitrate: 145_616,
      itag: 251,
    });
    // the proxy route is probed before the audio element sees it
    const [probeUrl, probeInit] = fetchMock.mock.calls[1];
    expect(probeUrl).toBe("https://api.test/v1/stream/abc123");
    expect((probeInit.headers as Record<string, string>).range).toBe("bytes=0-1");
  });

  it("abandons the proxy when its stream route answers 502", async () => {
    // Regression: the element only reported "Format error" for the Worker's
    // 502, so the track was skipped instead of resolving on the device.
    fetchMock.mockResolvedValueOnce(
      new Response(
        JSON.stringify({ transport: "proxy", streamUrl: "/v1/stream/abc123", codec: "opus" }),
        { status: 200 },
      ),
    );
    fetchMock.mockResolvedValueOnce(new Response("bad gateway", { status: 502 }));

    await expect(resolveNeritiumStream("dQw4w9WgXcQ")).resolves.toBeNull();
    // the transport is now paused, so the next track goes straight to the device
    await expect(resolveNeritiumStream("aaaaaaaaaaa")).resolves.toBeNull();
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("treats a non-http url as no master", async () => {
    fetchMock.mockResolvedValue(
      new Response(JSON.stringify({ url: "javascript:alert(1)", size: 10 }), { status: 200 }),
    );

    await expect(resolveNeritiumStream("dQw4w9WgXcQ")).resolves.toBeNull();
  });

  it("backs off briefly when the backend cannot resolve the track itself", async () => {
    fetchMock.mockResolvedValue(
      new Response(
        JSON.stringify({ code: "PLAYBACK_UNAVAILABLE", message: "LOGIN_REQUIRED" }),
        { status: 200 },
      ),
    );

    await expect(resolveNeritiumStream("dQw4w9WgXcQ")).resolves.toBeNull();
    // The next track goes straight to the device resolver instead of paying
    // another failing round trip.
    await expect(resolveNeritiumStream("aaaaaaaaaaa")).resolves.toBeNull();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("backs off briefly on a gateway error", async () => {
    fetchMock.mockResolvedValue(new Response("bad gateway", { status: 502 }));

    await expect(resolveNeritiumStream("dQw4w9WgXcQ")).resolves.toBeNull();
    await expect(resolveNeritiumStream("aaaaaaaaaaa")).resolves.toBeNull();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});
