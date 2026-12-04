import React from "react";
import { describe, it, expect, vi } from "vitest";
import { createRoot } from "react-dom/client";
import { act } from "react";
import ScrollableRow from "./ScrollableRow";

const scrollNext = vi.fn();
const scrollPrev = vi.fn();

vi.mock("@/shared/hooks/useHorizontalScroll", () => ({
  default: () => ({
    scrollRef: { current: null },
    canScrollLeft: true,
    canScrollRight: true,
    showLeftShadow: true,
    showRightShadow: true,
    scrollPrev,
    scrollNext,
    handlers: {},
  }),
}));

describe("ScrollableRow arrows", () => {
  it("calls scrollNext / scrollPrev from the arrow buttons", async () => {
    const container = document.createElement("div");
    document.body.appendChild(container);
    const root = createRoot(container);
    await act(async () => {
      root.render(
        <ScrollableRow>
          <div>card</div>
        </ScrollableRow>,
      );
    });

    const right = container.querySelector('button[aria-label="Scroll right"]') as HTMLButtonElement;
    const left = container.querySelector('button[aria-label="Scroll left"]') as HTMLButtonElement;
    expect(right).toBeTruthy();
    expect(left).toBeTruthy();

    await act(async () => {
      right.click();
    });
    expect(scrollNext).toHaveBeenCalledTimes(1);

    await act(async () => {
      left.click();
    });
    expect(scrollPrev).toHaveBeenCalledTimes(1);

    root.unmount();
    container.remove();
  });

  it("hides the arrows when arrows={false}", async () => {
    const container = document.createElement("div");
    document.body.appendChild(container);
    const root = createRoot(container);
    await act(async () => {
      root.render(
        <ScrollableRow arrows={false}>
          <div>card</div>
        </ScrollableRow>,
      );
    });
    expect(container.querySelector('button[aria-label="Scroll right"]')).toBeNull();
    expect(container.querySelector('button[aria-label="Scroll left"]')).toBeNull();
    root.unmount();
    container.remove();
  });
});
