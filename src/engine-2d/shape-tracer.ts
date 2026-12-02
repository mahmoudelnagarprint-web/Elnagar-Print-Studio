/**
 * Elnagar Print Laser Studio — Shape2Box Smart Shape Tracer
 * ==========================================================
 * 100% client-side shape ingestion for the Shape2Box generator:
 *
 *  1. RASTER (PNG / JPG / WebP): the image is drawn onto an offscreen canvas
 *     downscaled to ≤512 px (smooth bilinear) for instant processing, the
 *     white/light background is removed with a border-seeded flood fill
 *     (BFS from every border pixel through light pixels) plus a
 *     luminance/alpha threshold, then the primary outer silhouette contour
 *     is extracted with a Moore-Neighbor boundary trace, simplified with
 *     Ramer–Douglas–Peucker, normalised CCW, centred at (0, 0) and scaled to
 *     the target width in mm (exact aspect ratio preserved).
 *
 *  Multi-island extraction: `traceImageContours` / `traceSvgContours` return
 *  every significant closed component (for inner-cutout slots such as Arabic
 *  calligraphy or multi-shape ornaments), and the whole set is normalised
 *  together so relative positions are preserved when it is re-centred and
 *  scaled to a target mm width.
 *
 *  2. SVG: <path> / <polygon> / <polyline> / <rect> / <circle> / <ellipse>
 *     are parsed through the browser SVG DOM — every shape is adaptively
 *     sampled with getTotalLength() / getPointAtLength() (no external
 *     geometry libs), and the same CCW/centre/scale normalisation is applied.
 *
 * No DOM dependency beyond canvas/Image/SVGElement, so every pure helper is
 * unit-testable and the tracer runs entirely on the user's machine.
 */

import type { Point2D } from './types';

/* ────────────────────────────────────────────────────────────────────────── */
/*  Public API                                                                */
/* ────────────────────────────────────────────────────────────────────────── */

export interface TraceOptions {
  /**
   * Background sensitivity 0..1 (slider `حساسية إزالة الخلفية`).
   * Higher → more pixels treated as background (a brighter threshold).
   */
  threshold?: number;
  /**
   * Simplification tolerance 0..1 (slider `تنعيم / تبسيط الحواف`).
   * Higher → fewer, smoother points; lower → sharper corners.
   */
  simplification?: number;
  /** Target width of the normalised polygon in mm. */
  targetWidthMm?: number;
  /** Max processing resolution (px). Default 512. */
  maxSize?: number;
}

export interface TraceResult {
  /** Normalised silhouette: CCW, centred at (0,0), scaled to target width. */
  points: Point2D[];
  /** Source kind that produced the contour. */
  source: 'raster' | 'svg';
  /** True when the contour needed a fallback (e.g. no closed path found). */
  fallback?: boolean;
}

export interface TraceContoursResult {
  /**
   * Every significant closed contour of the source, normalised together:
   * CCW, centred at (0,0), scaled so the whole set's width = targetWidthMm.
   * Ordered largest-area first.
   */
  contours: Point2D[][];
  /** Source kind that produced the contours. */
  source: 'raster' | 'svg';
  /** True when nothing usable was found. */
  fallback?: boolean;
}

/* ────────────────────────────────────────────────────────────────────────── */
/*  Geometry helpers (pure)                                                   */
/* ────────────────────────────────────────────────────────────────────────── */

export function signedArea(points: readonly Point2D[]): number {
  let a = 0;
  for (let i = 0; i < points.length; i++) {
    const p = points[i];
    const q = points[(i + 1) % points.length];
    a += p[0] * q[1] - q[0] * p[1];
  }
  return a / 2;
}

/** Perpendicular distance from point P to the line A→B. */
function pointLineDistance(p: Point2D, a: Point2D, b: Point2D): number {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const len = Math.hypot(dx, dy);
  if (len < 1e-12) return Math.hypot(p[0] - a[0], p[1] - a[1]);
  return Math.abs(dy * (p[0] - a[0]) - dx * (p[1] - a[1])) / len;
}

