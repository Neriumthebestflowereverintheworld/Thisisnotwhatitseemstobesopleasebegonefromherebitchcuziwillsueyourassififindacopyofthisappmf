import type { Track } from "@/shared/types";
import { addonQualityBadge } from "../lib/addonClient";

/**
 * Source + quality chips for an externally sourced (addon) result. The chip
 * only appears when the track actually carries addon metadata.
 */
export function AddonTrackBadges({ track }: { track: Track }) {
  const addon = track.addon;
  if (!addon) return null;
  const quality = addonQualityBadge(track as Track & { addon: NonNullable<Track["addon"]> });
  const preview =
    (addon.audioQuality ?? "").toUpperCase() === "PREVIEW" ||
    /preview/i.test(addon.quality ?? "");

  return (
    <span className="flex shrink-0 items-center gap-[5px]">
      <span
        className="max-w-[120px] truncate rounded-full bg-bg-elevated px-[7px] py-[2px] text-[9.5px] font-[650] uppercase leading-none tracking-[0.05em] text-text-tertiary shadow-[inset_0_0_0_1px_var(--border-primary)]"
        title={addon.addonName}
      >
        {addon.addonName}
      </span>
      {preview ? (
        <span
          className="rounded-full bg-amber-500/15 px-[6px] py-[2px] text-[9px] font-[750] uppercase leading-none tracking-[0.06em] text-amber-400"
          title="30-second TIDAL preview"
        >
          PREVIEW
        </span>
      ) : quality ? (
        <span
          className="rounded-full bg-emerald-500/15 px-[6px] py-[2px] text-[9px] font-[750] uppercase leading-none tracking-[0.06em] text-emerald-400"
          title={addon.quality ?? quality.label}
        >
          {quality.label}
        </span>
      ) : null}
    </span>
  );
}

export default AddonTrackBadges;
