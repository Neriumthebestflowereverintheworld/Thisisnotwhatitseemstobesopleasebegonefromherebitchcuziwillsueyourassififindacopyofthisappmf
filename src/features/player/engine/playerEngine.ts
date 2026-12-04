import {
  usePlayerStore,
  type PlayerCommand,
  type PlayerStatus,
  type RepeatMode,
  type PlayerState,
} from "../store/playerStore";
import { playerRuntime } from "./runtime";
import { invalidateCachedStream } from "./playbackSource";
import { isRadioContext, shouldRefillRadio } from "./radioMode";
import { computeNextIndex, peekAutoNextTrack } from "./queueNext";
import { pitchShifter } from "./pitchShifter";
import {
  api,
  type ApiRadioTrack,
  type LyricsCandidate,
  type LyricsSyncLevel,
  type PlaybackContext,
  type RecordPlaybackEventRequest,
} from "@/shared/api";
import { toClientTrack } from "@/shared/api/track";
import { LYRICS_PROVIDER_SET_VERSION } from "@/shared/contracts/lyrics";
import { fetchYouTubeMusicLyrics } from "@/shared/api/ytmusicLyrics";
import { log } from "@/shared/utils/logger";
import {
  parseRawLyrics,
  useLyricsStore,
  lyricsCache,
  shouldCacheLyricsCandidate,
  compareLyricsCandidates,
  isBetterLyricsCandidate,
  type CachedLyricsItem,
} from "@/features/lyrics";
import { preloadCoverArt } from "@/features/covers";
import { neritiumDb, type CachedLyricsRecord } from "@/shared/storage";
import { debouncedStorage } from "@/shared/utils/storage";
import { shuffleTracks } from "./smartShuffle";
import { rankSmartQueue, spreadArtists } from "./smartQueue";
import { showToast } from "@/shared/ui";
import { useNotificationStore } from "@/features/notifications";
import { createTranslatorSync, getStoredLocale } from "@/languages";
import type { Track } from "@/shared/types";
import { isAndroidApp } from "@/platform";
import {
  isPlaybackLocked,
  withPlaybackLockBypass,
} from "@/features/party/playbackLock";

const MAX_CONSECUTIVE_AUTO_SKIPS = 3;
const SEVEN_DAYS_MS = 7 * 24 * 60 * 60 * 1000;
const ONE_DAY_MS = 24 * 60 * 60 * 1000;

// Plain-text lyrics are usually a provider miss on a day the good sources
// were rate-limited, not a fact about the track, so retry them much sooner than
// synced lyrics, which are stable.
function lyricsTtlMs(candidate?: { syncLevel?: string } | null): number {
  return candidate?.syncLevel && candidate.syncLevel !== "plain"
    ? SEVEN_DAYS_MS
    : ONE_DAY_MS;
}

export { usePlayerStore, type PlayerStatus, type RepeatMode, type PlayerState };

function restoreOriginalRelativeOrder<T>(currentUpcoming: T[], referenceList: T[]): T[] {
  if (referenceList.length === 0) return currentUpcoming;
  const originalPosMap = new Map<unknown, number>();
  referenceList.forEach((item: unknown, idx) => {
    const key = (item as { id?: string })?.id ?? item;
    if (!originalPosMap.has(key)) {
      originalPosMap.set(key, idx);
    }
  });

  return [...currentUpcoming].sort((a: unknown, b: unknown) => {
    const keyA = (a as { id?: string })?.id ?? a;
    const keyB = (b as { id?: string })?.id ?? b;
    const posA = originalPosMap.has(keyA) ? originalPosMap.get(keyA)! : Number.MAX_SAFE_INTEGER;
    const posB = originalPosMap.has(keyB) ? originalPosMap.get(keyB)! : Number.MAX_SAFE_INTEGER;
    return posA - posB;
  });
}

function parsePlaybackContext(context: string | null): PlaybackContext | undefined {
  if (!context) return undefined;
  if (context.includes(":")) {
    const [type, ...rest] = context.split(":");
    return { type, id: rest.join(":") };
  }
  return { type: context };
}

// fresh station instance id so the backend can tell paginated waves apart
// even when seed + history windows coincide
function newRadioWaveId(): string {
  if (typeof crypto !== "undefined" && "randomUUID" in crypto) {
    return crypto.randomUUID();
  }
  return `wave-${Date.now().toString(36)}-${Math.floor(Math.random() * 0xffffffff).toString(36)}`;
}

type LyricsHint = { title: string; artist: string; durationMs?: number };

function lyricsHint(track: Track): LyricsHint {
  const artist = track.artistList?.[0]?.name || track.artists.split(",")[0] || "";
  return { title: track.title, artist: artist.trim(), durationMs: track.durationMs };
}

class PlaybackTelemetryTracker {
  private activeTrackId: string | null = null;
  private activeTrack: Track | null = null;
  private playbackSessionId: string = "";
  private listeningSessionId: string = "";
  private lastActivityTime: number = 0;
  private trackDurationMs = 0;
  private playedDurationMs = 0;
  private lastTickTime: number | null = null;
  private completed = false;
  private loopCount = 0;
  private hasSeekBackward = false;
  private context?: PlaybackContext;
  private readonly SESSION_TIMEOUT_MS = 30 * 60 * 1000;

  private getOrCreateListeningSession(): string {
    const now = Date.now();
    if (!this.listeningSessionId || now - this.lastActivityTime > this.SESSION_TIMEOUT_MS) {
      this.listeningSessionId =
        typeof crypto !== "undefined" && "randomUUID" in crypto
          ? crypto.randomUUID()
          : `ls_${Date.now()}_${Math.random().toString(36).slice(2, 9)}`;
    }
    this.lastActivityTime = now;
    return this.listeningSessionId;
  }

  private generatePlaybackSessionId(): string {
    return typeof crypto !== "undefined" && "randomUUID" in crypto
      ? crypto.randomUUID()
      : `ps_${Date.now()}_${Math.random().toString(36).slice(2, 9)}`;
  }

  public startTrack(track: Track, contextStr: string | null) {
    this.flushCurrentTrack();

    this.playbackSessionId = this.generatePlaybackSessionId();
    this.activeTrackId = track.id;
    this.activeTrack = track;
    this.trackDurationMs = track.durationMs ?? 0;
    this.playedDurationMs = 0;
    this.lastTickTime = null;
    this.completed = false;
    this.loopCount = 0;
    this.hasSeekBackward = false;
    this.context = parsePlaybackContext(contextStr);
    this.getOrCreateListeningSession();
  }

  public onPlaying() {
    const now = Date.now();
    this.lastTickTime = now;
    this.lastActivityTime = now;
  }

  public onPausedOrStopped() {
    const now = Date.now();
    this.lastActivityTime = now;
    if (this.lastTickTime !== null) {
      const delta = now - this.lastTickTime;
      if (delta > 0 && delta < 10000) {
        this.playedDurationMs += delta;
      }
      this.lastTickTime = null;
    }
  }

  public onTick(isPlaying: boolean) {
    if (!this.activeTrackId) return;

    const now = Date.now();
    this.lastActivityTime = now;

    if (isPlaying) {
      if (this.lastTickTime !== null) {
        const delta = now - this.lastTickTime;
        if (delta > 0 && delta < 5000) {
          this.playedDurationMs += delta;
        }
      }
      this.lastTickTime = now;
    } else {
      this.lastTickTime = null;
    }
  }

  public recordSeekBackward() {
    this.hasSeekBackward = true;
    this.lastActivityTime = Date.now();
  }

  public onTrackCompleted(isRepeatOne: boolean = false) {
    if (!this.activeTrackId) return;
    this.onPausedOrStopped();
    this.completed = true;
    if (isRepeatOne) {
      this.loopCount += 1;
    }
  }

