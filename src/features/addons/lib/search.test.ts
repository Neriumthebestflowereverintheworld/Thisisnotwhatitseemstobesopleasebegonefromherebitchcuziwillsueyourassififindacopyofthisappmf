import { beforeEach, describe, expect, it, vi } from "vitest";
import { addonTracksToSearchItems, mergeAddonTracks, searchAddons } from "./search";
import type { AddonSource, AddonTrack } from "../types";

const mocks = vi.hoisted(() => ({
  searchAddon: vi.fn(),
  getEnabledAddons: vi.fn(),
}));

vi.mock("./addonClient", () => ({ searchAddon: mocks.searchAddon }));
vi.mock("../store/addonStore", () => ({ getEnabledAddons: mocks.getEnabledAddons }));

function source(id: string, priority: number): AddonSource {
  return {
    id,
    url: `https://${id}.example/a/lossless`,
    name: id,
    version: "1.0.0",
    enabled: true,
    priority,
    settings: {},
    addedAt: 0,
    lastCheckedAt: null,
    lastStatus: "ok",
  };
}

function track(addonId: string, trackId: string, title = trackId): AddonTrack {
  return {
    id: `addon:${addonId}:${trackId}`,
    addon: { addonId, addonName: addonId, trackId, codec: "flac", audioQuality: "LOSSLESS" },
    title,
    artists: "Artist",
    coverUrl: "https://img.example/cover.jpg",
    durationMs: 1000,
    playCount: 0,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe("addon search integration", () => {
  it("returns addon results grouped by priority, ahead of native", async () => {
    mocks.getEnabledAddons.mockReturnValue([source("high", 2), source("low", 1)]);
    mocks.searchAddon.mockImplementation(async (addon: AddonSource) =>
      addon.id === "high" ? [track("high", "a")] : [track("low", "b")],
    );

    const addonTracks = await searchAddons("query");
    const native = [{ ...track("native", "c"), addon: undefined }];

    expect(addonTracks.map((item) => item.addon.addonId)).toEqual(["high", "low"]);
    expect(mergeAddonTracks(addonTracks, native).map((item) => item.id)).toEqual([
      "addon:high:a",
      "addon:low:b",
      "addon:native:c",
    ]);
  });

  it("does not let a failed addon break the other results", async () => {
    mocks.getEnabledAddons.mockReturnValue([source("dead", 2), source("live", 1)]);
    mocks.searchAddon.mockImplementation(async (addon: AddonSource) => {
      if (addon.id === "dead") throw new Error("timed out");
      return [track("live", "b")];
    });

    const result = await searchAddons("query");
    expect(result.map((item) => item.addon.addonId)).toEqual(["live"]);
  });

  it("shapes addon tracks as search items with metadata intact", () => {
    const [item] = addonTracksToSearchItems([track("source-1", "mono_a", "Kesariya")]) as unknown as Array<{
      type: string;
      id: string;
      title: string;
      artists: Array<{ name: string }>;
      cover: { url: string };
      addon: { trackId: string };
    }>;
    expect(item.type).toBe("track");
    expect(item.id).toBe("addon:source-1:mono_a");
    expect(item.artists).toEqual([{ id: "", name: "Artist" }]);
    expect(item.cover.url).toBe("https://img.example/cover.jpg");
    expect(item.addon.trackId).toBe("mono_a");
  });
});
