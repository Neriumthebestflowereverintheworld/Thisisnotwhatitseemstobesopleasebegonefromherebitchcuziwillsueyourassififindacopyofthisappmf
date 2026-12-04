import {
  Suspense,
  lazy,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useMemo,
  useSyncExternalStore,
} from "react";
import { useLocation, useNavigate } from "react-router-dom";
import { AnimatePresence, motion } from "framer-motion";
import {
  Search3Line,
  CloseCircleFill,
  GridFill,
  Music2Fill,
  User2Fill,
  AlbumFill,
  PlaylistFill,
} from "@mingcute/react";
import Sidebar from "./Sidebar";
import MobileDock from "./MobileNav";
import { NotificationPanel } from "@/features/notifications";
import WindowControls from "./WindowControls";
import { SHIELD_POLYGON } from "./Shield";
import PageTransition from "./PageTransition";
import RightDrawer from "./RightDrawer";
import { useGlobalShortcuts } from "../hooks/useGlobalShortcuts";
import { useDisableButtonFocus } from "../hooks/useDisableButtonFocus";
import { useWindowState } from "../hooks/useWindowState";
import {
  useSearchTracks,
  useSearchAll,
  useSearchArtists,
  useSearchAlbums,
  useSearchPlaylists,
} from "@/features/search/hooks";
import { mediaUrl, toClientTrack, toMaxQualityAvatarUrl } from "@/shared/api";
import { playerEngine, MiniPlayer, usePlayerStore } from "@/features/player";
import SearchResultsList from "@/features/search/ui/SearchResultsList";
import { SearchHistoryList, useSearchHistoryStore } from "@/features/search";
import { useTranslation } from "@/languages";
import { useTheme } from "next-themes";
import {
  AddToPlaylistModal,
  AddToLibraryModal,
  RemoveFromPlaylistModal,
  RemoveFromLibraryModal,
  ImportLikesModal,
  ImportReviewModal,
  CreatePlaylistModal,
  useModalStore,
} from "@/features/library";
import { useCustomizationStore, getBlockStyle } from "@/features/settings/store/customizationStore";
import { UpdateModal, UpdateToastBridge } from "@/features/updater";
import { AnnouncementsPoller, NotificationToasts } from "@/features/notifications";
import { isAndroidApp, setBackHandler } from "@/platform";
import { useStemsPanelStore } from "@/features/stems/store";


// Settings is the heaviest surface in the app (its Storage tab pulls in
// lottie-web and most tabs pull their own charts/lists), so it is only fetched
// once the user actually opens it.
const SettingsModal = lazy(() => import("@/features/settings/ui/SettingsModal"));

// The fullscreen player owns the WebGL (kawarp) background and the lyrics
// engine, so it only ships when it is first opened.
const StemsPanel = lazy(() => import("@/features/stems/StemsPanel"));

const FullscreenPlayer = lazy(() =>
  import("@/features/player/ui/FullscreenPlayer").then((m) => ({ default: m.FullscreenPlayer })),
);

interface AppFrameProps {
  children: React.ReactNode;
}

const RIGHT_DRAWER_WIDTH = 440;
const SIDEBAR_WIDTH = 58;
const SHELL_EDGE_GAP = 12;
const SEARCH_QUERY_CACHE_TTL_MS = 60_000;
const LEGACY_LAYOUT_STORAGE_KEYS = [
  "neritium_right_sidebar",
  "neritium_sidebar_position",
  "neritium_sidebar_width",
  "neritium_queue_popup_open",
] as const;