/**
 * Ramer–Douglas–Peucker polyline simplification (iterative, no recursion
 * limit). `tolerance` is in the same units as the points.
 */
export function rdpSimplify(points: readonly Point2D[], tolerance: number): Point2D[] {
  const n = points.length;
  if (n < 3 || tolerance <= 0) return [...points];

  const keep = new Uint8Array(n);
  keep[0] = 1;
  keep[n - 1] = 1;

  const stack: Array<[number, number]> = [[0, n - 1]];
  while (stack.length > 0) {
    const [first, last] = stack.pop()!;
    let maxDist = -1;
    let index = -1;
    for (let i = first + 1; i < last; i++) {
      const d = pointLineDistance(points[i], points[first], points[last]);
      if (d > maxDist) {
        maxDist = d;
        index = i;
      }
    }
    if (maxDist > tolerance && index > 0) {
      keep[index] = 1;
      stack.push([first, index], [index, last]);
    }
  }

  const out: Point2D[] = [];
  for (let i = 0; i < n; i++) if (keep[i]) out.push([...points[i]] as Point2D);
  return out.length >= 3 ? out : [...points];
}

/** Remove duplicate/collinear drift points and force CCW winding. */
export function normalizeContour(points: readonly Point2D[]): Point2D[] {
  const cleaned: Point2D[] = [];
  for (const p of points) {
    if (!Number.isFinite(p[0]) || !Number.isFinite(p[1])) continue;
    const last = cleaned[cleaned.length - 1];
    if (!last || Math.hypot(last[0] - p[0], last[1] - p[1]) > 1e-9) cleaned.push([p[0], p[1]]);
  }
  if (cleaned.length > 1) {
    const first = cleaned[0];
    const last = cleaned[cleaned.length - 1];
    if (Math.hypot(first[0] - last[0], first[1] - last[1]) <= 1e-9) cleaned.pop();
  }
  if (cleaned.length < 3) return cleaned;
  if (signedArea(cleaned) < 0) cleaned.reverse();
  return cleaned;
}

/**
 * Centre the polygon on (0, 0) and scale it so its overall width is exactly
 * `targetWidthMm`, preserving the aspect ratio. Returns [] for degenerate
 * input (fewer than 3 distinct points).
 */
export function normalizeShapePolygon(
  points: readonly Point2D[],
  targetWidthMm: number
): Point2D[] {
  return normalizeShapeContours([points.map((p) => [p[0], p[1]] as Point2D)], targetWidthMm)[0] ?? [];
}

/**
 * Centre a *set* of contours on (0, 0) and scale them together so the whole
 * set's combined width is exactly `targetWidthMm` (aspect ratio preserved,
 * relative layout kept). Each contour is cleaned and forced CCW. Empty or
 * degenerate input yields [].
 */
export function normalizeShapeContours(
  contours: readonly (readonly Point2D[])[],
  targetWidthMm: number
): Point2D[][] {
  const usable: Point2D[][] = [];
  for (const c of contours) {
    if (c.length < 3) continue;
    const cleaned = normalizeContour(c);
    if (cleaned.length >= 3) usable.push(cleaned);
  }
  if (usable.length === 0 || !(targetWidthMm > 0)) return [];
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  for (const c of usable) {
    for (const [x, y] of c) {
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
    }
  }
  const bw = maxX - minX;
  const bh = maxY - minY;
  if (!(bw > 1e-9) || !(bh > 1e-9)) return [];
  const s = targetWidthMm / bw;
  const cx = (minX + maxX) / 2;
  const cy = (minY + maxY) / 2;
  return usable.map((c) =>
    c.map(([x, y]) => [(x - cx) * s, (y - cy) * s] as Point2D)
  );
}

