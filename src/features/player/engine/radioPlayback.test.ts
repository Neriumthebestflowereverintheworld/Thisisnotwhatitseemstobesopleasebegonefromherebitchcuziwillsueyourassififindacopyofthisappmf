import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { playerEngine, usePlayerStore } from "./playerEngine";
import { api } from "@/shared/api";
import type { Track } from "@/shared/types";

const mk = (id: string): Track => ({
  id,
  title: `Track ${id}`,
  artists: `Artist ${id}`,
  durationMs: 180000,
  coverUrl: "",
  playCount: 0,
});

const radioItems = (ids: string[]) =>
  ({ items: ids.map((id) => ({ id, title: `Track ${id}`, artists: `Artist ${id}`, durationMs: 180000 })) }) as any;

describe("radio playback", () => {
  let getRadio: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    vi.useFakeTimers();
    usePlayerStore.setState({
      status: "idle",
      queue: [],
      currentIndex: -1,
      currentTrack: null,
      positionMs: 0,
      durationMs: 0,
      repeat: "off",
      shuffle: false,
      error: null,
      autoplaySimilar: false,
      playbackContext: null,
    });
    getRadio = vi.spyOn(api, "getRadio");
    // Radio shaping reads recent listening; keep that off the network too.
    vi.spyOn(api, "getHistory").mockResolvedValue({ items: [], nextCursor: null });
    // Nothing in this file should reach the network: an unmocked call would
    // otherwise hang the test on a real request.
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        throw new TypeError("network disabled in tests");
      }),
    );
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("falls back to another seed when the last track's station adds nothing", async () => {
    // Already sitting on the last track of the station: its own radio only
    // suggests songs that are queued, while the previous track's still has new
    // ones. Without the fallback the station stopped here.
    // Runs first on purpose: the engine is a singleton for the whole file, and
    // a refill left in flight by a later test would be awaited instead of this
    // test's request.
    usePlayerStore.setState({
      queue: [mk("a"), mk("b")],
      currentIndex: 1,
      currentTrack: mk("b"),
      status: "playing",
      playbackContext: "radio:b",
    });
    const seeds: string[] = [];
    getRadio.mockImplementation(async (id: string) => {
      seeds.push(id);
      return (id === "a" ? radioItems(["z"]) : radioItems(["a", "b"])) as any;
    });

    await playerEngine.skipNext(true);

    const state = usePlayerStore.getState();
    expect(seeds).toContain("a");
    expect(state.queue.map((t) => t.id)).toEqual(["a", "b", "z"]);
    expect(state.currentTrack?.id).toBe("z");
  });

  it("turns repeat-all off when a station starts", async () => {
    getRadio.mockResolvedValue(radioItems(["b", "c"]));
    playerEngine.setRepeat("all");
    await playerEngine.startRadioStation(mk("a"));
    expect(usePlayerStore.getState().repeat).toBe("off");
  });

  it("refills when one track is left, even with autoplay-similar off", async () => {
    getRadio.mockResolvedValueOnce(radioItems(["b", "c"])); // station start
    await playerEngine.startRadioStation(mk("a"));
    expect(usePlayerStore.getState().queue.map((t) => t.id)).toEqual(["a", "b", "c"]);

    getRadio.mockResolvedValueOnce(radioItems(["d", "e"]));
    await playerEngine.skipNext(); // on "b": one left after it -> refill
    await vi.advanceTimersByTimeAsync(500);
    expect(usePlayerStore.getState().queue.map((t) => t.id)).toEqual(["a", "b", "c", "d", "e"]);
  });

  it("never wraps to the first track; at the end it fetches more and keeps going", async () => {
    getRadio.mockResolvedValueOnce(radioItems([])); // station start returns nothing
    await playerEngine.startRadioStation(mk("a"));
    usePlayerStore.getState().setRepeat("all"); // even if repeat-all sneaks in

    getRadio.mockResolvedValueOnce(radioItems(["x"]));
    await playerEngine.skipNext(true);
    const state = usePlayerStore.getState();
    expect(state.currentTrack?.id).toBe("x");
    expect(state.currentIndex).toBe(1);
  });

  it("retries a refused refill instead of ending the station", async () => {
    getRadio.mockResolvedValueOnce(radioItems(["b"])); // station start
    await playerEngine.startRadioStation(mk("a"));

    getRadio.mockRejectedValueOnce(new Error("YouTube Music next failed with HTTP 403."));
    getRadio.mockResolvedValueOnce(radioItems(["c"]));

    await playerEngine.skipNext(); // on "b": one left after it -> refill
    await vi.advanceTimersByTimeAsync(2000); // scheduled refill + retry delay

    expect(usePlayerStore.getState().queue.map((t) => t.id)).toEqual(["a", "b", "c"]);
  });

  it("plain playlists still loop with repeat-all", async () => {
    const tracks = [mk("1"), mk("2")];
    await playerEngine.playTrack(tracks[0], tracks, "playlist:p");
    playerEngine.setRepeat("all");
    await playerEngine.skipNext();
    await playerEngine.skipNext();
    expect(usePlayerStore.getState().currentTrack?.id).toBe("1");
  });
});
