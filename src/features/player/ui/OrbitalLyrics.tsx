import { memo, useCallback, useEffect, useRef, useState } from "react";
import { AnimatePresence, motion } from "framer-motion";
import { playerEngine } from "../engine/playerEngine";
import { usePlayerStore } from "../store/playerStore";
import { useLyricsStore } from "@/features/lyrics";
import { useCoverSrc, useCoverElement } from "@/features/covers";
import type { SyncedLine } from "@/features/lyrics";

/**
 * Cinematic "orbital" lyrics: the sleeve sits at the center of the scene and
 * the lines float around it: the sung line closest to the middle, past lines
 * drifting left, future lines right: fading and defocusing with distance,
 * like words adrift around a light source.
 *
 * Render discipline: the scene only re-renders when the sung line changes.
 * The karaoke clock and the progress ring each live in their own leaf
 * components with narrow store subscriptions, so per-word highlighting and
 * the frame-smooth ring never touch the rest of the scene.
 */

const VISIBLE_SPAN = 5; // lines shown on each side of the sung line
const SLEEVE = 210;

function signedOffsetColor(d: number): string {
  return `rgba(255,255,255,${Math.max(0.08, 1 - Math.abs(d) * 0.22).toFixed(3)})`;
}

function frac(x: number): number {
  return x - Math.floor(x);
}

/** Viewport size, re-queried on resize; quantized so memo keys stay stable. */
function useViewport(): { w: number; h: number } {
  const [vp, setVp] = useState(() => ({
    w: window.innerWidth,
    h: window.innerHeight,
  }));
  useEffect(() => {
    let timer: number | undefined;
    const onResize = () => {
      window.clearTimeout(timer);
      timer = window.setTimeout(() => {
        setVp((prev) => {
          const w = window.innerWidth;
          const h = window.innerHeight;
          return prev.w === w && prev.h === h ? prev : { w, h };
        });
      }, 140);
    };
    window.addEventListener("resize", onResize);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener("resize", onResize);
    };
  }, []);
  return vp;
}

/**
 * Smooth playback clock in milliseconds. Anchored on the store's positionMs
 * updates (every platform pushes those: WebView audio, Android ExoPlayer
 * bridge, desktop pipeline) and extrapolated with performance.now() in
 * between, exactly like the synced scroller's animator. Reading a DOM audio
 * element directly broke the karaoke on Android, where playback runs through
 * the native bridge and no real-time currentTime exists to read.
 */
function usePlaybackClock(): () => number {
  const clock = useRef({ anchorPos: 0, anchorAt: 0, playing: false, rate: 1 });

  useEffect(() => {
    const reAnchor = (posMs: number) => {
      const c = clock.current;
      c.anchorPos = posMs;
      c.anchorAt = performance.now();
    };
    const st = usePlayerStore.getState();
    clock.current.playing = st.status === "playing";
    clock.current.rate = st.playbackRate > 0 ? st.playbackRate : 1;
    reAnchor(st.positionMs);

    return usePlayerStore.subscribe((s, prev) => {
      const c = clock.current;
      if ((s.status === "playing") !== c.playing) {
        c.playing = s.status === "playing";
        c.rate = s.playbackRate > 0 ? s.playbackRate : 1;
        reAnchor(s.positionMs);
      } else if (s.positionMs !== prev.positionMs) {
        c.rate = s.playbackRate > 0 ? s.playbackRate : 1;
        reAnchor(s.positionMs);
      }
    });
  }, []);

  return useCallback(
    () =>
      clock.current.playing
        ? clock.current.anchorPos +
          (performance.now() - clock.current.anchorAt) * clock.current.rate
        : clock.current.anchorPos,
    [],
  );
}

