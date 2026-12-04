import { afterEach, describe, expect, it, vi } from "vitest";
import { playNotificationSound, resetChimeForTests } from "./chime";

class FakeGain {
  gain = {
    setValueAtTime: vi.fn(),
    exponentialRampToValueAtTime: vi.fn(),
  };
  connect = vi.fn();
}

class FakeOscillator {
  type = "sine";
  frequency = { value: 0 };
  connect = vi.fn();
  start = vi.fn();
  stop = vi.fn();
}

function installFakeAudioContext() {
  const nodes: { osc: FakeOscillator; gain: FakeGain }[] = [];
  class FakeAudioContext {
    state = "running";
    currentTime = 1.5;
    destination = {};
    createOscillator() {
      const osc = new FakeOscillator();
      const gain = new FakeGain();
      osc.connect.mockImplementation((dest: unknown) => {
        // each oscillator is chained to its own gain node by the caller
        return dest;
      });
      nodes.push({ osc, gain });
      return osc;
    }
    createGain() {
      return new FakeGain();
    }
    resume() {
      return Promise.resolve();
    }
  }
  // the chime creates one oscillator + one gain per tone and links them
  const realCreateOscillator = FakeAudioContext.prototype.createOscillator;
  FakeAudioContext.prototype.createOscillator = function () {
    const osc = realCreateOscillator.call(this);
    const entry = nodes[nodes.length - 1];
    entry.osc.connect = vi.fn((dest: unknown) => dest);
    return osc;
  };
  const Ctor = FakeAudioContext as unknown as typeof AudioContext;
  vi.stubGlobal("AudioContext", Ctor);
  return nodes;
}

describe("playNotificationSound", () => {
  afterEach(() => {
    resetChimeForTests();
    vi.unstubAllGlobals();
  });

  it("returns false safely when AudioContext is unavailable", () => {
    resetChimeForTests();
    expect(playNotificationSound("info", 0.6)).toBe(false);
  });

  it("schedules a tone per pattern entry and reports success", () => {
    const nodes = installFakeAudioContext();
    const ok = playNotificationSound("success", 0.6);
    expect(ok).toBe(true);
    // success = two tones
    const oscillators = nodes.map((n) => n.osc);
    expect(oscillators.length).toBeGreaterThanOrEqual(2);
    expect(oscillators[0].frequency.value).toBeCloseTo(659.3);
    expect(oscillators[1].frequency.value).toBeCloseTo(987.8);
    expect(oscillators[0].start).toHaveBeenCalled();
  });

  it("never throws even if the context errors mid-schedule", () => {
    class BrokenContext {
      state = "running";
      currentTime = 0;
      destination = {};
      createOscillator(): never {
        throw new Error("boom");
      }
      createGain(): never {
        throw new Error("boom");
      }
      resume() {
        return Promise.resolve();
      }
    }
    vi.stubGlobal("AudioContext", BrokenContext as unknown as typeof AudioContext);
    expect(playNotificationSound("error", 0.5)).toBe(false);
  });
});
