/**
 * Elnagar Print Laser Studio - Finger & Half-Lap Joint Solver
 * Algorithmic generation of laser-cut interlocking tabs and mortise/tenon joints.
 *
 * The standard-box geometry below is a direct port of the proven coordinate
 * conventions from reference_tools/laser-joints:
 *   - fingerSpans() is the BoxBurner spacing algorithm (spacing.ts)
 *   - panels are built on a 1 µm integer grid with Clipper2 NonZero booleans
 *     (box.ts / geometry.ts)
 *   - every panel is a single closed CCW outer contour in local [0..w, 0..h]
 *
 * Joint conventions (enforced by joint-export-core.ts and audited by
 * scripts/verify-geometry.mjs --audit-joints):
 *   - Male finger width = requested finger width.
 *   - Female slot width  = finger width + clearance (centred); slot and seam
 *     DEPTHS are exactly the material thickness — clearance never deepens.
 *   - Complementary corner bands partition the shared wall-thickness volume,
 *     so assembled parts never overlap; at clearance = 0 there is no gap.
 *
 * STRICT 1:1 CAD MODE: clearance hard-defaults to 0 (zero-clearance), so
 * male tab width == female slot width EXACTLY and every exported dimension
 * is the nominal parametric value.
 */

import { union, difference, FillRule } from 'clipper2-ts';
import type { Path64 } from 'clipper2-ts';
import { fingerWallCuts } from './joint-export-core';
import {
  attachJointRecords,
  buildPairedTabAndMortise,
  distributeTabs,
  normalizeJoineryConfig,
  planEdgeIntervals,
  resolveJoineryConfig,
  type EdgePlan,
  type JoineryConfig,
} from './joinery-engine';
import type {
  JointRecord,
  Point2D,
  Contour2D,
  Part2D,
  FingerJointConfig,
  FingerSpan,
  HalfLapDividerConfig,
  InteriorSlotSpec
} from './types';

/** 1 micrometre integer grid keeps Clipper2 arithmetic exact. */
export const GRID = 1_000_000;
export const EPS = 1e-7;
/** Real distance reserved around every finger pattern (BoxBurner uses 3t). */
const CORNER_MARGIN_FACTOR = 3;

interface ResolvedSpans {
  spans: FingerSpan[];
  width: number;
  count: number;
  margin: number;
  /** Engine plan (present when the live JoineryConfig drove the distribution). */
  plan?: EdgePlan;
}

export const toPath = (points: readonly Point2D[]): Path64 =>
  points.map(([x, y]) => ({ x: Math.round(x * GRID), y: Math.round(y * GRID) }));

export const fromPath = (path: Path64): Point2D[] =>
  path.map((p) => [p.x / GRID, p.y / GRID] as Point2D);

export const rectPoints = (x: number, y: number, w: number, h: number): Point2D[] => [
  [x, y],
  [x + w, y],
  [x + w, y + h],
  [x, y + h]
];

export function signedArea(points: readonly Point2D[]): number {
  let area = 0;
  for (let i = 0; i < points.length; i++) {
    const a = points[i];
    const b = points[(i + 1) % points.length];
    area += a[0] * b[1] - b[0] * a[1];
  }
  return area / 2;
}

/** Remove repeated closing points and collinear duplicates. */
export function cleanPolygon(points: readonly Point2D[]): Point2D[] {
  const out: Point2D[] = [];
  for (const p of points) {
    if (!Number.isFinite(p[0]) || !Number.isFinite(p[1])) continue;
    const last = out[out.length - 1];
    if (!last || Math.hypot(last[0] - p[0], last[1] - p[1]) > EPS) out.push([p[0], p[1]]);
  }
  if (out.length > 1) {
    const first = out[0];
    const last = out[out.length - 1];
    if (Math.hypot(first[0] - last[0], first[1] - last[1]) <= EPS) out.pop();
  }
  return out;
}

