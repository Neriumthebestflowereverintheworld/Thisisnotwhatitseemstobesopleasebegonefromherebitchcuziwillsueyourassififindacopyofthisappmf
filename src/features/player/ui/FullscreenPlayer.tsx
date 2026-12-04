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
import OrbitalLyrics from "./OrbitalLyrics";
import { useCoverAccent } from "./useCoverAccent";
import { useTranslation } from "@/languages";
import { isAndroidApp } from "@/platform";
import { useCustomizationStore } from "@/features/settings/store/customizationStore";

const BRACCATO_TAG = "braccato-lyrics";
const KAWARP_FADE_IN_MS = 600;

/* One orchestrated entrance: the stage settles, then the words arrive.
   Items stagger briefly; nothing replays while the page stays mounted. */
const stageEntrance = {
  hidden: { opacity: 0 },
  shown: {
    opacity: 1,
    transition: { staggerChildren: 0.055, delayChildren: 0.06 },
  },
};

const stageItem = {
  hidden: { opacity: 0, y: 14 },
  shown: {
    opacity: 1,
    y: 0,
    transition: {
      type: "spring" as const,
      stiffness: 260,
      damping: 26,
      mass: 0.9,
    },
  },
};

const fadeItem = {
  hidden: { opacity: 0 },
  shown: {
    opacity: 1,
    transition: { duration: 0.3, ease: [0.23, 1, 0.32, 1] as const },
  },
};

