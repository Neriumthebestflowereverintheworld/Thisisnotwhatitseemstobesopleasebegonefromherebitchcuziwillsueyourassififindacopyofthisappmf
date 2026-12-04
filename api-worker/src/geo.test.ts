import { describe, expect, it } from "vitest";
import { evaluateAccess, accessControlDisabled, BLOCKED_COUNTRIES, VPN_ASNS } from "./geo";

describe("evaluateAccess", () => {
  it("allows requests without cf info (dev, tests)", () => {
    expect(evaluateAccess(undefined)).toMatchObject({ allowed: true });
    expect(evaluateAccess({})).toMatchObject({ allowed: true });
  });

  it("blocks Russia", () => {
    expect(evaluateAccess({ country: "RU" })).toMatchObject({
      allowed: false,
      reason: "region_blocked",
    });
    expect(evaluateAccess({ country: "ru" })).toMatchObject({
      allowed: false,
      reason: "region_blocked",
    });
  });

  it("blocks Belarus too", () => {
    expect(evaluateAccess({ country: "BY" })).toMatchObject({
      allowed: false,
      reason: "region_blocked",
    });
  });

  it("blocks commercial VPN exit networks by ASN", () => {
    for (const asn of [9009, 14061, 16509]) {
      expect(evaluateAccess({ country: "US", asn })).toMatchObject({
        allowed: false,
        reason: "vpn_blocked",
      });
    }
  });

  it("allows residential-looking connections", () => {
    expect(evaluateAccess({ country: "US", asn: 7018 })).toMatchObject({ allowed: true });
    expect(evaluateAccess({ country: "DE", asn: 3320 })).toMatchObject({ allowed: true });
  });

  it("region block wins before the vpn check", () => {
    const decision = evaluateAccess({ country: "RU", asn: 14061 });
    expect(decision.reason).toBe("region_blocked");
  });

  it("keeps the lists sane", () => {
    expect(BLOCKED_COUNTRIES.has("RU")).toBe(true);
    for (const asn of VPN_ASNS) expect(Number.isInteger(asn)).toBe(true);
  });
});

describe("accessControlDisabled", () => {
  it("honors the kill switch", () => {
    expect(accessControlDisabled({})).toBe(false);
    expect(accessControlDisabled({ GEO_BLOCK_DISABLED: "1" })).toBe(true);
    expect(accessControlDisabled({ GEO_BLOCK_DISABLED: "true" })).toBe(true);
    expect(accessControlDisabled({ GEO_BLOCK_DISABLED: "0" })).toBe(false);
  });
});
