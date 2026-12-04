import {
  useCallback,
  useEffect,
  createElement,
  useRef,
  useState,
} from "react";
import { useNavigate } from "react-router-dom";
import { shouldReleaseTopPin, startsPinnedToTop } from "./lyricsTopPin";
import { usePlayerState } from "../hooks/usePlayerState";
import { playerEngine } from "../engine/playerEngine";
import {
  useLyricsStore,
  braccatoThemeCss,
} from "@/features/lyrics";
import { AnimatePresence, motion } from "framer-motion";
import { PlayerUiElements } from "./PlayerUiElements";
import { DownLine, FilmLine } from "@mingcute/react";
import { preloadCoverArt, useCoverSrc } from "@/features/covers";
import "@braccato/core/element";
import "@braccato/core/styles/variables.css";
import "@braccato/core/styles/lyrics.css";
import "@braccato/core/styles/instrumental.css";
import KawarpWrapper from "./KawarpWrapper";
import { useTranslation } from "@/languages";
import { isAndroidApp } from "@/platform";
import { useCustomizationStore } from "@/features/settings/store/customizationStore";

const BRACCATO_TAG = "braccato-lyrics";
const KAWARP_FADE_IN_MS = 600;

interface BraccatoLyricsViewProps {
  lyrics: any[];
}

