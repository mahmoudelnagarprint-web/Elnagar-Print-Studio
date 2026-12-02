/**
 * Elnagar Print Laser Studio — Shape2Box Native Generator
 * ========================================================
 * Turns ANY closed silhouette (traced raster image, imported SVG path, or a
 * library preset) into a laser-cuttable box in strict 1:1 zero-kerf CAD mode:
 *
 *   • kerf = 0, clearance = 0 (enforced by the studio; nothing here offsets
 *     geometry) — every exported DXF/SVG contour is exact nominal geometry.
 *   • default material thickness = 2.6 mm.
 *   • tab width == slot width and tab/slot DEPTH == thickness EXACTLY
 *     (|tab − slot| = 0.000 mm, depth = 2.600 mm).
 *   • every part is a set of CLOSED contours (outer CCW, holes CW) — 0 open
 *     vertices, 0 duplicate lines (Clipper2 booleans on the 1 µm grid).
 *
 * THREE construction modes
 * ------------------------
 *  1. `flat` — Ideal wall distribution: the silhouette is inset by
 *     `wallInset = thickness + 0.5` with a miter offset (convex AND concave
 *     vertices, e.g. the Candy Box waist), so the ENTIRE wall band sits
 *     strictly INSIDE the outer silhouette. Each inset edge becomes one
 *     rectangular wall panel (width = inset edge length, height = H) with
 *     symmetric top & bottom tabs. The base and the hollow top frame carry
 *     matching CLOSED mortise slots (exact tabWidth × thickness) centred on
 *     the inset edges — a point-in-polygon assert guarantees every slot corner
 *     lies strictly inside the outer silhouette, so tabs and slots can never
 *     protrude past the outer perimeter (Heart cleft/tip, star points…).
 *     Concave corners retreat both adjacent walls by (t/2)/|tan(θ/2)| — the
 *     smallest trim that removes the corner overlap rhombus, so panels never
 *     collide or overlap when assembled.
 *
 *  2. `hinge` — Living-hinge strip(s) following the inset wall centreline.
 *     The perimeter is split into 1 or 2 strips (max `bedLimit` = 1160 mm so
 *     they always fit the 1200×800 bed); the split uses a complementary
 *     finger seam. Tabs are distributed evenly along both long edges at the
 *     matching arc-length positions of the base/frame slots; staggered
 *     internal living-hinge slits make the strip flexible.
 *
 *  3. `stacked` — 1 solid base + round(H/t) identical hollow rings (annulus
 *     between the silhouette and its inward offset by `rimWidth`), optional
 *     solid lid + inner lid retainer. No side walls or bending.
 *
 * Assembly stack (world Y up): base [0..t] · walls [t..H] with bottom tabs
 * [0..t] and top tabs [H..H+t] · top frame [H..H+t] · retainer inside the rim
 * opening · lid on top. Part IDs deliberately avoid the `panel-*` namespace
 * so the 3D viewer uses these exact assemblyTransform values.
 */

import { inflatePathsD, JoinType, EndType, areaD } from 'clipper2-ts';
import type { Point2D, Part2D, Contour2D, JointRecord, JoineryConfig } from '../types';
import { makePart, unionRects, subtractRects } from '../variant-kit';
import {
  canonicalOuter,
  cleanPolygon,
  boundsOf,
  signedArea,
} from '../joint-solver';
// SmartJoineryEngine — the ONE authoritative tab distribution / telemetry brain.
// Only `planEdgeIntervals` decides INTERVAL placement here; every contour below
// is still built by this generator's own validated geometry primitives.
import {
  attachJointRecords,
  buildPairedTabAndMortise,
  DEFAULT_JOINERY_CONFIG,
  JOINERY_KEEP_OUT_PADDING_MM,
  keepOutIntersects,
  normalizeJoineryConfig,
  planEdgeIntervals,
} from '../joinery-engine';

export type Shape2BoxMode = 'flat' | 'hinge' | 'stacked';

export interface Shape2BoxOptions {
  /** Raw silhouette polygon (any scale/origin; normalised internally). */
  points: Point2D[];
  mode?: Shape2BoxMode;
  /** Overall silhouette width in mm (default 220). */
  width?: number;
  /** Wall height in mm (default 55). */
  height?: number;
  /** Material thickness in mm (default 2.6). */
  thickness?: number;
  /** Hollow top-frame rim width in mm (default 12). */
  rimWidth?: number;
  /** Include the solid lid + retainer (default true). */
  hasLid?: boolean;
  /** Micro-edge merge threshold in mm (default 5). */
  minEdge?: number;
  /** Max single strip length in mm for hinge mode (default 1160). */
  bedLimit?: number;
  /** Global finger/tab width in mm (default 10). 0 → auto. */
  tabWidth?: number;
  /** Manual finger count per edge (0 → derive the count from `tabWidth`). */
  fingerCount?: number;
  /** Max silhouette sides after simplification (4..64, default 16). */
  maxSides?: number;
  /** Living-hinge slit pitch in mm (1.5..6, default 3.0). */
  hingePitch?: number;
  /**
   * Live studio-wide SmartJoineryEngine configuration
   * (`src/engine-2d/joinery-engine.ts`). When supplied it fully drives tab
   * distribution — distribution mode, tab width / finger count, corner margin,
   * gap ratio and minimum tab width — for BOTH construction modes that emit
   * tabs, and every paired tab↔through-slot is registered as a `JointRecord`.
   * When absent the historical Shape2Box distribution runs byte-identically.
   *
   * The `thickness` field only annotates the records: the cut material
   * thickness always stays `opts.thickness` (pinned by the 1:1 shape gate), so
   * tab / slot depth are recorded as the real emitted `thickness`.
   */
  joinery?: Partial<JoineryConfig>;
}

const EPS = 1e-9;

/**
 * Wall-centreline inset (mm): `thickness + 0.5` safety margin. The inset puts
 * the whole wall band (t wide, centred on the centreline) strictly inside the
 * outer silhouette, so closed mortise slots never protrude past the outer
 * perimeter even at sharp/concave corners (Heart cleft, star points).
 */
const WALL_INSET_SAFETY = 0.5;

/** Tab width bounds (mm) — the verify gate rejects tabs outside [2, 30). */
const TAB_MIN = 2.5;
const TAB_MAX = 28;

/* ────────────────────────────────────────────────────────────────────────── */
/*  Geometry primitives                                                       */
/* ────────────────────────────────────────────────────────────────────────── */

/**
 * Inward (negative delta) Clipper2 miter offset on the 1 µm grid — handles
 * convex and concave vertices identically. Returns the largest resulting
 * contour, or [] when the offset collapses.
 */
function offsetPolygon(points: readonly Point2D[], delta: number, miterLimit = 2.5): Point2D[] {
  if (points.length < 3) return [];
  const pathD = points.map(([x, y]) => ({ x, y }));
  let result: { x: number; y: number }[][];
  try {
    result = inflatePathsD([pathD], delta, JoinType.Miter, EndType.Polygon, miterLimit, 6);
  } catch {
    return [];
  }
  if (!result || result.length === 0) return [];
  let best = result[0];
  for (let i = 1; i < result.length; i++) {
    if (Math.abs(areaD(result[i])) > Math.abs(areaD(best))) best = result[i];
  }
  if (best.length < 3) return [];
  const pts = best.map((p) => [p.x, p.y] as Point2D);
  return canonicalOuter(pts);
}

function dist(a: Point2D, b: Point2D): number {
  return Math.hypot(b[0] - a[0], b[1] - a[1]);
}

/** Perpendicular distance of `p` from the (possibly degenerate) segment ab. */
function pointSegmentDistance(p: Point2D, a: Point2D, b: Point2D): number {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const len2 = dx * dx + dy * dy;
  if (len2 < EPS) return dist(p, a);
  let f = ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / len2;
  f = Math.max(0, Math.min(1, f));
  return Math.hypot(p[0] - (a[0] + dx * f), p[1] - (a[1] + dy * f));
}

/** Shortest distance from `p` to the closed polygon boundary. */
function distPointToPolygonBoundary(p: Point2D, poly: readonly Point2D[]): number {
  let best = Infinity;
  for (let i = 0; i < poly.length; i++) {
    const d = pointSegmentDistance(p, poly[i], poly[(i + 1) % poly.length]);
    if (d < best) best = d;
  }
  return best;
}

