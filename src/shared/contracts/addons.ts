/**
 * Built-in addon catalog wire contract.
 *
 * The backend owns the default BitChord addon URLs so they can change without
 * a client release. Playback still goes straight from the client to the addon;
 * this endpoint only supplies source definitions.
 */

export interface AddonCatalogSettingOption {
  value: string;
  label: string;
}

export interface AddonCatalogSettingDefinition {
  key: string;
  type: string;
  label: string;
  default?: string;
  options?: AddonCatalogSettingOption[];
}

export interface AddonCatalogEntry {
  /** Stable persisted source id. */
  id: string;
  /** Exact base URL that answers `/manifest.json`, without a trailing slash. */
  url: string;
  name: string;
  version: string;
  enabled?: boolean;
  /** Higher runs first in search results and playback resolution. */
  priority?: number;
  contentType?: string;
  settings?: AddonCatalogSettingDefinition[];
}

export interface AddonCatalogResponse {
  /** Bumped when the catalog changes; clients apply each revision once. */
  revision: number;
  addons: AddonCatalogEntry[];
}