  public flushCurrentTrack(): Promise<void> {
    if (!this.activeTrackId) return Promise.resolve();
    this.onPausedOrStopped();
    let reported: Promise<void> = Promise.resolve();

    const durationMs = this.trackDurationMs > 0 ? this.trackDurationMs : this.playedDurationMs;
    const rawRate = durationMs > 0 ? this.playedDurationMs / durationMs : this.completed ? 1.0 : 0.0;
    const completionRate = Math.min(1.0, Math.max(0.0, rawRate));
    const isSkipped = !this.completed && this.playedDurationMs < 30000;

    if (this.playedDurationMs >= 3000 || this.completed) {
      const snap = this.activeTrack;
      const artistsList = snap?.artistList?.length
        ? snap.artistList.map((a) => ({ id: a.id || "unknown", name: a.name }))
        : (snap?.artists
            ? snap.artists.split(",").map((name) => ({ id: snap?.artistId || "unknown", name: name.trim() }))
            : [{ id: "unknown", name: "Unknown Artist" }]);

      reported = this.sendEvent({
        playbackSessionId: this.playbackSessionId,
        listeningSessionId: this.getOrCreateListeningSession(),
        trackId: this.activeTrackId,
        trackSnapshot: snap ? {
          id: snap.id,
          title: snap.title || "Unknown Track",
          artists: artistsList,
          album: snap.album ? { id: snap.album.id || "", title: snap.album.title || "" } : undefined,
          cover: snap.coverUrl ? { url: snap.coverUrl, width: 512, height: 512 } : undefined,
          durationMs: snap.durationMs || this.trackDurationMs,
        } : undefined,
        playedDurationMs: Math.round(this.playedDurationMs),
        trackDurationMs: this.trackDurationMs > 0 ? this.trackDurationMs : undefined,
        completionRate: Number(completionRate.toFixed(4)),
        completed: this.completed,
        skipped: isSkipped,
        loopCount: this.loopCount,
        hasSeekBackward: this.hasSeekBackward,
        context: this.context,
      });
    }

    this.activeTrackId = null;
    this.activeTrack = null;
    this.playbackSessionId = "";
    this.lastTickTime = null;
    this.playedDurationMs = 0;
    this.completed = false;
    this.loopCount = 0;
    this.hasSeekBackward = false;
    return reported;
  }

  private sendEvent(payload: RecordPlaybackEventRequest): Promise<void> {
    return api.recordPlaybackEvent(payload).then(() => undefined, (err) => {
      log(
        "yellow",
        "telemetry",
        `playback event report failed: ${err instanceof Error ? err.message : String(err)}`,
      );
    });
  }
}

/** Weaves taste tracks into the seed wave: two seed tracks, then a taste
 *  track, repeating: the station keeps its anchor but sounds like the
 *  listener's history, not just one song's neighborhood. */
function interleaveTaste(base: ApiRadioTrack[], taste: ApiRadioTrack[]): ApiRadioTrack[] {
  if (taste.length === 0) return base;
  const out: ApiRadioTrack[] = [];
  let bi = 0;
  let ti = 0;
  while (bi < base.length || ti < taste.length) {
    for (let k = 0; k < 2 && bi < base.length; k++) out.push(base[bi++]);
    if (ti < taste.length) out.push(taste[ti++]);
  }
  return out;
}

class PlayerEngine {
  private sessionId = 0;
  private lyricsLoadToken = 0;
  private lyricsAbort: AbortController | null = null;
  private currentLyricsTrackId: string | null = null;
  private masterPlaylist: Track[] = [];
  private originalUpcomingQueue: Track[] = [];
  private telemetry = new PlaybackTelemetryTracker();
  private radioAppendTimeout: ReturnType<typeof setTimeout> | null = null;
  private radioWaveId: string | null = null;
  /** Recent listening ids, refreshed lazily ,  the taste anchor for radio. */
  private listeningHistoryIds: string[] = [];
  private listeningHistoryAt = 0;
  // single in-flight similar-tracks request, so a refill and an end-of-queue wait share it
  private radioFetchInFlight: Promise<void> | null = null;
  // seeds whose mix recently came back with nothing new: rotate away from them,
  // or the same overlapping mix gets re-fetched and the station dies
  private radioDrySeeds = new Map<string, number>();
  private radioNoticeShown = false;
  private consecutiveAutoSkips = 0;
  /** Manual skips this session, most recent last; smart queue avoids them. */
  private recentlySkipped: Track[] = [];
  private lastPreloadKey: string | null = null;
  private lastPreviousPreloadKey: string | null = null;
  private inFlightLyricsPrefetches = new Map<string, Promise<void>>();

  constructor() {
    usePlayerStore.setState({
      dispatch: this.dispatch.bind(this),
    });

    if (playerRuntime) {
      playerRuntime.onEnded = () => {
        const isRepeatOne = usePlayerStore.getState().repeat === "one";
        this.telemetry.onTrackCompleted(isRepeatOne);
      };
      playerRuntime.onError = (info: { trackId: string; message: string; fatal?: boolean }) =>
        this.handlePlaybackError(info);
    }

    if (typeof window !== "undefined") {
      const g = window as any;
      if (g.__playerEngineUnsub) {
        g.__playerEngineUnsub();
      }

      // Native queue-low handshake: the Android runtime relays it when the
      // native forward queue runs thin (and when the screen goes off), so the
      // window is re-stocked and the radio/autoplay queue extended while JS
      // can still run: event handlers fire even when background timers are
      // throttled to a crawl.
      window.addEventListener("neritium:queue-low", () => {
        this.preloadNextTrack(usePlayerStore.getState());
      });

      window.addEventListener("beforeunload", () => {
        this.telemetry.flushCurrentTrack();
      });

      let prevTrackId: string | null =
        usePlayerStore.getState().currentTrack?.id || null;
      let prevStatus: string = "idle";
      let prevQueueLength = usePlayerStore.getState().queue.length;
      let newTrack = false;
      const unsub = usePlayerStore.subscribe((state) => {
        const trackId = state.currentTrack?.id || null;
        const queueLength = state.queue.length;
        if (trackId !== prevTrackId) {
          prevTrackId = trackId;
          newTrack = true;
          this.lastPreloadKey = null;
          if (state.currentTrack) {
            this.telemetry.startTrack(state.currentTrack, state.playbackContext);
          } else {
            this.telemetry.flushCurrentTrack();
          }
          void this.fetchLyricsForTrack(state.currentTrack);
          this.preloadNextTrack(state);
        } else if (queueLength !== prevQueueLength) {
          // The queue grew (radio/autoplay refill) or shrank while the same
          // track plays: re-stock the native window so background advancement
          // keeps its runway.
          this.preloadNextTrack(state);
        }
        prevQueueLength = queueLength;

        if (state.status === "playing") {
          this.telemetry.onTick(true);
        } else {
          this.telemetry.onTick(false);
        }

        if (state.status !== prevStatus || newTrack) {
          if (state.status === "playing") {
            this.telemetry.onPlaying();
            this.consecutiveAutoSkips = 0;
          } else if (state.status === "paused" || state.status === "idle") {
            this.telemetry.onPausedOrStopped();
          }
          prevStatus = state.status;
          void this.syncDiscordPresence(state, newTrack);
          newTrack = false;
        }
      });

      g.__playerEngineUnsub = unsub;

      const restoreLyricsForHydratedTrack = () => {
        const state = usePlayerStore.getState();
        const restoredTrack = state.currentTrack;
        if (restoredTrack) {
          prevTrackId = restoredTrack.id;
          void this.fetchLyricsForTrack(restoredTrack);
          this.preloadNextTrack(state);
        }
      };

      if (usePlayerStore.persist.hasHydrated()) {
        restoreLyricsForHydratedTrack();
      } else {
        usePlayerStore.persist.onFinishHydration(restoreLyricsForHydratedTrack);
      }
    }
  }

  public subscribe(listener: () => void): () => void {
    return usePlayerStore.subscribe(listener);
  }

  public getSnapshot(): PlayerState {
    return usePlayerStore.getState();
  }

  public primeUserGesture(): void {
    // Intentionally a no-op placeholder for gesture priming
  }

  public dispatch(command: PlayerCommand): void {
    switch (command.type) {
      case "PLAY_REQUESTED":
        void this.playTrack(
          command.track,
          command.queue,
          command.context,
          command.contextCover,
        );
        break;
      case "PAUSE_REQUESTED":
        this.pause();
        break;
      case "RESUME_REQUESTED":
        this.resume();
        break;
      case "SEEK_COMMITTED":
        this.seek(command.positionMs);
        break;
      case "SKIP_NEXT":
        void this.skipNext(command.isAutoEnd);
        break;
      case "SKIP_PREVIOUS":
        void this.skipPrevious();
        break;
      case "SET_VOLUME":
        this.setVolume(command.volume);
        break;
      case "SET_PLAYBACK_RATE":
        this.setPlaybackRate(command.rate);
        break;
      case "SET_PITCH_SEMITONES":
        this.setPitchSemitones(command.semitones);
        break;
      case "TOGGLE_PLAY_PAUSE":
        this.togglePlayPause();
        break;
    }
  }

