import { useMemo, useState, useEffect } from "react";
import { useNavigate } from "react-router-dom";
import PopularTracksSection from "./PopularTracksSection";
import DailyMixesFan from "./DailyMixesFan";
import TopListenedPanel from "./TopListenedPanel";
import HomePageSkeleton from "./HomePageSkeleton";
import {
  usePopular,
  usePopularTracksOnly,
  usePopularTracksAllTime,
} from "../hooks/usePopularTracks";
import { useRecentlyPlayed } from "../hooks/useRecentlyPlayed";
import { useDailyMixes } from "../hooks/useDailyMixes";
import { useDiscoveryFeed } from "../hooks/useDiscoveryFeed";
import ScrollableRow from "@/shared/ui/ScrollableRow";
import { useLikedTracks } from "@/features/library/hooks/useLikedTracks";
import { playerEngine } from "@/features/player";
import type { Track } from "@/shared/types";
import { useTranslation } from "@/languages";
import { useIsContentTransparent } from "@/features/settings/store/customizationStore";
import CoverImage from "@/features/covers/ui/CoverImage";
import SectionHeading from "@/shared/ui/SectionHeading";
import {
  FireFill,
  TrophyFill,
  TimeFill,
  AlbumFill,
  PlaylistFill,
  HeartFill,
  FlashCircleFill,
  SparklesFill,
  MusicLine,
} from "@mingcute/react";
import type { PopularItem } from "../hooks/usePopularTracks";

interface QuickRow {
  key: string;
  title: string;
  artists: string;
  coverUrl: string;
  entry: PopularItem;
}