/** Deterministic per-line jitter so the drift never looks mechanical. */
function lineOffset(
  d: number,
  index: number,
  viewportW: number,
  viewportH: number,
): { x: number; y: number; rotate: number; align: "left" | "right" | "center"; wide: boolean } {
  const h1 = frac(Math.sin(index * 12.9898) * 43758.5453);
  const h2 = frac(Math.sin(index * 78.233) * 12345.6789);
  const h3 = frac(Math.sin(index * 345.678) * 98765.4321);
  const wide = viewportW >= 720;

  if (d === 0) {
    // The sung line lands at a random spot in the clear ring above the
    // sleeve: random angle and depth per line, never over the artwork.
    const theta = ((-48 + h1 * 96) * Math.PI) / 180;
    // Keep the center of the text above the sleeve's top edge on every
    // screen size: tall narrow displays otherwise clip it into the art.
    // Horizontal jitter shrinks to near zero on narrow screens so the
    // wide centered line never crosses the sleeve or the screen edge.
    const sway = Math.max(0, Math.min(90, viewportW / 2 - 196));
    return {
      x: Math.sin(theta) * sway,
      y: -Math.max(Math.cos(theta) * (SLEEVE / 2 + 88 + h2 * 40), SLEEVE / 2 + 30),
      rotate: (h2 - 0.5) * 4,
      align: "center" as const,
      wide,
    };
  }

  const future = d > 0; // past drifts to the left edge, future to the right
  const ad = Math.abs(d);
  if (wide) {
    // On roomy screens the lines orbit the sleeve: a fixed radius keeps
    // them clear of the artwork while staying visually connected to it.
    const angle = (((future ? 0 : 180) - 16 + h1 * 32) * Math.PI) / 180;
    const radius = Math.min(viewportW / 2 - 180, 215 + (ad - 1) * 56 + h2 * 44);
    return {
      x: Math.cos(angle) * radius,
      y: Math.max(-viewportH / 2 + 80, Math.min(viewportH / 2 - 80, -42 + Math.sin(angle) * radius * 0.62)),
      rotate: (h3 - 0.5) * 6,
      align: "center" as const,
      wide,
    };
  }
  // On tall narrow screens the lines anchor to the screen edge and
  // stagger away from the sleeve band with distance; a fixed radius
  // would push the text off screen or into the artwork.
  const clear = SLEEVE / 2 + 34; // stay out of the sleeve's vertical band
  const yClamp = Math.max(clear + 20, viewportH / 2 - 96);
  const y =
    (future ? 1 : -1) *
    Math.min(yClamp, clear + (ad - 1) * 40 + (h2 - 0.5) * 48);
  return {
    x: 0,
    y,
    rotate: (h3 - 0.5) * 5,
    align: future ? ("right" as const) : ("left" as const),
    wide,
  };
}

/**
 * Word-by-word karaoke for the sung line, with the same moves as the synced
 * scroller: the fill sweeps across each word over its real duration (eased
 * like Braccato's swipe), and the word rises and settles as it is sung. Runs
 * its own 120ms clock: only this tiny subtree re-renders per tick.
 */
function KaraokeWords({ line, clock }: { line: SyncedLine; clock: () => number }) {
  const [nowMs, setNowMs] = useState(() => clock());
  const prevNowMsRef = useRef(nowMs);

  useEffect(() => {
    const tick = () => {
      if (document.hidden) return;
      setNowMs(clock());
    };
    const timer = setInterval(tick, 120);
    return () => clearInterval(timer);
  }, [clock]);

  // Record the clock advance after the render that consumed it.
  useEffect(() => {
    prevNowMsRef.current = nowMs;
  }, [nowMs]);

  const jumped = Math.abs(nowMs - prevNowMsRef.current) > 700;
  return (
    <>
      {line.words!.map((word, wi) => {
        const sung = nowMs >= word.timeMs;
        const wordDuration = Math.min(
          900,
          Math.max(150, (word.endMs || word.timeMs + 320) - word.timeMs),
        );
        return (
          <span key={wi} aria-hidden="true">
            <span
              data-sung={sung ? "true" : undefined}
              className="orb-word"
              style={{ transitionDuration: jumped ? "0ms" : `${wordDuration}ms` }}
            >
              {word.text}
            </span>
            {" "}
          </span>
        );
      })}
    </>
  );
}

