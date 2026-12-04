import { beforeEach, describe, expect, it, vi } from "vitest";
import { addonSourceFromManifest } from "./addonClient";
import { clearAllAddonCaches } from "./addonCache";
import { loadBuiltinAddons } from "./builtinSources";
import {
  __resetAddonStoreForTests,
  getEnabledAddons,
  useAddonStore,
} from "../store/addonStore";
import type { AddonCatalogResponse } from "@/shared/contracts";
import type { AddonManifest } from "../types";

const { getAddonCatalog } = vi.hoisted(() => ({ getAddonCatalog: vi.fn() }));

vi.mock("@/shared/api/api", () => ({
  api: { getAddonCatalog },
}));

const manifest: AddonManifest = {
  id: "com.example.addon",
  name: "Example",
  version: "1.0.0",
  resources: ["search", "stream"],
};

const catalog: AddonCatalogResponse = {
  revision: 1,
  addons: [
    {
      id: "default-bitchord",
      url: "https://bitchord-addon-gateway.shotbyadii.workers.dev/a/lossless",
      name: "BitChord Multi-Source Lossless Engine (Hi-Res FLAC)",
      version: "1.5.0",
      enabled: true,
      priority: 200,
      contentType: "music",
      settings: [
        {
          key: "quality",
          type: "select",
          label: "Audio Quality",
          default: "lossless",
          options: [
            { value: "lossless", label: "Lossless FLAC" },
            { value: "high", label: "High Quality" },
          ],
        },
      ],
    },
    {
      id: "default-bluebit",
      url: "https://bluebit.jucepe0929.workers.dev",
      name: "BluBit Station Hi-Fi",
      version: "1.0.3",
      enabled: true,
      priority: 100,
      settings: [
        {
          key: "quality",
          type: "select",
          label: "Audio Quality",
          default: "lossless",
          options: [{ value: "lossless", label: "Lossless / Hi-Res" }],
        },
      ],
    },
  ],
};

function make(id: string) {
  return addonSourceFromManifest(
    `https://${id}.example/a/lossless`,
    manifest,
    id,
  );
}

beforeEach(() => {
  clearAllAddonCaches();
  __resetAddonStoreForTests();
  getAddonCatalog.mockReset();
});

describe("loadBuiltinAddons", () => {
  it("seeds both backend addons in priority order", async () => {
    getAddonCatalog.mockResolvedValue(catalog);

    await loadBuiltinAddons();

    const state = useAddonStore.getState();
    expect(state.sources.map((source) => source.id)).toEqual([
      "default-bitchord",
      "default-bluebit",
    ]);
    expect(state.sources[0].settings.quality).toBe("lossless");
    expect(state.sources[0].settingDefs?.[0].label).toBe("Audio Quality");
    expect(state.builtinRevision).toBe(1);
    expect(getEnabledAddons().map((source) => source.id)).toEqual([
      "default-bitchord",
      "default-bluebit",
    ]);
  });

  it("applies each revision once and does not resurrect a deleted addon", async () => {
    getAddonCatalog.mockResolvedValue(catalog);
    await loadBuiltinAddons();

    useAddonStore.getState().removeSource("default-bluebit");
    await loadBuiltinAddons();

    expect(useAddonStore.getState().sources.map((source) => source.id)).toEqual([
      "default-bitchord",
    ]);
    expect(getAddonCatalog).toHaveBeenCalledTimes(2);
  });

  it("does not resurrect a deleted built-in on a later catalog revision", async () => {
    getAddonCatalog.mockResolvedValue(catalog);
    await loadBuiltinAddons();

    useAddonStore.getState().removeSource("default-bluebit");
    getAddonCatalog.mockResolvedValue({ revision: 2, addons: catalog.addons });
    await loadBuiltinAddons();

    const state = useAddonStore.getState();
    expect(state.sources.map((source) => source.id)).toEqual(["default-bitchord"]);
    expect(state.builtinRevision).toBe(2);
    expect(state.dismissedBuiltinIds).toContain("default-bluebit");
  });

  it("keeps user sources first when appending missing built-ins", async () => {
    useAddonStore.getState().addSource(make("mine"));
    getAddonCatalog.mockResolvedValue(catalog);

    await loadBuiltinAddons();

    const sources = useAddonStore.getState().sources;
    expect(sources.map((source) => source.id)).toEqual([
      "mine",
      "default-bitchord",
      "default-bluebit",
    ]);
    expect(sources[0].priority).toBeGreaterThan(sources[1].priority);
  });

  it("leaves saved sources untouched when the backend is unreachable", async () => {
    useAddonStore.getState().addSource(make("mine"));
    getAddonCatalog.mockRejectedValue(new Error("offline"));

    await loadBuiltinAddons();

    expect(useAddonStore.getState().sources.map((source) => source.id)).toEqual([
      "mine",
    ]);
    expect(useAddonStore.getState().builtinRevision).toBe(0);
  });

  it("resets settings when a built-in moves to a different addon", async () => {
    getAddonCatalog.mockResolvedValue(catalog);
    await loadBuiltinAddons();
    useAddonStore.getState().setSetting("default-bluebit", "quality", "lossless");

    const replacement = {
      ...catalog.addons[1],
      url: "https://addon.palv.org/example-token",
      name: "prodpwh addon",
      version: "1.0.4",
      settings: [
        {
          key: "quality",
          type: "select" as const,
          label: "Audio Quality",
          default: "atmos",
          options: [
            { value: "atmos", label: "Dolby Atmos" },
            { value: "lossless", label: "CD Lossless" },
          ],
        },
      ],
    };
    getAddonCatalog.mockResolvedValue({
      revision: 2,
      addons: [catalog.addons[0], replacement],
    });
    await loadBuiltinAddons();

    const source = useAddonStore
      .getState()
      .sources.find((item) => item.id === "default-bluebit");
    expect(source?.url).toBe("https://addon.palv.org/example-token");
    expect(source?.name).toBe("prodpwh addon");
    expect(source?.settings.quality).toBe("atmos");
    expect(source?.settingDefs?.[0].options?.map((option) => option.value)).toEqual([
      "atmos",
      "lossless",
    ]);
  });

  it("updates built-in metadata on a new revision without losing chosen settings", async () => {
    getAddonCatalog.mockResolvedValue(catalog);
    await loadBuiltinAddons();
    useAddonStore.getState().setSetting("default-bitchord", "quality", "high");

    getAddonCatalog.mockResolvedValue({
      revision: 2,
      addons: [
        {
          ...catalog.addons[0],
          name: "BitChord Multi-Source Lossless Engine",
          version: "2.0.0",
        },
        catalog.addons[1],
      ],
    });
    await loadBuiltinAddons();

    const state = useAddonStore.getState();
    expect(state.builtinRevision).toBe(2);
    expect(state.sources[0].name).toBe("BitChord Multi-Source Lossless Engine");
    expect(state.sources[0].version).toBe("2.0.0");
    expect(state.sources[0].settings.quality).toBe("high");
  });
});