export default function HomePage() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const hasCustomBg = useIsContentTransparent();
  const { data: likedData, isLoading: likedLoading } = useLikedTracks();

  const { data: popularItems, isLoading: popularLoading } = usePopular(100);
  const { data: popularTracksOnly, isLoading: tracksLoading } =
    usePopularTracksOnly(20);
  const { data: popularTracksAllTime, isLoading: allTimeLoading } =
    usePopularTracksAllTime(20);
  const { data: recentlyPlayed, isLoading: recentLoading } =
    useRecentlyPlayed(20);
  const { data: dailyMixes, isLoading: mixesLoading } = useDailyMixes();

  const popularAlbums =
    popularItems?.filter((it) => it.type === "album") ?? [];
  const popularPlaylists =
    popularItems?.filter((it) => it.type === "playlist") ?? [];

  // A fresh self-hosted deployment has no play graph yet, so the server-side
  // charts and the listening history can both be empty. Fill every editorial
  // row (trending, jump back in, albums, playlists) with catalogue results;
  // the speed dial still reflects real listening history only.
  const needsDiscovery =
    !tracksLoading &&
    !popularLoading &&
    !recentLoading &&
    (popularTracksOnly.length === 0 ||
      popularAlbums.length === 0 ||
      popularPlaylists.length === 0 ||
      (recentlyPlayed?.length ?? 0) === 0);
  const discovery = useDiscoveryFeed(needsDiscovery);

  const isDataLoading =
    tracksLoading ||
    allTimeLoading ||
    popularLoading ||
    recentLoading ||
    likedLoading ||
    mixesLoading ||
    (needsDiscovery && discovery.isLoading);

  const displayTracks =
    popularTracksOnly.length > 0 ? popularTracksOnly : discovery.tracks;
  const displayRecent =
    recentlyPlayed && recentlyPlayed.length > 0
      ? recentlyPlayed
      : discovery.recent;
  const displayAlbums =
    popularAlbums.length > 0 ? popularAlbums : discovery.albums;
  const displayPlaylists =
    popularPlaylists.length > 0 ? popularPlaylists : discovery.playlists;

  // Ambient time-of-day colored glow
  const glowClass = useMemo(() => {
    const hour = new Date().getHours();
    if (hour >= 5 && hour < 12) {
      return "from-amber-500/20 via-orange-500/10 to-transparent";
    } else if (hour >= 12 && hour < 17) {
      return "from-amber-400/20 via-sky-500/10 to-transparent";
    } else if (hour >= 17 && hour < 22) {
      return "from-rose-500/20 via-purple-500/10 to-transparent";
    }
    return "from-indigo-600/25 via-violet-600/15 to-transparent";
  }, []);

  // Speed dial rows: liked songs first, then up to 4 recently played items.
  // History only produces tracks and albums; normalize both to one row shape.
  const quickRecentItems = useMemo(() => {
    const rows: QuickRow[] = [];
    for (const entry of recentlyPlayed || []) {
      if (rows.length >= 4) break;
      if (entry.type === "album") {
        rows.push({
          key: `quick-album-${entry.item.id}`,
          title: entry.item.title,
          artists: entry.item.artist,
          coverUrl: entry.item.coverUrl ?? "",
          entry,
        });
      } else if (entry.type === "track") {
        rows.push({
          key: `quick-track-${entry.item.id}`,
          title: entry.item.title,
          artists: entry.item.artists,
          coverUrl: entry.item.coverUrl ?? "",
          entry,
        });
      }
    }
    return rows;
  }, [recentlyPlayed]);

  const isReady = !isDataLoading;
  const [skeletonExited, setSkeletonExited] = useState(() => !isDataLoading);

  useEffect(() => {
    if (isReady && !skeletonExited) {
      const timer = setTimeout(() => {
        setSkeletonExited(true);
      }, 400);
      return () => clearTimeout(timer);
    }
  }, [isReady, skeletonExited]);

  // Speed dial rows open whatever they name: likes go to the library, albums
  // to their collection page, tracks start an instant radio.
  const openQuickItem = (entry: PopularItem) => {
    if (entry.type === "album") {
      const album = entry.item;
      navigate(
        `/collection?type=album&id=${encodeURIComponent(album.id)}`,
      );
      return;
    }
    if (entry.type === "track") {
      const track = entry.item as Track;
      void playerEngine.playTrack(
        track,
        [track],
        `${track.title} Radio`,
        track.coverUrl,
      );
    }
  };

  const rowClass =
    "flex w-full items-center gap-3 px-3.5 py-[9px] text-left transition-colors duration-150 ease-out hover:bg-bg-hover focus-visible:outline-none focus-visible:bg-bg-hover";

  return (
    <div className="relative h-full w-full overflow-y-auto overflow-x-hidden bg-transparent">

      <div
        data-window-drag
        className="sticky top-0 z-20 h-[32px] w-full shrink-0 select-none pointer-events-auto"
        style={{ marginBottom: "-32px" }}
        aria-hidden="true"
      />
      {!hasCustomBg && (
        <div
          aria-hidden="true"
          className={`pointer-events-none absolute -top-8 -left-8 w-[380px] h-[200px] bg-gradient-to-br ${glowClass} blur-3xl opacity-60`}
        />
      )}

      <div className="relative z-1 grid grid-cols-1 items-start w-full">
        {/* Real Content Layer */}
        {isReady && (
          <div className="col-start-1 row-start-1 w-full pb-[16px]">
            {/* Dashboard: speed dial + daily mixes on the left, top listened on the right.
                Top offset clears the floating window-caption pill (y≤50) so the
                "more detailed" button never sits under it. */}
            <div className="mt-[56px] px-4 md:px-8 grid grid-cols-1 items-start gap-x-10 gap-y-8 lg:grid-cols-[minmax(320px,380px)_minmax(0,1fr)]">
              {/* Left column: speed dial, then the fanned daily mixes deck */}
              <div className="flex flex-col gap-[26px] min-w-0">
                <section>
                  <SectionHeading
                    icon={<FlashCircleFill className="w-[15px] h-[15px] text-amber-400" />}
                    title={t("home.speedDial")}
                  />
                  <div
                    className={`mt-3 overflow-hidden rounded-[18px] border border-border-primary ${
                      hasCustomBg ? "apple-glass-action" : "bg-bg-elevated/40"
                    }`}
                  >
                    <button
                      type="button"
                      onClick={() => navigate("/library/playlist?id=likes")}
                      className={rowClass}
                    >
                      <span className="flex h-[34px] w-[34px] shrink-0 items-center justify-center rounded-[10px] bg-accent-soft text-accent-primary">
                        <HeartFill className="h-[15px] w-[15px]" />
                      </span>
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-[12.5px] font-[550] leading-[1.35] text-text-primary">
                          {t("library.liked_songs")}
                        </span>
                        <span className="block truncate text-[11px] leading-[1.35] text-text-tertiary">
                          {likedData.total}{" "}
                          {likedData.total === 1
                            ? t("library.song")
                            : t("library.songs")}
                        </span>
                      </span>
                    </button>

                    {quickRecentItems.map((row) => (
                      <button
                        key={row.key}
                        type="button"
                        onClick={() => openQuickItem(row.entry)}
                        className={`${rowClass} border-t border-border-alpha-10`}
                      >
                        {row.coverUrl ? (
                          <CoverImage
                            src={row.coverUrl}
                            alt=""
                            className="h-[34px] w-[34px] shrink-0 rounded-[10px] object-cover"
                          />
                        ) : (
                          <span className="flex h-[34px] w-[34px] shrink-0 items-center justify-center rounded-[10px] bg-bg-hover text-text-tertiary">
                            <MusicLine className="h-[15px] w-[15px]" />
                          </span>
                        )}
                        <span className="min-w-0 flex-1">
                          <span className="block truncate text-[12.5px] font-[550] leading-[1.35] text-text-primary">
                            {row.title}
                          </span>
                          <span className="block truncate text-[11px] leading-[1.35] text-text-tertiary">
                            {row.artists}
                          </span>
                        </span>
                      </button>
                    ))}
                  </div>
                </section>

                {/* Daily Mixes as fanned decks that spread on hover. Two decks
                    sit side by side in a scrollable strip (drag or use the
                    arrows); the first shows mixes 1-4, the second 5-8. */}
                {dailyMixes && dailyMixes.length > 0 && (
                  <section>
                    <SectionHeading
                      icon={<SparklesFill className="w-[15px] h-[15px] text-accent-primary" />}
                      title={t("home.dailyMixes")}
                    />
                    <div className="mt-4">
                      <ScrollableRow className="gap-7 pb-1 pt-2 -mx-1 px-1">
                        <div className="shrink-0">
                          <DailyMixesFan mixes={dailyMixes.slice(0, 4)} />
                        </div>
                        {dailyMixes.length > 4 && (
                          <div className="shrink-0">
                            <DailyMixesFan mixes={dailyMixes.slice(4, 8)} />
                          </div>
                        )}
                      </ScrollableRow>
                    </div>
                  </section>
                )}
              </div>

              {/* Right column: the top 4 most listened with play-count bars */}
              <TopListenedPanel />
            </div>

            {/* Editorial discovery rails */}
            {displayTracks.length > 0 && (
              <PopularTracksSection
                title={t("home.whatEveryonesOn")}
                icon={<FireFill className="w-5 h-5 text-amber-500" />}
                items={displayTracks}
                headingMarginTop="mt-[28px]"
              />
            )}

            {displayRecent.length > 0 && (
              <PopularTracksSection
                title={t("home.jumpBackIn")}
                icon={<TimeFill className="w-5 h-5 text-sky-400" />}
                items={displayRecent}
                headingMarginTop="mt-[22px]"
              />
            )}

            {popularTracksAllTime && popularTracksAllTime.length > 0 && (
              <PopularTracksSection
                title={t("home.mostListened")}
                icon={<TrophyFill className="w-5 h-5 text-yellow-500" />}
                items={popularTracksAllTime}
                headingMarginTop="mt-[22px]"
              />
            )}

            {displayAlbums.length > 0 && (
              <PopularTracksSection
                title={t("home.popularAlbums")}
                icon={<AlbumFill className="w-5 h-5 text-emerald-400" />}
                items={displayAlbums}
                headingMarginTop="mt-[22px]"
              />
            )}

            {displayPlaylists.length > 0 && (
              <PopularTracksSection
                title={t("home.popularPlaylists")}
                icon={<PlaylistFill className="w-5 h-5 text-rose-400" />}
                items={displayPlaylists}
                headingMarginTop="mt-[22px]"
              />
            )}
          </div>
        )}

        {/* Direct Crossfade Skeleton Layer */}
        {!skeletonExited && (
          <div
            className={`col-start-1 row-start-1 w-full z-10 transition-opacity duration-300 ease-out ${
              isReady ? "opacity-0 pointer-events-none" : "opacity-100 pointer-events-auto"
            }`}
            onTransitionEnd={() => setSkeletonExited(true)}
          >
            <HomePageSkeleton glowClass={glowClass} />
          </div>
        )}
      </div>
    </div>
  );
}
