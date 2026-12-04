import { describe, expect, it } from "vitest";
import {
  compareVersions,
  isNewerVersion,
  parseReleaseManifest,
  releaseAssetKey,
  selectReleaseAsset,
} from "./manifest";

const sha = "a".repeat(64);

const body = {
  version: "0.9.1",
  pub_date: "2026-11-19T10:00:00.000Z",
  notes: "Neritium 0.9.1\n\nFixed radio refills.",
  assets: {
    "windows-x64": {
      url: "https://github.com/Neritium/neritium-releases/releases/download/v0.9.1/Neritium-Setup-0.9.1.exe",
      sha256: sha,
      size: 153570163,
    },
    "linux-x64": {
      url: "https://github.com/Neritium/neritium-releases/releases/download/v0.9.1/Neritium-0.9.1.AppImage",
      sha256: sha.toUpperCase(),
    },
  },
};

describe("parseReleaseManifest", () => {
  it("reads the published schema", () => {
    const manifest = parseReleaseManifest(body);
    expect(manifest).not.toBeNull();
    expect(manifest?.version).toBe("0.9.1");
    expect(manifest?.pubDate).toBe("2026-11-19T10:00:00.000Z");
    expect(manifest?.notes).toContain("radio refills");
    expect(manifest?.assets["windows-x64"]).toEqual({
      url: body.assets["windows-x64"].url,
      sha256: sha,
      size: 153570163,
    });
    // Checksums are compared case-insensitively; normalize on read.
    expect(manifest?.assets["linux-x64"].sha256).toBe(sha);
    expect(manifest?.assets["linux-x64"].size).toBeUndefined();
  });

  it("strips a v prefix from the version", () => {
    expect(parseReleaseManifest({ ...body, version: "v1.2.3" })?.version).toBe("1.2.3");
  });

  it("rejects a manifest it cannot act on", () => {
    expect(parseReleaseManifest(null)).toBeNull();
    expect(parseReleaseManifest({ ...body, version: "latest" })).toBeNull();
    expect(parseReleaseManifest({ ...body, assets: {} })).toBeNull();
    expect(
      parseReleaseManifest({
        ...body,
        assets: { "windows-x64": { url: body.assets["windows-x64"].url, sha256: "nope" } },
      }),
    ).toBeNull();
    expect(
      parseReleaseManifest({
        ...body,
        assets: { "windows-x64": { url: "http://insecure/x.exe", sha256: sha } },
      }),
    ).toBeNull();
  });

  it("drops only the unusable assets", () => {
    const manifest = parseReleaseManifest({
      ...body,
      assets: { ...body.assets, android: { url: "https://example.test/a.apk" } },
    });
    expect(Object.keys(manifest?.assets ?? {})).toEqual(["windows-x64", "linux-x64"]);
  });
});

describe("compareVersions", () => {
  it("orders releases numerically, not lexically", () => {
    expect(compareVersions("0.9.10", "0.9.9")).toBe(1);
    expect(compareVersions("0.9.9", "0.9.10")).toBe(-1);
    expect(compareVersions("1.0.0", "0.99.99")).toBe(1);
    expect(compareVersions("0.9.0", "0.9")).toBe(0);
    expect(compareVersions("v0.9.1", "0.9.1")).toBe(0);
  });

  it("sorts a prerelease before its release", () => {
    expect(isNewerVersion("0.9.1", "0.9.1-beta.1")).toBe(true);
    expect(isNewerVersion("0.9.1-beta.1", "0.9.1")).toBe(false);
    expect(isNewerVersion("0.9.1", "0.9.1")).toBe(false);
    expect(isNewerVersion("0.9.0", "0.9.1")).toBe(false);
  });
});

describe("selectReleaseAsset", () => {
  const manifest = parseReleaseManifest({
    ...body,
    assets: {
      ...body.assets,
      "macos-arm64": { url: "https://example.test/arm64.dmg", sha256: sha },
      "macos-x64": { url: "https://example.test/x64.dmg", sha256: sha },
      android: { url: "https://example.test/app.apk", sha256: sha },
    },
  })!;

  it("maps this client to its manifest key", () => {
    expect(releaseAssetKey("win32", "x64")).toBe("windows-x64");
    expect(releaseAssetKey("darwin", "arm64")).toBe("macos-arm64");
    expect(releaseAssetKey("darwin", "x64")).toBe("macos-x64");
    expect(releaseAssetKey("linux", "x64")).toBe("linux-x64");
  });

  it("picks the asset for the platform and architecture", () => {
    expect(selectReleaseAsset(manifest, "darwin", "arm64")?.url).toBe("https://example.test/arm64.dmg");
    expect(selectReleaseAsset(manifest, "win32", "x64")?.url).toBe(body.assets["windows-x64"].url);
  });

  it("falls back to a platform-wide key", () => {
    expect(selectReleaseAsset(manifest, "android" as NodeJS.Platform, "arm64")?.url).toBe(
      "https://example.test/app.apk",
    );
  });

  it("returns null when the platform is not published", () => {
    expect(selectReleaseAsset(manifest, "linux", "arm64")).toBeNull();
  });
});
