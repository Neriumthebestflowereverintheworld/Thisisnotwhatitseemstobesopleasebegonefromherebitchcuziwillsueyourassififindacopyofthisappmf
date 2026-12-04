import React, { act } from "react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createRoot, type Root } from "react-dom/client";
import { AddonsTab } from "./AddonsTab";
import { __resetAddonStoreForTests, useAddonStore } from "../store/addonStore";
import type { AddonSource } from "../types";

const source: AddonSource = {
  id: "source-1",
  url: "https://gateway.example/a/lossless",
  name: "BitChord Multi-Source Lossless Engine (Hi-Res FLAC)",
  version: "1.5.0",
  enabled: true,
  priority: 1,
  settings: { quality: "lossless" },
  addedAt: 0,
  lastCheckedAt: 1,
  lastStatus: "ok",
  lastError: null,
  settingDefs: [
    {
      key: "quality",
      type: "select",
      label: "Audio Quality",
      default: "lossless",
      options: [
        { value: "lossless", label: "Lossless FLAC (16/24-bit)" },
        { value: "high", label: "High Quality (320kbps CD)" },
      ],
    },
  ],
};

let container: HTMLDivElement;
let root: Root;

const text = () => (document.body.textContent ?? "").replace(/\s+/g, " ").trim();

beforeEach(() => {
  __resetAddonStoreForTests();
  useAddonStore.setState({ sources: [source], revision: 1 });
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.parentNode?.removeChild(container);
  __resetAddonStoreForTests();
});

describe("AddonsTab", () => {
  it("lists a source with its version, status and manifest controls", async () => {
    await act(async () => root.render(<AddonsTab />));

    expect(text()).toContain("BitChord Multi-Source Lossless Engine (Hi-Res FLAC)");
    expect(text()).toContain("v1.5.0");
    expect(text()).toContain("· Ok");
    expect(text()).toContain("Audio Quality");
    expect(text()).toContain("Lossless FLAC (16/24-bit)");
  });

  it("persists the selected manifest setting", async () => {
    await act(async () => root.render(<AddonsTab />));

    const select = document.body.querySelector("select")!;
    await act(async () => {
      select.value = "high";
      select.dispatchEvent(new Event("change", { bubbles: true }));
    });

    expect(useAddonStore.getState().sources[0].settings.quality).toBe("high");
  });

  it("deletes the source and clears it from the list", async () => {
    await act(async () => root.render(<AddonsTab />));

    const remove = document.body.querySelector<HTMLButtonElement>(
      'button[aria-label="Delete addon"]',
    )!;
    await act(async () => {
      remove.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
    });

    expect(useAddonStore.getState().sources).toEqual([]);
    expect(text()).toContain("No addon sources yet");
  });
});
