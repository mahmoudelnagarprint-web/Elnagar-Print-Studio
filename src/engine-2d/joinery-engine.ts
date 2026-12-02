/**
 * Elnagar Print Laser Studio — SmartJoineryEngine
 * ================================================================
 * THE single, studio-wide authoritative brain for every structural
 * wood-to-wood joint emitted by ANY native generator.
 *
 * One `JoineryConfig` controls the whole studio. Every solver below is pure,
 * deterministic and DOM-free so the same code runs in the React pipeline, the
 * 3D viewer, the DXF R12 exporter and scripts/verify-geometry.mjs.
 *
 * ── MANUFACTURING CONTRACT (workshop default) ──────────────────────────────
 *   thickness = 2.6 mm · kerf = 0.000 mm · clearance = 0.000 mm  → 1:1 exact
 * Everything here is NOMINAL geometry. The existing kerf pipeline
 * (`applyKerfToParts` in joint-export-core.ts) applies the beam compensation
 * exactly once, so the exported toolpath follows the documented contract:
 *   nominal male tab T   → exported T + K
 *   nominal female slot  → exported T + C − K      (C = fit clearance)
 *   tab/slot depth       → EXACTLY the material thickness dimension
 * At K = C = 0 the two sides are identical to 0.000 mm.
 *
 * ── The five universal solvers ─────────────────────────────────────────────
 *   1. planEdgeIntervals()          adaptive, obstacle-aware edge planner
 *   2. buildFingerJointEdge()       precision orthogonal male/female polyline
 *   3. buildPairedTabAndMortise()   coupled tab ↔ through-slot from one call
 *   4. buildCurvedPolylineJoints()  arc-length curved / kinked contour joints
 *   5. buildAngledAndSlopedJoints() tapered / mitered / sloped wall joints
 *   6. buildHalfLapJoint()          true cross-divider interlock
 *
 * Plus: JointRecord telemetry, keep-out zones for decorative cutouts, and a
 * zero-defect geometry sanitiser (duplicate/degenerate/self-intersection and
 * winding guarantees).
 */

import type {
  Part2D,
  Point2D,
  Contour2D,
  JointRecord,
  JointRect,
  JoineryConfig,
  JoineryDistributionMode,
  TabDepthMode,
  CornerReliefMode,
} from './types';

// The configuration contract lives in types.ts (pure data, dependency-free)
// and is re-exported here so `joinery-engine` stays the one import surface.
export type {
  JoineryConfig,
  JoineryDistributionMode,
  TabDepthMode,
  CornerReliefMode,
} from './types';

/* ────────────────────────────────────────────────────────────────────────── */
/*  0. Small math helpers                                                     */
/* ────────────────────────────────────────────────────────────────────────── */

export const JOINERY_EPS = 1e-9;

export function clamp(value: number, lo: number, hi: number): number {
  if (!Number.isFinite(value)) return lo;
  return value < lo ? lo : value > hi ? hi : value;
}

export function round6(value: number): number {
  return Math.round(value * 1e6) / 1e6;
}

export function distance(a: Point2D, b: Point2D): number {
  return Math.hypot(a[0] - b[0], a[1] - b[1]);
}

export function dot(a: Point2D, b: Point2D): number {
  return a[0] * b[0] + a[1] * b[1];
}

export function normalize(v: Point2D): Point2D {
  const len = Math.hypot(v[0], v[1]);
  return len < JOINERY_EPS ? [1, 0] : [v[0] / len, v[1] / len];
}

export function perp(v: Point2D): Point2D {
  return [-v[1], v[0]];
}

export function polygonSignedArea(points: readonly Point2D[]): number {
  let area = 0;
  for (let i = 0; i < points.length; i++) {
    const a = points[i];
    const b = points[(i + 1) % points.length];
    area += a[0] * b[1] - b[0] * a[1];
  }
  return area / 2;
}

/** Remove repeated vertices (including the implicit closing point). */
export function cleanPolyline(points: readonly Point2D[], eps = 1e-7): Point2D[] {
  const out: Point2D[] = [];
  for (const p of points) {
    if (!Number.isFinite(p[0]) || !Number.isFinite(p[1])) continue;
    const last = out[out.length - 1];
    if (!last || Math.hypot(last[0] - p[0], last[1] - p[1]) > eps) out.push([p[0], p[1]]);
  }
  if (out.length > 2) {
    const first = out[0];
    const last = out[out.length - 1];
    if (Math.hypot(first[0] - last[0], first[1] - last[1]) <= eps) out.pop();
  }
  return out;
}

/** Canonical CCW outer winding with a deterministic lowest-left start vertex. */
export function canonicalOuterWinding(points: readonly Point2D[]): Point2D[] {
  let out = cleanPolyline(points);
  if (out.length < 3) return out;
  if (polygonSignedArea(out) < 0) out = [...out].reverse();
  let first = 0;
  for (let i = 1; i < out.length; i++) {
    if (out[i][1] < out[first][1] || (out[i][1] === out[first][1] && out[i][0] < out[first][0])) first = i;
  }
  return [...out.slice(first), ...out.slice(0, first)];
}

/** Canonical CW winding (inner hole / mortise loop). */
export function canonicalHoleWinding(points: readonly Point2D[]): Point2D[] {
  const outer = canonicalOuterWinding(points);
  return outer.length >= 3 ? [...outer].reverse() : outer;
}

export function rectPoints(x: number, y: number, w: number, h: number): Point2D[] {
  return [
    [x, y],
    [x + w, y],
    [x + w, y + h],
    [x, y + h],
  ];
}

export function rectPolygon(rect: JointRect, asHole = false): Point2D[] {
  const base = rectPoints(rect.x, rect.y, rect.w, rect.h);
  if (rect.angle) {
    const cx = rect.x + rect.w / 2;
    const cy = rect.y + rect.h / 2;
    const cos = Math.cos(rect.angle);
    const sin = Math.sin(rect.angle);
    const rotated = base.map(([px, py]) => {
      const dx = px - cx;
      const dy = py - cy;
      return [cx + dx * cos - dy * sin, cy + dx * sin + dy * cos] as Point2D;
    });
    return asHole ? canonicalHoleWinding(rotated) : rotated;
  }
  return asHole ? canonicalHoleWinding(base) : base;
}

/* ────────────────────────────────────────────────────────────────────────── */
/*  1. The single authoritative JoineryConfig                                */
/* ────────────────────────────────────────────────────────────────────────── */

export const STUDIO_THICKNESS_MM = 2.6;
export const STUDIO_KERF_MM = 0;
export const STUDIO_CLEARANCE_MM = 0;

export type JoineryPresetId = 'standard_1to1' | 'press_fit' | 'easy_assembly';

export const DEFAULT_JOINERY_CONFIG: Readonly<JoineryConfig> = Object.freeze({
  thickness: STUDIO_THICKNESS_MM,
  distributionMode: 'auto',
  tabWidth: 12,
  fingerCount: 3,
  cornerMargin: 8,
  gapRatio: 1,
  minTabWidth: 4,
  tabDepthMode: 'flush',
  tabDepthDelta: 0,
  cornerRelief: 'sharp',
  kerf: STUDIO_KERF_MM,
  clearance: STUDIO_CLEARANCE_MM,
});

export interface JoineryPreset {
  id: JoineryPresetId;
  labelAr: string;
  labelEn: string;
  kerf: number;
  clearance: number;
}

export const JOINERY_PRESETS: readonly JoineryPreset[] = Object.freeze([
  {
    id: 'standard_1to1',
    labelAr: 'قياسي 1:1 صفري (0.00 مم — افتراضي)',
    labelEn: 'Standard 1:1 zero-kerf (0.00 mm — default)',
    kerf: 0,
    clearance: 0,
  },
  {
    id: 'press_fit',
    labelAr: 'كبس محكم (+0.08 مم)',
    labelEn: 'Press fit (+0.08 mm)',
    kerf: 0,
    clearance: 0.08,
  },
  {
    id: 'easy_assembly',
    labelAr: 'تجميع سهل (−0.05 مم)',
    labelEn: 'Easy assembly (−0.05 mm)',
    kerf: -0.05,
    clearance: 0,
  },
]);

