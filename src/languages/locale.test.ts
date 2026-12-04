import { describe, expect, it } from "vitest";
import { getStoredLocale, storeLocale, getBrowserLocale, SUPPORTED_LOCALES } from "./locale";
import { translations } from "./data";

describe("locale", () => {
  it("defaults to en", () => {
    expect(getStoredLocale()).toBe("en");
  });

  it("only ships English", () => {
    expect(SUPPORTED_LOCALES).toEqual(["en"]);
    expect(Object.keys(translations).length).toBe(1);
    expect(Object.keys(translations.en).length).toBeGreaterThan(0);
  });

  it("storeLocale is a no-op that keeps the locale stable", () => {
    storeLocale("en");
    expect(getStoredLocale()).toBe("en");
  });

  it("getBrowserLocale is always en", () => {
    expect(getBrowserLocale()).toBe("en");
  });
});
