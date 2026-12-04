import { beforeEach, describe, expect, it } from "vitest";
import { addonSourceFromManifest } from "../lib/addonClient";
import { clearAllAddonCaches } from "../lib/addonCache";
import {
  __resetAddonStoreForTests,
  getEnabledAddons,
  useAddonStore,
} from "../store/addonStore";
import type { AddonManifest } from "../types";

const manifest: AddonManifest = {
  id: "com.example.addon",
  name: "Example",
  version: "1.0.0",
  resources: ["search", "stream"],
};

function make(id: string, priority = 0) {
  return {
    ...addonSourceFromManifest(`https://${id}.example/a/lossless`, manifest, id),
    priority,
  };
}

beforeEach(() => {
  clearAllAddonCaches();
  __resetAddonStoreForTests();
});

describe("addon store", () => {
  it("assigns increasing priority and keeps enabled sources sorted", () => {
    const store = useAddonStore.getState();
    store.addSource(make("one"));
    store.addSource(make("two"));

    const sources = useAddonStore.getState().sources;
    expect(sources.find((item) => item.id === "two")?.priority).toBeGreaterThan(
      sources.find((item) => item.id === "one")!.priority,
    );
    expect(getEnabledAddons().map((item) => item.id)).toEqual(["two", "one"]);
  });

  it("reorders priorities and removes the source from search", () => {
    const store = useAddonStore.getState();
    store.addSource(make("one"));
    store.addSource(make("two"));

    useAddonStore.getState().setOrder(["one", "two"]);
    expect(getEnabledAddons().map((item) => item.id)).toEqual(["one", "two"]);

    useAddonStore.getState().setEnabled("one", false);
    expect(getEnabledAddons().map((item) => item.id)).toEqual(["two"]);

    useAddonStore.getState().removeSource("two");
    expect(getEnabledAddons()).toEqual([]);
  });

  it("persists selected manifest settings and bumps the revision", () => {
    const store = useAddonStore.getState();
    store.addSource(make("one"));
    const before = useAddonStore.getState().revision;

    useAddonStore.getState().setSetting("one", "quality", "high");

    const source = useAddonStore.getState().sources[0];
    expect(source.settings.quality).toBe("high");
    expect(useAddonStore.getState().revision).toBeGreaterThan(before);
  });
});
