/**
 * Elnagar Print Laser Studio - Variant Generator Kit
 *
 * Shared primitives for the Task 4 box variants. Everything is built on the
 * verified Task 2/3 core (1 µm Clipper2 grid, CCW outer / CW hole contours,
 * centre-based assembly transforms) — no new boolean maths is invented here:
 * the helpers only re-shape rectangles, arcs and circles into contours that
 * the proven solver conventions already consume.
 */

import type { Contour2D, Part2D, Point2D } from './types';
import {
  boundsOf,
  canonicalOuter,
  cleanPolygon,
  fromPath,
  subtractPolygon,
  toPath,
  unionPolygons
} from './joint-solver';

/** Flatten a circular arc (degrees, CCW from a0 to a1) into a polyline. */
export function arcPoints(
  cx: number,
  cy: number,
  r: number,
  a0Deg: number,
  a1Deg: number,
  segments = 24
): Point2D[] {
  const pts: Point2D[] = [];
  const n = Math.max(2, Math.round(Math.abs(a1Deg - a0Deg) / 180 * segments) + 2);
  for (let i = 0; i <= n; i++) {
    const a = ((a0Deg + ((a1Deg - a0Deg) * i) / n) * Math.PI) / 180;
    pts.push([cx + r * Math.cos(a), cy + r * Math.sin(a)]);
  }
  return pts;
}

/** Full circle as a closed CCW polygon (outer) — reverse + holeContour for holes. */
export function circlePoints(cx: number, cy: number, r: number, segments = 40): Point2D[] {
  return arcPoints(cx, cy, r, 0, 360, segments).slice(0, -1);
}

/** Axis-aligned rounded rectangle, CCW, corner radius r (0 → plain rectangle). */
export function roundedRectPoints(
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
  segments = 16
): Point2D[] {
  const rr = Math.max(0, Math.min(r, w / 2 - 1e-6, h / 2 - 1e-6));
  if (rr <= 1e-9) {
    return [
      [x, y],
      [x + w, y],
      [x + w, y + h],
      [x, y + h]
    ];
  }
  const pts: Point2D[] = [
    ...arcPoints(x + w - rr, y + rr, rr, -90, 0, segments),      // bottom-right
    ...arcPoints(x + w - rr, y + h - rr, rr, 0, 90, segments),   // top-right
    ...arcPoints(x + rr, y + h - rr, rr, 90, 180, segments),     // top-left
    ...arcPoints(x + rr, y + rr, rr, 180, 270, segments)         // bottom-left
  ];
  return cleanPolygon(pts);
}

/** Subject polygon minus raw point-array cuts → single CCW outer polygon. */
export function subtractPolys(subject: Point2D[], cuts: Point2D[][]): Point2D[] {
  return subtractPolygon(subject, cuts.map(toPath));
}

/**
 * Assemble a Part2D: outer contours are canonicalised CCW, bounds are derived
 * from every contour (outer + holes).
 */
export function makePart(
  id: string,
  name: string,
  nameAr: string,
  thickness: number,
  outers: Point2D[][],
  holes: Contour2D[],
  assembly: Part2D['assemblyTransform'],
  extrudeDepth?: number
): Part2D {
  const contours: Contour2D[] = [];
  for (const raw of outers) {
    contours.push({
      id: `${id}-outer${contours.length > 0 ? `-${contours.length}` : ''}`,
      points: canonicalOuter(raw),
      isHole: false,
      closed: true,
      layer: 'cut'
    });
  }
  for (const hole of holes) contours.push(hole);
  const all = contours.flatMap((c) => c.points);
  return {
    id,
    name,
    nameAr,
    materialThickness: thickness,
    contours,
    bounds: boundsOf(all),
    assemblyTransform: assembly,
    ...(extrudeDepth !== undefined ? { extrudeDepth } : {})
  };
}

/** Union of rectangles/arcs on the 1 µm grid → single CCW outer polygon. */
export function unionRects(rects: Point2D[][]): Point2D[] {
  return unionPolygons(rects.map(toPath));
}

/** Subject polygon minus cut polygons → single CCW outer polygon. */
export function subtractRects(subject: Point2D[], cuts: Point2D[][]): Point2D[] {
  return subtractPolygon(subject, cuts.map(toPath));
}

/** Centred rectangular hole contour (clockwise) at world/local (cx, cy). */
export function rectHole(
  id: string,
  cx: number,
  cy: number,
  w: number,
  h: number
): Contour2D {
  const pts: Point2D[] = [
    [cx - w / 2, cy - h / 2],
    [cx - w / 2, cy + h / 2],
    [cx + w / 2, cy + h / 2],
    [cx + w / 2, cy - h / 2]
  ];
  return {
    id,
    points: pts.reverse(),
    isHole: true,
    closed: true,
    layer: 'cut'
  };
}

/** Centred circular hole contour (clockwise). */
export function circleHole(id: string, cx: number, cy: number, r: number, segments = 40): Contour2D {
  return {
    id,
    points: [...circlePoints(cx, cy, r, segments)].reverse(),
    isHole: true,
    closed: true,
    layer: 'cut'
  };
}

/**
 * Sutherland–Hodgman clip of a polygon to the x-band [x0, x1].
 * Used to slice living-hinge strips into bend facets (3D viewer + verifier).
 */
export function clipPolygonToXBand(poly: Point2D[], x0: number, x1: number): Point2D[] {
  const clipSide = (pts: Point2D[], keep: (x: number) => boolean, intersect: (a: Point2D, b: Point2D) => Point2D): Point2D[] => {
    const out: Point2D[] = [];
    for (let i = 0; i < pts.length; i++) {
      const a = pts[i];
      const b = pts[(i + 1) % pts.length];
      const ka = keep(a[0]);
      const kb = keep(b[0]);
      if (ka) out.push(a);
      if (ka !== kb) out.push(intersect(a, b));
    }
    return out;
  };
  const lerpX = (xa: number, ya: number, xb: number, yb: number, x: number): Point2D => {
    const f = (x - xa) / (xb - xa);
    return [x, ya + (yb - ya) * f];
  };
  let pts = cleanPolygon(poly);
  if (pts.length < 3) return [];
  pts = clipSide(pts, (x) => x >= x0 - 1e-9, (a, b) => lerpX(a[0], a[1], b[0], b[1], x0));
  if (pts.length < 3) return [];
  pts = clipSide(pts, (x) => x <= x1 + 1e-9, (a, b) => lerpX(a[0], a[1], b[0], b[1], x1));
  return pts.length >= 3 ? pts : [];
}

/** Re-export for generators that need the raw grid converters. */
export { fromPath, toPath, unionPolygons, subtractPolygon, canonicalOuter, cleanPolygon, boundsOf };