/** Force CCW winding and a deterministic starting vertex. */
export function canonicalOuter(points: readonly Point2D[]): Point2D[] {
  let out = cleanPolygon(points);
  if (out.length < 3) throw new Error('Box panel collapsed to fewer than 3 vertices.');
  if (signedArea(out) < 0) out = out.reverse();
  let first = 0;
  for (let i = 1; i < out.length; i++) {
    if (
      out[i][1] < out[first][1] ||
      (out[i][1] === out[first][1] && out[i][0] < out[first][0])
    ) {
      first = i;
    }
  }
  return [...out.slice(first), ...out.slice(0, first)];
}

export function boundsOf(points: readonly Point2D[]) {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const [x, y] of points) {
    if (x < minX) minX = x;
    if (y < minY) minY = y;
    if (x > maxX) maxX = x;
    if (y > maxY) maxY = y;
  }
  return {
    minX,
    minY,
    maxX,
    maxY,
    width: maxX - minX,
    height: maxY - minY
  };
}

export function unionPolygons(paths: Path64[]): Point2D[] {
  const result = union(paths, FillRule.NonZero);
  if (result.length !== 1) {
    throw new Error('A box panel union produced a disconnected part.');
  }
  return canonicalOuter(fromPath(result[0]));
}

export function subtractPolygon(subject: Point2D[], cuts: Path64[]): Point2D[] {
  if (cuts.length === 0) return canonicalOuter(subject);
  const result = difference([toPath(subject)], cuts, FillRule.NonZero);
  if (result.length !== 1) {
    throw new Error('A box panel cut produced a disconnected part.');
  }
  return canonicalOuter(fromPath(result[0]));
}

/**
 * BoxBurner/ laser-joints finger spacing.
 * `count` fingers of `width`, each separated by `width`, centred inside a
 * symmetric margin. Returns the protruding (male) spans.
 */
export function fingerSpans(
  length: number,
  width: number,
  count: number,
  margin: number
): FingerSpan[] {
  const occupied = width * (2 * count - 1);
  const start = margin + (length - 2 * margin - occupied) / 2;
  return Array.from({ length: count }, (_, i) => {
    const s = start + 2 * i * width;
    const e = start + (2 * i + 1) * width;
    return { start: s, end: e, isTab: true, width };
  });
}

/**
 * Resolve manual finger count OR manual tab width through the engine's exact
 * distribution rule: fingerCount fixes the count and derives equal widths; a
 * target width fixes the width and derives the largest symmetric count that
 * fits. Behaviour is byte-identical to the historical reference algorithm.
 */
export function resolveSpans(
  length: number,
  thickness: number,
  targetFingerWidth?: number,
  fingerCount?: number
): ResolvedSpans {
  const margin = CORNER_MARGIN_FACTOR * thickness;
  const usable = length - 2 * margin;
  if (!Number.isFinite(usable) || usable <= 0) {
    throw new Error(`Panel edge ${length.toFixed(2)} mm is too small for ${thickness} mm material.`);
  }
  const config = resolveJoineryConfig({
    thickness,
    fingerWidth: targetFingerWidth,
    fingerCount,
    cornerMargin: margin,
  });
  const dist = distributeTabs(usable, config);
  const width = dist.width;
  if (!Number.isFinite(width) || width < 0.5 || dist.count < 1) {
    throw new Error('This panel edge is too small for a finger joint.');
  }
  return {
    spans: fingerSpans(length, width, dist.count, margin),
    width,
    count: dist.count,
    margin,
  };
}

