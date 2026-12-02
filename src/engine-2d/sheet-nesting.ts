/**
 * Sheet Nesting — MaxRects packing (Best-Area-Fit / Best-Short-Side-Fit).
 *
 * The workshop bed is fixed at 1200 × 800 mm. Parts are packed tightly into
 * one corner so the remaining sheet stays a large reusable offcut.
 *
 * Invariants (verified per call by scripts/verify-geometry.mjs):
 *  1. Placements are axis-aligned rectangles with 0°/90° rotation only.
 *  2. No two placement rectangles overlap; every pair is separated by at
 *     least `gap` millimetres on one axis.
 *  3. Every placement lies fully inside [margin, sheet − margin].
 *  4. A part that fits in neither orientation is reported in `dropped`.
 *  5. The result is deterministic for identical input.
 */

import type { Part2D } from './types';

/** Workshop standard bed (mm). Locked by SheetCanvas and the sheet tab. */
export const WORKSHOP_BED_W = 1200;
export const WORKSHOP_BED_H = 800;

export interface SheetPlacement {
  partId: string;
  partIndex: number;
  /** Placed min-corner on the sheet (mm). */
  x: number;
  y: number;
  /** Placed footprint after rotation (mm). */
  w: number;
  h: number;
  rotation: 0 | 90;
}

export interface PackResult {
  placements: SheetPlacement[];
  dropped: { partId: string; partIndex: number }[];
  /** Sum of placed part areas (mm²). */
  usedArea: number;
  /** Width of the used corner block (mm). */
  usedWidth: number;
  /** Height of the used corner block (mm). */
  usedHeight: number;
  /** usedWidth × usedHeight (mm²). */
  boundingArea: number;
  /** Placed part area ÷ full sheet area, in percent. */
  utilization: number;
}

interface FreeRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

interface RectInput {
  partId: string;
  partIndex: number;
  w: number;
  h: number;
}

const TOL = 1e-6;

function intersects(a: FreeRect, b: FreeRect): boolean {
  return !(
    a.x + a.w <= b.x + TOL ||
    b.x + b.w <= a.x + TOL ||
    a.y + a.h <= b.y + TOL ||
    b.y + b.h <= a.y + TOL
  );
}

function contains(outer: FreeRect, inner: FreeRect): boolean {
  return (
    inner.x >= outer.x - TOL &&
    inner.y >= outer.y - TOL &&
    inner.x + inner.w <= outer.x + outer.w + TOL &&
    inner.y + inner.h <= outer.y + outer.h + TOL
  );
}

/** Split every free rectangle that the placed rectangle crosses. */
function splitFreeRects(free: FreeRect[], placed: FreeRect): FreeRect[] {
  const next: FreeRect[] = [];
  for (const rect of free) {
    if (!intersects(rect, placed)) {
      next.push(rect);
      continue;
    }
    // Left slice
    if (placed.x > rect.x + TOL) {
      next.push({ x: rect.x, y: rect.y, w: placed.x - rect.x, h: rect.h });
    }
    // Right slice
    const rightX = placed.x + placed.w;
    if (rightX < rect.x + rect.w - TOL) {
      next.push({ x: rightX, y: rect.y, w: rect.x + rect.w - rightX, h: rect.h });
    }
    // Top slice (in sheet coordinates Y grows downward)
    if (placed.y > rect.y + TOL) {
      next.push({ x: rect.x, y: rect.y, w: rect.w, h: placed.y - rect.y });
    }
    // Bottom slice
    const bottomY = placed.y + placed.h;
    if (bottomY < rect.y + rect.h - TOL) {
      next.push({ x: rect.x, y: bottomY, w: rect.w, h: rect.y + rect.h - bottomY });
    }
  }

  // Prune rectangles fully contained in another free rectangle.
  const pruned: FreeRect[] = [];
  for (let i = 0; i < next.length; i++) {
    let redundant = false;
    for (let j = 0; j < next.length; j++) {
      if (i === j) continue;
      if (contains(next[j], next[i])) {
        // Keep the larger one; on exact duplicates keep the lower index.
        const same =
          Math.abs(next[j].w - next[i].w) < TOL && Math.abs(next[j].h - next[i].h) < TOL;
        if (!same || j < i) {
          redundant = true;
          break;
        }
      }
    }
    if (!redundant) pruned.push(next[i]);
  }
  return pruned;
}

type ScoreMode = 'baf' | 'bssf';

/**
 * One MaxRects pass over a fixed insertion order.
 *
 * Parts are inflated by `gap` on their right/bottom edge and packed into a bin
 * inflated by `gap`; that is exactly equivalent to requiring `gap` millimetres
 * between any two part edges, and keeps the outer parts flush with the margin.
 */
