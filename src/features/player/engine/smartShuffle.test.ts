import { describe, expect, it } from "vitest";
import type { Track } from "@/shared/types";
import { smartShuffleTracks } from "./smartShuffle";

function track(
  id: string,
  artist: string,
  album: string,
  playCount = 0,
): Track {
  return {
    id,
    title: id,
    artists: artist,
    artistList: [{ name: artist }],
    album: { id: album, title: album },
    coverUrl: "",
    durationMs: 180_000,
    playCount,
  };
}

const constantRandom = () => 0.5;

describe("smartShuffleTracks", () => {
  it("keeps every track exactly once and does not mutate the input", () => {
    const input = [
      track("a1", "A", "A1"),
      track("a2", "A", "A1"),
      track("b1", "B", "B1"),
    ];
    const before = [...input];

    const result = smartShuffleTracks(input, { random: constantRandom });

    expect(result).toHaveLength(input.length);
    expect(new Set(result.map((item) => item.id))).toEqual(
      new Set(input.map((item) => item.id)),
    );
    expect(input).toEqual(before);
  });

  it("spreads artists instead of allowing a run of the same artist", () => {
    const tracks = [
      track("a1", "A", "A1"),
      track("a2", "A", "A2"),
      track("a3", "A", "A3"),
      track("b1", "B", "B1"),
      track("b2", "B", "B2"),
      track("c1", "C", "C1"),
    ];

    const result = smartShuffleTracks(tracks, { random: constantRandom });
    const artists = result.map((item) => item.artists);

    for (let i = 1; i < artists.length; i += 1) {
      expect(artists[i]).not.toBe(artists[i - 1]);
    }
  });

  it("spreads albums inside a single-artist queue", () => {
    const tracks = [
      track("x1", "A", "X"),
      track("x2", "A", "X"),
      track("x3", "A", "X"),
      track("y1", "A", "Y"),
      track("y2", "A", "Y"),
      track("z1", "A", "Z"),
    ];

    const result = smartShuffleTracks(tracks, { random: constantRandom });
    const albums = result.map((item) => item.album?.id);

    for (let i = 1; i < albums.length; i += 1) {
      expect(albums[i]).not.toBe(albums[i - 1]);
    }
  });

  it("starts with a different artist than the track that just played", () => {
    const tracks = [
      track("a1", "A", "A1"),
      track("a2", "A", "A2"),
      track("a3", "A", "A3"),
      track("b1", "B", "B1"),
    ];
    const justPlayed = track("played", "A", "A1");

    const result = smartShuffleTracks(tracks, {
      recent: [justPlayed],
      random: constantRandom,
    });

    expect(result[0].artists).toBe("B");
  });

  it("gives rarely played tracks a better chance than favourites", () => {
    const tracks = [
      track("favourite", "A", "A1", 100),
      track("deep-cut", "A", "A2", 0),
    ];

    const result = smartShuffleTracks(tracks, { random: constantRandom });

    expect(result[0].id).toBe("deep-cut");
  });

  it("pushes tracks already played this session behind fresh ones", () => {
    const played = track("played", "A", "A1", 0);
    const fresh = track("fresh", "A", "A2", 0);

    const result = smartShuffleTracks([played, fresh], {
      recent: [played],
      random: constantRandom,
    });

    expect(result[0].id).toBe("fresh");
  });

  it("handles empty and single-track queues", () => {
    const only = track("only", "A", "A1");

    expect(smartShuffleTracks([])).toEqual([]);
    expect(smartShuffleTracks([only])).toEqual([only]);
  });
});
