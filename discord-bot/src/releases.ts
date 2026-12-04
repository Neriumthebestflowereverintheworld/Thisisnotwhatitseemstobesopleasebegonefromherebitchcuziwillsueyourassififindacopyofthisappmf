/**
 * Release data + embed builders for the three channels.
 */

import type { DiscordEmbed } from "./discord";

export interface ReleaseAssets {
  windows?: { url: string; sha256?: string; size?: number };
  macos?: { url: string; sha256?: string; size?: number };
  macos_arm64?: { url: string; sha256?: string; size?: number };
  linux?: { url: string; sha256?: string; size?: number };
  android?: { url: string; sha256?: string; size?: number };
  ios?: { url: string; sha256?: string; size?: number };
  appimage?: { url: string; sha256?: string; size?: number };
  deb?: { url: string; sha256?: string; size?: number };
}

export interface LatestRelease {
  version: string;
  pub_date?: string;
  notes?: string;
  assets: ReleaseAssets;
}

export const ACCENT = 0x8b1a1a; // Neritium red

export async function fetchLatestRelease(url: string): Promise<LatestRelease> {
  const res = await fetch(url, { headers: { accept: "application/json" } });
  if (!res.ok) throw new Error(`latest.json ${res.status}`);
  return (await res.json()) as LatestRelease;
}

/** Release notes body from the public releases repo (falls back to latest.json). */
export async function fetchReleaseNotes(
  releasesApi: string,
  version: string,
  fallback?: string,
): Promise<string> {
  const notes = fallback?.trim() ? fallback : "";
  try {
    const res = await fetch(`${releasesApi}/tags/v${version}`, {
      headers: { accept: "application/vnd.github+json" },
    });
    if (!res.ok) return notes;
    const body = (await res.json()) as { body?: string };
    const text = body.body?.trim();
    if (text) return text.slice(0, 3900);
  } catch {
    // GitHub API hiccups must never block the changelog post.
  }
  return notes || "_No changelog notes in this release._";
}

const PLATFORM_LABELS: [string, string][] = [
  ["windows-x64", "🪟 Windows"],
  ["macos-x64", "🍎 macOS (Intel)"],
  ["macos-arm64", "🍎 macOS (Apple Silicon)"],
  ["android", "🤖 Android"],
  ["ios", "📱 iOS (unsigned)"],
  ["linux-x64", "🐧 Linux (AppImage)"],
  ["linux-x64-deb", "🐧 Linux (.deb)"],
];

function sizeLabel(bytes?: number): string {
  if (!bytes || bytes <= 0) return "";
  return ` — ${(bytes / 1024 / 1024).toFixed(0)} MB`;
}

/** One embed listing every asset the manifest carries. */
export function downloadsEmbed(release: LatestRelease): DiscordEmbed {
  const assets = release.assets as unknown as Record<string, { url: string; size?: number } | undefined>;
  const fields: DiscordEmbed["fields"] = [];
  for (const [key, label] of PLATFORM_LABELS) {
    const asset = assets?.[key];
    if (!asset?.url || !isOfficialUrl(asset.url)) continue;
    const name = asset.url.split("/").pop() ?? key;
    fields.push({
      name: label,
      value: `[${name}](${asset.url})${sizeLabel(asset.size)}`,
      inline: true,
    });
  }
  if (fields.length === 0) {
    fields.push({ name: "No assets yet", value: "This release has no downloadable files.", inline: false });
  }
  return {
    title: `Neritium ${release.version} — downloads`,
    description:
      "Pick your platform. Windows builds are self-signed (SmartScreen may warn on first run).",
    color: ACCENT,
    fields,
    footer: { text: "Neritium releases" },
    timestamp: release.pub_date,
  };
}


/**
 * URL allowlist: user-facing bot messages only ever link the official
 * release repository and first-party domains. Assets hosted elsewhere are
 * dropped rather than linked.
 */
export function isOfficialUrl(url: string): boolean {
  try {
    const u = new URL(url);
    if (u.hostname === "github.com" && u.pathname.startsWith("/Neritium/")) return true;
    if (u.hostname === "raw.githubusercontent.com" && u.pathname.startsWith("/Neritium/")) return true;
    if (u.hostname.endsWith("tryliner.fun")) return true;
    if (u.hostname.endsWith("neritium.xyz")) return true;
    return false;
  } catch {
    return false;
  }
}