function packOnce(
  order: RectInput[],
  binW: number,
  binH: number,
  gap: number,
  mode: ScoreMode
): { placements: SheetPlacement[]; dropped: { partId: string; partIndex: number }[] } {
  const placements: SheetPlacement[] = [];
  const dropped: { partId: string; partIndex: number }[] = [];
  let free: FreeRect[] = [{ x: 0, y: 0, w: binW, h: binH }];

  for (const rect of order) {
    const candidates: { rotation: 0 | 90; w: number; h: number }[] = [
      { rotation: 0, w: rect.w, h: rect.h },
    ];
    if (Math.abs(rect.w - rect.h) > TOL) {
      candidates.push({ rotation: 90, w: rect.h, h: rect.w });
    }

    let best: {
      rotation: 0 | 90;
      w: number;
      h: number;
      x: number;
      y: number;
      score: number;
      secondary: number;
    } | null = null;

    for (const candidate of candidates) {
      const rw = candidate.w + gap;
      const rh = candidate.h + gap;
      for (const fr of free) {
        if (rw > fr.w + TOL || rh > fr.h + TOL) continue;
        const leftoverW = fr.w - rw;
        const leftoverH = fr.h - rh;
        // BAF: smallest remaining area; BSSF: shortest leftover side.
        // Both use the opposite metric as a secondary tie-break, then the
        // top-left corner, so the block stays anchored in one corner.
        const score =
          mode === 'baf'
            ? fr.w * fr.h - rw * rh
            : Math.min(leftoverW, leftoverH);
        const secondary =
          mode === 'baf'
            ? Math.min(leftoverW, leftoverH)
            : fr.w * fr.h - rw * rh;
        const anchored = fr.y * 1e-6 + fr.x * 1e-9;
        if (
          !best ||
          score + anchored < best.score + best.secondary * 1e-9 ||
          (Math.abs(score + anchored - (best.score + best.secondary * 1e-9)) < 1e-9 &&
            fr.y < best.y - TOL)
        ) {
          best = {
            rotation: candidate.rotation,
            w: candidate.w,
            h: candidate.h,
            x: fr.x,
            y: fr.y,
            score,
            secondary,
          };
        }
      }
    }

    if (!best) {
      dropped.push({ partId: rect.partId, partIndex: rect.partIndex });
      continue;
    }

    const placedRect: FreeRect = { x: best.x, y: best.y, w: best.w + gap, h: best.h + gap };
    free = splitFreeRects(free, placedRect);
    placements.push({
      partId: rect.partId,
      partIndex: rect.partIndex,
      x: best.x,
      y: best.y,
      w: best.w,
      h: best.h,
      rotation: best.rotation,
    });
  }

  return { placements, dropped };
}

function sortedOrders(rects: RectInput[]): RectInput[][] {
  const byMaxSide = [...rects].sort(
    (a, b) =>
      Math.max(b.w, b.h) - Math.max(a.w, a.h) ||
      b.w * b.h - a.w * a.h ||
      a.partIndex - b.partIndex
  );
  const byArea = [...rects].sort(
    (a, b) => b.w * b.h - a.w * a.h || Math.max(b.w, b.h) - Math.max(a.w, a.h) || a.partIndex - b.partIndex
  );
  const byHeight = [...rects].sort(
    (a, b) =>
      Math.max(b.w, b.h) - Math.max(a.w, a.h) ||
      b.w - a.w ||
      a.partIndex - b.partIndex
  );
  return [byMaxSide, byArea, byHeight];
}

export function packSheet(
  parts: Part2D[],
  sheetW: number = WORKSHOP_BED_W,
  sheetH: number = WORKSHOP_BED_H,
  margin: number = 10,
  gap: number = 5
): PackResult {
  const safeMargin = Math.max(0, margin);
  const safeGap = Math.max(0, gap);
  const usableW = sheetW - 2 * safeMargin;
  const usableH = sheetH - 2 * safeMargin;

  if (parts.length === 0 || usableW <= 0 || usableH <= 0) {
    return {
      placements: [],
      dropped: parts.map((p, i) => ({ partId: p.id, partIndex: i })),
      usedArea: 0,
      usedWidth: 0,
      usedHeight: 0,
      boundingArea: 0,
      utilization: 0,
    };
  }

  const rects: RectInput[] = parts.map((p, i) => ({
    partId: p.id,
    partIndex: i,
    w: p.bounds.width,
    h: p.bounds.height,
  }));

  const binW = usableW + safeGap;
  const binH = usableH + safeGap;

  // Try every heuristic/order and keep the packing whose used corner block is
  // smallest (that leaves the largest reusable offcut).
  let best: { placements: SheetPlacement[]; dropped: { partId: string; partIndex: number }[] } | null =
    null;
  let bestArea = Infinity;
  let bestHeight = Infinity;

  for (const order of sortedOrders(rects)) {
    for (const mode of ['baf', 'bssf'] as const) {
      const result = packOnce(order, binW, binH, safeGap, mode);
      let usedW = 0;
      let usedH = 0;
      for (const pl of result.placements) {
        usedW = Math.max(usedW, pl.x + pl.w);
        usedH = Math.max(usedH, pl.y + pl.h);
      }
      const area = usedW * usedH;
      if (
        !best ||
        result.dropped.length < best.dropped.length ||
        (result.dropped.length === best.dropped.length &&
          (area < bestArea - TOL || (Math.abs(area - bestArea) < TOL && usedH < bestHeight - TOL)))
      ) {
        best = result;
        bestArea = area;
        bestHeight = usedH;
      }
    }
  }

  const placements = (best?.placements ?? []).map((pl) => ({
    ...pl,
    x: pl.x + safeMargin,
    y: pl.y + safeMargin,
  }));
  const dropped = best?.dropped ?? parts.map((p, i) => ({ partId: p.id, partIndex: i }));

  let usedWidth = 0;
  let usedHeight = 0;
  let usedArea = 0;
  for (const pl of placements) {
    usedWidth = Math.max(usedWidth, pl.x + pl.w - safeMargin);
    usedHeight = Math.max(usedHeight, pl.y + pl.h - safeMargin);
    usedArea += pl.w * pl.h;
  }

  const sheetArea = sheetW * sheetH;
  return {
    placements,
    dropped,
    usedArea,
    usedWidth,
    usedHeight,
    boundingArea: usedWidth * usedHeight,
    utilization: sheetArea > 0 ? (usedArea / sheetArea) * 100 : 0,
  };
}