/** Plan spans through the LIVE engine config (explicit `joinery` block). */
function planSpansWithEngine(length: number, config: JoineryConfig): ResolvedSpans {
  // SAFETY GUARD (audit finding): a corner shoulder narrower than the panel's
  // wall band makes the plate tab unions touch the body only along a zero-area
  // edge, which Clipper2 correctly reports as a disconnected part. The
  // structural floor is 1.25 × thickness; raise the margin and mark the plan
  // clamped so the UI telemetry explains the auto-correction.
  const safeMargin = Math.max(config.cornerMargin, config.thickness * 1.25);
  const plannedConfig = safeMargin > config.cornerMargin + 1e-9
    ? normalizeJoineryConfig({ ...config, cornerMargin: safeMargin })
    : config;
  const rawPlan = planEdgeIntervals(length, plannedConfig, [], { preserveMargin: true });
  const plan: EdgePlan = safeMargin > config.cornerMargin + 1e-9
    ? {
        ...rawPlan,
        status: rawPlan.status === 'warning' ? 'warning' : 'clamped',
        warnings: [
          ...rawPlan.warnings,
          `corner margin raised from ${config.cornerMargin.toFixed(2)} mm to ${safeMargin.toFixed(2)} mm (≥1.25×thickness) to keep the panel connected`,
        ],
      }
    : rawPlan;
  if (plan.tabCount < 1 || plan.tabWidth < 0.5) {
    throw new Error(
      `Edge ${length.toFixed(2)} mm cannot carry a ${config.minTabWidth.toFixed(2)} mm tab with a ` +
      `${config.cornerMargin.toFixed(2)} mm corner margin.`,
    );
  }
  return {
    spans: plan.intervals.map((iv) => ({
      start: iv.start,
      end: iv.end,
      isTab: true,
      width: iv.end - iv.start,
    })),
    width: plan.tabWidth,
    count: plan.tabCount,
    margin: plan.margin,
    plan,
  };
}

/* ────────────────────────────────────────────────────────────────────────── */
/*  SmartJoineryEngine telemetry for the six-panel box                       */
/* ────────────────────────────────────────────────────────────────────────── */

interface BoxJointRecordInput {
  W: number;
  D: number;
  H: number;
  t: number;
  config: JoineryConfig;
  xs: ResolvedSpans;
  ys: ResolvedSpans;
  zs: ResolvedSpans;
  hasLid: boolean;
}

const spanWidth = (s: FingerSpan): number => s.end - s.start;
const spanCenter = (s: FingerSpan): number => (s.start + s.end) / 2;
const mirrorSpan = (list: readonly FingerSpan[], i: number): FingerSpan => list[list.length - 1 - i];

/**
 * Registers every bottom/top plate entry and every corner-seam finger of the
 * standard box as one `JointRecord`. Because the span distribution is
 * symmetric, the back/left walls receive the MIRRORED span index; pairing is
 * derived from the actual assembly transforms, never assumed.
 */
