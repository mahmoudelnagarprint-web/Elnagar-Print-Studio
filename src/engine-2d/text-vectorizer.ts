/**
 * Elnagar Print Laser Studio — Text & Artwork Vectorizer
 * =======================================================
 * Canvas-based text-to-vector conversion for the CollageFrame generator
 * (and any native generator that needs real shaped text as cut contours):
 *
 *  1. The text is rasterised on an offscreen <canvas> through the platform
 *     text shaper — Arabic ligatures, contextual forms and RTL bidi ordering
 *     come out exactly as they render on screen (unlike per-glyph engines).
 *  2. The alpha mask is labelled into connected components (8-connected);
 *     every component's boundary is traced with a Moore-Neighbour walk,
 *     simplified with Ramer–Douglas–Peucker and filtered by area.
 *  3. Enclosed background regions (counters of ه / ة / O / A …) are detected
 *     with a border-seeded background labelling and traced as holes.
 *  4. Rings are normalised to upright Y (y-up millimetres, centred on the
 *     origin): outers CCW, holes CW — the studio's winding contract.
 *  5. Optional outward "bold" stroke via Clipper2 (`inflatePathsD`): outers
 *     grow by +bold, counters shrink by −bold, so thin Arabic strokes never
 *     snap on the laser bed.
 *
 * Node-safe: without a DOM canvas (`typeof document === 'undefined'`) the
 * vectoriser reports `null` and callers fall back to the deterministic block
 * glyphs — the CLI verifiers never need a browser.
 */

import { inflatePathsD, JoinType, EndType } from 'clipper2-ts';
import type { Point2D } from './types';
import { toPath, fromPath } from './joint-solver';
import { rdpSimplify, signedArea } from './shape-tracer';

/* ────────────────────────────────────────────────────────────────────────── */
/*  Public API                                                                */
/* ────────────────────────────────────────────────────────────────────────── */

/** One closed traced contour; `isHole` marks enclosed counters (CW winding). */
export interface VectorizedContour {
  points: Point2D[];
  isHole: boolean;
}

export interface VectorizeTextOptions {
  /** The text itself (Arabic, English or mixed). */
  text: string;
  /** Logical font id (CollageFontId) — maps onto a CSS font stack. */
  fontId?: string;
  /** Target visible height of the traced text in millimetres. */
  sizeMm?: number;
  /** Extra tracking between glyphs in millimetres. */
  letterSpacingMm?: number;
  /** Optional outward bold stroke in millimetres (Clipper2, symmetric). */
  boldOffsetMm?: number;
  /** Raster resolution in px/mm (default 8, clamped 3..14). */
  pxPerMm?: number;
}

export interface VectorizeTextResult {
  contours: VectorizedContour[];
  source: 'canvas';
  /** Bounding box of the traced text in mm (centred design space). */
  widthMm: number;
  heightMm: number;
}

/** Any Arabic-block character → the canvas renders the run RTL. */
const ARABIC_RE = /[\u0600-\u06FF\u0750-\u077F\u08A0-\u08FF\uFB50-\uFDFF\uFE70-\uFEFF]/;

/** Logical font ids → CSS stacks (Cairo ships with the studio via index.html). */
const FONT_STACKS: Record<string, { css: string; weight: number }> = {
  bold_classic: { css: "'Cairo', 'Segoe UI', 'Arial', sans-serif", weight: 900 },
  arabic_naskh: { css: "'Cairo', 'Noto Naskh Arabic', 'Traditional Arabic', 'Amiri', serif", weight: 700 },
  english_bold: { css: "'Arial Black', 'Cairo', 'Segoe UI', sans-serif", weight: 900 },
  script: { css: "'Segoe Script', 'Brush Script MT', 'Cairo', cursive", weight: 700 },
};

const DEFAULT_STACK = FONT_STACKS.bold_classic;

/** True when the canvas rasteriser can run in this environment. */
export function isCanvasTextAvailable(): boolean {
  try {
    return (
      typeof document !== 'undefined' &&
      typeof document.createElement === 'function' &&
      typeof (document.createElement('canvas') as HTMLCanvasElement | null)?.getContext === 'function'
    );
  } catch {
    return false;
  }
}

/* ── Tiny memo cache (the solver re-runs on every slider tick) ───────────── */
const CACHE_MAX = 12;
const cache = new Map<string, VectorizeTextResult>();

/* ────────────────────────────────────────────────────────────────────────── */
/*  Mask labelling + boundary tracing (compact, deterministic)                 */
/* ────────────────────────────────────────────────────────────────────────── */

