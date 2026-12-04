import { useAddonStore, type AddonSource } from "../store/addonStore";

/**
 * Renderer client for in-app plugin authoring (desktop only).
 *
 * A plugin is a user-written script the Electron main process hosts as a local
 * addon endpoint (`http://127.0.0.1:<port>/<id>`). The stored addon source is
 * a perfectly normal addon — search, playback, enable/disable and reorder all
 * work through the existing pipeline.
 */

export interface UserPluginDef {
  id: string;
  name: string;
  version: string;
  description?: string;
  script: string;
  updatedAt: number;
}

export function isPluginAuthoringAvailable(): boolean {
  return typeof window !== "undefined" && typeof window.neritiumElectron?.userPluginsList === "function";
}

export const PLUGIN_TEMPLATE = `// Neritium plugin — search a catalog and hand back playable streams.
// Runs locally; network access via fetch only.
module.exports = {
  // Return { tracks: [...] } — id is whatever /stream will receive.
  async search(query, page) {
    const res = await fetch("https://example.com/api/search?q=" + encodeURIComponent(query));
    const data = await res.json();
    return {
      tracks: (data.items || []).map((item) => ({
        id: item.id,
        title: item.title,
        artist: item.artist,
        album: item.album,
        duration: item.duration,
        artworkURL: item.cover,
      })),
      hasMore: false,
    };
  },

  // Return { url, codec } — the stream the player loads.
  async stream(trackId) {
    const res = await fetch("https://example.com/api/stream/" + encodeURIComponent(trackId));
    const data = await res.json();
    return { url: data.url, codec: data.codec || "mp3" };
  },
};
`;

let cachedBase: string | null = null;

export async function pluginBaseUrl(): Promise<string | null> {
  if (cachedBase) return cachedBase;
  if (!isPluginAuthoringAvailable()) return null;
  try {
    cachedBase = (await window.neritiumElectron!.userPluginsBase!()) || null;
  } catch {
    return null;
  }
  return cachedBase;
}

/** True when the addon source points at the app's own plugin host. */
export function isLocalPluginUrl(url: string, base: string | null): boolean {
  if (!base || !url.startsWith(base)) return false;
  const rest = url.slice(base.length);
  return rest.startsWith("/") && !rest.slice(1).includes("/");
}

export function localPluginIdFromUrl(url: string, base: string | null): string | null {
  if (!isLocalPluginUrl(url, base)) return null;
  return url.slice((base as string).length + 1);
}

/**
 * The plugin host prefers a fixed port, but falls back upward when it is busy.
 * Rebase stored sources that still carry an old port so they keep resolving.
 */
export async function repairLocalPluginSources(): Promise<void> {
  const base = await pluginBaseUrl();
  if (!base) return;
  const stale = useAddonStore
    .getState()
    .sources.filter(
      (source: AddonSource) =>
        !source.url.startsWith(base) &&
        /^http:\/\/(127\.0\.0\.1|localhost):\d+\/[a-z0-9-]+$/.test(source.url),
    );
  for (const source of stale) {
    const id = source.url.replace(/^http:\/\/[^/]+\//, "");
    const plugin = await window.neritiumElectron?.userPluginsGet?.(id);
    if (!plugin) continue;
    useAddonStore.getState().updateSource(source.id, { url: `${base}/${plugin.id}` });
  }
}
