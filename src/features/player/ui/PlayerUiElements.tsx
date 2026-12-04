import { useMemo, useState, useRef, useCallback } from "react";
import { useLocation } from "react-router-dom";
import {
  PlaybackSpeed,
  SkipNext,
  SkipPrevious,
  MusicNote,
  Repeat,
  RepeatOne,
  Shuffle,
  Sidebar,
  Soundwave,
  Tuneing,
} from "@solar-icons/react";
import {
  AddLine,
  CheckFill,
  Group2Line,
  HeartFill,
  HeartLine,
  MoonLine,
  RemoteControlLine,
  TimeLine,
} from "@mingcute/react";
import {
  PlayerMorphIcon,
  ICON_PLAY,
  ICON_PAUSE,
} from "./morphPlayerIcons";
import { usePlayerState } from "../hooks/usePlayerState";
import { useSleepTimerRemainingMs } from "../hooks/useSleepTimer";
import { formatSleepRemaining } from "../engine/sleepTimer";
import { playerEngine } from "../engine/playerEngine";
import { isRadioContext, nextRepeatMode } from "../engine/radioMode";
import { useIsTrackLiked, useLikeTrack, useUnlikeTrack } from "@/features/library/hooks";
import { AnimatePresence, motion } from "framer-motion";
import ArtistLink from "@/features/artist/ui/ArtistLink";
import { useCoverReady, CoverImage } from "@/features/covers";
import { usePartyStore } from "@/features/party/store/partyStore";
import { useDeviceControlStore } from "@/features/deviceControl";
import { useLyricsStore } from "@/features/lyrics";
import ExplicitBadge from "@/shared/ui/ExplicitBadge";
import SongCard from "./SongCard";
import { VolumePicker } from "./VolumePicker";
import { TimelineSlider } from "./TimelineSlider";
import { SleepTimerControl } from "./SleepTimerControl";
import { EqualizerPanel } from "./EqualizerPanel";
import { AudioPipelinePanel } from "./AudioPipelinePanel";
import { SpeedPitchPicker } from "./SpeedPitchPicker";
import { DownloadButton } from "./DownloadButton";
import { useEqualizerSettingsStore } from "../store/equalizerSettingsStore";
import { useCustomizationStore, PLAYER_ELEMENT_IDS } from "@/features/settings/store/customizationStore";

import { useTranslation } from "@/languages";

/* Console button language: quiet ghost icons; an active toggle gains a small
   accent dot under it; the play key is the one loud element on the dock. */
const ghostButton =
  "relative inline-flex h-[34px] w-[34px] items-center justify-center rounded-full text-white/55 transition-[color,background-color,transform] duration-150 ease-[var(--motion-ease)] hover:bg-white/10 hover:text-white active:scale-[0.92] shrink-0 border-none bg-transparent cursor-pointer";

function ActiveDot({ on }: { on: boolean }) {
  return (
    <span
      aria-hidden="true"
      className={`absolute bottom-[2px] left-1/2 h-[3px] w-[3px] -translate-x-1/2 rounded-full transition-opacity duration-150 ${
        on ? "opacity-100" : "opacity-0"
      }`}
      style={{ background: "var(--player-accent, #fff)" }}
    />
  );
}

function PlayPauseIcon({ status }: { status: string }) {
  const loading = status === "loading";
  const playing = status === "playing";
  // keep the morph icon mounted through the loading state (spinner overlays
  // it): unmounting the icon on "loading" would remount MorphIcon when the
  // track starts, which skips the play -> pause morph animation.
  return (
    <span className="relative flex h-[22px] w-[22px] items-center justify-center text-black">
      <span
        className={`absolute inset-0 flex items-center justify-center ${
          loading ? "opacity-0" : ""
        } transition-transform ${playing ? "" : "translate-x-[1px]"}`}
      >
        <PlayerMorphIcon
          icon={playing ? ICON_PAUSE : ICON_PLAY}
          size={22}
        />
      </span>
      {loading && (
        <span
          className="absolute h-[18px] w-[18px] animate-spin rounded-full border-[2px] border-current border-t-transparent"
          aria-label="Loading playback"
        />
      )}
    </span>
  );
}

