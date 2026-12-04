import type { Track } from "@/shared/types";
import { getEnabledAddons } from "@/features/addons/store/addonStore";
import { addonProvider, defaultSourceProviders } from "./providers";

/** One selectable entry in the playback source picker. */
export interface PlaybackSourceOption {
  /** null = automatic (reliability ranking decides). */
  id: string | null;
  /** Addons show the user's custom display name; native providers their label. */
  name: string;
  kind: "auto" | "addon" | "native";
}

const PROBE_TRACK: Track = {
  id: "probe",
  title: "",
  artists: "",
  coverUrl: "",
  durationMs: 0,
  playCount: 0,
};

/**
 * Sources the resolver can be pinned to, in picker order:
 * automatic, then the user's addon sources (their custom names), then the
 * native providers this platform can actually execute.
 */
export function listPlaybackSourceOptions(): PlaybackSourceOption[] {
  const options: PlaybackSourceOption[] = [
    { id: null, name: "Auto", kind: "auto" },
  ];

  for (const source of getEnabledAddons()) {
    options.push({
      id: `addon:${source.id}`,
      name: source.name,
      kind: "addon",
    });
  }

  for (const provider of defaultSourceProviders) {
    if (provider === addonProvider) continue;
    if (!provider.supports(PROBE_TRACK)) continue;
    options.push({ id: provider.id, name: provider.label, kind: "native" });
  }

  return options;
}
