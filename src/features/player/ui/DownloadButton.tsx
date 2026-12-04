import { useState } from "react";
import { DownloadLine } from "@mingcute/react";
import { useTranslation } from "@/languages";
import { showToast } from "@/shared/ui";
import { usePlayerStore } from "../store/playerStore";
import { downloadTrack } from "../engine/downloadTrack";

interface DownloadButtonProps {
  className?: string;
  iconSize?: number;
  showLabel?: boolean;
}

/**
 * Player-level download action. It lives beside the transport controls instead
 * of in Settings so the current song can be saved without leaving the player.
 */
export function DownloadButton({
  className,
  iconSize = 18,
  showLabel = false,
}: DownloadButtonProps) {
  const { t } = useTranslation();
  const track = usePlayerStore((state) => state.currentTrack);
  const [downloading, setDownloading] = useState(false);

  const handleDownload = async () => {
    if (!track || downloading) return;
    setDownloading(true);
    const name = `${track.title}${track.artists ? ` - ${track.artists}` : ""}`;
    try {
      const result = await downloadTrack(track);
      if (result.success) {
        const detail = result.lossless
          ? t("player.download_lossless")
          : t("player.download_lossy", {
              codec: result.sourceCodec || result.sourceMimeType || "lossy",
            });
        showToast(t("player.download_saved", { name }), "success", {
          description: detail,
        });
      } else {
        showToast(t("player.download_failed", { error: result.error || "unknown error" }), "error");
      }
    } catch (error) {
      showToast(
        t("player.download_failed", {
          error: error instanceof Error ? error.message : String(error),
        }),
        "error",
      );
    } finally {
      setDownloading(false);
    }
  };

  return (
    <button
      type="button"
      aria-label={t("player.download_wav")}
      title={t("player.download_wav")}
      aria-busy={downloading}
      disabled={!track || downloading}
      onClick={() => void handleDownload()}
      className={className}
    >
      {downloading ? (
        <span
          className="inline-block h-[16px] w-[16px] animate-spin rounded-full border-[2px] border-current border-t-transparent"
          aria-hidden="true"
        />
      ) : (
        <DownloadLine size={iconSize} />
      )}
      {showLabel ? <span className="ml-2">{t("common.download")}</span> : null}
    </button>
  );
}
