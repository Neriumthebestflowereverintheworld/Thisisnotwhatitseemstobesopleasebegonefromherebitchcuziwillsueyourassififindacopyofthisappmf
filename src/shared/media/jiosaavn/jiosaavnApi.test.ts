import { describe, expect, it } from "vitest";
import { __decodeJioSaavnMediaUrl, __decodeJioSaavnHtml } from "./jiosaavnApi";

const ADELE_HELLO =
  "ID2ieOjCrwfgWvL5sXl4B1ImC5QfbsDyJxroGpLhkAUarD8BDm1wWlr3fDx+WTPB9sqqO5r91R+jFvJthpKITRw7tS9a8Gtq";

describe("jiosaavn API", () => {
  it("decrypts the public web-player media URL", () => {
    expect(__decodeJioSaavnMediaUrl(ADELE_HELLO)).toBe(
      "https://aac.saavncdn.com/126/438785f6f0297492e2976f8504052e3a_96.mp4",
    );
  });

  it("rejects malformed payloads instead of returning a broken URL", () => {
    expect(__decodeJioSaavnMediaUrl("not-base64")).toBeNull();
  });

  it("decodes the HTML entities JioSaavn uses in titles", () => {
    expect(__decodeJioSaavnHtml("Rock &amp; Roll &quot;Live&quot;")).toBe(
      'Rock & Roll "Live"',
    );
  });
});
