import { memo } from "react";
import { Link, useLocation } from "react-router-dom";
import { Home7Fill, Search3Fill, BookmarksFill, Settings4Fill, Music2Fill } from "@mingcute/react";
import { useTranslation } from "@/languages";
import { useModalStore } from "@/features/library";
import { usePlayerStore } from "@/features/player";
import { useCoverSrc } from "@/features/covers";
import { NotificationBell } from "@/features/notifications";
import SleeveEdge from "./SleeveEdge";

interface MobileDockProps {
  searchOpen: boolean;
  onSearchToggle: () => void;
  notificationsOpen: boolean;
  onNotificationsToggle: () => void;
}

/**
 * Phone navigation: one glass bar floating over the wallpaper.
 *
 * The bar is translucent so the cover artwork behind it tints the glass. The
 * active tab is a filled accent pill carrying icon and label together; the
 * inactive tabs collapse to bare icons, so the eye lands on where you are.
 * The centre slot keeps the now-playing sleeve: the thumb reaches it without
 * moving the hand, and it is the way into the full player.
 *
 * Nothing here depends on hover, every target is at least 48px, and each
 * control keeps its label for assistive tech whether or not it is on screen.
 */
function MobileDock({ searchOpen, onSearchToggle, notificationsOpen, onNotificationsToggle }: MobileDockProps) {
  const { pathname } = useLocation();
  const { t } = useTranslation();
  const settingsOpen = useModalStore((state) => state.settingsOpen);
  const toggleSettings = useModalStore((state) => state.toggleSettings);
  const setFullscreen = usePlayerStore((state) => state.setFullscreen);
  // Narrow selectors: the dock stays mounted on every screen, so a whole-store
  // subscription would re-render the whole tab bar on every position tick.
  const currentTrack = usePlayerStore((state) => state.currentTrack);
  const status = usePlayerStore((state) => state.status);
  const fullscreen = usePlayerStore((state) => state.fullscreen);
  const coverSrc = useCoverSrc(currentTrack?.coverUrl ?? undefined);
  const hasTrack = Boolean(currentTrack);
  const isPlaying = status === "playing" || status === "loading";

  const name = (key: string, fallback: string) => t(`common.sidebar.${key}`) || fallback;

  const tabClass = (active: boolean) =>
    `relative flex h-[48px] min-w-[48px] shrink-0 items-center justify-center gap-[6px] rounded-full border-0 cursor-pointer transition-colors duration-150 active:scale-[0.96] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-primary/70 ${
      active
        ? "flex-[2.2] min-w-0 bg-accent-primary text-accent-ink px-[12px]"
        : "flex-1 text-text-secondary px-[8px]"
    }`;

  // Only one destination may own the accent pill. Opening Search or Settings
  // is a mode on top of the current route, so the route tab must step aside;
  // otherwise both get the active share and every label truncates.
  const nowPlayingActive = fullscreen;
  const settingsActive = settingsOpen && !nowPlayingActive;
  const searchActive = searchOpen && !settingsActive && !nowPlayingActive;
  const onRoute = !searchOpen && !settingsOpen && !nowPlayingActive;
  const homeActive = onRoute && (pathname === "/" || pathname === "/home");
  const libraryActive = onRoute && (pathname === "/library" || pathname.startsWith("/library/"));

  return (
    <nav
      aria-label={t("common.navigation") || "Navigation"}
      className="relative mx-[10px] mt-[2px] shrink-0 rounded-[28px] border border-border-alpha-14 bg-bg-panel/25 shadow-e2 backdrop-blur-2xl backdrop-saturate-[150%] md:hidden"
      style={{
        marginBottom:
          "calc(max(env(safe-area-inset-bottom), var(--inset-bottom, 0px)) + 10px)",
      }}
    >
      {/* The edge is clipped to the bar's corners; the nav itself must not
          clip its own contents. */}
      <div className="overflow-hidden rounded-t-[28px]">
        <SleeveEdge orientation="horizontal" />
      </div>

      <div className="flex items-center justify-between gap-[4px] px-[8px] py-[9px]">
        <Link
          to="/"
          aria-label={name("home", "Home")}
          aria-current={homeActive ? "page" : undefined}
          className={tabClass(homeActive)}
        >
          <Home7Fill size={22} className="shrink-0" />
          {homeActive && (
            <span className="min-w-0 truncate text-[12px] font-[500] leading-none">
              {name("home", "Home")}
            </span>
          )}
        </Link>

        <button
          type="button"
          aria-label={name("search", "Search")}
          aria-pressed={searchActive}
          onClick={onSearchToggle}
          className={tabClass(searchActive)}
        >
          <Search3Fill size={22} className="shrink-0" />
          {searchActive && (
            <span className="min-w-0 truncate text-[12px] font-[500] leading-none">
              {name("search", "Search")}
            </span>
          )}
        </button>

        {/* Now playing: the sleeve itself, in the thumb's reach. */}
        <button
          type="button"
          disabled={!hasTrack}
          aria-label={name("now_playing", "Now playing")}
          aria-pressed={fullscreen}
          onClick={() => {
            if (hasTrack) setFullscreen(true);
          }}
          className={tabClass(fullscreen) + (hasTrack ? "" : " opacity-60")}
        >
          {coverSrc ? (
            <img
              src={coverSrc}
              alt=""
              draggable={false}
              className={`shrink-0 rounded-[8px] object-cover transition-transform duration-150 ${
                isPlaying ? "scale-[1.06]" : ""
              } h-[22px] w-[22px]`}
            />
          ) : (
            <Music2Fill size={22} className="shrink-0" />
          )}
          {fullscreen && (
            <span className="min-w-0 truncate text-[12px] font-[500] leading-none">
              {name("now_playing", "Now playing")}
            </span>
          )}
        </button>

        <Link
          to="/library"
          aria-label={name("library", "Library")}
          aria-current={libraryActive ? "page" : undefined}
          className={tabClass(libraryActive)}
        >
          <BookmarksFill size={22} className="shrink-0" />
          {libraryActive && (
            <span className="min-w-0 truncate text-[12px] font-[500] leading-none">
              {name("library", "Library")}
            </span>
          )}
        </Link>

        {/* Notifications: the bell sits in the dock, the panel renders one
            level up in AppFrame: the dock's backdrop-filter would trap the
            panel's fixed positioning inside its own stacking context. */}
        <div
          data-notification-bell
          className="flex h-[48px] flex-1 items-center justify-center"
        >
          <NotificationBell
            open={notificationsOpen}
            onClick={onNotificationsToggle}
            className={notificationsOpen ? "bg-bg-hover" : ""}
          />
        </div>

        <button
          type="button"
          aria-label={name("settings", "Settings")}
          aria-pressed={settingsActive}
          onClick={toggleSettings}
          className={tabClass(settingsActive)}
        >
          <Settings4Fill size={22} className="shrink-0" />
          {settingsActive && (
            <span className="min-w-0 truncate text-[12px] font-[500] leading-none">
              {name("settings", "Settings")}
            </span>
          )}
        </button>
      </div>
    </nav>
  );
}

export default memo(MobileDock);