/** Per-track lyric timing nudge: ±0.25 s steps, persisted per track. */
function LyricSyncPicker({ onDone }: { onDone: () => void }) {
  const { t } = useTranslation();
  const offsetMs = useLyricsStore((s) => s.offsetMs);
  const adjustOffset = useLyricsStore((s) => s.adjustOffset);
  const resetOffset = useLyricsStore((s) => s.resetOffset);

  return (
    <div className="flex flex-col items-center gap-3">
      <p className="m-0 text-[11px] font-[600] uppercase tracking-[0.08em] text-white/50">
        {t("player.lyrics_offset") || "Lyrics sync"}
      </p>
      <div className="flex items-center gap-2">
        <button
          type="button"
          aria-label={t("player.earlier") || "Lyrics earlier"}
          onClick={() => adjustOffset(-250)}
          className="h-9 w-12 rounded-lg border border-white/10 bg-white/5 text-[15px] text-white/80 hover:bg-white/10 active:scale-95 transition-all duration-150 cursor-pointer"
        >
          −
        </button>
        <span className="w-[64px] text-center text-[14px] font-[600] text-white tabular-nums">
          {(offsetMs / 1000) > 0 ? "+" : ""}
          {(offsetMs / 1000).toFixed(2)}s
        </span>
        <button
          type="button"
          aria-label={t("player.later") || "Lyrics later"}
          onClick={() => adjustOffset(250)}
          className="h-9 w-12 rounded-lg border border-white/10 bg-white/5 text-[15px] text-white/80 hover:bg-white/10 active:scale-95 transition-all duration-150 cursor-pointer"
        >
          +
        </button>
      </div>
      <div className="flex items-center gap-2">
        <button
          type="button"
          onClick={() => resetOffset()}
          className="rounded-lg border border-white/10 bg-white/5 px-3 py-1.5 text-[12px] text-white/70 hover:bg-white/10 active:scale-95 transition-all duration-150 cursor-pointer"
        >
          {t("player.reset") || "Reset"}
        </button>
        <button
          type="button"
          onClick={onDone}
          className="rounded-lg border border-white/10 bg-white/5 px-3 py-1.5 text-[12px] text-white/70 hover:bg-white/10 active:scale-95 transition-all duration-150 cursor-pointer"
        >
          {t("settings.storage.done_button") || "Done"}
        </button>
      </div>
      <p className="m-0 max-w-[240px] text-center text-[10.5px] leading-snug text-white/40">
        {t("player.offset_hint") ||
          "Nudge if lyrics drift from the recording you are hearing."}
      </p>
    </div>
  );
}

interface PlayerUiElementsProps {
  onDuration?: (duration: number) => void;
  onClose?: () => void;
}

