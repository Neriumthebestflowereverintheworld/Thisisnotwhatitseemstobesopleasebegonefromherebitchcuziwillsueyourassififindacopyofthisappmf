#!/usr/bin/env node
// Builds `latest.json` (and `SHA256SUMS.txt`) from the artifacts a release
// build produced. The manifest is the only thing the app's updater and the
// website read, and it is published to the public releases repository next to
// the artifacts themselves — never into this source repository.
//
// Usage:
//   node scripts/build-latest-json.mjs \
//     --dir release/artifacts \
//     --version 0.9.1 \
//     --repo Neritium/neritium-releases \
//     --notes-file release-notes.md \
//     --out release/latest.json
//
// Asset names are matched by convention so the manifest keys stay stable:
//   Neritium-Setup-<version>.exe          windows-x64
//   Neritium-<version>-arm64.dmg          macos-arm64
//   Neritium-<version>.dmg                macos-x64
//   Neritium-<version>.AppImage           linux-x64
//   Neritium-<version>.deb                linux-x64-deb
//   Neritium-<version>.apk                android
//   Neritium-<version>-unsigned.ipa       ios

import { createHash } from "node:crypto";
import { readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";

const ASSET_PATTERNS = [
  { key: "windows-x64", pattern: /-Setup-[\d.]+.*\.exe$/i },
  { key: "macos-arm64", pattern: /-arm64.*\.dmg$/i },
  { key: "macos-x64", pattern: /^(?!.*-arm64).*\.dmg$/i },
  { key: "linux-x64", pattern: /\.AppImage$/i },
  { key: "linux-x64-deb", pattern: /\.deb$/i },
  { key: "android", pattern: /\.apk$/i },
  { key: "ios", pattern: /\.ipa$/i },
];

function parseArgs(argv) {
  const args = {};
  for (let i = 0; i < argv.length; i += 1) {
    const flag = argv[i];
    if (!flag.startsWith("--")) continue;
    const value = argv[i + 1];
    args[flag.slice(2)] = value && !value.startsWith("--") ? (i += 1, value) : true;
  }
  return args;
}

function sha256(file) {
  return createHash("sha256").update(readFileSync(file)).digest("hex");
}

const args = parseArgs(process.argv.slice(2));
const dir = args.dir;
const releaseJson = args["release-json"];
const version = String(args.version ?? "").replace(/^v/i, "");
const repo = args.repo ?? "Neritium/neritium-releases";
const tag = String(args.tag ?? `v${version}`);
const out = args.out ?? join(dir ?? ".", "latest.json");

if ((!dir && !releaseJson) || !version) {
  console.error("usage: build-latest-json.mjs (--dir <artifacts> | --release-json <file>) --version <x.y.z> [--repo owner/name] [--notes-file f] [--out latest.json]");
  process.exit(2);
}

/** Notes come from the release body when it is the source of truth. */
function releaseNotesFrom(path) {
  const release = JSON.parse(readFileSync(path, "utf8"));
  return typeof release?.body === "string" ? release.body.trim() : "";
}

const notes = args["notes-file"]
  ? readFileSync(args["notes-file"], "utf8").trim()
  : releaseJson
    ? releaseNotesFrom(releaseJson)
    : "";

/**
 * A GitHub release payload already carries what the manifest needs: the asset
 * name, its download URL, size and the server-computed sha256 digest. Uploading
 * per platform and reading the release back avoids staging 150 MB installer
 * bundles as workflow artifacts, which is what ran the account out of storage.
 */
function readReleaseAssets(path) {
  const release = JSON.parse(readFileSync(path, "utf8"));
  const list = Array.isArray(release?.assets) ? release.assets : [];
  return list.map((asset) => {
    const digest = typeof asset.digest === "string" ? asset.digest.toLowerCase() : "";
    if (!digest.startsWith("sha256:")) {
      console.error(`asset ${asset.name} has no sha256 digest; re-upload it instead of publishing an unverifiable manifest`);
      process.exit(1);
    }
    return {
      name: String(asset.name ?? ""),
      url: String(asset.browser_download_url ?? asset.url ?? ""),
      sha256: digest.slice("sha256:".length),
      size: Number(asset.size) || 0,
    };
  });
}

const entries = releaseJson
  ? readReleaseAssets(releaseJson)
  : readdirSync(dir)
      .filter((name) => statSync(join(dir, name)).isFile())
      .sort()
      .map((name) => {
        const file = join(dir, name);
        return {
          name,
          url: `https://github.com/${repo}/releases/download/${tag}/${encodeURIComponent(name)}`,
          sha256: sha256(file),
          size: statSync(file).size,
        };
      });

const files = entries.map((entry) => entry.name);
const assets = {};
const sums = [];
const unmapped = [];

for (const entry of entries) {
  const match = ASSET_PATTERNS.find((pattern) => pattern.pattern.test(entry.name));
  if (!match) {
    unmapped.push(entry.name);
    continue;
  }
  if (assets[match.key]) {
    console.error(`two artifacts map to ${match.key}: ${basename(assets[match.key].url)} and ${entry.name}`);
    process.exit(1);
  }
  assets[match.key] = {
    url: entry.url,
    sha256: entry.sha256,
    ...(entry.size > 0 ? { size: entry.size } : {}),
  };
  sums.push(`${entry.sha256}  ${entry.name}`);
}

if (Object.keys(assets).length === 0) {
  console.error(`no recognizable artifacts in ${dir}: ${files.join(", ") || "(empty)"}`);
  process.exit(1);
}

const manifest = {
  version,
  pub_date: new Date().toISOString(),
  notes,
  assets,
};

writeFileSync(out, `${JSON.stringify(manifest, null, 2)}\n`);
writeFileSync(join(out, "..", "SHA256SUMS.txt"), `${sums.join("\n")}\n`);

console.log(JSON.stringify(manifest, null, 2));
if (unmapped.length > 0) {
  console.log(`ignored ${unmapped.length} unrelated file(s): ${unmapped.join(", ")}`);
}
console.log(`wrote ${out}`);
