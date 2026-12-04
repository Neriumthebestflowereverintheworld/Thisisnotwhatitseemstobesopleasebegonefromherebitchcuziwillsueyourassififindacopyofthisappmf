import { useTranslation } from "@/languages";
import { Slider, ToggleSwitch } from "@/shared/ui";
import {
  EQUALIZER_BANDS,
  EQUALIZER_MAX_DB,
  EQUALIZER_MIN_DB,
  EQUALIZER_PRESETS,
  equalizerPresetFor,
  presetGains,
} from "../engine/equalizer";
import type { EqualizerPresetId } from "../engine/equalizer";
import { useEqualizerSettingsStore } from "../store/equalizerSettingsStore";

export interface EqualizerPanelProps {
  className?: string;
}

/**
 * Five-band equalizer opened from the player control bar. The Web Audio runtime
 * and the Android Media3 effect apply the persisted gains; the panel only edits
 * the store.
 */
export function EqualizerPanel({ className = "" }: EqualizerPanelProps) {
  const { t } = useTranslation();
  const enabled = useEqualizerSettingsStore((s) => s.enabled);
  const gains = useEqualizerSettingsStore((s) => s.gains);
  const setEnabled = useEqualizerSettingsStore((s) => s.setEnabled);
  const setGain = useEqualizerSettingsStore((s) => s.setGain);
  const setGains = useEqualizerSettingsStore((s) => s.setGains);
  const preset = equalizerPresetFor(gains);

  return (
    <div
      className={`flex flex-col gap-[14px] select-none text-text-primary ${className}`}
      onClick={(e) => e.stopPropagation()}
    >
      <div className="flex items-center justify-between gap-[10px]">
        <div className="flex min-w-0 flex-col">
          <span className="text-[12px] font-medium">
            {t("settings.equalizer.title") || "Equalizer"}
          </span>
          <span className="text-[10px] leading-tight text-text-tertiary">
            {t("settings.equalizer.description") ||
              "Five-band tone control for headphones and speakers."}
          </span>
        </div>
        <ToggleSwitch
          checked={enabled}
          onChange={setEnabled}
          ariaLabel={t("settings.equalizer.title") || "Equalizer"}
        />
      </div>

      <div
        className="grid grid-cols-3 gap-[4px]"
        role="group"
        aria-label={t("settings.equalizer.preset") || "Equalizer preset"}
      >
        {EQUALIZER_PRESETS.map((item) => {
          const active = preset === item.id;
          return (
            <button
              key={item.id}
              type="button"
              aria-pressed={active}
              onClick={() => setGains(presetGains(item.id as EqualizerPresetId))}
              className={`h-[26px] truncate rounded-md border-0 px-[4px] text-[10.5px] font-semibold transition-colors duration-150 cursor-pointer ${
                active
                  ? "bg-text-primary text-bg-primary"
                  : "bg-white/[0.04] text-text-secondary hover:bg-white/[0.08] hover:text-text-primary"
              }`}
            >
              {t(`settings.equalizer.presets.${item.id}`) || item.id}
            </button>
          );
        })}
      </div>

      <div className={`flex flex-col gap-[10px] ${enabled ? "" : "opacity-55"}`}>
        {EQUALIZER_BANDS.map((band, index) => (
          <div key={band.frequency} className="flex items-center gap-[9px]">
            <span className="w-[38px] shrink-0 text-[10.5px] tabular-nums text-text-tertiary">
              {band.label}
            </span>
            <Slider
              value={gains[index] ?? 0}
              onChange={(value) => setGain(index, value)}
              min={EQUALIZER_MIN_DB}
              max={EQUALIZER_MAX_DB}
              step={0.5}
              unit=" dB"
              ariaLabel={`${band.frequency} Hz`}
              disabled={!enabled}
              className="min-w-0 flex-1"
            />
          </div>
        ))}
      </div>
    </div>
  );
}

export default EqualizerPanel;