  public async playTrack(
    track: Track,
    queue?: Track[],
    context?: string | null,
    contextCover?: string | null,
    queueIndex?: number,
    preserveQueue?: boolean,
  ): Promise<void> {
    // Listen party guest: the host is authoritative for what plays.
    if (isPlaybackLocked()) return;
    const store = usePlayerStore.getState();
    const nextQueue = this.normalizeQueue(queue ?? [track], track);
    const nextIndex =
      queueIndex !== undefined
        ? queueIndex
        : Math.max(
            0,
            nextQueue.findIndex((item) => item.id === track.id),
          );

    this.sessionId += 1;
    const mySession = this.sessionId;
    this.radioWaveId = newRadioWaveId();
    this.recentlySkipped = [];
    this.radioDrySeeds.clear();

    if (context !== undefined) {
      store.setPlaybackContext(context);
    }
    if (contextCover !== undefined) {
      store.setPlaybackContextCover(contextCover);
    }
    let finalQueue = nextQueue;
    let finalIndex = nextIndex;

    const isSelectingFromCurrentQueue =
      preserveQueue === true ||
      (queueIndex !== undefined &&
        store.queue.length > 0 &&
        store.queue.length === nextQueue.length &&
        store.queue[queueIndex]?.id === track.id);

    if (!isSelectingFromCurrentQueue) {
      this.masterPlaylist = [...nextQueue];
    }

    if (!isSelectingFromCurrentQueue && store.shuffle && nextQueue.length > 1) {
      const played = nextQueue.slice(0, nextIndex);
      const selectedTrackItem = nextQueue[nextIndex] ?? track;
      const upcoming = nextQueue.slice(nextIndex + 1);

      this.originalUpcomingQueue = [...upcoming];
      const shuffledUpcoming = shuffleTracks(upcoming, {
        recent: played,
        smart: store.smartShuffle,
      });

      finalQueue = [...played, selectedTrackItem, ...shuffledUpcoming];
      finalIndex = nextIndex;
    } else if (!isSelectingFromCurrentQueue) {
      this.originalUpcomingQueue = [];
    }

    store.setQueue(finalQueue);

    const selectedTrack = finalQueue[finalIndex] ?? track;
    store.setCurrentTrack(selectedTrack, finalIndex);
    store.setPosition(0);
    store.setDuration(selectedTrack.durationMs ?? 0);
    store.setStatus("loading", null);

    if (playerRuntime) {
      void playerRuntime.loadAndPlay(selectedTrack);
    }

    this.maybeExtendQueue(mySession, selectedTrack.id, finalIndex, finalQueue.length);
  }

  public async playShuffled(
    tracks: Track[],
    context?: string | null,
    contextCover?: string | null,
    startIndex?: number,
  ): Promise<void> {
    if (isPlaybackLocked()) return;
    if (!tracks || tracks.length === 0) return;
    const store = usePlayerStore.getState();
    const seedIndex =
      startIndex !== undefined && startIndex >= 0 && startIndex < tracks.length
        ? startIndex
        : Math.floor(Math.random() * tracks.length);
    const seedTrack = tracks[seedIndex];
    const remaining = [
      ...tracks.slice(0, seedIndex),
      ...tracks.slice(seedIndex + 1),
    ];
    const shuffledRemaining = shuffleTracks(remaining, {
      recent: [seedTrack],
      smart: store.smartShuffle,
    });
    const finalQueue = [seedTrack, ...shuffledRemaining];

    this.masterPlaylist = [...tracks];
    this.originalUpcomingQueue = [...remaining];

    store.setShuffle(true);
    if (context !== undefined) {
      store.setPlaybackContext(context);
    }
    if (contextCover !== undefined) {
      store.setPlaybackContextCover(contextCover);
    }

    this.sessionId += 1;
    const mySession = this.sessionId;
    this.radioWaveId = newRadioWaveId();
    this.recentlySkipped = [];
    this.radioDrySeeds.clear();

    store.setQueue(finalQueue);
    store.setCurrentTrack(seedTrack, 0);
    store.setPosition(0);
    store.setDuration(seedTrack.durationMs ?? 0);
    store.setStatus("loading", null);

    if (playerRuntime) {
      void playerRuntime.loadAndPlay(seedTrack);
    }

    this.maybeExtendQueue(mySession, seedTrack.id, 0, finalQueue.length);
  }

  public async startRadioStation(track: Track): Promise<void> {
    if (isPlaybackLocked()) return;
    const store = usePlayerStore.getState();
    this.sessionId += 1;
    const mySession = this.sessionId;
    // new station, new wave instance
    this.radioWaveId = newRadioWaveId();
    const waveId = this.radioWaveId;

    store.setPlaybackContext(`radio:${track.id}`);
    // a station never loops back to its first track
    if (store.repeat === "all") store.setRepeat("off");
    store.setPlaybackContextCover(track.coverUrl ?? null);
    store.setQueue([track]);
    this.originalUpcomingQueue = [];

    store.setCurrentTrack(track, 0);
    store.setPosition(0);
    store.setDuration(track.durationMs ?? 0);
    store.setStatus("loading", null);

    if (playerRuntime) {
      void playerRuntime.loadAndPlay(track);
    }

    try {
      const historyIds = await this.loadListeningHistoryIds();
      const [response, tasteTracks] = await Promise.all([
        api.getRadio(track.id, { k: 14, wave_id: waveId, history: historyIds }),
        this.fetchListeningTasteTracks(new Set([track.id, ...historyIds.slice(-8)])),
      ]);
      if (mySession !== this.sessionId) return;
      // The station should sound like the listener, not just the seed: weave
      // tracks shaped by recent listening into the seed's wave.
      const additions = interleaveTaste(response.items, tasteTracks)
        .map(toClientTrack)
        .filter((item) => item.id !== track.id);

      if (additions.length === 0) {
        this.radioCouldNotStartNotice();
      }
      if (additions.length > 0) {
        const latestStore = usePlayerStore.getState();
        const updatedQueue = [track, ...additions];
        latestStore.setQueue(updatedQueue);
        if (latestStore.shuffle) {
          const upcoming = additions;
          this.originalUpcomingQueue = [...upcoming];
          const shuffledUpcoming = shuffleTracks(upcoming, {
            recent: [track],
            smart: latestStore.smartShuffle,
          });
          latestStore.setQueue([track, ...shuffledUpcoming]);
        }
        const sample = additions.slice(0, 3).map((t) => `"${t.title}" by ${t.artists || 'Unknown'}`).join(', ');
        log(
          "green",
          "radio",
          `started station for "${track.title}" with ${additions.length} tracks from Radio Wave engine: [${sample}]`,
        );
      }
    } catch (error) {
      log(
        "yellow",
        "radio",
        `radio fetch failed: ${error instanceof Error ? error.message : String(error)}`,
      );
      this.radioCouldNotStartNotice();
    }
  }

  public pause(): void {
    if (isPlaybackLocked()) return;
    const store = usePlayerStore.getState();
    const wasLoading = store.status === "loading";
    if (wasLoading) {
      playerRuntime?.cancelPendingLoad();
    }
    const audioEl = document.getElementById("neritium-audio") as HTMLAudioElement | null;
    if (audioEl && !Number.isNaN(audioEl.currentTime)) {
      store.setPosition(Math.round(audioEl.currentTime * 1000));
    }
    store.setStatus("paused");
    if (playerRuntime && !wasLoading) {
      playerRuntime.pause();
    }
  }

  public resume(): void {
    if (isPlaybackLocked()) return;
    const store = usePlayerStore.getState();
    if (playerRuntime) {
      if (
        store.currentTrack &&
        !playerRuntime.hasLoadedSourceFor(store.currentTrack.id)
      ) {
        void playerRuntime.loadAndPlay(store.currentTrack, store.positionMs);
      } else {
        store.setStatus("playing");
        playerRuntime.resume();
      }
    }
  }

  public togglePlayPause(): void {
    if (isPlaybackLocked()) return;
    const store = usePlayerStore.getState();
    if (store.status === "playing" || store.status === "loading") {
      this.pause();
    } else {
      this.resume();
    }
  }

