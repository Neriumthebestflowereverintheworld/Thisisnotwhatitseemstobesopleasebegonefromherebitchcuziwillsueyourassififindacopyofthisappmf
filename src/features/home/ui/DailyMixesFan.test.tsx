import React, { act } from "react";
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { createRoot, Root } from "react-dom/client";
import DailyMixesFan from "./DailyMixesFan";
import { playerEngine } from "@/features/player";
import type { DailyMix } from "../hooks/useDailyMixes";
import type { Track } from "@/shared/types";

vi.mock("@/features/player", () => ({
  playerEngine: { playTrack: vi.fn(async () => {}) },
}));

vi.mock("@/features/covers/ui/CoverImage", () => ({
  default: (props: { src: string }) => React.createElement("img", { alt: "", src: props.src }),
}));

const mockPlayTrack = vi.mocked(playerEngine.playTrack);

let container: HTMLDivElement;
let root: Root;

function makeMix(id: string, title: string): DailyMix {
  const track: Track = {
    id: `${id}-track`,
    title: `${title} opener`,
    artists: "Some Artist",
    coverUrl: "",
    durationMs: 200_000,
    playCount: 3,
  };
  return {
    id,
    title,
    description: `${title} description`,
    clusterArtists: ["Some Artist"],
    coverUrl: "",
    trackCount: 1,
    tracks: [track],
  };
}

const covers = () =>
  Array.from(document.body.querySelectorAll<HTMLButtonElement>("button[aria-label]"));

const bodyText = () =>
  (document.body.textContent ?? "").replace(/\s+/g, " ").trim();

describe("DailyMixesFan", () => {
  const mixes = [
    makeMix("m1", "Chill Mix"),
    makeMix("m2", "Focus Mix"),
    makeMix("m3", "Party Mix"),
    makeMix("m4", "Road Mix"),
    makeMix("m5", "Overflow Mix"),
  ];

  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    vi.clearAllMocks();
  });

  it("shows at most 4 covers and the first mix name at rest", async () => {
    await act(async () => {
      root.render(<DailyMixesFan mixes={mixes} />);
    });

    expect(covers()).toHaveLength(4);
    expect(bodyText()).toContain("Chill Mix");
    expect(bodyText()).not.toContain("Overflow Mix");
  });

  it("spreads the deck on hover and shows the hovered mix name", async () => {
    await act(async () => {
      root.render(<DailyMixesFan mixes={mixes} />);
    });

    const cards = covers();
    const restTransform = cards[1].style.transform;
    expect(restTransform).toContain("rotate");

    await act(async () => {
      cards[1].dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));
    });

    // spread: horizontal offset grows and the hovered card lifts
    const spreadTransform = cards[1].style.transform;
    expect(spreadTransform).not.toBe(restTransform);
    expect(spreadTransform).toContain("translateY(-8px)");
    expect(bodyText()).toContain("Focus Mix");
  });

  it("collapses the deck again on mouse leave", async () => {
    await act(async () => {
      root.render(<DailyMixesFan mixes={mixes} />);
    });

    const cards = covers();
    const restTransform = cards[1].style.transform;

    await act(async () => {
      cards[1].dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));
    });
    await act(async () => {
      // React derives onMouseLeave from a mouseout leaving toward an outside node
      cards[1].dispatchEvent(
        new MouseEvent("mouseout", {
          bubbles: true,
          cancelable: true,
          relatedTarget: document.body,
        }),
      );
    });

    expect(cards[1].style.transform).toBe(restTransform);
    expect(bodyText()).toContain("Chill Mix");
  });

  it("plays the mix from its first track on click", async () => {
    await act(async () => {
      root.render(<DailyMixesFan mixes={mixes} />);
    });

    await act(async () => {
      covers()[2].dispatchEvent(
        new MouseEvent("click", { bubbles: true, cancelable: true }),
      );
    });

    expect(mockPlayTrack).toHaveBeenCalledTimes(1);
    const [track, queue, context] = mockPlayTrack.mock.calls[0];
    expect(track.id).toBe("m3-track");
    expect(queue).toHaveLength(1);
    expect(context).toBe("Party Mix");
  });
});