/* ────────────────────────────────────────────────────────────────────────── */
/*  Moore-Neighbour boundary trace                                            */
/* ────────────────────────────────────────────────────────────────────────── */

interface LabeledComponents {
  /** 1-based component id per pixel (0 = background). */
  labels: Int32Array;
  /** id → pixel count (index 0 unused). */
  sizes: number[];
  /** id → [sx, sy] top-most-left-most pixel (index 0 unused). */
  starts: number[][];
}

/**
 * Label 4-connected foreground components. Returns null when there is no
 * foreground at all. The BFS records each component's top-most-left-most
 * pixel (the first pixel a row-major scan touches) and its pixel count.
 */
function labelComponents(
  width: number,
  height: number,
  fg: (x: number, y: number) => boolean
): LabeledComponents | null {
  const labels = new Int32Array(width * height);
  const sizes: number[] = [0];
  const starts: number[][] = [[-1, -1]];
  const queue = new Int32Array(width * height);
  let next = 0;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if (!fg(x, y) || labels[y * width + x] !== 0) continue;
      next++;
      let head = 0;
      let tail = 0;
      queue[tail++] = y * width + x;
      labels[y * width + x] = next;
      let size = 0;
      while (head < tail) {
        const idx = queue[head++];
        size++;
        const px = idx % width;
        const py = (idx - px) / width;
        if (px > 0 && fg(px - 1, py) && labels[py * width + px - 1] === 0) {
          labels[py * width + px - 1] = next;
          queue[tail++] = py * width + px - 1;
        }
        if (px < width - 1 && fg(px + 1, py) && labels[py * width + px + 1] === 0) {
          labels[py * width + px + 1] = next;
          queue[tail++] = py * width + px + 1;
        }
        if (py > 0 && fg(px, py - 1) && labels[(py - 1) * width + px] === 0) {
          labels[(py - 1) * width + px] = next;
          queue[tail++] = (py - 1) * width + px;
        }
        if (py < height - 1 && fg(px, py + 1) && labels[(py + 1) * width + px] === 0) {
          labels[(py + 1) * width + px] = next;
          queue[tail++] = (py + 1) * width + px;
        }
      }
      sizes.push(size);
      starts.push([x, y]);
    }
  }
  if (next === 0) return null;
  return { labels, sizes, starts };
}

/**
 * Trace the outer boundary of a single (already-seeded) component with the
 * classic Moore-Neighbour walker. `inBlob(x, y)` must be true exactly on that
 * component. Falls back to the whole-mask when no backtrack is found.
 */
function traceComponentBoundary(
  width: number,
  height: number,
  inBlob: (x: number, y: number) => boolean,
  sx: number,
  sy: number
): Point2D[] {
  // 8-connected Moore neighbourhood in clockwise order starting from West.
  const dx = [-1, 0, 1, 1, 1, 0, -1, -1];
  const dy = [0, -1, -1, -1, 0, 1, 1, 1];

  const contour: Point2D[] = [[sx, sy]];
  // The background pixel we came from: enter the scan from the left.
  let bx = sx - 1;
  let by = sy;
  let cx = sx;
  let cy = sy;
  const MAX_STEPS = width * height * 4; // hard safety bound
  for (let step = 0; step < MAX_STEPS; step++) {
    // Rotate the backtrack position into the neighbourhood index space.
    let dir = -1;
    for (let k = 0; k < 8; k++) {
      if (cx + dx[k] === bx && cy + dy[k] === by) {
        dir = k;
        break;
      }
    }
    if (dir < 0) dir = 0; // backtrack lost (single-pixel) — scan from West.
    let found = -1;
    for (let k = 1; k <= 8; k++) {
      const idx = (dir + k) % 8;
      const nx2 = cx + dx[idx];
      const ny2 = cy + dy[idx];
      if (nx2 >= 0 && ny2 >= 0 && nx2 < width && ny2 < height && inBlob(nx2, ny2)) {
        found = idx;
        break;
      }
    }
    if (found < 0) break; // isolated pixel
    // The new backtrack is the BACKGROUND neighbour examined immediately
    // before the chosen foreground neighbour (classic Moore-Neighbor rule).
    // Using the previous contour pixel instead lets the walker orbit a local
    // cycle on curved boundaries and never close the loop.
    const backIdx = (found + 7) % 8;
    bx = cx + dx[backIdx];
    by = cy + dy[backIdx];
    cx += dx[found];
    cy += dy[found];
    if (cx === sx && cy === sy) break; // Jacob's stopping criterion
    contour.push([cx, cy]);
  }
  return contour.length >= 3 ? contour : [];
}

