// Public release data for the website.
//
// Binaries are not hosted here: the app's build pipeline publishes them to a
// separate public repository together with `latest.json`, and this module only
// reads that manifest. No token is involved — the repository is public, and a
// token in a frontend bundle would be a leak, not a security measure.
//
// Manifest schema (kept in sync with src/shared/release/manifest.ts):
//   { version, pub_date, notes,
//     assets: { "windows-x64" | "macos-arm64" | "macos-x64" | "linux-x64" |
//               "android" | "ios": { url, sha256, size? } } }

export const releasesRepo = "Neritium/neritium-releases";
export const releasesRepoUrl = `https://github.com/${releasesRepo}`;
export const releasesUrl = `${releasesRepoUrl}/releases`;
export const latestReleaseUrl = `${releasesRepoUrl}/releases/latest`;

export const manifestUrl =
  import.meta.env.VITE_RELEASES_MANIFEST_URL ||
  `https://raw.githubusercontent.com/${releasesRepo}/main/latest.json`;

/** Download rows shown on the page; `key` is the manifest asset key. */
export const downloadTargets = [
  { key: "windows-x64", name: "windows", format: "installer (.exe)" },
  { key: "macos-arm64", name: "macos", format: "apple silicon (.dmg)" },
  { key: "macos-x64", name: "macos", format: "intel (.dmg)" },
  { key: "linux-x64", name: "linux", format: "appimage" },
  { key: "linux-x64-deb", name: "linux", format: "debian (.deb)" },
  { key: "android", name: "android", format: "apk" },
  { key: "ios", name: "ios", format: "unsigned ipa" },
];

function parseAsset(raw) {
  if (!raw || typeof raw !== "object") return null;
  const url = typeof raw.url === "string" ? raw.url.trim() : "";
  const sha256 = typeof raw.sha256 === "string" ? raw.sha256.trim() : "";
  if (!url.startsWith("https://") || !/^[0-9a-f]{64}$/i.test(sha256)) return null;
  const size = Number(raw.size);
  return { url, sha256, ...(Number.isFinite(size) && size > 0 ? { size } : {}) };
}

/**
 * Reads the manifest. Returns `{ version, assets }` on success and null when
 * the manifest is unreachable or unusable, so callers can fall back to the
 * releases page instead of rendering broken download links.
 */
export async function loadLatestRelease(signal) {
  try {
    const response = await fetch(`${manifestUrl}?t=${Date.now()}`, {
      cache: "no-store",
      signal: signal ?? AbortSignal.timeout(8000),
    });
    if (!response.ok) return null;
    const body = await response.json();
    const version = typeof body?.version === "string" ? body.version.trim() : "";
    if (!/^\d+\.\d+\.\d+/.test(version)) return null;
    const assets = {};
    for (const [key, value] of Object.entries(body?.assets ?? {})) {
      const asset = parseAsset(value);
      if (asset) assets[key] = asset;
    }
    if (Object.keys(assets).length === 0) return null;
    return { version, assets, notes: typeof body?.notes === "string" ? body.notes : "" };
  } catch {
    return null;
  }
}
