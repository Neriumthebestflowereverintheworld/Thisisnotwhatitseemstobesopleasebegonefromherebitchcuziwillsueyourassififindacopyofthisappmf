import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Track } from "@/shared/types";

const mocks = vi.hoisted(() => ({
  listSavedCollections: vi.fn(),
  loadArtistPage: vi.fn(),
}));

vi.mock("@/shared/api", () => ({
  api: { listSavedCollections: mocks.listSavedCollections },
  mediaUrl: (url: string) => url,
  toMaxQualityAvatarUrl: (url: string) => url,
}));

vi.mock("@/features/artist/services/loadArtistPage", () => ({
  loadArtistPage: mocks.loadArtistPage,
}));

import {
  ARTIST_MIX_ID,
  buildArtistMix,
  invalidateArtistMix,
  isArtistMixId,
} from "./artistMix";

function track(id: string, title = id): Track {
  return {
    id,
    title,
    artists: "Artist",
    durationMs: 200_000,
    coverUrl: "",
    playCount: 0,
  };
}

/** `ArtistPageData` only needs the track lists this module reads. */
function page(tracks: Track[]) {
  return {
    title: "Artist",
    description: "",
    coverUrl: "",
    verified: false,
    tracks,
    popularSongs: tracks.slice(0, 5),
    albums: [],
    reposts: [],
    singles: [],
  };
}

function savedArtist(id: string, name = id) {
  return { artist: { id, name, cover: { url: `${id}.jpg` } } };
}

describe("artist mix", () => {
  beforeEach(() => {
    invalidateArtistMix();
    mocks.listSavedCollections.mockReset();
    mocks.loadArtistPage.mockReset();
  });

  afterEach(() => {
    vi.clearAllMocks();
  });

  it("is identified by its synthetic id", () => {
    expect(isArtistMixId(ARTIST_MIX_ID)).toBe(true);
    expect(isArtistMixId("shared:0b0e4f7e-0000-4000-8000-000000000000")).toBe(false);
  });

  it("interleaves the saved artists so one artist does not open the queue", async () => {
    mocks.listSavedCollections.mockResolvedValue({
      items: [savedArtist("UC_a", "A"), savedArtist("UC_b", "B")],
    });
    mocks.loadArtistPage.mockImplementation(async (id: string) =>
      id === "UC_a"
        ? page([track("a1"), track("a2"), track("a3")])
        : page([track("b1"), track("b2")]),
    );

    const mix = await buildArtistMix();

    expect(mix.artists.map((artist) => artist.name)).toEqual(["A", "B"]);
    expect(mix.artists[0].imageUrl).toBe("UC_a.jpg");
    expect(mix.tracks.map((track) => track.id)).toEqual(["a1", "b1", "a2", "b2", "a3"]);
  });

  it("takes at most five tracks per artist", async () => {
    mocks.listSavedCollections.mockResolvedValue({ items: [savedArtist("UC_a")] });
    mocks.loadArtistPage.mockResolvedValue(
      page(Array.from({ length: 12 }, (_, index) => track(`a${index}`))),
    );

    const mix = await buildArtistMix();

    expect(mix.tracks).toHaveLength(5);
  });

  it("drops duplicate track ids across artists", async () => {
    mocks.listSavedCollections.mockResolvedValue({
      items: [savedArtist("UC_a"), savedArtist("UC_b")],
    });
    mocks.loadArtistPage.mockResolvedValue(page([track("same"), track("own")]));

    const mix = await buildArtistMix();

    expect(mix.tracks.map((entry) => entry.id)).toEqual(["same", "own"]);
  });

  it("returns an empty mix for an empty library without resolving any artist", async () => {
    mocks.listSavedCollections.mockResolvedValue({ items: [] });

    await expect(buildArtistMix()).resolves.toEqual({ artists: [], tracks: [] });
    expect(mocks.loadArtistPage).not.toHaveBeenCalled();
  });

  it("keeps the mix when one artist cannot be resolved", async () => {
    mocks.listSavedCollections.mockResolvedValue({
      items: [savedArtist("UC_dead"), savedArtist("UC_live")],
    });
    mocks.loadArtistPage.mockImplementation(async (id: string) => {
      if (id === "UC_dead") throw new Error("channel gone");
      return page([track("live-1")]);
    });

    const mix = await buildArtistMix();

    expect(mix.tracks.map((track) => track.id)).toEqual(["live-1"]);
  });

  it("caches the mix for the saved artist set and refreshes when it changes", async () => {
    mocks.listSavedCollections.mockResolvedValue({ items: [savedArtist("UC_a")] });
    mocks.loadArtistPage.mockResolvedValue(page([track("a1")]));

    await buildArtistMix();
    await buildArtistMix();
    expect(mocks.loadArtistPage).toHaveBeenCalledTimes(1);

    mocks.listSavedCollections.mockResolvedValue({
      items: [savedArtist("UC_a"), savedArtist("UC_b")],
    });
    mocks.loadArtistPage.mockResolvedValue(page([track("b1")]));
    await buildArtistMix();
    expect(mocks.loadArtistPage).toHaveBeenCalledTimes(3);

    invalidateArtistMix();
    mocks.listSavedCollections.mockResolvedValue({ items: [savedArtist("UC_a")] });
    await buildArtistMix();
    expect(mocks.loadArtistPage).toHaveBeenCalledTimes(4);
  });

  it("does not cache an empty result, so a transient failure retries", async () => {
    mocks.listSavedCollections.mockResolvedValue({ items: [savedArtist("UC_a")] });
    mocks.loadArtistPage.mockRejectedValueOnce(new Error("timeout"));

    await expect(buildArtistMix()).resolves.toMatchObject({ tracks: [] });

    mocks.loadArtistPage.mockResolvedValue(page([track("a1")]));
    const retry = await buildArtistMix();
    expect(retry.tracks.map((entry) => entry.id)).toEqual(["a1"]);
  });
});