export default function AppFrame({ children }: AppFrameProps) {
  const location = useLocation();
  const { pathname, search } = location;
  const navigate = useNavigate();
  const { t } = useTranslation();
  const { isEdgeToEdge } = useWindowState();

  const searchOpen = useModalStore((state) => state.searchOpen);
  const [notificationsOpen, setNotificationsOpen] = useState(false);
  const openSearch = useModalStore((state) => state.openSearch);
  const closeSearch = useModalStore((state) => state.closeSearch);
  const toggleSearch = useModalStore((state) => state.toggleSearch);
  const openSettings = useModalStore((state) => state.openSettings);
  const settingsOpen = useModalStore((state) => state.settingsOpen);
  const closeSettings = useModalStore((state) => state.closeSettings);

  // Keep the modal mounted after the first open so its close animation and
  // two-level menu state behave exactly as before the split.
  const [settingsReady, setSettingsReady] = useState(settingsOpen);
  useEffect(() => {
    if (settingsOpen) setSettingsReady(true);
  }, [settingsOpen]);

  const [searchQuery, setSearchQuery] = useState("");
  const [queuePopupOpen, setQueuePopupOpen] = useState(false);
  const [rightDrawerTab, setRightDrawerTabState] = useState<"queue" | "lyrics">(() => {
    if (typeof window === "undefined") return "queue";
    const saved = window.localStorage.getItem("neritium_right_drawer_tab");
    return saved === "queue" || saved === "lyrics" ? saved : "queue";
  });
  const fullscreenPlayerOpen = usePlayerStore((state) => state.fullscreen);
  const setFullscreenPlayerOpen = usePlayerStore((state) => state.setFullscreen);
  const stemsTrack = useStemsPanelStore((state) => state.track);
  const closeStems = useStemsPanelStore((state) => state.close);
  const [fullscreenEffectsReady, setFullscreenEffectsReady] = useState(false);

  useEffect(() => {
    if (pathname === "/settings") {
      openSettings();
      navigate("/", { replace: true });
    }
  }, [pathname, openSettings, navigate]);

  useEffect(() => {
    for (const key of LEGACY_LAYOUT_STORAGE_KEYS) {
      localStorage.removeItem(key);
    }
  }, []);

  const handleQueuePopupToggle = useCallback((open: boolean) => {
    setQueuePopupOpen(open);
  }, []);

  const handleQueuePopupToggleRequest = useCallback(() => {
    setQueuePopupOpen((current) => !current);
  }, []);

  const shouldShowMiniPlayer = useSyncExternalStore(
    playerEngine.subscribe,
    () => {
      const state = playerEngine.getSnapshot();
      return state.currentTrack !== null && state.status !== "idle";
    },
    () => false,
  );

  const hasCurrentTrack = useSyncExternalStore(
    playerEngine.subscribe,
    () => playerEngine.getSnapshot().currentTrack !== null,
    () => false,
  );

  const miniPlayerContainerRef = useRef<HTMLDivElement>(null);
  const appFrameRef = useRef<HTMLDivElement>(null);
  const queueDrawerRef = useRef<HTMLDivElement>(null);
  const searchPopupRef = useRef<HTMLDivElement>(null);
  const mainScrollRef = useRef<HTMLDivElement>(null);
  const prevLocationRef = useRef(pathname + search);

  useEffect(() => {
    if (prevLocationRef.current !== pathname + search) {
      prevLocationRef.current = pathname + search;
      if (searchOpen && searchQuery.trim().length === 0) {
        closeSearch();
      }
    }
  }, [pathname, search, searchOpen, searchQuery, closeSearch]);

  useLayoutEffect(() => {
    if (mainScrollRef.current) {
      mainScrollRef.current.scrollTop = 0;
      const innerScrollables = mainScrollRef.current.querySelectorAll(".overflow-y-auto");
      innerScrollables.forEach((el) => {
        el.scrollTop = 0;
      });
    }
  }, [pathname, search]);

  const updateSearchMask = useCallback(() => {
    const el = searchScrollRef.current;
    if (!el) return;
    const { scrollTop, clientHeight, scrollHeight } = el;
    const showTop = scrollTop > 1;
    const showBottom = scrollTop + clientHeight < scrollHeight - 1;

    let stops = "";
    if (showTop) stops += "transparent 0%, black 7%, ";
    else stops += "black 0%, black 7%, ";
    if (showBottom) stops += "black 93%, transparent 100%";
    else stops += "black 93%, black 100%";

    setSearchScrollMask(`linear-gradient(to bottom, ${stops})`);
  }, []);

  useEffect(() => {
    if (!searchOpen) {
      const timeoutId = setTimeout(() => {
        setSearchQuery("");
      }, SEARCH_QUERY_CACHE_TTL_MS);
      return () => clearTimeout(timeoutId);
    }
    const id = requestAnimationFrame(updateSearchMask);
    requestAnimationFrame(() => searchInputRef.current?.focus());
    return () => cancelAnimationFrame(id);
  }, [searchOpen, updateSearchMask]);

  const sidebarRef = useRef<HTMLDivElement>(null);
  const searchScrollRef = useRef<HTMLDivElement>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);

  type SearchFilterKey = "all" | "tracks" | "artists" | "albums" | "playlists";
  const filterKeys: SearchFilterKey[] = [
    "all",
    "tracks",
    "artists",
    "albums",
    "playlists",
  ];
  const filterLabels: Record<SearchFilterKey, string> = {
    all: t("common.all"),
    tracks: t("common.songs"),
    artists: t("common.artists"),
    albums: t("common.albums"),
    playlists: t("common.playlists"),
  };

  const [activeFilter, setActiveFilter] = useState<SearchFilterKey>("all");
  const isAllSearchFilter = activeFilter === "all";
  const isTrackSearchFilter = activeFilter === "tracks";
  const isArtistSearchFilter = activeFilter === "artists";
  const isAlbumSearchFilter = activeFilter === "albums";
  const isPlaylistSearchFilter = activeFilter === "playlists";
  const hasSearchQuery = searchQuery.trim().length > 0;
  const isFullscreenRoute = pathname === "/player";
  const isFullscreenPlayer = isFullscreenRoute || fullscreenPlayerOpen;
  // The shell silhouette is window chrome, not a layout: maximized/fullscreen/
  // mobile stays edge-to-edge so the app always fills the screen.
  const windowForm = useCustomizationStore((s) => s.windowForm);
  const linerWindow = !isEdgeToEdge && !isFullscreenPlayer && windowForm === "liner";
  const shieldWindow = !isEdgeToEdge && !isFullscreenPlayer && windowForm === "shield";
  const shellChildrenRef = useRef<React.ReactNode>(null);
  if (!isFullscreenRoute) {
    shellChildrenRef.current = children;
  }
  const isRightDrawerOpen =
    queuePopupOpen && !searchOpen && !isFullscreenPlayer;

  const openFullscreenPlayer = useCallback(() => {
    setFullscreenPlayerOpen(true);
  }, []);

  const closeFullscreenPlayer = useCallback(() => {
    setFullscreenPlayerOpen(false);
  }, []);

  const handleCloseFullscreen = useCallback(() => {
    if (fullscreenPlayerOpen) {
      setFullscreenPlayerOpen(false);
    } else if (isFullscreenRoute) {
      navigate("/", { replace: true });
    }
  }, [fullscreenPlayerOpen, isFullscreenRoute, navigate]);

  useEffect(() => {
    if (isFullscreenPlayer && !hasCurrentTrack) {
      handleCloseFullscreen();
    }
  }, [isFullscreenPlayer, hasCurrentTrack, handleCloseFullscreen]);

  const setRightDrawerTab = useCallback((tab: "queue" | "lyrics") => {
    setRightDrawerTabState(tab);
    localStorage.setItem("neritium_right_drawer_tab", tab);
  }, []);

  const openRightPanel = useCallback(
    (tab: "queue" | "lyrics") => {
      setRightDrawerTab(tab);
      setQueuePopupOpen(true);
    },
    [setRightDrawerTab],
  );
  const closeRightPanel = useCallback(() => setQueuePopupOpen(false), []);

  const isBackNavigableRoute =
    pathname === "/artist" ||
    pathname === "/library/playlist" ||
    pathname === "/collection";
  const handleEscapeFallback = useCallback(() => {
    if (queuePopupOpen || searchOpen || isFullscreenPlayer) return false;
    if (!isBackNavigableRoute) return false;
    if (window.history.length > 1) navigate(-1);
    else navigate("/library");
    return true;
  }, [isBackNavigableRoute, queuePopupOpen, searchOpen, isFullscreenPlayer, navigate]);

  useDisableButtonFocus();

  // Android system back: close the topmost surface first, then navigate back,
  // then let the native activity finish. Registered through the platform bridge.
  useEffect(() => {
    setBackHandler(() => {
      if (settingsOpen) {
        closeSettings();
        return true;
      }
      if (searchOpen) {
        closeSearch();
        return true;
      }
      if (queuePopupOpen) {
        setQueuePopupOpen(false);
        return true;
      }
      if (isFullscreenPlayer) {
        handleCloseFullscreen();
        return true;
      }
      if (pathname !== "/" && pathname !== "/library") {
        navigate(-1);
        return true;
      }
      if (pathname === "/library" && window.history.length > 1) {
        navigate(-1);
        return true;
      }
      return false;
    });
    return () => setBackHandler(null);
  }, [
    settingsOpen,
    closeSettings,
    searchOpen,
    closeSearch,
    queuePopupOpen,
    isFullscreenPlayer,
    handleCloseFullscreen,
    pathname,
    navigate,
  ]);

  useGlobalShortcuts({
    searchOpen,
    openSearch,
    closeSearch,
    rightPanelOpen: queuePopupOpen,
    rightPanelTab: rightDrawerTab,
    openRightPanel,
    closeRightPanel,
    fullscreenOpen: isFullscreenPlayer,
    openFullscreen: openFullscreenPlayer,
    closeFullscreen: handleCloseFullscreen,
    onEscapeFallback: handleEscapeFallback,
  });
  const [searchScrollMask, setSearchScrollMask] = useState(
    "linear-gradient(to bottom, black 0%, black 100%)",
  );
  const addHistoryItem = useSearchHistoryStore((state) => state.addItem);
  const historyItems = useSearchHistoryStore((state) => state.items);
  const {
    items: allResults,
    loading: allLoading,
    hasLoaded: allHasLoaded,
    runNow: runAllSearchNow,
    partialWarning,
    error: allError,
  } = useSearchAll(searchQuery, {
    enabled: searchOpen && isAllSearchFilter,
    limit: 20,
    debounceMs: 320,
  });

  const {
    tracks: trackResults,
    loading: trackLoading,
    hasLoaded: trackHasLoaded,
    runNow: runTrackSearchNow,
    error: trackError,
  } = useSearchTracks(searchQuery, {
    enabled: searchOpen && isTrackSearchFilter,
    limit: 20,
    debounceMs: 320,
  });

  const {
    artists: artistResults,
    loading: artistLoading,
    hasLoaded: artistHasLoaded,
    runNow: runArtistSearchNow,
    error: artistError,
  } = useSearchArtists(searchQuery, {
    enabled: searchOpen && isArtistSearchFilter,
    limit: 20,
    debounceMs: 320,
  });

  const {
    albums: albumResults,
    loading: albumLoading,
    hasLoaded: albumHasLoaded,
    runNow: runAlbumSearchNow,
    error: albumError,
  } = useSearchAlbums(searchQuery, {
    enabled: searchOpen && isAlbumSearchFilter,
    limit: 20,
    debounceMs: 320,
  });

  const {
    playlists: playlistResults,
    loading: playlistLoading,
    hasLoaded: playlistHasLoaded,
    runNow: runPlaylistSearchNow,
    error: playlistError,
  } = useSearchPlaylists(searchQuery, {
    enabled: searchOpen && isPlaylistSearchFilter,
    limit: 20,
    debounceMs: 320,
  });

  const searchResults = useMemo(() => {
    if (isAllSearchFilter) {
      return allResults.map((item: any) => {
        const coverUrl = item.cover
          ? mediaUrl(item.cover.url)
          : (item.coverUrl ?? "");
        if (item.type === "track") {
          const clientTrack = toClientTrack(item);
          return {
            ...clientTrack,
            ...item,
            _type: "track",
            coverUrl: clientTrack.coverUrl || coverUrl,
            artists: clientTrack.artists,
            artistId: clientTrack.artistId,
            artistList: clientTrack.artistList,
          };
        }
        if (item.type === "artist") {
          return {
            ...item,
            _type: "artist",
            title: item.name,
            coverUrl: toMaxQualityAvatarUrl(coverUrl),
            artists: "",
          };
        }
        if (item.type === "album") {
          return {
            ...item,
            _type: "album",
            coverUrl,
            artists: Array.isArray(item.artists)
              ? item.artists.map((a: any) => a.name).join(", ")
              : (item.artists ?? ""),
            artistId: item.artists?.[0]?.id,
            artistList: Array.isArray(item.artists)
              ? item.artists.map((a: any) => ({ id: a.id, name: a.name }))
              : undefined,
          };
        }
        return {
          ...item,
          _type: item.type,
          coverUrl,
          artists: item.author ?? item.artists ?? "",
          artistId: item.artists?.[0]?.id,
          artistList: Array.isArray(item.artists)
            ? item.artists.map((a: any) => ({ id: a.id, name: a.name }))
            : undefined,
        };
      });
    }
    if (isTrackSearchFilter)
      return trackResults.map((t: any) => {
        const clientTrack = toClientTrack(t);
        return {
          ...clientTrack,
          ...t,
          _type: "track",
          coverUrl:
            clientTrack.coverUrl ||
            (t.cover ? mediaUrl(t.cover.url) : (t.coverUrl ?? "")),
          artists: clientTrack.artists,
          artistId: clientTrack.artistId,
          artistList: clientTrack.artistList,
        };
      });
    if (isArtistSearchFilter)
      return artistResults.map((a: any) => ({
        ...a,
        _type: "artist",
        title: a.name,
        coverUrl: toMaxQualityAvatarUrl(a.cover ? mediaUrl(a.cover.url) : (a.coverUrl ?? "")),
      }));
    if (isAlbumSearchFilter)
      return albumResults.map((a: any) => ({
        ...a,
        _type: "album",
        coverUrl: a.cover ? mediaUrl(a.cover.url) : (a.coverUrl ?? ""),
        artists: Array.isArray(a.artists)
          ? a.artists.map((ar: any) => ar.name).join(", ")
          : (a.artists ?? ""),
        artistId: a.artists?.[0]?.id,
        artistList: Array.isArray(a.artists)
          ? a.artists.map((ar: any) => ({ id: ar.id, name: ar.name }))
          : undefined,
      }));
    if (isPlaylistSearchFilter)
      return playlistResults.map((p: any) => ({
        ...p,
        _type: "playlist",
        coverUrl: p.cover ? mediaUrl(p.cover.url) : (p.coverUrl ?? ""),
      }));
    return [];
  }, [
    isAllSearchFilter,
    isTrackSearchFilter,
    isArtistSearchFilter,
    isAlbumSearchFilter,
    isPlaylistSearchFilter,
    allResults,
    trackResults,
    artistResults,
    albumResults,
    playlistResults,
  ]);

  const searchLoading = isAllSearchFilter
    ? allLoading
    : isTrackSearchFilter
      ? trackLoading
      : isArtistSearchFilter
        ? artistLoading
        : isAlbumSearchFilter
          ? albumLoading
          : playlistLoading;

  const searchHasLoaded = isAllSearchFilter
    ? allHasLoaded
    : isTrackSearchFilter
      ? trackHasLoaded
      : isArtistSearchFilter
        ? artistHasLoaded
        : isAlbumSearchFilter
          ? albumHasLoaded
          : playlistHasLoaded;

  const isSearchEmpty =
    searchQuery.trim().length >= 2 &&
    !searchLoading &&
    searchHasLoaded &&
    searchResults.length === 0;

  const searchError =
    (isAllSearchFilter
      ? allError
      : isTrackSearchFilter
        ? trackError
        : isArtistSearchFilter
          ? artistError
          : isAlbumSearchFilter
            ? albumError
            : playlistError) ?? null;

  const runSearchNow = () => {
    if (isAllSearchFilter) {
      runAllSearchNow();
      return;
    }
    if (isTrackSearchFilter) runTrackSearchNow();
    if (isArtistSearchFilter) runArtistSearchNow();
    if (isAlbumSearchFilter) runAlbumSearchNow();
    if (isPlaylistSearchFilter) runPlaylistSearchNow();
  };

  useEffect(() => {
    if (isFullscreenPlayer) {
      setQueuePopupOpen(false);
      closeSearch();
    }
  }, [isFullscreenPlayer, closeSearch]);

  useEffect(() => {
    const onGlobalPointerDown = (event: MouseEvent) => {
      const target = event.target as Node | null;
      if (!target) {
        return;
      }
      if (
        target instanceof Element &&
        (target.closest("[data-dialog-container]") ||
          target.closest("[data-dialog-backdrop]") ||
          target.closest("[data-dropdown-menu]"))
      ) {
        return;
      }
      if (searchOpen) {
        if (searchPopupRef.current?.contains(target)) {
          return;
        }
        if (miniPlayerContainerRef.current?.contains(target)) {
          return;
        }
        if (sidebarRef.current?.contains(target)) {
          return;
        }
        closeSearch();
      }
      if (queuePopupOpen) {
        if (queueDrawerRef.current?.contains(target)) {
          return;
        }
        if (miniPlayerContainerRef.current?.contains(target)) {
          return;
        }
        if (sidebarRef.current?.contains(target)) {
          return;
        }
        if (
          event.clientY <= 32 ||
          (target instanceof Element && target.closest("[data-window-drag]"))
        ) {
          return;
        }
        if (queuePopupOpen) {
          handleQueuePopupToggle(false);
        }
      }
    };

    document.addEventListener("mousedown", onGlobalPointerDown, true);
    return () => {
      document.removeEventListener("mousedown", onGlobalPointerDown, true);
    };
  }, [searchOpen, queuePopupOpen, handleQueuePopupToggle]);

  const handleSearchToggle = useCallback(() => {
    toggleSearch();
  }, [toggleSearch]);

  const handlePlayFromSearch = useCallback(
    (track: any) => {
      playerEngine.primeUserGesture();
      if (!track) {
        return;
      }
      const durationMs = track.durationMs ?? track.duration_ms;
      const durationStr = durationMs
        ? `${Math.floor(durationMs / 60000)}:${Math.floor(
            (durationMs % 60000) / 1000,
          )
            .toString()
            .padStart(2, "0")}`
        : "";
      addHistoryItem({
        id: track.id,
        type: "track",
        title: track.title,
        subtitle: track.artists,
        coverUrl: track.coverUrl,
        explicit: track.explicit,
        duration: durationStr,
        durationMs,
        itemData: track,
      });
      void playerEngine.playTrack(
        track,
        [track],
        `${track.title} Radio`,
        track.coverUrl,
      );
      // Choosing a song ends the search task; the surrounding page (and its
      // mini player) is the next thing the user should see.
      closeSearch();
    },
    [addHistoryItem, closeSearch],
  );

  const handleNavigateItem = useCallback(
    (it: any) => {
      closeSearch();
      if (
        it._type === "artist" ||
        it.followers !== undefined ||
        activeFilter === "artists"
      ) {
        addHistoryItem({
          id: it.id,
          type: "artist",
          title: it.name || it.title,
          subtitle: t("common.artists"),
          coverUrl: it.coverUrl,
          itemData: it,
        });
        navigate(`/artist?id=${encodeURIComponent(it.id)}`);
      } else if (
        it._type === "playlist" ||
        it.owner !== undefined ||
        activeFilter === "playlists"
      ) {
        addHistoryItem({
          id: it.id,
          type: "playlist",
          title: it.name || it.title,
          subtitle: it.author || it.owner || t("common.playlists"),
          coverUrl: it.coverUrl,
          itemData: it,
        });
        navigate(`/collection?type=playlist&id=${encodeURIComponent(it.id)}`);
      } else if (
        it._type === "album" ||
        it.totalTracks !== undefined ||
        it.total_tracks !== undefined ||
        activeFilter === "albums"
      ) {
        addHistoryItem({
          id: it.id,
          type: "album",
          title: it.name || it.title,
          subtitle: it.artists || it.artist || t("common.albums"),
          coverUrl: it.coverUrl,
          itemData: it,
        });
        navigate(`/collection?type=album&id=${encodeURIComponent(it.id)}`);
      }
    },
    [activeFilter, closeSearch, navigate, addHistoryItem, t],
  );

  const submitSearchQuery = useCallback(
    (queryToSubmit: string) => {
      const trimmed = queryToSubmit.trim();
      if (!trimmed) return;
      addHistoryItem({
        id: `query:${trimmed.toLowerCase()}`,
        type: "query",
        title: trimmed,
      });
    },
    [addHistoryItem],
  );

  const handleSelectHistoryQuery = useCallback(
    (queryText: string) => {
      setSearchQuery(queryText);
      submitSearchQuery(queryText);
      searchInputRef.current?.focus();
    },
    [submitSearchQuery],
  );

  const { resolvedTheme } = useTheme();
  const isDark =
    resolvedTheme
      ? resolvedTheme === "dark"
      : typeof document !== "undefined" &&
        (document.documentElement.getAttribute("data-theme") === "dark" ||
          (!document.documentElement.getAttribute("data-theme") &&
            window.matchMedia?.("(prefers-color-scheme: dark)")?.matches));
  const backgroundImage = useCustomizationStore((s) => s.backgroundImage);
  const backgroundBlur = useCustomizationStore((s) => s.backgroundBlur);
  const backgroundDim = useCustomizationStore((s) => s.backgroundDim);
  const backgroundOpacity = useCustomizationStore((s) => s.backgroundOpacity);
  const contentViewConfig = useCustomizationStore((s) => s.contentView);

  const hasCustomBg = Boolean(backgroundImage);

  const mainStyle = useMemo(
    () => getBlockStyle(contentViewConfig, isDark, hasCustomBg),
    [contentViewConfig, isDark, hasCustomBg],
  );

  return (
    <div
      ref={appFrameRef}
      data-custom-bg={hasCustomBg ? "true" : undefined}
      className="relative h-full w-full"
    >
      <div
        className={`safe-area-shell isolate relative flex h-full w-full overflow-hidden flex-col md:flex-row ${
          isEdgeToEdge ? "gap-0 p-0" : linerWindow ? "gap-2 p-2" : "gap-2 p-9"
        } bg-bg-canvas ${shieldWindow ? "shield-window" : ""} ${linerWindow ? "rounded-5xl overflow-hidden" : ""}`}
        style={
          shieldWindow
            ? { clipPath: SHIELD_POLYGON, padding: "36px" }
            : undefined
        }
        onScroll={(e) => {
          if (e.currentTarget.scrollLeft !== 0) e.currentTarget.scrollLeft = 0;
          if (e.currentTarget.scrollTop !== 0) e.currentTarget.scrollTop = 0;
        }}
      >
      {hasCustomBg && backgroundImage && (
        <div
          className={`absolute inset-0 z-0 pointer-events-none overflow-hidden ${
            linerWindow ? "rounded-5xl" : "rounded-none"
          }`}
          aria-hidden="true"
        >
          <img
            src={backgroundImage}
            alt=""
            className="w-full h-full object-cover select-none"
            style={{
              filter: backgroundBlur > 0 ? `blur(${backgroundBlur}px)` : undefined,
              opacity: backgroundOpacity / 100,
              transform: backgroundBlur > 0 ? "scale(1.05)" : undefined,
            }}
          />
          {backgroundDim > 0 && (
            <div
              className="absolute inset-0 bg-black"
              style={{ opacity: (backgroundDim / 100) * (backgroundOpacity / 100) }}
            />
          )}
        </div>
      )}

      <aside
        ref={sidebarRef}
        className="hidden h-full w-[60px] shrink-0 md:block"
      >
        <Sidebar
          searchOpen={searchOpen}
          onSearchToggle={handleSearchToggle}
          isEdgeToEdge={isEdgeToEdge}
          windowForm={windowForm}
        />
      </aside>

      <div className="relative z-[1] flex min-h-0 min-w-0 flex-1 flex-col gap-2 overflow-hidden">
        <main
          data-custom-bg={hasCustomBg ? "true" : undefined}
          className={`flex-1 min-w-0 flex flex-col relative h-full ${
            linerWindow ? "rounded-[28px]" : "rounded-none"
          } ${hasCustomBg ? "" : "bg-bg-primary"} ${
            isEdgeToEdge
              ? ""
              : "border border-border-primary/60 shadow-e1"
          } overflow-hidden`}
          style={mainStyle}
        >
          <div
            ref={mainScrollRef}
            className={`h-full ${
              searchOpen || isFullscreenPlayer
                ? "overflow-hidden"
                : "overflow-y-auto"
            }`}
          >

            <PageTransition>
              {isFullscreenRoute ? shellChildrenRef.current : children}
            </PageTransition>
          </div>

          <AnimatePresence>
            {searchOpen && (
              <motion.div
                initial={{ opacity: 0 }}
                animate={{ opacity: 1 }}
                exit={{ opacity: 0 }}
                transition={{ duration: 0.18, ease: [0.16, 1, 0.3, 1] }}
                className="absolute inset-0 bg-black/25 backdrop-blur-[3px] pointer-events-auto z-[30]"
                onClick={() => closeSearch()}
              />
            )}
          </AnimatePresence>

          {!isFullscreenPlayer && (
            <AnimatePresence initial={false}>
              {isRightDrawerOpen && (
                <motion.aside
                  key="right-drawer"
                  ref={queueDrawerRef}
                  initial={{ x: RIGHT_DRAWER_WIDTH }}
                  animate={{ x: 0 }}
                  exit={{ x: RIGHT_DRAWER_WIDTH }}
                  transition={{ duration: 0.28, ease: [0.22, 1, 0.36, 1] }}
                  className="pointer-events-auto absolute inset-y-0 right-0 z-[50] w-full sm:w-[440px]"
                >
                  <RightDrawer
                    activeTab={rightDrawerTab}
                    onTabChange={setRightDrawerTab}
                    onClose={closeRightPanel}
                  />
                </motion.aside>
              )}
            </AnimatePresence>
          )}
        </main>

        {shouldShowMiniPlayer && (
          <div
            ref={miniPlayerContainerRef}
            // Above the right drawer (z-50) so the player's volume/speed/queue
            // popups, which live in this stacking context, aren't hidden by it.
            className="relative z-[55] w-full shrink-0"
          >
            <MiniPlayer
              embedded
              isEdgeToEdge={isEdgeToEdge}
              onQueueOpenChange={handleQueuePopupToggle}
              onQueueToggle={handleQueuePopupToggleRequest}
              onFullscreenOpen={openFullscreenPlayer}
            />
          </div>
        )}

      </div>

      <AnimatePresence initial={false}>
        {fullscreenPlayerOpen ? (
          <motion.div
            key="fullscreen-player-overlay"
            data-theme="dark"
            initial={{ y: "100%" }}
            animate={{ y: 0 }}
            exit={{ y: "100%" }}
            transition={{ duration: 0.28, ease: [0.22, 1, 0.36, 1] }}
            onAnimationComplete={() => setFullscreenEffectsReady(fullscreenPlayerOpen)}
            className="dark absolute inset-0 z-[70] overflow-hidden bg-bg-primary will-change-transform"
          >
            <Suspense fallback={null}>
              <FullscreenPlayer
                onClose={closeFullscreenPlayer}
                effectsReady={fullscreenEffectsReady}
              />
            </Suspense>
          </motion.div>
        ) : isFullscreenRoute ? (
          <div data-theme="dark" className="dark absolute inset-0 z-[70] overflow-hidden bg-bg-primary">
            {children}
          </div>
        ) : null}
      </AnimatePresence>

      <AnimatePresence>
        {searchOpen && (
          <motion.div
            key="search-popup-wrapper"
            ref={searchPopupRef}
            initial={{ opacity: 0, y: -12, scale: 0.99 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: -12, scale: 0.99 }}
            transition={{ duration: 0.18, ease: [0.16, 1, 0.3, 1] }}
            className="search-popup-wrapper absolute right-0 z-[60] flex flex-col items-center pointer-events-none"
          >
            {/* 1. Search Input Island */}
            <div
              className="w-[min(660px,calc(100vw-72px))] max-md:w-[calc(100vw-16px)] h-[54px] rounded-[8px] pointer-events-auto flex items-center px-[18px] gap-[14px] bg-bg-panel/95 border border-border-primary/50 backdrop-blur-2xl"
            >
              <span className="shrink-0 flex items-center justify-center text-text-tertiary">
                <AnimatePresence mode="wait" initial={false}>
                  {searchLoading ? (
                    <motion.span
                      key="loader"
                      initial={{ opacity: 0, scale: 0.8 }}
                      animate={{ opacity: 1, scale: 1 }}
                      exit={{ opacity: 0, scale: 0.8 }}
                      transition={{ duration: 0.1 }}
                      className="inline-block h-[17px] w-[17px] rounded-full border-[1.5px] border-text-secondary border-t-transparent animate-spin"
                      aria-hidden="true"
                    />
                  ) : (
                    <motion.span
                      key="icon"
                      initial={{ opacity: 0, scale: 0.8 }}
                      animate={{ opacity: 1, scale: 1 }}
                      exit={{ opacity: 0, scale: 0.8 }}
                      transition={{ duration: 0.1 }}
                      className="inline-flex text-text-tertiary"
                    >
                      <Search3Line size={19} />
                    </motion.span>
                  )}
                </AnimatePresence>
              </span>

              <input
                ref={searchInputRef}
                type="text"
                placeholder={t("common.search")}
                autoFocus
                value={searchQuery}
                onChange={(event) => setSearchQuery(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === "Enter") {
                    event.preventDefault();
                    submitSearchQuery(searchQuery);
                    runSearchNow();
                  }
                }}
                className="w-full flex-1 bg-transparent border-none outline-none text-text-primary text-[15px] placeholder:text-text-tertiary font-[400] tracking-[-0.01em]"
                style={{
                  fontFamily: "var(--font-inter), sans-serif",
                  lineHeight: "1.2",
                }}
              />

              {/* Right: Appearing clear button */}
              <AnimatePresence>
                {searchQuery.length > 0 && (
                  <motion.button
                    key="clear-btn"
                    initial={{ opacity: 0, scale: 0.85 }}
                    animate={{ opacity: 1, scale: 1 }}
                    exit={{ opacity: 0, scale: 0.85 }}
                    transition={{ duration: 0.12 }}
                    type="button"
                    aria-label="Clear search"
                    onClick={() => {
                      setSearchQuery("");
                      searchInputRef.current?.focus();
                    }}
                    className="shrink-0 text-text-tertiary hover:text-text-primary transition-colors border-none bg-transparent p-0 flex items-center justify-center cursor-pointer rounded-full focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-primary/60"
                  >
                    <CloseCircleFill size={18} />
                  </motion.button>
                )}
              </AnimatePresence>
            </div>

            <AnimatePresence mode="wait">
              {hasSearchQuery ? (
                <motion.div
                  key="search-results-island"
                  initial={{ opacity: 0, y: -6, scale: 0.99 }}
                  animate={{ opacity: 1, y: 0, scale: 1 }}
                  exit={{ opacity: 0, y: -6, scale: 0.99 }}
                  transition={{ duration: 0.1, ease: [0.16, 1, 0.3, 1] }}
                  className="w-[min(660px,calc(100vw-72px))] max-md:w-[calc(100vw-16px)] mt-[8px] h-[500px] max-h-[500px] max-md:h-[calc(100dvh-120px)] max-md:max-h-[calc(100dvh-120px)] rounded-[8px] pointer-events-auto flex flex-col overflow-hidden bg-bg-panel/95 border border-border-primary/50 backdrop-blur-2xl"
                >
                  <div className="flex gap-[6px] px-[14px] pt-[12px] pb-[6px] shrink-0 overflow-x-auto">
                    {filterKeys.map((key) => {
                      const label = filterLabels[key];
                      const isActive = activeFilter === key;
                      let Icon = GridFill;
                      if (key === "tracks") Icon = Music2Fill;
                      else if (key === "artists") Icon = User2Fill;
                      else if (key === "albums") Icon = AlbumFill;
                      else if (key === "playlists") Icon = PlaylistFill;

                      return (
                        <button
                          key={key}
                          type="button"
                          onClick={() => setActiveFilter(key)}
                          className={`
                            relative flex items-center gap-[6px] px-[13px] py-[6px] rounded-full text-[12.5px] transition-colors border-none bg-transparent cursor-pointer select-none shrink-0 focus-visible:outline-none focus-visible:ring-4 focus-visible:ring-accent-soft
                            ${
                              isActive
                                ? "text-accent-primary font-[600]"
                                : "text-text-secondary font-[500] hover:text-text-primary hover:bg-bg-hover"
                            }
                          `}
                          style={{
                            fontFamily: "var(--font-inter), sans-serif",
                            lineHeight: "1.2",
                          }}
                        >
                          {isActive && (
                            <motion.div
                              layoutId="activeFilterPill"
                              className="absolute inset-0 rounded-full bg-accent-soft shadow-[inset_0_0_0_1px_color-mix(in_oklab,var(--accent-primary)_18%,transparent)] pointer-events-none z-0"
                              transition={{
                                type: "spring",
                                stiffness: 450,
                                damping: 35,
                              }}
                            />
                          )}
                          <span className="relative z-[1] flex items-center gap-[7px]">
                            <Icon size={15} />
                            <span>{label}</span>
                          </span>
                        </button>
                      );
                    })}
                  </div>

                  <div className="relative flex-1 min-h-0 overflow-hidden">
                    <AnimatePresence mode="wait">
                      {isSearchEmpty ? (
                        <motion.div
                          key="search-empty"
                          initial={{ opacity: 0 }}
                          animate={{ opacity: 1 }}
                          exit={{ opacity: 0 }}
                          transition={{ duration: 0.08 }}
                          className="flex h-full flex-col items-center justify-center gap-[6px] px-[20px] text-center"
                        >
                          <p
                            className="m-0 text-[14px] text-text-primary font-medium"
                            style={{
                              fontFamily: "var(--font-inter), sans-serif",
                            }}
                          >
                            {searchError
                              ? "Search is unavailable"
                              : t("common.no_results")}
                          </p>
                          <p
                            className="m-0 text-[12px] text-text-tertiary"
                            style={{
                              fontFamily: "var(--font-inter), sans-serif",
                            }}
                          >
                            {searchError
                              ? searchError.message ||
                                "Please try again shortly."
                              : t("common.try_another_search")}
                          </p>
                        </motion.div>
                      ) : searchResults.length > 0 ? (
                        <motion.div
                          key={`search-results-${activeFilter}`}
                          initial={{ opacity: 0 }}
                          animate={{ opacity: 1 }}
                          exit={{ opacity: 0 }}
                          transition={{ duration: 0.08 }}
                          className="h-full w-full"
                        >
                          <SearchResultsList
                            items={searchResults}
                            isArtistSearchFilter={isArtistSearchFilter}
                            isPlaylistSearchFilter={isPlaylistSearchFilter}
                            onPlayFromSearch={handlePlayFromSearch}
                            onNavigateItem={handleNavigateItem}
                            onScroll={updateSearchMask}
                            scrollRef={searchScrollRef}
                            maskStyle={{
                              WebkitMaskImage: searchScrollMask,
                              maskImage: searchScrollMask,
                            }}
                            partialWarning={partialWarning}
                          />
                        </motion.div>
                      ) : null}
                    </AnimatePresence>
                  </div>
                </motion.div>
              ) : historyItems.length > 0 ? (
                <motion.div
                  key="search-history-island"
                  initial={{ opacity: 0, y: -6, scale: 0.99 }}
                  animate={{ opacity: 1, y: 0, scale: 1 }}
                  exit={{ opacity: 0, y: -6, scale: 0.99 }}
                  transition={{ duration: 0.1, ease: [0.16, 1, 0.3, 1] }}                    className="w-[min(660px,calc(100vw-72px))] max-md:w-[calc(100vw-16px)] mt-[8px] max-h-[480px] max-md:max-h-[calc(100dvh-120px)] h-auto rounded-[8px] pointer-events-auto flex flex-col overflow-hidden bg-bg-panel/95 border border-border-primary/50 backdrop-blur-2xl"
                >
                  <SearchHistoryList
                    onSelectQuery={handleSelectHistoryQuery}
                    onPlayTrack={handlePlayFromSearch}
                    onNavigateItem={handleNavigateItem}
                    onScroll={updateSearchMask}
                    scrollRef={searchScrollRef}
                    maskStyle={{
                      WebkitMaskImage: searchScrollMask,
                      maskImage: searchScrollMask,
                    }}
                  />
                </motion.div>
              ) : null}
            </AnimatePresence>
        </motion.div>
      )}      </AnimatePresence>


      {stemsTrack && (
        <Suspense fallback={null}>
          <StemsPanel track={stemsTrack} onClose={closeStems} />
        </Suspense>
      )}

      <MobileDock
        searchOpen={searchOpen}
        onSearchToggle={handleSearchToggle}
        notificationsOpen={notificationsOpen}
        onNotificationsToggle={() => setNotificationsOpen((v) => !v)}
      />
      {/* The panel lives outside the dock: the dock's backdrop-filter creates
          a stacking context that would trap a fixed-position panel. */}
      <NotificationPanel
        open={notificationsOpen}
        onClose={() => setNotificationsOpen(false)}
        variant="dock"
      />

      <AddToPlaylistModal />
      <AddToLibraryModal />
      <RemoveFromPlaylistModal />
      <RemoveFromLibraryModal />
      <ImportLikesModal />
      <CreatePlaylistModal />
      <ImportReviewModal />
      {settingsReady && (
        <Suspense fallback={null}>
          <SettingsModal />
        </Suspense>
      )}
      <UpdateModal />
      <UpdateToastBridge />
      <NotificationToasts />
      <AnnouncementsPoller />
      <WindowControls
        isFullscreen={isFullscreenPlayer}
        style={{
          // the shield's 36px chrome band puts the controls below the top tabs;
          // the rounded form keeps them in the page's drag strip like liner did
          top: linerWindow ? 18 : isFullscreenPlayer || isEdgeToEdge ? 12 : 46,
          right: linerWindow ? 18 : isFullscreenPlayer || isEdgeToEdge ? 12 : 46,
          transition: "all 0.28s cubic-bezier(0.22, 1, 0.36, 1)",
          zIndex: 80,
        }}
      />
      </div>
    </div>
  );
}