export function PlayerUiElements({
  onDuration: _onDuration,
  onClose,
}: PlayerUiElementsProps) {
  const player = usePlayerState();
  const partyGuest = usePartyStore((s) => s.role === "guest");
  const [sleepOpen, setSleepOpen] = useState(false);
  const [speedOpen, setSpeedOpen] = useState(false);
  const [eqOpen, setEqOpen] = useState(false);
  const [pipelineOpen, setPipelineOpen] = useState(false);
  const [queueOpen, setQueueOpen] = useState(false);
  const [syncOpen, setSyncOpen] = useState(false);
  const equalizerEnabled = useEqualizerSettingsStore((s) => s.enabled);
  const sleepRemaining = useSleepTimerRemainingMs();
  const playerElementOrder = useCustomizationStore((s) => s.playerElementOrder);
  const elementOrder = playerElementOrder.length ? playerElementOrder : PLAYER_ELEMENT_IDS;
  const deviceConnected = useDeviceControlStore((s) => s.controllerPhase === "connected");
  const partyActive = usePartyStore(
    (s) => s.role !== null && s.phase !== "idle" && s.phase !== "error",
  );

  const track = player.currentTrack;
  const coverUrl = track?.coverUrl || "";
  const trackTitle = track?.title || "";
  const trackArtists = track?.artists || "";

  const isLiked = useIsTrackLiked(track?.id);
  const likeMutation = useLikeTrack();
  const unlikeMutation = useUnlikeTrack();
  const togglingRef = useRef(false);

  const handleLikeToggle = useCallback(() => {
    if (togglingRef.current || !track?.id) return;
    togglingRef.current = true;
    const mutation = isLiked ? unlikeMutation : likeMutation;
    mutation.mutate(track.id, {
      onSettled: () => {
        togglingRef.current = false;
      },
    });
  }, [isLiked, likeMutation, unlikeMutation, track?.id]);

  const isCoverLoaded = useCoverReady(coverUrl);

  const { t } = useTranslation();
  const location = useLocation();

  const queueCards = useMemo(() => {
    const { queue, currentIndex } = player;
    return queue.slice(0, 50).map((item, index) => (
      <SongCard
        key={`${item.id}-${index}`}
        title={item.title}
        artists={item.artists}
        artistId={item.artistId}
        artistList={item.artistList}
        coverUrl={item.coverUrl || ""}
        duration={
          item.durationMs
            ? `${Math.floor(item.durationMs / 60000)}:${Math.floor(
                (item.durationMs % 60000) / 1000,
              )
                .toString()
                .padStart(2, "0")}`
            : undefined
        }
        explicit={item.explicit}
        onPlay={() => {
          void playerEngine.playTrack(
            item,
            queue,
            player.playbackContext,
            player.playbackContextCover,
            index,
            true,
          );
        }}
        className={`rounded-[12px] px-[8px] py-[10px] text-left transition-all duration-200 ${
          index === currentIndex
            ? "bg-black/[0.065] dark:bg-white/[0.08]"
            : "bg-transparent hover:bg-black/[0.035] dark:hover:bg-white/[0.04]"
        }`}
      />
    ));
  }, [player.queue, player.currentIndex, player.playbackContext, player.playbackContextCover]);

  const closeOthers = (opener: () => void) => {
    setSleepOpen(false);
    setEqOpen(false);
    setPipelineOpen(false);
    setSpeedOpen(false);
    setQueueOpen(false);
    setSyncOpen(false);
    opener();
  };

  const infoOrder = Math.min(
    elementOrder.indexOf("artwork"),
    elementOrder.indexOf("trackInfo"),
  );
  const timelineOrder = elementOrder.indexOf("timeline");
  const secondaryOrder = Math.max(
    elementOrder.indexOf("controls"),
    elementOrder.indexOf("volume"),
  );

  return (
    <div
      className="relative w-[min(880px,calc(100vw-24px))] rounded-[24px] border border-white/10 bg-black/45 shadow-[0_28px_64px_-28px_rgba(0,0,0,0.85)] backdrop-blur-2xl"
      role="group"
      aria-label={t("player.player")}
    >
      {/* Accent hairline across the console top, lit by the cover color. */}
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-x-6 top-0 h-px"
        style={{
          background:
            "linear-gradient(90deg, transparent, var(--player-accent, rgba(255,255,255,0.4)), transparent)",
          opacity: 0.55,
        }}
      />

      <div className="flex flex-wrap items-center gap-x-5 gap-y-3 px-4 py-3 md:px-5 md:py-[14px]">
        {/* Track: art thumb + names */}
        <div
          className="flex min-w-0 flex-1 items-center gap-3 md:flex-none md:basis-[220px]"
          style={{ order: infoOrder }}
        >
          <div
            className={`relative h-[52px] w-[52px] shrink-0 overflow-hidden rounded-[12px] bg-black/30 ring-1 ring-white/12 ${
              coverUrl && !isCoverLoaded ? "animate-pulse" : ""
            }`}
            style={{
              boxShadow:
                "0 8px 24px -10px rgba(0,0,0,0.8), 0 0 28px -8px var(--player-accent, transparent)",
            }}
          >
            <AnimatePresence>
              <motion.div
                key={track?.id || coverUrl || "empty"}
                initial={{ opacity: 0, filter: "blur(6px)" }}
                animate={{ opacity: 1, filter: "blur(0px)" }}
                exit={{ opacity: 0, filter: "blur(6px)" }}
                transition={{ duration: 0.2, ease: "easeOut" }}
                className="absolute inset-0"
              >
                {coverUrl ? (
                  <CoverImage
                    key={coverUrl}
                    src={coverUrl}
                    alt={trackTitle}
                    fill
                    sizes="52px"
                    priority
                    unoptimized
                    className="rounded-[12px] object-cover"
                  />
                ) : (
                  <div className="flex h-full w-full items-center justify-center bg-white/5 text-white/40">
                    <MusicNote size={22} />
                  </div>
                )}
              </motion.div>
            </AnimatePresence>
          </div>

          <div className="flex min-w-0 flex-col gap-[2px]">
            <p
              className="m-0 max-w-[280px] truncate text-[14.5px] font-[650] text-white"
              style={{ letterSpacing: "-0.015em", lineHeight: 1.25 }}
            >
              {trackTitle}
            </p>
            <p className="m-0 flex items-center gap-[5px] overflow-hidden text-[12px] leading-snug text-white/55">
              {track?.explicit && (
                <ExplicitBadge className="!bg-white/60 !text-black !pb-0 !leading-none shrink-0" />
              )}
              <ArtistLink
                name={trackArtists}
                artistId={track?.artistId}
                artistList={track?.artistList}
                onNavigate={() => {
                  if (location.pathname !== "/player") {
                    onClose?.();
                  }
                }}
                className="text-white/55"
              />
            </p>
          </div>

          {/* like toggle rides beside the names in the console */}
          <button
            type="button"
            aria-label={isLiked ? t("common.unlike") : t("common.like")}
            className={`ml-1 inline-flex h-[30px] w-[30px] shrink-0 items-center justify-center rounded-full transition-colors duration-150 ease-out active:scale-[0.9] border-none bg-transparent cursor-pointer ${
              isLiked ? "text-white" : "text-white/45 hover:text-white"
            }`}
            onClick={handleLikeToggle}
            style={{ cursor: "pointer" }}
          >
            <motion.span
              className="relative flex h-full w-full items-center justify-center"
              initial={false}
              animate={{ scale: isLiked ? 1.06 : 1 }}
              transition={
                isLiked
                  ? { type: "spring", stiffness: 500, damping: 24, mass: 0.5 }
                  : { duration: 0.14 }
              }
            >
              <motion.span
                initial={false}
                animate={{ opacity: isLiked ? 0 : 1 }}
                transition={{ duration: 0.12 }}
                className="absolute inset-0 flex items-center justify-center"
              >
                <HeartLine size={17} />
              </motion.span>
              <motion.span
                initial={false}
                animate={{ opacity: isLiked ? 1 : 0 }}
                transition={{ duration: 0.12 }}
                className="absolute inset-0 flex items-center justify-center"
                style={{ color: "var(--player-accent, #fff)" }}
              >
                <HeartFill size={17} />
              </motion.span>
            </motion.span>
          </button>
        </div>

        {/* Timeline + transport: always the dock's bottom band. */}
        <div
          className="flex basis-full flex-col gap-[6px]"
          style={{ order: 99 }}
        >
          <TimelineSlider
            positionMs={player.positionMs}
            durationMs={player.durationMs}
            onSeek={(pos) => playerEngine.seek(pos)}
            showTime
            size="md"
            className="w-full"
          />
          <div className="flex flex-wrap items-center justify-center gap-x-[8px] gap-y-1">
            <button
              type="button"
              aria-label={player.shuffle ? t("player.shuffle_on") : t("player.shuffle_off")}
              onClick={() => playerEngine.setShuffle(!player.shuffle)}
              className={`${ghostButton} ${player.shuffle ? "!text-white" : ""}`}
            >
              <Shuffle size={17} weight="Outline" />
              <ActiveDot on={player.shuffle} />
            </button>

            <button
              type="button"
              aria-label="Previous track"
              disabled={partyGuest}
              onClick={() => void playerEngine.skipPrevious()}
              className={`${ghostButton} disabled:opacity-40`}
            >
              <SkipPrevious size={19} weight="Bold" />
            </button>

            <button
              type="button"
              aria-label={player.status === "playing" ? "Pause" : "Play"}
              disabled={partyGuest}
              onClick={() => void playerEngine.togglePlayPause()}
              className="inline-flex h-[46px] w-[46px] items-center justify-center rounded-full bg-white text-black shadow-[0_10px_26px_-10px_rgba(0,0,0,0.9)] transition-[transform,background-color] duration-150 ease-[var(--motion-ease)] hover:scale-[1.045] active:scale-[0.94] shrink-0 border-none cursor-pointer disabled:opacity-40"
            >
              <PlayPauseIcon status={player.status} />
            </button>

            <button
              type="button"
              aria-label="Next track"
              disabled={partyGuest}
              onClick={() => void playerEngine.skipNext()}
              className={`${ghostButton} disabled:opacity-40`}
            >
              <SkipNext size={19} weight="Bold" />
            </button>

            <button
              type="button"
              aria-label="Repeat"
              onClick={() =>
                playerEngine.setRepeat(
                  // radio has no repeat-all: it refills instead of looping
                  nextRepeatMode(player.repeat, isRadioContext(player.playbackContext)),
                )
              }
              className={`${ghostButton} ${player.repeat !== "off" ? "!text-white" : ""}`}
            >
              {player.repeat === "one" ? (
                <RepeatOne size={17} />
              ) : (
                <Repeat size={17} />
              )}
              <ActiveDot on={player.repeat !== "off"} />
            </button>
          </div>

          {/* Volume sits on the center line, a step below the play key. */}
          <div
            className="mx-auto mt-3 flex justify-center"
            style={{ order: elementOrder.indexOf("volume") }}
          >
            <VolumePicker className="w-[170px]" size="sm" />
          </div>
        </div>

        {/* Secondary controls: top-right, opposite the track info. */}
        <div
          className="flex flex-wrap items-center justify-center gap-x-[2px] gap-y-1 md:justify-end"
          style={{ order: secondaryOrder }}
        >
          {/* Speed and pitch */}
          <div className="relative">
            <button
              type="button"
              aria-label="Speed and Pitch"
              title={`${t("player.speed_pitch") || "Speed and Pitch"}: x${(player.playbackRate ?? 1).toFixed(2)}`}
              onClick={() => closeOthers(() => setSpeedOpen((v) => !v))}
              className={`${ghostButton} ${
                speedOpen ||
                Math.abs((player.playbackRate ?? 1) - 1) > 0.001 ||
                Math.abs(player.pitchSemitones ?? 0) > 0.001
                  ? "!text-white"
                  : ""
              }`}
            >
              <PlaybackSpeed
                size={17}
                weight={
                  Math.abs((player.playbackRate ?? 1) - 1) > 0.001 ||
                  Math.abs(player.pitchSemitones ?? 0) > 0.001
                    ? "Bold"
                    : "Outline"
                }
              />
              <ActiveDot
                on={
                  Math.abs((player.playbackRate ?? 1) - 1) > 0.001 ||
                  Math.abs(player.pitchSemitones ?? 0) > 0.001
                }
              />
            </button>

            {speedOpen && (
              <div
                className="fixed inset-0 z-40"
                onClick={() => setSpeedOpen(false)}
                aria-hidden
              />
            )}
            <AnimatePresence>
              {speedOpen && (
                <motion.div
                  initial={{ opacity: 0, y: 6, scale: 0.98 }}
                  animate={{ opacity: 1, y: 0, scale: 1 }}
                  exit={{ opacity: 0, y: 6, scale: 0.98 }}
                  transition={{ duration: 0.14, ease: "easeOut" }}
                  className="absolute bottom-full right-0 md:left-1/2 md:right-auto md:-translate-x-1/2 mb-3 z-50 w-[270px] max-w-[calc(100vw-24px)] rounded-xl border border-white/10 bg-bg-panel/95 backdrop-blur p-3 shadow-lg"
                >
                  <SpeedPitchPicker onClose={() => setSpeedOpen(false)} />
                </motion.div>
              )}
            </AnimatePresence>
          </div>

          {/* Sleep timer */}
          <div className="relative">
            <button
              type="button"
              aria-label={t("player.sleep_timer.title")}
              title={
                sleepRemaining > 0
                  ? `${t("player.sleep_timer.title")} - ${formatSleepRemaining(sleepRemaining)}`
                  : t("player.sleep_timer.title")
              }
              onClick={() => closeOthers(() => setSleepOpen((v) => !v))}
              className={`${ghostButton} ${sleepRemaining > 0 ? "!text-white" : ""}`}
            >
              <MoonLine size={17} />
              <ActiveDot on={sleepRemaining > 0} />
            </button>

            {sleepOpen && (
              <div
                className="fixed inset-0 z-40"
                onClick={() => setSleepOpen(false)}
                aria-hidden
              />
            )}
            <AnimatePresence>
              {sleepOpen && (
                <motion.div
                  initial={{ opacity: 0, y: 6, scale: 0.98 }}
                  animate={{ opacity: 1, y: 0, scale: 1 }}
                  exit={{ opacity: 0, y: 6, scale: 0.98 }}
                  transition={{ duration: 0.14, ease: "easeOut" }}
                  className="absolute bottom-full right-0 md:left-1/2 md:right-auto md:-translate-x-1/2 mb-3 z-50 rounded-xl border border-white/10 bg-bg-panel/95 backdrop-blur px-3 py-2 shadow-lg"
                >
                  <SleepTimerControl onDone={() => setSleepOpen(false)} />
                </motion.div>
              )}
            </AnimatePresence>
          </div>

          {/* Lyrics sync nudge */}
          <div className="relative">
            <button
              type="button"
              aria-label={t("player.lyrics_offset") || "Lyrics sync"}
              title={t("player.lyrics_offset") || "Lyrics sync"}
              onClick={() => closeOthers(() => setSyncOpen((v) => !v))}
              className={`${ghostButton} ${
                syncOpen || useLyricsStore.getState().offsetMs !== 0 ? "!text-white" : ""
              }`}
            >
              <TimeLine size={17} />
              <ActiveDot on={useLyricsStore.getState().offsetMs !== 0} />
            </button>

            {syncOpen && (
              <div
                className="fixed inset-0 z-40"
                onClick={() => setSyncOpen(false)}
                aria-hidden
              />
            )}
            <AnimatePresence>
              {syncOpen && (
                <motion.div
                  initial={{ opacity: 0, y: 6, scale: 0.98 }}
                  animate={{ opacity: 1, y: 0, scale: 1 }}
                  exit={{ opacity: 0, y: 6, scale: 0.98 }}
                  transition={{ duration: 0.14, ease: "easeOut" }}
                  className="absolute bottom-full right-0 md:left-1/2 md:right-auto md:-translate-x-1/2 mb-3 z-50 rounded-xl border border-white/10 bg-bg-panel/95 backdrop-blur px-3 py-3 shadow-lg"
                >
                  <LyricSyncPicker onDone={() => setSyncOpen(false)} />
                </motion.div>
              )}
            </AnimatePresence>
          </div>

          {/* Equalizer */}
          <div className="relative">
            <button
              type="button"
              aria-label={t("settings.equalizer.title") || "Equalizer"}
              title={t("settings.equalizer.title") || "Equalizer"}
              onClick={() => closeOthers(() => setEqOpen((v) => !v))}
              className={`${ghostButton} ${eqOpen || equalizerEnabled ? "!text-white" : ""}`}
            >
              <Tuneing size={17} weight={equalizerEnabled ? "Bold" : "Outline"} />
              <ActiveDot on={equalizerEnabled} />
            </button>

            {eqOpen && (
              <div
                className="fixed inset-0 z-40"
                onClick={() => setEqOpen(false)}
                aria-hidden
              />
            )}
            <AnimatePresence>
              {eqOpen && (
                <motion.div
                  initial={{ opacity: 0, y: 6, scale: 0.98 }}
                  animate={{ opacity: 1, y: 0, scale: 1 }}
                  exit={{ opacity: 0, y: 6, scale: 0.98 }}
                  transition={{ duration: 0.14, ease: "easeOut" }}
                  className="absolute bottom-full right-0 md:left-1/2 md:right-auto md:-translate-x-1/2 mb-3 z-50 w-[300px] rounded-xl border border-white/10 bg-bg-panel/95 backdrop-blur px-3 py-3 shadow-lg"
                >
                  <EqualizerPanel />
                </motion.div>
              )}
            </AnimatePresence>
          </div>

          {/* Audio pipeline (also the playback source picker) */}
          <div className="relative">
            <button
              type="button"
              aria-label={t("player.pipeline.title") || "Audio pipeline"}
              title={t("player.pipeline.title") || "Audio pipeline"}
              onClick={() => closeOthers(() => setPipelineOpen((v) => !v))}
              className={`${ghostButton} ${pipelineOpen ? "!text-white" : ""}`}
            >
              <Soundwave size={17} weight={pipelineOpen ? "Bold" : "Outline"} />
            </button>

            {pipelineOpen && (
              <div
                className="fixed inset-0 z-40"
                onClick={() => setPipelineOpen(false)}
                aria-hidden
              />
            )}
            <AnimatePresence>
              {pipelineOpen && (
                <motion.div
                  initial={{ opacity: 0, y: 6, scale: 0.98 }}
                  animate={{ opacity: 1, y: 0, scale: 1 }}
                  exit={{ opacity: 0, y: 6, scale: 0.98 }}
                  transition={{ duration: 0.14, ease: "easeOut" }}
                  className="absolute bottom-full right-0 md:left-1/2 md:right-auto md:-translate-x-1/2 mb-3 z-50 w-[334px] max-w-[calc(100vw-24px)] rounded-xl border border-white/10 bg-bg-panel/95 backdrop-blur px-3 py-3 shadow-lg"
                >
                  <AudioPipelinePanel />
                </motion.div>
              )}
            </AnimatePresence>
          </div>

          {/* Queue */}
          <div className="relative">
            <button
              type="button"
              aria-label={t("player.queue")}
              title={t("player.queue")}
              onClick={() => closeOthers(() => setQueueOpen((v) => !v))}
              className={`${ghostButton} ${queueOpen ? "!text-white" : ""}`}
            >
              <Sidebar size={17} weight={queueOpen ? "Bold" : "Outline"} />
            </button>

            {queueOpen && (
              <div
                className="fixed inset-0 z-40"
                onClick={() => setQueueOpen(false)}
                aria-hidden
              />
            )}
            <AnimatePresence>
              {queueOpen && (
                <motion.div
                  initial={{ opacity: 0, y: 6, scale: 0.98 }}
                  animate={{ opacity: 1, y: 0, scale: 1 }}
                  exit={{ opacity: 0, y: 6, scale: 0.98 }}
                  transition={{ duration: 0.14, ease: "easeOut" }}
                  className="absolute bottom-full right-0 md:left-1/2 md:right-auto md:-translate-x-1/2 mb-3 z-50 max-h-[46vh] w-[320px] overflow-y-auto rounded-xl border border-white/10 bg-bg-panel/95 backdrop-blur px-2 py-2 shadow-lg"
                >
                  {queueCards.length > 0 ? (
                    <div className="flex flex-col gap-[2px]">{queueCards}</div>
                  ) : (
                    <p className="m-0 px-2 py-3 text-center text-[11px] text-text-tertiary">
                      {t("player.queue_empty")}
                    </p>
                  )}
                </motion.div>
              )}
            </AnimatePresence>
          </div>

          <DownloadButton className={`${ghostButton} !text-white/55`} iconSize={17} />

          <div>
            <button
              type="button"
              aria-label={t("devices.remote_title")}
              title={t("devices.remote_title")}
              onClick={() => useDeviceControlStore.getState().setOpen(true)}
              className={`${ghostButton} ${deviceConnected ? "!text-white" : ""}`}
            >
              <RemoteControlLine size={17} />
              <ActiveDot on={deviceConnected} />
            </button>
          </div>
          <div>
            <button
              type="button"
              aria-label={t("party.title")}
              title={t("party.title")}
              onClick={() => usePartyStore.getState().setOpen(true)}
              className={`${ghostButton} ${partyActive ? "!text-white" : ""}`}
            >
              <Group2Line size={17} />
              <ActiveDot on={partyActive} />
            </button>
          </div>
        </div>

      </div>
    </div>
  );
}

export default PlayerUiElements;
