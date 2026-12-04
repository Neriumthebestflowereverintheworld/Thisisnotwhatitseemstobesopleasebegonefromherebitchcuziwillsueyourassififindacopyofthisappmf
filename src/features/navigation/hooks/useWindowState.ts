import { useEffect, useState } from "react";
import type { WindowState } from "../../../../electron/preload";

export interface WindowStateHookResult {
  isMaximized: boolean;
  isFullScreen: boolean;
  isEdgeToEdge: boolean;
}

let activeF11Count = 0;
let activeWindowStateInstances = 0;

const handleF11 = (event: KeyboardEvent) => {
  if (event.key !== "F11") return;
  event.preventDefault();
  if (event.repeat) return;

  if (window.neritiumElectron) {
    void window.neritiumElectron.toggleFullScreen().catch((error: unknown) => {
      console.error("Failed to toggle fullscreen:", error);
    });
    return;
  }

  if (document.fullscreenElement) {
    void document.exitFullscreen().catch((error: unknown) => {
      console.error("Failed to exit fullscreen:", error);
    });
  } else if (document.documentElement.requestFullscreen) {
    void document.documentElement.requestFullscreen().catch((error: unknown) => {
      console.error("Failed to enter fullscreen:", error);
    });
  }
};

const checkDomFullscreen = (): boolean => {
  if (typeof document === "undefined") return false;
  return Boolean(
    document.fullscreenElement ||
      (window.matchMedia?.("(display-mode: fullscreen)")?.matches ?? false),
  );
};

function syncBodyEdgeToEdge(isEdge: boolean) {
  if (typeof document === "undefined") return;
  if (isEdge) {
    document.body.setAttribute("data-edge-to-edge", "true");
    document.body.classList.remove("p-1");
    document.body.classList.add("p-0");
  } else {
    document.body.removeAttribute("data-edge-to-edge");
    document.body.classList.remove("p-0");
    document.body.classList.add("p-1");
  }
}

function computeIsMobileLayout(): boolean {
  if (typeof window === "undefined") return false;
  if (document.documentElement.classList.contains("platform-android")) return true;
  return (window.matchMedia?.("(max-width: 767px)")?.matches ?? false);
}

export function useWindowState(): WindowStateHookResult {
  const [isFullScreen, setIsFullScreen] = useState(false);
  const [isMaximized, setIsMaximized] = useState(false);
  const [isMobileLayout, setIsMobileLayout] = useState(computeIsMobileLayout);

  // Phones are always full-bleed: the app must use the entire screen, never
  // the inset rounded card a desktop window shows while un-maximized.
  const isEdgeToEdge = isMaximized || isFullScreen || isMobileLayout;

  useEffect(() => {
    const mq = window.matchMedia?.("(max-width: 767px)");
    const onChange = () => setIsMobileLayout(computeIsMobileLayout());
    mq?.addEventListener?.("change", onChange);
    return () => mq?.removeEventListener?.("change", onChange);
  }, []);

  useEffect(() => {
    activeWindowStateInstances++;
    syncBodyEdgeToEdge(isEdgeToEdge);

    return () => {
      activeWindowStateInstances--;
      if (activeWindowStateInstances === 0) {
        syncBodyEdgeToEdge(false);
      }
    };
  }, [isEdgeToEdge]);

  useEffect(() => {
    let mounted = true;
    let pushSeq = 0;

    if (activeF11Count === 0 && typeof window !== "undefined") {
      window.addEventListener("keydown", handleF11);
    }
    activeF11Count++;

    // Browser-only fullscreen fallback
    const checkBrowserFullscreen = () => {
      if (mounted) {
        setIsFullScreen(checkDomFullscreen());
      }
    };

    if (!window.neritiumElectron) {
      checkBrowserFullscreen();
      const handleFullscreenChange = () => checkBrowserFullscreen();
      document.addEventListener("fullscreenchange", handleFullscreenChange);
      window.addEventListener("resize", handleFullscreenChange);
      const mediaQuery = window.matchMedia?.("(display-mode: fullscreen)");
      mediaQuery?.addEventListener?.("change", handleFullscreenChange);
      return () => {
        mounted = false;
        activeF11Count--;
        if (activeF11Count === 0 && typeof window !== "undefined") {
          window.removeEventListener("keydown", handleF11);
        }
        document.removeEventListener("fullscreenchange", handleFullscreenChange);
        window.removeEventListener("resize", handleFullscreenChange);
        mediaQuery?.removeEventListener?.("change", handleFullscreenChange);
      };
    }

    // Hydrate initial os window state from electron
    const initialQuerySeq = pushSeq;
    window.neritiumElectron.isFullScreen?.()
      .then((fs) => {
        if (mounted && pushSeq === initialQuerySeq && typeof fs === "boolean") {
          setIsFullScreen(fs);
        }
      })
      .catch(() => {});

    window.neritiumElectron.isMaximized?.()
      .then((max) => {
        if (mounted && pushSeq === initialQuerySeq && typeof max === "boolean") {
          setIsMaximized(max);
        }
      })
      .catch(() => {});

    // Live sync across os fullscreen transitions & maximize toggles
    const unsubscribe = window.neritiumElectron.onWindowStateChange?.((state: WindowState) => {
      if (mounted && state) {
        pushSeq++;
        setIsFullScreen(Boolean(state.isFullScreen));
        setIsMaximized(Boolean(state.isMaximized));
      }
    });

    // Fallback sync on window resize for compositors (e.g. Wayland)
    const handleResize = () => {
      if (!mounted) return;
      const isDomFullscreen = checkDomFullscreen();
      if (isDomFullscreen) {
        setIsFullScreen(true);
      }
      const resizeSeq = pushSeq;
      window.neritiumElectron?.isMaximized?.()
        .then((max) => {
          if (mounted && pushSeq === resizeSeq && typeof max === "boolean") {
            setIsMaximized(max);
          }
        })
        .catch(() => {});
      window.neritiumElectron?.isFullScreen?.()
        .then((fs) => {
          if (mounted && pushSeq === resizeSeq && typeof fs === "boolean") {
            setIsFullScreen(fs || isDomFullscreen);
          }
        })
        .catch(() => {});
    };

    const handleFullscreenChange = () => {
      if (!mounted) return;
      const isDomFullscreen = checkDomFullscreen();
      if (isDomFullscreen) {
        setIsFullScreen(true);
      } else {
        const querySeq = pushSeq;
        window.neritiumElectron?.isFullScreen?.()
          .then((fs) => {
            if (mounted && pushSeq === querySeq && typeof fs === "boolean") {
              setIsFullScreen(fs);
            }
          })
          .catch(() => {});
      }
    };

    window.addEventListener("resize", handleResize);
    document.addEventListener("fullscreenchange", handleFullscreenChange);

    return () => {
      mounted = false;
      activeF11Count--;
      if (activeF11Count === 0 && typeof window !== "undefined") {
        window.removeEventListener("keydown", handleF11);
      }
      unsubscribe?.();
      window.removeEventListener("resize", handleResize);
      document.removeEventListener("fullscreenchange", handleFullscreenChange);
    };
  }, []);

  return {
    isMaximized,
    isFullScreen,
    isEdgeToEdge,
  };
}

export default useWindowState;
