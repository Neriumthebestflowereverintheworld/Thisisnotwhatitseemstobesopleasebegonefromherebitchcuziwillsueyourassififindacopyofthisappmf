import { useEffect, useMemo } from "react";
import { useListeningRecap } from "../hooks/useListeningRecap";
import CoverImage from "@/features/covers/ui/CoverImage";
import SectionHeading from "@/shared/ui/SectionHeading";
import { Button } from "@/shared/ui";
import { useModalStore } from "@/features/library/store/modalStore";
import { useTranslation } from "@/languages";
import { ChartBarLine, RightLine } from "@mingcute/react";

/**
 * Right-hand Home panel: the top 4 most listened tracks with play-count
 * bars, plus a shortcut into the stats view in Settings.
 */
export default function TopListenedPanel({ className = "" }: { className?: string }) {
  const { t } = useTranslation();
  const { data, error, isLoading, load } = useListeningRecap();
  const openSettings = useModalStore((state) => state.openSettings);

  useEffect(() => {
    void load();
  }, [load]);

  const top = useMemo(() => (data?.topTracks ?? []).slice(0, 4), [data]);
  const maxPlays = Math.max(1, top[0]?.plays ?? 1);

  return (
    <section className={`min-w-0 ${className}`}>
      <div className="flex items-center justify-between gap-3">
        <SectionHeading
          className="min-w-0 flex-1"
          icon={<ChartBarLine className="h-[15px] w-[15px]" />}
          title={t("home.topListened")}
        />
        <Button
          size="sm"
          variant="secondary"
          onClick={() => openSettings("listening")}
          className="shrink-0 gap-[5px] rounded-full px-3 text-[11.5px]"
        >
          <RightLine className="h-[13px] w-[13px]" />
          {t("home.moreDetailed")}
        </Button>
      </div>

      {isLoading && top.length === 0 ? (
        <div className="mt-2 flex flex-col gap-[6px]">
          {Array.from({ length: 4 }, (_, index) => (
            <div
              key={index}
              className="skeleton-shimmer h-[52px] rounded-[16px]"
            />
          ))}
        </div>
      ) : error ? (
        <div className="mt-2 rounded-[16px] border border-border-primary px-3.5 py-3">
          <p className="m-0 text-[12px] text-text-tertiary">{error}</p>
        </div>
      ) : top.length === 0 ? (
        <div className="mt-2 rounded-[16px] border border-border-primary px-3.5 py-3">
          <p className="m-0 text-[12px] text-text-tertiary">
            {t("home.topListenedEmpty")}
          </p>
        </div>
      ) : (
        <ol className="m-0 mt-2 flex list-none flex-col gap-[6px] p-0">
          {top.map((track, index) => {
            const pct = Math.max(6, Math.round((track.plays / maxPlays) * 100));
            return (
              <li
                key={track.id}
                className="flex items-center gap-3 rounded-[16px] border border-border-primary bg-bg-primary px-3 py-2.5 transition-colors duration-150 hover:bg-bg-hover"
              >
                <span className="w-[14px] shrink-0 text-[12.5px] font-[600] text-text-tertiary">
                  {index + 1}
                </span>
                {track.coverUrl ? (
                  <CoverImage
                    src={track.coverUrl}
                    alt=""
                    className="h-[36px] w-[36px] shrink-0 rounded-[10px] object-cover"
                  />
                ) : (
                  <div
                    aria-hidden="true"
                    className="h-[36px] w-[36px] shrink-0 rounded-[10px] bg-bg-hover"
                  />
                )}
                <div className="min-w-0 flex-1">
                  <p className="m-0 truncate text-[12.5px] font-[550] leading-[1.35] text-text-primary">
                    {track.title}
                  </p>
                  <p className="m-0 truncate text-[11px] leading-[1.35] text-text-tertiary">
                    {track.artists || t("home.recap.unknownArtist")}
                  </p>
                </div>
                <div className="hidden h-[6px] w-[38%] shrink-0 overflow-hidden rounded-full bg-border-alpha-14 sm:block">
                  <div
                    data-bar-fill
                    className="h-full rounded-full bg-accent-primary"
                    style={{ width: `${pct}%` }}
                  />
                </div>
                <p className="m-0 w-[64px] shrink-0 truncate text-right text-[11px] tabular-nums text-text-tertiary">
                  {t("home.recap.playCount", { count: track.plays })}
                </p>
              </li>
            );
          })}
        </ol>
      )}
    </section>
  );
}