const glassTopButton =
  "absolute z-30 inline-flex h-[38px] w-[38px] items-center justify-center rounded-full border border-white/12 bg-black/30 text-white/85 shadow-[0_10px_28px_-14px_rgba(0,0,0,0.9)] backdrop-blur-xl active:scale-[0.94] hover:bg-black/45 hover:text-white transition-[background-color,color,transform] duration-150 ease-[var(--motion-ease)] cursor-pointer select-none pointer-events-auto focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/50";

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
    // The clock is driven manually in checkActiveLine below: binding by the
    // "#neritium-audio" selector is unreliable because crossfade re-parks the
    // elements and strips their ids after this element has already resolved
    // its source.
    const androidClock = isAndroidApp();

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
      // The clock is written even while the window is hidden so the highlight
      // is correct the moment the window is seen again; only the per-frame
      // store scan is skipped while nothing can be painted.
      let currentMs: number | null = null;
      const state = playerEngine.getSnapshot();
      if (androidClock) {
        currentMs = readNativePosition();
      } else {
        // window.__neritium_audio is the runtime's live element and survives
        // crossfade id swaps; the getElementById fallback covers runtimes that
        // never set the window ref.
        const audioEl =
          ((window as unknown as { __neritium_audio?: HTMLAudioElement }).__neritium_audio ??
            document.getElementById("neritium-audio")) as HTMLAudioElement | null;
        if (audioEl && !Number.isNaN(audioEl.currentTime)) {
          currentMs = audioEl.currentTime * 1000;
        }
      }
      if (currentMs !== null) {
        try {
          el.currentTime = currentMs / 1000;
          el.playing = state.status === "playing";
        } catch {}
      }
      if (currentMs !== null && !document.hidden) {
        const lines = useLyricsStore.getState().syncedLines;
        let idx = -1;
        for (let i = 0; i < lines.length; i++) {
          const prevEnd =
            i > 0 && lines[i - 1].words && lines[i - 1].words!.length > 0
              ? lines[i - 1].words![lines[i - 1].words!.length - 1].endMs
              : i > 0
                ? lines[i - 1].timeMs
                : 0;
          const targetEarlyMs = Math.max(prevEnd, lines[i].timeMs - 120);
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
    // rAF is suspended for fully occluded windows; a slow watchdog keeps the
    // highlight following the audio when nothing is painting.
    let watchdogId: ReturnType<typeof setTimeout> | null = null;
    const scheduleSyncCheck = () => {
      const state = playerEngine.getSnapshot();
      const hasSynced = useLyricsStore.getState().syncedLines.length > 0;
      if (!document.hidden && state.status === "playing" && hasSynced) {
        syncRafId = requestAnimationFrame(checkAndSchedule);
        if (watchdogId === null) {
          watchdogId = setTimeout(checkAndSchedule, 700);
        }
      } else if (state.status === "playing") {
        if (watchdogId === null) {
          watchdogId = setTimeout(checkAndSchedule, 1000);
        }
      } else {
        if (watchdogId !== null) {
          clearTimeout(watchdogId);
          watchdogId = null;
        }
        syncTimerId = setTimeout(checkAndSchedule, document.hidden ? 1000 : 250);
      }
    };
    const checkAndSchedule = () => {
      checkActiveLine();
      if (watchdogId !== null) {
        clearTimeout(watchdogId);
        watchdogId = null;
      }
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
      if (watchdogId) clearTimeout(watchdogId);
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

  // Mark lines that leave the spotlight as sung, so the theme can give them
  // their "power out" release (the engine only exposes blyrics--active).
  useEffect(() => {
    const el = elementRef.current as HTMLElement | null;
    if (!el) return;
    const markPast = (line: Element) => {
      if (line.classList.contains("blyrics--active")) return;
      // The engine re-syncs in bursts that can briefly drop the active class
      // from current and upcoming lines too; only lines strictly before the
      // present active one have actually been sung. Without this guard an
      // upcoming line caught in a resync would powder away and pop back in.
      const container = el.querySelector(".blyrics-container");
      const lines = container ? Array.from(container.children) : [];
      const activeIdx = lines.findIndex((l) => l.classList.contains("blyrics--active"));
      const lineIdx = lines.indexOf(line);
      if (activeIdx === -1 || lineIdx === -1 || lineIdx >= activeIdx) return;
      // Collect every line up to the first already-sung one, so a mid-song
      // open ripples the release backward instead of flashing all at once.
      const pending: Element[] = [];
      let cursor: Element | null = line;
      while (cursor) {
        if (!cursor.hasAttribute("data-sung")) pending.push(cursor);
        cursor = cursor.previousElementSibling;
      }
      pending.forEach((el, i) =>
        setTimeout(() => el.setAttribute("data-sung", ""), Math.min(i * 45, 900)),
      );
    };
    const observer = new MutationObserver((mutations) => {
      for (const m of mutations) {
        if (m.type !== "attributes" || m.attributeName !== "class") continue;
        markPast(m.target as Element);
      }
    });
    observer.observe(el, { attributeFilter: ["class"], subtree: true });
    return () => observer.disconnect();
  }, []);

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
        className: "block flex-1 w-full h-full px-4 md:px-8",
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
    syncedLines,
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
  const accent = useCoverAccent(kawarpSrc || coverUrl);
  const isMatchingTrack = Boolean(currentTrackId && currentLyricsTrackId === currentTrackId);
  const hasLyrics = isMatchingTrack && braccatoLyrics.length > 0;
  const isInstrumental =
    isMatchingTrack &&
    !lyricsLoading &&
    !hasLyrics &&
    !lyricsError &&
    plainLyrics === "[INSTRUMENTAL]";
  // Orbital view needs real synced lines; plain-text-only lyrics fall back to
  // the quiet cover+names treatment.
  const hasSyncedForOrbital = isMatchingTrack && syncedLines.length > 0;

  return (
    <div
      data-theme="dark"
      data-playing={player.status === "playing" ? "true" : "false"}
      className="dark relative h-full w-full overflow-hidden bg-black text-white"
      style={{
        // Cover-tinted tones consumed by the aurora blobs and the artwork glow.
        "--player-accent": accent.primary,
        "--player-accent-2": accent.secondary,
      } as React.CSSProperties}
    >
      {/* Backdrop: ambient cover light, a drifting blur fallback, or the
          user's wallpaper: always under a vignette so text sits forward. */}
      <div className="absolute inset-0 overflow-hidden" aria-hidden="true">
        <div
          className="absolute inset-0"
          style={{ backgroundColor: "var(--color-bg-primary)" }}
        />
        {showWallpaper && wallpaper ? (
          <motion.img
            src={wallpaper}
            alt=""
            initial={{ opacity: 0, scale: 1.04 }}
            animate={{ opacity: 1, scale: 1 }}
            transition={{ duration: 0.5, ease: [0.23, 1, 0.32, 1] }}
            className="absolute inset-0 h-full w-full object-cover"
            style={{
              filter: !plainBackground && wallpaperBlur > 0 ? `blur(${wallpaperBlur}px)` : undefined,
              opacity: plainBackground ? 1 : wallpaperOpacity / 100,
              transform: !plainBackground && wallpaperBlur > 0 ? "scale(1.05)" : undefined,
            }}
          />
        ) : kawarpSrc && !kawarpShown ? (
          <motion.div
            className="absolute inset-0 bg-cover bg-center filter blur-3xl scale-110 opacity-70 pointer-events-none"
            style={{ backgroundImage: `url(${kawarpSrc})` }}
            initial={{ opacity: 0 }}
            animate={{ opacity: 0.7 }}
            transition={{ duration: 0.6, ease: [0.23, 1, 0.32, 1] }}
          />
        ) : null}
        {showWallpaper && wallpaper && wallpaperDim > 0 && !plainBackground && (
          <div
            className="absolute inset-0 bg-black"
            style={{ opacity: (wallpaperDim / 100) * (wallpaperOpacity / 100) }}
          />
        )}
        {!showWallpaper && effectsReady ? (
          <KawarpWrapper src={kawarpSrc} onLoad={onKawarpLoad} onError={onError} />
        ) : null}
        {/* Aurora: two slow-drifting light fields tinted by the track cover,
            screen-blended over the ambience so the scene always feels lit by
            the artwork itself. */}
        {!showWallpaper && (
          <>
            <div className="fs-aurora-blob fs-aurora-blob-a" />
            <div className="fs-aurora-blob fs-aurora-blob-b" />
          </>
        )}
        {/* Vignette: keeps the corners quiet so the stage and the words read
            as one scene, on every backdrop. */}
        {!plainBackground && (
          <div
            className="pointer-events-none absolute inset-0"
            style={{
              background:
                "radial-gradient(120% 90% at 50% 38%, transparent 55%, rgba(0,0,0,0.42) 100%)",
            }}
          />
        )}
      </div>

      <motion.div
        className={`absolute inset-0 z-[1] ${
          plainBackground && showWallpaper
            ? "bg-transparent"
            : showWallpaper
              ? "bg-black/25"
              : "bg-black/40"
        }`}
        initial={{ opacity: 0 }}
        animate={{ opacity: 1 }}
        transition={{ duration: 0.35, ease: [0.23, 1, 0.32, 1] }}
      />

      <motion.div
        variants={stageEntrance}
        initial="hidden"
        animate="shown"
        className="absolute inset-0 z-10 pt-[var(--inset-top,0px)] pb-[var(--inset-bottom,0px)]"
      >
        {/* Cinematic: the sleeve at the center of the scene, lyric lines
            drifting around it and fading with distance. */}
        {cinematicMode && (
          <motion.div
            variants={fadeItem}
            className="absolute inset-0 z-10 pb-[var(--inset-bottom,0px)] pt-[var(--inset-top,0px)]"
          >
            {hasSyncedForOrbital ? (
              <OrbitalLyrics lines={syncedLines} />
            ) : (
              <div className="flex h-full w-full flex-col items-center justify-center gap-[18px] px-4 text-center">
                {coverUrl ? (
                  <div
                    className="relative max-w-[min(32vh,250px)] overflow-hidden rounded-[20px]"
                    style={{
                      boxShadow:
                        "0 40px 80px -32px rgba(0,0,0,0.9), 0 0 90px -16px var(--player-accent, rgba(255,255,255,0.3))",
                    }}
                  >
                    <img
                      src={kawarpSrc || coverUrl}
                      alt=""
                      className="max-w-[min(32vh,250px)] rounded-[20px] object-cover ring-1 ring-white/12"
                      draggable={false}
                    />
                    <div className="fs-sheen" />
                  </div>
                ) : null}
                <div className="flex w-full max-w-[360px] flex-col items-center gap-[5px]">
                  <span
                    className="w-full truncate text-[21px] font-[650] tracking-[-0.02em] text-white"
                    style={{ fontFamily: "var(--font-inter), sans-serif", textShadow: "0 2px 18px rgba(0,0,0,0.55)" }}
                  >
                    {player.currentTrack?.title}
                  </span>
                  <span
                    className="w-full truncate text-[14px] text-white/65"
                    style={{ fontFamily: "var(--font-inter), sans-serif", textShadow: "0 1px 12px rgba(0,0,0,0.5)" }}
                  >
                    {player.currentTrack?.artists}
                  </span>
                </div>
              </div>
            )}
          </motion.div>
        )}

        {/* Lyrics own the whole scene; the console floats underneath. */}
        <div
          style={{ display: cinematicMode ? "none" : undefined }}
          className="absolute inset-x-0 bottom-[calc(var(--inset-bottom,0px)+186px)] top-[calc(var(--inset-top,0px)+56px)] md:bottom-[calc(var(--inset-bottom,0px)+140px)]">
          <div
            className="relative mx-auto h-full w-full max-w-[720px]"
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
                  transition={{ duration: 0.26, ease: [0.23, 1, 0.32, 1] }}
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
                transition={{ duration: 0.16 }}
                className="absolute inset-0 mx-auto flex max-w-[560px] flex-col items-center justify-center px-4"
              >
                <div className="flex w-full flex-col gap-[22px]">
                  {[86, 62, 40, 74, 52, 88, 58, 46, 78, 64].map((w, i) => (
                    <div
                      key={i}
                      className="lyrics-skeleton-bar h-[1.35em] rounded-full"
                      style={{
                        width: `${w}%`,
                        animationDelay: `${i * 0.12}s`,
                        fontSize: "22px",
                      }}
                    />
                  ))}
                </div>
              </motion.div>
            ) : !hasLyrics && isInstrumental ? (
              <motion.div
                key="instrumental"
                initial={{ opacity: 0 }}
                animate={{ opacity: 1 }}
                exit={{ opacity: 0 }}
                transition={{ duration: 0.2 }}
                className="absolute inset-0 flex items-center justify-center"
              >
                <div className="flex flex-col items-center gap-5 text-white/70">
                  <div className="flex h-[26px] items-end gap-[5px]" aria-hidden="true">
                    {[0.45, 0.8, 1, 0.65, 0.9, 0.5].map((h, i) => (
                      <span
                        key={i}
                        className="lyrics-eq-bar w-[4px] rounded-full bg-white/60"
                        style={{
                          height: `${h * 100}%`,
                          animationDelay: `${i * 0.15}s`,
                        }}
                      />
                    ))}
                  </div>
                  <span className="text-[15px] tracking-wide text-white/55">
                    {t("player.instrumental")}
                  </span>
                </div>
              </motion.div>
            ) : !hasLyrics ? (
              <motion.div
                key="empty"
                initial={{ opacity: 0 }}
                animate={{ opacity: 1 }}
                exit={{ opacity: 0 }}
                transition={{ duration: 0.2 }}
                className="absolute inset-0 flex items-center justify-center"
              >
                <div className="flex flex-col items-center justify-center gap-4 text-white/60">
                  <svg
                    xmlns="http://www.w3.org/2000/svg"
                    width="44"
                    height="44"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="1.4"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    className="opacity-45"
                  >
                    <path d="M9 18V5l12-2v13"></path>
                    <circle cx="6" cy="18" r="3"></circle>
                    <circle cx="18" cy="16" r="3"></circle>
                    <line x1="2" y1="2" x2="22" y2="22"></line>
                  </svg>
                  <span
                    className="max-w-[260px] text-center text-[15px] font-[400]"
                    style={{ lineHeight: "1.45" }}
                  >
                    {lyricsError || t("player.no_lyrics_found")}
                  </span>
                </div>
              </motion.div>
            ) : null}
          </AnimatePresence>
        </div>

        {/* The console: one glass dock with the track, the transport and every
            control. Hidden in cinematic mode. */}
        {!cinematicMode && (
          <motion.div
            variants={stageItem}
            className="absolute bottom-[calc(var(--inset-bottom,0px)+12px)] left-1/2 z-20 -translate-x-1/2"
          >
            <PlayerUiElements onClose={onClose} />
          </motion.div>
        )}
      </motion.div>

      <motion.button
        type="button"
        aria-label={t("player.cinematic_mode")}
        aria-pressed={cinematicMode}
        onClick={() => setCinematicMode(!cinematicMode)}
        data-no-window-drag
        initial={{ opacity: 0 }}
        animate={{ opacity: 1 }}
        transition={{ duration: 0.3, delay: 0.15 }}
        className={`${glassTopButton} top-[calc(var(--inset-top,0px)+12px)] ${
          hasDesktopWindowControls ? "!right-[108px]" : "right-[12px]"
        } ${cinematicMode ? "!border-accent-primary/60 !bg-accent-primary/30 !text-white" : ""}`}
      >
        <FilmLine size={18} />
      </motion.button>

      <motion.button
        type="button"
        aria-label={t("player.close_fullscreen")}
        onClick={onClose}
        data-no-window-drag
        initial={{ opacity: 0 }}
        animate={{ opacity: 1 }}
        transition={{ duration: 0.3, delay: 0.15 }}
        className={`${glassTopButton} top-[calc(var(--inset-top,0px)+12px)] left-[12px]`}
      >
        <DownLine size={18} />
      </motion.button>
    </div>
  );
}

export default function PlayerPage() {
  const navigate = useNavigate();
  return <FullscreenPlayer onClose={() => navigate(-1)} />;
}