/** One floating line. Memoized: the scene re-renders per line change, not per tick. */
const OrbitalLine = memo(function OrbitalLine({
  line,
  d,
  index,
  vp,
  clock,
}: {
  line: SyncedLine;
  d: number;
  index: number;
  vp: { w: number; h: number };
  clock: () => number;
}) {
  const { x, y, rotate, align, wide } = lineOffset(d, index, vp.w, vp.h);
  const distance = Math.abs(d);
  const isSide = d !== 0;
  const hasWords = Boolean(line.words && line.words.length > 0);
  return (
    <motion.button
      type="button"
      initial={{ opacity: 0, scale: 0.94 }}
      animate={{
        x,
        y,
        rotate,
        opacity:
          d === 0
            ? 1
            : d < 0
              ? // Sung lines dissolve like powder: the closest one
                // still faintly visible, the rest gone entirely.
                Math.max(0, 0.55 - (distance - 1) * 0.5)
              : Math.max(0.08, 1 - distance * 0.19),
        scale: d === 0 ? 1 : Math.max(0.78, 1 - distance * 0.055),
        filter:
          distance === 0
            ? "blur(0px)"
            : `blur(${Math.min(4, distance * 1.1)}px)`,
      }}
      exit={{
        opacity: 0,
        scale: 0.9,
        filter: "blur(6px)",
        x: d < 0 ? x - 60 : x + 60,
        y: y + (isSide ? 24 : 30),
        transition: { duration: 0.5, ease: [0.23, 1, 0.32, 1] },
      }}
      transition={{
        x: { type: "spring", stiffness: 110, damping: 20, mass: 0.9 },
        y: { type: "spring", stiffness: 110, damping: 20, mass: 0.9 },
        opacity: { duration: 0.45, ease: [0.23, 1, 0.32, 1] },
        scale: { duration: 0.45, ease: [0.23, 1, 0.32, 1] },
        filter: { duration: 0.45, ease: [0.23, 1, 0.32, 1] },
        rotate: { duration: 0.45, ease: [0.23, 1, 0.32, 1] },
      }}
      onClick={() => playerEngine.seek(line.timeMs, true)}
      className={`pointer-events-auto absolute top-1/2 m-0 -translate-y-1/2 cursor-pointer select-none border-none bg-transparent p-0 ${
        isSide && !wide
          ? d < 0
            ? "left-5 max-w-[min(250px,48vw)]"
            : "right-5 max-w-[min(250px,48vw)]"
          : isSide
            ? "left-1/2 max-w-[min(340px,30vw)] -translate-x-1/2"
            : "left-1/2 max-w-[min(460px,calc(100vw-40px))] -translate-x-1/2"
      }`}
      style={{ zIndex: 10 - distance }}
    >
      {/* Gentle bob on an inner wrapper so the position springs stay clean. */}
      <motion.span
        animate={{ y: [0, -5, 0] }}
        transition={{
          duration: 4.2 + frac(Math.sin(index * 45.164) * 23421.63) * 2.6,
          repeat: Infinity,
          ease: "easeInOut",
          delay: (index % 7) * 0.4,
        }}
        className="block"
        style={{
          fontFamily: '"Satoshi", var(--font-inter), system-ui, sans-serif',
          fontWeight: d === 0 ? 650 : 600,
          fontSize: d === 0 ? "21px" : "17px",
          lineHeight: 1.3,
          textAlign: align,
          color: d === 0 ? "#fff" : signedOffsetColor(d),
          // Word-karaoke lines skip the line shadow: it would paint through
          // the transparent gradient fill of .orb-word.
          textShadow: d === 0 && hasWords ? undefined : "0 2px 16px rgba(0,0,0,0.55)",
        }}
      >
        {d === 0 && hasWords ? <KaraokeWords line={line} clock={clock} /> : line.text}
      </motion.span>
    </motion.button>
  );
});

/**
 * The progress ring: its own leaf, driven straight from the audio clock via
 * rAF. Store subscriptions are narrow so position ticks never re-render the
 * scene. The glow is a wider translucent stroke instead of an SVG filter:
 * filters re-rasterize every frame the arc moves.
 */
function SleeveRing({ clock }: { clock: () => number }) {
  const playing = usePlayerStore((s) => s.status === "playing");
  const durationMs = usePlayerStore(
    (s) => s.durationMs || s.currentTrack?.durationMs || 0,
  );
  const positionMs = usePlayerStore((s) => s.positionMs);
  const ringRadius = SLEEVE / 2 + 12;
  const circumference = 2 * Math.PI * ringRadius;
  const arcRef = useRef<SVGCircleElement | null>(null);
  const haloRef = useRef<SVGCircleElement | null>(null);

  useEffect(() => {
    const writeArc = () => {
      const nowMs = clock();
      if (durationMs <= 0) return;
      const progress = Math.min(1, Math.max(0, nowMs / durationMs));
      const offset = String(circumference * (1 - progress));
      if (arcRef.current) arcRef.current.style.strokeDashoffset = offset;
      if (haloRef.current) haloRef.current.style.strokeDashoffset = offset;
    };
    if (!playing) {
      // Frozen while paused; this repaints once after a paused seek too.
      writeArc();
      return;
    }
    let raf = requestAnimationFrame(function loop() {
      writeArc();
      raf = requestAnimationFrame(loop);
    });
    return () => cancelAnimationFrame(raf);
  }, [playing, durationMs, positionMs, circumference, clock]);

  return (
    <svg
      className="pointer-events-none absolute"
      width={SLEEVE + 44}
      height={SLEEVE + 44}
      style={{ left: "50%", top: "50%", transform: "translate(-50%, -50%)" }}
      aria-hidden="true"
    >
      <circle
        cx={SLEEVE / 2 + 22}
        cy={SLEEVE / 2 + 22}
        r={ringRadius}
        fill="none"
        stroke="rgba(255,255,255,0.10)"
        strokeWidth={2.5}
      />
      <circle
        ref={haloRef}
        cx={SLEEVE / 2 + 22}
        cy={SLEEVE / 2 + 22}
        r={ringRadius}
        fill="none"
        stroke="var(--player-accent, rgba(255,255,255,0.3))"
        strokeWidth={7}
        strokeLinecap="round"
        strokeDasharray={circumference}
        strokeDashoffset={circumference}
        transform={`rotate(-90 ${SLEEVE / 2 + 22} ${SLEEVE / 2 + 22})`}
        opacity={0.28}
      />
      <circle
        ref={arcRef}
        cx={SLEEVE / 2 + 22}
        cy={SLEEVE / 2 + 22}
        r={ringRadius}
        fill="none"
        stroke="var(--player-accent, rgba(255,255,255,0.4))"
        strokeWidth={2.5}
        strokeLinecap="round"
        strokeDasharray={circumference}
        strokeDashoffset={circumference}
        transform={`rotate(-90 ${SLEEVE / 2 + 22} ${SLEEVE / 2 + 22})`}
      />
    </svg>
  );
}