interface LabeledMask {
  labels: Int32Array;
  sizes: number[];
  starts: Point2D[];
}

/** Label the connected components where `isOn(x, y)` (8-connected). */
function labelMask(w: number, h: number, isOn: (x: number, y: number) => boolean): LabeledMask {
  const labels = new Int32Array(w * h);
  const sizes: number[] = [0];
  const starts: Point2D[] = [[0, 0]];
  const stack: number[] = [];
  let next = 1;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      if (labels[y * w + x] !== 0 || !isOn(x, y)) continue;
      // BFS flood fill this component.
      sizes[next] = 0;
      stack.length = 0;
      stack.push(y * w + x);
      labels[y * w + x] = next;
      starts[next] = [x, y];
      while (stack.length > 0) {
        const idx = stack.pop() as number;
        sizes[next]++;
        const cy = (idx / w) | 0;
        const cx = idx - cy * w;
        for (let dy = -1; dy <= 1; dy++) {
          const ny = cy + dy;
          if (ny < 0 || ny >= h) continue;
          for (let dx = -1; dx <= 1; dx++) {
            const nx = cx + dx;
            if (nx < 0 || nx >= w) continue;
            const nIdx = ny * w + nx;
            if (labels[nIdx] !== 0 || !isOn(nx, ny)) continue;
            labels[nIdx] = next;
            stack.push(nIdx);
          }
        }
      }
      next++;
    }
  }
  return { labels, sizes, starts };
}

/**
 * Moore-Neighbour boundary trace of the component `id` in `mask`
 * (identical walker to shape-tracer.ts, scoped to one label).
 */
function traceComponent(
  w: number,
  h: number,
  mask: Int32Array,
  id: number,
  sx: number,
  sy: number
): Point2D[] {
  const dx = [-1, 0, 1, 1, 1, 0, -1, -1];
  const dy = [0, -1, -1, -1, 0, 1, 1, 1];
  const inBlob = (x: number, y: number): boolean =>
    x >= 0 && y >= 0 && x < w && y < h && mask[y * w + x] === id;

  const contour: Point2D[] = [[sx, sy]];
  let bx = sx - 1;
  let by = sy;
  let cx = sx;
  let cy = sy;
  const MAX_STEPS = w * h * 4;
  for (let step = 0; step < MAX_STEPS; step++) {
    let dir = -1;
    for (let k = 0; k < 8; k++) {
      if (cx + dx[k] === bx && cy + dy[k] === by) {
        dir = k;
        break;
      }
    }
    if (dir < 0) dir = 0;
    let found = -1;
    for (let k = 1; k <= 8; k++) {
      const idx = (dir + k) % 8;
      if (inBlob(cx + dx[idx], cy + dy[idx])) {
        found = idx;
        break;
      }
    }
    if (found < 0) break;
    const backIdx = (found + 7) % 8;
    bx = cx + dx[backIdx];
    by = cy + dy[backIdx];
    cx += dx[found];
    cy += dy[found];
    if (cx === sx && cy === sy) break;
    contour.push([cx, cy]);
  }
  return contour.length >= 3 ? contour : [];
}

function pointInPolygon(px: number, py: number, poly: readonly Point2D[]): boolean {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, yi] = poly[i];
    const [xj, yj] = poly[j];
    const crosses = yi > py !== yj > py && px < ((xj - xi) * (py - yi)) / (yj - yi) + xi;
    if (crosses) inside = !inside;
  }
  return inside;
}

/* ────────────────────────────────────────────────────────────────────────── */
/*  Canvas rasterisation → contours                                           */
/* ────────────────────────────────────────────────────────────────────────── */

interface RasterPlan {
  canvas: HTMLCanvasElement;
  fontPx: number;
  mmPerPx: number;
  /** Tracking at the 100 px probe scale (scaled with the font internally). */
  letterSpacingProbePx: number;
}

