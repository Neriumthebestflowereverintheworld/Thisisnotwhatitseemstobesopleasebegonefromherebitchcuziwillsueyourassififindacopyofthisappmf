import React, { act } from "react";
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { createRoot, Root } from "react-dom/client";
import TopListenedPanel from "./TopListenedPanel";
import { useListeningRecap } from "../hooks/useListeningRecap";
import { useModalStore } from "@/features/library/store/modalStore";
import { createTranslatorSync } from "@/languages";
import type { ListeningRecap } from "../recap";

vi.mock("../hooks/useListeningRecap", () => ({
  useListeningRecap: vi.fn(),
}));

vi.mock("@/features/covers/ui/CoverImage", () => ({
  default: (props: { src: string }) => React.createElement("img", { alt: "", src: props.src }),
}));

const tEn = createTranslatorSync("en");
const mockUseListeningRecap = vi.mocked(useListeningRecap);

let container: HTMLDivElement;
let root: Root;

const bodyText = () =>
  (document.body.textContent ?? "").replace(/\s+/g, " ").trim();

const click = async (el: Element | null | undefined, what: string) => {
  if (!el) throw new Error(`missing element to click: ${what}`);
  await act(async () => {
    el.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
  });
};

function recapWithTop(plays: number[]): { data: ListeningRecap; error: null; isLoading: boolean; load: () => Promise<void> } {
  return {
    data: {
      year: 2026,
      isPartial: false,
      plays: plays.reduce((a, b) => a + b, 0),
      listenedMs: 1_000_000,
      uniqueTracks: plays.length,
      uniqueArtists: 1,
      activeDays: 3,
      monthlyListeningMs: Array.from({ length: 12 }, () => 0),
      topTracks: plays.map((count, index) => ({
        id: `t${index}`,
        title: `Song ${index}`,
        artists: `Artist ${index}`,
        coverUrl: "",
        plays: count,
        listenedMs: count * 1000,
      })),
      topArtists: [],
      topMonth: null,
      topDay: null,
    },
    error: null,
    isLoading: false,
    load: vi.fn(async () => {}),
  };
}

describe("TopListenedPanel", () => {
  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    useModalStore.setState({ settingsOpen: false, settingsTargetCategory: null });
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    vi.clearAllMocks();
  });

  it("renders the top 4 rows with play counts and proportional bars", async () => {
    mockUseListeningRecap.mockReturnValue({
      ...recapWithTop([100, 50, 20, 5, 1]),
    } as ReturnType<typeof useListeningRecap>);

    await act(async () => {
      root.render(<TopListenedPanel />);
    });

    const text = bodyText();
    // 5 tracks in, only 4 rows shown
    expect(text).toContain("Song 0");
    expect(text).toContain("Song 3");
    expect(text).not.toContain("Song 4");
    // play counts come from the shared recap copy
    expect(text).toContain(tEn("home.recap.playCount", { count: 100 }));
    expect(text).toContain(tEn("home.recap.playCount", { count: 5 }));

    // bars are proportional to the max play count (100 => 100%)
    const fills = Array.from(
      document.body.querySelectorAll<HTMLElement>("[data-bar-fill]"),
    );
    expect(fills).toHaveLength(4);
    expect(fills[0].style.width).toBe("100%");
    expect(fills[1].style.width).toBe("50%");
    expect(fills[3].style.width).toBe("6%"); // 5% clamps to the 6% minimum
  });

  it("opens Settings on the listening category from the more-detailed button", async () => {
    mockUseListeningRecap.mockReturnValue({
      ...recapWithTop([10, 4, 2, 1]),
    } as ReturnType<typeof useListeningRecap>);

    await act(async () => {
      root.render(<TopListenedPanel />);
    });

    const button = Array.from(document.body.querySelectorAll("button")).find((b) =>
      (b.textContent ?? "").includes(tEn("home.moreDetailed")),
    );
    await click(button, "more detailed");

    expect(useModalStore.getState().settingsOpen).toBe(true);
    expect(useModalStore.getState().settingsTargetCategory).toBe("listening");
  });

  it("shows the empty state instead of rows when there is no history", async () => {
    mockUseListeningRecap.mockReturnValue({
      ...recapWithTop([]),
    } as ReturnType<typeof useListeningRecap>);

    await act(async () => {
      root.render(<TopListenedPanel />);
    });

    expect(bodyText()).toContain(tEn("home.topListenedEmpty"));
  });

  it("shows the error message when the recap fails to load", async () => {
    mockUseListeningRecap.mockReturnValue({
      data: null,
      error: "Sign in to build a recap from your listening history.",
      isLoading: false,
      load: vi.fn(async () => {}),
    } as unknown as ReturnType<typeof useListeningRecap>);

    await act(async () => {
      root.render(<TopListenedPanel />);
    });

    expect(bodyText()).toContain(
      "Sign in to build a recap from your listening history.",
    );
    expect(document.body.querySelectorAll("[data-bar-fill]")).toHaveLength(0);
  });
});
