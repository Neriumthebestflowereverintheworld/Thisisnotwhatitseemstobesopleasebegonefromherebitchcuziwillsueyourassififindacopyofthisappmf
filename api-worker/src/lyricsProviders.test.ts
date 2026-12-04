import { afterEach, describe, expect, it, vi } from "vitest";
import {
  lrclibRichsyncFromLyricsfile,
  lookupExtraLyrics,
  parseLrclibLyricsfile,
} from "./lyricsProviders";

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

const searchResult = {
  id: "4cOdK2wGLETKBW3PvgPWqT",
  ids: { spotify: "4cOdK2wGLETKBW3PvgPWqT", youtube: "dQw4w9WgXcQ" },
  title: "Never Gonna Give You Up",
  artists: ["Rick Astley"],
  duration: 213.573,
  tier: "exact",
};

const syllableLyrics = {
  Body: {
    Type: "Syllable",
    id: "4cOdK2wGLETKBW3PvgPWqT",
    source: "spicy_lyrics",
    Content: [
      {
        Type: "Vocal",
        Lead: {
          StartTime: 1.1,
          EndTime: 3.2,
          Syllables: [
            { Text: "Never", StartTime: 1.1, EndTime: 1.5, IsPartOfWord: false },
            { Text: "gonna", StartTime: 1.55, EndTime: 1.9, IsPartOfWord: false },
          ],
        },
      },
    ],
    UploadAttribution: {
      Uploader: { username: "uploader", url: "https://spicylyrics.org/uid/1" },
      Maker: { username: "maker", url: "https://spicylyrics.org/uid/2" },
    },
  },
  Status: 200,
  Type: "object",
};

function fetchStub(lyrics: unknown = syllableLyrics, tier = "exact") {
  return vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.includes("api.spicylyrics.org/v1/tracks/search")) {
      return jsonResponse({ Body: { results: [{ ...searchResult, tier }] } });
    }
    if (url.includes("api.spicylyrics.org/v1/lyrics/")) {
      return jsonResponse(lyrics);
    }
    return new Response("", { status: 404 });
  });
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("Spicy Lyrics provider", () => {
  it("is not requested without an API key", async () => {
    const fetchImpl = fetchStub();
    vi.stubGlobal("fetch", fetchImpl);

    const results = await lookupExtraLyrics(
      "Never Gonna Give You Up",
      "Rick Astley",
      213_573,
      "dQw4w9WgXcQ",
    );

    expect(results.find((result) => result.provider === "spicy_lyrics")).toBeUndefined();
    expect(
      fetchImpl.mock.calls.some(([input]) => String(input).includes("api.spicylyrics.org")),
    ).toBe(false);
  });

  it("turns a syllable sync into the renderer's richsync shape", async () => {
    const fetchImpl = fetchStub();
    vi.stubGlobal("fetch", fetchImpl);

    const results = await lookupExtraLyrics(
      "Never Gonna Give You Up",
      "Rick Astley",
      213_573,
      "dQw4w9WgXcQ",
      { spicyLyricsKey: "sl_sk_test" },
    );
    const spicy = results.find((result) => result.provider === "spicy_lyrics");

    expect(spicy?.candidate).toMatchObject({
      provider: "spicy_lyrics",
      syncLevel: "word_level",
      contentKind: "word_synced",
      lyrics: { format: "richsync" },
      attribution: {
        provider: "Spicy Lyrics",
        source: "spicy_lyrics",
        uploader: { username: "uploader" },
        maker: { username: "maker" },
      },
    });
    const lines = JSON.parse(spicy?.candidate?.lyrics.content ?? "[]") as Array<{
      ts: number;
      te: number;
      l: Array<{ c: string; o: number }>;
    }>;
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatchObject({ ts: 1.1, te: 3.2 });
    expect(lines[0].l.map((word) => word.c)).toEqual(["Never ", "gonna"]);
    expect(spicy?.candidate?.quality.sync).toBeGreaterThan(30);

    expect(fetchImpl).toHaveBeenCalledWith(
      expect.stringContaining("api.spicylyrics.org/v1/lyrics/"),
      expect.objectContaining({
        headers: expect.objectContaining({ authorization: "Bearer sl_sk_test" }),
      }),
    );
  });

  it("ignores a non-exact match whose YouTube id is different", async () => {
    vi.stubGlobal("fetch", fetchStub(syllableLyrics, "version"));

    const results = await lookupExtraLyrics(
      "Never Gonna Give You Up",
      "Rick Astley",
      213_573,
      "aaaaaaaaaaa",
      { spicyLyricsKey: "sl_sk_test" },
    );

    expect(results.find((result) => result.provider === "spicy_lyrics")?.candidate).toBeNull();
  });
});