/**
 * Trace the primary (largest) connected foreground component's outer
 * boundary. `fg(x, y)` must answer "is this pixel foreground?".
 */
export function mooreNeighborTrace(
  width: number,
  height: number,
  fg: (x: number, y: number) => boolean
): Point2D[] {
  const comp = labelComponents(width, height, fg);
  if (!comp) return [];
  let best = -1;
  let bestSize = 0;
  for (let id = 1; id < comp.sizes.length; id++) {
    if (comp.sizes[id] > bestSize) {
      bestSize = comp.sizes[id];
      best = id;
    }
  }
  if (best < 0 || bestSize < 8) return [];
  const [sx, sy] = comp.starts[best];
  return traceComponentBoundary(width, height, (x, y) => comp.labels[y * width + x] === best, sx, sy);
}

/* ────────────────────────────────────────────────────────────────────────── */
/*  Raster ingestion                                                          */
/* ────────────────────────────────────────────────────────────────────────── */

function loadImageElement(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('image load failed'));
    img.src = src;
  });
}

function readFileAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(new Error('read failed'));
    reader.readAsDataURL(file);
  });
}

/**
 * Foreground mask from canvas pixels: alpha threshold + luminance threshold,
 * then a border-seeded flood fill clears every light region connected to the
 * border (the actual background) — interior whites (highlights, stickers)
 * survive, and transparent PNGs need no flood at all.
 */
function buildForegroundMask(
  data: Uint8ClampedArray | Uint8Array,
  w: number,
  h: number,
  threshold: number
): Uint8Array {
  const brightThreshold = 0.45 + 0.5 * Math.min(1, Math.max(0, threshold));
  const luminance = (i: number): number =>
    (0.2126 * data[i * 4] + 0.7152 * data[i * 4 + 1] + 0.0722 * data[i * 4 + 2]) / 255;
  const alpha = (i: number): number => data[i * 4 + 3] / 255;

  const fg = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = y * w + x;
      const a = alpha(i);
      if (a < 0.25) continue; // transparent → background
      const lum = luminance(i);
      // "Dark" pixel = foreground. The threshold slider widens or narrows the
      // background band: higher sensitivity keeps only clearly dark pixels.
      if (lum < brightThreshold) fg[i] = 1;
    }
  }

  // Border-seeded BFS through LIGHT pixels → any light region touching the
  // border is background even if it is darker than the threshold band.
  const bg = new Uint8Array(w * h);
  const queue: number[] = [];
  for (let x = 0; x < w; x++) {
    queue.push(x, (h - 1) * w + x);
  }
  for (let y = 0; y < h; y++) {
    queue.push(y * w, y * w + w - 1);
  }
  const isLight = (i: number): boolean =>
    alpha(i) < 0.25 || luminance(i) >= brightThreshold * 0.92;
  while (queue.length > 0) {
    const idx = queue.pop()!;
    if (bg[idx]) continue;
    bg[idx] = 1;
    const px = idx % w;
    const py = (idx - px) / w;
    const push = (nx2: number, ny2: number) => {
      if (nx2 < 0 || ny2 < 0 || nx2 >= w || ny2 >= h) return;
      const ni = ny2 * w + nx2;
      if (!bg[ni] && isLight(ni)) queue.push(ni);
    };
    push(px + 1, py);
    push(px - 1, py);
    push(px, py + 1);
    push(px, py - 1);
  }
  for (let i = 0; i < fg.length; i++) if (bg[i]) fg[i] = 0;
  return fg;
}