/** Even-odd point-in-polygon test (boundary tolerance handled by callers). */
function pointInPolygon(p: Point2D, poly: readonly Point2D[]): boolean {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, yi] = poly[i];
    const [xj, yj] = poly[j];
    const intersects = yi > p[1] !== yj > p[1] && p[0] < ((xj - xi) * (p[1] - yi)) / (yj - yi) + xi;
    if (intersects) inside = !inside;
  }
  return inside;
}

/** True when `p` is strictly inside `poly` by at least `margin` mm. */
function strictlyInside(p: Point2D, poly: readonly Point2D[], margin = 0.05): boolean {
  return pointInPolygon(p, poly) && distPointToPolygonBoundary(p, poly) > margin;
}

/* ── Closed-ring Douglas–Peucker vertex reduction (max-sides control) ─────── */

/** Classic RDP on an OPEN polyline (first/last always kept). */
function rdpOpen(pts: readonly Point2D[], eps: number): Point2D[] {
  const n = pts.length;
  if (n < 3) return pts.slice();
  const keep = new Uint8Array(n);
  keep[0] = 1;
  keep[n - 1] = 1;
  const stack: Array<[number, number]> = [[0, n - 1]];
  while (stack.length > 0) {
    const [i0, i1] = stack.pop() as [number, number];
    let maxD = -1;
    let idx = -1;
    for (let i = i0 + 1; i < i1; i++) {
      const d = pointSegmentDistance(pts[i], pts[i0], pts[i1]);
      if (d > maxD) {
        maxD = d;
        idx = i;
      }
    }
    if (idx > 0 && maxD > eps) {
      keep[idx] = 1;
      stack.push([i0, idx], [idx, i1]);
    }
  }
  return pts.filter((_, i) => keep[i] === 1);
}

/**
 * Reduce a CLOSED ring to at most `maxSides` vertices with a Douglas–Peucker
 * sweep: the ring is split at its farthest vertex pair, both halves are
 * simplified with a binary-searched tolerance, and the largest tolerance that
 * still respects the side budget wins. Sharp features (Heart cleft, star
 * points) survive because their deviations dominate the tolerance.
 */
function reduceClosedPolygon(poly: readonly Point2D[], maxSides: number): Point2D[] {
  const n = poly.length;
  if (n <= Math.max(3, maxSides)) return poly.slice();
  // Anchor pair: vertex 0 and the vertex farthest from it.
  let far = 1;
  let bestD = -1;
  for (let i = 1; i < n; i++) {
    const d = dist(poly[0], poly[i]);
    if (d > bestD) {
      bestD = d;
      far = i;
    }
  }
  const chainA = poly.slice(0, far + 1);
  const chainB = [...poly.slice(far), poly[0]];
  const join = (a: Point2D[], b: Point2D[]): Point2D[] => [
    ...a.slice(0, -1),
    ...b.slice(0, -1),
  ];
  let lo = 0;
  let hi = Math.max(0.01, bestD);
  let best: Point2D[] | null = null;
  for (let iter = 0; iter < 26; iter++) {
    const eps = (lo + hi) / 2;
    const merged = join(rdpOpen(chainA, eps), rdpOpen(chainB, eps));
    if (merged.length > maxSides) {
      lo = eps;
    } else if (merged.length < 3) {
      // Collapsed past the ring minimum — pull the tolerance back down.
      hi = eps;
    } else {
      hi = eps;
      // Keep the accepted result with the MOST sides (the first eps that
      // satisfies the budget) — never undershoot below it.
      if (!best || merged.length > best.length) best = merged;
    }
  }
  if (best) return best;
  // Extreme fallback: uniform decimation (still ≤ maxSides, ≥ 3 vertices).
  const stride = Math.max(2, Math.ceil(n / Math.max(3, maxSides)));
  return poly.filter((_, i) => i % stride === 0);
}

/**
 * Scale the silhouette to the exact overall width, centre it on (0,0), merge
 * micro-edges below `minEdge`, reduce the vertex count to `maxSides`
 * (Douglas–Peucker on the closed ring), and force an even vertex count when
 * the ring is large enough to survive it.
 */
function prepareSilhouette(
  raw: readonly Point2D[],
  targetWidth: number,
  minEdge: number,
  maxSides = 16
): Point2D[] {
  let poly = cleanPolygon(raw);
  if (poly.length < 3) throw new Error('Shape2Box: the shape needs at least 3 points.');
  if (signedArea(poly) < 0) poly.reverse();

  const b = boundsOf(poly);
  if (!(b.width > EPS) || !(b.height > EPS)) {
    throw new Error('Shape2Box: the shape is degenerate (zero width or height).');
  }
  const s = targetWidth / b.width;
  const cx = (b.minX + b.maxX) / 2;
  const cy = (b.minY + b.maxY) / 2;
  poly = poly.map(([x, y]) => [(x - cx) * s, (y - cy) * s] as Point2D);

  // Collapse micro-edges (keeps tiny imported artefacts from producing
  // unusable slivers) while preserving at least 8 vertices.
  let pts = poly.slice();
  let changed = true;
  while (changed && pts.length > 8) {
    changed = false;
    for (let i = 0; i < pts.length; i++) {
      const a = pts[(i - 1 + pts.length) % pts.length];
      const c = pts[i];
      const d = pts[(i + 1) % pts.length];
      if (Math.min(dist(a, c), dist(c, d)) < minEdge) {
        pts.splice(i, 1);
        changed = true;
        break;
      }
    }
  }

  // Max-sides reduction (curved traced shapes otherwise produce ~96 walls).
  pts = reduceClosedPolygon(pts, maxSides);

  // The reduction can pull the extreme vertices inward (a candy box reduced
  // to 4 sides loses its corner extremes), shrinking the overall width.
  // Re-fit the reduced ring to the EXACT requested overall width so the
  // exported box always matches the user's dimension at any simplification.
  const rb = boundsOf(pts);
  if (rb.width > EPS) {
    const rs = targetWidth / rb.width;
    const rcx = (rb.minX + rb.maxX) / 2;
    const rcy = (rb.minY + rb.maxY) / 2;
    pts = pts.map(([x, y]) => [(x - rcx) * rs, (y - rcy) * rs] as Point2D);
  }

  return canonicalOuter(pts);
}

/**
 * UI badge helper: how many silhouette sides (wall panels in `flat` mode) a
 * shape will produce at the given max-sides budget. 0 for invalid shapes.
 */
export function shape2boxSideCount(raw: readonly Point2D[] | null | undefined, maxSides = 16): number {
  if (!raw || raw.length < 3) return 0;
  try {
    return prepareSilhouette(raw, 220, 5, maxSides).length;
  } catch {
    return 0;
  }
}

interface WallEdge {
  /** Trimmed wall start/end on the inset wall centreline (global 2D). */
  a: Point2D;
  b: Point2D;
  mid: Point2D;
  len: number;
  /** Unit tangent a→b. */
  tan: Point2D;
  /** Unit inward normal (into the box). */
  nin: Point2D;
  /** Unit outward normal (2D). */
  out: Point2D;
  /** Corner turn at the start/end vertex (concave → retreat applied). */
  trimmedStart: number;
  trimmedEnd: number;
  /** Interior angles at the start/end vertices (radians, CCW polygon). */
  startInterior: number;
  endInterior: number;
}

/**
 * Wall edges from the miter-inset centreline. Concave corners retreat both
 * adjacent walls by (t/2)/|tan(θ/2)| so their slabs cannot overlap.
 */