describe("lrc.red provider", () => {
  const wordTtml =
    '<tt xmlns="http://www.w3.org/ns/ttml" xmlns:lrc="http://lrc.red/lyric-ttml-internal" lrc:timing="Word">' +
    '<body><div begin="19.764" end="25" lrc:songPart="Verse">' +
    '<p begin="19.764" end="21.900"><span begin="19.764" end="20.105">When</span> <span begin="20.105" end="20.326">you</span> <span begin="20.326" end="20.607">here</span></p>' +
    '<p begin="24.594" end="26.898"><span begin="24.594" end="25.028">Look</span> <span begin="25.028" end="25.356">out</span></p>' +
    "</div></body></tt>";

  const lineTtml =
    '<tt xmlns="http://www.w3.org/ns/ttml" lrc:timing="Line">' +
    "<body><div>" +
    '<p begin="12.5" end="15.0">Line one text</p>' +
    '<p begin="16.0" end="18.0">Line two text</p>' +
    "</div></body></tt>";

  const searchHit = {
    isrc: "GBAYE9200070",
    title: "Creep",
    artist: "Radiohead",
    duration: 238.64,
  };

  function lrcRedStub(ttml: string | null) {
    return vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("lrc.red/search.json")) {
        return jsonResponse({ hits: [searchHit] });
      }
      if (url.includes("lrc.red/s/")) {
        if (ttml === null) return new Response("", { status: 404 });
        return new Response(ttml, {
          status: 200,
          headers: { "content-type": "application/xml" },
        });
      }
      return new Response("", { status: 404 });
    });
  }

  it("converts a word-timed TTML into richsync", async () => {
    vi.stubGlobal("fetch", lrcRedStub(wordTtml));

    const [result] = await lookupExtraLyrics("Creep", "Radiohead", 238_640, "ytmusic:abc", {
      lrcRedUserAgent: "test-agent",
    });

    expect(result.provider).toBe("lrc_red");
    expect(result.candidate).not.toBeNull();
    expect(result.candidate?.lyrics.format).toBe("richsync");
    expect(result.candidate?.syncLevel).toBe("word_level");
    const lines = JSON.parse(result.candidate?.lyrics.content ?? "[]");
    expect(lines[0].ts).toBeCloseTo(19.764);
    expect(lines[0].l[0]).toEqual({ c: "When", o: 19.764 });
    expect(result.candidate?.attribution?.provider).toBe("lrc.red");
    expect(result.candidate?.attribution?.sourceUrl).toContain("GBAYE9200070");
  });

  it("falls back to LRC for a line-timed TTML", async () => {
    vi.stubGlobal("fetch", lrcRedStub(lineTtml));

    const [result] = await lookupExtraLyrics("Creep", "Radiohead", 238_640, "ytmusic:abc", {
      lrcRedUserAgent: "test-agent",
    });

    expect(result.candidate?.lyrics.format).toBe("lrc");
    expect(result.candidate?.syncLevel).toBe("line_level");
    expect(result.candidate?.lyrics.content).toContain("[00:12.50]Line one text");
  });

  it("rejects a hit beyond the duration tolerance", async () => {
    vi.stubGlobal("fetch", lrcRedStub(wordTtml));

    const [result] = await lookupExtraLyrics("Creep", "Radiohead", 150_000, "ytmusic:abc", {
      lrcRedUserAgent: "test-agent",
    });

    expect(result.candidate).toBeNull();
  });

  it("returns no candidate when the TTML is unavailable", async () => {
    vi.stubGlobal("fetch", lrcRedStub(null));

    const [result] = await lookupExtraLyrics("Creep", "Radiohead", 238_640, "ytmusic:abc", {
      lrcRedUserAgent: "test-agent",
    });

    expect(result.candidate).toBeNull();
  });
});