function buildBoxJointRecords(input: BoxJointRecordInput): JointRecord[] {
  const { W, D, H, t, config, xs, ys, zs, hasLid } = input;
  const records: JointRecord[] = [];
  const plans = [xs.plan, ys.plan, zs.plan].filter((p): p is EdgePlan => Boolean(p));
  const status: JointRecord['status'] = plans.some((p) => p.status === 'warning')
    ? 'warning'
    : plans.some((p) => p.status === 'clamped')
      ? 'clamped'
      : 'ok';
  const warningReason = plans.flatMap((p) => p.warnings).join('; ') || undefined;

  const emit = (
    id: string,
    malePartId: string,
    femalePartId: string,
    maleCenter: Point2D,
    femaleCenter: Point2D,
    maleAxis: 'x' | 'y',
    femaleAxis: 'x' | 'y',
    width: number,
  ) => {
    records.push(
      buildPairedTabAndMortise({
        id,
        config,
        malePartId,
        femalePartId,
        maleCenter,
        femaleCenter,
        maleAxis,
        femaleAxis,
        nominalWidth: width,
        maleDepth: t,
        femaleDepth: t,
        ...(status !== 'ok' ? { status, ...(warningReason ? { warningReason } : {}) } : {}),
      }).record,
    );
  };

  // 1. Bottom plate → wall bottom slots (front/right direct, back/left mirrored).
  xs.spans.forEach((s, i) => {
    const cx = spanCenter(s);
    const w = spanWidth(s);
    emit(`jb-b-f-${i}`, 'panel-bottom', 'panel-front', [cx, t / 2], [cx, t / 2], 'x', 'x', w);
    const m = mirrorSpan(xs.spans, i);
    emit(`jb-b-k-${i}`, 'panel-bottom', 'panel-back', [cx, D - t / 2], [spanCenter(m), t / 2], 'x', 'x', w);
  });
  ys.spans.forEach((s, i) => {
    const cy = spanCenter(s);
    const w = spanWidth(s);
    emit(`jb-b-r-${i}`, 'panel-bottom', 'panel-right', [W - t / 2, cy], [cy, t / 2], 'y', 'x', w);
    const m = mirrorSpan(ys.spans, i);
    emit(`jb-b-l-${i}`, 'panel-bottom', 'panel-left', [t / 2, cy], [spanCenter(m), t / 2], 'y', 'x', w);
  });

  // 2. Top lid → wall top slots.
  if (hasLid) {
    xs.spans.forEach((s, i) => {
      const cx = spanCenter(s);
      const w = spanWidth(s);
      emit(`jb-t-f-${i}`, 'panel-top', 'panel-front', [cx, t / 2], [cx, H - t / 2], 'x', 'x', w);
      const m = mirrorSpan(xs.spans, i);
      emit(`jb-t-k-${i}`, 'panel-top', 'panel-back', [cx, D - t / 2], [spanCenter(m), H - t / 2], 'x', 'x', w);
    });
    ys.spans.forEach((s, i) => {
      const cy = spanCenter(s);
      const w = spanWidth(s);
      emit(`jb-t-r-${i}`, 'panel-top', 'panel-right', [W - t / 2, cy], [cy, H - t / 2], 'y', 'x', w);
      const m = mirrorSpan(ys.spans, i);
      emit(`jb-t-l-${i}`, 'panel-top', 'panel-left', [t / 2, cy], [spanCenter(m), H - t / 2], 'y', 'x', w);
    });
  }

  // 3. Corner seams: role-A walls keep the finger band, role-B walls cut the
  //    matched slot on their mating seam edge.
  zs.spans.forEach((s, i) => {
    const cy = spanCenter(s);
    const w = spanWidth(s);
    // front.start  (x∈[0..t]) ↔ left.end   (x∈[D−t..D])
    emit(`jb-s-fs-${i}`, 'panel-front', 'panel-left', [t / 2, cy], [D - t / 2, cy], 'y', 'y', w);
    // front.end    (x∈[W−t..W]) ↔ right.start (x∈[0..t])
    emit(`jb-s-fe-${i}`, 'panel-front', 'panel-right', [W - t / 2, cy], [t / 2, cy], 'y', 'y', w);
    // back.start   (x∈[0..t]) ↔ right.end   (x∈[D−t..D])
    emit(`jb-s-bs-${i}`, 'panel-back', 'panel-right', [t / 2, cy], [D - t / 2, cy], 'y', 'y', w);
    // back.end     (x∈[W−t..W]) ↔ left.start  (x∈[0..t])
    emit(`jb-s-be-${i}`, 'panel-back', 'panel-left', [W - t / 2, cy], [t / 2, cy], 'y', 'y', w);
  });

  return records;
}

export function holeContour(id: string, points: Point2D[]): Contour2D {
  // Three.js / Clipper2 require inner loops to wind opposite to the outer.
  const clockwise = [...points].reverse();
  return { id, points: clockwise, isHole: true, closed: true, layer: 'cut' };
}

/**
 * Build the internal wall slots that receive divider end tenons.
 * `toLocalX` maps a world coordinate along the wall to the wall's local
 * uncentred [0..wallLength] coordinate.
 */
function wallHoles(
  id: string,
  wallLength: number,
  height: number,
  thickness: number,
  clearance: number,
  positions: readonly number[],
  toLocalX: (world: number) => number,
  tabWidth: number
): Contour2D[] {
  const holeW = thickness + clearance;
  const holeH = tabWidth + clearance;
  return positions.map((world, i) => {
    const lx = toLocalX(world);
    const x0 = lx - holeW / 2;
    const y0 = height / 2 - holeH / 2;
    if (x0 <= 0 || x0 + holeW >= wallLength || y0 <= 0 || y0 + holeH >= height) {
      throw new Error(`Interior divider slot ${id}#${i} falls outside the wall.`);
    }
    return holeContour(`${id}-hole-${i}`, rectPoints(x0, y0, holeW, holeH));
  });
}