function wallEdges(centerline: readonly Point2D[], halfT: number, minLen: number): WallEdge[] {
  const n = centerline.length;
  if (n < 3) return [];
  // Corner retreat per vertex (0 for convex, > 0 for concave).
  const retreat = new Array<number>(n).fill(0);
  const interior = new Array<number>(n).fill(Math.PI);
  for (let i = 0; i < n; i++) {
    const prev = centerline[(i - 1 + n) % n];
    const cur = centerline[i];
    const next = centerline[(i + 1) % n];
    const ax = cur[0] - prev[0];
    const ay = cur[1] - prev[1];
    const bx = next[0] - cur[0];
    const by = next[1] - cur[1];
    const la = Math.hypot(ax, ay);
    const lb = Math.hypot(bx, by);
    if (la < EPS || lb < EPS) continue;
    const cross = (ax * by - ay * bx) / (la * lb);
    const dot = (ax * bx + ay * by) / (la * lb);
    // Signed left turn (+ = convex for CCW) → interior angle in (0, 2π).
    interior[i] = Math.PI - Math.atan2(cross, dot);
    // CCW polygon: right turn (cross < 0) = concave (interior > 180°).
    if (cross < -1e-6) {
      const cosTurn = Math.max(-1, Math.min(1, dot));
      const turn = Math.acos(cosTurn); // exterior turn angle
      const half = (Math.PI - turn) / 2; // half of the reflex interior angle
      const tanHalf = Math.abs(Math.tan(half));
      retreat[i] = tanHalf > 1e-6 ? halfT / tanHalf : halfT;
    }
  }

  const edges: WallEdge[] = [];
  for (let i = 0; i < n; i++) {
    const rawA = centerline[i];
    const rawB = centerline[(i + 1) % n];
    const len0 = dist(rawA, rawB);
    if (len0 < EPS) continue;
    const tan: Point2D = [(rawB[0] - rawA[0]) / len0, (rawB[1] - rawA[1]) / len0];
    const startTrim = Math.min(retreat[i], len0 * 0.3);
    const endTrim = Math.min(retreat[(i + 1) % n], len0 * 0.3);
    const a: Point2D = [rawA[0] + tan[0] * startTrim, rawA[1] + tan[1] * startTrim];
    const b: Point2D = [rawB[0] - tan[0] * endTrim, rawB[1] - tan[1] * endTrim];
    const len = dist(a, b);
    if (len < minLen) continue;
    const nin: Point2D = [-tan[1], tan[0]];
    edges.push({
      a,
      b,
      mid: [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2],
      len,
      tan,
      nin,
      out: [tan[1], -tan[0]],
      trimmedStart: startTrim,
      trimmedEnd: endTrim,
      startInterior: interior[i],
      endInterior: interior[(i + 1) % n],
    });
  }
  return edges;
}

interface TabPlan {
  count: number;
  width: number;
  /** Tab centre offsets measured along the wall from its (trimmed) start. */
  centers: number[];
  /** Engine plan status — set only when SmartJoineryEngine planned the edge. */
  status?: 'ok' | 'clamped' | 'warning';
  /** Engine plan warnings (tight edge / safety fallback), for the telemetry. */
  warnings?: string[];
}

/**
 * Physical corner shoulder for ONE edge end: the distance at which the wall
 * band is still at least one material thickness wide, so a mortise notch can
 * never sever a sharp corner (star points, spiky traced logos, …). This is the
 * historical Shape2Box safety margin and remains the FLOOR the engine plan is
 * never allowed to undercut.
 */
function legacyTabMargin(
  len: number,
  t: number,
  startInterior: number,
  endInterior: number
): number {
  const cornerMargin = (interior: number): number => {
    if (!(interior > 0.05) || interior > (150 * Math.PI) / 180) return 0;
    return (t + 0.6) / Math.tan(interior / 2);
  };
  return Math.max(
    1.5,
    t * 0.8,
    Math.min(len * 0.4, cornerMargin(startInterior)),
    Math.min(len * 0.4, cornerMargin(endInterior))
  );
}

/**
 * ENGINE EDGE CONFIG: the live studio config with this edge's physical corner
 * safety merged in, clamped to the manufacturing window the Shape2Box gate
 * enforces (tab width strictly inside (2, 30) mm).
 */
function engineEdgeConfig(engine: JoineryConfig, physicalMargin: number): JoineryConfig {
  return normalizeJoineryConfig({
    ...engine,
    tabWidth: Math.min(TAB_MAX, engine.tabWidth),
    minTabWidth: Math.max(TAB_MIN, engine.minTabWidth),
    cornerMargin: Math.max(engine.cornerMargin, physicalMargin),
  });
}

/**
 * ENGINE TAB PLAN for one edge span (mm). `planEdgeIntervals` owns the whole
 * decision (mode / width / count / margin / gap / minimum width); this adapter
 * only flattens its symmetric intervals back into the historical
 * `{ count, width, centers }` contract so `wallPanelOutline`, `slotRect*` and
 * every downstream geometry step stay untouched.
 *
 * When the engine (or a physically tight edge) cannot place a cuttable tab the
 * result is `count: 0` and the caller decides the safety fallback.
 */
function planEngineTabs(
  len: number,
  t: number,
  startInterior: number,
  endInterior: number,
  engine: JoineryConfig
): TabPlan {
  const physicalMargin = legacyTabMargin(len, t, startInterior, endInterior);
  let config = engineEdgeConfig(engine, physicalMargin);
  let plan = planEdgeIntervals(len, config, [], { preserveMargin: false });

  if (plan.tabCount < 1) {
    // A configured shoulder larger than a short edge can afford must never
    // leave a wall unlocked: retry once at the physical (legacy) shoulder.
    config = normalizeJoineryConfig({
      ...config,
      cornerMargin: Math.max(3, physicalMargin),
    });
    plan = planEdgeIntervals(len, config, [], { preserveMargin: false });
  }

  const widths = plan.intervals.map((iv) => iv.end - iv.start);
  const uniform =
    widths.length > 0 && widths.every((w) => Math.abs(w - widths[0]) <= 1e-9);
  if (
    plan.tabCount >= 1 &&
    uniform &&
    widths[0] >= TAB_MIN - 1e-9 &&
    widths[0] <= TAB_MAX + 1e-9
  ) {
    return {
      count: widths.length,
      width: widths[0],
      centers: plan.intervals.map((iv) => (iv.start + iv.end) / 2),
      status: plan.status,
      ...(plan.warnings.length > 0 ? { warnings: [...plan.warnings] } : {}),
    };
  }
  return {
    count: 0,
    width: 0,
    centers: [],
    status: plan.status === 'ok' ? 'clamped' : plan.status,
    warnings: [...plan.warnings],
  };
}

/**
 * LEGACY (historical) tab planner — kept byte-identical so the no-`joinery`
 * output is unchanged:
 * 1–N symmetric tabs per edge; 0 when the edge is too short to cut safely.
 * `fingerCount > 0` fixes the count and derives equal widths; otherwise
 * `tabWidth > 0` fixes the width and derives the largest symmetric count that
 * fits; otherwise the legacy auto distribution fills the edge (max 3 tabs).
 */
function legacyPlanTabs(
  len: number,
  t: number,
  startInterior = Math.PI,
  endInterior = Math.PI,
  tabWidth?: number,
  fingerCount?: number
): TabPlan {
  // A tab may not come closer to a sharp corner than the distance at which the
  // wall band is still at least one material thickness wide — otherwise the
  // mortise notch severs the corner (star points, spiky traced logos, …).
  const margin = legacyTabMargin(len, t, startInterior, endInterior);
  const usable = len - 2 * margin;
  if (usable < TAB_MIN) {
    // Very short edge between sharp corners: still give it ONE narrow tab so
    // the wall can lock into the base/frame (never a floating spacer).
    if (usable > 2.05) {
      const w = Math.min(len * 0.5, Math.max(2.05, usable * 0.9));
      return { count: 1, width: w, centers: [len / 2] };
    }
    return { count: 0, width: 0, centers: [] };
  }

  let count: number;
  let width: number;
  if (Number.isFinite(fingerCount) && (fingerCount as number) >= 1) {
    // Manual count: derive equal widths, clamped to the narrowest cuttable tab.
    count = Math.max(1, Math.round(fingerCount as number));
    while (count > 1 && usable / (2 * count - 1) < TAB_MIN) count--;
    width = usable / (2 * count - 1);
  } else if (Number.isFinite(tabWidth) && (tabWidth as number) > 0) {
    // Manual width: largest symmetric count that fits with that exact width.
    width = Math.min(tabWidth as number, usable);
    count = Math.max(1, Math.floor((usable + width) / (2 * width)));
    if ((2 * count - 1) * width > usable + 1e-9) count = Math.max(1, count - 1);
  } else {
    count = Math.max(1, Math.min(3, Math.round(len / 70)));
    width = usable / (2 * count - 1);
    while (width > 18 && count < 3) {
      count++;
      width = usable / (2 * count - 1);
    }
    if (width < 3) {
      count = 1;
      width = Math.min(18, usable);
    }
    width = Math.min(width, 18);
  }
  if (!Number.isFinite(width) || width < TAB_MIN) return { count: 0, width: 0, centers: [] };
  width = Math.min(width, TAB_MAX);
  const used = (2 * count - 1) * width;
  const start = margin + (usable - used) / 2;
  const centers: number[] = [];
  for (let i = 0; i < count; i++) centers.push(start + width / 2 + 2 * width * i);
  return { count, width, centers };
}