describe("Muzo Data provider", () => {
  const muzoBody = {
    id: "dQw4w9WgXcQ",
    videoId: "dQw4w9WgXcQ",
    name: "Never Gonna Give You Up",
    artist: "Rick Astley",
    provider: "muzo-sync",
    synced: true,
    hasWordSync: true,
    lines: [
      {
        atMs: 18893,
        durationMs: 1445,
        text: "We'renostrangerstolove",
        syllables: [
          { atMs: 18893, durationMs: 362, text: "We're" },
          { atMs: 19255, durationMs: 283, text: "no" },
          { atMs: 19538, durationMs: 533, text: "strangers" },
          { atMs: 20071, durationMs: 267, text: "to" },
          { atMs: 20338, durationMs: 1000, text: "love" },
        ],
      },
    ],
    plain: "We'renostrangerstolove",
  };

  function muzoStub(body: unknown) {
    return vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("data.kouzu.in/api/v1/lyrics")) {
        return jsonResponse(body);
      }
      return new Response("", { status: 404 });
    });
  }

  it("converts word syncs to richsync with space separators", async () => {
    vi.stubGlobal("fetch", muzoStub(muzoBody));

    const results = await lookupExtraLyrics("Never Gonna Give You Up", "Rick Astley", 213_000, "ytmusic:dQw4w9WgXcQ", {
      muzoApiKey: "test-key",
    });
    const result = results.find((r) => r.provider === "muzo");

    expect(result?.candidate).not.toBeNull();
    expect(result?.candidate?.lyrics.format).toBe("richsync");
    expect(result?.candidate?.syncLevel).toBe("word_level");
    const lines = JSON.parse(result?.candidate?.lyrics.content ?? "[]");
    expect(lines[0].ts).toBeCloseTo(18.893);
    expect(lines[0].l[0]).toEqual({ c: "We're", o: 18.893 });
    // Space tokens keep words readable (the API strips them from line text).
    expect(lines[0].l[1].c).toBe(" ");
    expect(lines[0].l.at(-1).c).toBe("love");
    expect(result?.candidate?.attribution?.provider).toBe("Muzo Data");
  });

  it("rejects line-level answers that would lose their spaces", async () => {
    vi.stubGlobal("fetch", muzoStub({ ...muzoBody, hasWordSync: false }));

    const results = await lookupExtraLyrics("Never Gonna Give You Up", "Rick Astley", 213_000, "ytmusic:dQw4w9WgXcQ", {
      muzoApiKey: "test-key",
    });
    expect(results.find((r) => r.provider === "muzo")?.candidate).toBeNull();
  });

  it("skips non-YouTube track ids", async () => {
    const urls: string[] = [];
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
      urls.push(String(input));
      return new Response("", { status: 404 });
    }));

    const results = await lookupExtraLyrics("Song", "Artist", 200_000, "sc:somecloud", {
      muzoApiKey: "test-key",
    });
    expect(results.find((r) => r.provider === "muzo")?.candidate).toBeNull();
    expect(urls.some((u) => u.includes("data.kouzu.in"))).toBe(false);
  });
});

describe("lrclib lyricsfile (word-level)", () => {
  // mirrors the real LRCLIB lyricsfile shape: quoted strings, list entries
  // inline `- key: value`, and a nested words list per line
  const sample = [
    'version: "1.0"',
    "metadata:",
    '  title: "Blinding Lights"',
    '  artist: "The Weeknd"',
    "  duration_ms: 200040",
    "lines:",
    '- text: "I been tryna call "',
    "  start_ms: 27395",
    "  end_ms: 28960",
    "  words:",
    '  - text: "I "',
    "    start_ms: 27395",
    "    end_ms: 27549",
    '  - text: "been "',
    "    start_ms: 27549",
    "    end_ms: 27740",
    '  - text: "tryna "',
    "    start_ms: 27740",
    "    end_ms: 28077",
    '- text: "Call out my name"',
    "  start_ms: 30100",
    "  end_ms: 33400",
    "  words:",
    '  - text: "Call "',
    "    start_ms: 30100",
    "    end_ms: 31400",
    '  - text: "out "',
    "    start_ms: 31400",
    "    end_ms: 32100",
    '  - text: "my "',
    "    start_ms: 32100",
    "    end_ms: 32700",
    '  - text: "name" ',
    "    start_ms: 32700",
    "    end_ms: 33400",
    "- text: \"\"",
    "  start_ms: 33400",
    "  end_ms: 36000",
    "- text: \"City hot sun, believin' now \"",
    "  start_ms: 36000",
    "  end_ms: 41200",
  ].join("\n");

  it("parses the LRCLIB word-timing document", () => {
    const parsed = parseLrclibLyricsfile(sample);
    expect(parsed).not.toBeNull();
    expect(parsed!.lines.length).toBe(4);
    const first = parsed!.lines[0];
    expect(first.startMs).toBe(27395);
    expect(first.words.length).toBe(3);
    expect(first.words[0].startMs).toBeLessThanOrEqual(first.words[1].startMs);
  });

  it("converts to richsync the player consumes", () => {
    const richsync = lrclibRichsyncFromLyricsfile(sample);
    expect(richsync).not.toBeNull();
    const lines = JSON.parse(richsync!) as {
      ts: number;
      te: number;
      l: { c: string; o?: number }[];
    }[];
    expect(lines.length).toBe(4);
    expect(lines[0].ts).toBeCloseTo(27.395, 3);
    expect(lines[0].te).toBeGreaterThan(lines[0].ts);
    expect(lines[0].l.length).toBe(3);
    // word offsets are absolute seconds aligned with the line start
    expect(lines[0].l[0].o).toBeCloseTo(27.395, 3);
  });

  it("returns null for garbage instead of throwing", () => {
    expect(lrclibRichsyncFromLyricsfile("not: [a: yaml: doc")).toBeNull();
    expect(lrclibRichsyncFromLyricsfile("")).toBeNull();
  });
});

