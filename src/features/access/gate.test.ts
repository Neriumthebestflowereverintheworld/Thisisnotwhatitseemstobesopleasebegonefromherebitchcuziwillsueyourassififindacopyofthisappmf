import { beforeEach, describe, expect, it, vi } from "vitest";
import { evaluateClientAccess, isServerBlockCode, serverBlockVerdict } from "./gate";
import { noteServerBlock } from "./serverBlock";
import { useAccessStore } from "./store";

describe("evaluateClientAccess", () => {
  it("allows normal setups", () => {
    expect(evaluateClientAccess({ timeZone: "America/New_York", languages: ["en-US"] })).toMatchObject({
      blocked: false,
    });
    expect(evaluateClientAccess({ timeZone: "Europe/Berlin", languages: ["de-DE", "en"] })).toMatchObject({
      blocked: false,
    });
  });

  it("blocks Russian timezones", () => {
    for (const tz of ["Europe/Moscow", "Asia/Vladivostok", "Europe/Samara", "Europe/Simferopol"]) {
      expect(evaluateClientAccess({ timeZone: tz })).toMatchObject({
        blocked: true,
        reason: "region",
        detail: tz,
      });
    }
    expect(evaluateClientAccess({ timeZone: "Europe/Minsk" })).toMatchObject({ blocked: true });
  });

  it("blocks Russian or Belarusian system languages", () => {
    expect(evaluateClientAccess({ languages: ["en-US", "ru-RU"] })).toMatchObject({
      blocked: true,
      detail: "ru-RU",
    });
    expect(evaluateClientAccess({ languages: ["be"] })).toMatchObject({ blocked: true });
  });

  it("blocks Russian or Belarusian OS regions even with an English language", () => {
    expect(evaluateClientAccess({ languages: ["en-RU"] })).toMatchObject({ blocked: true });
    expect(evaluateClientAccess({ languages: ["en-BY"] })).toMatchObject({ blocked: true });
  });

  it("does not treat lookalike language tags as blocked", () => {
    expect(evaluateClientAccess({ languages: ["bes", "ben-IN"] })).toMatchObject({ blocked: false });
    expect(evaluateClientAccess({ languages: ["smn-FI"] })).toMatchObject({ blocked: false });
  });

  it("timezone wins over language", () => {
    const verdict = evaluateClientAccess({ timeZone: "Europe/Moscow", languages: ["en-US"] });
    expect(verdict.blocked).toBe(true);
  });

  it("handles missing signals", () => {
    expect(evaluateClientAccess({})).toMatchObject({ blocked: false });
    expect(evaluateClientAccess({ languages: [] })).toMatchObject({ blocked: false });
  });
});

describe("server block codes", () => {
  it("recognizes the edge block codes", () => {
    expect(isServerBlockCode("region_blocked")).toBe(true);
    expect(isServerBlockCode("vpn_blocked")).toBe(true);
    expect(isServerBlockCode("rate_limited")).toBe(false);
    expect(isServerBlockCode(undefined)).toBe(false);
  });

  it("maps server codes to verdicts", () => {
    expect(serverBlockVerdict("region_blocked")).toMatchObject({ blocked: true, reason: "region" });
    expect(serverBlockVerdict("vpn_blocked")).toMatchObject({ blocked: true, reason: "vpn" });
  });
});

describe("access store", () => {
  beforeEach(() => {
    useAccessStore.setState({ verdict: null });
  });

  it("noteServerBlock flips the gate", () => {
    noteServerBlock("vpn_blocked");
    expect(useAccessStore.getState().verdict).toMatchObject({ blocked: true, reason: "vpn" });
  });

  it("a blocked verdict never clears for the session", () => {
    const { block } = useAccessStore.getState();
    block({ blocked: true, reason: "region" });
    // simulate anything trying to reset state
    vi.resetModules();
    expect(useAccessStore.getState().verdict).toMatchObject({ blocked: true });
  });
});