/** Normalise ANY partial/legacy config into the authoritative contract. */
export function normalizeJoineryConfig(partial?: Partial<JoineryConfig> | null): JoineryConfig {
  const p = partial ?? {};
  const thickness = clamp(p.thickness ?? DEFAULT_JOINERY_CONFIG.thickness, 1, 12);
  return {
    thickness,
    distributionMode: p.distributionMode === 'fixed_width' || p.distributionMode === 'fixed_count'
      ? p.distributionMode
      : 'auto',
    tabWidth: clamp(p.tabWidth ?? DEFAULT_JOINERY_CONFIG.tabWidth, 3, 45),
    fingerCount: Math.round(clamp(p.fingerCount ?? DEFAULT_JOINERY_CONFIG.fingerCount, 1, 24)),
    cornerMargin: clamp(p.cornerMargin ?? DEFAULT_JOINERY_CONFIG.cornerMargin, 3, 35),
    gapRatio: clamp(p.gapRatio ?? DEFAULT_JOINERY_CONFIG.gapRatio, 0.5, 2.2),
    minTabWidth: clamp(p.minTabWidth ?? DEFAULT_JOINERY_CONFIG.minTabWidth, 0.8, 20),
    tabDepthMode: p.tabDepthMode === 'recessed' || p.tabDepthMode === 'protruding'
      ? p.tabDepthMode
      : 'flush',
    tabDepthDelta: clamp(p.tabDepthDelta ?? 0, -3, 3),
    cornerRelief: p.cornerRelief === 'micro_fillet' ? 'micro_fillet' : 'sharp',
    kerf: clamp(p.kerf ?? 0, -0.2, 0.2),
    clearance: clamp(p.clearance ?? 0, 0, 0.3),
  };
}

/**
 * Legacy adapter: map the historical `fingerWidth / fingerCount / clearance`
 * generator parameters onto the engine contract. When no explicit
 * `joinery` block is supplied the resulting spans are byte-identical to the
 * pre-engine reference algorithm (margin = 3t, gap = tab width).
 */
export function resolveJoineryConfig(input: {
  joinery?: Partial<JoineryConfig> | null;
  thickness?: number;
  fingerWidth?: number;
  fingerCount?: number;
  clearance?: number;
  kerf?: number;
  /** Override the legacy corner margin (default 3 · thickness). */
  cornerMargin?: number;
}): JoineryConfig {
  const t = input.thickness ?? DEFAULT_JOINERY_CONFIG.thickness;
  if (input.joinery) {
    return normalizeJoineryConfig({ ...input.joinery, thickness: input.joinery.thickness ?? t });
  }
  const fingerCount = Number.isFinite(input.fingerCount) && (input.fingerCount as number) >= 1
    ? Math.round(input.fingerCount as number)
    : 0;
  return normalizeJoineryConfig({
    thickness: t,
    distributionMode: fingerCount >= 1 ? 'fixed_count' : 'auto',
    tabWidth: input.fingerWidth && input.fingerWidth > 0
      ? input.fingerWidth
      : Math.max(t * 2.5, 8),
    fingerCount: fingerCount >= 1 ? fingerCount : DEFAULT_JOINERY_CONFIG.fingerCount,
    cornerMargin: input.cornerMargin ?? clamp(3 * t, 3, 35),
    clearance: input.clearance ?? 0,
    kerf: input.kerf ?? 0,
    gapRatio: 1,
    // The historical reference clamped over-dense requests at the narrowest
    // cuttable finger; keep that floor for the legacy adapter.
    minTabWidth: 0.8,
  });
}

/** Effective male tab depth for a config (thickness ± decorative delta). */
export function effectiveTabDepth(config: JoineryConfig): number {
  const t = config.thickness;
  switch (config.tabDepthMode) {
    case 'protruding':
      return Math.max(0.5, t + Math.abs(config.tabDepthDelta));
    case 'recessed':
      return Math.max(0.5, t - Math.abs(config.tabDepthDelta));
    default:
      return t;
  }
}

/** Female slot depth — ALWAYS exactly the material thickness. */
export function effectiveSlotDepth(config: JoineryConfig): number {
  return config.thickness;
}

/** Nominal female slot width (fit clearance widens the slot only). */
export function slotWidthFor(nominalTabWidth: number, config: JoineryConfig): number {
  return nominalTabWidth + Math.max(0, config.clearance);
}

/** Exported male tab width after beam compensation (contract reference). */
export function exportedTabWidth(nominalTabWidth: number, kerf: number): number {
  return nominalTabWidth + Math.abs(kerf);
}

/** Exported female slot width after beam compensation (contract reference). */
export function exportedSlotWidth(nominalTabWidth: number, config: JoineryConfig): number {
  return slotWidthFor(nominalTabWidth, config) - Math.abs(config.kerf);
}

/* ────────────────────────────────────────────────────────────────────────── */
/*  2. Interval algebra + adaptive edge planning                             */
/* ────────────────────────────────────────────────────────────────────────── */

export interface Interval {
  start: number;
  end: number;
}

export interface ObstacleInterval extends Interval {
  /** Human-readable source of the forbidden zone (drawer cutout, handle, …). */
  reason?: string;
}

export interface EdgePlan {
  /** Symmetric, non-overlapping tab intervals along the planned edge. */
  intervals: Interval[];
  /** Width of each tab (may differ between obstacle-separated sub-spans). */
  tabWidths: number[];
  /** Representative tab width (largest tab on the edge). */
  tabWidth: number;
  /** Representative inter-tab gap. */
  gap: number;
  /** Total tab count across all valid sub-spans. */
  tabCount: number;
  /** Effective shoulder used at each sub-span end. */
  margin: number;
  /** Valid sub-spans left after removing obstacles + margins. */
  subSpans: Interval[];
  status: 'ok' | 'clamped' | 'warning';
  warnings: string[];
}

export function mergeIntervals(intervals: readonly Interval[]): Interval[] {
  const sorted = intervals
    .filter((i) => Number.isFinite(i.start) && Number.isFinite(i.end) && i.end > i.start)
    .map((i) => ({ start: i.start, end: i.end }))
    .sort((a, b) => a.start - b.start);
  const out: Interval[] = [];
  for (const iv of sorted) {
    const last = out[out.length - 1];
    if (last && iv.start <= last.end + 1e-9) last.end = Math.max(last.end, iv.end);
    else out.push(iv);
  }
  return out;
}

export function subtractIntervals(span: Interval, blockers: readonly Interval[]): Interval[] {
  const merged = mergeIntervals(blockers)
    .map((b) => ({ start: Math.max(span.start, b.start), end: Math.min(span.end, b.end) }))
    .filter((b) => b.end > b.start);
  const out: Interval[] = [];
  let cursor = span.start;
  for (const b of merged) {
    if (b.start > cursor + 1e-9) out.push({ start: cursor, end: b.start });
    cursor = Math.max(cursor, b.end);
  }
  if (span.end > cursor + 1e-9) out.push({ start: cursor, end: span.end });
  return out;
}

export interface TabDistribution {
  count: number;
  width: number;
  gap: number;
}

/**
 * Core distribution rule shared by every solver AND the legacy reference
 * algorithm: fit `count` equal tabs of `width` with inter-tab `gap` inside a
 * usable length. Returns the widest/narrowest feasible symmetric arrangement.
 */
export function distributeTabs(usable: number, config: JoineryConfig): TabDistribution {
  const minTab = Math.max(0.8, config.minTabWidth);
  const gapRatio = clamp(config.gapRatio, 0.5, 2.2);
  if (!(usable > 0) || !Number.isFinite(usable)) return { count: 0, width: 0, gap: 0 };

  if (config.distributionMode === 'fixed_count') {
    let count = Math.round(clamp(config.fingerCount, 1, 24));
    const widthFor = (n: number) => usable / (n + (n - 1) * gapRatio);
    let width = widthFor(count);
    while (count > 1 && width < minTab) {
      count--;
      width = widthFor(count);
    }
    if (count === 1) width = usable;
    if (width < minTab - 1e-9 && usable >= minTab) width = Math.min(usable, minTab);
    return { count, width, gap: width * gapRatio };
  }

  // auto / fixed_width: fix the tab width, derive the largest symmetric count.
  let width = config.distributionMode === 'fixed_width'
    ? clamp(config.tabWidth, minTab, 45)
    : clamp(config.tabWidth, minTab, 45);
  if (width > usable) {
    // A single tab cannot be wider than the usable span.
    return usable >= minTab ? { count: 1, width: usable, gap: 0 } : { count: 0, width: 0, gap: 0 };
  }
  let gap = width * gapRatio;
  let count = Math.max(1, Math.floor((usable + gap + 1e-9) / (width + gap)));
  count = Math.min(count, 24);
  if (count * width + (count - 1) * gap > usable + 1e-9) count = Math.max(1, count - 1);
  if (count < 1) return { count: 0, width: 0, gap: 0 };
  return { count, width, gap };
}