/**
 * Public edge planner used by every Shape2Box edge.
 *
 * With `engine` supplied the SmartJoineryEngine decides the distribution; the
 * historical planner only survives as the physical-safety net for edges where
 * no cuttable tab fits under the configured shoulder (a wall must never float),
 * so tight-edge geometry is exactly the historically validated one.
 */
function planTabs(
  len: number,
  t: number,
  startInterior = Math.PI,
  endInterior = Math.PI,
  tabWidth?: number,
  fingerCount?: number,
  engine?: JoineryConfig
): TabPlan {
  if (!engine) {
    return legacyPlanTabs(len, t, startInterior, endInterior, tabWidth, fingerCount);
  }
  const planned = planEngineTabs(len, t, startInterior, endInterior, engine);
  if (planned.count >= 1) return planned;
  const fallback = legacyPlanTabs(len, t, startInterior, endInterior, tabWidth, fingerCount);
  return {
    ...fallback,
    status: fallback.centers.length > 0 ? 'clamped' : 'warning',
    warnings: [
      ...(planned.warnings ?? []),
      `SmartJoineryEngine left this ${len.toFixed(2)} mm wall edge without a cuttable ` +
        `${TAB_MIN} mm tab — legacy safety distribution applied`,
    ],
  };
}

/**
 * Wall panel outline: body `width × (flat − 2t)` plus protruding tabs of
 * EXACT depth t on both long edges (the flat height is the total panel
 * height, tabs included). A tab-less plan (edge far too short for any
 * cuttable tab) stays a full-height spacer so the panel height is uniform.
 */
function wallPanelOutline(width: number, flat: number, t: number, plan: TabPlan): Point2D[] {
  if (plan.centers.length === 0) {
    return canonicalOuter([
      [0, 0],
      [width, 0],
      [width, flat],
      [0, flat],
    ]);
  }
  const bodyBottom = t;
  const bodyTop = flat - t;
  const pts: Point2D[] = [];
  pts.push([0, bodyBottom]);
  for (const c of plan.centers) {
    pts.push([c - plan.width / 2, bodyBottom]);
    pts.push([c - plan.width / 2, 0]);
    pts.push([c + plan.width / 2, 0]);
    pts.push([c + plan.width / 2, bodyBottom]);
  }
  pts.push([width, bodyBottom]);
  pts.push([width, bodyTop]);
  for (const c of [...plan.centers].reverse()) {
    pts.push([c + plan.width / 2, bodyTop]);
    pts.push([c + plan.width / 2, flat]);
    pts.push([c - plan.width / 2, flat]);
    pts.push([c - plan.width / 2, bodyTop]);
  }
  pts.push([0, bodyTop]);
  return canonicalOuter(pts);
}

/**
 * Closed mortise-slot rectangle (global 2D) for one tab of one wall edge.
 * v ∈ [−t/2, +t/2] spans the EXACT wall band (depth = thickness) and the
 * rectangle stays strictly inside the outer silhouette because the centreline
 * is inset by `thickness + 0.5` — the base keeps it as a closed interior hole
 * (through-slot), so no slot can ever protrude past the outer perimeter.
 */
function slotRect(edge: WallEdge, along: number, tabWidth: number, t: number): Point2D[] {
  const px = edge.a[0] + edge.tan[0] * along;
  const py = edge.a[1] + edge.tan[1] * along;
  return slotRectAt([px, py], edge.tan, edge.nin, tabWidth, t);
}

/** Slot rectangle from an arbitrary point/tangent (curved hinge centreline). */
function slotRectAt(
  point: Point2D,
  tan: Point2D,
  nin: Point2D,
  tabWidth: number,
  t: number
): Point2D[] {
  const p = (u: number, v: number): Point2D => [
    point[0] + tan[0] * u + nin[0] * v,
    point[1] + tan[1] * u + nin[1] * v,
  ];
  return canonicalOuter([
    p(-tabWidth / 2, -t / 2),
    p(tabWidth / 2, -t / 2),
    p(tabWidth / 2, t / 2),
    p(-tabWidth / 2, t / 2),
  ]);
}

/**
 * Point-in-polygon assert: every slot corner must lie strictly inside the
 * outer silhouette (never crossing or protruding beyond the outer edge).
 */
function slotInsideSilhouette(
  rect: readonly Point2D[],
  silhouette: readonly Point2D[],
  margin = 0.05
): boolean {
  return rect.every((p) => strictlyInside(p, silhouette, margin));
}

function holeContour(id: string, points: Point2D[]): Contour2D {
  const ccw = canonicalOuter(points);
  return {
    id,
    points: [...ccw].reverse(),
    isHole: true,
    closed: true,
    layer: 'cut',
  };
}

/** Wall assembly transform: exact edge midpoint, azimuth and outward normal. */
function wallTransform(edge: WallEdge, flat: number) {
  const alpha = Math.atan2(edge.tan[1], edge.tan[0]);
  return {
    position: [edge.mid[0], flat / 2, -edge.mid[1]] as [number, number, number],
    rotation: [0, alpha, 0] as [number, number, number],
    normal: [edge.out[0], 0, -edge.out[1]] as [number, number, number],
  };
}

/** Flat (base / frame / lid / retainer) transform at a given Y centre. */
function flatTransform(yCenter: number, normalY: number) {
  return {
    position: [0, yCenter, 0] as [number, number, number],
    rotation: [-Math.PI / 2, 0, 0] as [number, number, number],
    normal: [0, normalY, 0] as [number, number, number],
  };
}

/* ────────────────────────────────────────────────────────────────────────── */
/*  Mode 1 — flat walls with tabs & slots                                     */
/* ────────────────────────────────────────────────────────────────────────── */

/** Normalised options shared by every construction mode. */
type SharedOpts = Required<
  Pick<
    Shape2BoxOptions,
    'width' | 'height' | 'thickness' | 'rimWidth' | 'hasLid' | 'tabWidth' | 'fingerCount'
  >
>;

