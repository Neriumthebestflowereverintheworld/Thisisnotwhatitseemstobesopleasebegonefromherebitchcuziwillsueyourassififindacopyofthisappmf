import { describe, expect, it } from "vitest";
import type { Track } from "@/shared/types";
import { rankSmartQueue, spreadArtists } from "./smartQueue";

const constantRandom = () => 0.5;

function track(
  id: string,
  artist: string,
  album?: string,
): Track {
  return {
    id,
    title: `Track ${id}`,
    artists: artist,
    album: album ? { id: `album-${album}`, title: album } : undefined,
    durationMs: 180_000,
    coverUrl: "",
    playCount: 0,
  };
}

describe("rankSmartQueue", () => {
  it("keeps the seed artist and album first", () => {
    const seed = track("seed", "A", "One");
    const candidates = [
      track("other", "B"),
      track("sameArtist", "A", "Two"),
      track("sameAlbum", "A", "One"),
    ];

    const ranked = rankSmartQueue(candidates, {
      seed,
      random: constantRandom,
    });

    expect(ranked.map((item) => item.id)).toEqual([
      "sameAlbum",
      "sameArtist",
      "other",
    ]);
  });

  it("pushes a just-skipped artist to the end", () => {
    const seed = track("seed", "A");
    const candidates = [track("skipMe", "B"), track("keep", "C")];

    const ranked = rankSmartQueue(candidates, {
      seed,
      skipped: [track("skipped", "B")],
      random: constantRandom,
    });

    expect(ranked.map((item) => item.id)).toEqual(["keep", "skipMe"]);
  });

  it("demotes artists from the recent history", () => {
    const seed = track("seed", "A");
    const candidates = [track("recent", "B"), track("fresh", "C")];

    const ranked = rankSmartQueue(candidates, {
      seed,
      history: [track("played", "B")],
      random: constantRandom,
    });

    expect(ranked.map((item) => item.id)).toEqual(["fresh", "recent"]);
  });

  it("keeps the most recent skip weighted above older ones", () => {
    const seed = track("seed", "A");
    const candidates = [track("older", "B"), track("newer", "C")];

    const ranked = rankSmartQueue(candidates, {
      seed,
      skipped: [track("skip-old", "B"), track("skip-new", "C")],
      random: constantRandom,
    });

    expect(ranked.map((item) => item.id)).toEqual(["older", "newer"]);
  });

  it("drops duplicate ids and never mutates the input", () => {
    const seed = track("seed", "A");
    const candidates = [track("one", "B"), track("one", "B"), track("two", "B")];
    const snapshot = candidates.map((item) => item.id);

    const ranked = rankSmartQueue(candidates, {
      seed,
      random: constantRandom,
    });

    expect(ranked).toHaveLength(2);
    expect(candidates.map((item) => item.id)).toEqual(snapshot);
  });

  it("handles empty and single-item input", () => {
    expect(rankSmartQueue([])).toEqual([]);
    const only = track("only", "A");
    expect(rankSmartQueue([only], { seed: track("seed", "B") })).toEqual([only]);
  });
});

describe("spreadArtists", () => {
  it("breaks up same-artist clusters without losing tracks", () => {
    const input = [
      track("a1", "A"),
      track("a2", "A"),
      track("a3", "A"),
      track("b1", "B"),
      track("c1", "C"),
      track("a4", "A"),
    ];
    const spread = spreadArtists(input);

    expect(spread).toHaveLength(input.length);
    expect([...spread].sort((a, b) => a.id.localeCompare(b.id)).map((t) => t.id))
      .toEqual([...input].sort((a, b) => a.id.localeCompare(b.id)).map((t) => t.id));

    // no more than one consecutive track per artist (four A's and two others
    // make that the best achievable spacing)
    let longestRun = 1;
    let run = 1;
    for (let i = 1; i < spread.length; i++) {
      run = spread[i].artists === spread[i - 1].artists ? run + 1 : 1;
      longestRun = Math.max(longestRun, run);
    }
    expect(longestRun).toBeLessThanOrEqual(2);
  });

  it("preserves relative order within an artist", () => {
    const input = [track("a1", "A"), track("b1", "B"), track("a2", "A"), track("b2", "B")];
    const spread = spreadArtists(input);
    expect(spread.map((t) => t.id).indexOf("a1"))
      .toBeLessThan(spread.map((t) => t.id).indexOf("a2"));
    expect(spread.map((t) => t.id).indexOf("b1"))
      .toBeLessThan(spread.map((t) => t.id).indexOf("b2"));
  });

  it("passes through small inputs unchanged", () => {
    const one = [track("x", "A")];
    expect(spreadArtists(one)).toEqual(one);
  });
});