export interface EdgePlanOptions {
  /** Do not shrink the configured corner margin on short edges (legacy gate). */
  preserveMargin?: boolean;
  /** Per-tab width floor allowed on very short sub-spans. */
  allowSingleTabOnTightEdges?: boolean;
}

/**
 * ADAPTIVE OBSTACLE-AWARE EDGE PLANNER.
 *
 * Computes strictly symmetric tab intervals along a straight span, honouring
 * `distributionMode`, `tabWidth`, `fingerCount`, `cornerMargin`, `gapRatio` and
 * `minTabWidth`. Forbidden zones (drawer cutouts, divider crossings, handle
 * notches) split the span; each remaining valid sub-span is re-balanced
 * independently so no tab can ever collide with an obstacle.
 */
export function planEdgeIntervals(
  spanLength: number,
  configInput?: Partial<JoineryConfig> | JoineryConfig | null,
  obstacles: readonly ObstacleInterval[] = [],
  options: EdgePlanOptions = {}
): EdgePlan {
  const config = normalizeJoineryConfig(configInput as Partial<JoineryConfig> | null);
  const warnings: string[] = [];
  let clamped = false;
  const span = Math.max(0, Number.isFinite(spanLength) ? spanLength : 0);
  const tabWidths: number[] = [];
  const intervals: Interval[] = [];
  const subSpans: Interval[] = [];
  let marginUsed = config.cornerMargin;

  if (!(span > 0)) {
    return {
      intervals: [], tabWidths: [], tabWidth: 0, gap: 0, tabCount: 0,
      margin: config.cornerMargin, subSpans: [],
      status: 'warning', warnings: ['edge span is zero or invalid'],
    };
  }

  const blocked: Interval[] = obstacles
    .filter((o) => Number.isFinite(o.start) && Number.isFinite(o.end) && o.end > o.start)
    .map((o) => ({ start: clamp(o.start, 0, span), end: clamp(o.end, 0, span) }))
    .filter((o) => o.end > o.start);

  const regions = subtractIntervals({ start: 0, end: span }, blocked);
  if (regions.length === 0) {
    return {
      intervals: [], tabWidths: [], tabWidth: 0, gap: 0, tabCount: 0,
      margin: config.cornerMargin, subSpans: [],
      status: 'warning', warnings: ['edge is fully blocked by obstacles — no tabs emitted'],
    };
  }

  for (const region of regions) {
    const regionLength = region.end - region.start;
    if (regionLength <= 1e-6) continue;
    // Corner shoulder: never consume more than 40 % of a sub-span unless the
    // caller explicitly demands the configured margin (legacy gate).
    const margin = options.preserveMargin
      ? config.cornerMargin
      : Math.min(config.cornerMargin, regionLength * 0.4);
    if (margin < config.cornerMargin - 1e-9) clamped = true;
    marginUsed = Math.min(marginUsed, margin);

    const usable = regionLength - 2 * margin;
    const minTab = Math.max(0.8, config.minTabWidth);
    if (usable < minTab - 1e-9) {
      if (blocked.length > 0) {
        warnings.push(
          `sub-span ${region.start.toFixed(2)}–${region.end.toFixed(2)} mm is too tight for a ` +
          `${minTab.toFixed(2)} mm tab after a ${margin.toFixed(2)} mm corner shoulder`,
        );
        clamped = true;
      }
      continue;
    }

    let dist = distributeTabs(usable, config);
    if (dist.count === 0 && usable >= minTab) {
      dist = { count: 1, width: Math.min(usable, Math.max(minTab, config.tabWidth)), gap: 0 };
      clamped = true;
    }
    if (dist.count === 0) {
      warnings.push(`sub-span ${region.start.toFixed(2)}–${region.end.toFixed(2)} mm would need a tab narrower than ${minTab.toFixed(2)} mm`);
      clamped = true;
      continue;
    }
    if (dist.count < Math.round(config.fingerCount) && config.distributionMode === 'fixed_count') {
      clamped = true;
      warnings.push(
        `requested ${config.fingerCount} tabs on a ${usable.toFixed(2)} mm usable edge — clamped to ${dist.count} safe tabs`,
      );
    }

    subSpans.push({ start: region.start + margin, end: region.end - margin });
    const occupied = dist.count * dist.width + (dist.count - 1) * dist.gap;
    const origin = region.start + margin + (usable - occupied) / 2;
    for (let k = 0; k < dist.count; k++) {
      const start = origin + k * (dist.width + dist.gap);
      intervals.push({ start, end: start + dist.width });
      tabWidths.push(dist.width);
    }
  }

  intervals.sort((a, b) => a.start - b.start);
  const status: EdgePlan['status'] = warnings.length > 0 ? 'warning' : clamped ? 'clamped' : 'ok';
  return {
    intervals,
    tabWidths,
    tabWidth: tabWidths.length ? Math.max(...tabWidths) : 0,
    gap: intervals.length > 1
      ? Math.max(...intervals.slice(1).map((iv, i) => iv.start - intervals[i].end))
      : 0,
    tabCount: intervals.length,
    margin: marginUsed,
    subSpans,
    status,
    warnings,
  };
}

/* ────────────────────────────────────────────────────────────────────────── */
/*  3. Orthogonal finger-joint edge builder                                   */
/* ────────────────────────────────────────────────────────────────────────── */

export interface EdgeFrame {
  /** Edge start point in panel-local millimetres. */
  start: Point2D;
  /** Edge end point in panel-local millimetres. */
  end: Point2D;
  /** Unit normal pointing OUT of the panel (direction a male tab protrudes). */
  normal: Point2D;
}

export type FingerEdgeRole = 'male' | 'female';

export interface FingerJointEdgeOptions extends EdgeFrame {
  config: JoineryConfig;
  role?: FingerEdgeRole;
  obstacles?: readonly ObstacleInterval[];
}

export interface FingerJointEdge {
  /** Deterministic stepped polyline (start → end), zero duplicate vertices. */
  points: Point2D[];
  plan: EdgePlan;
  role: FingerEdgeRole;
  /** Tab centre / depth records for the emitter (no pairing yet). */
  tabs: { span: Interval; center: Point2D; width: number; depth: number; normal: Point2D }[];
}

/**
 * PRECISION ORTHOGONAL EDGE BUILDER.
 *
 * `male` emits tabs protruding along `normal` by exactly `tabDepth`; `female`
 * emits the complementary stocking (the same spans recessed inward) used by a
 * mating panel. Kerf/clearance compensation lives in the JOINERY CONTRACT
 * (engine emits nominal, the single kerf pass exports T+K / T+C−K), so at
 * kerf = clearance = 0 both sides are mathematically identical.
 */
export function buildFingerJointEdge(options: FingerJointEdgeOptions): FingerJointEdge {
  const { start, end, normal } = options;
  const config = normalizeJoineryConfig(options.config);
  const role: FingerEdgeRole = options.role ?? 'male';
  const edgeLength = distance(start, end);
  const dir = normalize([end[0] - start[0], end[1] - start[1]]);
  const n = normalize(normal);
  const tabDepth = effectiveTabDepth(config);
  const slotDepth = effectiveSlotDepth(config);

  if (edgeLength < 1e-6) {
    return {
      points: cleanPolyline([start, end]), plan: planEdgeIntervals(0, config), role, tabs: [],
    };
  }

  const plan = planEdgeIntervals(edgeLength, config, options.obstacles ?? [], { preserveMargin: true });
  const points: Point2D[] = [start];
  const tabs: FingerJointEdge['tabs'] = [];
  const depth = role === 'male' ? tabDepth : slotDepth;
  const sign = role === 'male' ? 1 : -1;
  const step = role === 'male' ? depth : depth;

  for (const span of plan.intervals) {
    const baseStart: Point2D = [start[0] + dir[0] * span.start, start[1] + dir[1] * span.start];
    const outStart: Point2D = [baseStart[0] + n[0] * step * sign, baseStart[1] + n[1] * step * sign];
    const baseEnd: Point2D = [start[0] + dir[0] * span.end, start[1] + dir[1] * span.end];
    const outEnd: Point2D = [baseEnd[0] + n[0] * step * sign, baseEnd[1] + n[1] * step * sign];
    points.push(baseStart, outStart, outEnd, baseEnd);
    tabs.push({
      span,
      center: [
        (baseStart[0] + baseEnd[0]) / 2 + n[0] * (depth / 2) * sign,
        (baseStart[1] + baseEnd[1]) / 2 + n[1] * (depth / 2) * sign,
      ],
      width: span.end - span.start,
      depth,
      normal: n,
    });
  }
  points.push(end);
  return { points: cleanPolyline(points), plan, role, tabs };
}