function buildFlatMode(silhouette: Point2D[], opts: SharedOpts, engine?: JoineryConfig): Part2D[] {
  const { height: H, thickness: t, rimWidth: rim, hasLid, tabWidth, fingerCount } = opts;
  const flat = H + t; // wall panel flat height (body H − t + two tabs t)
  // Inset the centreline by thickness (+ safety) so the whole wall band AND
  // every mortise slot sit strictly inside the outer silhouette.
  const centerline = offsetPolygon(silhouette, -(t + WALL_INSET_SAFETY), 4);
  if (centerline.length < 3) {
    throw new Error('Shape2Box: the shape is too small for the material thickness.');
  }
  const edges = wallEdges(centerline, t / 2, Math.max(t, 2));
  if (edges.length < 3) {
    throw new Error('Shape2Box: not enough usable edges for flat walls.');
  }

  const parts: Part2D[] = [];

  // ── Base + Hollow top frame: silhouette + closed slot holes ─────────────
  const slotRects: Point2D[][] = [];
  const plans: TabPlan[] = [];
  edges.forEach((edge, i) => {
    const plan = planTabs(
      edge.len,
      t,
      edge.startInterior,
      edge.endInterior,
      tabWidth,
      fingerCount,
      engine
    );
    // Point-in-polygon assert per slot; drop (and keep off the wall) any tab
    // whose slot is not strictly inside the outer silhouette.
    const valid: number[] = [];
    for (const c of plan.centers) {
      const rect = slotRect(edge, c, plan.width, t);
      if (!slotInsideSilhouette(rect, silhouette)) continue;
      valid.push(c);
      slotRects.push(rect);
    }
    plans.push({ ...plan, centers: valid, count: valid.length });
  });

  const slotHoles = (prefix: string): Contour2D[] =>
    slotRects.map((rect, k) => holeContour(`${prefix}-slot-${k + 1}`, rect));

  parts.push(
    makePart(
      's2b-base',
      'Base',
      'القاعدة السفلية',
      t,
      [silhouette],
      slotHoles('s2b-base'),
      flatTransform(t / 2, -1)
    )
  );

  // ── Hollow top frame: silhouette + slots + inward rim cutout ────────────
  const rimCut = offsetPolygon(silhouette, -rim);
  if (rimCut.length < 3) {
    throw new Error('Shape2Box: the rim width is too large for this shape.');
  }
  parts.push(
    makePart(
      's2b-frame',
      'Hollow Top Frame',
      'الإطار العلوي المفرغ',
      t,
      [silhouette],
      [...slotHoles('s2b-frame'), holeContour('s2b-frame-rim', rimCut)],
      flatTransform(H + t / 2, 1)
    )
  );

  // ── Inner lid retainer: rim cutout inset a further 0.4 mm (glue fit) ────
  const retainer = offsetPolygon(silhouette, -(rim + 0.4));
  if (retainer.length >= 3 && hasLid) {
    parts.push(
      makePart(
        's2b-retainer',
        'Inner Lid Retainer',
        'قطعة تثبيت الغطاء',
        t,
        [retainer],
        [],
        flatTransform(H + t / 2, 1)
      )
    );
  }

  // ── Solid lid: full clean silhouette (engraving-ready) ──────────────────
  if (hasLid) {
    parts.push(
      makePart(
        's2b-lid',
        'Solid Lid',
        'الغطاء العلوي المصمت',
        t,
        [silhouette],
        [],
        flatTransform(H + (3 * t) / 2 + 0.01, 1)
      )
    );
  }

  // ── Side walls 1..N ─────────────────────────────────────────────────────
  edges.forEach((edge, i) => {
    const plan = plans[i];
    const outline = wallPanelOutline(edge.len, flat, t, plan);
    parts.push(
      makePart(
        `s2b-wall-${i + 1}`,
        `Wall ${i + 1}`,
        `جدار ${i + 1}`,
        t,
        [outline],
        [],
        wallTransform(edge, flat)
      )
    );
  });

  // ── SmartJoineryEngine telemetry ────────────────────────────────────────
  // ONE JointRecord per real interface: every wall bottom tab enters the base
  // through-slot and the matching wall top tab enters the hollow frame slot.
  // Records only annotate the emitted parts (`part.joints`); no contour, bound
  // or assembly transform is touched.
  attachJointRecords(parts, buildFlatJointRecords({ edges, plans, t, flat, engine }));

  return parts;
}

/* ────────────────────────────────────────────────────────────────────────── */
/*  SmartJoineryEngine telemetry — flat walls                                */
/* ────────────────────────────────────────────────────────────────────────── */

/**
 * DECORATIVE-CUTOUT SAFETY (note): Shape2Box places NO decorative pattern
 * cut-outs (there is no `islamic_geo` / `sunburst` / uploaded-art cutout step in
 * this generator), so `getJoineryKeepOutZones` has no decorative cut to protect
 * here — the only interior cuts are the joint through-slots themselves, the rim
 * opening (offset by `rimWidth` ≥ 2t + 1.5, far outside every joint) and, in
 * hinge mode, the living-hinge slits (protected with the identical padded-zone
 * geometry, see `hingeTabKeepOutZones`). Nothing can therefore sever a joint.
 */

/**
 * Record-side config: describes EXACTLY what is emitted. This generator writes
 * every through-slot at the nominal tab width (no clearance offset is applied
 * to the contours), so the recorded fit clearance is 0 and the recorded depths
 * are the real emitted material thickness. With the workshop default
 * (kerf = clearance = 0) `tabWidth === slotWidth` to 0.000 mm.
 */
function recordConfig(engine: JoineryConfig | undefined, t: number): JoineryConfig {
  return normalizeJoineryConfig({
    ...(engine ?? {}),
    thickness: t,
    clearance: 0,
  });
}

interface FlatJointInput {
  edges: WallEdge[];
  plans: TabPlan[];
  t: number;
  /** Total flat panel height (`H + t`), i.e. body + both tab depths. */
  flat: number;
  engine?: JoineryConfig;
}

/**
 * Every flat wall tab has TWO real through-slot interfaces: its bottom tab
 * enters the base slot and its top tab enters the hollow frame slot, both cut
 * from the same silhouette point. Both records come from ONE
 * `buildPairedTabAndMortise` call each, so tab width, slot width and depths can
 * never drift between the wall and either plate.
 *
 * Frames: the base/frame local frame IS the silhouette frame (`bounds` are the
 * silhouette bounds, centred on 0), so `femaleLocalCenter` is the exact world
 * seam point projected into the plates; the wall local frame has the tab width
 * along +x, hence `maleCenter = [alongEdge, t/2]` / `[alongEdge, flat − t/2]`.
 */
function buildFlatJointRecords(input: FlatJointInput): JointRecord[] {
  const { edges, plans, t, flat, engine } = input;
  const config = recordConfig(engine, t);
  const records: JointRecord[] = [];

  edges.forEach((edge, i) => {
    const plan = plans[i];
    if (!plan || plan.centers.length === 0) return;
    const wallId = `s2b-wall-${i + 1}`;
    const nominalWidth = plan.width;
    // The emitted slot is a rectangle whose width runs along the wall tangent:
    // `buildPairedTabAndMortise` reproduces it exactly with this axis angle.
    const femaleAngle = Math.atan2(edge.tan[1], edge.tan[0]);
    const status = plan.status ?? 'ok';
    const warningReason = plan.warnings?.length ? plan.warnings.join('; ') : undefined;

    plan.centers.forEach((c, k) => {
      const femaleCenter: Point2D = [
        edge.a[0] + edge.tan[0] * c,
        edge.a[1] + edge.tan[1] * c,
      ];
      const emit = (
        suffix: string,
        femalePartId: string,
        maleY: number,
        maleNormal: Point2D
      ): void => {
        records.push(
          buildPairedTabAndMortise({
            id: `s2b-j-flat-${i + 1}-${suffix}-${k + 1}`,
            type: 'finger',
            malePartId: wallId,
            femalePartId,
            config,
            maleCenter: [c, maleY],
            femaleCenter,
            maleAxis: 'x',
            femaleAxis: 'x',
            femaleAngle,
            nominalWidth,
            maleDepth: t,
            femaleDepth: t,
            maleNormal,
            ...(status !== 'ok' ? { status, ...(warningReason ? { warningReason } : {}) } : {}),
          }).record
        );
      };
      emit('b', 's2b-base', t / 2, [0, -1]);
      emit('t', 's2b-frame', flat - t / 2, [0, 1]);
    });
  });

  return records;
}

/* ────────────────────────────────────────────────────────────────────────── */
/*  Mode 2 — living-hinge strip(s)                                            */
/* ────────────────────────────────────────────────────────────────────────── */

interface ArcSample {
  point: Point2D;
  tan: Point2D;
  nin: Point2D;
  out: Point2D;
}

function polygonPerimeter(poly: readonly Point2D[]): number {
  let p = 0;
  for (let i = 0; i < poly.length; i++) p += dist(poly[i], poly[(i + 1) % poly.length]);
  return p;
}

/** Point + tangent at arc length `s` along a closed polygon. */
function samplePolygon(poly: readonly Point2D[], s: number): ArcSample {
  const n = poly.length;
  let rem = ((s % 1e9) + 1e9) % 1e9;
  const total = polygonPerimeter(poly);
  if (total <= EPS) {
    const t0: Point2D = [1, 0];
    return { point: [...poly[0]] as Point2D, tan: t0, nin: [0, 1], out: [0, -1] };
  }
  rem = ((s % total) + total) % total;
  for (let i = 0; i < n; i++) {
    const a = poly[i];
    const b = poly[(i + 1) % n];
    const len = dist(a, b);
    if (len < EPS) continue;
    if (rem <= len || i === n - 1) {
      const f = Math.min(1, Math.max(0, rem / len));
      const tan: Point2D = [(b[0] - a[0]) / len, (b[1] - a[1]) / len];
      return {
        point: [a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f],
        tan,
        nin: [-tan[1], tan[0]],
        out: [tan[1], -tan[0]],
      };
    }
    rem -= len;
  }
  const tan: Point2D = [1, 0];
  return { point: [...poly[0]] as Point2D, tan, nin: [0, 1], out: [0, -1] };
}

