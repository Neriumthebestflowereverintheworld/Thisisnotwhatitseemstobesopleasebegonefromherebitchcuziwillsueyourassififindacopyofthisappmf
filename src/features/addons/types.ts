import type { AddonTrackRef, Track } from "@/shared/types";

export type { AddonTrackRef };

/**
 * BitChord addon wire contract.
 *
 * An addon is a plain HTTP JSON endpoint (`/manifest.json`, `/search`,
 * `/stream/<id>`). Nothing is bundled or proxied by Neritium; these types only
 * describe the JSON the gateway returns so the client can stay typed.
 */

export type AddonStatus = "unchecked" | "ok" | "error";

export interface AddonSettingOption {
  value: string;
  label: string;
}

export interface AddonSettingDefinition {
  key: string;
  type: string;
  label: string;
  default?: string;
  options?: AddonSettingOption[];
}

export interface AddonManifest {
  id: string;
  name: string;
  version: string;
  description?: string;
  resources: string[];
  contentType?: string;
  catalogs?: unknown[];
  settings?: AddonSettingDefinition[];
  [key: string]: unknown;
}

/** Persisted source. `settings` keeps the selected values from `manifest.settings`. */
export interface AddonSource {
  id: string;
  /** Exact base that answered `/manifest.json`, with no trailing slash. */
  url: string;
  name: string;
  version: string;
  enabled: boolean;
  /** Higher runs first in search results and playback resolution. */
  priority: number;
  settings: Record<string, string>;
  addedAt: number;
  lastCheckedAt: number | null;
  lastStatus: AddonStatus;
  lastError?: string | null;
  /** Manifest setting schema, kept so controls survive a restart. */
  settingDefs?: AddonSettingDefinition[];
  contentType?: string;
}

export interface AddonSearchTrack {
  id: string;
  title: string;
  artist?: string;
  album?: string;
  duration?: number;
  artworkURL?: string | null;
  streamURL?: string | null;
  format?: string | null;
  codec?: string | null;
  audioQuality?: string | null;
  quality?: string | null;
  bitrate?: number | null;
  audioMode?: string | null;
}

export interface AddonSearchResponse {
  tracks?: AddonSearchTrack[];
  page?: number;
  hasMore?: boolean;
}

export interface AddonStreamResponse {
  url: string;
  codec?: string | null;
  container?: string | null;
  format?: string | null;
  bitDepth?: number | null;
  sampleRate?: number | null;
  audioQuality?: string | null;
  quality?: string | null;
  bitrate?: number | null;
  encrypted?: boolean | null;
}

export type AddonTrack = Track & { addon: AddonTrackRef };

export type AddonErrorCode =
  | "invalid_url"
  | "not_https"
  | "unreachable"
  | "not_json"
  | "invalid_manifest"
  | "timeout"
  | "http"
  | "invalid_response";

export class AddonError extends Error {
  readonly code: AddonErrorCode;
  readonly status?: number;

  constructor(code: AddonErrorCode, message: string, status?: number) {
    super(message);
    this.name = "AddonError";
    this.code = code;
    this.status = status;
  }
}
