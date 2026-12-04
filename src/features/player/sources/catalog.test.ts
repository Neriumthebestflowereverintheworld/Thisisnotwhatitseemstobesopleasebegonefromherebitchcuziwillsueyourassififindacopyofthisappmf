import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  __resetAddonStoreForTests,
  useAddonStore,
} from "@/features/addons/store/addonStore";
import type { AddonSource } from "@/features/addons/types";
import { listPlaybackSourceOptions } from "./catalog";

const addonSource: AddonSource = {
  id: "a1",
  url: "https://addon.example",
  name: "My Lossless Library",
  enabled: true,
  priority: 10,
  version: "1",
  addedAt: Date.now(),
  lastCheckedAt: 0,
  lastStatus: "unchecked",
  settings: {},
  settingDefs: [],
};

describe("listPlaybackSourceOptions", () => {
  beforeEach(() => {
    __resetAddonStoreForTests();
  });

  afterEach(() => {
    __resetAddonStoreForTests();
  });

  it("lists auto first, then custom addon names, then native providers", () => {
    useAddonStore.setState({ sources: [addonSource] });

    const options = listPlaybackSourceOptions();

    expect(options[0]).toMatchObject({ id: null, kind: "auto" });
    expect(options[1]).toMatchObject({
      id: "addon:a1",
      name: "My Lossless Library",
      kind: "addon",
    });
    const native = options.filter((option) => option.kind === "native");
    expect(native.length).toBeGreaterThan(0);
    expect(native.map((option) => option.id)).toContain("neritium-auto");
    expect(native.some((option) => option.id === "addon")).toBe(false);
  });

  it("hides disabled addon sources", () => {
    useAddonStore.setState({ sources: [{ ...addonSource, enabled: false }] });

    const options = listPlaybackSourceOptions();

    expect(options.find((option) => option.id === "addon:a1")).toBeUndefined();
  });
});