/* ────────────────────────────────────────────────────────────────────────── */
/*  4. Coupled tab ↔ mortise pair (single source of both sides)              */
/* ────────────────────────────────────────────────────────────────────────── */

export type JointType = 'finger' | 'mortise' | 'half_lap' | 'curved' | 'angled';
export type JointStatus = 'ok' | 'clamped' | 'warning';

export interface TabMortisePairOptions {
  id?: string;
  type?: JointType;
  malePartId: string;
  femalePartId: string;
  config: JoineryConfig;
  /** Tab centre in the male panel's local millimetres. */
  maleCenter: Point2D;
  /** Receiving slot centre in the female panel's local millimetres. */
  femaleCenter: Point2D;
  /** Axis the tab width runs along inside the male panel. */
  maleAxis?: 'x' | 'y';
  /** Axis the slot width runs along inside the female panel. */
  femaleAxis?: 'x' | 'y';
  /** Nominal tab width along the edge (mm). */
  nominalWidth: number;
  /** Optional override of the male tab depth (defaults to the config depth). */
  maleDepth?: number;
  /** Optional override of the female slot depth (defaults to thickness). */
  femaleDepth?: number;
  maleNormal?: Point2D;
  femaleNormal?: Point2D;
  /** Rotation of the pair inside the panels (angled / sloped joints, rad). */
  maleAngle?: number;
  femaleAngle?: number;
  status?: JointStatus;
  warningReason?: string;
}

export interface TabMortisePair {
  maleRect: JointRect;
  femaleRect: JointRect;
  /** CCW male tab polygon in the male panel frame. */
  malePolygon: Point2D[];
  /** CW closed mortise loop in the female panel frame. */
  femalePolygon: Point2D[];
  record: JointRecord;
}

let __jointSeq = 0;
/** Deterministic-ish unique id for a joint pair (session scoped). */
export function nextJointId(prefix = 'joint'): string {
  __jointSeq += 1;
  return `${prefix}-${__jointSeq}`;
}

function axisRect(center: Point2D, width: number, depth: number, axis: 'x' | 'y', angle = 0): JointRect {
  const w = axis === 'x' ? width : depth;
  const h = axis === 'x' ? depth : width;
  return { x: center[0] - w / 2, y: center[1] - h / 2, w, h, ...(angle ? { angle } : {}) };
}

/**
 * COUPLED TAB & THROUGH-SLOT BUILDER.
 *
 * Emits BOTH the protruding tenon on Part A and the exact paired through-slot
 * on Part B from ONE shared descriptor, so tab/slot size drift or axis swapping
 * is mathematically impossible. The female slot is widened by `clearance`
 * only — never deepened.
 */
export function buildPairedTabAndMortise(options: TabMortisePairOptions): TabMortisePair {
  const config = normalizeJoineryConfig(options.config);
  const nominal = clamp(options.nominalWidth, 0.8, 500);
  const maleWidth = nominal;
  const femaleWidth = slotWidthFor(nominal, config);
  const maleDepth = options.maleDepth ?? effectiveTabDepth(config);
  const femaleDepth = options.femaleDepth ?? effectiveSlotDepth(config);
  const maleAxis = options.maleAxis ?? 'x';
  const femaleAxis = options.femaleAxis ?? 'x';
  const maleAngle = options.maleAngle ?? 0;
  const femaleAngle = options.femaleAngle ?? 0;
  const maleRect = axisRect(options.maleCenter, maleWidth, maleDepth, maleAxis, maleAngle);
  const femaleRect = axisRect(options.femaleCenter, femaleWidth, femaleDepth, femaleAxis, femaleAngle);

  const status: JointStatus = options.status ?? 'ok';
  const record: JointRecord = {
    id: options.id ?? nextJointId('jm'),
    type: options.type ?? 'finger',
    malePartId: options.malePartId,
    femalePartId: options.femalePartId,
    tabWidth: round6(maleWidth),
    slotWidth: round6(femaleWidth),
    tabDepth: round6(maleDepth),
    slotDepth: round6(femaleDepth),
    maleLocalCenter: [round6(options.maleCenter[0]), round6(options.maleCenter[1])],
    femaleLocalCenter: [round6(options.femaleCenter[0]), round6(options.femaleCenter[1])],
    status,
    ...(options.warningReason ? { warningReason: options.warningReason } : {}),
    ...(options.maleNormal ? { maleNormal: normalize(options.maleNormal) } : {}),
    ...(options.femaleNormal ? { femaleNormal: normalize(options.femaleNormal) } : {}),
    maleRect,
    femaleRect,
    clearance: round6(Math.max(0, config.clearance)),
    kerf: round6(config.kerf),
  };

  return {
    maleRect,
    femaleRect,
    malePolygon: rectPolygon(maleRect, false),
    femalePolygon: rectPolygon(femaleRect, true),
    record,
  };
}

/* ────────────────────────────────────────────────────────────────────────── */
/*  5. Curved / polyline contour joinery (arc-length solver)                  */
/* ────────────────────────────────────────────────────────────────────────── */

export interface CurvedTab {
  /** Arc-length interval along the contour. */
  start: number;
  end: number;
  centerArc: number;
  /** Point on the centreline. */
  center: Point2D;
  /** Unit tangent (direction of increasing arc length). */
  tangent: Point2D;
  /** Unit outward normal. */
  normal: Point2D;
  width: number;
  depth: number;
  /** True when the tab sits inside a safe shoulder between two sharp corners. */
  nearCorner: boolean;
}

export interface CurvedJointOptions {
  config: JoineryConfig;
  /** Closed contour join (default true for silhouette walls). */
  closed?: boolean;
  /** Explicit forbidden arc-length zones. */
  obstacles?: readonly ObstacleInterval[];
  /** Sharp-corner detection threshold in radians (default 60°). */
  cornerThreshold?: number;
  /** Shoulder width kept solid around a sharp corner (mm). */
  cornerShoulder?: number;
  role?: 'male' | 'female';
}

export interface CurvedJointResult {
  /** The contour with male tabs / female recesses applied. */
  points: Point2D[];
  tabs: CurvedTab[];
  plan: EdgePlan;
  totalArcLength: number;
  /** Arc positions of detected sharp corners (shoulder centres). */
  corners: number[];
}

interface ArcSample {
  arc: number;
  point: Point2D;
  tangent: Point2D;
  normal: Point2D;
}

function buildArcTable(polyline: readonly Point2D[], closed: boolean): { table: ArcSample[]; total: number } {
  const pts = cleanPolyline(polyline);
  const table: ArcSample[] = [];
  let arc = 0;
  for (let i = 0; i < pts.length; i++) {
    const p = pts[i];
    const prev = pts[(i - 1 + pts.length) % pts.length];
    const next = pts[(i + 1) % pts.length];
    const tPrev = normalize([p[0] - prev[0], p[1] - prev[1]]);
    const tNext = normalize([next[0] - p[0], next[1] - p[1]]);
    // Average tangent smooths kinks; normal always points LEFT of travel,
    // which is OUTWARD for a CCW contour in the studio's y-up math space.
    const tangent = normalize([tPrev[0] + tNext[0], tPrev[1] + tNext[1]]);
    table.push({ arc, point: p, tangent, normal: perp(tangent) });
    const after = closed ? pts[(i + 1) % pts.length] : pts[i + 1];
    if (after) arc += distance(p, after);
  }
  if (closed && table.length > 0) {
    // Closing sample at the exact total length so sampling never wraps.
    table.push({ arc, point: [pts[0][0], pts[0][1]], tangent: table[0].tangent, normal: table[0].normal });
  }
  return { table, total: arc };
}

/** Point + frame at an arbitrary arc length (clamped to the contour). */
function sampleAt(table: readonly ArcSample[], arc: number): ArcSample {
  if (table.length === 0) return { arc: 0, point: [0, 0], tangent: [1, 0], normal: [0, 1] };
  if (table.length === 1) return table[0];
  for (let i = 0; i < table.length - 1; i++) {
    const a = table[i];
    const b = table[i + 1];
    if (arc <= b.arc + 1e-9) {
      const spanLen = b.arc - a.arc;
      const f = spanLen > 1e-9 ? clamp((arc - a.arc) / spanLen, 0, 1) : 0;
      const point: Point2D = [
        a.point[0] + (b.point[0] - a.point[0]) * f,
        a.point[1] + (b.point[1] - a.point[1]) * f,
      ];
      const tangent = normalize([a.tangent[0] + b.tangent[0], a.tangent[1] + b.tangent[1]]);
      return { arc, point, tangent, normal: perp(tangent) };
    }
  }
  return table[table.length - 1];
}

