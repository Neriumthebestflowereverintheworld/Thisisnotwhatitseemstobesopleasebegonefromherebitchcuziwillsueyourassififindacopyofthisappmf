#!/usr/bin/env node
// Regenerates the README "Downloads" block from `latest.json`, so the table
// always names the newest published release instead of a version pinned by hand.
//
// The block lives between the `<!-- downloads:start -->` and
// `<!-- downloads:end -->` markers; everything outside them is left alone.
//
// Usage:
//   node scripts/sync-readme-downloads.mjs --manifest latest.json
//   node scripts/sync-readme-downloads.mjs --manifest <path|url> [--readme README.md]
//   node scripts/sync-readme-downloads.mjs --check      # exit 1 when stale
//
// The release pipeline runs this after it writes latest.json, then commits the
// result back to the source repository.

import { readFileSync, writeFileSync } from "node:fs";
import { basename } from "node:path";

const START = "<!-- downloads:start -->";
const END = "<!-- downloads:end -->";
const DEFAULT_MANIFEST =
  "https://raw.githubusercontent.com/Neritium/neritium-releases/main/latest.json";

// The releases repository lives under the Neritium org. Manifests published
// before the rename still carry the previous path, which only resolves through
// a GitHub redirect, so the generated links are normalized to the canonical one.
const CANONICAL_REPO = "Neritium/neritium-releases";
const LEGACY_REPOS = new Set(["koen-luv/neritium-releases"]);

/** Table rows in display order; `key` is the latest.json asset key. */
const ROWS = [
  { key: "windows-x64", platform: "Windows x64", label: "installer" },
  { key: "macos-arm64", platform: "macOS Apple silicon", label: "dmg" },
  { key: "macos-x64", platform: "macOS Intel", label: "dmg" },
  { key: "linux-x64", platform: "Linux x64", label: "AppImage" },
  { key: "linux-x64-deb", platform: "Linux x64", label: "deb" },
  { key: "android", platform: "Android", label: "apk" },
  { key: "ios", platform: "iOS", label: "ipa" },
];

function parseArgs(argv) {
  const args = {};
  for (let i = 0; i < argv.length; i += 1) {
    const flag = argv[i];
    if (!flag.startsWith("--")) continue;
    const value = argv[i + 1];
    if (value && !value.startsWith("--")) {
      args[flag.slice(2)] = value;
      i += 1;
    } else {
      args[flag.slice(2)] = true;
    }
  }
  return args;
}

async function readManifest(source) {
  if (/^https?:\/\//.test(source)) {
    const response = await fetch(source, { cache: "no-store" });
    if (!response.ok) throw new Error(`GET ${source} -> ${response.status}`);
    return response.json();
  }
  return JSON.parse(readFileSync(source, "utf8"));
}

/** Asset URLs look like https://github.com/<repo>/releases/download/<tag>/<file>. */
function parseReleaseUrl(url) {
  const match = /^https:\/\/github\.com\/([^/]+\/[^/]+)\/releases\/download\/([^/]+)\/(.+)$/.exec(url);
  if (!match) return null;
  return { repo: match[1], tag: match[2], file: decodeURIComponent(match[3]) };
}

const canonicalRepo = (repo) => (LEGACY_REPOS.has(repo) ? CANONICAL_REPO : repo);

function renderBlock(manifest, fallbackRepo) {
  const version = String(manifest?.version ?? "").trim().replace(/^v/i, "");
  if (!version) throw new Error("manifest has no version");

  const assets = manifest?.assets ?? {};
  const rows = [];
  let release = null;

  for (const row of ROWS) {
    const asset = assets[row.key];
    const url = typeof asset?.url === "string" ? asset.url.trim() : "";
    if (!url) continue;
    const parsed = parseReleaseUrl(url);
    if (!parsed) throw new Error(`${row.key}: unexpected asset URL ${url}`);
    release ??= parsed;
    const downloadUrl =
      `https://github.com/${canonicalRepo(parsed.repo)}/releases/download/` +
      `${parsed.tag}/${encodeURIComponent(parsed.file)}`;
    rows.push(`| ${row.platform} | \`${parsed.file}\` | [${row.label}](${downloadUrl}) |`);
  }

  if (rows.length === 0) throw new Error("manifest has none of the known asset keys");
  if (!release) throw new Error("could not read the release repository and tag from the asset URLs");

  const repo = canonicalRepo(release.repo || fallbackRepo);
  const tag = release.tag || `v${version}`;
  const repoUrl = `https://github.com/${repo}`;

  return [
    START,
    `Every file below is an asset of [${tag}](${repoUrl}/releases/tag/${tag}), the current published release, and links straight at GitHub. Checksums for all of them are in [\`SHA256SUMS.txt\`](${repoUrl}/releases/download/${tag}/SHA256SUMS.txt). The app updater and the website read [\`latest.json\`](https://raw.githubusercontent.com/${repo}/main/latest.json), which always names the newest files.`,
    "",
    "| Platform | File | Download |",
    "| --- | --- | --- |",
    ...rows,
    "",
    `The iOS build ships unsigned, so it needs your own Apple Developer signing before it installs on a device; [ios/README.md](./ios/README.md) walks through it. The Android build is a plain APK. Older releases and every checksum are on the [releases page](${repoUrl}/releases).`,
    END,
  ].join("\n");
}

const args = parseArgs(process.argv.slice(2));
const readmePath = typeof args.readme === "string" ? args.readme : "README.md";
const manifestSource = typeof args.manifest === "string" ? args.manifest : DEFAULT_MANIFEST;

const manifest = await readManifest(manifestSource);
const generated = renderBlock(manifest, CANONICAL_REPO);

const original = readFileSync(readmePath, "utf8");
const eol = original.includes("\r\n") ? "\r\n" : "\n";
const block = generated.replace(/\n/g, eol);

const pattern = new RegExp(`${START}[\\s\\S]*?${END}`);
if (!pattern.test(original)) {
  console.error(`${readmePath} has no ${START} / ${END} markers; add them around the Downloads block`);
  process.exit(1);
}

const updated = original.replace(pattern, block);

if (args.check) {
  if (updated === original) {
    console.log(`${readmePath} downloads already match ${manifest.version}`);
    process.exit(0);
  }
  console.error(`${readmePath} downloads do not match latest.json (${manifest.version})`);
  process.exit(1);
}

if (updated === original) {
  console.log(`${readmePath} downloads already match ${manifest.version}`);
  process.exit(0);
}

writeFileSync(readmePath, updated, "utf8");
console.log(`${readmePath} downloads updated for ${manifest.version} (${basename(readmePath)})`);
