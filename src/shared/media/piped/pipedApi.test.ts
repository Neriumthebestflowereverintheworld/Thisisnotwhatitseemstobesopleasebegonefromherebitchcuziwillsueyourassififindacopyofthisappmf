import { beforeEach, describe, expect, it, vi } from "vitest";

const fetchMock = vi.hoisted(() => vi.fn());
vi.mock("@/platform/http", () => ({ platformFetch: fetchMock }));

import {
  __resetPipedInstancesForTests,
  resolvePipedAudio,
} from "./pipedApi";

function response(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

describe("piped API", () => {
  beforeEach(() => {
    fetchMock.mockReset();
    __resetPipedInstancesForTests();
  });

  it("selects the highest quality original audio stream", async () => {
    fetchMock.mockResolvedValue(
      response({
        audioStreams: [
          {
            url: "https://cdn.example/aac-128?expire=2000000000",
            mimeType: "audio/mp4",
            codec: "mp4a.40.2",
            bitrate: 128000,
            isOriginal: true,
            audioTrackType: "ORIGINAL",
          },
          {
            url: "https://cdn.example/aac-320?expire=2000000000",
            mimeType: "audio/mp4",
            codec: "mp4a.40.2",
            bitrate: 320000,
            isOriginal: true,
            audioTrackType: "ORIGINAL",
          },
          {
            url: "https://cdn.example/dubbed",
            mimeType: "audio/mp4",
            bitrate: 999999,
            isOriginal: true,
            audioTrackType: "DUBBED",
          },
        ],
      }),
    );

    const stream = await resolvePipedAudio("YQHsXMglC9A", "aac");
    expect(stream.url).toContain("aac-320");
    expect(stream.bitrate).toBe(320000);
    expect(stream.expiresAtMs).toBe(2_000_000_000_000);
  });

  it("falls back to the next instance when one fails", async () => {
    fetchMock
      .mockResolvedValueOnce(response({ error: "bad gateway" }, 502))
      .mockResolvedValueOnce(
        response({
          audioStreams: [
            {
              url: "https://cdn.example/audio",
              mimeType: "audio/mp4",
              codec: "mp4a.40.2",
              bitrate: 128000,
              isOriginal: true,
            },
          ],
        }),
      );

    await expect(resolvePipedAudio("YQHsXMglC9A", "aac")).resolves.toMatchObject({
      url: "https://cdn.example/audio",
    });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("throws when every instance is unavailable", async () => {
    fetchMock.mockResolvedValue(response({ error: "down" }, 502));
    await expect(resolvePipedAudio("YQHsXMglC9A", "aac")).rejects.toThrow();
    expect(fetchMock).toHaveBeenCalledTimes(4);
  });
});
