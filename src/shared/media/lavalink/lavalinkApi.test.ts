import { beforeEach, describe, expect, it, vi } from "vitest";

const fetchMock = vi.hoisted(() => vi.fn());
vi.mock("@/platform/http", () => ({ platformFetch: fetchMock }));

import {
  LAVALINK_SOURCES,
  __resetLavalinkForTests,
  directMediaUri,
  isYoutubeSource,
  searchLavalink,
} from "./lavalinkApi";

function response(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

const soundcloud = {
  encoded: "opaque-sc",
  info: {
    identifier: "987654321",
    title: "Boiler Room Set",
    author: "DJ",
    length: 3600000,
    uri: "https://soundcloud.com/dj/boiler-room-set",
    artworkUrl: "https://i1.sndcdn.com/art-000.jpg",
    sourceName: "soundcloud",
    isStream: false,
  },
};

const youtube = {
  encoded: "opaque-yt",
  info: {
    identifier: "YQHsXMglC9A",
    title: "Hello",
    author: "Adele",
    length: 295000,
    uri: "https://www.youtube.com/watch?v=YQHsXMglC9A",
    artworkUrl: "https://i.ytimg.com/vi/YQHsXMglC9A/hqdefault.jpg",
    sourceName: "youtube",
    isStream: false,
  },
};

const bandcamp = {
  encoded: "opaque-bf",
  info: {
    identifier: "1122334455",
    title: "Live Cut",
    author: "Band",
    length: 210000,
    uri: "https://t0.bndcmprss.com/track/1122334455/Live-Cut.mp3?token=abc",
    sourceName: "bandcamp",
    isStream: false,
  },
};

function identifiers(): string[] {
  return fetchMock.mock.calls.map(
    ([url]) => decodeURIComponent(new URL(url).searchParams.get("identifier") ?? ""),
  );
}

describe("lavalink public node search", () => {
  beforeEach(() => {
    fetchMock.mockReset();
    __resetLavalinkForTests();
  });

  it("asks every node for the non-YouTube source managers", async () => {
    fetchMock.mockResolvedValue(response({ loadType: "search", data: [soundcloud] }));

    const tracks = await searchLavalink("DJ Boiler Room");

    const asked = identifiers();
    expect(asked).toHaveLength(LAVALINK_SOURCES.length);
    expect(asked.map((value) => value.split(":")[0])).toEqual([...LAVALINK_SOURCES]);
    expect(asked.some((value) => /^(yt|ytm)search:/.test(value))).toBe(false);
    expect(fetchMock).toHaveBeenCalledWith(
      expect.stringContaining("/v4/loadtracks?identifier="),
      expect.objectContaining({
        headers: expect.objectContaining({ Authorization: "youshallnotpass" }),
      }),
    );
    expect(tracks).toEqual([
      expect.objectContaining({
        identifier: "987654321",
        title: "Boiler Room Set",
        author: "DJ",
        lengthMs: 3600000,
        sourceName: "soundcloud",
      }),
    ]);
  });

  it("merges sources once and drops the YouTube answers a node returns", async () => {
    fetchMock.mockImplementation((url) => {
      const identifier = decodeURIComponent(new URL(url).searchParams.get("identifier") ?? "");
      const match = identifier.startsWith("scsearch") ? [soundcloud] : [youtube, soundcloud, bandcamp];
      return Promise.resolve(response({ loadType: "search", data: match }));
    });

    const tracks = await searchLavalink("anything");

    expect(tracks.map((track) => track.sourceName)).toEqual(["soundcloud", "bandcamp"]);
  });

  it("keeps a node-provided media url and treats a page url as a hint", async () => {
    fetchMock.mockResolvedValue(response({ loadType: "search", data: [bandcamp, soundcloud] }));

    const tracks = await searchLavalink("anything");

    expect(tracks.find((track) => track.sourceName === "bandcamp")?.directUrl).toContain(".mp3");
    expect(tracks.find((track) => track.sourceName === "soundcloud")?.directUrl).toBeNull();
  });

  it("falls through to the next public node", async () => {
    fetchMock.mockImplementation((url) =>
      String(url).includes("lavalink.jirayu.net")
        ? Promise.resolve(response({ loadType: "error" }, 502))
        : Promise.resolve(response({ loadType: "track", data: soundcloud })),
    );

    await expect(searchLavalink("DJ Boiler Room")).resolves.toHaveLength(1);
    expect(fetchMock.mock.calls.some(([url]) => String(url).includes("freelavalinkvinster"))).toBe(
      true,
    );
  });

  it("returns an empty list for no matches", async () => {
    fetchMock.mockResolvedValue(response({ loadType: "empty" }));
    await expect(searchLavalink("nothing")).resolves.toEqual([]);
  });

  it("opens the circuit after all public nodes fail", async () => {
    fetchMock.mockResolvedValue(response({ loadType: "error" }, 502));
    await expect(searchLavalink("DJ Boiler Room")).rejects.toThrow();
    const calls = fetchMock.mock.calls.length;
    await expect(searchLavalink("DJ Boiler Room")).rejects.toThrow(/cooling down/);
    expect(fetchMock).toHaveBeenCalledTimes(calls);
  });
});

describe("lavalink youtube exclusion", () => {
  it("recognises youtube by source name and by host", () => {
    expect(isYoutubeSource("youtube", null)).toBe(true);
    expect(isYoutubeSource("YouTube Music", null)).toBe(true);
    expect(isYoutubeSource("yt", null)).toBe(true);
    expect(isYoutubeSource("unknown", "https://music.youtube.com/watch?v=x")).toBe(true);
    expect(isYoutubeSource("unknown", "https://youtu.be/x")).toBe(true);
    expect(isYoutubeSource("soundcloud", "https://soundcloud.com/a/b")).toBe(false);
  });

  it("only accepts https media paths as direct streams", () => {
    expect(directMediaUri("https://cdn.example/audio.opus")).toContain("audio.opus");
    expect(directMediaUri("https://soundcloud.com/a/b")).toBeNull();
    expect(directMediaUri("http://cdn.example/audio.mp3")).toBeNull();
    expect(directMediaUri("https://example.com/archive.zip")).toBeNull();
    expect(directMediaUri(null)).toBeNull();
  });
});
