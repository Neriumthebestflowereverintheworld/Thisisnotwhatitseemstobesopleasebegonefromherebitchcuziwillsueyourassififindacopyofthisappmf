import type { PowerSaveBlocker } from "electron";

type Blocker = Pick<PowerSaveBlocker, "start" | "stop">;

// Keeps the app from being suspended while music is playing, so the OS can
// still turn the display off when the listener walks away. Holding the display
// awake for a screen that nobody is watching drains a laptop battery far faster
// than the audio path itself.
export function createSleepBlocker(blocker: Blocker) {
  let id: number | null = null;

  return (status: string) => {
    const playing = status === "playing" || status === "buffering" || status === "loading";
    if (playing && id === null) {
      id = blocker.start("prevent-app-suspension");
    } else if (!playing && id !== null) {
      blocker.stop(id);
      id = null;
    }
  };
}