  public async skipNext(isAutoEnd: boolean = false): Promise<void> {
    // Party guests don't pick tracks themselves, but natural track-end still
    // advances: the queue is synced from the host, so the guest lands on the
    // same track instead of idling until the host's next message arrives.
    if (isPlaybackLocked() && !isAutoEnd) return;
    const store = usePlayerStore.getState();
    // Manual skips tell the smart queue what not to bring back. Natural
    // track ends are not a verdict on the song.
    if (!isAutoEnd && store.currentTrack) {
      const skipped = store.currentTrack;
      this.recentlySkipped = [
        ...this.recentlySkipped.filter((track) => track.id !== skipped.id),
        skipped,
      ].slice(-12);
    }
    const nextIndex = this.computeNextIndex(isAutoEnd);

    if (nextIndex === null && isRadioContext(store.playbackContext) && store.currentTrack) {
      // radio ran dry (refill not back yet / failed earlier): fetch now and
      // carry on. Seeds are tried in order: the playing track, its queue
      // neighbour, then recent tracks whose stations are different mixes.
      // until one yields something new.
      const lengthBefore = store.queue.length;
      const waitSession = this.sessionId;
      store.setStatus("loading", null);
      if (this.radioAppendTimeout) {
        clearTimeout(this.radioAppendTimeout);
        this.radioAppendTimeout = null;
      }
      const now = Date.now();
      const isDry = (id: string): boolean => {
        const ts = this.radioDrySeeds.get(id);
        return ts !== undefined && now - ts < 10 * 60_000;
      };
      const previousTrackId =
        store.currentIndex > 0 ? store.queue[store.currentIndex - 1]?.id : undefined;
      const recentSeeds = store.queue
        .slice(-12)
        .reverse()
        .map((track) => track.id)
        .filter((id) => id !== store.currentTrack!.id && id !== previousTrackId);
      const seedIds = [store.currentTrack.id, previousTrackId, ...recentSeeds]
        .filter((id): id is string => Boolean(id))
        .filter((id, i, all) => all.indexOf(id) === i)
        .slice(0, 5);
      for (const [attempt, seedId] of seedIds.entries()) {
        if (attempt > 0 && isDry(seedId)) continue;
        // The first attempt joins a refill that may already be in flight; the
        // fallback seeds must issue their own request or they would just await
        // the same failed fetch.
        if (attempt === 0) await this.appendSimilarTracksForSeed(waitSession, seedId);
        else await this.fetchAndAppendSimilarTracks(waitSession, seedId);
        if (waitSession !== this.sessionId) return;
        if (usePlayerStore.getState().queue.length > lengthBefore) {
          await this.skipNext(isAutoEnd);
          return;
        }
      }
    }

    if (nextIndex === null) {
      this.stopPlayback();
      store.setStatus("idle");
      store.setPosition(0);
      store.setDuration(0);
      store.setCurrentTrack(null, -1);
      store.setFullscreen(false);
      return;
    }

    this.sessionId += 1;
    const mySession = this.sessionId;
    const nextTrack = store.queue[nextIndex];
    if (nextTrack) {
      // Optimistic synchronous UI update
      store.setCurrentTrack(nextTrack, nextIndex);
      store.setPosition(0);
      store.setDuration(nextTrack.durationMs ?? 0);
      store.setStatus("loading", null);

      if (playerRuntime) {
        void playerRuntime.loadAndPlay(nextTrack);
      }
      this.maybeExtendQueue(mySession, nextTrack.id, nextIndex, store.queue.length);
    }
  }

  public async skipPrevious(): Promise<void> {
    if (isPlaybackLocked()) return;
    const store = usePlayerStore.getState();
    if (store.queue.length === 0) return;

    // If playback is > 3 seconds, standard player behavior restarts the track
    if (store.positionMs > 3000) {
      this.seek(0);
      return;
    }

    const prevIndex =
      store.currentIndex > 0
        ? store.currentIndex - 1
        : store.repeat === "all" && !isRadioContext(store.playbackContext)
          ? store.queue.length - 1
          : 0;

    this.sessionId += 1;
    const mySession = this.sessionId;
    const prevTrack = store.queue[prevIndex];
    if (prevTrack) {
      // Optimistic synchronous UI update
      store.setCurrentTrack(prevTrack, prevIndex);
      store.setPosition(0);
      store.setDuration(prevTrack.durationMs ?? 0);
      store.setStatus("loading", null);

      if (playerRuntime) {
        void playerRuntime.loadAndPlay(prevTrack);
      }
      this.maybeExtendQueue(mySession, prevTrack.id, prevIndex, store.queue.length);
    }
  }

  public setVolume(volume: number): void {
    usePlayerStore.getState().setVolume(Math.min(1, Math.max(0, volume)));
  }

  public setVolumeSmooth(volume: number): void {
    this.setVolume(volume);
  }

  public setPlaybackRate(rate: number): void {
    pitchShifter.resumeContext();
    const clampedRate = Math.min(2.0, Math.max(0.5, Number(rate.toFixed(2))));
    const store = usePlayerStore.getState();
    if (store.isPitchLinked) {
      const semitones = Number((12 * Math.log2(clampedRate)).toFixed(1));
      store.setPitchSemitones(semitones);
    }
    store.setPlaybackRate(clampedRate);
  }

  public setPitchSemitones(semitones: number): void {
    pitchShifter.resumeContext();
    const clampedSemitones = Math.min(12, Math.max(-12, Number(semitones.toFixed(1))));
    const store = usePlayerStore.getState();
    if (store.isPitchLinked) {
      const rate = Number(Math.pow(2, clampedSemitones / 12).toFixed(2));
      const clampedRate = Math.min(2.0, Math.max(0.5, rate));
      store.setPlaybackRate(clampedRate);
    }
    store.setPitchSemitones(clampedSemitones);
  }

  public setIsPitchLinked(linked: boolean): void {
    pitchShifter.resumeContext();
    const store = usePlayerStore.getState();
    store.setIsPitchLinked(linked);
    if (linked) {
      const rate = store.playbackRate ?? 1;
      const semitones = Number((12 * Math.log2(rate)).toFixed(1));
      store.setPitchSemitones(semitones);
    }
  }

  public setKeepSpeedAcrossTracks(keep: boolean): void {
    usePlayerStore.getState().setKeepSpeedAcrossTracks(keep);
  }

  public setIsReverbEnabled(enabled: boolean): void {
    pitchShifter.resumeContext();
    usePlayerStore.getState().setIsReverbEnabled(enabled);
  }

  public setReverbLevel(level: number): void {
    pitchShifter.resumeContext();
    usePlayerStore.getState().setReverbLevel(level);
  }

  public resetSpeedAndPitch(): void {
    usePlayerStore.getState().resetSpeedAndPitch();
  }

  public setRepeat(mode: RepeatMode): void {
    usePlayerStore.getState().setRepeat(mode);
  }

  public setSmartShuffle(enabled: boolean): void {
    const store = usePlayerStore.getState();
    if (store.smartShuffle === enabled) return;
    store.setSmartShuffle(enabled);

    const { queue, currentIndex, shuffle } = store;
    if (!shuffle || queue.length === 0 || currentIndex < 0) return;

    const played = queue.slice(0, currentIndex);
    const current = queue[currentIndex];
    const upcoming = queue.slice(currentIndex + 1);
    if (upcoming.length === 0) return;

    const reordered = shuffleTracks(upcoming, {
      recent: [...played, current],
      smart: enabled,
    });
    store.setQueue([...played, current, ...reordered]);
  }

  /**
   * Pins the playback source (or clears the pin). The current track is
   * re-resolved from the chosen source right away ,  the resolver matches the
   * recording across catalogs when the pick cannot serve the track's raw id , 
   * and playback resumes at the same position from the new stream.
   */
  public async setSourcePreference(sourceId: string | null): Promise<void> {
    const store = usePlayerStore.getState();
    if (store.preferredSourceId === sourceId) return;
    store.setPreferredSourceId(sourceId);

    const track = store.currentTrack;
    if (!track || playerRuntime === null) return;
    invalidateCachedStream(track.id);

    const status = store.status;
    if ((status !== "playing" && status !== "paused") || isPlaybackLocked()) return;

    usePlayerStore.getState().setStatus("loading", null);
    if (isAndroidApp()) {
      void playerRuntime.loadAndPlay(track, store.positionMs, true);
    } else {
      void playerRuntime.loadAndPlay(track, store.positionMs, true, true);
    }
  }

  public setShuffle(enabled: boolean): void {
    const store = usePlayerStore.getState();
    if (store.shuffle === enabled) return;
    store.setShuffle(enabled);

    const { queue, currentIndex } = store;
    if (queue.length > 0 && currentIndex >= 0) {
      const played = queue.slice(0, currentIndex);
      const current = queue[currentIndex];
      const upcoming = queue.slice(currentIndex + 1);

      if (enabled) {
        this.originalUpcomingQueue = [...upcoming];
        const shuffledUpcoming = shuffleTracks(upcoming, {
          recent: [...played, current],
          smart: store.smartShuffle,
        });
        store.setQueue([...played, current, ...shuffledUpcoming]);
      } else {
        const referenceList =
          this.masterPlaylist.length > 0
            ? this.masterPlaylist
            : this.originalUpcomingQueue;
        const unshuffledUpcoming = restoreOriginalRelativeOrder(
          upcoming,
          referenceList,
        );
        store.setQueue([...played, current, ...unshuffledUpcoming]);
        this.originalUpcomingQueue = [];
      }
    }
  }

