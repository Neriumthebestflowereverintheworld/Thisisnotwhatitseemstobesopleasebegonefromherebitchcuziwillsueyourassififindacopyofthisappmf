import { describe, it, expect } from "vitest";
import { flatten, t, formatTemplate, createTranslatorSync, type TranslationDict } from "./translator";
import { SUPPORTED_LOCALES } from "./locale";

const mockDict: TranslationDict = {
  "common.loading": "Loading...",
  "common.signed_in": "Signed in as {user}",
  "player.queue_empty": "Queue is empty",
  "settings.tabs.general": "General",
  "common.added_to_library": "Added {type} to library",
};

describe("flatten", () => {
  it("flattens nested object with prefix", () => {
    const result = flatten({ name: "Neritium", nested: { key: "val" } }, "common");
    expect(result).toEqual({ "common.name": "Neritium", "common.nested.key": "val" });
  });

  it("handles empty objects", () => {
    expect(flatten({}, "test")).toEqual({});
  });

  it("skips non-string values", () => {
    const result = flatten({ str: "hello", num: 42, arr: [1] }, "a");
    expect(result).toEqual({ "a.str": "hello" });
  });

  it("works without prefix", () => {
    expect(flatten({ key: "val" })).toEqual({ key: "val" });
  });

  it("handles deep nesting", () => {
    const result = flatten({ a: { b: { c: "deep" } } }, "x");
    expect(result).toEqual({ "x.a.b.c": "deep" });
  });
});

describe("t", () => {
  it("looks up simple keys", () => {
    expect(t(mockDict, "common.loading")).toBe("Loading...");
  });

  it("returns the key itself when missing", () => {
    expect(t(mockDict, "nonexistent.key")).toBe("nonexistent.key");
  });

  it("interpolates template variables", () => {
    expect(t(mockDict, "common.signed_in", { user: "Alice" })).toBe("Signed in as Alice");
  });

  it("interpolates multiple variables", () => {
    expect(t(mockDict, "common.added_to_library", { type: "playlist" })).toBe("Added playlist to library");
  });

  it("returns key when dict is undefined", () => {
    expect(t(undefined as any, "some.key")).toBe("some.key");
  });
});

describe("formatTemplate", () => {
  it("replaces all {var} placeholders with replaceAll", () => {
    expect(formatTemplate("Hello {name}, welcome {name}!", { name: "World" })).toBe("Hello World, welcome World!");
  });

  it("leaves text unchanged when no placeholders", () => {
    expect(formatTemplate("Plain text", {})).toBe("Plain text");
  });

  it("leaves unmatched placeholders as-is", () => {
    expect(formatTemplate("Hi {name}", { other: "val" })).toBe("Hi {name}");
  });

  it("handles empty template string", () => {
    expect(formatTemplate("", { x: "y" })).toBe("");
  });
});

describe("createTranslatorSync with plurals", () => {
  it("translates and pluralizes correctly in English", () => {
    const tEn = createTranslatorSync("en");
    expect(tEn("common.loading")).not.toBe("common.loading");
    expect(tEn("common.tracks", { count: 1 })).toContain("1");
    expect(tEn("common.tracks", { count: 5 })).toContain("5");
  });

  it("falls back to the key when it is missing in English", () => {
    const tEn = createTranslatorSync("en");
    expect(tEn("common.definitely_missing_key")).toBe("common.definitely_missing_key");
  });

  it("resolves real entries for the important keys", () => {
    const tEn = createTranslatorSync("en");
    expect(tEn("party.connected_accounts")).not.toBe("party.connected_accounts");
    expect(tEn("settings.customization.wallpaper_fullscreen_title")).not.toBe(
      "settings.customization.wallpaper_fullscreen_title",
    );
    expect(tEn("settings.customization.wallpaper_fullscreen_description")).not.toBe(
      "settings.customization.wallpaper_fullscreen_description",
    );
  });
});