function BraccatoLyricsView({ lyrics }: BraccatoLyricsViewProps) {
  const player = usePlayerState();
  const elementRef = useRef<any>(null);
  const latestLyricsRef = useRef(lyrics);
  const freeScrollTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const lastWheelTimeRef = useRef(0);
  const isInFreeSearchRef = useRef(false);
  const waitingForAudioAfterClickRef = useRef(false);
  const pinnedToTopRef = useRef(startsPinnedToTop(player.status, player.positionMs));

  const scrollToActiveLine = useCallback(
    (behavior: ScrollBehavior = "smooth") => {
      const el = elementRef.current;
      if (!el) return false;

      const activeEls = (el as HTMLElement).querySelectorAll<HTMLElement>(
        ".blyrics--active",
      );
      if (activeEls.length === 0) return false;
      const activeEl = activeEls[activeEls.length - 1];

      const containerRect = el.getBoundingClientRect();
      const elRect = activeEl.getBoundingClientRect();
      if (containerRect.height === 0 || elRect.height === 0) return false;

      const offset = elRect.top - containerRect.top + el.scrollTop;
      const targetScrollTop =
        offset - containerRect.height / 2 + elRect.height / 2;

      if (behavior === "auto") {
        el.scrollTop = Math.max(0, targetScrollTop);
      } else {
        el.scrollTo({
          top: Math.max(0, targetScrollTop),
          behavior,
        });
      }
      return true;
    },
    [],
  );

  const returnToFollowingMode = useCallback(() => {
    if (freeScrollTimerRef.current) {
      clearTimeout(freeScrollTimerRef.current);
      freeScrollTimerRef.current = null;
    }
    isInFreeSearchRef.current = false;
    lastWheelTimeRef.current = 0;

    const el = elementRef.current;
    if (!el) return;

    if (el.renderer) {
      el.renderer.resumeAutoscroll?.();
      const engine = (el.renderer as any)?.engine;
      if (engine) {
        engine.scrollResumeTime = 0;
        engine.nextScrollAllowedTime = 0;
        engine.queuedScroll = true;
      }
    }

    scrollToActiveLine("smooth");
  }, [scrollToActiveLine]);

  const returnToFollowingModeRef = useRef(returnToFollowingMode);
  returnToFollowingModeRef.current = returnToFollowingMode;

  const handleUserInteraction = useCallback(() => {
    pinnedToTopRef.current = false;
    lastWheelTimeRef.current = Date.now();
    isInFreeSearchRef.current = true;

    const el = elementRef.current;
    if (el?.renderer) {
      el.renderer.noteUserScroll?.();
      el.renderer.noteUserScroll?.();
      el.renderer.noteUserScroll?.();
    }

    if (freeScrollTimerRef.current) {
      clearTimeout(freeScrollTimerRef.current);
      freeScrollTimerRef.current = null;
    }

    freeScrollTimerRef.current = setTimeout(() => {
      const elapsed = Date.now() - lastWheelTimeRef.current;
      if (elapsed < 5900) return;

      returnToFollowingMode();
    }, 6000);
  }, [returnToFollowingMode]);

  const handleUserInteractionRef = useRef(handleUserInteraction);
  handleUserInteractionRef.current = handleUserInteraction;

  const setElement = useCallback((el: any) => {
    elementRef.current = el;
    if (!el) return;
    el.theme = braccatoThemeCss;
    el.lyrics = latestLyricsRef.current;
    const androidClock = isAndroidApp();
    if (!androidClock) {
      el.source = "#neritium-audio";
    }

    const handleBraccatoLineClick = (e: Event) => {
      const isAudioLoading = playerEngine.getSnapshot().status === "loading";
      if (isAudioLoading) {
        waitingForAudioAfterClickRef.current = true;
        isInFreeSearchRef.current = true;
        if (freeScrollTimerRef.current) {
          clearTimeout(freeScrollTimerRef.current);
          freeScrollTimerRef.current = null;
        }
        if (el.renderer) {
          el.renderer.noteUserScroll?.();
          el.renderer.noteUserScroll?.();
          el.renderer.noteUserScroll?.();
        }
      } else {
        returnToFollowingModeRef.current();
      }

      const detail = (e as CustomEvent).detail as
        | { timeS?: number; time?: number }
        | undefined;
      const timeMs =
        detail?.timeS !== undefined
          ? Math.round(detail.timeS * 1000)
          : detail?.time !== undefined
            ? detail.time > 1000
              ? Math.round(detail.time)
              : Math.round(detail.time * 1000)
            : null;
      if (timeMs !== null) {
        playerEngine.seek(timeMs, true);
      }
    };

    const onUserScroll = () => {
      handleUserInteractionRef.current();
    };

    const onLyricsLoaded = () => {
      if (waitingForAudioAfterClickRef.current) return;
      requestAnimationFrame(() => {
        if (!waitingForAudioAfterClickRef.current) {
          scrollToActiveLine("auto");
        }
      });
    };

    let syncRafId: number;
    let syncTimerId: ReturnType<typeof setTimeout> | null = null;
    let lastReportedIndex = -1;
    let clockAnchorMs = playerEngine.getSnapshot().positionMs;
    let clockStamp = performance.now();
    let clockRate = playerEngine.getSnapshot().playbackRate || 1;

    // Native ExoPlayer is the clock source on Android. Its position is polled
    // into the store; between polls we carry it forward at the real playback
    // rate so syllable highlighting stays frame-accurate. The same carried
    // value drives Braccato, replacing the <audio> element clock.
    const readNativePosition = (): number => {
      const state = playerEngine.getSnapshot();
      if (state.positionMs !== clockAnchorMs) {
        clockAnchorMs = state.positionMs;
        clockStamp = performance.now();
      }
      if ((state.playbackRate || 1) !== clockRate) {
        clockRate = state.playbackRate || 1;
        clockStamp = performance.now();
      }
      if (state.status !== "playing") return clockAnchorMs;
      const carried = clockAnchorMs + (performance.now() - clockStamp) * clockRate;
      const duration = state.durationMs || state.currentTrack?.durationMs || 0;
      return duration > 0 ? Math.min(duration, carried) : carried;
    };

    const checkActiveLine = () => {
      // Nothing to sync (or the window is hidden): leave the highlight alone
      // instead of waking 60x/s for a line index that cannot change.
      if (document.hidden) return;
      let currentMs: number | null = null;
      const state = playerEngine.getSnapshot();
      if (androidClock) {
        currentMs = readNativePosition();
        try {
          el.currentTime = currentMs / 1000;
          el.playing = state.status === "playing";
        } catch {}
      } else {
        const audioEl = document.getElementById("neritium-audio") as HTMLAudioElement | null;
        if (audioEl && !Number.isNaN(audioEl.currentTime)) {
          currentMs = audioEl.currentTime * 1000;
        }
      }
      if (currentMs !== null) {
        const lines = useLyricsStore.getState().syncedLines;
        let idx = -1;
        for (let i = 0; i < lines.length; i++) {
          const prevEnd =
            i > 0 && lines[i - 1].words && lines[i - 1].words!.length > 0
              ? lines[i - 1].words![lines[i - 1].words!.length - 1].endMs
              : i > 0
                ? lines[i - 1].timeMs
                : 0;
          const targetEarlyMs = Math.max(prevEnd, lines[i].timeMs - 600);
          if (targetEarlyMs <= currentMs) {
            idx = i;
          } else {
            break;
          }
        }
        if (idx !== lastReportedIndex) {
          lastReportedIndex = idx;
          useLyricsStore.getState().setActiveLineIndex(idx >= 0 ? idx : null);
        }
      }
    };

    // Frame-accurate while synced lyrics are on screen and audio is running;
    // a light poll otherwise. requestAnimationFrame goes dark with the page,
    // so backgrounded playback costs a 1s timer instead of a render loop.
    const scheduleSyncCheck = () => {
      const state = playerEngine.getSnapshot();
      const hasSynced = useLyricsStore.getState().syncedLines.length > 0;
      if (!document.hidden && state.status === "playing" && hasSynced) {
        syncRafId = requestAnimationFrame(checkAndSchedule);
      } else {
        syncTimerId = setTimeout(checkAndSchedule, document.hidden ? 1000 : 250);
      }
    };
    const checkAndSchedule = () => {
      checkActiveLine();
      scheduleSyncCheck();
    };

    checkAndSchedule();

    el.addEventListener("braccato:lyrics-loaded", onLyricsLoaded);
    el.addEventListener("braccato:line-click", handleBraccatoLineClick);
    el.addEventListener("wheel", onUserScroll, { passive: true, capture: true });
    el.addEventListener("touchmove", onUserScroll, { passive: true, capture: true });

    return () => {
      cancelAnimationFrame(syncRafId);
      if (syncTimerId) clearTimeout(syncTimerId);
      useLyricsStore.getState().setActiveLineIndex(null);
      el.removeEventListener("braccato:lyrics-loaded", onLyricsLoaded);
      el.removeEventListener("braccato:line-click", handleBraccatoLineClick);
      el.removeEventListener("wheel", onUserScroll, { capture: true });
      el.removeEventListener("touchmove", onUserScroll, { capture: true });
      if (freeScrollTimerRef.current) {
        clearTimeout(freeScrollTimerRef.current);
        freeScrollTimerRef.current = null;
      }
      elementRef.current = null;
    };
  }, [scrollToActiveLine]);

  useEffect(() => {
    latestLyricsRef.current = lyrics;
    const element = elementRef.current;
    if (element) element.lyrics = lyrics;
  }, [lyrics]);

  useEffect(() => {
    if (
      (player.status === "playing" || player.status === "paused") &&
      waitingForAudioAfterClickRef.current
    ) {
      waitingForAudioAfterClickRef.current = false;
      returnToFollowingMode();
    }
  }, [player.status, returnToFollowingMode]);

  useEffect(() => {
    let cancelled = false;
    let attempts = 0;

    const checkAndScroll = () => {
      if (cancelled || waitingForAudioAfterClickRef.current || pinnedToTopRef.current) return;
      attempts++;
      const success = scrollToActiveLine("auto");
      if (!success && attempts < 30) {
        requestAnimationFrame(checkAndScroll);
      }
    };

    const rafId = requestAnimationFrame(checkAndScroll);
    return () => {
      cancelled = true;
      cancelAnimationFrame(rafId);
    };
  }, [lyrics, scrollToActiveLine]);

  useEffect(() => {
    if (!pinnedToTopRef.current) return;
    const startedAt = performance.now();
    let rafId = 0;
    const holdTop = () => {
      const el = elementRef.current as HTMLElement & { renderer?: { noteUserScroll?: () => void; resumeAutoscroll?: () => void } };
      if (!pinnedToTopRef.current) return;
      const audio = document.getElementById("neritium-audio") as HTMLAudioElement | null;
      const release = shouldReleaseTopPin({
        status: playerEngine.getSnapshot().status,
        audioPaused: !audio || audio.paused,
        audioTimeMs: (audio?.currentTime ?? 0) * 1000,
        pinnedForMs: performance.now() - startedAt,
      });
      if (release) {
        pinnedToTopRef.current = false;
        el?.renderer?.resumeAutoscroll?.();
        return;
      }
      if (el) {
        el.renderer?.noteUserScroll?.();
        if (el.scrollTop !== 0) el.scrollTop = 0;
      }
      rafId = requestAnimationFrame(holdTop);
    };
    rafId = requestAnimationFrame(holdTop);
    return () => cancelAnimationFrame(rafId);
  }, []);

  return (
    <div className="relative flex flex-col flex-1 w-full h-full min-h-0">
      {createElement(BRACCATO_TAG, {
        ref: setElement,
        ...(isAndroidApp() ? {} : { source: "#neritium-audio" }),
        className: "block flex-1 w-full h-full px-4 md:px-6",
        style: {
          overflowY: "auto",
          overflowX: "hidden",
          position: "relative",
          scrollbarWidth: "none",
        },
      })}
    </div>
  );
}

