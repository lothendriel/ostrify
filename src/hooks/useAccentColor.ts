import { useEffect, useState } from "react";
import { sanitizeUrl } from "@/lib/sanitize";

/** Cache of derived colors per image URL (null = tried and unavailable). */
const cache = new Map<string, string | null>();

/** Sample size for the cover; small enough to be fast on any device. */
const SAMPLE_SIZE = 24;

function rgbToHsl(r: number, g: number, b: number): [number, number, number] {
  const rn = r / 255, gn = g / 255, bn = b / 255;
  const max = Math.max(rn, gn, bn), min = Math.min(rn, gn, bn);
  const l = (max + min) / 2;
  if (max === min) return [0, 0, l];
  const d = max - min;
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
  let h: number;
  if (max === rn) h = (gn - bn) / d + (gn < bn ? 6 : 0);
  else if (max === gn) h = (bn - rn) / d + 2;
  else h = (rn - gn) / d + 4;
  return [h * 60, s, l];
}

/**
 * Derive a deep, saturated color from cover art. Pixels that are nearly black,
 * nearly white, or grey are ignored, and saturated pixels get more weight.
 * Returns numeric HSL components only, so the result is safe to use in CSS.
 */
export function deriveAccent(data: Uint8ClampedArray): string | null {
  let hueX = 0, hueY = 0, sat = 0, weight = 0;
  for (let i = 0; i < data.length; i += 4) {
    if (data[i + 3] < 128) continue;
    const [h, s, l] = rgbToHsl(data[i], data[i + 1], data[i + 2]);
    if (l < 0.12 || l > 0.9 || s < 0.15) continue;
    const w = s * (1 - Math.abs(l - 0.5) * 1.5);
    if (w <= 0) continue;
    const rad = (h * Math.PI) / 180;
    hueX += Math.cos(rad) * w;
    hueY += Math.sin(rad) * w;
    sat += s * w;
    weight += w;
  }
  if (weight === 0) return null;
  let hue = (Math.atan2(hueY, hueX) * 180) / Math.PI;
  if (hue < 0) hue += 360;
  const saturation = Math.min(70, Math.max(35, (sat / weight) * 100));
  // Keep the gradient dark enough for light text to stay readable.
  return `hsl(${Math.round(hue)} ${Math.round(saturation)}% 26%)`;
}

function loadImage(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.crossOrigin = "anonymous";
    img.decoding = "async";
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error("image failed to load"));
    img.src = src;
  });
}

/**
 * Returns a dark accent color sampled from an album/playlist cover, or undefined
 * while loading or when the image cannot be read (for example, a host without CORS headers).
 */
export function useAccentColor(image?: string): string | undefined {
  const safe = sanitizeUrl(image);
  const [color, setColor] = useState<string | undefined>(() =>
    safe && cache.get(safe) ? (cache.get(safe) ?? undefined) : undefined,
  );

  useEffect(() => {
    if (!safe) {
      setColor(undefined);
      return;
    }
    if (cache.has(safe)) {
      setColor(cache.get(safe) ?? undefined);
      return;
    }
    let cancelled = false;
    loadImage(safe)
      .then((img) => {
        const canvas = document.createElement("canvas");
        canvas.width = SAMPLE_SIZE;
        canvas.height = SAMPLE_SIZE;
        const ctx = canvas.getContext("2d", { willReadFrequently: true });
        if (!ctx) throw new Error("no canvas context");
        ctx.drawImage(img, 0, 0, SAMPLE_SIZE, SAMPLE_SIZE);
        const { data } = ctx.getImageData(0, 0, SAMPLE_SIZE, SAMPLE_SIZE);
        const derived = deriveAccent(data);
        cache.set(safe, derived);
        if (!cancelled) setColor(derived ?? undefined);
      })
      .catch(() => {
        // Tainted canvas (no CORS) or network failure: keep the default gradient.
        cache.set(safe, null);
        if (!cancelled) setColor(undefined);
      });
    return () => {
      cancelled = true;
    };
  }, [safe]);

  return color;
}