/**
 * Task 5 (Cajonera): slots for horizontal shelf tenons. A shelf is a ⊥Y plate
 * whose end tabs protrude along ±world X into the left/right walls at
 * mid-depth; the tab cross-section in the wall's plane is `tabWidth`
 * (local X = world Z) × `thickness` (local Y = world Y).
 */
function shelfHoles(
  id: string,
  wallLength: number,
  height: number,
  thickness: number,
  clearance: number,
  positions: readonly number[],
  tabWidth: number
): Contour2D[] {
  if (positions.length === 0 || tabWidth <= 0) return [];
  const holeW = tabWidth + clearance;  // along local X (world Z)
  const holeH = thickness + clearance; // along local Y (world Y)
  return positions.map((worldY, i) => {
    const lx = wallLength / 2;
    const ly = height / 2 + worldY;
    const x0 = lx - holeW / 2;
    const y0 = ly - holeH / 2;
    if (x0 <= 0 || x0 + holeW >= wallLength || y0 <= 0 || y0 + holeH >= height) {
      throw new Error(`Interior shelf slot ${id}#${i} falls outside the wall.`);
    }
    return holeContour(`${id}-shelf-hole-${i}`, rectPoints(x0, y0, holeW, holeH));
  });
}

function makePanel(
  id: string,
  name: string,
  nameAr: string,
  thickness: number,
  points: Point2D[],
  assembly: Part2D['assemblyTransform'],
  holes: Contour2D[] = []
): Part2D {
  return {
    id,
    name,
    nameAr,
    materialThickness: thickness,
    contours: [
      {
        id: `${id}-outer`,
        points,
        isHole: false,
        closed: true,
        layer: 'cut'
      },
      ...holes
    ],
    bounds: boundsOf(points),
    assemblyTransform: assembly
  };
}

/* ────────────────────────────────────────────────────────────────────────── */
/*  Standard six-panel box                                                    */
/* ────────────────────────────────────────────────────────────────────────── */

interface BoxEdgePattern {
  /** Finger spans along the edge (male positions). */
  spans: FingerSpan[];
  /** Actual male finger width. */
  width: number;
  /** Intentional female widening, centred on each span. */
  clearance: number;
}

function buildBottomPlate(
  W: number,
  D: number,
  t: number,
  xs: ResolvedSpans,
  ys: ResolvedSpans,
  clearance: number
): Point2D[] {
  const rects: Path64[] = [
    toPath(rectPoints(t, t, W - 2 * t, D - 2 * t))
  ];
  // Front & back edges (X pattern), protruding through the wall thickness band.
  for (const s of xs.spans) {
    const w = s.end - s.start;
    rects.push(toPath(rectPoints(s.start, D - t, w, t)));
    rects.push(toPath(rectPoints(s.start, 0, w, t)));
  }
  // Left & right edges (Y pattern).
  for (const s of ys.spans) {
    const w = s.end - s.start;
    rects.push(toPath(rectPoints(0, s.start, t, w)));
    rects.push(toPath(rectPoints(W - t, s.start, t, w)));
  }
  return unionPolygons(rects);
}

type WallRole = 'A' | 'B';

/**
 * A wall panel in local [0..length, 0..height].
 *
 * A panels (front/back) keep fingers at the vertical-seam spans.
 * B panels (left/right) keep the complementary material and cut slots.
 * Both receive bottom/top slots for the matching plate tabs.
 */
function buildWall(
  length: number,
  height: number,
  t: number,
  clearance: number,
  role: WallRole,
  vertical: ResolvedSpans,
  bottomEdge: ResolvedSpans,
  withTop: boolean
): Point2D[] {
  const outer = rectPoints(0, 0, length, height);
  // Joint cut rectangles come from the joint-export-core (single source of
  // truth): slot/seam depths are EXACTLY the material thickness, the fit
  // clearance only widens slots, and the boolean stubs overcut past the
  // boundary instead of into the panel.
  const cuts: Path64[] = fingerWallCuts({
    length,
    height,
    thickness: t,
    clearance,
    seamRole: role,
    bottomSpans: bottomEdge.spans,
    topSpans: withTop ? bottomEdge.spans : null,
    seamSpans: vertical.spans,
  }).map((rc) => toPath(rectPoints(rc.x, rc.y, rc.w, rc.h)));

  return subtractPolygon(outer, cuts);
}