/** Measure the shaped text and choose a raster font size ≤ MAX_RASTER_PX tall. */
function planRaster(
  text: string,
  cssFont: string,
  weight: number,
  letterSpacingMm: number,
  rtl: boolean,
  sizeMm: number,
  pxPerMm: number
): RasterPlan | null {
  const measure = document.createElement('canvas');
  const mctx = measure.getContext('2d');
  if (!mctx) return null;
  const PROBE_PX = 100;
  const applyFont = (ctx: CanvasRenderingContext2D, px: number, trackingPx: number): void => {
    ctx.font = `${weight} ${px}px ${cssFont}`;
    try {
      (ctx as CanvasRenderingContext2D & { letterSpacing?: string }).letterSpacing =
        `${trackingPx * (px / PROBE_PX)}px`;
    } catch {
      /* older engines: no letter-spacing support */
    }
    try {
      (ctx as CanvasRenderingContext2D & { direction?: string }).direction = rtl ? 'rtl' : 'ltr';
    } catch {
      /* older engines: default direction */
    }
  };
  applyFont(mctx, PROBE_PX, 0);
  const m = mctx.measureText(text);
  const ascent = Math.max(1, m.actualBoundingBoxAscent || PROBE_PX * 0.72);
  const descent = Math.max(1, m.actualBoundingBoxDescent || PROBE_PX * 0.22);
  const hPx = ascent + descent;
  if (!(hPx > 0.5)) return null;

  // Tracking that yields exactly `letterSpacingMm` after the traced text is
  // rescaled to `sizeMm` height (tracking scales proportionally with font px).
  const letterSpacingProbePx = (letterSpacingMm * hPx) / sizeMm;

  // Raster so the shaped text is ≈ pxPerMm × sizeMm px tall, capped at 1200 px.
  const MAX_RASTER_PX = 1200;
  const wantedFontPx = (PROBE_PX * pxPerMm * sizeMm) / hPx;
  const PAD = 8;
  const MAX_CANVAS = 2048;
  let fontPx = Math.max(8, Math.min(wantedFontPx, (MAX_RASTER_PX * PROBE_PX) / hPx));
  let h2 = hPx;
  let w2 = Math.max(1, mctx.measureText(text).width);
  // HARD RASTER CAP: a very wide string must NEVER be cropped by the centred
  // fillText below. Shrink the raster font (not the millimetre size) until the
  // full measured text fits inside the canvas.
  for (let guard = 0; guard < 5; guard++) {
    applyFont(mctx, fontPx, letterSpacingProbePx);
    const m2 = mctx.measureText(text);
    const asc2 = Math.max(1, m2.actualBoundingBoxAscent || fontPx * 0.72);
    const desc2 = Math.max(1, m2.actualBoundingBoxDescent || fontPx * 0.22);
    h2 = asc2 + desc2;
    w2 = Math.max(1, m2.width);
    const fit = Math.min(1, (MAX_CANVAS - PAD * 2) / Math.max(1, w2), (MAX_CANVAS - PAD * 2) / Math.max(1, h2));
    if (fit > 0.999) break;
    fontPx = Math.max(6, fontPx * fit * 0.98);
  }
  const canvas = document.createElement('canvas');
  canvas.width = Math.min(MAX_CANVAS, Math.ceil(w2) + PAD * 2);
  canvas.height = Math.min(MAX_CANVAS, Math.ceil(h2) + PAD * 2);
  const mmPerPx = sizeMm / Math.max(1, h2);
  return { canvas, fontPx, mmPerPx, letterSpacingProbePx };
}

/** Render the text onto the planned canvas; returns the alpha mask + size. */
function rasterizeText(plan: RasterPlan, text: string, cssFont: string, weight: number, rtl: boolean): { mask: Uint8Array; w: number; h: number } | null {
  const { canvas, fontPx, letterSpacingProbePx } = plan;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) return null;
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  ctx.fillStyle = '#000';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'alphabetic';
  ctx.font = `${weight} ${fontPx}px ${cssFont}`;
  try {
    (ctx as CanvasRenderingContext2D & { letterSpacing?: string }).letterSpacing =
      `${letterSpacingProbePx * (fontPx / 100)}px`;
  } catch {
    /* ignore */
  }
  try {
    (ctx as CanvasRenderingContext2D & { direction?: string }).direction = rtl ? 'rtl' : 'ltr';
  } catch {
    /* ignore */
  }
  ctx.fillText(text, canvas.width / 2, canvas.height / 2 + fontPx * 0.36);
  const img = ctx.getImageData(0, 0, canvas.width, canvas.height);
  const w = canvas.width;
  const h = canvas.height;
  const mask = new Uint8Array(w * h);
  for (let i = 0; i < w * h; i++) {
    if (img.data[i * 4 + 3] >= 128) mask[i] = 1;
  }
  return { mask, w, h };
}

/**
 * Vectorise shaped text through the platform canvas. Returns `null` when no
 * canvas is available (Node CLI) or the text produced no usable ink — callers
 * fall back to the deterministic block glyphs.
 */