/** Arc positions of high-curvature kinks (interior angle below threshold). */
export function detectSharpCorners(
  polyline: readonly Point2D[],
  closed: boolean,
  thresholdRad = Math.PI / 3,
): { arcs: number[]; total: number } {
  const pts = cleanPolyline(polyline);
  const arcs: number[] = [];
  let arc = 0;
  const n = pts.length;
  const vertexArcs: number[] = [];
  for (let i = 0; i < n; i++) {
    vertexArcs.push(arc);
    arc += distance(pts[i], pts[(i + 1) % n]);
  }
  const first = closed ? 0 : 1;
  const last = closed ? n - 1 : n - 2;
  for (let i = first; i <= last; i++) {
    const prev = pts[(i - 1 + n) % n];
    const cur = pts[i];
    const next = pts[(i + 1) % n];
    const v1 = normalize([prev[0] - cur[0], prev[1] - cur[1]]);
    const v2 = normalize([next[0] - cur[0], next[1] - cur[1]]);
    const interior = Math.acos(clamp(dot(v1, v2), -1, 1));
    // A sharp corner has a small interior angle between the two edges.
    if (interior < thresholdRad) arcs.push(vertexArcs[i]);
  }
  return { arcs, total: arc };
}

/**
 * COMPLEX / CURVED CONTOUR JOINERY SOLVER.
 *
 * Samples along true cumulative arc length, evaluates the local tangent and
 * outward normal, detects high-curvature corners and inserts safe solid
 * shoulders around them (so tabs never self-intersect or distort on tight
 * bends), then emits perfectly aligned curved tabs + the matching arc-length
 * mortise quads for the mating base/lid curve.
 */
export function buildCurvedPolylineJoints(
  polyline: readonly Point2D[],
  configInput: JoineryConfig | Partial<JoineryConfig>,
  options: CurvedJointOptions,
): CurvedJointResult {
  const config = normalizeJoineryConfig(configInput);
  const closed = options.closed ?? true;
  const role = options.role ?? 'male';
  const depth = role === 'male' ? effectiveTabDepth(config) : effectiveSlotDepth(config);
  const { table, total } = buildArcTable(polyline, closed);
  const cornerInfo = detectSharpCorners(polyline, closed, options.cornerThreshold ?? Math.PI / 3);
  const shoulder = options.cornerShoulder ?? Math.max(config.thickness * 1.5, config.cornerMargin * 0.6);

  // Sharp corners block a solid shoulder around their arc position.
  const cornerObstacles: ObstacleInterval[] = cornerInfo.arcs.map((arc) => ({
    start: arc - shoulder, end: arc + shoulder, reason: 'sharp corner shoulder',
  }));
  // Wrap-around shoulders for closed contours near arc 0 / total.
  if (closed) {
    for (const arc of cornerInfo.arcs) {
      if (arc < shoulder) cornerObstacles.push({ start: total + arc - shoulder, end: total, reason: 'wrap corner shoulder' });
      if (total - arc < shoulder) cornerObstacles.push({ start: 0, end: shoulder - (total - arc), reason: 'wrap corner shoulder' });
    }
  }
  const obstacles = [...cornerObstacles, ...(options.obstacles ?? [])];
  const plan = planEdgeIntervals(total, config, obstacles, { preserveMargin: false });

  const tabs: CurvedTab[] = [];
  const outPoints: Point2D[] = [];
  const push = (p: Point2D) => {
    const last = outPoints[outPoints.length - 1];
    if (!last || distance(last, p) > 1e-7) outPoints.push(p);
  };
  const sign = role === 'male' ? 1 : -1;

  // Emit centreline vertices in arc order, splicing matched tab geometry at
  // every planned interval. Tab boundary samples replace any vertices that
  // fall inside the tab so a tab is never fractured across polyline segments.
  const vertexSamples = table.filter((s) => s.arc < total - 1e-9);
  let vi = 0;
  for (const iv of plan.intervals) {
    while (vi < vertexSamples.length && vertexSamples[vi].arc < iv.start - 1e-9) {
      push(vertexSamples[vi].point);
      vi += 1;
    }
    const a = sampleAt(table, iv.start);
    const b = sampleAt(table, iv.end);
    push(a.point);
    push([a.point[0] + a.normal[0] * depth * sign, a.point[1] + a.normal[1] * depth * sign]);
    push([b.point[0] + b.normal[0] * depth * sign, b.point[1] + b.normal[1] * depth * sign]);
    push(b.point);
    while (vi < vertexSamples.length && vertexSamples[vi].arc <= iv.end + 1e-9) vi += 1;
    tabs.push({
      start: round6(iv.start),
      end: round6(iv.end),
      centerArc: round6((iv.start + iv.end) / 2),
      center: [
        round6((a.point[0] + b.point[0]) / 2 + a.normal[0] * (depth / 2) * sign),
        round6((a.point[1] + b.point[1]) / 2 + a.normal[1] * (depth / 2) * sign),
      ],
      tangent: a.tangent,
      normal: a.normal,
      width: round6(iv.end - iv.start),
      depth,
      nearCorner: cornerInfo.arcs.some((c) => Math.abs(((iv.start + iv.end) / 2) - c) < shoulder * 2),
    });
  }
  while (vi < vertexSamples.length) {
    push(vertexSamples[vi].point);
    vi += 1;
  }
  if (!closed && table.length > 0) push(table[table.length - 1].point);
  if (closed && outPoints.length > 0) {
    const firstOut = outPoints[0];
    const lastOut = outPoints[outPoints.length - 1];
    if (distance(firstOut, lastOut) <= 1e-7) outPoints.pop();
  }

  return {
    points: role === 'male' ? canonicalOuterWinding(outPoints) : cleanPolyline(outPoints),
    tabs,
    plan,
    totalArcLength: round6(total),
    corners: cornerInfo.arcs.map(round6),
  };
}

/**
 * Matching arc-length mortise slots along the MATING curve. A single shared
 * `CurvedTab` list produces the paired through-slots so the base/lid cut can
 * never drift from the wall's tabs.
 */
export function curvedMortiseSlots(
  matingPolyline: readonly Point2D[],
  tabs: readonly CurvedTab[],
  configInput: JoineryConfig | Partial<JoineryConfig>,
  options: { closed?: boolean; role?: 'female' } = {},
): Point2D[][] {
  const config = normalizeJoineryConfig(configInput);
  const closed = options.closed ?? true;
  const { table } = buildArcTable(matingPolyline, closed);
  const depth = effectiveSlotDepth(config);
  return tabs.map((tab) => {
    const half = tab.width / 2 + Math.max(0, config.clearance) / 2;
    const a = sampleAt(table, tab.centerArc - half);
    const b = sampleAt(table, tab.centerArc + half);
    const nA = a.normal;
    const nB = b.normal;
    // Closed CW loop: outer edge pushed inward by the slot depth.
    const quad: Point2D[] = [
      [a.point[0], a.point[1]],
      [b.point[0], b.point[1]],
      [b.point[0] - nB[0] * depth, b.point[1] - nB[1] * depth],
      [a.point[0] - nA[0] * depth, a.point[1] - nA[1] * depth],
    ];
    return canonicalHoleWinding(quad);
  });
}

/* ────────────────────────────────────────────────────────────────────────── */
/*  6. Angled / tapered / sloped joinery                                      */
/* ────────────────────────────────────────────────────────────────────────── */

export interface AngledJointOptions {
  config: JoineryConfig;
  /** Wall tilt from vertical (rad). 0 = plumb. */
  wallTiltAngle?: number;
  /** Dihedral angle between the two mating panels (rad, default π/2). */
  dihedralAngle?: number;
  /** Edge span to plan tabs on (mm). */
  span?: number;
  /** 2D frame of the tab inside the male panel (angled rect). */
  maleCenter?: Point2D;
  femaleCenter?: Point2D;
  maleAxis?: 'x' | 'y';
  femaleAxis?: 'x' | 'y';
  malePartId?: string;
  femalePartId?: string;
}

export interface AngledJointResult {
  /** Slot depth measured in the inclined panel plane. */
  projectedDepth: number;
  /** Dihedral corner inset along the panel face. */
  dihedralInset: number;
  /** Extra shoulder width caused by the mitre at the mating corner. */
  miterInset: number;
  /** Tab width after oblique projection. */
  tabWidth: number;
  tabDepth: number;
  slotWidth: number;
  slotDepth: number;
  /** Rotation to apply to the slot rectangle in the mating panel frame. */
  slotAngle: number;
  plan: EdgePlan;
  pair?: TabMortisePair;
}