/**
 * Extract the centreline sub-path between arc lengths `s0..s1` as a world-XZ
 * polyline (x → world X, y → world −Z, matching the viewer's flat-panel
 * mapping). When the span covers the whole closed perimeter the first and last
 * points coincide, signalling a closed shell to the 3D viewer.
 */
function slicePolyline(poly: readonly Point2D[], s0: number, s1: number): Point2D[] {
  const total = polygonPerimeter(poly);
  if (total <= EPS || poly.length < 3) return [];
  const out: Point2D[] = [];
  const start = samplePolygon(poly, s0);
  out.push([start.point[0], -start.point[1]]);

  const n = poly.length;
  let acc = 0;
  for (let i = 0; i < n; i++) {
    const a = poly[i];
    const b = poly[(i + 1) % n];
    const len = dist(a, b);
    if (len < EPS) continue;
    const next = acc + len;
    if (next > s0 + 1e-9 && next < s1 - 1e-9) {
      out.push([b[0], -b[1]]);
    }
    acc = next;
    if (acc >= s1 - 1e-9) break;
  }

  const end = samplePolygon(poly, s1);
  const endPt: Point2D = [end.point[0], -end.point[1]];
  const last = out[out.length - 1];
  if (!last || Math.hypot(last[0] - endPt[0], last[1] - endPt[1]) > 1e-9) out.push(endPt);
  return out;
}

interface HingeSlit {
  /** Arc length along the strip (mm) — 2D local x and 3D path offset. */
  x: number;
  y0: number;
  y1: number;
}

interface HingeStrip {
  s0: number;
  s1: number;
  /** Evenly spaced tab centres measured from the strip start (mm). */
  centers: number[];
  tabWidth: number;
  outline: Point2D[];
  /** Staggered living-hinge slits (closed interior cuts). */
  slits: HingeSlit[];
  /** Slit kerf width (mm). */
  slitWidth: number;
  /** Slot rectangles for the base/frame at every tab centre. */
  slotRects: Point2D[][];
  mid: ArcSample;
}

/**
 * Padded keep-out polygons around every strip tab (bottom AND top edge) — the
 * identical zones `getJoineryKeepOutZones` derives from a registered tab
 * `maleRect` (same padding constant). The living-hinge slit placer uses them so
 * no hinge kerf cut can ever encroach on a tab lock.
 */
function hingeTabKeepOutZones(
  centers: readonly number[],
  tabWidth: number,
  t: number,
  flat: number
): Point2D[][] {
  const pad = JOINERY_KEEP_OUT_PADDING_MM;
  const zones: Point2D[][] = [];
  for (const c of centers) {
    const x0 = c - tabWidth / 2 - pad;
    const x1 = c + tabWidth / 2 + pad;
    zones.push([
      [x0, -pad],
      [x1, -pad],
      [x1, t + pad],
      [x0, t + pad],
    ]);
    zones.push([
      [x0, flat - t - pad],
      [x1, flat - t - pad],
      [x1, flat + pad],
      [x0, flat + pad],
    ]);
  }
  return zones;
}

/**
 * ENGINE ARC-LENGTH TAB PLAN for one hinge strip.
 *
 * A living-hinge strip is the UNROLLED wall band, so a straight-span plan over
 * the strip's TOTAL arc length is the exact arc-length distribution:
 * `samplePolygon(centerline, s0 + c)` maps every planned offset to the real
 * contour point / tangent / inward normal used for the base & frame slots.
 * Only `planEdgeIntervals` decides the offsets — this adapter flattens the
 * symmetric intervals back into the historical `{ count, width, centers }`.
 */
function planArcLengthTabs(
  length: number,
  engine: JoineryConfig,
  seamMargin: number,
  widthOverride?: number
): TabPlan {
  const base = engineEdgeConfig(engine, seamMargin);
  const config =
    widthOverride && widthOverride > 0
      ? normalizeJoineryConfig({ ...base, distributionMode: 'fixed_width', tabWidth: widthOverride })
      : base;
  const plan = planEdgeIntervals(length, config, [], { preserveMargin: false });
  const widths = plan.intervals.map((iv) => iv.end - iv.start);
  const uniform =
    widths.length > 0 && widths.every((w) => Math.abs(w - widths[0]) <= 1e-9);
  if (
    plan.tabCount >= 1 &&
    uniform &&
    widths[0] >= TAB_MIN - 1e-9 &&
    widths[0] <= TAB_MAX + 1e-9
  ) {
    return {
      count: widths.length,
      width: widths[0],
      centers: plan.intervals.map((iv) => (iv.start + iv.end) / 2),
      status: plan.status,
      ...(plan.warnings.length > 0 ? { warnings: [...plan.warnings] } : {}),
    };
  }
  return {
    count: 0,
    width: 0,
    centers: [],
    status: plan.status === 'ok' ? 'clamped' : plan.status,
    warnings: [...plan.warnings],
  };
}

/**
 * Staggered interlocking living-hinge kerf pattern: alternating vertical slits
 * across the strip height that leave uncut bridges at the top/bottom edges and
 * overlap in the middle, so the strip stays one connected piece while flexing.
 *
 * `keepOutRects` (engine path only) are the padded tab zones: a slit that
 * intersects one would sever the tab lock, so it is never emitted.
 */
function buildHingeSlits(
  stripLen: number,
  flat: number,
  t: number,
  pitch: number,
  slitWidth: number,
  centers: number[],
  tabWidth: number,
  keepOutRects: readonly Point2D[][] = []
): HingeSlit[] {
  const slits: HingeSlit[] = [];
  const bridge = Math.min(1.2, Math.max(0.6, t * 0.45));
  const yMin = t + bridge;
  const yMax = flat - t - bridge;
  if (yMax - yMin < 4) return slits;
  const span = (yMax - yMin) * 0.62;
  const step = Math.max(slitWidth + 0.8, pitch);
  let index = 0;
  for (let x = 6; x < stripLen - 6; x += step, index++) {
    // Never place a slit inside a tab (the tab locks into the base/frame).
    if (centers.some((c) => Math.abs(c - x) < tabWidth / 2 + 1.0)) continue;
    const topAnchored = index % 2 === 1;
    const y0 = topAnchored ? yMax - span : yMin;
    const y1 = topAnchored ? yMax : yMin + span;
    // Decorative / hinge cutout safety: never sever a registered joint zone.
    if (keepOutRects.length > 0) {
      const conflict = keepOutIntersects(keepOutRects, {
        minX: x - slitWidth / 2,
        maxX: x + slitWidth / 2,
        minY: y0,
        maxY: y1,
      });
      if (conflict) continue;
    }
    slits.push({ x, y0, y1 });
  }
  return slits;
}