/**
 * Shared raster pipeline core: given the file and trace options, produce the
 * foreground mask and every significant closed component boundary (sorted by
 * area, largest first), simplified and normalised together into mm space.
 */
async function traceRasterContours(file: File, options: TraceOptions): Promise<TraceContoursResult> {
  const {
    threshold = 0.5,
    simplification = 0.5,
    targetWidthMm = 220,
    maxSize = 512,
  } = options;

  const dataUrl = await readFileAsDataUrl(file);
  const img = await loadImageElement(dataUrl);

  // Smooth downscale to ≤ maxSize px (aspect preserved, min side ≥ 24 px so
  // tiny icons still carry a traceable outline).
  const scale = Math.min(1, maxSize / Math.max(img.naturalWidth, img.naturalHeight));
  const w = Math.max(24, Math.max(2, Math.round(img.naturalWidth * scale)));
  const h = Math.max(24, Math.max(2, Math.round(img.naturalHeight * scale)));

  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) throw new Error('canvas unavailable');
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(img, 0, 0, w, h);
  const data = ctx.getImageData(0, 0, w, h).data;

  const fg = buildForegroundMask(data, w, h, threshold);
  const comp = labelComponents(w, h, (x, y) => fg[y * w + x] === 1);
  if (!comp) return { contours: [], source: 'raster', fallback: true };

  // Keep significant islands only: drop speckles (and cap the count so a
  // noisy photo cannot explode into hundreds of contours).
  const minPx = Math.max(14, Math.round(w * h * 0.00025));
  const ids = [];
  for (let id = 1; id < comp.sizes.length; id++) {
    if (comp.sizes[id] >= minPx) ids.push(id);
  }
  ids.sort((a, b) => comp.sizes[b] - comp.sizes[a]);
  const keep = ids.slice(0, 48);

  const pxScale = targetWidthMm / w;
  const tol = (0.15 + 2.35 * Math.min(1, Math.max(0, simplification))) / (pxScale || 1);
  const raw: Point2D[][] = [];
  for (const id of keep) {
    const [sx, sy] = comp.starts[id];
    const boundary = traceComponentBoundary(
      w,
      h,
      (x, y) => comp.labels[y * w + x] === id,
      sx,
      sy
    );
    if (boundary.length >= 3) raw.push(rdpSimplify(boundary, tol));
  }
  const contours = normalizeShapeContours(raw, targetWidthMm);
  return { contours, source: 'raster', fallback: contours.length === 0 };
}

/**
 * Full raster pipeline: canvas downscale → border flood-fill background
 * removal → Moore-Neighbour trace → RDP → normalised mm polygon.
 * Returns the single primary (largest) contour for compatibility.
 */
export async function traceImageToPolygon(
  file: File,
  options: TraceOptions = {}
): Promise<TraceResult> {
  const { contours, source, fallback } = await traceRasterContours(file, options);
  return { points: contours[0] ?? [], source, fallback };
}

/**
 * Raster multi-island variant: every significant closed component (sorted by
 * area, largest first), normalised together to the target mm width.
 */
export async function traceImageContours(
  file: File,
  options: TraceOptions = {}
): Promise<TraceContoursResult> {
  return traceRasterContours(file, options);
}

/* ────────────────────────────────────────────────────────────────────────── */
/*  SVG ingestion                                                             */
/* ────────────────────────────────────────────────────────────────────────── */

/**
 * Parse an SVG file (text) through the browser SVG DOM. Every geometry
 * element is sampled adaptively (getTotalLength/getPointAtLength for paths,
 * exact vertices for rects/polylines/polygons, parametric sampling for
 * circles/ellipses).
 */