export default function OrbitalLyrics({ lines }: { lines: SyncedLine[] }) {
  const vp = useViewport();
  const clock = usePlaybackClock();
  const playing = usePlayerStore((s) => s.status === "playing");
  const coverUrl = usePlayerStore((s) => s.currentTrack?.coverUrl);
  const coverSrc = useCoverSrc(coverUrl);
  const coverElement = useCoverElement(coverSrc);
  const activeIndex = useLyricsStore((s) => s.activeLineIndex);

  // Advance the active line from the clock: the only state the scene reacts
  // to. Runs at 120ms cadence but touches the store once per line change.
  const linesRef = useRef(lines);
  linesRef.current = lines;
  useEffect(() => {
    const tick = () => {
      if (document.hidden) return;
      const nowMs = clock();
      const currentLines = linesRef.current;
      let idx = -1;
      for (let i = 0; i < currentLines.length; i++) {
        const prev = i > 0 ? currentLines[i - 1] : null;
        const prevWords = prev?.words;
        const prevEnd =
          prevWords && prevWords.length > 0
            ? prevWords[prevWords.length - 1].endMs
            : prev
              ? prev.timeMs
              : 0;
        const lead = Math.max(prevEnd, currentLines[i].timeMs - 120);
        if (lead <= nowMs) idx = i;
        else break;
      }
      const store = useLyricsStore.getState();
      if ((store.activeLineIndex ?? -1) !== idx) {
        store.setActiveLineIndex(idx >= 0 ? idx : null);
      }
    };
    tick();
    const timer = setInterval(tick, 120);
    return () => clearInterval(timer);
  }, [clock]);

  const base = activeIndex ?? 0;
  const nearby: Array<{ line: SyncedLine; index: number; d: number }> = [];
  for (let d = -VISIBLE_SPAN; d <= VISIBLE_SPAN; d++) {
    const index = base + d;
    if (index < 0 || index >= lines.length) continue;
    // Before the first line sings, everything fans out to the future side.
    nearby.push({ line: lines[index], index, d: activeIndex === null ? index + 1 : d });
  }

  return (
    <div className="relative flex h-full w-full items-center justify-center overflow-hidden">
      {/* The sleeve at the center of the scene, breathing softly with playback,
          with a light band sweeping across it. */}
      <motion.div
        animate={{ scale: playing ? [1, 1.014, 1] : 1 }}
        transition={
          playing
            ? { duration: 4.4, repeat: Infinity, ease: "easeInOut" }
            : { duration: 0.4 }
        }
        className="relative shrink-0 overflow-hidden rounded-[20px] ring-1 ring-white/12"
        style={{
          width: SLEEVE,
          height: SLEEVE,
          boxShadow:
            "0 40px 80px -32px rgba(0,0,0,0.9), 0 0 90px -14px var(--player-accent, rgba(255,255,255,0.3))",
        }}
      >
        {coverElement ? (
          <img
            src={coverElement.src}
            alt=""
            className="absolute inset-0 h-full w-full object-cover"
            draggable={false}
          />
        ) : (
          <div className="absolute inset-0 bg-white/5" />
        )}
        <div className="fs-sheen" />
      </motion.div>

      <SleeveRing clock={clock} />

      {/* Floating lines around the sleeve. */}
      <div
        className="pointer-events-none absolute inset-0"
        aria-live="polite"
      >
        <AnimatePresence initial={false}>
          {nearby.map(({ line, index, d }) => (
            <OrbitalLine
              key={index}
              line={line}
              d={d}
              index={index}
              vp={vp}
              clock={clock}
            />
          ))}
        </AnimatePresence>
      </div>
    </div>
  );
}