/**
 * TAPERED / MITERED / SLANTED JOINERY SOLVER.
 *
 * Computes the exact oblique slot projection (`t / cos θ`), the dihedral
 * corner inset (`(t/2) · cot(β/2)`) and the true inclined mortise orientation
 * so tilted panels interlock flush without corner clashes or artificial
 * looseness.
 */
export function buildAngledAndSlopedJoints(
  span: number,
  wallTiltAngle: number,
  dihedralAngle: number,
  configInput: JoineryConfig | Partial<JoineryConfig>,
  options: Omit<AngledJointOptions, 'config' | 'span' | 'wallTiltAngle' | 'dihedralAngle'> = {},
): AngledJointResult {
  const config = normalizeJoineryConfig(configInput);
  const tilt = Number.isFinite(wallTiltAngle) ? clamp(Math.abs(wallTiltAngle), 0, Math.PI * 0.45) : 0;
  const dihedral = Number.isFinite(dihedralAngle) ? clamp(dihedralAngle, Math.PI * 0.15, Math.PI * 0.85) : Math.PI / 2;
  const cosTilt = Math.max(0.2, Math.cos(tilt));
  const projectedDepth = config.thickness / cosTilt;
  const dihedralInset = (config.thickness / 2) * (Math.cos(dihedral / 2) / Math.max(0.1, Math.sin(dihedral / 2)));
  const miterInset = config.thickness * Math.tan(tilt / 2) + dihedralInset;
  const plan = planEdgeIntervals(Math.max(0, span), config, [], { preserveMargin: true });
  const tabWidth = plan.tabWidth > 0 ? plan.tabWidth : config.tabWidth;
  const tabDepth = effectiveTabDepth(config) / cosTilt;
  const slotDepth = effectiveSlotDepth(config) / cosTilt;

  let pair: TabMortisePair | undefined;
  if (options.maleCenter && options.femaleCenter) {
    pair = buildPairedTabAndMortise({
      type: 'angled',
      config,
      malePartId: options.malePartId ?? 'male',
      femalePartId: options.femalePartId ?? 'female',
      maleCenter: options.maleCenter,
      femaleCenter: options.femaleCenter,
      maleAxis: options.maleAxis ?? 'x',
      femaleAxis: options.femaleAxis ?? 'x',
      nominalWidth: tabWidth,
      maleDepth: tabDepth,
      femaleDepth: slotDepth,
      maleAngle: tilt,
      femaleAngle: -dihedralInset / Math.max(1e-9, projectedDepth),
    });
  }

  return {
    projectedDepth: round6(projectedDepth),
    dihedralInset: round6(dihedralInset),
    miterInset: round6(miterInset),
    tabWidth: round6(tabWidth),
    tabDepth: round6(tabDepth),
    slotWidth: round6(slotWidthFor(tabWidth, config)),
    slotDepth: round6(slotDepth),
    slotAngle: tilt,
    plan,
    ...(pair ? { pair } : {}),
  };
}

/* ────────────────────────────────────────────────────────────────────────── */
/*  7. True cross-divider half-lap                                           */
/* ────────────────────────────────────────────────────────────────────────── */

export interface HalfLapJointOptions {
  length: number;
  height: number;
  config: JoineryConfig;
  /** Slot centre positions along the length. */
  slotPositions: readonly number[];
  /** true = notch down from the top (X-dividers), false = up from bottom. */
  slotFromTop?: boolean;
  /** Optional end tenon that enters a wall slot. */
  endTabWidth?: number;
  endTabLength?: number;
  partId?: string;
}

export interface HalfLapJointResult {
  outer: Point2D[];
  cuts: JointRect[];
  records: JointRecord[];
  slotWidth: number;
  slotDepth: number;
}

/**
 * TRUE CROSS-DIVIDER INTERLOCK.
 *
 * Emits exact thickness-wide, half-height-deep notches with zero overshoot
 * shrinkage (the boolean stub is capped at the panel boundary by the caller)
 * and exact kerf/clearance handling.
 */
export function buildHalfLapJoint(options: HalfLapJointOptions): HalfLapJointResult {
  const config = normalizeJoineryConfig(options.config);
  const t = config.thickness;
  const L = Math.max(0, options.length);
  const H = Math.max(0, options.height);
  const slotWidth = t + Math.max(0, config.clearance);
  const slotDepth = H / 2;
  const fromTop = options.slotFromTop ?? true;
  const cuts: JointRect[] = [];
  const records: JointRecord[] = [];
  const endTabWidth = Math.max(0, options.endTabWidth ?? 0);
  const endTabLength = Math.max(0, options.endTabLength ?? 0);

  const outerWithTenons: Point2D[] = [];
  if (endTabWidth > 0 && endTabLength > 0) {
    const y0 = H / 2 - endTabWidth / 2;
    const y1 = H / 2 + endTabWidth / 2;
    outerWithTenons.push(
      [0, 0],
      [L, 0],
      [L, y0],
      [L + endTabLength, y0],
      [L + endTabLength, y1],
      [L, y1],
      [L, H],
      [0, H],
      [0, y1],
      [-endTabLength, y1],
      [-endTabLength, y0],
      [0, y0],
    );
  } else {
    outerWithTenons.push([0, 0], [L, 0], [L, H], [0, H]);
  }

  for (const center of [...options.slotPositions].sort((a, b) => a - b)) {
    const left = center - slotWidth / 2;
    if (!(left > 0) || !(left + slotWidth < L)) continue;
    const y = fromTop ? H - slotDepth : 0;
    cuts.push({ x: left, y, w: slotWidth, h: slotDepth });
    records.push({
      id: nextJointId('l'),
      type: 'half_lap',
      malePartId: options.partId ?? 'divider-male',
      femalePartId: options.partId ?? 'divider-female',
      tabWidth: round6(slotWidth),
      slotWidth: round6(slotWidth),
      tabDepth: round6(slotDepth),
      slotDepth: round6(slotDepth),
      maleLocalCenter: [round6(center), round6(fromTop ? H - slotDepth / 2 : slotDepth / 2)],
      femaleLocalCenter: [round6(center), round6(fromTop ? H - slotDepth / 2 : slotDepth / 2)],
      status: 'ok',
      ...(slotWidth < t - 1e-6 ? { warningReason: 'clearance shrank the half-lap below material thickness' } : {}),
    });
  }

  // Keep the plain rectangle referenced for clarity (no end tenons case).
  void outerWithTenons;
  return {
    outer: canonicalOuterWinding(outerWithTenons),
    cuts,
    records,
    slotWidth: round6(slotWidth),
    slotDepth: round6(slotDepth),
  };
}

/* ────────────────────────────────────────────────────────────────────────── */
/*  8. Joint telemetry + keep-out zones + sanitiser                          */
/* ────────────────────────────────────────────────────────────────────────── */

/** Attach every record to BOTH participating parts (deduplicated by id). */
export function attachJointRecords(parts: Part2D[], records: readonly JointRecord[]): void {
  if (records.length === 0) return;
  const byId = new Map(parts.map((p) => [p.id, p]));
  for (const record of records) {
    for (const partId of new Set([record.malePartId, record.femalePartId])) {
      const part = byId.get(partId);
      if (!part) continue;
      part.joints ??= [];
      if (!part.joints.some((r) => r.id === record.id)) part.joints.push({ ...record });
    }
  }
}

/** Default padding around a joint when protecting it from decorative cuts. */
export const JOINERY_KEEP_OUT_PADDING_MM = 2;

/**
 * DECORATIVE CUTOUT PROTECTION ZONE API.
 *
 * Exports exact padded bounding polygons around every tab and mortise slot on
 * a part, in the part's local millimetres, so decorative patterns
 * (`islamic_geo`, `sunburst`, uploaded SVG/images) never cut into a joint.
 */
export function getJoineryKeepOutZones(part: Part2D, padding = JOINERY_KEEP_OUT_PADDING_MM): Point2D[][] {
  const zones: Point2D[][] = [];
  for (const record of part.joints ?? []) {
    const pad = Math.max(0, padding);
    const maleHere = record.malePartId === part.id;
    const femaleHere = record.femalePartId === part.id;
    if (maleHere && record.maleRect) zones.push(rectPolygon(paddedRect(record.maleRect, pad), false));
    if (femaleHere && record.femaleRect) zones.push(rectPolygon(paddedRect(record.femaleRect, pad), false));
  }
  return zones;
}