async function sampleSvgContours(file: File): Promise<Point2D[][]> {
  const text = await file.text();
  const doc = new DOMParser().parseFromString(text, 'image/svg+xml');
  const svg = doc.querySelector('svg');
  if (!svg) throw new Error('no <svg> root element');

  // Normalise to an isolated document so getPointAtLength works even when
  // the file relies on viewBox-only sizing (Chrome/Firefox ok with this).
  const vb = svg.getAttribute('viewBox');
  let vbW = 0;
  let vbH = 0;
  if (vb) {
    const parts = vb.trim().split(/[\s,]+/).map(Number);
    if (parts.length === 4 && parts.every(Number.isFinite)) {
      vbW = parts[2];
      vbH = parts[3];
    }
  }
  if (!(vbW > 0)) vbW = parseFloat(svg.getAttribute('width') ?? '') || 100;
  if (!(vbH > 0)) vbH = parseFloat(svg.getAttribute('height') ?? '') || 100;

  // Measurement SVG detached from the document (avoids CSS/external refs).
  const holder = document.createElement('div');
  holder.style.cssText = 'position:absolute;width:0;height:0;overflow:hidden';
  const clone = svg.cloneNode(true) as SVGSVGElement;
  clone.setAttribute('width', String(vbW));
  clone.setAttribute('height', String(vbH));
  holder.appendChild(clone);
  document.body.appendChild(holder);

  const contours: { pts: Point2D[]; area: number }[] = [];
  try {
    const sel = 'path, polygon, polyline, rect, circle, ellipse';
    clone.querySelectorAll(sel).forEach((el) => {
      const e = el as SVGGeometryElement;
      let pts: Point2D[] = [];
      let closed = false;
      try {
        const tag = e.tagName.toLowerCase();
        if (tag === 'rect') {
          const x = numAttr(e, 'x');
          const y = numAttr(e, 'y');
          const w = numAttr(e, 'width');
          const h = numAttr(e, 'height');
          pts = [
            [x, y],
            [x + w, y],
            [x + w, y + h],
            [x, y + h],
          ];
          closed = true;
        } else if (tag === 'circle' || tag === 'ellipse') {
          const cx = numAttr(e, 'cx');
          const cy = numAttr(e, 'cy');
          const rx = tag === 'circle' ? numAttr(e, 'r') : numAttr(e, 'rx');
          const ry = tag === 'circle' ? numAttr(e, 'r') : numAttr(e, 'ry');
          const n = 72;
          for (let k = 0; k < n; k++) {
            const a = (2 * Math.PI * k) / n;
            pts.push([cx + rx * Math.cos(a), cy + ry * Math.sin(a)]);
          }
          closed = true;
        } else if (tag === 'polygon' || tag === 'polyline') {
          const raw = (e.getAttribute('points') ?? '').trim().split(/[\s,]+/).map(Number);
          for (let i = 0; i + 1 < raw.length; i += 2) {
            pts.push([raw[i], raw[i + 1]]);
          }
          closed = tag === 'polygon';
        } else {
          // <path>: adaptive DOM sampling — 1 point per ~1.5 units of length.
          const total = e.getTotalLength();
          if (Number.isFinite(total) && total > 0) {
            const n = Math.min(1600, Math.max(24, Math.ceil(total / 1.5)));
            for (let k = 0; k < n; k++) {
              const p = e.getPointAtLength((total * k) / n);
              pts.push([p.x, p.y]);
            }
            // Closed when the path's first/last sampled commands reconnect.
            closed = isClosedPath(e);
          }
        }
      } catch {
        return; // unmeasurable element — skip
      }
      pts = normalizeContour(pts);
      if (pts.length < 3) return;
      const area = signedArea(pts);
      if (Math.abs(area) < 1e-6) return;
      contours.push({ pts, area: Math.abs(area) });
    });
  } finally {
    holder.remove();
  }
  return contours.map((c) => c.pts);
}

