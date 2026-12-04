import type { NotificationKind } from "../store/notificationStore";

interface Tone {
  /** frequency in Hz */
  f: number;
  /** start offset in seconds */
  t: number;
  /** duration in seconds */
  d: number;
  /** relative gain 0..1 */
  g?: number;
}

const PATTERNS: Record<NotificationKind, Tone[]> = {
  info: [{ f: 880, t: 0, d: 0.2 }],
  success: [
    { f: 659.3, t: 0, d: 0.12 },
    { f: 987.8, t: 0.09, d: 0.24, g: 0.9 },
  ],
  update: [
    { f: 523.3, t: 0, d: 0.12 },
    { f: 784, t: 0.1, d: 0.26, g: 0.9 },
  ],
  error: [
    { f: 293.7, t: 0, d: 0.16 },
    { f: 220, t: 0.12, d: 0.3, g: 0.85 },
  ],
};

let ctx: AudioContext | null = null;

function audioContext(): AudioContext | null {
  if (typeof window === "undefined") return null;
  try {
    const Ctor =
      window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!Ctor) return null;
    ctx ??= new Ctor();
    return ctx;
  } catch {
    return null;
  }
}

/**
 * Synthesizes a short chime with WebAudio — no bundled assets, no audio
 * element, and it layers cleanly over whatever the player is doing.
 * Returns false when it could not play (no audio device, context blocked
 * before the first user gesture, …); failures are never thrown.
 */
export function playNotificationSound(kind: NotificationKind, volume = 0.6): boolean {
  const ac = audioContext();
  if (!ac) return false;
  try {
    // autoplay policy: the first chime may fire before any user gesture has
    // unlocked the context — ask for a resume and schedule anyway; scheduled
    // tones fire the moment the context wakes up
    if (ac.state === "suspended") {
      void ac.resume().catch(() => {});
    }
    if (ac.state === "closed") return false;
    const now = ac.currentTime;
    for (const tone of PATTERNS[kind]) {
      const osc = ac.createOscillator();
      const gain = ac.createGain();
      osc.type = "sine";
      osc.frequency.value = tone.f;
      const start = now + tone.t;
      const peak = (tone.g ?? 1) * Math.max(0, Math.min(1, volume)) * 0.22;
      gain.gain.setValueAtTime(0.0001, start);
      gain.gain.exponentialRampToValueAtTime(Math.max(peak, 0.0001), start + 0.012);
      gain.gain.exponentialRampToValueAtTime(0.0001, start + tone.d);
      osc.connect(gain);
      gain.connect(ac.destination);
      osc.start(start);
      osc.stop(start + tone.d + 0.05);
    }
    return true;
  } catch {
    return false;
  }
}

/** Test hook: drop the cached context so tests start clean. */
export function resetChimeForTests(): void {
  ctx = null;
}