  public seek(positionMs: number, autoPlay: boolean = false): void {
    if (isPlaybackLocked()) return;
    const store = usePlayerStore.getState();
    const currentMs = store.positionMs;
    const durationMs = store.durationMs || store.currentTrack?.durationMs || 0;
    const nextMs = Math.round(
      Math.max(0, Math.min(durationMs || positionMs, positionMs)),
    );

    if (nextMs < currentMs - 3000) {
      this.telemetry.recordSeekBackward();
    }

    store.setPosition(nextMs);
    if (playerRuntime) {
      if (
        store.currentTrack &&
        !playerRuntime.hasLoadedSourceFor(store.currentTrack.id)
      ) {
        if (
          playerRuntime.getCurrentTrackId() === store.currentTrack.id &&
          store.status === "loading"
        ) {
          playerRuntime.setPendingSeek(nextMs);
          return;
        }
        if (autoPlay || store.status === "playing") {
          void playerRuntime.loadAndPlay(store.currentTrack, nextMs);
        }
        return;
      }
      playerRuntime.seek(nextMs);
      if (autoPlay && store.status !== "playing") {
        this.resume();
      }
    }
  }

  public seekAndPlay(positionMs: number): void {
    this.seek(positionMs, true);
  }

  public addToQueue(track: Track): void {
    const store = usePlayerStore.getState();
    const newQueue = [...store.queue, track];
    store.setQueue(newQueue);
    if (this.masterPlaylist.length > 0) {
      this.masterPlaylist.push(track);
    }
    if (store.shuffle) {
      this.originalUpcomingQueue.push(track);
    }
    this.preloadNextTrack(store);
  }

  public playNext(track: Track): void {
    const store = usePlayerStore.getState();
    const currentQueue = store.queue;
    const currentIndex = store.currentIndex;

    if (currentQueue.length === 0) {
      void this.playTrack(track, [track]);
      return;
    }

    const nextQueue = [
      ...currentQueue.slice(0, currentIndex + 1),
      track,
      ...currentQueue.slice(currentIndex + 1),
    ];
    store.setQueue(nextQueue);
    if (this.masterPlaylist.length > 0) {
      const currentTrack = store.currentTrack;
      const masterIdx = currentTrack
        ? this.masterPlaylist.findIndex((t) => t.id === currentTrack.id)
        : -1;
      if (masterIdx >= 0) {
        this.masterPlaylist.splice(masterIdx + 1, 0, track);
      } else {
        this.masterPlaylist.push(track);
      }
    }
    if (store.shuffle) {
      this.originalUpcomingQueue.unshift(track);
    }
    this.preloadNextTrack(store);
  }

  public async stopAndClear(): Promise<void> {
    const reported = this.telemetry.flushCurrentTrack();
    if (this.radioAppendTimeout) {
      clearTimeout(this.radioAppendTimeout);
      this.radioAppendTimeout = null;
    }
    this.radioFetchInFlight = null;
    this.radioWaveId = null;
    this.lyricsAbort?.abort();
    this.lyricsAbort = null;
    this.lyricsLoadToken += 1;
    this.currentLyricsTrackId = null;
    this.masterPlaylist = [];
    this.originalUpcomingQueue = [];
    this.lastPreloadKey = null;
    this.consecutiveAutoSkips = 0;
    playerRuntime?.stop();
    usePlayerStore.getState().resetPlayback();
    useLyricsStore.getState().reset();
    debouncedStorage.flush();
    await reported;
  }

  public clearQueue(): void {
    usePlayerStore.getState().clearQueue();
    this.masterPlaylist = [];
    this.originalUpcomingQueue = [];
  }

  public reorderQueue(fromIndex: number, toIndex: number): void {
    const store = usePlayerStore.getState();
    const queue = [...store.queue];
    if (
      fromIndex < 0 ||
      fromIndex >= queue.length ||
      toIndex < 0 ||
      toIndex >= queue.length ||
      fromIndex === toIndex
    ) {
      return;
    }

    const [movedItem] = queue.splice(fromIndex, 1);
    queue.splice(toIndex, 0, movedItem);

    let newCurrentIndex = store.currentIndex;
    if (store.currentIndex === fromIndex) {
      newCurrentIndex = toIndex;
    } else if (fromIndex < store.currentIndex && toIndex >= store.currentIndex) {
      newCurrentIndex -= 1;
    } else if (fromIndex > store.currentIndex && toIndex <= store.currentIndex) {
      newCurrentIndex += 1;
    }

    store.setQueue(queue);
    if (newCurrentIndex !== store.currentIndex) {
      store.setCurrentTrack(store.currentTrack, newCurrentIndex);
    }
    this.preloadNextTrack(store);
  }

  public removeFromQueue(index: number): void {
    const store = usePlayerStore.getState();
    const queue = store.queue;
    if (index < 0 || index >= queue.length) return;

    const removed = queue[index];
    const nextQueue = queue.filter((_, i) => i !== index);

    const masterIdx = this.masterPlaylist.findIndex((t) => t.id === removed.id);
    if (masterIdx >= 0) this.masterPlaylist.splice(masterIdx, 1);
    const upcomingIdx = this.originalUpcomingQueue.findIndex(
      (t) => t.id === removed.id,
    );
    if (upcomingIdx >= 0) this.originalUpcomingQueue.splice(upcomingIdx, 1);

    // Removing the playing track moves playback to the one taking its place.
    if (index === store.currentIndex) {
      if (nextQueue.length === 0) {
        void this.stopAndClear();
        return;
      }
      const nextIndex = Math.min(index, nextQueue.length - 1);
      const nextTrack = nextQueue[nextIndex]!;
      void this.playTrack(
        nextTrack,
        nextQueue,
        store.playbackContext,
        store.playbackContextCover,
        nextIndex,
        true,
      );
      return;
    }

    const newCurrentIndex =
      index < store.currentIndex ? store.currentIndex - 1 : store.currentIndex;
    store.setQueue(nextQueue);
    if (newCurrentIndex !== store.currentIndex) {
      store.setCurrentTrack(store.currentTrack, newCurrentIndex);
    }
    this.preloadNextTrack(usePlayerStore.getState());
  }

  public snapshotQueue(): Track[] {
    return [...usePlayerStore.getState().queue];
  }

  private stopPlayback(): void {
    if (playerRuntime) {
      playerRuntime.pause();
    }
  }

  private normalizeQueue(queue: Track[], selected: Track): Track[] {
    if (queue.length === 0) return [selected];
    return queue.map((item) => ({
      ...item,
      coverUrl: item.coverUrl || selected.coverUrl,
      durationMs: item.durationMs ?? 0,
    }));
  }

  private handlePlaybackError(info: {
    trackId: string;
    message: string;
    fatal?: boolean;
  }): void {
    const store = usePlayerStore.getState();
    if (!store.currentTrack || store.currentTrack.id !== info.trackId) return;

    const track = store.currentTrack;
    const translate = createTranslatorSync(getStoredLocale());

    // A capability failure (this client cannot resolve streams at all) is not a
    // broken track: skipping every song would only churn the queue. Report it
    // once, pause, and leave the queue where it is.
    if (info.fatal) {
      log("red", "playback", `playback unsupported here: ${info.message}`);
      showToast(info.message, "error", {
        description: track.artists ? `${track.title} ,  ${track.artists}` : track.title,
      });
      this.consecutiveAutoSkips = 0;
      this.stopPlayback();
      store.setStatus("paused");
      return;
    }

    this.consecutiveAutoSkips += 1;

    if (this.consecutiveAutoSkips > MAX_CONSECUTIVE_AUTO_SKIPS) {
      log(
        "red",
        "playback",
        `${this.consecutiveAutoSkips} consecutive tracks failed to play ,  stopping instead of skipping further`,
      );
      showToast(translate("player.playback_stopped_too_many_errors"), "error");
      this.consecutiveAutoSkips = 0;
      this.stopPlayback();
      store.setStatus("idle");
      store.setPosition(0);
      store.setDuration(0);
      store.setCurrentTrack(null, -1);
      return;
    }

    console.error("[PlaybackError]", info.trackId, info.message);
    log("yellow", "playback", `"${track.title}" failed (${info.message}) ,  skipping to next`);
    showToast(translate("player.track_unavailable_title"), "error", {
      description: track.artists ? `${track.title} ,  ${track.artists}` : track.title,
    });
    // Internal recovery, not a user command: a party guest must still be able
    // to skip past a failed track rather than wedging until the host's next
    // state message.
    withPlaybackLockBypass(() => {
      void this.skipNext(false);
    });
  }