function buildHingeStrips(
  centerline: Point2D[],
  silhouette: Point2D[],
  flat: number,
  t: number,
  bedLimit: number,
  tabWidthReq: number,
  fingerCount: number,
  hingePitch: number,
  engine?: JoineryConfig
): HingeStrip[] {
  const perimeter = polygonPerimeter(centerline);
  if (!(perimeter > 10)) throw new Error('Shape2Box: perimeter too small for a hinge wall.');
  const count = Math.max(1, Math.min(8, Math.ceil(perimeter / bedLimit)));
  const span = perimeter / count;
  const slitWidth = 0.35;
  const pitch = Math.max(1.5, Math.min(6, hingePitch));
  const strips: HingeStrip[] = [];

  for (let k = 0; k < count; k++) {
    const s0 = k * span;
    const s1 = k === count - 1 ? perimeter : (k + 1) * span;
    const Ls = s1 - s0;
    const margin = Math.max(2, t, 7); // keep tabs clear of the finger seam ends
    const usable = Ls - 2 * margin;
    // SmartJoineryEngine arc-length plan: the strip is the UNROLLED wall band,
    // so planning the straight span `Ls` IS the arc-length distribution. With
    // no `joinery` the historical distribution below is untouched.
    const enginePlan = engine ? planArcLengthTabs(Ls, engine, margin) : null;
    const engineCenters: number[] | null =
      enginePlan && enginePlan.count >= 1 && enginePlan.width >= TAB_MIN
        ? enginePlan.centers
        : null;
    let nT: number;
    let tabWidth: number;
    if (enginePlan && engineCenters) {
      nT = enginePlan.count;
      tabWidth = enginePlan.width;
    } else if (Number.isFinite(fingerCount) && fingerCount >= 1) {
      nT = Math.max(1, Math.min(60, Math.round(fingerCount)));
      while (nT > 1 && usable / (2 * nT - 1) < TAB_MIN) nT--;
      tabWidth = usable / (2 * nT - 1);
    } else if (Number.isFinite(tabWidthReq) && tabWidthReq > 0) {
      tabWidth = Math.min(tabWidthReq, usable);
      nT = Math.max(1, Math.min(60, Math.floor((usable + tabWidth) / (2 * tabWidth))));
      if ((2 * nT - 1) * tabWidth > usable + 1e-9) nT = Math.max(1, nT - 1);
    } else {
      nT = Math.max(2, Math.min(18, Math.round(Ls / 80)));
      tabWidth = usable / (2 * nT - 1);
      if (tabWidth < 3) {
        nT = 1;
        tabWidth = Math.min(18, Math.max(3, usable));
      }
    }
    tabWidth = Math.min(tabWidth, TAB_MAX);
    if (!(tabWidth >= TAB_MIN)) throw new Error('Shape2Box: hinge strip too small for tabs.');
    // Mortise slots at every tab centre - closed, strictly inside silhouette.
    // A centre whose slot would protrude past the outer silhouette (sharp
    // simplified corners, narrow re-entrants) is nudged along the strip to
    // the nearest arc position that fits; when no centre of the full width
    // fits, the width is shrunk (never below TAB_MIN) and the even
    // distribution retried, so the base and top frame always receive real,
    // fully-contained mortise slots that exactly match the strip tabs.
    const slotFits = (c: number, w: number): boolean => {
      const sample = samplePolygon(centerline, s0 + c);
      const rect = slotRectAt(sample.point, sample.tan, sample.nin, w, t);
      return slotInsideSilhouette(rect, silhouette);
    };
    const evenCenters = (n: number, w: number): number[] => {
      const used = (2 * n - 1) * w;
      const start = margin + (usable - used) / 2;
      const cs: number[] = [];
      for (let i = 0; i < n; i++) cs.push(start + w / 2 + 2 * w * i);
      return cs;
    };
    // Candidate arc offsets: the engine plan on attempt 0, then an engine
    // re-plan at the shrunk width (fixed_width) when no slot of the full width
    // fits. The legacy fallback keeps the historical even distribution.
    const useEnginePlan = Boolean(engine) && engineCenters !== null;
    const candidatesFor = (attempt: number, width: number): number[] => {
      if (!engine || !useEnginePlan) return evenCenters(nT, width);
      if (attempt === 0 && engineCenters) return engineCenters;
      const rePlan = planArcLengthTabs(Ls, engine, margin, width);
      return rePlan.count >= 1 ? rePlan.centers : [];
    };
    let slotWidth = tabWidth;
    let centers: number[] = [];
    const nudge = Math.max(8, Ls * 0.15);
    for (let attempt = 0; attempt < 6; attempt++) {
      const placed: number[] = [];
      for (const c of candidatesFor(attempt, slotWidth)) {
        if (slotFits(c, slotWidth)) {
          placed.push(c);
          continue;
        }
        for (let d = 1; d <= nudge; d++) {
          const loOk = c - d >= margin && slotFits(c - d, slotWidth);
          const hiOk = c + d <= Ls - margin && slotFits(c + d, slotWidth);
          if (loOk || hiOk) {
            placed.push(loOk ? c - d : c + d);
            break;
          }
        }
      }
      // Nudged centres can converge: keep one slot width + 2 mm apart.
      placed.sort((a, b) => a - b);
      const spaced: number[] = [];
      for (const c of placed) {
        if (spaced.length === 0 || c - spaced[spaced.length - 1] >= slotWidth + 2 - 1e-9) {
          spaced.push(c);
        }
      }
      centers = spaced;
      if (centers.length > 0) break;
      const shrunk = Math.max(TAB_MIN, slotWidth * 0.6);
      if (shrunk >= slotWidth - 1e-9) break; // already at the minimum width
      slotWidth = shrunk;
    }
    // Last resort: one minimum-width tab at the strip midpoint.
    if (centers.length === 0 && slotFits(Ls / 2, TAB_MIN)) {
      slotWidth = TAB_MIN;
      centers = [Ls / 2];
    }
    const slotRects: Point2D[][] = [];
    for (const c of centers) {
      const sample = samplePolygon(centerline, s0 + c);
      slotRects.push(slotRectAt(sample.point, sample.tan, sample.nin, slotWidth, t));
    }

    // Strip outline: rectangle + bottom/top tabs at the arc positions. The
    // tab width equals `slotWidth` exactly (|tab - slot| = 0.000 mm contract).
    let outline = wallPanelOutline(Ls, flat, t, {
      count: centers.length,
      width: slotWidth,
      centers,
    });

    // Complementary finger seam: notches on the START edge, fingers on the
    // END edge, at the same 3 of 5 height bands — strips join end-to-end.
    if (count > 1) {
      const hf = flat / 5;
      const bands = [0, 2, 4].map((b) => b * hf);
      const notches = bands.map((y0) =>
        canonicalOuter([
          [-0.5, y0],
          [6, y0],
          [6, y0 + hf],
          [-0.5, y0 + hf],
        ])
      );
      const fingers = bands.map((y0) =>
        canonicalOuter([
          [Ls - 0.5, y0],
          [Ls + 6, y0],
          [Ls + 6, y0 + hf],
          [Ls - 0.5, y0 + hf],
        ])
      );
      try {
        outline = unionRects([outline, ...fingers]);
        outline = subtractRects(outline, notches);
      } catch {
        // Degenerate seam (very short strip): keep the plain outline.
      }
    }

    const slits = buildHingeSlits(
      Ls,
      flat,
      t,
      pitch,
      slitWidth,
      centers,
      slotWidth,
      // Engine path: padded tab keep-out zones, so a living-hinge slit can
      // never sever the tab lock (legacy geometry stays untouched).
      engine ? hingeTabKeepOutZones(centers, slotWidth, t, flat) : []
    );

    strips.push({
      s0,
      s1,
      centers,
      tabWidth: slotWidth,
      outline,
      slits,
      slitWidth,
      slotRects,
      mid: samplePolygon(centerline, (s0 + s1) / 2),
    });
  }
  return strips;
}

