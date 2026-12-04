import { describe, it, expect, vi } from "vitest";
import { attachPlaybackThrottling } from "./playback-throttling";

function fakeContents() {
  const listeners = new Map<string, Set<(...args: unknown[]) => void>>();
  const calls: boolean[] = [];

  const contents = {
    setBackgroundThrottling: vi.fn((allowed: boolean) => {
      calls.push(allowed);
    }),
    on: (event: string, listener: (...args: unknown[]) => void) => {
      let set = listeners.get(event);
      if (!set) {
        set = new Set();
        listeners.set(event, set);
      }
      set.add(listener);
      return contents;
    },
    removeListener: (event: string, listener: (...args: unknown[]) => void) => {
      listeners.get(event)?.delete(listener);
      return contents;
    },
  };

  return {
    contents,
    calls,
    emit(event: string) {
      for (const listener of listeners.get(event) ?? []) listener();
    },
    listenerCount(event: string) {
      return listeners.get(event)?.size ?? 0;
    },
  };
}

describe("attachPlaybackThrottling", () => {
  it("starts throttled even if the window was constructed unthrottled", () => {
    const fake = fakeContents();
    const throttle = attachPlaybackThrottling(fake.contents);

    expect(fake.calls).toEqual([true]);
    expect(throttle.isThrottled()).toBe(true);
  });

  it("unthrottles while media plays and re-throttles when it pauses", () => {
    const fake = fakeContents();
    const throttle = attachPlaybackThrottling(fake.contents);

    fake.emit("media-started-playing");
    expect(throttle.isThrottled()).toBe(false);
    expect(fake.contents.setBackgroundThrottling).toHaveBeenLastCalledWith(false);

    fake.emit("media-paused");
    expect(throttle.isThrottled()).toBe(true);
    expect(fake.contents.setBackgroundThrottling).toHaveBeenLastCalledWith(true);
  });

  it("does not flip the flag again when the same media event repeats", () => {
    const fake = fakeContents();
    attachPlaybackThrottling(fake.contents);

    fake.emit("media-started-playing");
    fake.emit("media-started-playing");
    fake.emit("media-paused");
    fake.emit("media-paused");

    expect(fake.calls).toEqual([true, false, true]);
  });

  it.each(["will-navigate", "did-start-loading", "render-process-gone"])(
    "resets to throttled on %s so a navigation cannot leave it stuck",
    (event) => {
      const fake = fakeContents();
      const throttle = attachPlaybackThrottling(fake.contents);

      fake.emit("media-started-playing");
      expect(throttle.isThrottled()).toBe(false);

      fake.emit(event);
      expect(throttle.isThrottled()).toBe(true);
      expect(fake.contents.setBackgroundThrottling).toHaveBeenLastCalledWith(true);
    },
  );

  it("stops reacting once disposed", () => {
    const fake = fakeContents();
    const throttle = attachPlaybackThrottling(fake.contents);
    throttle.dispose();

    fake.emit("media-started-playing");
    expect(throttle.isThrottled()).toBe(true);
    expect(fake.contents.setBackgroundThrottling).toHaveBeenCalledTimes(1);
    expect(fake.listenerCount("media-started-playing")).toBe(0);
    expect(fake.listenerCount("did-start-loading")).toBe(0);
  });
});