export interface FullscreenPlayerProps {
  effectsReady?: boolean;
  onClose: () => void;
}

export function FullscreenPlayer({
  effectsReady = true,
  onClose,
}: FullscreenPlayerProps) {
  const { t } = useTranslation();
  const player = usePlayerState();
  const coverUrl = player.currentTrack?.coverUrl;
  const kawarpSrc = useCoverSrc(coverUrl);
  const wallpaper = useCustomizationStore((state) => state.backgroundImage);
  const wallpaperBlur = useCustomizationStore((state) => state.backgroundBlur);
  const wallpaperDim = useCustomizationStore((state) => state.backgroundDim);
  const wallpaperOpacity = useCustomizationStore(
    (state) => state.backgroundOpacity,
  );
  const useWallpaperInFullscreen = useCustomizationStore(
    (state) => state.useWallpaperInFullscreen,
  );
  const plainBackground = useCustomizationStore((state) => state.fullscreenPlainBackground);
  // "Plain background" also opts the wallpaper in, so the toggle alone is
  // enough to see your own image behind the player at full strength.
  const showWallpaper = Boolean((useWallpaperInFullscreen || plainBackground) && wallpaper);
  const cinematicMode = useCustomizationStore((state) => state.cinematicMode);
  const setCinematicMode = useCustomizationStore((state) => state.setCinematicMode);
  // Desktop window controls occupy the top-right corner (88px pill + 8px gap),
  // so the cinematic toggle sits beside them instead of underneath the close
  // button. Android/iOS and the browser have no window controls.
  const hasDesktopWindowControls =
    !isAndroidApp() && Boolean(window.neritiumElectron?.toggleMaximize);
  useEffect(() => {
    if (!player.currentTrack) {
      onClose();
    }
  }, [player.currentTrack, onClose]);

  const {
    braccatoLyrics,
    lyricsLoading,
    lyricsError,
    plainLyrics,
    currentLyricsTrackId,
  } = useLyricsStore();

  const onError = useCallback((err: Error) => {
    console.error("kawarp load error:", err);
  }, []);

  const [kawarpShown, setKawarpShown] = useState(false);
  const onKawarpLoad = useCallback(() => {
    setTimeout(() => setKawarpShown(true), KAWARP_FADE_IN_MS);
  }, []);

  const nextCoverUrl = player.queue[player.currentIndex + 1]?.coverUrl;
  useEffect(() => {
    void preloadCoverArt(coverUrl);
    void preloadCoverArt(nextCoverUrl);
  }, [coverUrl, nextCoverUrl]);

  const currentTrackId = player.currentTrack?.id;
  const isMatchingTrack = Boolean(currentTrackId && currentLyricsTrackId === currentTrackId);
  const hasLyrics = isMatchingTrack && braccatoLyrics.length > 0;
  const isInstrumental =
    isMatchingTrack &&
    !lyricsLoading &&
    !hasLyrics &&
    !lyricsError &&
    plainLyrics === "[INSTRUMENTAL]";

  return (
    <div
      data-theme="dark"
      className="dark relative h-full w-full overflow-hidden bg-bg-primary text-white"
    >
      <div className="absolute inset-0 overflow-hidden">
        <div
          aria-hidden="true"
          className="absolute inset-0"
          style={{ backgroundColor: "var(--color-bg-primary)" }}
        />
        {showWallpaper && wallpaper ? (
          <img
            src={wallpaper}
            alt=""
            className="absolute inset-0 h-full w-full object-cover"
            style={{
              filter: !plainBackground && wallpaperBlur > 0 ? `blur(${wallpaperBlur}px)` : undefined,
              opacity: plainBackground ? 1 : wallpaperOpacity / 100,
              transform: !plainBackground && wallpaperBlur > 0 ? "scale(1.05)" : undefined,
            }}
          />
        ) : kawarpSrc && !kawarpShown ? (
          <div
            className="absolute inset-0 bg-cover bg-center filter blur-3xl scale-110 opacity-70 pointer-events-none"
            style={{ backgroundImage: `url(${kawarpSrc})` }}
          />
        ) : null}
        {showWallpaper && wallpaper && wallpaperDim > 0 && !plainBackground && (
          <div
            aria-hidden="true"
            className="absolute inset-0 bg-black"
            style={{ opacity: (wallpaperDim / 100) * (wallpaperOpacity / 100) }}
          />
        )}
        {!showWallpaper && effectsReady ? (
          <KawarpWrapper src={kawarpSrc} onLoad={onKawarpLoad} onError={onError} />
        ) : null}
      </div>

      <div
        className={`absolute inset-0 z-[1] ${
          plainBackground && showWallpaper
            ? "bg-transparent"
            : showWallpaper
              ? "bg-black/25"
              : "bg-black/40"
        }`}
      />

      <div className="absolute inset-0 z-10 flex flex-col landscape:flex-row md:flex-row pt-[var(--inset-top,0px)] pb-[var(--inset-bottom,0px)]">
        <div className="order-2 w-full min-h-0 shrink landscape:order-1 landscape:w-[42%] landscape:flex-none md:order-1 md:flex-1 flex flex-col items-center justify-start md:justify-center gap-3 landscape:gap-2 md:gap-5 px-4 landscape:px-2 pt-2 landscape:pt-0 pb-2 md:p-0">
          {cinematicMode ? (
            <div className="flex w-full max-w-[380px] flex-col items-center gap-[18px] px-2 text-center">
              {coverUrl ? (
                <img
                  src={kawarpSrc || coverUrl}
                  alt=""
                  className="aspect-square w-full max-w-[min(34vh,280px)] rounded-2xl object-cover shadow-e2 md:max-w-[min(52vh,320px)]"
                  draggable={false}
                />
              ) : null}
              <div className="flex w-full flex-col items-center gap-[4px]">
                <span
                  className="w-full truncate text-[19px] font-[600] leading-tight text-white"
                  style={{ fontFamily: "var(--font-inter), sans-serif" }}
                >
                  {player.currentTrack?.title}
                </span>
                <span
                  className="w-full truncate text-[13.5px] text-white/65"
                  style={{ fontFamily: "var(--font-inter), sans-serif" }}
                >
                  {player.currentTrack?.artists}
                </span>
              </div>
            </div>
          ) : (
            <PlayerUiElements onClose={onClose} />
          )}
        </div>

        <div className="order-1 flex-1 w-full landscape:order-2 landscape:w-[58%] min-h-0 pl-0 pr-0 pt-12 landscape:pt-0 md:order-2 md:pl-2 md:pr-6 md:pt-0 flex flex-col relative">
          <div
            className="flex-1 min-h-0 relative w-full h-full"
            style={{
              display: hasLyrics ? "flex" : "none",
            }}
          >
            <AnimatePresence initial={false}>
              {hasLyrics && (
                <motion.div
                  key={`lyrics-${currentTrackId}`}
                  initial={{ opacity: 0 }}
                  animate={{ opacity: 1 }}
                  exit={{ opacity: 0, pointerEvents: "none" }}
                  transition={{ duration: 0.22, ease: "easeInOut" }}
                  className="absolute inset-0 flex flex-col"
                >
                  <BraccatoLyricsView lyrics={braccatoLyrics} />
                </motion.div>
              )}
            </AnimatePresence>
          </div>

          <AnimatePresence mode="wait">
            {!hasLyrics && lyricsLoading ? (
              <motion.div
                key="skeleton"
                initial={{ opacity: 0 }}
                animate={{ opacity: 1 }}
                exit={{ opacity: 0 }}
                transition={{ duration: 0.15 }}
                className="absolute inset-0 flex flex-col items-center justify-center"
              >
                <div className="flex flex-col gap-5 w-full max-w-[500px]">
                  {[80, 65, 45, 70, 55, 85, 60, 50, 75, 40, 65, 55].map(
                    (w, i) => (
                      <div
                        key={i}
                        className="h-5 rounded animate-pulse bg-border-alpha-14"
                        style={{ width: `${w}%` }}
                      />
                    ),
                  )}
                </div>
              </motion.div>
            ) : !hasLyrics && isInstrumental ? (
              <motion.div
                key="instrumental"
                initial={{ opacity: 0 }}
                animate={{ opacity: 1 }}
                exit={{ opacity: 0 }}
                transition={{ duration: 0.15 }}
                className="absolute inset-0 flex items-center justify-center text-text-tertiary text-lg"
              >
                <span>{t("player.instrumental")}</span>
              </motion.div>
            ) : !hasLyrics ? (
              <motion.div
                key="empty"
                initial={{ opacity: 0 }}
                animate={{ opacity: 1 }}
                exit={{ opacity: 0 }}
                transition={{ duration: 0.15 }}
                className="absolute inset-0 flex items-center justify-center text-text-tertiary"
              >
                <div className="flex flex-col items-center justify-center gap-3 opacity-80">
                  <svg
                    xmlns="http://www.w3.org/2000/svg"
                    width="48"
                    height="48"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="1.5"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    className="opacity-40"
                  >
                    <path d="M9 18V5l12-2v13"></path>
                    <circle cx="6" cy="18" r="3"></circle>
                    <circle cx="18" cy="16" r="3"></circle>
                    <line x1="2" y1="2" x2="22" y2="22"></line>
                  </svg>
                  <span
                    className="text-[15px] font-[400] max-w-[250px] text-center"
                    style={{ lineHeight: "1.4" }}
                  >
                    {lyricsError || t("player.no_lyrics_found")}
                  </span>
                </div>
              </motion.div>
            ) : null}
          </AnimatePresence>
        </div>
      </div>

      <button
        type="button"
        aria-label={t("player.cinematic_mode")}
        aria-pressed={cinematicMode}
        onClick={() => setCinematicMode(!cinematicMode)}
        data-no-window-drag
        className={`absolute top-[calc(var(--inset-top,0px)+12px)] z-30 inline-flex h-[36px] w-[36px] items-center justify-center rounded-full border backdrop-blur-xl active:scale-[0.94] transition-all duration-200 ease-[var(--motion-ease)] cursor-pointer select-none pointer-events-auto ${
          hasDesktopWindowControls ? "right-[108px]" : "right-[12px]"
        } ${
          cinematicMode
            ? "border-accent-primary/60 bg-accent-primary/30 text-white"
            : "border-white/10 bg-white/8 text-white/80 hover:bg-white/16 hover:text-white"
        }`}
      >
        <FilmLine size={18} />
      </button>

      <button
        type="button"
        aria-label={t("player.close_fullscreen")}
        onClick={onClose}
        data-no-window-drag
        className="absolute top-[calc(var(--inset-top,0px)+12px)] left-[12px] z-30 inline-flex h-[36px] w-[36px] items-center justify-center rounded-full border border-white/10 bg-white/8 backdrop-blur-xl text-white/80 hover:text-white hover:bg-white/16 hover:scale-105 active:scale-[0.94] transition-all duration-200 ease-[var(--motion-ease)] cursor-pointer select-none pointer-events-auto"
      >
        <DownLine size={18} />
      </button>
    </div>
  );
}

export default function PlayerPage() {
  const navigate = useNavigate();
  return <FullscreenPlayer onClose={() => navigate(-1)} />;
}
