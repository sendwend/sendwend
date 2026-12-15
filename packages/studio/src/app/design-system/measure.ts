import { createContext, useContext, useEffect, useState } from 'react';

/*
 * Colors are read from the browser, never typed in: a probe element carries the class a page
 * uses, its computed background is drawn onto a 1×1 canvas, and the pixel gives the sRGB value
 * (out-of-gamut oklch is clipped, as the screen would). Translucent layers are drawn in order on
 * the same pixel, so what comes back is the color a reader actually sees.
 */

export type Rgb = [number, number, number];

/** Changes whenever the accent override changes, so measured values are taken again. */
export const MeasureKey = createContext('');

let context: CanvasRenderingContext2D | null | undefined;

function canvas() {
  if (context === undefined) {
    const element = document.createElement('canvas');
    element.width = 1;
    element.height = 1;
    context = element.getContext('2d', { willReadFrequently: true });
  }
  return context;
}

/** The colors composited bottom first, over white; null if the browser has no canvas. */
export function composite(colors: string[]): Rgb | null {
  const ctx = canvas();
  if (!ctx) return null;
  ctx.globalCompositeOperation = 'source-over';
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, 1, 1);
  for (const color of colors) {
    ctx.fillStyle = '#fff';
    ctx.fillStyle = color;
    ctx.fillRect(0, 0, 1, 1);
  }
  const [r = 0, g = 0, b = 0] = ctx.getImageData(0, 0, 1, 1).data;
  return [r, g, b];
}

/** The alpha of a computed color (`rgb(… / 0.1)`, `oklch(… / 0.1)`, `rgba(…, 0.1)`). */
export function alphaOf(color: string): number {
  const slash = /\/\s*([\d.]+)(%?)\s*\)$/.exec(color);
  if (slash?.[1]) return slash[2] ? Number(slash[1]) / 100 : Number(slash[1]);
  const rgba = /^rgba\([^)]*,\s*([\d.]+)\s*\)$/.exec(color);
  if (rgba?.[1]) return Number(rgba[1]);
  return 1;
}

export function hex([r, g, b]: Rgb) {
  return `#${[r, g, b].map((value) => value.toString(16).padStart(2, '0')).join('')}`;
}

function luminance([r, g, b]: Rgb) {
  const channel = (value: number) => {
    const c = value / 255;
    return c <= 0.040_45 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
}

/** WCAG 2 contrast ratio. */
export function contrast(a: Rgb, b: Rgb) {
  const [high, low] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [number, number];
  return (high + 0.05) / (low + 0.05);
}

/**
 * APCA lightness contrast (Lc, 0.0.98G), text on background: positive for dark text, negative for
 * light text; |Lc| 60 is the usual floor for button labels. WCAG 2 overrates dark text on
 * mid-tone fills, which APCA does not.
 */
export function apca(text: Rgb, background: Rgb) {
  const y = ([r, g, b]: Rgb) =>
    0.212_672_9 * (r / 255) ** 2.4 + 0.715_152_2 * (g / 255) ** 2.4 + 0.072_175 * (b / 255) ** 2.4;
  const clamp = (value: number) => (value > 0.022 ? value : value + (0.022 - value) ** 1.414);
  const t = clamp(y(text));
  const b = clamp(y(background));
  if (b > t) {
    const s = (b ** 0.56 - t ** 0.57) * 1.14;
    return s < 0.1 ? 0 : Math.round((s - 0.027) * 100);
  }
  const s = (b ** 0.65 - t ** 0.62) * 1.14;
  return s > -0.1 ? 0 : Math.round((s + 0.027) * 100);
}

/**
 * The computed background color of every `[data-probe]` element inside the returned ref's
 * element, in document order: read after paint, and again whenever the accent override changes.
 * Null until measured (and on the server).
 */
export function useProbes() {
  const key = useContext(MeasureKey);
  const [root, setRoot] = useState<HTMLElement | null>(null);
  const [values, setValues] = useState<string[] | null>(null);

  useEffect(() => {
    if (!root) return;
    const frame = requestAnimationFrame(() => {
      const probes = root.querySelectorAll<HTMLElement>('[data-probe]');
      setValues([...probes].map((probe) => getComputedStyle(probe).backgroundColor));
    });
    return () => cancelAnimationFrame(frame);
  }, [root, key]);

  return [setRoot, values] as const;
}

/** Computed text metrics of the returned ref's element, read after paint. */
export function useTextMetrics() {
  const [element, setElement] = useState<HTMLElement | null>(null);
  const [metrics, setMetrics] = useState<{ size: string; lineHeight: string } | null>(null);

  useEffect(() => {
    if (!element) return;
    const read = () => {
      const style = getComputedStyle(element);
      setMetrics({ size: style.fontSize, lineHeight: style.lineHeight });
    };
    const frame = requestAnimationFrame(read);
    window.addEventListener('resize', read);
    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener('resize', read);
    };
  }, [element]);

  return [setElement, metrics] as const;
}