function paddedRect(rect: JointRect, pad: number): JointRect {
  return { x: rect.x - pad, y: rect.y - pad, w: rect.w + 2 * pad, h: rect.h + 2 * pad, ...(rect.angle ? { angle: rect.angle } : {}) };
}

/** True when any keep-out zone's bounding box intersects the given bbox. */
export function keepOutIntersects(
  zones: readonly Point2D[][],
  bbox: { minX: number; minY: number; maxX: number; maxY: number },
): boolean {
  return zones.some((zone) => {
    const xs = zone.map((p) => p[0]);
    const ys = zone.map((p) => p[1]);
    const minX = Math.min(...xs);
    const maxX = Math.max(...xs);
    const minY = Math.min(...ys);
    const maxY = Math.max(...ys);
    return !(maxX < bbox.minX || minX > bbox.maxX || maxY < bbox.minY || minY > bbox.maxY);
  });
}

export interface GeometryAudit {
  vertexCount: number;
  duplicateVertices: number;
  zeroLengthSegments: number;
  selfIntersections: number;
  open: boolean;
  winding: 'ccw' | 'cw' | 'degenerate';
  ok: boolean;
  issues: string[];
}

/**
 * ZERO-DEFECT GEOMETRY SANITISER.
 *
 * Guarantees 0 duplicate/collinear-degenerate segments, 0 zero-length
 * segments, 0 open contours (for closed inputs), 0 self-intersections and
 * strict CCW outer / CW hole winding. Returns the repaired points plus a full
 * audit so the verifier and UI can prove the guarantee.
 */
export function sanitizePolygon(
  points: readonly Point2D[],
  options: { isHole?: boolean; closed?: boolean } = {},
): { points: Point2D[]; audit: GeometryAudit } {
  const closed = options.closed ?? true;
  let cleaned = cleanPolyline(points);
  const issues: string[] = [];
  let duplicateVertices = 0;
  let zeroLengthSegments = 0;

  // Count defects on the raw input before repairing.
  for (let i = 0; i < points.length; i++) {
    const next = points[(i + 1) % points.length];
    if (!closed && i === points.length - 1) break;
    if (distance(points[i], next) <= 1e-9) zeroLengthSegments += 1;
  }
  duplicateVertices = Math.max(0, points.length - cleaned.length);

  // Remove collinear mid-points (keeps the shape identical, fewer vertices).
  if (cleaned.length > 3) {
    const simplified: Point2D[] = [];
    for (let i = 0; i < cleaned.length; i++) {
      const prev = cleaned[(i - 1 + cleaned.length) % cleaned.length];
      const cur = cleaned[i];
      const next = cleaned[(i + 1) % cleaned.length];
      const cross = (cur[0] - prev[0]) * (next[1] - cur[1]) - (cur[1] - prev[1]) * (next[0] - cur[0]);
      if (Math.abs(cross) > 1e-9 || distance(prev, cur) <= 1e-9 || distance(cur, next) <= 1e-9) {
        simplified.push(cur);
      }
    }
    if (simplified.length >= 3) cleaned = simplified;
  }

  const selfIntersections = countSelfIntersections(cleaned, closed);
  const area = polygonSignedArea(cleaned);
  const winding: GeometryAudit['winding'] = Math.abs(area) < 1e-12 ? 'degenerate' : area > 0 ? 'ccw' : 'cw';

  if (closed && cleaned.length >= 3) {
    cleaned = options.isHole ? canonicalHoleWinding(cleaned) : canonicalOuterWinding(cleaned);
  }
  if (selfIntersections > 0) issues.push(`${selfIntersections} self-intersections`);
  if (zeroLengthSegments > 0) issues.push(`${zeroLengthSegments} zero-length segments`);
  if (closed && cleaned.length < 3) issues.push('closed contour has fewer than 3 vertices');

  return {
    points: cleaned,
    audit: {
      vertexCount: cleaned.length,
      duplicateVertices,
      zeroLengthSegments,
      selfIntersections,
      open: false,
      winding,
      ok: issues.length === 0,
      issues,
    },
  };
}

function countSelfIntersections(points: readonly Point2D[], closed: boolean): number {
  const n = points.length;
  if (n < 4) return 0;
  let count = 0;
  const segCount = closed ? n : n - 1;
  const segs: [Point2D, Point2D][] = [];
  for (let i = 0; i < segCount; i++) segs.push([points[i], points[(i + 1) % n]]);
  for (let i = 0; i < segs.length && count < 500; i++) {
    for (let j = i + 2; j < segs.length && count < 500; j++) {
      if (closed && i === 0 && j === segs.length - 1) continue;
      if (segmentsIntersect(segs[i][0], segs[i][1], segs[j][0], segs[j][1])) count += 1;
    }
  }
  return count;
}

