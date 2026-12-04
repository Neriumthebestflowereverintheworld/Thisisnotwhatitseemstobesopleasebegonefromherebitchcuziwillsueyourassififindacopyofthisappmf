import { useMemo } from "react";
import { ArrowLeftLine, ArrowRightLine } from "@mingcute/react";
import useHorizontalScroll, {
  type UseHorizontalScrollResult,
} from "@/shared/hooks/useHorizontalScroll";

interface ScrollableRowProps {
  children: React.ReactNode;
  className?: string;
  overlayWidth?: string;
  leftOverlayClassName?: string;
  rightOverlayClassName?: string;
  dragCursor?: string;
  wheelMultiplier?: number;
  controller?: UseHorizontalScrollResult;
  /** Set false to hide the hover chevrons (drag/wheel still work). */
  arrows?: boolean;
}

const arrowButtonClass =
  "pointer-events-none absolute top-1/2 z-10 flex h-9 w-9 -translate-y-1/2 items-center justify-center rounded-full border border-border-primary bg-bg-elevated/90 text-text-primary shadow-[0_6px_18px_-8px_rgba(0,0,0,0.7)] backdrop-blur-sm transition-[opacity,transform,filter] duration-200 ease-[var(--motion-ease)] hover:bg-bg-hover hover:text-text-bright active:scale-[0.92] cursor-pointer outline-none focus-visible:ring-2 focus-visible:ring-accent-soft motion-reduce:transition-none group-hover:pointer-events-auto";

export function ScrollableRow({
  children,
  className = "",
  overlayWidth,
  leftOverlayClassName,
  rightOverlayClassName,
  dragCursor,
  wheelMultiplier,
  controller,
  arrows = true,
}: ScrollableRowProps) {
  const internalController = useHorizontalScroll({
    dragCursor,
    wheelMultiplier,
  });

  const { scrollRef, showLeftShadow, showRightShadow, handlers, canScrollLeft, canScrollRight, scrollPrev, scrollNext } =
    controller ?? internalController;

  const maskStyle = useMemo(() => {
    const leftMask = showLeftShadow ? "transparent 0px, black 32px" : "black 0px";
    const rightMask = showRightShadow ? "black calc(100% - 32px), transparent 100%" : "black 100%";
    return {
      maskImage: `linear-gradient(to right, ${leftMask}, ${rightMask})`,
      WebkitMaskImage: `linear-gradient(to right, ${leftMask}, ${rightMask})`,
      transition: "mask-image 0.25s ease, -webkit-mask-image 0.25s ease",
    };
  }, [showLeftShadow, showRightShadow]);

  return (
    <div className="relative group">
      <div
        ref={scrollRef}
        {...handlers}
        className={`no-scrollbar cursor-grab ${className}`}
        style={{
          overflowX: "auto",
          display: "flex",
          scrollbarWidth: "none",
          msOverflowStyle: "none",
          ...maskStyle,
        }}
      >
        {children}
      </div>
      {arrows && (
        <>
          <button
            type="button"
            tabIndex={canScrollLeft ? 0 : -1}
            aria-label="Scroll left"
            onClick={scrollPrev}
            className={`${arrowButtonClass} left-2 opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 max-md:hidden`}
          >
            <ArrowLeftLine className="h-4.5 w-4.5" />
          </button>
          <button
            type="button"
            tabIndex={canScrollRight ? 0 : -1}
            aria-label="Scroll right"
            onClick={scrollNext}
            className={`${arrowButtonClass} right-2 opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 max-md:hidden`}
          >
            <ArrowRightLine className="h-4.5 w-4.5" />
          </button>
        </>
      )}
    </div>
  );
}

export default ScrollableRow;