/** Strips markdown links and bare URLs that do not point at official surfaces. */
export function scrubNotes(text: string): string {
  return text
    .replace(/\[([^\]]*)\]\(([^)]+)\)/g, (match, label: string, url: string) =>
      isOfficialUrl(url) ? match : label)
    .replace(/<?https?:\/\/[^\s)>]+>?/g, (match) =>
      isOfficialUrl(match.replace(/^<|>$/g, "")) ? match : "");
}

export async function changelogEmbed(
  release: LatestRelease,
  releasesApi: string,
): Promise<DiscordEmbed> {
  const notes = scrubNotes(
    await fetchReleaseNotes(releasesApi, release.version, release.notes),
  );
  return {
    title: `What's new in Neritium ${release.version}`,
    description: notes.slice(0, 4000),
    color: ACCENT,
    timestamp: release.pub_date,
    footer: { text: `Published ${release.pub_date ?? "recently"}` },
  };
}

export interface HealthSnapshot {
  ok: boolean;
  latencyMs: number;
}

export interface SiteSnapshot {
  name: string;
  url: string;
  ok: boolean;
  latencyMs: number;
}

/** Neritium web surfaces: any HTTP answer means the host is reachable. */
const WEBSITE_CHECKS: { name: string; url: string }[] = [
  { name: "Website", url: "https://www.neritium.xyz" },
  { name: "Upstream API", url: "https://api.tryliner.fun" },
  { name: "Covers", url: "https://covers.tryliner.fun" },
  { name: "Share links", url: "https://link.tryliner.fun" },
  { name: "OTA updates", url: "https://updates.tryliner.fun/updates/manifest.json" },
];

export async function checkWebsites(): Promise<SiteSnapshot[]> {
  return Promise.all(
    WEBSITE_CHECKS.map(async (site) => {
      const started = Date.now();
      try {
        await fetch(site.url, {
          headers: { accept: "application/json" },
          signal: AbortSignal.timeout(8_000),
        });
        return { ...site, ok: true, latencyMs: Date.now() - started };
      } catch {
        return { ...site, ok: false, latencyMs: Date.now() - started };
      }
    }),
  );
}

export async function checkApiHealth(apiBase: string): Promise<HealthSnapshot> {
  const started = Date.now();
  try {
    const res = await fetch(`${apiBase}/health`, {
      headers: { accept: "application/json" },
      signal: AbortSignal.timeout(8_000),
    });
    return { ok: res.ok, latencyMs: Date.now() - started };
  } catch {
    return { ok: false, latencyMs: Date.now() - started };
  }
}

export function statusEmbed(
  release: LatestRelease,
  health: HealthSnapshot,
  sites: SiteSnapshot[] = [],
): DiscordEmbed {
  const published = release.pub_date
    ? new Date(release.pub_date).getTime()
    : Date.now();
  const ageDays = Math.max(
    0,
    Math.round((Date.now() - published) / 86_400_000),
  );
  const assetCount = Object.values(release.assets ?? {}).filter(Boolean).length;
  return {
    title: "Neritium status",
    color: health.ok ? 0x2e7d32 : ACCENT,
    fields: [
      {
        name: "Latest release",
        value: `**${release.version}** (${ageDays}d ago) · ${assetCount} platform assets`,
        inline: false,
      },
      {
        name: "Neritium API",
        value: health.ok
          ? `Operational — ${health.latencyMs}ms`
          : "Not responding",
        inline: false,
      },
      {
        name: "Websites",
        value: sites.length
          ? sites
              .map((s) => `${s.ok ? "\u2705" : "\u274c"} ${s.name} — ${s.latencyMs}ms`)
              .join("\n")
          : "No web checks configured",
        inline: false,
      },
      {
        name: "Downloads",
        value: "Get the newest build from the downloads channel or `/downloads`.",
        inline: false,
      },
    ],
    footer: { text: "Auto-refreshed every minute" },
    timestamp: new Date().toISOString(),
  };
}