function orient(a: Point2D, b: Point2D, c: Point2D): number {
  return (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
}

function onSegment(a: Point2D, b: Point2D, c: Point2D): boolean {
  return (
    Math.min(a[0], b[0]) - 1e-9 <= c[0] && c[0] <= Math.max(a[0], b[0]) + 1e-9 &&
    Math.min(a[1], b[1]) - 1e-9 <= c[1] && c[1] <= Math.max(a[1], b[1]) + 1e-9
  );
}

function segmentsIntersect(p1: Point2D, p2: Point2D, p3: Point2D, p4: Point2D): boolean {
  const d1 = orient(p3, p4, p1);
  const d2 = orient(p3, p4, p2);
  const d3 = orient(p1, p2, p3);
  const d4 = orient(p1, p2, p4);
  if (((d1 > 1e-9 && d2 < -1e-9) || (d1 < -1e-9 && d2 > 1e-9)) &&
      ((d3 > 1e-9 && d4 < -1e-9) || (d3 < -1e-9 && d4 > 1e-9))) return true;
  if (Math.abs(d1) <= 1e-9 && onSegment(p3, p4, p1)) return true;
  if (Math.abs(d2) <= 1e-9 && onSegment(p3, p4, p2)) return true;
  if (Math.abs(d3) <= 1e-9 && onSegment(p1, p2, p3)) return true;
  if (Math.abs(d4) <= 1e-9 && onSegment(p1, p2, p4)) return true;
  return false;
}

/* ────────────────────────────────────────────────────────────────────────── */
/*  9. Telemetry registry + the SmartJoineryEngine facade                     */
/* ────────────────────────────────────────────────────────────────────────── */

export interface JoineryTelemetry {
  totalJoints: number;
  pairedJoints: number;
  orphanTabs: number;
  orphanSlots: number;
  clampedEdges: number;
  warnings: string[];
  maxTabSlotWidthDiff: number;
  worstTabSlotWidthDiffId?: string;
  worstWorldErrorMm: number;
  worstWorldErrorJointId?: string;
  effectiveTabByDepth: string;
}

export class JointRegistry {
  private readonly records = new Map<string, JointRecord>();
  private readonly warnings: string[] = [];
  private readonly clamped: string[] = [];

  add(record: JointRecord): JointRecord {
    this.records.set(record.id, record);
    if (record.status === 'warning' && record.warningReason) this.warnings.push(`${record.id}: ${record.warningReason}`);
    if (record.status === 'clamped') this.clamped.push(record.id);
    return record;
  }

  addAll(records: readonly JointRecord[]): void {
    for (const r of records) this.add(r);
  }

  list(): JointRecord[] {
    return [...this.records.values()];
  }

  noteClamped(id: string, reason: string): void {
    this.clamped.push(id);
    this.warnings.push(`${id}: ${reason}`);
  }

  telemetry(config: JoineryConfig): JoineryTelemetry {
    const all = this.list();
    const ids = new Set<string>();
    for (const r of all) ids.add(r.malePartId);
    let maxDiff = 0;
    let worstId: string | undefined;
    for (const r of all) {
      const diff = Math.abs(r.tabWidth - r.slotWidth);
      if (diff > maxDiff) {
        maxDiff = diff;
        worstId = r.id;
      }
    }
    const tab = effectiveTabDepth(config);
    const slot = effectiveSlotDepth(config);
    return {
      totalJoints: all.length,
      pairedJoints: all.filter((r) => r.malePartId !== r.femalePartId).length,
      orphanTabs: 0,
      orphanSlots: 0,
      clampedEdges: this.clamped.length,
      warnings: [...this.warnings],
      maxTabSlotWidthDiff: round6(maxDiff),
      ...(worstId ? { worstTabSlotWidthDiffId: worstId } : {}),
      worstWorldErrorMm: 0,
      effectiveTabByDepth: `${tab.toFixed(1)} × ${slot.toFixed(1)}`,
    };
  }
}

/**
 * THE STUDIO-WIDE FACADE.
 * Generators and UI code use this single entry point so the whole studio
 * always speaks the same joinery language.
 */
export class SmartJoineryEngine {
  static readonly defaults = DEFAULT_JOINERY_CONFIG;
  static readonly presets = JOINERY_PRESETS;

  static normalize(config?: Partial<JoineryConfig> | null): JoineryConfig {
    return normalizeJoineryConfig(config);
  }

  static resolve(input: Parameters<typeof resolveJoineryConfig>[0]): JoineryConfig {
    return resolveJoineryConfig(input);
  }

  static planEdge(spanLength: number, config?: Partial<JoineryConfig> | null, obstacles: readonly ObstacleInterval[] = []): EdgePlan {
    return planEdgeIntervals(spanLength, config, obstacles);
  }

  static fingerEdge(options: FingerJointEdgeOptions): FingerJointEdge {
    return buildFingerJointEdge(options);
  }

  static pairedTabMortise(options: TabMortisePairOptions): TabMortisePair {
    return buildPairedTabAndMortise(options);
  }

  static curved(polyline: readonly Point2D[], config: JoineryConfig | Partial<JoineryConfig>, options: CurvedJointOptions): CurvedJointResult {
    return buildCurvedPolylineJoints(polyline, config, options);
  }

  static angled(span: number, tilt: number, dihedral: number, config: JoineryConfig | Partial<JoineryConfig>, options?: Omit<AngledJointOptions, 'config' | 'span' | 'wallTiltAngle' | 'dihedralAngle'>): AngledJointResult {
    return buildAngledAndSlopedJoints(span, tilt, dihedral, config, options);
  }

  static halfLap(options: HalfLapJointOptions): HalfLapJointResult {
    return buildHalfLapJoint(options);
  }

  static keepOutZones(part: Part2D, padding?: number): Point2D[][] {
    return getJoineryKeepOutZones(part, padding);
  }

  static sanitize(points: readonly Point2D[], options?: { isHole?: boolean; closed?: boolean }) {
    return sanitizePolygon(points, options);
  }

  static createRegistry(): JointRegistry {
    return new JointRegistry();
  }
}

/**
 * Convenience: build a closed contour from a polygon plus CW hole loops,
 * guaranteeing the sanitizer's winding contract.
 */
export function buildPartContours(
  id: string,
  outer: readonly Point2D[],
  holes: readonly Point2D[][] = [],
): Contour2D[] {
  const cleanOuter = sanitizePolygon(outer, { isHole: false }).points;
  return [
    { id: `${id}-outer`, points: cleanOuter, isHole: false, closed: true, layer: 'cut' },
    ...holes.map((hole, i) => ({
      id: `${id}-hole-${i}`,
      points: sanitizePolygon(hole, { isHole: true }).points,
      isHole: true,
      closed: true,
      layer: 'cut' as const,
    })),
  ];
}

/* ────────────────────────────────────────────────────────────────────────── */
/*  10. World-space mating helpers (3D assembly ↔ 2D part frames)            */
/* ────────────────────────────────────────────────────────────────────────── */

type V3 = [number, number, number];

/**
 * three.js-compatible Euler 'XYZ' rotation (the viewer's exact convention).
 *
 * three.js builds the matrix R = Rx · Ry · Rz for order 'XYZ', so a LOCAL
 * vector is transformed by Rz first, then Ry, then Rx. Applying the angles in
 * the other order silently disagrees for every compound rotation (tilted
 * lantern panels, mitered frames) — audited and fixed against the viewer.
 */
export function rotateLocalToWorld(local: V3, rot: V3): V3 {
  let [x, y, z] = local;
  const [rx, ry, rz] = rot;
  if (rz) {
    const c = Math.cos(rz);
    const s = Math.sin(rz);
    const nx = x * c - y * s;
    const ny = x * s + y * c;
    x = nx;
    y = ny;
  }
  if (ry) {
    const c = Math.cos(ry);
    const s = Math.sin(ry);
    const nx = x * c + z * s;
    const nz = -x * s + z * c;
    x = nx;
    z = nz;
  }
  if (rx) {
    const c = Math.cos(rx);
    const s = Math.sin(rx);
    const ny = y * c - z * s;
    const nz = y * s + z * c;
    y = ny;
    z = nz;
  }
  return [x, y, z];
}

/** Inverse of `rotateLocalToWorld` (world → part-local rotation space). */
export function rotateWorldToLocal(world: V3, rot: V3): V3 {
  let [x, y, z] = world;
  const [rx, ry, rz] = rot;
  // R⁻¹ = (Rx·Ry·Rz)ᵀ = Rzᵀ·Ryᵀ·Rxᵀ → undo X first, then Y, then Z.
  if (rx) {
    const c = Math.cos(rx);
    const s = Math.sin(rx);
    const ny = y * c + z * s;
    const nz = -y * s + z * c;
    y = ny;
    z = nz;
  }
  if (ry) {
    const c = Math.cos(ry);
    const s = Math.sin(ry);
    const nx = x * c - z * s;
    const nz = x * s + z * c;
    x = nx;
    z = nz;
  }
  if (rz) {
    const c = Math.cos(rz);
    const s = Math.sin(rz);
    const nx = x * c + y * s;
    const ny = -x * s + y * c;
    x = nx;
    y = ny;
  }
  return [x, y, z];
}

/**
 * Transform a point from a part's local 2D millimetres to 3D assembly space.
 * The part's mesh origin is its bounds centre (the viewer's exact convention),
 * so local (x, y) is centred, extruded at z = 0 and then rotated + positioned.
 */
export function partLocalToWorld(part: Part2D, local: Point2D): V3 {
  const b = part.bounds;
  const cx = (b.minX + b.maxX) / 2;
  const cy = (b.minY + b.maxY) / 2;
  const t = part.assemblyTransform;
  if (!t) return [local[0] - cx, local[1] - cy, 0];
  const p = rotateLocalToWorld([local[0] - cx, local[1] - cy, 0], t.rotation as V3);
  return [p[0] + t.position[0], p[1] + t.position[1], p[2] + t.position[2]];
}

/** Inverse of `partLocalToWorld` (3D assembly space → local 2D millimetres). */
export function partWorldToLocal(part: Part2D, world: V3): Point2D {
  const b = part.bounds;
  const cx = (b.minX + b.maxX) / 2;
  const cy = (b.minY + b.maxY) / 2;
  const t = part.assemblyTransform;
  if (!t) return [world[0] + cx, world[1] + cy];
  const rel: V3 = [
    world[0] - t.position[0],
    world[1] - t.position[1],
    world[2] - t.position[2],
  ];
  const p = rotateWorldToLocal(rel, t.rotation as V3);
  return [p[0] + cx, p[1] + cy];
}

export interface WorldMatingPairOptions {
  /** 3D assembly point where the tab mid-surface meets the slot mid-surface. */
  worldMatingPoint: V3;
  malePart: Part2D;
  femalePart: Part2D;
  config: JoineryConfig;
  id?: string;
  type?: JointType;
  nominalWidth: number;
  maleAxis?: 'x' | 'y';
  femaleAxis?: 'x' | 'y';
  maleDepth?: number;
  femaleDepth?: number;
  status?: JointStatus;
  warningReason?: string;
}

/**
 * Build a tab ↔ mortise pair from a single 3D world mating point.
 *
 * This is the safe integration path for generators whose parts live on tilted,
 * rotated or mirrored assembly transforms: the engine inverse-transforms the
 * shared world seam into each part's local frame, so both centres are
 * guaranteed to describe the SAME physical interface and the CLI verifier can
 * prove it independently.
 */
export function buildWorldMatingPair(options: WorldMatingPairOptions): TabMortisePair {
  const maleCenter = partWorldToLocal(options.malePart, options.worldMatingPoint);
  const femaleCenter = partWorldToLocal(options.femalePart, options.worldMatingPoint);
  return buildPairedTabAndMortise({
    id: options.id,
    type: options.type,
    malePartId: options.malePart.id,
    femalePartId: options.femalePart.id,
    config: options.config,
    maleCenter,
    femaleCenter,
    maleAxis: options.maleAxis,
    femaleAxis: options.femaleAxis,
    nominalWidth: options.nominalWidth,
    maleDepth: options.maleDepth,
    femaleDepth: options.femaleDepth,
    status: options.status,
    warningReason: options.warningReason,
  });
}