export function vectorizeText(options: VectorizeTextOptions): VectorizeTextResult | null {
  const text = (options.text ?? '').trim();
  if (!text || !isCanvasTextAvailable()) return null;

  const sizeMm = Math.max(4, options.sizeMm ?? 40);
  const pxPerMm = Math.max(3, Math.min(14, options.pxPerMm ?? 8));
  const font = FONT_STACKS[options.fontId ?? ''] ?? DEFAULT_STACK;
  const rtl = ARABIC_RE.test(text);
  const letterSpacingMm = Math.max(0, options.letterSpacingMm ?? 0);

  const cacheKey = JSON.stringify([text, options.fontId ?? '', sizeMm, letterSpacingMm, options.boldOffsetMm ?? 0, pxPerMm]);
  const hit = cache.get(cacheKey);
  if (hit) return hit;

  let plan: RasterPlan | null = null;
  let raster: { mask: Uint8Array; w: number; h: number } | null = null;
  try {
    plan = planRaster(text, font.css, font.weight, letterSpacingMm, rtl, sizeMm, pxPerMm);
    raster = plan ? rasterizeText(plan, text, font.css, font.weight, rtl) : null;
  } catch {
    return null; // security error / no 2d context → glyph fallback
  }
  if (!plan || !raster) return null;
  const { mask, w, h } = raster;

  // Foreground components (8-connected ink islands).
  const fg = labelMask(w, h, (x, y) => mask[y * w + x] === 1);

  // Background components (4-connected); anything reaching the border is the
  // outside world, the rest are enclosed counters → holes.
  const bgOutside = new Int32Array(w * h); // 1 = connected to the border
  const borderStack: number[] = [];
  for (let x = 0; x < w; x++) {
    if (mask[x] === 0 && bgOutside[x] === 0) {
      bgOutside[x] = 1;
      borderStack.push(x);
    }
    const bIdx = (h - 1) * w + x;
    if (mask[bIdx] === 0 && bgOutside[bIdx] === 0) {
      bgOutside[bIdx] = 1;
      borderStack.push(bIdx);
    }
  }
  for (let y = 0; y < h; y++) {
    const lIdx = y * w;
    if (mask[lIdx] === 0 && bgOutside[lIdx] === 0) {
      bgOutside[lIdx] = 1;
      borderStack.push(lIdx);
    }
    const rIdx = y * w + (w - 1);
    if (mask[rIdx] === 0 && bgOutside[rIdx] === 0) {
      bgOutside[rIdx] = 1;
      borderStack.push(rIdx);
    }
  }
  while (borderStack.length > 0) {
    const idx = borderStack.pop() as number;
    const cy = (idx / w) | 0;
    const cx = idx - cy * w;
    for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]] as const) {
      const nx = cx + dx;
      const ny = cy + dy;
      if (nx < 0 || ny < 0 || nx >= w || ny >= h) continue;
      const nIdx = ny * w + nx;
      if (mask[nIdx] === 0 && bgOutside[nIdx] === 0) {
        bgOutside[nIdx] = 1;
        borderStack.push(nIdx);
      }
    }
  }

  const MIN_AREA_PX = 10; // drop specks (anti-aliasing dust)
  const rawOuters: Point2D[][] = [];
  for (let id = 1; id < fg.sizes.length; id++) {
    if (fg.sizes[id] < MIN_AREA_PX) continue;
    const [sx, sy] = fg.starts[id];
    const ring = traceComponent(w, h, fg.labels, id, sx, sy);
    if (ring.length >= 3) rawOuters.push(ring);
  }
  const rawHoles: Point2D[][] = [];
  const bg = labelMask(w, h, (x, y) => mask[y * w + x] === 0 && bgOutside[y * w + x] === 0);
  for (let id = 1; id < bg.sizes.length; id++) {
    if (bg.sizes[id] < MIN_AREA_PX) continue;
    const [sx, sy] = bg.starts[id];
    const ring = traceComponent(w, h, bg.labels, id, sx, sy);
    if (ring.length >= 3) rawHoles.push(ring);
  }

  if (rawOuters.length === 0) return null;

  // Pixel rings → upright-Y millimetres, simplified, winding-corrected.
  const mmPerPx = plan.mmPerPx;
  const toMm = (ring: Point2D[], flipY: boolean): Point2D[] => {
    const simplified = rdpSimplify(ring, 0.9);
    return simplified.map(([x, y]) => [x * mmPerPx, (flipY ? h - y : y) * mmPerPx] as Point2D);
  };
  let outers = rawOuters.map((r) => toMm(r, true)).filter((r) => r.length >= 3);
  let holes = rawHoles.map((r) => toMm(r, true)).filter((r) => r.length >= 3);
  outers = outers.map((r) => (signedArea(r) < 0 ? [...r].reverse() : r));
  holes = holes.map((r) => (signedArea(r) > 0 ? [...r].reverse() : r));

  // A traced hole only counts when it sits inside some outer ring.
  holes = holes.filter((holeRing) => {
    const [hx, hy] = holeRing[0];
    return outers.some((o) => pointInPolygon(hx, hy, o));
  });

  // Optional outward bold stroke (grow outers, shrink counters).
  const bold = Math.max(0, options.boldOffsetMm ?? 0);
  if (bold > 0) {
    try {
      const grown = inflatePathsD(
        outers.filter((o) => o.length >= 3).map((o) => toPath(o)),
        bold,
        JoinType.Round,
        EndType.Polygon,
        2,
        4
      );
      if (grown.length > 0) {
        outers = grown
          .map((p) => fromPath(p))
          .filter((r) => r.length >= 3)
          .map((r) => (signedArea(r) < 0 ? [...r].reverse() : r));
      }
      if (holes.length > 0) {
        const shrunk = inflatePathsD(
          holes.filter((o) => o.length >= 3).map((o) => toPath(o)),
          -bold,
          JoinType.Round,
          EndType.Polygon,
          2,
          4
        );
        holes = shrunk
          .map((p) => fromPath(p))
          .filter((r) => r.length >= 3)
          .map((r) => (signedArea(r) > 0 ? [...r].reverse() : r));
      }
    } catch {
      /* keep the un-bolded contours */
    }
  }

  // Centre on (0, 0).
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const r of [...outers, ...holes]) {
    for (const [x, y] of r) {
      if (x < minX) minX = x;
      if (y < minY) minY = y;
      if (x > maxX) maxX = x;
      if (y > maxY) maxY = y;
    }
  }
  if (!Number.isFinite(minX)) return null;
  const cx = (minX + maxX) / 2;
  const cy = (minY + maxY) / 2;
  const contours: VectorizedContour[] = [
    ...outers
      .sort((a, b) => Math.abs(signedArea(b)) - Math.abs(signedArea(a)))
      .map((points) => ({ points: points.map(([x, y]) => [x - cx, y - cy] as Point2D), isHole: false })),
    ...holes
      .sort((a, b) => Math.abs(signedArea(b)) - Math.abs(signedArea(a)))
      .map((points) => ({ points: points.map(([x, y]) => [x - cx, y - cy] as Point2D), isHole: true })),
  ];

  const result: VectorizeTextResult = {
    contours,
    source: 'canvas',
    widthMm: maxX - minX,
    heightMm: maxY - minY,
  };
  cache.set(cacheKey, result);
  if (cache.size > CACHE_MAX) {
    const oldest = cache.keys().next().value;
    if (oldest !== undefined) cache.delete(oldest);
  }
  return result;
}

