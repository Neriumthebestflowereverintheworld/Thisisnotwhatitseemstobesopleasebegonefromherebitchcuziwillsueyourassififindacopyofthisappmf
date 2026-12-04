/**
 * Braccato lyrics theme: "Focus Pull".
 *
 * The inactive lines sit back in a soft defocus; the sung line pulls into
 * focus and words rise as they are sung. Everything is driven through the
 * engine's theme variables plus a small set of scoped rules, so RTL lines,
 * background vocals and the instrumental wave keep their built-in behavior.
 */
export const braccatoThemeCss = `
.blyrics-container {
  --blyrics-font-family: "Satoshi", var(--font-inter), system-ui, sans-serif;
  --blyrics-font-size: 2.25rem;
  --blyrics-font-weight: 650;
  --blyrics-line-height: 1.38;
  --blyrics-padding: 1.1rem;
  --blyrics-inactive-opacity: 0.28;

  /* Active line eases up a touch larger with a considered curve. */
  --blyrics-scale: 1;
  --blyrics-active-scale: 1.04;
  --blyrics-scale-transition-duration: 0.5s;
  --blyrics-line-enter-easing: cubic-bezier(0.22, 1, 0.36, 1);
  --blyrics-line-exit-easing: cubic-bezier(0.22, 1, 0.36, 1);

  /* Karaoke swipe keeps its linear sweep; the glow blooms softly behind it.
     The engine's built-in timing offsets are zeroed: words must light up at
     their true timestamp, not a bias that drifts ahead of the vocal. */
  --blyrics-richsync-timing-offset: 0s;
  --blyrics-timing-offset: 0s;
  --blyrics-highlight-color: color(display-p3 1 1 1 / 0.55);
  --blyrics-glow-color: color(display-p3 1 1 1 / 0.5);
  --blyrics-highlight-glow-radius-from: 0.85rem;
  --blyrics-highlight-glow-min-duration: 1.25s;
  --blyrics-highlight-swipe-easing: cubic-bezier(0.3, 0.6, 0.2, 1);

  /* Words rise a touch as they are sung, then settle: punchy enough to
     feel sung, not typed. */
  --blyrics-animate-word-wobble: 1;
  --blyrics-wobble-duration: 0.9s;
  --blyrics-word-wobble-transform-from: translateY(0.02em) scale(0.98);
  --blyrics-word-wobble-transform-peak: translateY(-0.06em) scale(1.028);
  --blyrics-word-wobble-transform-settle: translateY(0) scale(1);
  --blyrics-word-wobble-transform-to: translateY(0) scale(1);
  --blyrics-word-wobble-easing: cubic-bezier(0.23, 1, 0.32, 1);
  --blyrics-word-wobble-peak-easing: cubic-bezier(0.23, 1, 0.32, 1);
  --blyrics-word-wobble-end-easing: cubic-bezier(0.23, 1, 0.32, 1);
}

/* Phones get a slightly smaller stage. */
@media (max-width: 640px) {
  .blyrics-container {
    --blyrics-font-size: 1.6rem;
  }
}

/* ---- Focus pull: inactive lines rest in defocus, the active line is sharp.
        Only the line wrapper carries the filter so the sung words stay crisp. */
.blyrics-container > div {
  filter: blur(2.5px);
  opacity: 0.8;
  transform-origin: left center;
  transition:
    filter 0.42s cubic-bezier(0.23, 1, 0.32, 1),
    opacity 0.42s cubic-bezier(0.23, 1, 0.32, 1),
    translate 0.55s cubic-bezier(0.23, 1, 0.32, 1),
    transform var(--blyrics-scale-transition-duration)
      var(--blyrics-line-enter-easing);
}

/* ---- Random positions. Every line owns its own horizontal drift (via the
        standalone translate property, which composes with the engine's
        scale transform), so the sung line never sits in the same spot
        twice and the column breathes instead of marching straight. */
.blyrics-container > div:nth-child(9n + 1) { translate: 1.1em 0; }
.blyrics-container > div:nth-child(9n + 2) { translate: -0.7em 0; }
.blyrics-container > div:nth-child(9n + 3) { translate: 0.45em 0; }
.blyrics-container > div:nth-child(9n + 4) { translate: -1.05em 0; }
.blyrics-container > div:nth-child(9n + 5) { translate: 0.8em 0; }
.blyrics-container > div:nth-child(9n + 6) { translate: -0.3em 0; }
.blyrics-container > div:nth-child(9n + 7) { translate: 1.05em 0; }
.blyrics-container > div:nth-child(9n + 8) { translate: -0.95em 0; }
.blyrics-container > div:nth-child(9n) { translate: 0.2em 0; }

/* ---- Powder out. When a sung line leaves the spotlight (tagged data-sung
        by the player as the active class moves on) it blooms once and then
        dissolves completely: blurred into nothing, like powder on wind:
        leaving only the lines still to come. */
@keyframes nly-power-out {
  0% {
    filter: blur(0px);
    opacity: 1;
  }

  30% {
    filter: blur(4.5px);
    opacity: 0.65;
  }

  100% {
    filter: blur(7px);
    opacity: 0;
  }
}

.blyrics-container > div[data-sung] {
  animation: nly-power-out 0.9s cubic-bezier(0.3, 0.6, 0.2, 1) both;
}

.blyrics-container > div.blyrics--active {
  filter: blur(0px);
  opacity: 1;
}

.blyrics-container > div[data-direction="rtl"],
.blyrics-container > div[data-agent="v2"],
.blyrics-container > div[data-agent="v3"] {
  transform-origin: right center !important;
}

.blyrics-container > div[data-agent="v1000"] {
  transform-origin: center center !important;
}

/* Sung words keep their highlight and lose any scale transform noise. */
.blyrics--word,
.blyrics--word::after,
.blyrics-word-highlight {
  --blyrics-highlight-color: color(display-p3 1 1 1 / 0.55);
  transform: none;
}

.blyrics--word[data-long-word],
.blyrics--word[data-long-word]::after,
.blyrics--word[data-long-word] > .blyrics-word-highlight {
  --blyrics-glow-color: color(display-p3 1 1 1 / 0.55);
  --blyrics-highlight-color: color(display-p3 1 1 1 / 0.55);
  transform: none;
}

/* Background (unsung) vocals sit a step further back. */
.blyrics-background-lyric {
  font-size: 0.85em;
}

/* ---- Varied line entrances. Each line takes one of five motions when it
        becomes active: rise-and-focus, from the left, from the right,
        scale-settle, drop-in: cycled by line position so it feels alive
        without ever repeating mechanically. */
@keyframes nly-enter-rise {
  from {
    opacity: 0.25;
    filter: blur(6px);
    transform: translateY(0.55em) scale(0.98);
  }
}

@keyframes nly-enter-left {
  from {
    opacity: 0.3;
    filter: blur(5px);
    transform: translateX(-0.45em);
  }
}

@keyframes nly-enter-right {
  from {
    opacity: 0.3;
    filter: blur(5px);
    transform: translateX(0.45em);
  }
}

@keyframes nly-enter-settle {
  from {
    opacity: 0.35;
    filter: blur(4px);
    transform: scale(0.94);
  }
}

@keyframes nly-enter-drop {
  from {
    opacity: 0.25;
    filter: blur(5px);
    transform: translateY(-0.45em);
  }
}

@keyframes nly-enter-tilt {
  from {
    opacity: 0.3;
    filter: blur(5px);
    transform: rotate(-1.4deg) translateY(0.25em);
  }
}

@keyframes nly-enter-spin {
  from {
    opacity: 0.25;
    filter: blur(6px);
    transform: rotate(1.6deg) scale(1.05);
  }
}

@keyframes nly-enter-spread {
  from {
    opacity: 0.3;
    filter: blur(4px);
    letter-spacing: 0.14em;
  }
}

/* ---- A slow glow that breathes behind the sung line, lit by the cover
        accent. Stacked as a second animation after the entrance. */
@keyframes nly-line-glow {
  0%,
  100% {
    text-shadow:
      0 0 22px color(display-p3 1 1 1 / 0),
      0 0 44px var(--player-accent, rgba(255, 255, 255, 0));
  }

  50% {
    text-shadow:
      0 0 22px color(display-p3 1 1 1 / 0.22),
      0 0 44px var(--player-accent-2, rgba(255, 255, 255, 0.14));
  }
}

.blyrics-container > div.blyrics--active {
  animation:
    nly-enter-rise 0.55s cubic-bezier(0.22, 1, 0.36, 1) both,
    nly-line-glow 5s ease-in-out 0.8s infinite;
}

.blyrics-container > div:nth-child(8n + 2).blyrics--active {
  animation-name: nly-enter-left, nly-line-glow;
  animation-duration: 0.5s, 5s;
}

.blyrics-container > div:nth-child(8n + 3).blyrics--active {
  animation-name: nly-enter-right, nly-line-glow;
  animation-duration: 0.52s, 5s;
}

.blyrics-container > div:nth-child(8n + 4).blyrics--active {
  animation-name: nly-enter-settle, nly-line-glow;
  animation-duration: 0.48s, 5s;
}

.blyrics-container > div:nth-child(8n + 5).blyrics--active {
  animation-name: nly-enter-drop, nly-line-glow;
  animation-duration: 0.5s, 5s;
}

.blyrics-container > div:nth-child(8n + 6).blyrics--active {
  animation-name: nly-enter-tilt, nly-line-glow;
  animation-duration: 0.55s, 5s;
}

.blyrics-container > div:nth-child(8n + 7).blyrics--active {
  animation-name: nly-enter-spin, nly-line-glow;
  animation-duration: 0.6s, 5s;
}

.blyrics-container > div:nth-child(8n).blyrics--active {
  animation-name: nly-enter-spread, nly-line-glow;
  animation-duration: 0.6s, 5s;
}

@media (prefers-reduced-motion: reduce) {
  .blyrics-container > div.blyrics--active {
    animation: none !important;
  }

  .blyrics-container > div[data-sung] {
    animation: none !important;
  }
}
`;
