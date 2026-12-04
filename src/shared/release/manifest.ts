/**
 * Release manifest (`latest.json`).
 *
 * The public releases repository publishes this file next to the build
 * artifacts: the app reads it to decide whether an update exists and to get a
 * download URL with the checksum it must match, and the website reads it to
 * link straight at the asset. There is no token anywhere in that path — the
 * repository is public and the manifest is the contract.
 *
 * Schema (see RELEASES.md):
 *
 * {
 *   "version": "0.9.1",
 *   "pub_date": "2026-11-19T10:00:00.000Z",
 *   "notes": "…markdown…",
 *   "assets": {
 *     "windows-x64": { "url": "https://github.com/…/Neritium-Setup-0.9.1.exe",
 *                      "sha256": "9f2c…", "size": 153570163 },
 *     "macos-arm64": { … }, "macos-x64": { … },
 *     "linux-x64": { … }, "android": { … }, "ios": { … }
 *   }
 * }
 */

export interface ReleaseAsset {
  /** Absolute https URL of the artifact. */
  url: string;
  /** Lowercase hex SHA-256 of the artifact bytes. */
  sha256: string;
  /** Bytes, when the publisher knows them; used for download progress only. */
  size?: number;
}

export interface ReleaseManifest {
  version: string;
  pubDate: string | null;
  notes: string;
  assets: Record<string, ReleaseAsset>;
}

export type ReleasePlatform = "windows" | "macos" | "linux" | "android" | "ios";

const SHA256_HEX = /^[0-9a-f]{64}$/;
const VERSION = /^\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?$/;

function trimmed(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

function parseAsset(raw: unknown): ReleaseAsset | null {
  if (!raw || typeof raw !== "object") return null;
  const record = raw as Record<string, unknown>;
  const url = trimmed(record.url);
  const sha256 = trimmed(record.sha256).toLowerCase();
  if (!/^https:\/\//i.test(url)) return null;
  if (!SHA256_HEX.test(sha256)) return null;
  const size = Number(record.size);
  return {
    url,
    sha256,
    ...(Number.isFinite(size) && size > 0 ? { size: Math.round(size) } : {}),
  };
}

/**
 * Parses a manifest body. Returns null for anything that cannot be acted on:
 * a version that is not semver, or an asset without an https URL and a
 * SHA-256, is worse than no update at all.
 */
export function parseReleaseManifest(body: unknown): ReleaseManifest | null {
  if (!body || typeof body !== "object") return null;
  const record = body as Record<string, unknown>;
  const version = trimmed(record.version).replace(/^v/i, "");
  if (!VERSION.test(version)) return null;

  const rawAssets = record.assets;
  if (!rawAssets || typeof rawAssets !== "object") return null;
  const assets: Record<string, ReleaseAsset> = {};
  for (const [key, value] of Object.entries(rawAssets as Record<string, unknown>)) {
    const asset = parseAsset(value);
    if (asset) assets[key] = asset;
  }
  if (Object.keys(assets).length === 0) return null;

  return {
    version,
    pubDate: trimmed(record.pub_date) || trimmed(record.pubDate) || null,
    notes: trimmed(record.notes),
    assets,
  };
}

/** `0.9.10` is newer than `0.9.9`; a prerelease sorts before its release. */
export function compareVersions(left: string, right: string): number {
  const split = (value: string) => {
    const [core, ...rest] = value.trim().replace(/^v/i, "").split("-");
    const numbers = core.split(".").map((part) => Number.parseInt(part, 10) || 0);
    return { numbers, prerelease: rest.join("-") };
  };
  const a = split(left);
  const b = split(right);
  for (let i = 0; i < Math.max(a.numbers.length, b.numbers.length); i += 1) {
    const diff = (a.numbers[i] ?? 0) - (b.numbers[i] ?? 0);
    if (diff !== 0) return diff > 0 ? 1 : -1;
  }
  if (!a.prerelease && b.prerelease) return 1;
  if (a.prerelease && !b.prerelease) return -1;
  if (a.prerelease === b.prerelease) return 0;
  return a.prerelease > b.prerelease ? 1 : -1;
}

export function isNewerVersion(candidate: string, current: string): boolean {
  return compareVersions(candidate, current) > 0;
}

/**
 * Manifest key for this client. macOS is split by architecture because the
 * two builds are separate artifacts; everything else is one build per
 * platform.
 */
export function releaseAssetKey(
  platform: NodeJS.Platform,
  arch: string,
): string {
  // Windows only publishes x64, and Windows on ARM runs those binaries under
  // emulation. AppImages are architecture-specific, so Linux keeps the arch.
  if (platform === "win32") return "windows-x64";
  if (platform === "darwin") return arch === "arm64" ? "macos-arm64" : "macos-x64";
  if (platform === "linux") return `linux-${arch}`;
  return `${platform}-${arch}`;
}

/**
 * Asset for this client. Falls back only to a platform-wide key (`android`,
 * `ios`), never to another architecture: handing an x64 AppImage to an arm64
 * host fails at exec time instead of at download time.
 */
export function selectReleaseAsset(
  manifest: ReleaseManifest,
  platform: NodeJS.Platform,
  arch: string,
): ReleaseAsset | null {
  const byArch = manifest.assets[releaseAssetKey(platform, arch)];
  if (byArch) return byArch;
  const family = platform === "win32" ? "windows" : platform;
  return manifest.assets[family] ?? null;
}
