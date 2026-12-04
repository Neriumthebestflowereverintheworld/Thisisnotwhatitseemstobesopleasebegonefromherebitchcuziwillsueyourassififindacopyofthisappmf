import { useTranslation } from "@/languages";
import { playerEngine } from "../engine/playerEngine";
import { usePlayerStore } from "../store/playerStore";
import { listPlaybackSourceOptions } from "../sources/catalog";
import { useEqualizerSettingsStore } from "../store/equalizerSettingsStore";
import { usePlaybackPipelineStore } from "../store/playbackPipelineStore";

function providerLabel(providerId: string | null): string {
  switch (providerId) {
    case "addon":
      return "Addon";
    case "local-cache":
      return "Local cache";
    case "neritium-auto":
      return "Neritium · auto";
    case "neritium-direct-aac":
      return "YouTube direct · AAC";
    case "neritium-direct-opus":
      return "YouTube direct · Opus";
    case "neritium-proxy-aac":
      return "Neritium proxy · AAC";
    case "neritium":
      return "Neritium";
    case "neritium-proxy":
      return "Neritium proxy";
    case "innertube-client":
    case "youtube":
      return "YouTube Music";
    case "soundcloud":
      return "SoundCloud";
    case "piped":
      return "Piped";
    case "jiosaavn":
      return "JioSaavn";
    case "yt-dlp":
      return "yt-dlp";
    case "native":
      return "Native catalog";
    default:
      return providerId ?? "—";
  }
}

function formatCodec(codec: string | null): string {
  const value = (codec ?? "").toLowerCase();
  if (!value) return "";
  if (value.includes("flac")) return "FLAC";
  if (value.includes("alac")) return "ALAC";
  if (value.includes("mp4a") || value === "aac") return "AAC";
  if (value.includes("opus")) return "Opus";
  if (value.includes("mpeg") || value.includes("mp3")) return "MP3";
  if (value.includes("pcm") || value.includes("wav")) return "PCM";
  return value.toUpperCase();
}

function formatSampleRate(rate: number | null): string {
  if (!rate) return "";
  if (rate < 1000) return `${rate} Hz`;
  const khz = rate / 1000;
  return `${Number.isInteger(khz) ? khz : khz.toFixed(1)} kHz`;
}

function formatBitrate(value: number | null): string {
  if (!value) return "";
  // Addons report bps; some upstream payloads report kbps.
  const kbps = value > 10_000 ? Math.round(value / 1000) : Math.round(value);
  return `${kbps} kbps`;
}

function streamLine(
  codec: string | null,
  bitDepth: number | null,
  sampleRate: number | null,
  bitrate: number | null,
  fallback: string | null,
): string {
  const parts = [
    formatCodec(codec),
    bitDepth ? `${bitDepth}-bit` : "",
    formatSampleRate(sampleRate),
    formatBitrate(bitrate),
  ].filter(Boolean);
  return parts.length > 0 ? parts.join(" · ") : (fallback ?? "—");
}

function Stage({
  label,
  value,
  hint,
  last = false,
  active = true,
}: {
  label: string;
  value: string;
  hint?: string;
  last?: boolean;
  active?: boolean;
}) {
  return (
    <div className="flex gap-[8px]">
      <div className="flex w-[8px] shrink-0 flex-col items-center pt-[3px]">
        <span
          className={`h-[7px] w-[7px] rounded-full ${
            active ? "bg-accent-primary" : "bg-border-secondary"
          }`}
        />
        {!last ? <span className="mt-[2px] w-px flex-1 bg-border-primary" /> : null}
      </div>
      <div className="min-w-0 flex-1 pb-[7px]">
        <span className="text-[9.5px] font-[600] uppercase tracking-[0.07em] text-text-tertiary">
          {label}
        </span>
        <p className="m-0 truncate text-[11.5px] leading-snug text-text-primary">
          {value}
        </p>
        {hint ? (
          <p className="m-0 truncate text-[10px] leading-snug text-text-tertiary">
            {hint}
          </p>
        ) : null}
      </div>
    </div>
  );
}

function SourcePicker() {
  const { t } = useTranslation();
  const preferred = usePlayerStore((state) => state.preferredSourceId);
  const options = listPlaybackSourceOptions();

  return (
    <div className="flex flex-col gap-[4px]">
      <span className="text-[9.5px] font-[600] uppercase tracking-[0.07em] text-text-tertiary">
        {t("player.pipeline.source_pick") || "Playback source"}
      </span>
      <div className="flex flex-wrap gap-[4px]">
        {options.map((option) => {
          const active = (option.id ?? null) === (preferred ?? null);
          return (
            <button
              key={option.id ?? "auto"}
              type="button"
              onClick={() => void playerEngine.setSourcePreference(option.id)}
              className={`max-w-full truncate rounded-full border px-[8px] py-[2px] text-[10.5px] transition-colors ${
                active
                  ? "border-accent-primary bg-accent-soft text-accent-primary"
                  : "border-border-primary text-text-secondary hover:bg-bg-hover hover:text-text-primary"
              }`}
              title={option.name}
            >
              {option.kind === "auto"
                ? t("player.pipeline.source_auto") || option.name
                : option.name}
            </button>
          );
        })}
      </div>
    </div>
  );
}