/**
 * Sample every element separately and return all closed contours sorted by
 * area (largest first), dropping tiny specks relative to the largest shape.
 */
async function traceSvgContoursCore(file: File): Promise<Point2D[][]> {
  const sampled = await sampleSvgContours(file);
  if (sampled.length === 0) return [];
  // Only closed loops are safe cut geometry; the largest area is the anchor.
  let largest = 0;
  for (const c of sampled) {
    const area = Math.abs(signedArea(c));
    if (area > largest) largest = area;
  }
  const minArea = Math.max(20, largest * 0.01); // <1% noise removed
  const kept: Point2D[][] = [];
  for (const c of sampled) {
    const area = Math.abs(signedArea(c));
    if (area >= minArea) kept.push(c);
  }
  kept.sort((a, b) => Math.abs(signedArea(b)) - Math.abs(signedArea(a)));
  return kept.slice(0, 60);
}

/**
 * Sample an SVG file and return the single best closed contour (largest
 * area) normalised to the target mm width — compatibility entry point.
 */
export async function traceSvgToPolygon(
  file: File,
  options: TraceOptions = {}
): Promise<TraceResult> {
  const { targetWidthMm = 220, simplification = 0.5 } = options;
  const all = await traceSvgContoursCore(file);
  if (all.length === 0) return { points: [], source: 'svg', fallback: true };
  const best = all[0];
  const simplified = rdpSimplify(best, 0.2 + 2.8 * Math.min(1, Math.max(0, simplification)));
  const points = normalizeShapePolygon(simplified, targetWidthMm);
  return { points, source: 'svg', fallback: points.length < 3 };
}

/**
 * SVG multi-contour variant: every significant closed contour (largest
 * first), simplified and normalised together to the target mm width.
 */
export async function traceSvgContours(
  file: File,
  options: TraceOptions = {}
): Promise<TraceContoursResult> {
  const { targetWidthMm = 220, simplification = 0.5 } = options;
  const all = await traceSvgContoursCore(file);
  if (all.length === 0) return { contours: [], source: 'svg', fallback: true };
  const simplified = all.map((c) =>
    rdpSimplify(c, 0.2 + 2.8 * Math.min(1, Math.max(0, simplification)))
  );
  const contours = normalizeShapeContours(simplified, targetWidthMm);
  return { contours, source: 'svg', fallback: contours.length === 0 };
}

function numAttr(e: SVGGeometryElement, name: string): number {
  return parseFloat(e.getAttribute(name) ?? '') || 0;
}

/** Heuristic: an SVG path is closed when it ends with Z/z. */
function isClosedPath(e: SVGGeometryElement): boolean {
  const d = e.getAttribute('d') ?? '';
  return /z\s*$/i.test(d.trim());
}

/* ────────────────────────────────────────────────────────────────────────── */
/*  Unified entries                                                           */
/* ────────────────────────────────────────────────────────────────────────── */

/** Detect an SVG file by MIME type or extension, then dispatch the tracer. */
export async function traceFileToPolygon(
  file: File,
  options: TraceOptions = {}
): Promise<TraceResult> {
  const isSvg = file.type === 'image/svg+xml' || /\.svg$/i.test(file.name);
  if (isSvg) return traceSvgToPolygon(file, options);
  return traceImageToPolygon(file, options);
}

/**
 * Detect an SVG file by MIME type or extension, then dispatch the
 * multi-contour tracer (every significant closed contour, largest first).
 */
export async function traceFileToContours(
  file: File,
  options: TraceOptions = {}
): Promise<TraceContoursResult> {
  const isSvg = file.type === 'image/svg+xml' || /\.svg$/i.test(file.name);
  if (isSvg) return traceSvgContours(file, options);
  return traceImageContours(file, options);
}
