import { api } from "@/shared/api/api";
import type {
  AddonCatalogEntry,
  AddonCatalogSettingDefinition,
} from "@/shared/contracts";
import { log } from "@/shared/utils/logger";
import { clearAddonCache } from "./addonCache";
import { defaultAddonSettings, normalizeAddonBase } from "./addonClient";
import { useAddonStore, type AddonSource } from "../store/addonStore";
import type { AddonSettingDefinition } from "../types";

function isSettingDefinition(value: unknown): value is AddonCatalogSettingDefinition {
  if (!value || typeof value !== "object") return false;
  const record = value as Record<string, unknown>;
  return (
    typeof record.key === "string" &&
    record.key.trim().length > 0 &&
    typeof record.type === "string" &&
    typeof record.label === "string"
  );
}

function settingDefinitions(
  definitions: AddonCatalogEntry["settings"],
): AddonSettingDefinition[] {
  if (!Array.isArray(definitions)) return [];
  return definitions.filter(isSettingDefinition).map((definition) => ({
    key: definition.key,
    type: definition.type,
    label: definition.label,
    default: definition.default,
    options: Array.isArray(definition.options)
      ? definition.options.filter(
          (option) =>
            option &&
            typeof option.value === "string" &&
            typeof option.label === "string",
        )
      : undefined,
  }));
}

function toSource(entry: AddonCatalogEntry): AddonSource | null {
  if (!entry || typeof entry !== "object") return null;
  const id = typeof entry.id === "string" ? entry.id.trim() : "";
  const name = typeof entry.name === "string" ? entry.name.trim() : "";
  const version = typeof entry.version === "string" ? entry.version.trim() : "";
  if (!id || !name || !version) return null;

  let url: string;
  try {
    url = normalizeAddonBase(entry.url);
  } catch {
    return null;
  }

  const settingDefs = settingDefinitions(entry.settings);
  return {
    id,
    url,
    name,
    version,
    enabled: entry.enabled !== false,
    priority: typeof entry.priority === "number" ? entry.priority : 0,
    settings: defaultAddonSettings(settingDefs),
    addedAt: Date.now(),
    lastCheckedAt: Date.now(),
    lastStatus: "ok",
    lastError: null,
    settingDefs,
    contentType:
      typeof entry.contentType === "string" ? entry.contentType : undefined,
  };
}

/**
 * Pulls the backend-owned built-in addon catalog and applies each revision once.
 *
 * Existing sources keep their position, enabled state and chosen settings. A
 * matching URL is never duplicated, and deleting a built-in source stays
 * deleted because the revision is recorded only after applying it.
 */
export async function loadBuiltinAddons(): Promise<void> {
  try {
    const catalog = await api.getAddonCatalog();
    if (
      !catalog ||
      typeof catalog.revision !== "number" ||
      !Array.isArray(catalog.addons)
    ) {
      return;
    }

    const state = useAddonStore.getState();
    if (state.builtinRevision >= catalog.revision) return;

    const byId = new Map(state.sources.map((source) => [source.id, source]));
    const byUrl = new Map(state.sources.map((source) => [source.url, source]));
    const dismissed = new Set(state.dismissedBuiltinIds ?? []);
    const missing: AddonSource[] = [];
    const updates = new Map<string, Partial<AddonSource>>();

    const incoming = [...catalog.addons]
      // A source the user deleted stays deleted across catalog revisions.
      .filter((entry) => !dismissed.has(entry.id))
      .sort((a, b) => (b.priority ?? 0) - (a.priority ?? 0))
      .map(toSource)
      .filter((source): source is AddonSource => Boolean(source));

    for (const next of incoming) {
      const existing = byId.get(next.id) ?? byUrl.get(next.url);
      if (!existing) {
        missing.push(next);
        continue;
      }
      // A user-added source that happens to use the same URL is left alone.
      if (existing.id !== next.id) continue;

      const patch: Partial<AddonSource> = {
        name: next.name,
        version: next.version,
        settingDefs: next.settingDefs,
        // Keep the user's picks, fill in defaults for newly added keys.
        settings: { ...next.settings, ...existing.settings },
        contentType: next.contentType ?? existing.contentType,
      };
      if (existing.url !== next.url) {
        clearAddonCache(existing.id);
        patch.url = next.url;
        // A built-in that moved to a different addon is effectively a new
        // source. Keep its new manifest defaults instead of stale picks that
        // happened to share a setting key.
        patch.settings = next.settings;
      }
      updates.set(existing.id, patch);
    }

    let sources = state.sources;
    if (updates.size > 0) {
      sources = sources.map((source) =>
        updates.has(source.id) ? { ...source, ...updates.get(source.id) } : source,
      );
    }
    if (missing.length > 0) {
      const combined = [...sources, ...missing];
      sources = combined.map((source, index) => ({
        ...source,
        // Keep existing order and append new built-ins at the end.
        priority: combined.length - index,
      }));
    }

    useAddonStore.setState({
      sources,
      builtinRevision: catalog.revision,
      revision:
        updates.size > 0 || missing.length > 0
          ? state.revision + 1
          : state.revision,
    });
  } catch (error) {
    // The catalog is a convenience. Saved sources and user-added URLs still
    // work when the backend is unreachable.
    log(
      "yellow",
      "addons",
      "Built-in addon catalog unavailable; keeping saved sources.",
      error,
    );
  }
}
