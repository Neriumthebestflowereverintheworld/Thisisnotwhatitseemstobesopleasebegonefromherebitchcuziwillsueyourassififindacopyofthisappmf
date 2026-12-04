/**
 * Chromium throttles timers in a hidden window, which is exactly what an idle
 * music app wants. Playback is the exception: crossfades, queue advance and
 * position ticks should not be slowed down while the window is in the
 * background. Toggling the flag from the media events gives us both, but the
 * flag has to come back on when playback stops or the page navigates — a stuck
 * "unthrottled" flag is the idle-CPU bug this exists to avoid.
 */

export type ThrottlingContents = {
  setBackgroundThrottling(allowed: boolean): void;
  on(event: string, listener: (...args: unknown[]) => void): unknown;
  removeListener(event: string, listener: (...args: unknown[]) => void): unknown;
};

export interface PlaybackThrottle {
  /** True while the renderer is allowed to be throttled (no media playing). */
  isThrottled(): boolean;
  dispose(): void;
}

const PLAYING_EVENTS = ["media-started-playing"];
const PAUSED_EVENTS = [
  "media-paused",
  // A navigation or a crashed renderer replaces the document, so no media is
  // playing any more; leaving the flag off would keep the new page at full rate.
  "will-navigate",
  "did-start-loading",
  "render-process-gone",
];

export function attachPlaybackThrottling(
  contents: ThrottlingContents,
  log?: (message: string) => void,
): PlaybackThrottle {
  let throttled = true;

  const apply = (next: boolean, reason: string) => {
    if (next === throttled) return;
    throttled = next;
    contents.setBackgroundThrottling(next);
    log?.(`${reason}: backgroundThrottling=${next}`);
  };

  const onPlaying = () => apply(false, "media playing");
  const onPaused = () => apply(true, "media stopped");
  const onNavigate = () => apply(true, "navigation");
  const onGone = () => apply(true, "render process gone");

  // Start from a known state instead of trusting the window constructor.
  contents.setBackgroundThrottling(true);

  contents.on(PLAYING_EVENTS[0], onPlaying);
  contents.on(PAUSED_EVENTS[0], onPaused);
  contents.on(PAUSED_EVENTS[1], onNavigate);
  contents.on(PAUSED_EVENTS[2], onNavigate);
  contents.on(PAUSED_EVENTS[3], onGone);

  return {
    isThrottled: () => throttled,
    dispose() {
      contents.removeListener(PLAYING_EVENTS[0], onPlaying);
      contents.removeListener(PAUSED_EVENTS[0], onPaused);
      contents.removeListener(PAUSED_EVENTS[1], onNavigate);
      contents.removeListener(PAUSED_EVENTS[2], onNavigate);
      contents.removeListener(PAUSED_EVENTS[3], onGone);
    },
  };
}
