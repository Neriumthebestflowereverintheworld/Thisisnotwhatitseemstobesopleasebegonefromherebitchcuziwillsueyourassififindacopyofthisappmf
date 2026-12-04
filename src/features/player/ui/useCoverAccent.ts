import { useEffect, useState } from "react";

export interface CoverAccent {
  /** Vibrant accent from the cover, as an rgb() string. */
  primary: string;
  /** The accent hue-rotated 40°, for a companion tone. */
  secondary: string;
}

const FALLBACK: CoverAccent = {
  primary: "rgb(255, 255, 255)",
  secondary: "rgb(255, 255, 255)",
};

function rgbToHsl(r: number, g: number, b: number): [number, number, number] {
  const rn = r / 255;
  const gn = g / 255;
  const bn = b / 255;
  const max = Math.max(rn, gn, bn);
  const min = Math.min(rn, gn, bn);
  const l = (max + min) / 2;
  if (max === min) return [0, 0, l];
  const d = max - min;
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
  let h: number;
  if (max === rn) h = ((gn - bn) / d + (gn < bn ? 6 : 0)) / 6;
  else if (max === gn) h = ((bn - rn) / d + 2) / 6;
  else h = ((rn - gn) / d + 4) / 6;
  return [h, s, l];
}

function hslToRgb(h: number, s: number, l: number): [number, number, number] {
  if (s === 0) return [Math.round(l * 255), Math.round(l * 255), Math.round(l * 255)];
  const q = l < 0.5 ? l * (1 + s) : l + s - l * s;
  const p = 2 * l - q;
  const hue2rgb = (t: number) => {
    let x = t;
    if (x < 0) x += 1;
    if (x > 1) x -= 1;
    if (x < 1 / 6) return p + (q - p) * 6 * x;
    if (x < 1 / 2) return q;
    if (x < 2 / 3) return p + (q - p) * (2 / 3 - x) * 6;
    return p;
  };
  return [
    Math.round(hue2rgb(h + 1 / 3) * 255),
    Math.round(hue2rgb(h) * 255),
    Math.round(hue2rgb(h - 1 / 3) * 255),
  ];
}

function extractAccent(img: HTMLImageElement): CoverAccent {
  const canvas = document.createElement("canvas");
  canvas.width = 48;
  canvas.height = 48;
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  if (!ctx) return FALLBACK;
  ctx.drawImage(img, 0, 0, 48, 48);
  const data = ctx.getImageData(0, 0, 48, 48).data;

  let weight = 0;
  let r = 0;
  let g = 0;
  let b = 0;
  for (let i = 0; i < data.length; i += 4) {
    const [pr, pg, pb] = [data[i], data[i + 1], data[i + 2]];
    const [, s, l] = rgbToHsl(pr, pg, pb);
    if (l < 0.08 || l > 0.92 || s < 0.12) continue;
    // Vibrant pixels dominate; very bright/dark ones barely count.
    const vibrancy = s * (1 - Math.abs(l - 0.5) * 1.4);
    const w = vibrancy * vibrancy;
    r += pr * w;
    g += pg * w;
    b += pb * w;
    weight += w;
  }

  const [h, s] = weight > 0.5
    ? rgbToHsl(r / weight, g / weight, b / weight)
    : [0, 0];

  if (s < 0.08) return FALLBACK;

  const [pr, pg, pb] = hslToRgb(h, Math.min(1, Math.max(0.55, s)), 0.56);
  const [sr, sg, sb] = hslToRgb((h + 40 / 360) % 1, Math.min(1, s * 0.9), 0.5);
  return {
    primary: `rgb(${pr}, ${pg}, ${pb})`,
    secondary: `rgb(${sr}, ${sg}, ${sb})`,
  };
}

/**
 * Samples the track cover once per track and returns two accent tones for the
 * fullscreen player's ambient background and artwork glow. The cover loader
 * fetches with crossOrigin=anonymous, so the canvas stays readable.
 */
export function useCoverAccent(coverUrl?: string): CoverAccent {
  const [accent, setAccent] = useState<CoverAccent>(FALLBACK);

  useEffect(() => {
    if (!coverUrl) {
      setAccent(FALLBACK);
      return;
    }
    let active = true;
    const img = new Image();
    img.crossOrigin = "anonymous";
    img.onload = () => {
      if (!active) return;
      try {
        setAccent(extractAccent(img));
      } catch {
        setAccent(FALLBACK);
      }
    };
    img.onerror = () => {
      if (active) setAccent(FALLBACK);
    };
    img.src = coverUrl;
    return () => {
      active = false;
    };
  }, [coverUrl]);

  return accent;
}