export function AudioPipelinePanel() {
  const { t } = useTranslation();
  const pipeline = usePlaybackPipelineStore();
  const currentTrack = usePlayerStore((state) => state.currentTrack);
  const playbackRate = usePlayerStore((state) => state.playbackRate);
  const reverb = usePlayerStore((state) => state.isReverbEnabled);
  const equalizer = useEqualizerSettingsStore((state) => state.enabled);

  const track = currentTrack;
  const isCurrent = Boolean(track && pipeline.trackId === track.id);
  const isAddon = pipeline.providerId === "addon";
  const source = isAddon
    ? pipeline.addonName ?? t("player.pipeline.addon") ?? "Addon"
    : providerLabel(pipeline.providerId);

  const dspParts = [
    equalizer
      ? t("player.pipeline.equalizer_on") ?? "EQ on"
      : t("player.pipeline.equalizer_off") ?? "EQ off",
    `${(playbackRate || 1).toFixed(2)}×`,
    reverb ? t("player.pipeline.reverb") ?? "Reverb" : "",
  ].filter(Boolean);

  if (!track || pipeline.status === "idle") {
    return (
      <div className="flex w-[300px] max-w-[calc(100vw-48px)] flex-col gap-[8px] select-none text-text-primary">
        <span className="text-[12px] font-medium">
          {t("player.pipeline.title") || "Audio pipeline"}
        </span>
        <p className="m-0 text-[11px] leading-relaxed text-text-tertiary">
          {t("player.pipeline.idle") ||
            "Play a track to see how its audio reaches the speakers."}
        </p>
        <SourcePicker />
      </div>
    );
  }

  return (
    <div className="flex w-[310px] max-w-[calc(100vw-48px)] flex-col gap-[11px] select-none text-text-primary">
      <div className="flex items-start justify-between gap-[10px]">
        <div className="flex min-w-0 flex-col gap-[1px]">
          <span className="text-[12px] font-medium">
            {t("player.pipeline.title") || "Audio pipeline"}
          </span>
          <span className="truncate text-[10.5px] leading-tight text-text-tertiary">
            {isCurrent ? track.title : pipeline.trackTitle ?? track.title}
          </span>
        </div>
        <span
          className={`shrink-0 rounded-full px-[6px] py-[1px] text-[9px] font-[700] uppercase tracking-[0.05em] ${
            !isCurrent
              ? "bg-bg-hover text-text-tertiary"
              : pipeline.status === "error"
                ? "bg-accent-soft text-accent-primary"
                : pipeline.status === "resolving"
                  ? "bg-bg-hover text-text-tertiary"
                  : "bg-emerald-500/15 text-emerald-400"
          }`}
        >
          {!isCurrent
            ? t("player.pipeline.waiting") || "Waiting"
            : pipeline.status === "error"
              ? t("player.pipeline.failed") || "Failed"
              : pipeline.status === "resolving"
                ? t("player.pipeline.resolving") || "Resolving"
                : t("player.pipeline.live") || "Live"}
        </span>
      </div>

      <SourcePicker />

      {isCurrent && (pipeline.lossless || pipeline.hiRes) ? (
        <div className="flex flex-wrap gap-[4px]">
          {pipeline.lossless ? (
            <span className="rounded-full bg-emerald-500/15 px-[6px] py-[1px] text-[9px] font-[700] uppercase tracking-[0.05em] text-emerald-400">
              {t("player.pipeline.lossless") || "Lossless"}
            </span>
          ) : null}
          {pipeline.hiRes ? (
            <span className="rounded-full bg-accent-soft px-[6px] py-[1px] text-[9px] font-[700] uppercase tracking-[0.05em] text-accent-primary">
              {t("player.pipeline.hi_res") || "Hi-Res"}
            </span>
          ) : null}
        </div>
      ) : null}

      {pipeline.status === "resolving" && isCurrent ? (
        <p className="m-0 flex items-center gap-[7px] text-[11px] text-text-tertiary">
          <span className="h-[11px] w-[11px] animate-spin rounded-full border-[1.5px] border-text-tertiary border-t-transparent" />
          {t("player.pipeline.resolving") || "Resolving stream…"}
        </p>
      ) : pipeline.status === "error" && isCurrent ? (
        <p className="m-0 text-[11px] leading-relaxed text-accent-primary">
          {pipeline.error ||
            t("player.pipeline.error") ||
            "The stream could not be resolved."}
        </p>
      ) : (
        <div className="flex flex-col">
          <Stage
            label={t("player.pipeline.source") || "Source"}
            value={source}
            hint={
              isAddon
                ? `${t("player.pipeline.addon") || "Addon"} · /stream`
                : t("player.pipeline.native") || "Native catalog"
            }
            active={isCurrent}
          />
          <Stage
            label={t("player.pipeline.stream") || "Stream"}
            value={
              isCurrent
                ? streamLine(
                    pipeline.codec,
                    pipeline.bitDepth,
                    pipeline.sampleRate,
                    pipeline.bitrate,
                    pipeline.audioQuality,
                  )
                : "—"
            }
            hint={pipeline.container ?? undefined}
            active={isCurrent}
          />
          <Stage
            label={t("player.pipeline.decode") || "Decode"}
            value={
              isCurrent
                ? `${formatCodec(pipeline.codec) || t("player.pipeline.unknown") || "Audio"} → PCM`
                : "—"
            }
            hint={pipeline.mimeType ?? undefined}
            active={isCurrent}
          />
          <Stage
            label={t("player.pipeline.dsp") || "DSP"}
            value={dspParts.join(" · ")}
            active={isCurrent}
          />
          <Stage
            label={t("player.pipeline.output") || "Output"}
            value={
              pipeline.output === "native"
                ? t("player.pipeline.output_native") || "Media3 → speakers"
                : t("player.pipeline.output_web") || "Web Audio → speakers"
            }
            last
            active={isCurrent}
          />
        </div>
      )}
    </div>
  );
}

export default AudioPipelinePanel;
