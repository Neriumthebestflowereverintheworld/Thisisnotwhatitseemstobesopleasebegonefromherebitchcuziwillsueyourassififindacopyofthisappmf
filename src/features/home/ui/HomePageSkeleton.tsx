import { memo } from "react";
import { useIsContentTransparent } from "@/features/settings/store/customizationStore";

interface HomePageSkeletonProps {
  glowClass?: string;
  /** Kept for call-site compatibility; the speed dial always renders now. */
  showQuickGrid?: boolean;
}

const TITLE_WIDTHS = ["w-[78%]", "w-[88%]", "w-[68%]", "w-[82%]", "w-[72%]", "w-[85%]", "w-[64%]"];
const ARTIST_WIDTHS = ["w-[52%]", "w-[44%]", "w-[60%]", "w-[48%]", "w-[56%]", "w-[40%]", "w-[50%]"];

function SectionSkeleton({
  headingMarginTop = "mt-[30px]",
  titleWidth = "w-[180px]",
  cardsCount = 7,
}: {
  headingMarginTop?: string;
  titleWidth?: string;
  cardsCount?: number;
}) {
  return (
    <div className="flex flex-col select-none">
      {/* Section Header */}
      <div className={`${headingMarginTop} px-4 md:px-8 flex items-center justify-between`}>
        <div className="flex items-center gap-[10px]">
          <div className="skeleton-shimmer w-[28px] h-[28px] rounded-md shrink-0" />
          <div className={`skeleton-shimmer h-[20px] ${titleWidth} rounded-[5px]`} />
        </div>
      </div>

      {/* Cards Row */}
      <div className="flex gap-[20px] pl-4 pr-4 md:pl-8 md:pr-8 mt-[14px] overflow-hidden pb-[6px]">
        {Array.from({ length: cardsCount }).map((_, i) => (
          <div key={i} className="flex-shrink-0 w-[175px]">
            {/* Thumbnail */}
            <div className="relative aspect-square w-full overflow-hidden rounded-xl bg-border-alpha-14">
              <div className="skeleton-shimmer w-full h-full" />
            </div>

            {/* Info */}
            <div className="flex flex-col mt-[10px] gap-[3px]">
              <div
                className={`skeleton-shimmer h-[14px] ${TITLE_WIDTHS[i % TITLE_WIDTHS.length]} rounded-[4px]`}
              />
              <div
                className={`skeleton-shimmer h-[12px] ${ARTIST_WIDTHS[i % ARTIST_WIDTHS.length]} rounded-[4px]`}
              />
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

function HomePageSkeletonComponent({
  glowClass = "from-amber-500/20 via-orange-500/10 to-transparent",
}: HomePageSkeletonProps) {
  const hasCustomBg = useIsContentTransparent();

  return (
    <div className="relative min-h-full w-full bg-transparent pb-[16px] select-none overflow-hidden">

      {!hasCustomBg && (
        <div
          aria-hidden="true"
          className={`pointer-events-none absolute top-0 left-0 right-0 h-[360px] bg-gradient-to-b ${glowClass} blur-3xl opacity-80`}
        />
      )}

      {/* Dashboard grid: speed dial + mixes deck on the left, top listened right */}
      <div className="mt-[56px] px-4 md:px-8 grid grid-cols-1 items-start gap-x-10 gap-y-8 lg:grid-cols-[minmax(320px,380px)_minmax(0,1fr)]">
        <div className="flex flex-col gap-[26px] min-w-0">
          {/* Speed dial: heading + row box */}
          <div className="flex flex-col select-none">
            <div className="flex items-center gap-[10px]">
              <div className="skeleton-shimmer w-[30px] h-[30px] rounded-xl shrink-0" />
              <div className="skeleton-shimmer h-[20px] w-[110px] rounded-[5px]" />
            </div>
            <div
              className={`mt-3 rounded-[18px] border border-border-primary overflow-hidden ${
                hasCustomBg ? "apple-glass-action" : "bg-bg-elevated/40"
              }`}
            >
              {[1, 2, 3, 4, 5].map((i) => (
                <div
                  key={i}
                  className={`flex items-center gap-3 px-3.5 py-[9px] ${
                    i > 1 ? "border-t border-border-alpha-10" : ""
                  }`}
                >
                  <div className="skeleton-shimmer h-[34px] w-[34px] shrink-0 rounded-[10px]" />
                  <div className="flex min-w-0 flex-1 flex-col gap-[5px]">
                    <div
                      className={`skeleton-shimmer h-[12px] ${i % 2 === 0 ? "w-[68%]" : "w-[58%]"} rounded-[4px]`}
                    />
                    <div
                      className={`skeleton-shimmer h-[10px] ${i % 2 === 0 ? "w-[42%]" : "w-[36%]"} rounded-[4px]`}
                    />
                  </div>
                </div>
              ))}
            </div>
          </div>

          {/* Daily mixes: heading + fanned deck placeholder */}
          <div className="flex flex-col select-none">
            <div className="flex items-center gap-[10px]">
              <div className="skeleton-shimmer w-[30px] h-[30px] rounded-xl shrink-0" />
              <div className="skeleton-shimmer h-[20px] w-[120px] rounded-[5px]" />
            </div>
            <div className="mt-4 relative h-[150px]">
              {[0, 1, 2].map((i) => (
                <div
                  key={i}
                  className="absolute top-[11px] left-0 h-[128px] w-[128px] overflow-hidden rounded-[18px]"
                  style={{ transform: `translateX(${i * 34}px) rotate(${(i - 1) * 4}deg)` }}
                >
                  <div className="skeleton-shimmer w-full h-full" />
                </div>
              ))}
            </div>
            <div className="mt-[14px] skeleton-shimmer h-[13px] w-[130px] rounded-[4px]" />
            <div className="mt-[6px] skeleton-shimmer h-[11px] w-[180px] rounded-[4px]" />
          </div>
        </div>

        {/* Top listened panel */}
        <div className="flex flex-col min-w-0 select-none">
          <div className="flex items-center justify-between gap-3">
            <div className="flex items-center gap-[10px]">
              <div className="skeleton-shimmer w-[30px] h-[30px] rounded-xl shrink-0" />
              <div className="skeleton-shimmer h-[20px] w-[230px] rounded-[5px]" />
            </div>
            <div className="skeleton-shimmer h-[30px] w-[112px] rounded-full shrink-0" />
          </div>
          <div className="mt-2 flex flex-col gap-[6px]">
            {[1, 2, 3, 4].map((i) => (
              <div
                key={i}
                className="flex items-center gap-3 rounded-[16px] border border-border-primary bg-bg-primary px-3 py-2.5"
              >
                <div className="skeleton-shimmer h-[12px] w-[10px] shrink-0 rounded-[4px]" />
                <div className="skeleton-shimmer h-[36px] w-[36px] shrink-0 rounded-[10px]" />
                <div className="flex min-w-0 flex-1 flex-col gap-[5px]">
                  <div
                    className={`skeleton-shimmer h-[12px] ${i % 2 === 0 ? "w-[62%]" : "w-[52%]"} rounded-[4px]`}
                  />
                  <div
                    className={`skeleton-shimmer h-[10px] ${i % 2 === 0 ? "w-[38%]" : "w-[32%]"} rounded-[4px]`}
                  />
                </div>
                <div className="hidden h-[6px] w-[38%] shrink-0 overflow-hidden rounded-full bg-border-alpha-14 sm:block">
                  <div
                    className="skeleton-shimmer h-full rounded-full"
                    style={{ width: `${100 - i * 22}%` }}
                  />
                </div>
                <div className="skeleton-shimmer h-[10px] w-[52px] shrink-0 rounded-[4px]" />
              </div>
            ))}
          </div>
        </div>
      </div>

      {/* Section 1: Listening Right Now */}
      <SectionSkeleton
        headingMarginTop="mt-[30px]"
        titleWidth="w-[190px]"
        cardsCount={7}
      />

      {/* Section 2: Jump Back In */}
      <SectionSkeleton
        headingMarginTop="mt-[30px]"
        titleWidth="w-[170px]"
        cardsCount={7}
      />

      {/* Section 3: Most Listened of All Time */}
      <SectionSkeleton
        headingMarginTop="mt-[30px]"
        titleWidth="w-[210px]"
        cardsCount={7}
      />
    </div>
  );
}

export default memo(HomePageSkeletonComponent);
