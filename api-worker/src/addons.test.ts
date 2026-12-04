import { describe, expect, it } from "vitest";
import {
  ADDONS_REVISION,
  BUILTIN_ADDONS,
  handleBuiltinAddons,
} from "./addons";
import type { Env } from "./http";

const env: Env = {};

describe("built-in addon catalog", () => {
  it("serves the curated addon list without authentication", async () => {
    const response = handleBuiltinAddons(
      new Request("https://api.example/v1/addons"),
      env,
    );

    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("public, max-age=300");
    expect(response.headers.get("x-addons-revision")).toBe(
      String(ADDONS_REVISION),
    );

    const body = (await response.json()) as {
      revision: number;
      addons: typeof BUILTIN_ADDONS;
    };
    expect(body.revision).toBe(ADDONS_REVISION);
    expect(body.addons.map((addon) => addon.id)).toEqual([
      "default-bitchord",
      "default-tidal",
      "default-bluebit",
    ]);
    expect(body.addons.map((addon) => addon.url)).toEqual([
      "https://bitchord-addon-gateway.shotbyadii.workers.dev/a/lossless",
      "https://api.tidal.com/v1",
      "https://addon.palv.org/76347c3931353135383638363732333335383732307c31373935343337363934c13383eaf88b4e5ef39deec82001d273",
    ]);
    for (const addon of body.addons) {
      expect(addon.url.startsWith("https://")).toBe(true);
      expect(addon.enabled).toBe(true);
      expect(addon.name.length).toBeGreaterThan(0);
      expect(addon.version.length).toBeGreaterThan(0);
    }
  });
});