export class FingerJointSolver {
  /**
   * Calculates symmetrical finger spans along a linear edge using the proven
   * BoxBurner spacing rule. Kept public for other native generators.
   */
  public static calculateFingerSpans(config: FingerJointConfig): FingerSpan[] {
    const {
      edgeLength,
      materialThickness,
      targetFingerWidth,
      fingerCount,
      maleStarts = true
    } = config;
    // Live engine configuration wins: every variant generator forwards the
    // studio's JoineryConfig here so tab width / count / margin / gap updates
    // propagate to rounded, tapered, sliding, hexagonal and hinge variants.
    if (config.joinery) {
      const engineConfig = normalizeJoineryConfig({
        ...config.joinery,
        thickness: config.joinery.thickness ?? materialThickness,
      });
      const plan = planEdgeIntervals(edgeLength, engineConfig, [], { preserveMargin: true });
      return plan.intervals.map((iv) => ({
        start: iv.start,
        end: iv.end,
        isTab: maleStarts,
        width: iv.end - iv.start,
      }));
    }
    const resolved = resolveSpans(edgeLength, materialThickness, targetFingerWidth, fingerCount);
    return resolved.spans.map((s) => ({
      ...s,
      isTab: maleStarts
    }));
  }

  /**
   * Generates a 2D polyline path along an edge with teeth protruding or
   * recessed by materialThickness. Retained for the remaining native
   * generators while they are quarantined.
   */
  public static generateFingerEdge(
    start: Point2D,
    end: Point2D,
    normal: Point2D,
    config: FingerJointConfig
  ): Point2D[] {
    const dx = end[0] - start[0];
    const dy = end[1] - start[1];
    const length = Math.hypot(dx, dy);
    if (length < 1e-4) return [start, end];

    const tx = dx / length;
    const ty = dy / length;
    const normLen = Math.hypot(normal[0], normal[1]) || 1;
    const nx = normal[0] / normLen;
    const ny = normal[1] / normLen;
    const t = config.materialThickness;
    const spans = this.calculateFingerSpans({ ...config, edgeLength: length });

    const points: Point2D[] = [start];
    for (const span of spans) {
      const pBaseStart: Point2D = [start[0] + tx * span.start, start[1] + ty * span.start];
      const pOutStart: Point2D = [pBaseStart[0] + nx * t, pBaseStart[1] + ny * t];
      const pBaseEnd: Point2D = [start[0] + tx * span.end, start[1] + ty * span.end];
      const pOutEnd: Point2D = [pBaseEnd[0] + nx * t, pBaseEnd[1] + ny * t];
      points.push(pBaseStart, pOutStart, pOutEnd, pBaseEnd);
    }
    points.push(end);

    const clean: Point2D[] = [];
    for (const p of points) {
      const last = clean[clean.length - 1];
      if (!last || Math.hypot(p[0] - last[0], p[1] - last[1]) > 1e-4) clean.push(p);
    }
    return clean;
  }