  private computeNextIndex(isAutoEnd: boolean = false): number | null {
    // Shared with the runtimes (crossfade trigger) via queueNext.ts so the
    // blended handover song and the queue's actual landing track never drift.
    return computeNextIndex(usePlayerStore.getState(), isAutoEnd);
  }

  /** queue refill trigger: radio refills early (a few tracks left), autoplay-similar on the last track */
  private maybeExtendQueue(
    session: number,
    seedTrackId: string,
    index: number,
    queueLength: number,
  ): void {
    const radio = isRadioContext(usePlayerStore.getState().playbackContext);
    const due = radio ? shouldRefillRadio(queueLength, index) : index === queueLength - 1;
    if (due) this.scheduleRadioRefill(session, seedTrackId);
  }

  /**
   * Picks the seed for the next radio fetch. Normally the playing track, but
   * when that seed's mix keeps coming back with nothing new, rotate to a
   * recent track in the queue: a different track means a genuinely different
   * YouTube mix, which is what keeps an endless station endless.
   */
  private pickRadioSeed(currentTrackId: string, queue: Track[]): string {
    const now = Date.now();
    const isDry = (id: string): boolean => {
      const ts = this.radioDrySeeds.get(id);
      return ts !== undefined && now - ts < 10 * 60_000;
    };
    if (!isDry(currentTrackId)) return currentTrackId;
    const recent = queue.slice(-12).reverse();
    const fresh = recent.filter((track) => track.id !== currentTrackId && !isDry(track.id));
    if (fresh.length === 0) return currentTrackId;
    return fresh[Math.floor(Math.random() * Math.min(fresh.length, 6))].id;
  }

  private scheduleRadioRefill(session: number, seedTrackId: string): void {
    if (this.radioAppendTimeout) {
      clearTimeout(this.radioAppendTimeout);
      this.radioAppendTimeout = null;
    }

    this.radioAppendTimeout = setTimeout(() => {
      const queue = usePlayerStore.getState().queue;
      const seed = this.pickRadioSeed(seedTrackId, queue);
      void this.appendSimilarTracksForSeed(session, seed);
    }, 400);
    // Hidden-page timers are throttled to a crawl (and can freeze entirely
    // with the screen off), so a pending refill must not wait on one.
    if (typeof document !== "undefined" && document.hidden) {
      clearTimeout(this.radioAppendTimeout);
      this.radioAppendTimeout = null;
      const queue = usePlayerStore.getState().queue;
      const seed = this.pickRadioSeed(seedTrackId, queue);
      void this.appendSimilarTracksForSeed(session, seed);
    }
  }

  private appendSimilarTracksForSeed(session: number, seedTrackId: string): Promise<void> {
    if (this.radioFetchInFlight) return this.radioFetchInFlight;
    const run = this.fetchAndAppendSimilarTracks(session, seedTrackId).finally(() => {
      if (this.radioFetchInFlight === run) this.radioFetchInFlight = null;
    });
    this.radioFetchInFlight = run;
    return run;
  }

  /**
   * One radio request, with a second attempt when the first is refused. The
   * endpoint is bot-checked and a single 403 used to end the station: the queue
   * drained and playback stopped after a handful of tracks.
   */
  private async requestRadioTracks(
    seedTrackId: string,
    historyIds: string[],
    waveId: string,
  ): Promise<ApiRadioTrack[]> {
    const request = () =>
      api.getRadio(seedTrackId, {
        history: historyIds.slice(-20),
        k: 20,
        wave_id: waveId,
      });
    try {
      return (await request()).items;
    } catch (error) {
      log(
        "yellow",
        "radio",
        `radio fetch failed, retrying: ${error instanceof Error ? error.message : String(error)}`,
      );
      await new Promise((resolve) => setTimeout(resolve, 700));
      return (await request()).items;
    }
  }

  /** Tell the user once per session that the radio could not fetch tracks. */
  private radioCouldNotStartNotice(): void {
    if (this.radioNoticeShown) return;
    this.radioNoticeShown = true;
    const translate = createTranslatorSync(getStoredLocale());
    try {
      useNotificationStore.getState().push({
        kind: "info",
        title: translate("player.radio_warming_title"),
        body: translate("player.radio_warming_body"),
        silent: true,
      });
    } catch {
      showToast(translate("player.radio_warming_title"), "info");
    }
  }

  /** Recent listening ids for radio shaping, cached for 10 minutes. */
  private async loadListeningHistoryIds(): Promise<string[]> {
    if (Date.now() - this.listeningHistoryAt < 600_000 && this.listeningHistoryIds.length > 0) {
      return this.listeningHistoryIds;
    }
    try {
      const history = await api.getHistory(undefined, 30);
      const ids: string[] = [];
      const seen = new Set<string>();
      for (const item of history.items) {
        const id = item.track?.id;
        if (id && !seen.has(id)) {
          seen.add(id);
          ids.push(id);
        }
      }
      this.listeningHistoryIds = ids;
      this.listeningHistoryAt = Date.now();
    } catch {
      this.listeningHistoryIds = [];
      this.listeningHistoryAt = Date.now();
    }
    return this.listeningHistoryIds;
  }

  /** Fetches small radio waves around the most recent listening, minus what
   *  is already queued or seeded, so the station reflects the listener. */
  private async fetchListeningTasteTracks(exclude: Set<string>): Promise<ApiRadioTrack[]> {
    const seeds = (await this.loadListeningHistoryIds())
      .filter((id) => !exclude.has(id))
      .slice(0, 2);
    if (seeds.length === 0) return [];
    const settled = await Promise.allSettled(
      seeds.map((seedId) => api.getRadio(seedId, { k: 8, history: this.listeningHistoryIds })),
    );
    const pool: ApiRadioTrack[] = [];
    const seen = new Set<string>(exclude);
    for (const result of settled) {
      if (result.status !== "fulfilled") continue;
      for (const item of result.value.items) {
        if (seen.has(item.id)) continue;
        seen.add(item.id);
        pool.push(item);
      }
    }
    return pool;
  }

  private async fetchAndAppendSimilarTracks(
    session: number,
    seedTrackId: string,
  ): Promise<void> {
    const currentState = usePlayerStore.getState();
    // radio always continues; plain lists only when "autoplay similar" is on
    const radio = isRadioContext(currentState.playbackContext);
    if (!radio && !currentState.autoplaySimilar) return;
    const startContext = currentState.playbackContext;

    const historyIds = [...currentState.queue.map((track) => track.id)];
    // Refills also carry the listener's recent history, so the wave engine
    // personalizes beyond the seed track.
    for (const id of await this.loadListeningHistoryIds()) {
      if (!historyIds.includes(id)) historyIds.push(id);
    }
    // keep paginating the same wave instance across queue generations
    if (!this.radioWaveId) this.radioWaveId = newRadioWaveId();
    const waveId = this.radioWaveId;

    let items: ApiRadioTrack[];
    try {
      items = await this.requestRadioTracks(seedTrackId, historyIds, waveId);
    } catch (error) {
      log(
        "yellow",
        "radio",
        `similar tracks fetch failed: ${error instanceof Error ? error.message : String(error)}`,
      );
      return;
    }

    const state = usePlayerStore.getState();
    // radio: still valid while the same station plays (skipping within it is fine);
    // anything else: only for the exact track session that asked
    if (radio ? state.playbackContext !== startContext : session !== this.sessionId) return;
    if (!radio && !state.autoplaySimilar) return;

    const queuedIds = new Set(state.queue.map((track) => track.id));
    // A just-skipped artist comes back too often in radio: YouTube's mix
    // rebuilds around the seed, so the skip filter applies to radio as well,
    // not only to curated autoplay.
    const skippedArtists = new Set(
      this.recentlySkipped.slice(-3).map((track) => track.artists || track.artistList?.[0]?.name || ""),
    );
    const additions = items
      .map(toClientTrack)
      .filter(
        (track) =>
          !queuedIds.has(track.id) &&
          !skippedArtists.has(track.artists || track.artistList?.[0]?.name || ""),
      );
    if (additions.length === 0) {
      // This seed's mix is fully queued already: mark it dry so the next
      // refill rotates to a different seed instead of hitting it again.
      this.radioDrySeeds.set(seedTrackId, Date.now());
      return;
    }
    this.radioDrySeeds.delete(seedTrackId);

    // Smart shuffle also curates what autoplay adds: keep the closest match to
    // the playing track first, and do not hand a just-skipped artist straight
    // back. Radio keeps the station's feel but gets artist clusters spread so
    // three songs from one artist never land back to back.
    const seedTrack =
      state.queue.find((track) => track.id === seedTrackId) ?? state.currentTrack;
    const ordered =
      state.smartShuffle && !radio
        ? rankSmartQueue(additions, {
            seed: seedTrack,
            history: state.queue.slice(0, Math.max(0, state.currentIndex)),
            skipped: this.recentlySkipped,
          })
        : spreadArtists(additions);

    const sample = ordered.slice(0, 3).map((t) => `"${t.title}" by ${t.artists || 'Unknown'}`).join(', ');
    log(
      "green",
      "radio",
      `appending ${ordered.length} tracks from Radio Wave engine (wave=${waveId.slice(0, 8)} history=${historyIds.length}): [${sample}]`,
    );
    state.setQueue([...state.queue, ...ordered]);
    this.preloadNextTrack(state);
  }