describe("LyricFind provider", () => {
  const matchBody = {
    recordType: 0,
    search: {
      data: {
        tracks: [
          {
            trackId: "LFMUS1234567",
            title: "Never Gonna Give You Up",
            artistName: "Rick Astley",
            duration: 213.5,
            score: 1.0,
            has_lrc: true,
          },
        ],
      },
    },
  };
  const lyricBody = {
    recordType: 1,
    track: {
      trackId: "LFMUS1234567",
      title: "Never Gonna Give You Up",
      artistName: "Rick Astley",
      lyrics: { language: "en", lyrics: "Never gonna give you up\nNever gonna let you down" },
      lrc: {
        lrcVersion: 1,
        lyrics: [
          { lrcTimestamp: "[00:12.00]", line: "Never gonna give you up" },
          { lrcTimestamp: "[00:16.50]", line: "Never gonna let you down" },
          { lrcTimestamp: "[00:21.00]", line: "Never gonna run around" },
          { lrcTimestamp: "[00:25.00]", line: "and desert you" },
        ],
      },
    },
  };

  function lyricFindStub() {
    return vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("catalog/3/match")) return jsonResponse(matchBody);
      if (url.includes("catalog/3/lyric")) return jsonResponse(lyricBody);
      return new Response("", { status: 404 });
    });
  }

  it("is not requested without an API key", async () => {
    const fetchImpl = lyricFindStub();
    vi.stubGlobal("fetch", fetchImpl);

    const results = await lookupExtraLyrics(
      "Never Gonna Give You Up",
      "Rick Astley",
      213_500,
      "dQw4w9WgXcQ",
    );

    expect(results.find((result) => result.provider === "lyricfind")).toBeUndefined();
    expect(fetchImpl.mock.calls.some(([input]) => String(input).includes("api.lyricfind.com"))).toBe(false);
  });

  it("prefers the LRC sync and forwards the client IP for metering", async () => {
    const fetchImpl = lyricFindStub();
    vi.stubGlobal("fetch", fetchImpl);

    const results = await lookupExtraLyrics(
      "Never Gonna Give You Up",
      "Rick Astley",
      213_500,
      "dQw4w9WgXcQ",
      { lyricFindKey: "lf_test", lyricFindUserIp: "203.0.113.9" },
    );
    const lyricfind = results.find((result) => result.provider === "lyricfind");

    expect(lyricfind?.candidate).toMatchObject({
      provider: "lyricfind",
      syncLevel: "line_level",
      contentKind: "line_synced",
      matchedTrack: { title: "Never Gonna Give You Up", artists: ["Rick Astley"] },
    });
    expect(lyricfind?.candidate?.lyrics.content.split("\n")[0]).toBe("[00:12.00]Never gonna give you up");
    expect(lyricfind?.candidate?.quality.source).toBeGreaterThanOrEqual(8);
    const displayCall = fetchImpl.mock.calls.find(([input]) => String(input).includes("catalog/3/lyric"));
    expect(String(displayCall?.[0])).toContain("userip=203.0.113.9");
    expect(String(displayCall?.[0])).toContain("trackid=LFMUS1234567");
  });

  it("falls back to plain lyrics when the track has no LRC", async () => {
    vi.stubGlobal(
      "fetch",
      lyricFindStub(),
    );
    const plainOnly = JSON.parse(JSON.stringify(lyricBody)) as typeof lyricBody;
    delete (plainOnly.track as Record<string, unknown>).lrc;

    const original = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("catalog/3/match")) return jsonResponse(matchBody);
      if (url.includes("catalog/3/lyric")) return jsonResponse(plainOnly);
      return new Response("", { status: 404 });
    });
    vi.stubGlobal("fetch", original);

    const results = await lookupExtraLyrics(
      "Never Gonna Give You Up",
      "Rick Astley",
      213_500,
      "dQw4w9WgXcQ",
      { lyricFindKey: "lf_test" },
    );
    const lyricfind = results.find((result) => result.provider === "lyricfind");

    expect(lyricfind?.candidate).toMatchObject({
      provider: "lyricfind",
      syncLevel: "plain",
      contentKind: "plain",
    });
    expect(lyricfind?.candidate?.lyrics.content).toContain("Never gonna let you down");
  });

  it("returns no candidate when the catalog errors", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => jsonResponse({ error: { code: 101, description: "No results found" } })),
    );

    const results = await lookupExtraLyrics(
      "Never Gonna Give You Up",
      "Rick Astley",
      213_500,
      "dQw4w9WgXcQ",
      { lyricFindKey: "lf_test" },
    );

    expect(results.find((result) => result.provider === "lyricfind")?.candidate).toBeNull();
  });
});