function buildHingeMode(
  silhouette: Point2D[],
  opts: SharedOpts & { bedLimit: number; hingePitch: number },
  engine?: JoineryConfig
): Part2D[] {
  const { height: H, thickness: t, rimWidth: rim, hasLid, bedLimit, tabWidth, fingerCount, hingePitch } = opts;
  const flat = H + t;
  const centerline = offsetPolygon(silhouette, -(t + WALL_INSET_SAFETY), 4);
  if (centerline.length < 3) {
    throw new Error('Shape2Box: the shape is too small for a hinge wall.');
  }
  const strips = buildHingeStrips(
    centerline,
    silhouette,
    flat,
    t,
    bedLimit,
    tabWidth,
    fingerCount,
    hingePitch,
    engine
  );

  // Mortise slots along the curved base & top frame at every tab position
  // (closed interior holes, exact tabWidth × thickness).
  const slotRects: Point2D[][] = strips.flatMap((strip) => strip.slotRects);

  const parts: Part2D[] = [];
  parts.push(
    makePart(
      's2b-base',
      'Base',
      'القاعدة السفلية',
      t,
      [silhouette],
      slotRects.map((rect, k) => holeContour(`s2b-base-slot-${k + 1}`, rect)),
      flatTransform(t / 2, -1)
    )
  );

  const rimCut = offsetPolygon(silhouette, -rim);
  if (rimCut.length < 3) throw new Error('Shape2Box: the rim width is too large for this shape.');
  parts.push(
    makePart(
      's2b-frame',
      'Hollow Top Frame',
      'الإطار العلوي المفرغ',
      t,
      [silhouette],
      [
        ...slotRects.map((rect, k) => holeContour(`s2b-frame-slot-${k + 1}`, rect)),
        holeContour('s2b-frame-rim', rimCut),
      ],
      flatTransform(H + t / 2, 1)
    )
  );

  if (hasLid) {
    const retainer = offsetPolygon(silhouette, -(rim + 0.4));
    if (retainer.length >= 3) {
      parts.push(
        makePart(
          's2b-retainer',
          'Inner Lid Retainer',
          'قطعة تثبيت الغطاء',
          t,
          [retainer],
          [],
          flatTransform(H + t / 2, 1)
        )
      );
    }
    parts.push(
      makePart(
        's2b-lid',
        'Solid Lid',
        'الغطاء العلوي المصمت',
        t,
        [silhouette],
        [],
        flatTransform(H + (3 * t) / 2 + 0.01, 1)
      )
    );
  }

  strips.forEach((strip, i) => {
    const alpha = Math.atan2(strip.mid.tan[1], strip.mid.tan[0]);
    const transform = {
      position: [strip.mid.point[0], flat / 2, -strip.mid.point[1]] as [number, number, number],
      rotation: [0, alpha, 0] as [number, number, number],
      normal: [strip.mid.out[0], 0, -strip.mid.out[1]] as [number, number, number],
      // 3D: wrap the strip around the silhouette centreline as a continuous
      // vertical shell between the base top (t) and the frame bottom (H).
      shell: {
        path: slicePolyline(centerline, strip.s0, strip.s1),
        yBottom: t,
        yTop: H,
        thickness: t,
        // 3D: the exact living-hinge kerf slits, mapped by arc length so the
        // viewer renders the real flexible hinge pattern around the shell.
        slits: strip.slits.map((s) => ({ x: s.x, y0: s.y0, y1: s.y1 })),
        slitWidth: strip.slitWidth,
      },
    };
    parts.push(
      makePart(
        `s2b-strip-${i + 1}`,
        `Hinge Wall Strip ${i + 1}`,
        `شريط الجدار المرن ${i + 1}`,
        t,
        [strip.outline],
        strip.slits.map((s, k) =>
          holeContour(
            `s2b-strip-${i + 1}-slit-${k}`,
            canonicalOuter([
              [s.x - strip.slitWidth / 2, s.y0],
              [s.x + strip.slitWidth / 2, s.y0],
              [s.x + strip.slitWidth / 2, s.y1],
              [s.x - strip.slitWidth / 2, s.y1],
            ])
          )
        ),
        transform
      )
    );
  });

  // ── Telemetry note (living-hinge mode) ──────────────────────────────────
  // No JointRecords are registered here. A hinge strip's 2D local frame is the
  // UNROLLED band (local x = arc length), while the engine's world contract
  // verifies a pair through `partLocalToWorld`, i.e. the strip's affine
  // `assemblyTransform` — which is only the tangent at the strip midpoint. The
  // real wrap lives in `assemblyTransform.shell`, so the two local centres of a
  // strip↔base/frame pair can never be shown to coincide in world space (a
  // measured 150–500 mm affine error). Registering them would fabricate a
  // world-verifiable seam, so these curved interfaces stay in the shell
  // geometry; the flat-wall joints ARE registered (buildFlatJointRecords).

  return parts;
}

/* ────────────────────────────────────────────────────────────────────────── */
/*  Mode 3 — stacked hollow layers                                            */
/* ────────────────────────────────────────────────────────────────────────── */

function buildStackedMode(silhouette: Point2D[], opts: SharedOpts): Part2D[] {
  const { height: H, thickness: t, rimWidth: rim, hasLid } = opts;
  const layers = Math.max(1, Math.min(40, Math.round(H / t)));
  const ringOuter = offsetPolygon(silhouette, -rim);
  if (ringOuter.length < 3) throw new Error('Shape2Box: the rim width is too large for this shape.');
  const ringInner = offsetPolygon(silhouette, -(rim + t));

  const parts: Part2D[] = [];
  parts.push(
    makePart('s2b-base', 'Base', 'القاعدة السفلية', t, [silhouette], [], flatTransform(t / 2, -1))
  );

  for (let i = 0; i < layers; i++) {
    const holes = ringInner.length >= 3 ? [holeContour(`s2b-ring-${i + 1}-inner`, ringInner)] : [];
    parts.push(
      makePart(
        `s2b-ring-${i + 1}`,
        `Wall Ring ${i + 1}`,
        `حلقة الجدار ${i + 1}`,
        t,
        [ringOuter],
        holes,
        flatTransform(t * (i + 1) + t / 2, 1)
      )
    );
  }

  if (hasLid) {
    const retainer = offsetPolygon(silhouette, -(rim + t + 0.4));
    if (retainer.length >= 3) {
      parts.push(
        makePart(
          's2b-retainer',
          'Inner Lid Retainer',
          'قطعة تثبيت الغطاء',
          t,
          [retainer],
          [],
          flatTransform(t * layers + t / 2, 1)
        )
      );
    }
    parts.push(
      makePart(
        's2b-lid',
        'Solid Lid',
        'الغطاء العلوي المصمت',
        t,
        [silhouette],
        [],
        flatTransform(t * (layers + 1) + t / 2 + 0.01, 1)
      )
    );
  }

  return parts;
}

/* ────────────────────────────────────────────────────────────────────────── */
/*  Public entry point                                                        */
/* ────────────────────────────────────────────────────────────────────────── */

export function shape2boxGenerator(opts: Shape2BoxOptions): Part2D[] {
  const mode: Shape2BoxMode = opts.mode ?? 'flat';
  const t = Math.max(0.6, opts.thickness ?? 2.6);
  const width = Math.max(20, opts.width ?? 220);
  const height = Math.max(t * 4, opts.height ?? 55);
  // The rim must clear the slot band (up to 1.5t + safety from the silhouette).
  const rim = Math.max(2 * t + 1.5, opts.rimWidth ?? 12);
  const hasLid = opts.hasLid !== false;
  const tabWidth = Math.max(0, opts.tabWidth ?? 10);
  const fingerCount = Math.max(0, Math.round(opts.fingerCount ?? 0));
  const maxSides = Math.max(3, Math.min(64, Math.round(opts.maxSides ?? 16)));
  const hingePitch = Math.max(1.5, Math.min(6, opts.hingePitch ?? 3));
  if (!Array.isArray(opts.points) || opts.points.length < 3) {
    throw new Error('Shape2Box: select or upload a shape first.');
  }
  // Live studio joinery config. `thickness` annotates the telemetry only: the
  // cut thickness stays pinned to `opts.thickness` (1:1 shape gate), and the
  // records below carry the REAL emitted depths and the real tab widths.
  const engine = opts.joinery
    ? normalizeJoineryConfig({
        ...opts.joinery,
        thickness: opts.joinery.thickness ?? t,
      })
    : undefined;
  const silhouette = prepareSilhouette(opts.points, width, Math.max(1, opts.minEdge ?? 5), maxSides);

  // The shape must accommodate the wall band + rim + a hollow interior.
  const interior = offsetPolygon(silhouette, -(rim + t));
  if (interior.length < 3 && mode !== 'flat') {
    throw new Error('Shape2Box: the shape is too small for the chosen rim width.');
  }

  const shared: SharedOpts = { width, height, thickness: t, rimWidth: rim, hasLid, tabWidth, fingerCount };
  if (mode === 'hinge') {
    return buildHingeMode(silhouette, { ...shared, bedLimit: opts.bedLimit ?? 1160, hingePitch }, engine);
  }
  if (mode === 'stacked') {
    // No tabs and no mortises in stacked mode: nothing to register truthfully.
    return buildStackedMode(silhouette, shared);
  }
  return buildFlatMode(silhouette, shared, engine);
}