/* ────────────────────────────────────────────────────────────────────────── */
/*  Uploaded artwork: outline → outer/hole hierarchy                          */
/* ────────────────────────────────────────────────────────────────────────── */

/**
 * Classify traced outlines (e.g. `traceFileToContours` output) into the
 * studio's outer/hole contract using containment parity: a ring whose first
 * vertex lies inside an odd number of other rings is a hole. Handles nesting
 * (island inside a counter inside the outer) to any depth.
 */
export function contoursWithHoles(outlines: readonly (readonly Point2D[])[]): VectorizedContour[] {
  const rings = outlines.filter((r) => r.length >= 3);
  if (rings.length === 0) return [];
  const parity = rings.map((ring) => {
    const [px, py] = ring[0];
    let depth = 0;
    for (const other of rings) {
      if (other === ring || other.length < 3) continue;
      if (pointInPolygon(px, py, other)) depth++;
    }
    return depth % 2 === 1;
  });
  const contours: VectorizedContour[] = [];
  rings.forEach((ring, i) => {
    const area = signedArea(ring);
    if (Math.abs(area) < 1e-6) return;
    const isHole = parity[i];
    const points = (isHole ? area > 0 : area < 0) ? [...ring].reverse() : [...ring];
    contours.push({ points, isHole });
  });
  // Largest outers first, holes after — stable, deterministic order.
  return contours.sort((a, b) => {
    if (a.isHole !== b.isHole) return a.isHole ? 1 : -1;
    return Math.abs(signedArea(b.points)) - Math.abs(signedArea(a.points));
  });
}