  /**
   * Six-panel finger-jointed box.
   *
   * Outer dimensions W × D × H. Every panel is a single closed CCW polygon in
   * its own [0..panelW, 0..panelH] space. The transforms match the centre-based
   * assembly contract exactly (see Task 2 specification).
   */
  public static createInterlockingBox(params: {
    width: number;
    depth: number;
    height: number;
    thickness: number;
    fingerWidth?: number;
    fingerCount?: number;
    clearance?: number;
    hasLid?: boolean;
    /**
     * Live studio-wide joinery configuration. When supplied it fully drives
     * tab distribution (mode / width / count / margin / gap / min width) and
     * the fit clearance; otherwise the legacy generator parameters are mapped
     * onto the engine contract for byte-identical historical output.
     */
    joinery?: Partial<JoineryConfig>;
    /**
     * Optional interior wall slots for divider tenons (Task 3). When absent the
     * panels are byte-for-byte the verified Task 2 box.
     */
    interiorSlots?: InteriorSlotSpec;
  }): Part2D[] {
    const {
      width: W,
      depth: D,
      height: H,
      thickness: t,
      fingerWidth = Math.max(t * 2.5, 8),
      fingerCount,
      // STRICT 1:1 CAD MODE: zero clearance by default — tab and slot widths
      // are identical so mating edges overlap with 0.000 mm difference.
      clearance = 0,
      hasLid = true,
      joinery,
    } = params;

    if (!(W > 2 * t) || !(D > 2 * t) || !(H > 2 * t)) {
      throw new Error('Box dimensions must exceed twice the material thickness.');
    }

    const config = joinery
      ? normalizeJoineryConfig({ ...joinery, thickness: joinery.thickness ?? t })
      : resolveJoineryConfig({ thickness: t, fingerWidth, fingerCount, clearance });

    const xs = joinery ? planSpansWithEngine(W, config) : resolveSpans(W, t, fingerWidth, fingerCount);
    const ys = joinery ? planSpansWithEngine(D, config) : resolveSpans(D, t, fingerWidth, fingerCount);
    const zs = joinery ? planSpansWithEngine(H, config) : resolveSpans(H, t, fingerWidth, fingerCount);
    const c = Math.max(0, config.clearance);

    const bottom = buildBottomPlate(W, D, t, xs, ys, c);
    const top = buildBottomPlate(W, D, t, xs, ys, c);
    const front = buildWall(W, H, t, c, 'A', zs, xs, hasLid);
    const back = buildWall(W, H, t, c, 'A', zs, xs, hasLid);
    const left = buildWall(D, H, t, c, 'B', zs, ys, hasLid);
    const right = buildWall(D, H, t, c, 'B', zs, ys, hasLid);

    // Optional interior tenon slots (Task 3). The outer wall polygons stay
    // exactly as verified in Task 2; only closed inner loops are added.
    const slots = params.interiorSlots;
    const frontBackX = slots?.frontBackX ?? [];
    const leftRightZ = slots?.leftRightZ ?? [];
    const tabWidth = Math.max(0, slots?.tabWidth ?? 0);
    const frontHoles = wallHoles('panel-front', W, H, t, c, frontBackX, (wx) => W / 2 + wx, tabWidth);
    const backHoles = wallHoles('panel-back', W, H, t, c, frontBackX, (wx) => W / 2 - wx, tabWidth);
    const rightHoles = wallHoles('panel-right', D, H, t, c, leftRightZ, (wz) => D / 2 - wz, tabWidth);
    const leftHoles = wallHoles('panel-left', D, H, t, c, leftRightZ, (wz) => D / 2 + wz, tabWidth);

    // Task 5 (Cajonera): horizontal shelf tenon slots in the left/right walls
    // and drawer-front windows in the front wall. Both are additive inner
    // loops; without the spec the panels remain byte-for-byte verified.
    const shelfYs = slots?.leftRightShelvesY ?? [];
    const shelfTab = Math.max(0, slots?.shelfTabWidth ?? 0);
    const windowContours = (slots?.frontWindows ?? []).map((pts, i) => {
      for (const p of pts) {
        if (
          !Number.isFinite(p[0]) || !Number.isFinite(p[1]) ||
          p[0] <= 0 || p[0] >= W || p[1] <= 0 || p[1] >= H
        ) {
          throw new Error(`Front window ${i} falls outside the front wall.`);
        }
      }
      return holeContour(`panel-front-window-${i}`, pts);
    });
    const rightAll = [...rightHoles, ...shelfHoles('panel-right', D, H, t, c, shelfYs, shelfTab)];
    const leftAll = [...leftHoles, ...shelfHoles('panel-left', D, H, t, c, shelfYs, shelfTab)];

    const parts: Part2D[] = [
      makePanel('panel-bottom', 'Bottom Base', 'القاعدة السفلية', t, bottom, {
        position: [0, -(H - t) / 2, 0],
        rotation: [-Math.PI / 2, 0, 0],
        normal: [0, -1, 0]
      }),
      makePanel('panel-front', 'Front Wall', 'الجدار الأمامي', t, front, {
        position: [0, 0, (D - t) / 2],
        rotation: [0, 0, 0],
        normal: [0, 0, 1]
      }, [...frontHoles, ...windowContours]),
      makePanel('panel-back', 'Back Wall', 'الجدار الخلفي', t, back, {
        position: [0, 0, -(D - t) / 2],
        rotation: [0, Math.PI, 0],
        normal: [0, 0, -1]
      }, backHoles),
      makePanel('panel-right', 'Right Wall', 'الجدار الأيمن', t, right, {
        position: [(W - t) / 2, 0, 0],
        rotation: [0, Math.PI / 2, 0],
        normal: [1, 0, 0]
      }, rightAll),
      makePanel('panel-left', 'Left Wall', 'الجدار الأيسر', t, left, {
        position: [-(W - t) / 2, 0, 0],
        rotation: [0, -Math.PI / 2, 0],
        normal: [-1, 0, 0]
      }, leftAll)
    ];

    if (hasLid) {
      parts.push(
        makePanel('panel-top', 'Top Lid', 'الغطاء العلوي', t, top, {
          position: [0, (H - t) / 2, 0],
          rotation: [-Math.PI / 2, 0, 0],
          normal: [0, 1, 0]
        })
      );
    }

    // ── SmartJoineryEngine telemetry ──────────────────────────────────────
    // Every paired tab ↔ slot is registered from ONE shared call, with both
    // local centres, so the CLI verifier can transform them into 3D world
    // space and prove physical mating (0 orphans, ≤ tolerance alignment).
    attachJointRecords(parts, buildBoxJointRecords({
      W, D, H, t, config, xs, ys, zs, hasLid,
    }));

    return parts;
  }

