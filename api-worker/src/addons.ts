import { json, type Env } from "./http";

/**
 * Built-in addon sources served to every client.
 *
 * These are ordinary BitChord-protocol addons: the client calls their
 * `/search` and `/stream/<id>` endpoints directly. The backend only owns the
 * catalog so URLs and labels can change without shipping a new build.
 *
 * Bump ADDONS_REVISION whenever an entry changes. Clients remember the last
 * revision they applied and the built-ins the user deleted, so a removed
 * source stays removed across revisions.
 */
export const ADDONS_REVISION = 3;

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

export interface BuiltinAddon {
  /** Stable across releases; used as the persisted source id in the client. */
  id: string;
  /** Exact base URL that answers `/manifest.json`, without a trailing slash. */
  url: string;
  name: string;
  version: string;
  enabled: boolean;
  /** Higher runs first in search results and playback resolution. */
  priority: number;
  contentType?: string;
  settings?: AddonSettingDefinition[];
}

export const BUILTIN_ADDONS: BuiltinAddon[] = [
  {
    id: "default-bitchord",
    url: "https://bitchord-addon-gateway.shotbyadii.workers.dev/a/lossless",
    name: "BitChord Multi-Source Lossless Engine (Hi-Res FLAC)",
    version: "1.5.0",
    enabled: true,
    priority: 200,
    contentType: "music",
    settings: [
      {
        key: "quality",
        type: "select",
        label: "Audio Quality",
        default: "lossless",
        options: [
          { value: "lossless", label: "Lossless FLAC (16/24-bit)" },
          { value: "high", label: "High Quality (320kbps CD)" },
        ],
      },
    ],
  },
  {
    id: "default-tidal",
    // Virtual source: the client recognises this base and talks to TIDAL's
    // catalog directly. The app-level token can search and play 30-second
    // previews; full playback needs a TIDAL user session.
    url: "https://api.tidal.com/v1",
    name: "TIDAL (preview)",
    version: "1.0.0",
    enabled: true,
    priority: 150,
    contentType: "music",
    settings: [],
  },
  {
    id: "default-bluebit",
    url: "https://addon.palv.org/76347c3931353135383638363732333335383732307c31373935343337363934c13383eaf88b4e5ef39deec82001d273",
    name: "prodpwh addon",
    version: "1.0.3",
    enabled: true,
    priority: 100,
    contentType: "music",
    settings: [
      {
        key: "quality",
        type: "select",
        label: "Audio Quality",
        default: "atmos",
        options: [
          {
            value: "atmos",
            label: "Dolby Atmos (Spatial Audio / E-AC-3 JOC & Binaural FLAC)",
          },
          { value: "hires", label: "Hi-Res Master (24-bit / 192 kHz FLAC)" },
          { value: "lossless", label: "CD Lossless (16-bit / 44.1 kHz FLAC)" },
          { value: "high", label: "High Fidelity (320 kbps MP3 / AAC)" },
          { value: "medium", label: "Standard (192 kbps MP3)" },
          { value: "low", label: "Data Saver (128 kbps Opus / MP3)" },
        ],
      },
    ],
  },
];

export function handleBuiltinAddons(request: Request, env: Env): Response {
  return json(
    { revision: ADDONS_REVISION, addons: BUILTIN_ADDONS },
    request,
    env,
    200,
    {
      // Safe to cache: the revision only changes with a Worker deploy.
      "cache-control": "public, max-age=300",
      "x-addons-revision": String(ADDONS_REVISION),
    },
  );
}
