export * from "./types";
export { loadBuiltinAddons } from "./lib/builtinSources";
export {
  ADDON_MANIFEST_TIMEOUT_MS,
  ADDON_SEARCH_TIMEOUT_MS,
  ADDON_STREAM_TIMEOUT_MS,
  addonErrorMessage,
  addonQualityBadge,
  addonSourceFromManifest,
  addonStreamMimeType,
  defaultAddonSettings,
  normalizeAddonBase,
  probeAddon,
  resolveAddonStream,
  searchAddon,
  type AddonProbeResult,
  type AddonQualityBadge,
} from "./lib/addonClient";
export {
  ADDON_SEARCH_CACHE_CAPACITY,
  ADDON_SEARCH_CACHE_TTL_MS,
  ADDON_STREAM_CACHE_CAPACITY,
  ADDON_STREAM_CACHE_TTL_MS,
  addonSearchCache,
  addonStreamCache,
  clearAddonCache,
  clearAllAddonCaches,
} from "./lib/addonCache";
export {
  addonTracksToSearchItems,
  mergeAddonTracks,
  searchAddons,
} from "./lib/search";
export {
  __resetAddonStoreForTests,
  getAllAddonsByPriority,
  getAddonSource,
  getEnabledAddons,
  newAddonId,
  useAddonStore,
} from "./store/addonStore";
export { AddonTrackBadges } from "./ui/AddonTrackBadges";
export { AddonsTab } from "./ui/AddonsTab";