  private async syncDiscordPresence(
    _state: PlayerState,
    _trackChanged: boolean = false,
  ): Promise<void> {
  }

  private preloadNextTrack(state: PlayerState): void {
    const queue = state.queue;
    const currentIndex = state.currentIndex;
    const currentId = state.currentTrack?.id || "none";
    // Keep the radio/autoplay queue ahead of the native window from here too:
    // after a background-adopted native advance no SKIP_NEXT dispatch happens,
    // so without this check the queue would drain while the WebView is frozen.
    if (state.currentTrack) {
      this.maybeExtendQueue(
        this.sessionId,
        state.currentTrack.id,
        currentIndex,
        queue.length,
      );
    }
    let nextTrack: Track | null = null;
    if (currentIndex >= 0 && currentIndex < queue.length - 1) {
      nextTrack = queue[currentIndex + 1];
    } else if (state.repeat === "all" && queue.length > 0 && !isRadioContext(state.playbackContext)) {
      nextTrack = queue[0];
    }

    const previousIndex =
      currentIndex > 0
        ? currentIndex - 1
        : state.repeat === "all" && !isRadioContext(state.playbackContext)
          ? queue.length - 1
          : -1;
    const previousTrack = previousIndex >= 0 ? queue[previousIndex] : null;
    const previousKey =
      previousTrack && previousTrack.id !== state.currentTrack?.id
        ? `${currentId}<-${previousTrack.id}`
        : null;
    if (previousKey !== this.lastPreviousPreloadKey) {
      this.lastPreviousPreloadKey = previousKey;
      if (previousTrack && previousTrack.id !== state.currentTrack?.id) {
        void playerRuntime?.preloadPreviousTrack(previousTrack);
      } else {
        playerRuntime?.clearPreloadedPreviousTrack();
      }
    }

    if (!nextTrack) {
      this.lastPreloadKey = null;
      playerRuntime?.clearPreloadedTrack();
      return;
    }

    // The key includes the queue length so a grown queue (radio/autoplay
    // refill landing) re-stocks the native window instead of being skipped as
    // "same current -> next pair": that early return used to leave native
    // with whatever few tracks existed at track-change time.
    const preloadKey = `${currentId}->${nextTrack.id}:${queue.length}`;
    if (this.lastPreloadKey === preloadKey) return;
    this.lastPreloadKey = preloadKey;

    if (nextTrack.coverUrl) {
      void preloadCoverArt(nextTrack.coverUrl);
    }

    if (!lyricsCache.has(nextTrack.id)) {
      void this.prefetchLyrics(nextTrack.id, lyricsHint(nextTrack));
    }

    void neritiumDb.putTrack(nextTrack);

    if (playerRuntime) {
      void playerRuntime.preloadTrack(
        nextTrack,
        peekAutoNextTrack(state)?.id === nextTrack.id,
      );
    }

  }

  private async prefetchLyrics(trackId: string, hint?: LyricsHint): Promise<void> {
    if (!trackId) return;

    if (lyricsCache.has(trackId)) return;
    if (this.inFlightLyricsPrefetches.has(trackId)) {
      return this.inFlightLyricsPrefetches.get(trackId);
    }

    const prefetchPromise = (async () => {
      try {
        const existing = await neritiumDb.getLyrics(trackId);
        if (existing) {
          const lastChecked = existing.lastCheckedAt || 0;
          if (Date.now() - lastChecked < lyricsTtlMs(existing)) {
            return;
          }
        }

        let bestCandidate: LyricsCandidate | null = null;
        const providers: {
          provider: string;
          syncLevel: LyricsSyncLevel;
          quality: number;
          candidate: LyricsCandidate;
        }[] = [];
        const controller = new AbortController();
        const timeout = setTimeout(() => controller.abort(), 8000);
        for await (const event of api.streamLyrics(trackId, controller.signal, hint)) {
          if (event.type === "provider" && event.status === "found") {
            const candidate = event.candidate;
            if (shouldCacheLyricsCandidate(candidate)) {
              lyricsCache.setProvider(trackId, candidate);
            }
            providers.push({
              provider: candidate.provider,
              syncLevel: candidate.syncLevel,
              quality: candidate.quality.total,
              candidate,
            });
            if (!bestCandidate || isBetterLyricsCandidate(candidate, bestCandidate)) {
              bestCandidate = candidate;
            }
          } else if (event.type === "done") {
            break;
          }
        }
        clearTimeout(timeout);

        if (bestCandidate && shouldCacheLyricsCandidate(bestCandidate)) {
          lyricsCache.set(trackId, bestCandidate, providers);
          void neritiumDb.putLyrics({
            trackId,
            syncLevel: bestCandidate.syncLevel,
            quality: bestCandidate.quality.total,
            activeProvider: bestCandidate.provider,
            availableProviders: providers,
            rawLyrics: bestCandidate.lyrics.content,
            rawFormat: bestCandidate.lyrics.format,
            candidate: bestCandidate,
            lastCheckedAt: Date.now(),
            updatedAt: Date.now(),
          });
        }
      } catch {
      } finally {
        this.inFlightLyricsPrefetches.delete(trackId);
      }
    })();

    this.inFlightLyricsPrefetches.set(trackId, prefetchPromise);
    return prefetchPromise;
  }