  /**
   * Half-lap divider for internal grid compartments.
   */
  public static createHalfLapDivider(config: HalfLapDividerConfig): Part2D {
    const {
      length: L,
      height: H,
      materialThickness: t,
      slotPositions,
      slotFromTop = true,
      clearanceMm = 0,
      endTabWidth = 0,
      endTabLength = 0
    } = config;

    const slotWidth = t + clearanceMm;
    // Exact half-lap: the slot reaches the mid-plane so the crossing divider
    // meets it flush with zero overlap and zero vertical gap.
    const slotDepth = H / 2;
    const sortedSlots = [...slotPositions].sort((a, b) => a - b);

    const rects: Path64[] = [toPath(rectPoints(0, 0, L, H))];
    if (endTabWidth > 0 && endTabLength > 0) {
      const y0 = H / 2 - endTabWidth / 2;
      rects.push(toPath(rectPoints(-endTabLength, y0, endTabLength, endTabWidth)));
      rects.push(toPath(rectPoints(L, y0, endTabLength, endTabWidth)));
    }
    const outer = unionPolygons(rects);
    const cuts: Path64[] = [];

    for (const slotCenter of sortedSlots) {
      const left = slotCenter - slotWidth / 2;
      const right = slotCenter + slotWidth / 2;
      if (left <= 0 || right >= L) continue;
      if (slotFromTop) {
        cuts.push(toPath(rectPoints(left, H - slotDepth, slotWidth, slotDepth + 1)));
      } else {
        cuts.push(toPath(rectPoints(left, -1, slotWidth, slotDepth + 1)));
      }
    }

    const points = subtractPolygon(outer, cuts);

    return {
      id: `divider-${slotFromTop ? 'top' : 'bottom'}-${Math.round(L)}x${Math.round(H)}`,
      name: `Grid Divider (${slotFromTop ? 'Top-slot' : 'Bottom-slot'})`,
      nameAr: `قاطع داخلي (${slotFromTop ? 'فتحات علوية' : 'فتحات سفلية'})`,
      materialThickness: t,
      contours: [
        { id: 'contour-divider', points, isHole: false, closed: true, layer: 'cut' }
      ],
      bounds: boundsOf(points)
    };
  }
}
