import { create } from "zustand";
import { persist, createJSONStorage } from "zustand/middleware";
import { debouncedStorage } from "@/shared/utils/storage";
import { clearAddonCache } from "../lib/addonCache";
import { defaultAddonSettings } from "../lib/addonClient";
import type { AddonSettingDefinition, AddonSource, AddonStatus } from "../types";

interface AddonState {
  sources: AddonSource[];
  /** Backend addon-catalog revision already applied to this install. */
  builtinRevision: number;
  /** Built-in source ids the user removed; a catalog revision must not revive them. */
  dismissedBuiltinIds: string[];
  /** Bumped on every change so search hooks can refresh their results. */
  revision: number;

  addSource: (source: AddonSource) => void;
  updateSource: (id: string, patch: Partial<AddonSource>) => void;
  removeSource: (id: string) => void;
  setEnabled: (id: string, enabled: boolean) => void;
  setOrder: (ids: string[]) => void;
  setSetting: (id: string, key: string, value: string) => void;
  recordCheck: (
    id: string,
    result: {
      url: string;
      name: string;
      version: string;
      settingDefs?: AddonSettingDefinition[];
      status: AddonStatus;
      error?: string | null;
    },
  ) => void;
}

function nextPriority(sources: AddonSource[]): number {
  return sources.reduce((max, source) => Math.max(max, source.priority), 0) + 1;
}

function clearCachesFor(id: string): void {
  clearAddonCache(id);
}

export const useAddonStore = create<AddonState>()(
  persist(
    (set, get) => ({
      sources: [],
      builtinRevision: 0,
      dismissedBuiltinIds: [],
      revision: 0,

      addSource: (source) => {
        const existing = get().sources;
        // Re-adding the same base replaces it instead of producing twins.
        const duplicate = existing.find((item) => item.url === source.url);
        const next = duplicate
          ? existing.map((item) =>
              item.id === duplicate.id
                ? {
                    ...source,
                    id: duplicate.id,
                    priority: duplicate.priority,
                    addedAt: duplicate.addedAt,
                    // Re-adding a source must not discard chosen settings.
                    settings: { ...source.settings, ...duplicate.settings },
                  }
                : item,
            )
          : [...existing, { ...source, priority: nextPriority(existing) }];
        if (duplicate) clearCachesFor(duplicate.id);
        set((state) => ({ sources: next, revision: state.revision + 1 }));
      },

      updateSource: (id, patch) => {
        clearCachesFor(id);
        set((state) => ({
          sources: state.sources.map((source) =>
            source.id === id ? { ...source, ...patch, id } : source,
          ),
          revision: state.revision + 1,
        }));
      },

      removeSource: (id) => {
        clearCachesFor(id);
        set((state) => ({
          sources: state.sources.filter((source) => source.id !== id),
          dismissedBuiltinIds: state.dismissedBuiltinIds.includes(id)
            ? state.dismissedBuiltinIds
            : [...state.dismissedBuiltinIds, id],
          revision: state.revision + 1,
        }));
      },

      setEnabled: (id, enabled) => {
        // Do not let a cached addon stream outlive the source being switched off.
        clearCachesFor(id);
        set((state) => ({
          sources: state.sources.map((source) =>
            source.id === id ? { ...source, enabled } : source,
          ),
          revision: state.revision + 1,
        }));
      },

      setOrder: (ids) => {
        const rank = new Map(ids.map((id, index) => [id, ids.length - index]));
        set((state) => ({
          sources: state.sources.map((source) => ({
            ...source,
            priority: rank.get(source.id) ?? source.priority,
          })),
          revision: state.revision + 1,
        }));
      },

      setSetting: (id, key, value) => {
        clearCachesFor(id);
        set((state) => ({
          sources: state.sources.map((source) =>
            source.id === id
              ? { ...source, settings: { ...source.settings, [key]: value } }
              : source,
          ),
          revision: state.revision + 1,
        }));
      },

      recordCheck: (id, result) => {
        clearCachesFor(id);
        set((state) => ({
          sources: state.sources.map((source) => {
            if (source.id !== id) return source;
            const settingDefs = result.settingDefs ?? source.settingDefs;
            return {
              ...source,
              url: result.url,
              name: result.name,
              version: result.version,
              settingDefs,
              // Keep the user's picks, fill in defaults for newly added keys.
              settings: { ...defaultAddonSettings(settingDefs), ...source.settings },
              lastCheckedAt: Date.now(),
              lastStatus: result.status,
              lastError: result.error ?? null,
            };
          }),
          revision: state.revision + 1,
        }));
      },
    }),
    {
      name: "neritium_addons_v1",
      storage: createJSONStorage(() => debouncedStorage),
      partialize: (state) => ({
        sources: state.sources,
        builtinRevision: state.builtinRevision,
        dismissedBuiltinIds: state.dismissedBuiltinIds,
      }),
      onRehydrateStorage: () => (state) => {
        if (!state) return;
        // Migrate installs seeded by the old client-side defaults.
        const legacy = (state as AddonState & { seededVersion?: unknown }).seededVersion;
        if (typeof legacy === "number" && legacy > state.builtinRevision) {
          state.builtinRevision = legacy;
        }
        if (typeof state.builtinRevision !== "number") state.builtinRevision = 0;
        state.dismissedBuiltinIds = Array.isArray(state.dismissedBuiltinIds)
          ? state.dismissedBuiltinIds.filter((id): id is string => typeof id === "string")
          : [];
        const sources = Array.isArray(state.sources) ? state.sources : [];
        state.sources = sources
          .filter(
            (source): source is AddonSource =>
              Boolean(source) &&
              typeof source.id === "string" &&
              typeof source.url === "string" &&
              typeof source.name === "string" &&
              typeof source.version === "string",
          )
          .map((source, index) => ({
            ...source,
            enabled: source.enabled !== false,
            priority:
              typeof source.priority === "number" ? source.priority : sources.length - index,
            settings: source.settings && typeof source.settings === "object" ? source.settings : {},
            addedAt: typeof source.addedAt === "number" ? source.addedAt : Date.now(),
            lastCheckedAt:
              typeof source.lastCheckedAt === "number" ? source.lastCheckedAt : null,
            lastStatus:
              source.lastStatus === "ok" || source.lastStatus === "error"
                ? source.lastStatus
                : "unchecked",
            settingDefs: Array.isArray(source.settingDefs) ? source.settingDefs : [],
          }));
      },
    },
  ),
);

/** Sources that should participate in search, highest priority first. */
export function getEnabledAddons(): AddonSource[] {
  return useAddonStore
    .getState()
    .sources.filter((source) => source.enabled)
    .sort((a, b) => b.priority - a.priority);
}

export function getAddonSource(id: string): AddonSource | null {
  return useAddonStore.getState().sources.find((source) => source.id === id) ?? null;
}

export function getAllAddonsByPriority(): AddonSource[] {
  return [...useAddonStore.getState().sources].sort((a, b) => b.priority - a.priority);
}

/** Test-only reset. */
export function __resetAddonStoreForTests(): void {
  useAddonStore.setState({
    sources: [],
    builtinRevision: 0,
    dismissedBuiltinIds: [],
    revision: 0,
  });
}

export function newAddonId(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  return `addon_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
}

export type { AddonSource };