  private async fetchLyricsForTrack(track: Track | null): Promise<void> {
    const lyricsStore = useLyricsStore.getState();

    if (!track) {
      this.currentLyricsTrackId = null;
      lyricsStore.reset();
      return;
    }

    const trackId = track.id;
    if (
      this.currentLyricsTrackId === trackId &&
      lyricsStore.currentLyricsTrackId === trackId
    ) {
      return;
    }

    this.currentLyricsTrackId = trackId;
    const token = ++this.lyricsLoadToken;
    this.lyricsAbort?.abort();
    const controller = new AbortController();
    this.lyricsAbort = controller;
    let bestCandidate: LyricsCandidate | null = null;

    const memoryCached = lyricsCache.get(trackId);
    let cached: CachedLyricsItem | CachedLyricsRecord | null = memoryCached || null;
    if (!cached) {
      try {
        cached = await neritiumDb.getLyrics(trackId);
      } catch {
        cached = null;
      }
    }

    if (cached && cached.candidate) {
      bestCandidate = cached.candidate;
      const parsed = parseRawLyrics(
        cached.candidate.lyrics.content,
        cached.candidate.lyrics.format,
      );
      lyricsStore.setLyricsState({
        lyricsLoading: false,
        lyricsError: null,
        rawLyrics: cached.candidate.lyrics.content,
        rawFormat: cached.candidate.lyrics.format,
        braccatoLyrics: parsed.braccatoLyrics,
        syncedLines: parsed.syncedLines,
        plainLyrics: parsed.plainLyrics,
        lyricsQuality: cached.candidate.quality.total,
        currentLyricsTrackId: trackId,
        activeProvider: cached.candidate.provider,
        availableProviders: cached.availableProviders || [
          {
            provider: cached.candidate.provider,
            syncLevel: cached.candidate.syncLevel,
            quality: cached.candidate.quality.total,
            candidate: cached.candidate,
          },
        ],
      });

      const lastChecked = (cached as any).lastCheckedAt || (cached as any).timestamp || 0;
      log("cyan", "lyrics", `cache hit for "${track.title}" (age: ${Math.round((Date.now() - lastChecked) / 1000)}s)`);
      const isStale =
        Date.now() - lastChecked >= lyricsTtlMs(cached.candidate) ||
        ((cached as any).providerSetVersion ?? 0) <
          LYRICS_PROVIDER_SET_VERSION;
      if (!isStale || (cached as any).userLocked) {
        return;
      }

      void neritiumDb.updateLyricsChecked(trackId);
    } else {
      lyricsStore.setLyricsState({
        lyricsLoading: true,
        lyricsError: null,
        rawLyrics: null,
        rawFormat: null,
        braccatoLyrics: [],
        syncedLines: [],
        plainLyrics: null,
        lyricsQuality: 0,
        currentLyricsTrackId: trackId,
        activeProvider: null,
        availableProviders: [],
      });
    }

    if (this.inFlightLyricsPrefetches.has(trackId)) {
      try {
        await this.inFlightLyricsPrefetches.get(trackId);
        if (token !== this.lyricsLoadToken || controller.signal.aborted) return;
        const freshCached = lyricsCache.get(trackId) || (await neritiumDb.getLyrics(trackId));
        if (freshCached && freshCached.candidate) {
          const parsed = parseRawLyrics(
            freshCached.candidate.lyrics.content,
            freshCached.candidate.lyrics.format,
          );
          lyricsStore.setLyricsState({
            lyricsLoading: false,
            lyricsError: null,
            rawLyrics: freshCached.candidate.lyrics.content,
            rawFormat: freshCached.candidate.lyrics.format,
            braccatoLyrics: parsed.braccatoLyrics,
            syncedLines: parsed.syncedLines,
            plainLyrics: parsed.plainLyrics,
            lyricsQuality: freshCached.candidate.quality.total,
            currentLyricsTrackId: trackId,
            activeProvider: freshCached.candidate.provider,
            availableProviders: freshCached.availableProviders || [],
          });
          return;
        }
      } catch {}
    }

    log("cyan", "lyrics", `fetching for "${track.title}"`);

    try {
      for await (const event of api.streamLyrics(trackId, controller.signal, lyricsHint(track))) {
        if (token !== this.lyricsLoadToken || controller.signal.aborted) break;

        if (event.type === "provider" && event.status === "found") {
          const candidate = event.candidate;
          const currentStore = useLyricsStore.getState();
          const option = {
            provider: candidate.provider,
            syncLevel: candidate.syncLevel,
            quality: candidate.quality.total,
            candidate,
          };
          const updatedProviders = [
            ...currentStore.availableProviders.filter(
              (p) => p.provider !== candidate.provider,
            ),
            option,
          ].sort((a, b) => compareLyricsCandidates(a.candidate, b.candidate));

          // cache provider individually if it satisfies provider rules
          if (shouldCacheLyricsCandidate(candidate)) {
            lyricsCache.setProvider(trackId, candidate);
          }

          if (
            !bestCandidate ||
            isBetterLyricsCandidate(candidate, bestCandidate)
          ) {
            bestCandidate = candidate;

            const parsed = parseRawLyrics(
              candidate.lyrics.content,
              candidate.lyrics.format,
            );
            if (token !== this.lyricsLoadToken || controller.signal.aborted) break;

            useLyricsStore.getState().setLyricsState({
              activeProvider: candidate.provider,
              availableProviders: updatedProviders,
              rawLyrics: candidate.lyrics.content,
              rawFormat: candidate.lyrics.format,
              braccatoLyrics: parsed.braccatoLyrics,
              syncedLines: parsed.syncedLines,
              plainLyrics: parsed.plainLyrics,
              lyricsQuality: candidate.quality.total,
            });
            if (shouldCacheLyricsCandidate(candidate)) {
              lyricsCache.set(trackId, candidate, updatedProviders);
              void neritiumDb.putLyrics({
                trackId,
                syncLevel: candidate.syncLevel,
                quality: candidate.quality.total,
                activeProvider: candidate.provider,
                availableProviders: updatedProviders,
                rawLyrics: candidate.lyrics.content,
                rawFormat: candidate.lyrics.format,
                candidate,
                lastCheckedAt: Date.now(),
                updatedAt: Date.now(),
              });
            }
            log(
              "green",
              "lyrics",
              `candidate ${candidate.provider} q=${candidate.quality.total} sync=${candidate.syncLevel}`,
            );
          } else {
            useLyricsStore.getState().setLyricsState({
              availableProviders: updatedProviders,
            });
            log(
              "yellow",
              "lyrics",
              `skip worse candidate ${candidate.provider} q=${candidate.quality.total}`,
            );
          }
        } else if (event.type === "provider" && event.status === "error") {
          log(
            "yellow",
            "lyrics",
            `provider ${event.provider} error: ${event.message}`,
          );
        } else if (event.type === "done") {
          if (bestCandidate && shouldCacheLyricsCandidate(bestCandidate)) {
            const currentProviders = useLyricsStore.getState().availableProviders;
            lyricsCache.set(trackId, bestCandidate, currentProviders);
            void neritiumDb.putLyrics({
              trackId,
              syncLevel: bestCandidate.syncLevel,
              quality: bestCandidate.quality.total,
              activeProvider: bestCandidate.provider,
              availableProviders: currentProviders,
              rawLyrics: bestCandidate.lyrics.content,
              rawFormat: bestCandidate.lyrics.format,
              candidate: bestCandidate,
              lastCheckedAt: Date.now(),
              updatedAt: Date.now(),
            });
          }
          log(
            "cyan",
            "lyrics",
            event.best
              ? `done, best=${event.best.provider} q=${event.best.quality}`
              : "done, no lyrics found",
          );
          break;
        }
      }
    } catch (error) {
      if (token !== this.lyricsLoadToken || controller.signal.aborted) return;
      log(
        "red",
        "lyrics",
        `stream failed: ${error instanceof Error ? error.message : String(error)}`,
      );
      if (!cached) {
        useLyricsStore.getState().setLyricsState({
          lyricsError: "Failed to load lyrics.",
        });
      }
    } finally {
      const current = useLyricsStore.getState();
      const hasYtMusic = current.availableProviders.some(
        (provider) => provider.provider.toLowerCase() === "ytmusic",
      );
      if (
        token === this.lyricsLoadToken &&
        !controller.signal.aborted &&
        !hasYtMusic &&
        (!bestCandidate || bestCandidate.syncLevel === "plain")
      ) {
        const fallback = await fetchYouTubeMusicLyrics(trackId, controller.signal);
        if (fallback && token === this.lyricsLoadToken && !controller.signal.aborted) {
          const latest = useLyricsStore.getState();
          if (!latest.availableProviders.some((provider) => provider.syncLevel !== "plain")) {
            const parsed = parseRawLyrics(fallback.content, "plain");
            const candidate: LyricsCandidate = {
              provider: fallback.provider,
              matchedTrack: {
                title: track.title,
                artists: [track.artists],
                durationMs: track.durationMs,
              },
              lyrics: { format: "plain", content: fallback.content },
              contentKind: "plain",
              syncLevel: "plain",
              quality: {
                total: 30,
                match: 8,
                content: 18,
                sync: 0,
                source: 4,
                reasons: [`${fallback.provider}:${trackId}`],
              },
            };
            const option = {
              provider: candidate.provider,
              syncLevel: candidate.syncLevel,
              quality: candidate.quality.total,
              candidate,
            };
            const availableProviders = [
              ...latest.availableProviders.filter(
                (provider) => provider.provider !== candidate.provider,
              ),
              option,
            ].sort((a, b) => compareLyricsCandidates(a.candidate, b.candidate));
            const existingBest = latest.availableProviders[0]?.candidate;
            const shouldActivate =
              !existingBest || isBetterLyricsCandidate(candidate, existingBest);
            latest.setLyricsState({
              lyricsLoading: false,
              lyricsError: null,
              availableProviders,
              ...(shouldActivate
                ? {
                    rawLyrics: fallback.content,
                    rawFormat: "plain",
                    braccatoLyrics: parsed.braccatoLyrics,
                    syncedLines: parsed.syncedLines,
                    plainLyrics: parsed.plainLyrics,
                    lyricsQuality: candidate.quality.total,
                    currentLyricsTrackId: trackId,
                    activeProvider: fallback.provider,
                  }
                : {}),
            });
          }
        }
      }
      if (token === this.lyricsLoadToken) {
        useLyricsStore.getState().setLyricsState({ lyricsLoading: false });
      }
    }
  }
}

export const playerEngine = new PlayerEngine();
