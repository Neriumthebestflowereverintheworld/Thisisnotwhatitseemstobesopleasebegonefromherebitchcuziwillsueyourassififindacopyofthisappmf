import { useState } from "react";
import CoverImage from "@/features/covers/ui/CoverImage";
import { SparklesFill } from "@mingcute/react";
import { playerEngine } from "@/features/player";
import type { DailyMix } from "../hooks/useDailyMixes";
import { useTranslation } from "@/languages";

/**
 * Daily mixes as a fanned deck of covers. At rest the covers overlap like a
 * closed book; hovering spreads them apart, and the hovered mix's name shows
 * under the deck. Click plays the mix.
 */
export default function DailyMixesFan({ mixes }: { mixes: DailyMix[] }) {
  const { t } = useTranslation();
  const [active, setActive] = useState<number | null>(null);

  const deck = mixes.slice(0, 4);
  const open = active !== null;
  const shown = deck[active ?? 0];

  const play = (mix: DailyMix) => {
    const first = mix.tracks[0];
    if (!first) return;
    void playerEngine.playTrack(
      first,
      mix.tracks,
      mix.title,
      mix.coverUrl || first.coverUrl,
    );
  };

  const cardSize = 128;
  const restStep = 34;
  const openStep = Math.min(104, cardSize - 24);

  return (
    <div
      className="select-none"
      onMouseLeave={() => setActive(null)}
    >
      <div
        className="relative h-[150px]"
        style={{ width: cardSize + restStep * (deck.length - 1) }}
        role="group"
        aria-label={t("home.dailyMixes")}
      >
        {deck.map((mix, index) => {
          const spread = open ? openStep : restStep;
          const x = index * spread;
          const restRotation = (index - (deck.length - 1) / 2) * 4;
          const rotation = open ? restRotation * 0.25 : restRotation;
          const lifted = active === index;
          return (
            <button
              key={mix.id}
              type="button"
              aria-label={mix.title}
              onMouseEnter={() => setActive(index)}
              onFocus={() => setActive(index)}
              onClick={() => play(mix)}
              className="absolute top-[11px] left-0 h-[128px] w-[128px] cursor-pointer overflow-hidden rounded-[18px] border border-white/10 bg-bg-elevated p-0 shadow-[0_18px_36px_-20px_rgba(0,0,0,0.75)] outline-none transition-transform duration-[320ms] ease-[var(--motion-ease)] focus-visible:ring-2 focus-visible:ring-accent-primary motion-reduce:transition-none"
              style={{
                transform: `translateX(${x}px) translateY(${lifted ? -8 : 0}px) rotate(${rotation}deg)`,
                zIndex: lifted ? 20 : index + 1,
              }}
            >
              {mix.coverUrl ? (
                <CoverImage
                  src={mix.coverUrl}
                  alt=""
                  className="h-full w-full object-cover"
                />
              ) : (
                <div className="flex h-full w-full items-center justify-center bg-accent-soft text-accent-primary">
                  <SparklesFill className="h-[26px] w-[26px]" />
                </div>
              )}
            </button>
          );
        })}
      </div>
      <p className="m-0 mt-[14px] truncate text-[13px] font-[550] leading-tight text-text-primary">
        {shown?.title ?? t("home.dailyMixes")}
      </p>
      <p className="m-0 mt-[2px] truncate text-[11.5px] leading-tight text-text-tertiary">
        {shown?.description ?? ""}
      </p>
    </div>
  );
}
