/**
 * DeskOrganizer — native parametric modular desk / file / drawer / pen
 * organizer generator.
 *
 * `مولد منظم المكتب والملفات` — a real manufacturing generator built on the
 * strict 1:1 zero-kerf CAD core: every contour is CLOSED, outer contours are
 * CCW, holes are CW, and NO kerf/clearance offset is applied to fixed joints.
 * Only genuinely sliding parts (the pull-out drawers against their bays) carry
 * explicit, isolated running clearances.
 *
 * ── World model ────────────────────────────────────────────────────────────
 *   +X = width (left → right), +Y = up, +Z = depth (back → front).
 *   X ∈ [-W/2, W/2], Y ∈ [0, H], Z ∈ [-D/2, +D/2].
 *
 *   Base plate     Y ∈ [0, t]              — full W × D, notched for wall tabs
 *   Back wall      Z ∈ [-D/2, -D/2 + t]    — between the outer walls
 *   Outer walls    X ∈ [∓W/2, ∓W/2 ± t]    — the exact sloped profile panel
 *   Dividers       t-thick profile panels  — identical sloped silhouette
 *   Shelves        Y ∈ [y, y + t]          — depth auto-derived from D(z)
 *   Lip            front of the file bays  — low retaining wall
 *
 * ── The single depth function ──────────────────────────────────────────────
 *   `profileDepthAtZ(z)` is THE authoritative front-edge law. Every vertical
 *   wall (outer + every internal divider) is cut to that exact curve, every
 *   shelf takes its depth from it, and every drawer bay takes its clear depth
 *   from the minimum of the curve across the bay's height. Nothing else invents
 *   a depth.
 *
 *   The curve is FLAT (= full `depth`) from z = 0 to `plateauZ`, then falls to
 *   `topDepth = topDepthRatio · depth` at z = H. Keeping the plateau exactly
 *   `frontLipHeight + t` tall is what lets the front retaining lip sit flush
 *   inside the walls instead of poking out through the sloped edge.
 *
 * ── Joint contract (fixed wood-to-wood) ────────────────────────────────────
 *   Every fixed joint is a protruding tab of cross-section `tabW × t` entering
 *   a mortise of EXACTLY `tabW × t` (kerf = 0, clearance = 0,
 *   |tab − slot| = 0.000 mm). Mortises are closed interior holes when fully
 *   inside the host, or open notches on the host edge (with a 1 mm boolean
 *   overcut that is trimmed at the boundary and therefore invisible).
 *
 * ── Sliding contract (drawers ONLY) ───────────────────────────────────────
 *   side 1.0 mm per side, top 1.5 mm, rear stop 1.5 mm. Each drawer is a
 *   five-piece interlocked box (bottom + front + back + left + right) whose
 *   own joints are fixed 0 mm, plus the selected handle parts. Every panel
 *   carries `meta.drawerId` / `meta.slideDirection` / `meta.maxSlideDistance`
 *   (0.70 × drawer depth) so the 3D viewer can click-to-open it as one unit.
 */

import type { Contour2D, JoineryConfig, JointRecord, Part2D, Point2D } from '../types';
import { canonicalOuter, cleanPolygon } from '../joint-solver';
import {
  attachJointRecords,
  buildAngledAndSlopedJoints,
  buildWorldMatingPair,
  partLocalToWorld,
  planEdgeIntervals,
  resolveJoineryConfig,
} from '../joinery-engine';
import { makePart, subtractRects, unionRects } from '../variant-kit';

// ─────────────────────────────────────────────────────────────────────────────
//  Public types
// ─────────────────────────────────────────────────────────────────────────────

export type DeskOrganizerSideProfile = 'sloped_stepped' | 'sloped_straight' | 'curved_arch';
export type DeskOrganizerSidePattern = 'islamic_geo' | 'chevron' | 'plain';
export type DeskOrganizerFileBaySide = 'right' | 'left';
export type DeskOrganizerDrawerHandleStyle = 'finger_notch' | 'cross_knob' | 'bar_pull';
export type DeskOrganizerBottomDrawerSpan = 'shelves_only' | 'full_width';
export type DeskOrganizerPenMode = 'top_rear' | 'front_cup' | 'slanted_grid' | 'none';

export interface DeskOrganizerOptions {
  width: number;
  depth: number;
  height: number;
  thickness: number;

  sideProfile?: DeskOrganizerSideProfile;
  topDepthRatio?: number;
  frontLipHeight?: number;
  includeFeet?: boolean;

  fileBayCount?: number;
  fileBaySide?: DeskOrganizerFileBaySide;
  fileBayWidth?: number;

  shelfCount?: number;
  shelfCols?: 1 | 2;
  shelfAsDrawer?: boolean[];

  bottomDrawerCount?: number;
  bottomDrawerHeight?: number;
  bottomDrawerSpan?: DeskOrganizerBottomDrawerSpan;
  drawerHandleStyle?: DeskOrganizerDrawerHandleStyle;

  penStorageMode?: DeskOrganizerPenMode;
  penCompartments?: number;
  penGridCols?: number;
  penGridRows?: number;

  sidePattern?: DeskOrganizerSidePattern;

  /** 3D-only kinematic preview (0…1). Never affects 2D / DXF geometry. */
  drawerPreview?: number;

  tabWidth?: number;

  /** Per-side MOVING drawer clearance (0.5–2.5 mm, default 1.0). */
  drawerSideClearance?: number;

  /**
   * SmartJoineryEngine configuration — the ONE studio-wide joinery contract.
   *
   * When supplied it drives every FIXED structural joint (base ↔ wall, back ↔
   * wall, wall ↔ divider, wall ↔ shelf, slanted pen slats) through the engine
   * solvers. When absent the historical hard-coded finger distribution is
   * preserved byte-for-byte.
   *
   * It NEVER touches `DESK_ORGANIZER_DRAWER_CLEARANCES`: those 1.0 / 1.5 / 1.5
   * mm values are MOVING clearances for a sliding drawer, not wood joints.
   */
  joinery?: Partial<JoineryConfig>;
}

/** Explicit running clearances — the ONLY non-zero clearances in the model. */
export const DESK_ORGANIZER_DRAWER_CLEARANCES = {
  side: 1.0,
  top: 1.5,
  back: 1.5,
} as const;

/** Fixed wood-to-wood joints are pinned at exactly zero. */
export const DESK_ORGANIZER_FIXED_CLEARANCE_MM = 0;
export const DESK_ORGANIZER_KERF_MM = 0;
/** Boolean overcut for open edge notches (trimmed at the boundary). */
export const DESK_ORGANIZER_NOTCH_OVERCUT_MM = 1;

/** Storage angle of the slanted pen grid (degrees, back slopes DOWN). */
export const DESK_ORGANIZER_PEN_GRID_ANGLE_DEG = 18;

const DEG = Math.PI / 180;
const SLANT = DESK_ORGANIZER_PEN_GRID_ANGLE_DEG * DEG;

const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));
const clampInt = (v: number, lo: number, hi: number) => clamp(Math.round(v), lo, hi);

const MIN_SHELF_ZONE_CLEAR_MM = 110;
const TAB_ROOT = 0.6;
const PATTERN_MARGIN_MM = 5;
const FEET_ARCH_H_MM = 12;

// ─────────────────────────────────────────────────────────────────────────────
//  Pure geometry helpers
// ─────────────────────────────────────────────────────────────────────────────

function rectPts(x: number, y: number, w: number, h: number): Point2D[] {
  return [
    [x, y],
    [x + w, y],
    [x + w, y + h],
    [x, y + h],
  ];
}

function rotatedRectPts(cx: number, cy: number, w: number, h: number, angleRad: number): Point2D[] {
  const c = Math.cos(angleRad);
  const s = Math.sin(angleRad);
  const hw = w / 2;
  const hh = h / 2;
  const local: Point2D[] = [
    [-hw, -hh],
    [hw, -hh],
    [hw, hh],
    [-hw, hh],
  ];
  return local.map(([lx, ly]) => [cx + lx * c - ly * s, cy + lx * s + ly * c] as Point2D);
}

function circlePts(cx: number, cy: number, r: number, segments = 48): Point2D[] {
  const pts: Point2D[] = [];
  const n = Math.max(8, segments);
  for (let i = 0; i < n; i++) {
    const a = (2 * Math.PI * i) / n;
    pts.push([cx + r * Math.cos(a), cy + r * Math.sin(a)]);
  }
  return pts;
}

function holeOf(id: string, pts: Point2D[]): Contour2D {
  return {
    id,
    points: canonicalOuter(cleanPolygon(pts)).reverse(),
    isHole: true,
    closed: true,
    layer: 'cut',
  };
}

interface Box2D {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
  width: number;
  height: number;
}

function bboxOf(pts: readonly Point2D[]): Box2D {
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const [x, y] of pts) {
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
  }
  return { minX, minY, maxX, maxY, width: maxX - minX, height: maxY - minY };
}

function pointInPoly(p: Point2D, poly: readonly Point2D[]): boolean {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, yi] = poly[i];
    const [xj, yj] = poly[j];
    if (yi > p[1] !== yj > p[1] && p[0] < ((xj - xi) * (p[1] - yi)) / (yj - yi) + xi) {
      inside = !inside;
    }
  }
  return inside;
}

function distPointSeg(p: Point2D, a: Point2D, b: Point2D): number {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const len2 = dx * dx + dy * dy;
  if (len2 < 1e-12) return Math.hypot(p[0] - a[0], p[1] - a[1]);
  const t = clamp(((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / len2, 0, 1);
  return Math.hypot(p[0] - (a[0] + dx * t), p[1] - (a[1] + dy * t));
}

function distPointPolyBoundary(p: Point2D, poly: readonly Point2D[]): number {
  let best = Infinity;
  for (let i = 0; i < poly.length; i++) {
    const d = distPointSeg(p, poly[i], poly[(i + 1) % poly.length]);
    if (d < best) best = d;
  }
  return best;
}

function boxesOverlapPadded(a: Box2D, b: Box2D, pad: number): boolean {
  return (
    a.minX - pad <= b.maxX &&
    a.maxX + pad >= b.minX &&
    a.minY - pad <= b.maxY &&
    a.maxY + pad >= b.minY
  );
}

function starPts(cx: number, cy: number, rOuter: number, points: number, rotDeg = 0): Point2D[] {
  const rInner = rOuter * 0.52;
  const pts: Point2D[] = [];
  const n = points * 2;
  for (let i = 0; i < n; i++) {
    const a = (rotDeg + (360 * i) / n) * DEG;
    const r = i % 2 === 0 ? rOuter : rInner;
    pts.push([cx + r * Math.cos(a), cy + r * Math.sin(a)]);
  }
  return pts;
}

/** Plus (cross) outline centred on (cx, cy): arm span `s`, arm width `w`. */
function plusPts(cx: number, cy: number, s: number, w: number): Point2D[] {
  const h = s / 2;
  const a = w / 2;
  return cleanPolygon([
    [cx - a, cy - h],
    [cx + a, cy - h],
    [cx + a, cy - a],
    [cx + h, cy - a],
    [cx + h, cy + a],
    [cx + a, cy + a],
    [cx + a, cy + h],
    [cx - a, cy + h],
    [cx - a, cy + a],
    [cx - h, cy + a],
    [cx - h, cy - a],
    [cx - a, cy - a],
  ]);
}

// ─────────────────────────────────────────────────────────────────────────────
//  Resolved options
// ─────────────────────────────────────────────────────────────────────────────

export interface ResolvedDeskOrganizerOptions {
  width: number;
  depth: number;
  height: number;
  thickness: number;
  sideProfile: DeskOrganizerSideProfile;
  topDepthRatio: number;
  frontLipHeight: number;
  includeFeet: boolean;
  fileBayCount: number;
  fileBaySide: DeskOrganizerFileBaySide;
  fileBayWidth: number;
  shelfCount: number;
  shelfCols: number;
  shelfAsDrawer: boolean[];
  bottomDrawerCount: number;
  bottomDrawerHeight: number;
  bottomDrawerSpan: DeskOrganizerBottomDrawerSpan;
  drawerHandleStyle: DeskOrganizerDrawerHandleStyle;
  drawerSideClearance: number;
  penStorageMode: DeskOrganizerPenMode;
  penCompartments: number;
  penGridCols: number;
  penGridRows: number;
  sidePattern: DeskOrganizerSidePattern;
  drawerPreview: number;
  tabWidth: number;
}

export function resolveDeskOrganizerOptions(
  opts: DeskOrganizerOptions
): ResolvedDeskOrganizerOptions {
  const thickness = opts.thickness > 0 ? opts.thickness : 2.6;
  const shelfCount = clampInt(opts.shelfCount ?? 3, 1, 5);
  const asDrawerRaw = Array.isArray(opts.shelfAsDrawer) ? opts.shelfAsDrawer : [];
  return {
    width: clamp(opts.width || 340, 200, 520),
    depth: clamp(opts.depth || 245, 170, 350),
    height: clamp(opts.height || 280, 180, 380),
    thickness,
    sideProfile: opts.sideProfile ?? 'sloped_stepped',
    topDepthRatio: clamp(opts.topDepthRatio ?? 0.48, 0.42, 0.55),
    frontLipHeight: clamp(opts.frontLipHeight ?? 55, 35, 95),
    includeFeet: Boolean(opts.includeFeet),
    fileBayCount: clampInt(opts.fileBayCount ?? 2, 0, 4),
    fileBaySide: opts.fileBaySide === 'left' ? 'left' : 'right',
    fileBayWidth: clamp(opts.fileBayWidth ?? 75, 55, 110),
    shelfCount,
    shelfCols: clampInt(opts.shelfCols ?? 1, 1, 2),
    shelfAsDrawer: Array.from({ length: shelfCount }, (_, i) => Boolean(asDrawerRaw[i])),
    bottomDrawerCount: clampInt(opts.bottomDrawerCount ?? 1, 0, 3),
    bottomDrawerHeight: clamp(opts.bottomDrawerHeight ?? 62, 42, 95),
    bottomDrawerSpan: opts.bottomDrawerSpan === 'full_width' ? 'full_width' : 'shelves_only',
    drawerHandleStyle: opts.drawerHandleStyle ?? 'finger_notch',
    drawerSideClearance: clamp(
      opts.drawerSideClearance ?? DESK_ORGANIZER_DRAWER_CLEARANCES.side,
      0.5,
      2.5
    ),
    penStorageMode: opts.penStorageMode ?? 'top_rear',
    penCompartments: clampInt(opts.penCompartments ?? 2, 2, 4),
    penGridCols: clampInt(opts.penGridCols ?? 3, 2, 4),
    penGridRows: clampInt(opts.penGridRows ?? 2, 2, 3),
    sidePattern: opts.sidePattern ?? 'islamic_geo',
    drawerPreview: clamp(opts.drawerPreview ?? 0, 0, 1),
    tabWidth: clamp(opts.tabWidth ?? 10, 6, 18),
  };
}

// ─────────────────────────────────────────────────────────────────────────────
//  Authoritative depth law
// ─────────────────────────────────────────────────────────────────────────────

export interface DeskOrganizerProfile {
  depthAtZ(z: number): number;
  topDepth: number;
  plateauZ: number;
  criticalZ: number[];
}

/**
 * Deterministic continuous front-edge depth law: flat (= `depth`) up to
 * `plateauZ`, then falling to `topDepth` at z = H.
 */
export function buildDeskOrganizerProfile(
  opts: ResolvedDeskOrganizerOptions
): DeskOrganizerProfile {
  const { depth, height, thickness, frontLipHeight, sideProfile, topDepthRatio } = opts;
  const topDepth = depth * topDepthRatio;
  const plateauZ = clamp(frontLipHeight + thickness, thickness, height * 0.72);
  const span = Math.max(1e-6, height - plateauZ);
  const drop = depth - topDepth;
  const criticalZ: number[] = [];
  const STEP_COUNT = 3;
  const TREAD = 0.68;

  const depthAtZ = (z: number): number => {
    if (z <= plateauZ) return depth;
    const u = clamp((z - plateauZ) / span, 0, 1);
    if (sideProfile === 'sloped_straight') return depth - drop * u;
    if (sideProfile === 'curved_arch') return topDepth + drop * Math.cos((Math.PI / 2) * u);
    const step = 1 / STEP_COUNT;
    const idx = Math.min(STEP_COUNT - 1, Math.floor(u / step + 1e-9));
    const local = clamp((u - idx * step) / step, 0, 1);
    const level = depth - (drop * idx) / STEP_COUNT;
    if (local <= TREAD) return level;
    return level - ((local - TREAD) / (1 - TREAD)) * (drop / STEP_COUNT);
  };

  if (sideProfile === 'sloped_stepped') {
    for (let k = 0; k < STEP_COUNT; k++) {
      criticalZ.push(plateauZ + span * ((k + TREAD) / STEP_COUNT));
      criticalZ.push(plateauZ + span * ((k + 1) / STEP_COUNT));
    }
  } else if (sideProfile === 'curved_arch') {
    for (let k = 1; k < 12; k++) criticalZ.push(plateauZ + (span * k) / 12);
  }

  return {
    depthAtZ,
    topDepth,
    plateauZ,
    criticalZ: criticalZ
      .map((z) => clamp(z, 0, height))
      .sort((a, b) => a - b)
      .filter((z, i, arr) => i === 0 || z - arr[i - 1] > 1e-6),
  };
}

// ─────────────────────────────────────────────────────────────────────────────
//  Layout
// ─────────────────────────────────────────────────────────────────────────────

export interface DeskOrganizerDrawerBay {
  x0: number; x1: number;
  y0: number; y1: number;
  z0: number; z1: number;
  clearWidth: number;
  clearDepth: number;
  clearHeight: number;
}

export interface DeskOrganizerShelfLevel {
  index: number;
  plateY0: number;
  plateY1: number;
  bayY0: number;
  bayY1: number;
  bayHeight: number;
  depthAtPlateTop: number;
  bodyDepth: number;
  asDrawer: boolean;
}

export interface DeskOrganizerDrawerSpec {
  id: string;
  kind: 'bottom' | 'shelf';
  level: number;
  column: number;
  bay: DeskOrganizerDrawerBay;
  box: { width: number; height: number; depth: number };
  frontZ: number;
  handleStyle: DeskOrganizerDrawerHandleStyle;
}

export interface DeskOrganizerLayout {
  W: number; D: number; H: number; t: number;
  xLeftInner: number;
  xRightInner: number;
  zBackInner: number;
  zBackOuter: number;
  innerWidth: number;
  fileZone: { x0: number; x1: number } | null;
  shelfZone: { x0: number; x1: number };
  shelfColumnSpans: { x0: number; x1: number }[];
  shelfColumnDividersX: number[];
  zoneDividerX: number | null;
  fileBaySpans: { x0: number; x1: number }[];
  fileBayDividerXs: number[];
  shelfBaseY: number;
  shelfLevels: DeskOrganizerShelfLevel[];
  bottomTier: {
    y0: number; y1: number;
    clearHeight: number;
    deckY0: number; deckY1: number;
    span: DeskOrganizerBottomDrawerSpan;
    x0: number; x1: number;
  } | null;
  bottomDrawerBays: { x0: number; x1: number }[];
  bottomTierDividerXs: number[];
  drawers: DeskOrganizerDrawerSpec[];
  pen: {
    mode: DeskOrganizerPenMode;
    active: boolean;
    rearReserve: number;
    frontReserve: number;
    pocketDepth: number;
    rowPitch: number;
  };
  profile: DeskOrganizerProfile;
}

export function computeDeskOrganizerLayout(
  opts: ResolvedDeskOrganizerOptions
): DeskOrganizerLayout {
  const t = opts.thickness;
  const W = opts.width;
  const D = opts.depth;
  const H = opts.height;
  const profile = buildDeskOrganizerProfile(opts);

  const xLeftInner = -W / 2 + t;
  const xRightInner = W / 2 - t;
  const zBackInner = -D / 2 + t;
  const innerWidth = W - 2 * t;

  // ── File bays (auto-clamped so the shelf zone keeps its clear width) ──────
  let fileBayCount = opts.fileBayCount;
  let fileBayWidth = opts.fileBayWidth;
  let fileSpan = 0;
  for (let guard = 0; guard < 10; guard++) {
    if (fileBayCount <= 0) {
      fileSpan = 0;
      break;
    }
    const maxBayWidth =
      (innerWidth - fileBayCount * t - MIN_SHELF_ZONE_CLEAR_MM) / fileBayCount;
    const wanted = Math.min(fileBayWidth, maxBayWidth);
    if (wanted < 55) {
      fileBayCount -= 1;
      continue;
    }
    fileBayWidth = clamp(wanted, 55, 110);
    fileSpan = fileBayCount * fileBayWidth + (fileBayCount - 1) * t;
    break;
  }
  if (fileBayCount <= 0) {
    fileBayCount = 0;
    fileBayWidth = 0;
    fileSpan = 0;
  }

  let fileZone: { x0: number; x1: number } | null = null;
  let zoneDividerX: number | null = null;
  let shelfZone: { x0: number; x1: number };
  const fileBaySpans: { x0: number; x1: number }[] = [];
  const fileBayDividerXs: number[] = [];

  if (fileBayCount > 0) {
    const onRight = opts.fileBaySide === 'right';
    const fz0 = onRight ? xRightInner - fileSpan : xLeftInner;
    const fz1 = fz0 + fileSpan;
    fileZone = { x0: fz0, x1: fz1 };
    zoneDividerX = onRight ? fz0 - t : fz1;
    shelfZone = onRight
      ? { x0: xLeftInner, x1: zoneDividerX }
      : { x0: zoneDividerX + t, x1: xRightInner };
    for (let k = 0; k < fileBayCount; k++) {
      const bx0 = fz0 + k * (fileBayWidth + t);
      fileBaySpans.push({ x0: bx0, x1: bx0 + fileBayWidth });
      if (k > 0) fileBayDividerXs.push(bx0 - t);
    }
  } else {
    shelfZone = { x0: xLeftInner, x1: xRightInner };
  }

  const shelfZoneWidth = Math.max(1, shelfZone.x1 - shelfZone.x0);
  const shelfColCount = shelfZoneWidth >= 200 ? opts.shelfCols : 1;
  const shelfColumnSpans: { x0: number; x1: number }[] = [];
  const shelfColumnDividersX: number[] = [];
  if (shelfColCount === 2) {
    const dx = shelfZone.x0 + shelfZoneWidth / 2 - t / 2;
    shelfColumnDividersX.push(dx);
    shelfColumnSpans.push({ x0: shelfZone.x0, x1: dx });
    shelfColumnSpans.push({ x0: dx + t, x1: shelfZone.x1 });
  } else {
    shelfColumnSpans.push({ x0: shelfZone.x0, x1: shelfZone.x1 });
  }

  // ── Vertical stack ───────────────────────────────────────────────────────
  let bottomTier: DeskOrganizerLayout['bottomTier'] = null;
  let shelfBaseY = t;
  if (opts.bottomDrawerCount > 0) {
    const clearHeight = opts.bottomDrawerHeight;
    const deckY0 = t + clearHeight;
    const deckY1 = deckY0 + t;
    shelfBaseY = deckY1;
    const fullWidth = opts.bottomDrawerSpan === 'full_width';
    bottomTier = {
      y0: t,
      y1: t + clearHeight,
      clearHeight,
      deckY0,
      deckY1,
      span: opts.bottomDrawerSpan,
      x0: fullWidth ? xLeftInner : shelfZone.x0,
      x1: fullWidth ? xRightInner : shelfZone.x1,
    };
  }

  const pen: DeskOrganizerLayout['pen'] = {
    mode: opts.penStorageMode,
    active: opts.penStorageMode !== 'none',
    rearReserve: 0,
    frontReserve: 0,
    pocketDepth: 0,
    rowPitch: 0,
  };

  const shelfCount = opts.shelfCount;
  const availH = Math.max(1, H - shelfBaseY);
  let topBayFixed = 0;
  if (opts.penStorageMode === 'slanted_grid') {
    const rowPitch = clamp(0.34 * profile.depthAtZ(H), 46, 72);
    topBayFixed = opts.penGridRows * rowPitch;
    pen.rowPitch = rowPitch;
  }
  const minOtherBay = 34;
  if (shelfCount > 1 && topBayFixed > 0) {
    const otherSpace = availH - shelfCount * t - topBayFixed;
    if (otherSpace < minOtherBay * (shelfCount - 1)) {
      topBayFixed = Math.max(0, availH - shelfCount * t - minOtherBay * (shelfCount - 1));
    }
  } else if (shelfCount === 1 && topBayFixed > 0) {
    topBayFixed = Math.min(topBayFixed, Math.max(1, availH - t));
  }

  const uniformBay =
    shelfCount > 1 && topBayFixed > 0
      ? Math.max(1, (availH - shelfCount * t - topBayFixed) / (shelfCount - 1))
      : Math.max(1, availH / shelfCount - t);

  const shelfLevels: DeskOrganizerShelfLevel[] = [];
  let cursor = shelfBaseY;
  for (let i = 1; i <= shelfCount; i++) {
    const isTop = i === shelfCount;
    const bayH = isTop && topBayFixed > 0 ? topBayFixed : uniformBay;
    const plateY0 = cursor;
    const plateY1 = plateY0 + t;
    const depthAtPlateTop = profile.depthAtZ(plateY1);
    shelfLevels.push({
      index: i,
      plateY0,
      plateY1,
      bayY0: plateY1,
      bayY1: plateY1 + bayH,
      bayHeight: bayH,
      depthAtPlateTop,
      bodyDepth: Math.max(t, depthAtPlateTop - t),
      asDrawer: Boolean(opts.shelfAsDrawer[i - 1]),
    });
    cursor = plateY1 + bayH;
  }

  const topLevelPen = shelfLevels[shelfLevels.length - 1];
  if (opts.penStorageMode === 'top_rear') {
    pen.pocketDepth = clamp(topLevelPen.bodyDepth * 0.4, 34, 58);
    pen.rearReserve = pen.pocketDepth + t;
  } else if (opts.penStorageMode === 'front_cup') {
    pen.pocketDepth = clamp(topLevelPen.bodyDepth * 0.42, 34, 60);
    pen.frontReserve = pen.pocketDepth + t;
  }

  // ── Bottom drawer bays ───────────────────────────────────────────────────
  const bottomDrawerBays: { x0: number; x1: number }[] = [];
  const bottomTierDividerXs: number[] = [];
  if (bottomTier) {
    const n = opts.bottomDrawerCount;
    const span = bottomTier.x1 - bottomTier.x0;
    const each = (span - (n - 1) * t) / n;
    for (let k = 0; k < n; k++) {
      const bx0 = bottomTier.x0 + k * (each + t);
      bottomDrawerBays.push({ x0: bx0, x1: bx0 + each });
      if (k > 0) bottomTierDividerXs.push(bx0 - t);
    }
  }

  // ── Drawer specs ─────────────────────────────────────────────────────────
  const drawers: DeskOrganizerDrawerSpec[] = [];
  const { top: topClear, back: backClear } = DESK_ORGANIZER_DRAWER_CLEARANCES;
  const sideClear = opts.drawerSideClearance;

  if (bottomTier) {
    const bayY0 = bottomTier.y0;
    const bayY1 = bottomTier.y1;
    const depthLaw = Math.min(profile.depthAtZ(bayY0), profile.depthAtZ(bayY1));
    const clearDepth = Math.max(t + 20, depthLaw - t);
    bottomDrawerBays.forEach((b, idx) => {
      const clearWidth = b.x1 - b.x0;
      const clearHeight = bayY1 - bayY0;
      const boxW = clearWidth - 2 * sideClear;
      const boxH = clearHeight - topClear;
      const boxD = clearDepth - backClear;
      drawers.push({
        id: `drawer-bottom-${idx + 1}`,
        kind: 'bottom',
        level: idx + 1,
        column: 0,
        bay: {
          x0: b.x0, x1: b.x1, y0: bayY0, y1: bayY1,
          z0: zBackInner, z1: zBackInner + clearDepth,
          clearWidth, clearDepth, clearHeight,
        },
        box: { width: boxW, height: boxH, depth: boxD },
        frontZ: zBackInner + backClear + boxD,
        handleStyle: opts.drawerHandleStyle,
      });
    });
  }

  for (const level of shelfLevels) {
    if (!level.asDrawer) continue;
    const isTopBay = level.index === shelfLevels.length;
    const rearReserve = isTopBay ? pen.rearReserve : 0;
    const frontReserve = isTopBay ? pen.frontReserve : 0;
    const depthLaw = Math.min(
      profile.depthAtZ(level.bayY0),
      profile.depthAtZ(Math.min(level.bayY1, H))
    );
    const clearDepth = Math.max(t + 20, depthLaw - t - rearReserve - frontReserve);
    for (let c = 0; c < shelfColumnSpans.length; c++) {
      const col = shelfColumnSpans[c];
      const clearWidth = col.x1 - col.x0;
      const clearHeight = level.bayHeight;
      const boxW = clearWidth - 2 * sideClear;
      const boxH = clearHeight - topClear;
      const boxD = clearDepth - backClear;
      if (boxW < 3 * t || boxH < 3 * t || boxD < 3 * t) continue;
      drawers.push({
        id: `drawer-shelf-${level.index}-${c + 1}`,
        kind: 'shelf',
        level: level.index,
        column: c,
        bay: {
          x0: col.x0, x1: col.x1, y0: level.bayY0, y1: level.bayY1,
          z0: zBackInner + rearReserve,
          z1: zBackInner + rearReserve + clearDepth,
          clearWidth, clearDepth, clearHeight,
        },
        box: { width: boxW, height: boxH, depth: boxD },
        frontZ: zBackInner + rearReserve + backClear + boxD,
        handleStyle: opts.drawerHandleStyle,
      });
    }
  }

  return {
    W, D, H, t,
    xLeftInner, xRightInner, zBackInner, zBackOuter: -D / 2, innerWidth,
    fileZone, shelfZone, shelfColumnSpans, shelfColumnDividersX, zoneDividerX,
    fileBaySpans, fileBayDividerXs,
    shelfBaseY, shelfLevels, bottomTier,
    bottomDrawerBays, bottomTierDividerXs, drawers, pen, profile,
  };
}

// ─────────────────────────────────────────────────────────────────────────────
//  3D assembly transforms
// ─────────────────────────────────────────────────────────────────────────────

type Assembly = NonNullable<Part2D['assemblyTransform']>;

/** Horizontal plate. Part-local px = worldX − x0, py = z1 − worldZ (front = 0). */
function horizontalAssembly(
  x0: number, x1: number, z0: number, z1: number, yCentre: number, normalY: number
): Assembly {
  return {
    position: [(x0 + x1) / 2, yCentre, (z0 + z1) / 2],
    rotation: [-Math.PI / 2, 0, 0],
    normal: [0, normalY, 0],
  };
}

/** Vertical plate facing ±Z. Part-local px = worldX − x0, py = worldY − y0. */
function zFacingAssembly(
  x0: number, x1: number, y0: number, y1: number, zCentre: number, normalZ: number
): Assembly {
  return {
    position: [(x0 + x1) / 2, (y0 + y1) / 2, zCentre],
    rotation: [0, 0, 0],
    normal: [0, 0, normalZ],
  };
}

/** Vertical plate facing ±X. Part-local px = worldZ − z0, py = worldY − y0. */
function xFacingAssembly(
  xCentre: number, y0: number, y1: number, z0: number, z1: number, normalX: number,
  /** Explicit world-Z centre (defaults to the z0/z1 midpoint). */
  zCentre: number = (z0 + z1) / 2
): Assembly {
  return {
    position: [xCentre, (y0 + y1) / 2, zCentre],
    rotation: [0, -Math.PI / 2, 0],
    normal: [normalX, 0, 0],
  };
}

/**
 * Slanted plate (pen-grid slat). Basis: u = +X, v = (0, sin φ, cos φ) running
 * back → front and up, n = (0, −cos φ, sin φ).
 */
function slantedAssembly(
  worldX0: number, worldZBack: number, yBack: number, bbox: Box2D, t: number
): Assembly {
  const sin = Math.sin(SLANT);
  const cos = Math.cos(SLANT);
  const cx = (bbox.minX + bbox.maxX) / 2;
  const cy = (bbox.minY + bbox.maxY) / 2;
  return {
    position: [
      worldX0 + cx,
      yBack + sin * cy - cos * (t / 2),
      worldZBack + cos * cy + sin * (t / 2),
    ],
    rotation: [Math.PI / 2 - SLANT, 0, 0],
    normal: [0, -cos, sin],
  };
}

// ─────────────────────────────────────────────────────────────────────────────
//  Joint ledger
// ─────────────────────────────────────────────────────────────────────────────

export interface DeskOrganizerTabRecord {
  id: string;
  tabPartId: string;
  hostPartId: string;
  tabWidthMm: number;
  tabDepthMm: number;
  hostSlot: { cx: number; cy: number; w: number; h: number; angleDeg: number };
  /** True when the mortise is an open notch on the host edge, not a hole. */
  isEdgeNotch: boolean;
  widthErrorMm: number;
  depthErrorMm: number;
}

export interface DeskOrganizerCutoutRecord {
  partId: string;
  cx: number;
  cy: number;
  w: number;
  h: number;
}

// ─────────────────────────────────────────────────────────────────────────────
//  Panel assembly
// ─────────────────────────────────────────────────────────────────────────────

interface PanelSpec {
  id: string;
  name: string;
  nameAr: string;
  thickness: number;
  body: Point2D[];
  tabs?: Point2D[][];
  notches?: Point2D[][];
  holes?: { id: string; pts: Point2D[] }[];
  assembly: Assembly;
}

function buildPanel(spec: PanelSpec): Part2D {
  const { body, tabs = [], notches = [], holes = [] } = spec;
  try {
    const merged = tabs.length > 0 ? unionRects([body, ...tabs]) : canonicalOuter(body);
    const outer = notches.length > 0 ? subtractRects(merged, notches) : merged;
    return makePart(
      spec.id, spec.name, spec.nameAr, spec.thickness,
      [outer], holes.map((h) => holeOf(h.id, h.pts)), spec.assembly
    );
  } catch (err) {
    throw new Error(
      `[${spec.id}] ${err instanceof Error ? err.message : String(err)}`
    );
  }
}

// ─────────────────────────────────────────────────────────────────────────────
//  Profile silhouette
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Side-profile silhouette in panel-local coordinates (x = worldZ + D/2, y = Y).
 * `backX` = 0 for outer walls, t for dividers that butt the back wall.
 */
function profileOutline(
  profile: DeskOrganizerProfile,
  bodyY0: number,
  bodyY1: number,
  fullDepth: number,
  backX: number,
  feet: boolean
): Point2D[] {
  const bottom: Point2D[] = [[backX, bodyY0]];
  if (feet && Math.abs(bodyY0) > 1e-9) {
    for (const [f0, f1] of [[0.26, 0.4], [0.6, 0.74]] as const) {
      const a = f0 * fullDepth;
      const b = f1 * fullDepth;
      bottom.push([a, bodyY0]);
      const n = 12;
      for (let i = 1; i < n; i++) {
        const u = i / n;
        bottom.push([a + (b - a) * u, bodyY0 + FEET_ARCH_H_MM * Math.sin(Math.PI * u)]);
      }
      bottom.push([b, bodyY0]);
    }
  }
  bottom.push([profile.depthAtZ(bodyY0), bodyY0]);

  const front: Point2D[] = [];
  const zs = [...profile.criticalZ.filter((z) => z > bodyY0 + 1e-6), bodyY1].sort((a, b) => a - b);
  let lastZ = bodyY0;
  for (const z of zs) {
    if (z - lastZ < 1e-6 || z > bodyY1 + 1e-6) continue;
    front.push([profile.depthAtZ(z), z]);
    lastZ = z;
  }
  if (lastZ < bodyY1 - 1e-6) front.push([profile.depthAtZ(bodyY1), bodyY1]);

  return cleanPolygon([...bottom, ...front, [backX, bodyY1]]);
}

// ─────────────────────────────────────────────────────────────────────────────
//  Decorative side patterns
// ─────────────────────────────────────────────────────────────────────────────

function buildSidePattern(args: {
  pattern: DeskOrganizerSidePattern;
  body: Point2D[];
  avoid: Point2D[][];
  partId: string;
}): { pts: Point2D[]; record: DeskOrganizerCutoutRecord }[] {
  const { pattern, body, avoid } = args;
  if (pattern === 'plain') return [];
  const bounds = bboxOf(body);
  if (!(bounds.width > 4 * PATTERN_MARGIN_MM) || !(bounds.height > 4 * PATTERN_MARGIN_MM)) return [];

  const avoidBoxes = avoid.map((r) => bboxOf(r));
  const accepted: Box2D[] = [];
  const out: { pts: Point2D[]; record: DeskOrganizerCutoutRecord }[] = [];
  const pitchX = pattern === 'chevron' ? 34 : 30;
  const pitchY = pattern === 'chevron' ? 26 : 30;

  const tryPlace = (pts: Point2D[]) => {
    const box = bboxOf(pts);
    for (const p of pts) {
      if (!pointInPoly(p, body)) return;
      if (distPointPolyBoundary(p, body) <= PATTERN_MARGIN_MM) return;
    }
    for (const ab of avoidBoxes) if (boxesOverlapPadded(box, ab, PATTERN_MARGIN_MM)) return;
    for (const a of accepted) if (boxesOverlapPadded(box, a, 3)) return;
    if (
      box.minX - bounds.minX < PATTERN_MARGIN_MM ||
      box.minY - bounds.minY < PATTERN_MARGIN_MM ||
      bounds.maxX - box.maxX < PATTERN_MARGIN_MM ||
      bounds.maxY - box.maxY < PATTERN_MARGIN_MM
    ) {
      return;
    }
    accepted.push(box);
    out.push({
      pts,
      record: {
        partId: args.partId,
        cx: (box.minX + box.maxX) / 2,
        cy: (box.minY + box.maxY) / 2,
        w: box.width,
        h: box.height,
      },
    });
  };

  let col = 0;
  for (let gx = bounds.minX + pitchX / 2; gx < bounds.maxX; gx += pitchX, col++) {
    const stagger = col % 2 === 0 ? 0 : pitchY / 2;
    for (let gy = bounds.minY + pitchY / 2 + stagger; gy < bounds.maxY; gy += pitchY) {
      if (pattern === 'chevron') {
        tryPlace(rotatedRectPts(gx, gy, 24, 5.5, (col % 2 === 0 ? 1 : -1) * 38 * DEG));
      } else {
        tryPlace(starPts(gx, gy, 11, 8, 22.5));
      }
    }
  }
  return out;
}

// ─────────────────────────────────────────────────────────────────────────────
//  Solver result types
// ─────────────────────────────────────────────────────────────────────────────

export interface DeskOrganizerMetrics {
  partCount: number;
  drawerCount: number;
  bottomDrawerCount: number;
  shelfDrawerCount: number;
  shelfCount: number;
  fileBayCount: number;
  penMode: DeskOrganizerPenMode;
  penPartCount: number;
  fixedClearanceMm: number;
  kerfMm: number;
  slidingClearances: { side: number; top: number; back: number };
  topDepthMm: number;
  shelfDepthsMm: number[];
  drawerBoxes: { id: string; width: number; height: number; depth: number }[];
}

export interface DeskOrganizerSolution {
  options: ResolvedDeskOrganizerOptions;
  layout: DeskOrganizerLayout;
  parts: Part2D[];
  tabs: DeskOrganizerTabRecord[];
  cutouts: DeskOrganizerCutoutRecord[];
  metrics: DeskOrganizerMetrics;
  /** The ONE resolved structural joinery contract for this generation. */
  joinery: JoineryConfig;
  /** True when the caller supplied an explicit `joinery` block. */
  joineryEnabled: boolean;
}

// ─────────────────────────────────────────────────────────────────────────────
//  Vertical panel registry
// ─────────────────────────────────────────────────────────────────────────────

interface VerticalSlot {
  id: string;
  cx: number;
  cy: number;
  w: number;
  h: number;
  angleDeg?: number;
  /** Open notch on the panel edge (needs an outward overcut). */
  notch?: boolean;
  /** Outward direction of the notch along the panel's local x (+1 / −1). */
  notchDir?: 1 | -1;
  notchOvercut?: number;
}

interface VerticalSpec {
  id: string;
  name: string;
  nameAr: string;
  x0: number;
  x1: number;
  xCentre: number;
  normalX: number;
  kind: 'outer' | 'zone' | 'file' | 'column' | 'bottom';
  backX: number;
  bodyY0: number;
  bodyY1: number;
  slots: VerticalSlot[];
  bottomHost: 'base' | 'deck';
}

/** World-space mortise request on a horizontal plate. */
interface WorldSlot {
  id: string;
  worldX: number;
  worldZ: number;
  /** Extent along world X. */
  wX: number;
  /** Extent along world Z. */
  wZ: number;
}

// ─────────────────────────────────────────────────────────────────────────────
//  Main authoritative solver
// ─────────────────────────────────────────────────────────────────────────────

export function solveDeskOrganizer(options: DeskOrganizerOptions): DeskOrganizerSolution {
  const opts = resolveDeskOrganizerOptions(options);
  const layout = computeDeskOrganizerLayout(opts);
  const { W, D, H, t } = layout;
  const tabW = opts.tabWidth;
  const profile = layout.profile;
  const parts: Part2D[] = [];
  const tabs: DeskOrganizerTabRecord[] = [];
  const cutouts: DeskOrganizerCutoutRecord[] = [];

  // ── THE one structural joinery contract for this generation ───────────────
  // `clearance` is the FIXED wood-to-wood fit clearance (0). The moving drawer
  // clearances (1.0 / 1.5 / 1.5 mm) live in DESK_ORGANIZER_DRAWER_CLEARANCES
  // and are deliberately NOT routed through this config.
  const joineryEnabled = options.joinery != null;
  const joinery = resolveJoineryConfig({
    joinery: options.joinery,
    thickness: t,
    fingerWidth: tabW,
    clearance: DESK_ORGANIZER_FIXED_CLEARANCE_MM,
  });
  /**
   * Structural tab cross-section width. Legacy → the validated `tabW`; with an
   * explicit `joinery` block → the contract's `tabWidth`, clamped so a tenon can
   * always fit the run it is cut on.
   */
  const fingerW = (span: number): number =>
    joineryEnabled
      ? clamp(joinery.tabWidth, joinery.minTabWidth, Math.max(joinery.minTabWidth, Math.min(span / 2, 24)))
      : tabW;
  /** The single structural width used by every multi-tenon row below. */
  const rowWidth = fingerW(Math.min(D, W, H));
  /**
   * `planEdgeIntervals()` row for one edge: symmetric, obstacle aware, and
   * guaranteed to stay inside the span. The legacy path returns the historical
   * hard-coded fractions so the validated output is untouched.
   */
  const planRow = (
    span: number,
    legacyFractions: readonly number[],
    obstacles: readonly { start: number; end: number; reason?: string }[] = []
  ): { offsets: number[]; widths: number[] } => {
    if (!joineryEnabled) {
      return {
        offsets: legacyFractions.map((f) => f * span),
        widths: legacyFractions.map(() => tabW),
      };
    }
    const plan = planEdgeIntervals(span, joinery, obstacles, { preserveMargin: true });
    if (plan.tabCount === 0) {
      return {
        offsets: legacyFractions.map((f) => f * span),
        widths: legacyFractions.map(() => tabW),
      };
    }
    return {
      offsets: plan.intervals.map((iv) => (iv.start + iv.end) / 2),
      widths: plan.intervals.map((iv) => iv.end - iv.start),
    };
  };
  /**
   * Oblique joinery for the 18° pen grid: `projectedDepth = t / cos θ` is the
   * exact slot height a tilted slat needs in a plumb wall plane, and
   * `dihedralInset = (t/2)·cot(β/2)` is the mitre relief at the slat/divider
   * corner. Only computed when an explicit `joinery` block is supplied.
   */
  const slatJoints = joineryEnabled
    ? buildAngledAndSlopedJoints(tabW, SLANT, Math.PI / 2 - SLANT, joinery)
    : null;
  const slatSlotDepth = slatJoints ? slatJoints.projectedDepth : t;
  const slatDihedralInset = slatJoints ? slatJoints.dihedralInset : 0;
  /**
   * Local tilt (rad from vertical) of the sloped side-wall front edge at height
   * `y`. 0 on a plateau/tread, > 0 on a riser — the oblique notch projection.
   */
  const edgeTiltAt = (y: number): number => {
    const d = 0.5;
    const lo = clamp(y - d, 0, H);
    const hi = clamp(y + d, 0, H);
    if (hi - lo < 1e-9) return 0;
    const slope = (profile.depthAtZ(hi) - profile.depthAtZ(lo)) / (hi - lo);
    return Math.atan(Math.abs(slope));
  };

  const { top: topClear, back: backClear } = DESK_ORGANIZER_DRAWER_CLEARANCES;
  const sideClear = opts.drawerSideClearance;

  const backX0 = -W / 2 + t;
  const backWidth = W - 2 * t;
  const backLocalX = (worldX: number) => worldX - backX0;

  const deckAbove = Boolean(layout.bottomTier && layout.bottomTier.span === 'full_width');
  const shelfBodyY0 = deckAbove && layout.bottomTier ? layout.bottomTier.deckY1 : t;
  const shelfBottomHost: 'base' | 'deck' = deckAbove ? 'deck' : 'base';

  // ── Accumulators ─────────────────────────────────────────────────────────
  const baseNotches: Point2D[][] = [];
  const baseSlots: WorldSlot[] = [];
  const deckSlots: WorldSlot[] = [];
  const backSlots: { id: string; cx: number; cy: number; w: number; h: number }[] = [];
  const shelfMortises: Map<string, WorldSlot[]> = new Map();
  const addShelfMortise = (shelfId: string, s: WorldSlot) => {
    const arr = shelfMortises.get(shelfId) ?? [];
    arr.push(s);
    shelfMortises.set(shelfId, arr);
  };

  const recordTab = (
    id: string, tabPartId: string, hostPartId: string, tabWmm: number, tabDmm: number,
    slot: { cx: number; cy: number; w: number; h: number; angleDeg?: number },
    isEdgeNotch = false
  ) => {
    tabs.push({
      id, tabPartId, hostPartId,
      tabWidthMm: tabWmm,
      tabDepthMm: tabDmm,
      hostSlot: { cx: slot.cx, cy: slot.cy, w: slot.w, h: slot.h, angleDeg: slot.angleDeg ?? 0 },
      isEdgeNotch,
      widthErrorMm: slot.w - tabWmm,
      depthErrorMm: slot.h - tabDmm,
    });
  };

  // ── Vertical panel registry ──────────────────────────────────────────────
  interface VerticalSpecLocal extends VerticalSpec {}
  const verticals: VerticalSpecLocal[] = [];

  const makeVertical = (
    id: string, name: string, nameAr: string, x0: number, normalX: number,
    kind: VerticalSpec['kind'], bodyY0: number, bodyY1: number, bottomHost: 'base' | 'deck'
  ): VerticalSpecLocal => ({
    id, name, nameAr,
    x0, x1: x0 + t, xCentre: x0 + t / 2,
    normalX, kind,
    backX: kind === 'outer' ? 0 : t,
    bodyY0, bodyY1,
    slots: [],
    bottomHost,
  });

  const leftWall = makeVertical('side-left', 'Left Sloped Wall', 'الجانب الأيسر المائل', -W / 2, -1, 'outer', t, H, 'base');
  const rightWall = makeVertical('side-right', 'Right Sloped Wall', 'الجانب الأيمن المائل', W / 2 - t, 1, 'outer', t, H, 'base');
  const zoneDivider = layout.zoneDividerX !== null
    ? makeVertical('divider-zone', 'File Zone Divider', 'قاطع خانات الملفات', layout.zoneDividerX, 0, 'zone', shelfBodyY0, H, shelfBottomHost)
    : null;
  const fileDividers = layout.fileBayDividerXs.map((xd, i) =>
    makeVertical(`divider-file-${i + 1}`, `File Bay Divider ${i + 1}`, `قاطع خانة ملف ${i + 1}`, xd, 0, 'file', shelfBodyY0, H, shelfBottomHost)
  );
  const columnDividers = layout.shelfColumnDividersX.map((xd, i) =>
    makeVertical(`divider-column-${i + 1}`, `Shelf Column Divider ${i + 1}`, `قاطع عمود الأرفف ${i + 1}`, xd, 0, 'column', shelfBodyY0, H, shelfBottomHost)
  );
  const bottomTierDividers = layout.bottomTierDividerXs.map((xd, i) =>
    makeVertical(`divider-bottom-${i + 1}`, `Bottom Drawer Divider ${i + 1}`, `قاطع الأدراج السفلية ${i + 1}`, xd, 0, 'bottom', t, layout.bottomTier!.deckY0, 'base')
  );
  verticals.push(
    leftWall, rightWall,
    ...(zoneDivider ? [zoneDivider] : []),
    ...fileDividers, ...columnDividers, ...bottomTierDividers
  );

  const hostAtFace = (worldX: number): VerticalSpecLocal | null =>
    verticals.find((v) => Math.abs(v.x1 - worldX) < 0.01 || Math.abs(v.x0 - worldX) < 0.01) ?? null;

  /** Bottom-tab row of a vertical panel on a horizontal host plate. */
  const verticalBottomTabs = (v: VerticalSpecLocal) => {
    // The outer walls can be cut with two decorative feet arches; a bottom
    // tenon can never sit inside an arch (it would be a disconnected island),
    // so those spans are passed to the planner as forbidden zones.
    const feet = v.kind === 'outer' && opts.includeFeet;
    const obstacles = feet
      ? [
          { start: 0.26 * D, end: 0.4 * D, reason: 'feet arch' },
          { start: 0.6 * D, end: 0.74 * D, reason: 'feet arch' },
        ]
      : [];
    const row = planRow(D, [0.13, 0.5, 0.87], obstacles);
    return row.offsets.map((offset, i) => ({
      worldZ: -D / 2 + offset,
      width: row.widths[i],
    }));
  };

  const pushVerticalSlot = (
    host: VerticalSpecLocal, slot: VerticalSlot,
    tab?: { id: string; partId: string; tabW: number; tabD: number }
  ) => {
    if (!slot.notch) {
      const halfW = slot.w / 2;
      const hi = profile.depthAtZ(slot.cy);
      if (slot.cx - halfW < host.backX + 0.02 || slot.cx + halfW > hi - 0.02) return;
    }
    if (slot.cy - slot.h / 2 < host.bodyY0 - 0.02 || slot.cy + slot.h / 2 > host.bodyY1 + 0.02) return;
    host.slots.push(slot);
    if (tab) {
      recordTab(
        tab.id, tab.partId, host.id, tab.tabW, tab.tabD,
        { cx: slot.cx, cy: slot.cy, w: slot.w, h: slot.h, angleDeg: slot.angleDeg },
        Boolean(slot.notch)
      );
    }
  };

  // ── Deck mortises for deck-sitting verticals (needed before the deck) ────
  for (const v of verticals) {
    if (v.bottomHost !== 'deck') continue;
    verticalBottomTabs(v).forEach((b, i) => {
      deckSlots.push({ id: `${v.id}-deck-${i}`, worldX: v.xCentre, worldZ: b.worldZ, wX: t, wZ: b.width });
    });
  }

  // ── 1. Shelf geometry + mortise registration (parts built later) ─────────
  interface DeferredShelf {
    id: string; name: string; nameAr: string;
    body: Point2D[]; tabs: Point2D[][];
    assembly: Assembly; level: DeskOrganizerShelfLevel; col: { x0: number; x1: number };
    frontZ: number;
  }
  const deferredShelves: DeferredShelf[] = [];

  for (const level of layout.shelfLevels) {
    const bodyDepth = level.bodyDepth;
    const totalZ = bodyDepth + t;
    const frontZ = -D / 2 + totalZ;
    const yc = level.plateY0 + t / 2;
    const slotLocalCx = (t + bodyDepth) / 2;
    const colCount = layout.shelfColumnSpans.length;

    layout.shelfColumnSpans.forEach((col, ci) => {
      const id = `shelf-${level.index}-${ci + 1}`;
      const cw = col.x1 - col.x0;
      // DO-3 (fixed): the plate spans the CLEAR depth — from the back wall's
      // inner face (worldZ = −D/2 + t, i.e. py = bodyDepth) to the profile front
      // edge (py = 0) — and its rear tongue protrudes through the back wall
      // (py = bodyDepth + t == the wall's outer face). The outline height stays
      // exactly `bodyDepth + t` (pinned by the verifier); the tongue simply
      // moved from the front edge to the seam it mortises into.
      const body = rectPts(0, 0, cw, bodyDepth);
      const rearTab = rectPts(cw / 2 - tabW / 2, bodyDepth - TAB_ROOT, tabW, t + TAB_ROOT);

      // Shared column divider: the two neighbours' tabs sit at different
      // depths so each occupies its own mortise (a single slab cannot host two
      // coincident tabs).
      const leftTabPy = ci === 0 ? botYFromFront(frontZ, slotLocalCx) : botYFromFront(frontZ, slotLocalCx - tabW * 0.95);
      const rightTabPy = ci === colCount - 1 ? botYFromFront(frontZ, slotLocalCx) : botYFromFront(frontZ, slotLocalCx + tabW * 0.95);
      const leftTab = rectPts(-t, leftTabPy - tabW / 2, t + TAB_ROOT, tabW);
      const rightTab = rectPts(cw - TAB_ROOT, rightTabPy - tabW / 2, t + TAB_ROOT, tabW);

      deferredShelves.push({
        id, name: `Shelf ${level.index}${ci > 0 ? ` Col ${ci + 1}` : ''}`,
        nameAr: `رف ${level.index}${ci > 0 ? ` عمود ${ci + 1}` : ''}`,
        body, tabs: [rearTab, leftTab, rightTab],
        assembly: horizontalAssembly(col.x0, col.x1, -D / 2, frontZ, yc, 1),
        level, col, frontZ,
      });

      // Rear mortise in the back wall.
      const backCx = backLocalX((col.x0 + col.x1) / 2);
      backSlots.push({ id: `${id}-rear-slot`, cx: backCx, cy: yc, w: tabW, h: t });
      recordTab(`joint-${id}-rear`, id, 'back-wall', tabW, t, { cx: backCx, cy: yc, w: tabW, h: t });

      const leftHost = ci === 0 ? hostAtFace(col.x0) : columnDividers[ci - 1] ?? null;
      if (leftHost) {
        pushVerticalSlot(
          leftHost,
          { id: `${id}-left-slot`, cx: slotLocalCx - (ci === 0 ? 0 : tabW * 0.95), cy: yc, w: tabW, h: t },
          { id: `joint-${id}-left`, partId: id, tabW, tabD: t }
        );
      }
      const rightHost = ci === colCount - 1 ? hostAtFace(col.x1) : columnDividers[ci] ?? null;
      if (rightHost) {
        pushVerticalSlot(
          rightHost,
          { id: `${id}-right-slot`, cx: slotLocalCx + (ci === colCount - 1 ? 0 : tabW * 0.95), cy: yc, w: tabW, h: t },
          { id: `joint-${id}-right`, partId: id, tabW, tabD: t }
        );
      }
    });
  }

  /** Shelf-local py of a world depth coordinate (py = frontZ − worldZ). */
  function botYFromFront(frontZLocal: number, localXAcrossDepth: number): number {
    const worldZ = -D / 2 + localXAcrossDepth;
    return frontZLocal - worldZ;
  }

  // ── 2. Drawer roof deck ──────────────────────────────────────────────────
  interface DeferredDeck {
    body: Point2D[]; tabs: Point2D[][]; assembly: Assembly; x0: number; x1: number; frontZ: number;
  }
  let deferredDeck: DeferredDeck | null = null;
  if (layout.bottomTier) {
    const deck = layout.bottomTier;
    const bodyDepth = Math.max(t, profile.depthAtZ(deck.deckY1) - t);
    const totalZ = bodyDepth + t;
    const frontZ = -D / 2 + totalZ;
    const cw = deck.x1 - deck.x0;
    const yc = deck.deckY0 + t / 2;
    // DO-3 (fixed): same seam contract as the shelves — clear-depth plate with
    // its rear tongue through the back wall, `bodyDepth + t` outline height.
    const body = rectPts(0, 0, cw, bodyDepth);
    const rearTab = rectPts(cw / 2 - tabW / 2, bodyDepth - TAB_ROOT, tabW, t + TAB_ROOT);
    const tabPy = frontZ - (-D / 2 + (t + bodyDepth) / 2);
    const leftTab = rectPts(-t, tabPy - tabW / 2, t + TAB_ROOT, tabW);
    const rightTab = rectPts(cw - TAB_ROOT, tabPy - tabW / 2, t + TAB_ROOT, tabW);
    deferredDeck = { body, tabs: [rearTab, leftTab, rightTab], assembly: horizontalAssembly(deck.x0, deck.x1, -D / 2, frontZ, yc, 1), x0: deck.x0, x1: deck.x1, frontZ };

    const backCx = backLocalX((deck.x0 + deck.x1) / 2);
    backSlots.push({ id: 'drawer-deck-rear-slot', cx: backCx, cy: yc, w: tabW, h: t });
    recordTab('joint-deck-rear', 'drawer-deck', 'back-wall', tabW, t, { cx: backCx, cy: yc, w: tabW, h: t });

    const slotLocalCx = (t + bodyDepth) / 2;
    for (const [face, key] of [[deck.x0, 'left'], [deck.x1, 'right']] as const) {
      const host = hostAtFace(face);
      if (!host) continue;
      pushVerticalSlot(
        host,
        { id: `drawer-deck-${key}-slot`, cx: slotLocalCx, cy: yc, w: tabW, h: t },
        { id: `joint-deck-${key}`, partId: 'drawer-deck', tabW, tabD: t }
      );
    }
  }

  // ── 3. Front retaining lip ───────────────────────────────────────────────
  interface DeferredLip {
    id: string; body: Point2D[]; tabs: Point2D[][]; assembly: Assembly;
  }
  const deferredLips: DeferredLip[] = [];
  // A full-width bottom drawer tier closes the whole front at the base, so a
  // front retaining lip would occupy the same volume as the drawer faces.
  // In that build the drawer faces ARE the front closure.
  const fullWidthBottomDrawers = layout.bottomTier?.span === 'full_width';
  (fullWidthBottomDrawers ? [] : layout.fileBaySpans).forEach((bay, bi) => {
    const w = bay.x1 - bay.x0;
    const body = rectPts(0, 0, w, profile.plateauZ);
    const bottomTab = rectPts(w / 2 - tabW / 2, 0, tabW, t + TAB_ROOT);
    const tabY = clamp(
      t + 10 + (bi % 2) * Math.max(0, profile.plateauZ - t - 22 - tabW),
      t + 2,
      Math.max(t + 3, profile.plateauZ - tabW - 2)
    );
    const leftTab = rectPts(-t, tabY - tabW / 2, t + TAB_ROOT, tabW);
    const rightTab = rectPts(w - TAB_ROOT, tabY - tabW / 2, t + TAB_ROOT, tabW);
    deferredLips.push({
      id: `front-lip-${bi + 1}`,
      body,
      tabs: [bottomTab, leftTab, rightTab],
      assembly: zFacingAssembly(bay.x0, bay.x1, 0, profile.plateauZ, D / 2 - t / 2, 1),
    });

    // Bottom tab -> base plate notch on the front edge.
    // DO-1 (fixed): the notch lives at plate-local x = worldX (the plate is a
    // centred sheet); `+ W/2` put every lip notch 170 mm off the sheet.
    const px = bay.x0 + w / 2;
    baseNotches.push(rectPts(px - tabW / 2, -DESK_ORGANIZER_NOTCH_OVERCUT_MM, tabW, t + DESK_ORGANIZER_NOTCH_OVERCUT_MM));
    recordTab(`joint-lip-${bi + 1}-bottom`, `front-lip-${bi + 1}`, 'base-plate', tabW, t, {
      cx: px, cy: t / 2, w: tabW, h: t,
    }, true);

    // End tabs -> notches at the neighbours' front edge. The notch opens on the
    // SLOPED side-wall edge, so its through-wall depth comes from the angled
    // solver: `t / cos φ` at the local edge tilt φ (φ = 0 on the plateau, so the
    // validated flat-edge geometry is unchanged).
    const lipSlotCx = profile.depthAtZ(tabY) - t / 2;
    const lipNotchDepth = joineryEnabled
      ? buildAngledAndSlopedJoints(tabW, edgeTiltAt(tabY), Math.PI / 2, joinery).projectedDepth
      : t;
    for (const [face, key] of [[bay.x0, 'left'], [bay.x1, 'right']] as const) {
      const host = hostAtFace(face);
      if (!host) continue;
      pushVerticalSlot(
        host,
        {
          id: `front-lip-${bi + 1}-${key}-slot`,
          cx: lipSlotCx, cy: tabY, w: lipNotchDepth, h: tabW,
          notch: true, notchDir: 1, notchOvercut: DESK_ORGANIZER_NOTCH_OVERCUT_MM,
        },
        { id: `joint-lip-${bi + 1}-${key}`, partId: `front-lip-${bi + 1}`, tabW: t, tabD: tabW }
      );
    }
  });

  // ── 4. Pen & stationery modules (they occupy the FIRST shelf column) ─────
  const penParts: Part2D[] = [];
  /** Front mortises of the pen-pocket dividers (filled while they are built). */
  const penBaffleHoles: { id: string; pts: Point2D[] }[] = [];
  const penZone = layout.shelfColumnSpans[0];
  const penShelfId = `shelf-${layout.shelfLevels.length}-1`;
  const penTop = layout.shelfLevels[layout.shelfLevels.length - 1];
  const penMode = opts.penStorageMode;
  /** Pen-shelf local millimetres (cx = worldX − x0, cy = frontZ − worldZ). */
  const penShelfLocal = (worldX: number, worldZ: number) => ({
    cx: worldX - penZone.x0,
    cy: (-D / 2 + penTop.bodyDepth + t) - worldZ,
  });

  if (penMode !== 'none' && penZone && penTop.bayHeight > 2 * t) {
    const zoneX0 = penZone.x0;
    const zoneX1 = penZone.x1;
    const zoneW = zoneX1 - zoneX0;
    const bayY0 = penTop.bayY0;

    if (penMode === 'top_rear') {
      const pocket = layout.pen.pocketDepth;
      const baffleZ0 = layout.zBackInner + pocket;
      const baffleH = H - bayY0;

      // Baffle: vertical plate facing +Z spanning the pen zone. It carries the
      // front mortises of the pocket dividers, so it is emitted after them.
      const body = rectPts(0, t, zoneW, baffleH - t);
      const bottomTabs = [0.22, 0.5, 0.78].map((f) =>
        rectPts(f * zoneW - tabW / 2, 0, tabW, t + TAB_ROOT)
      );
      const midY = baffleH / 2;
      const leftTab = rectPts(-t, midY - tabW / 2, t + TAB_ROOT, tabW);
      const rightTab = rectPts(zoneW - TAB_ROOT, midY - tabW / 2, t + TAB_ROOT, tabW);
      const baffleSpec: PanelSpec = {
        id: 'pen-baffle',
        name: 'Pen Pocket Baffle',
        nameAr: 'حاجز خانات الأقلام',
        thickness: t, body,
        tabs: [...bottomTabs, leftTab, rightTab],
        holes: penBaffleHoles,
        assembly: zFacingAssembly(zoneX0, zoneX1, bayY0, H, baffleZ0 + t / 2, 1),
      };
      // Bottom mortises in the top shelf.
      bottomTabs.forEach((_, i) => {
        const f = [0.22, 0.5, 0.78][i];
        const worldX = zoneX0 + f * zoneW;
        addShelfMortise(penShelfId, {
          id: `pen-baffle-bottom-${i}`,
          worldX,
          worldZ: baffleZ0 + t / 2,
          wX: tabW, wZ: t,
        });
        // The shelf is a HORIZONTAL plate: its slot centre must be expressed in
        // that plate's own local millimetres, not in world (X, Z).
        const local = penShelfLocal(worldX, baffleZ0 + t / 2);
        recordTab(`joint-pen-baffle-bottom-${i}`, 'pen-baffle', penShelfId, tabW, t, {
          cx: local.cx, cy: local.cy, w: tabW, h: t,
        });
      });
      // End mortises on the surrounding verticals (closed holes).
      for (const [face, key] of [[zoneX0, 'left'], [zoneX1, 'right']] as const) {
        const host = hostAtFace(face);
        if (!host) continue;
        pushVerticalSlot(
          host,
          { id: `pen-baffle-${key}-slot`, cx: baffleZ0 + t / 2 + D / 2, cy: bayY0 + midY, w: tabW, h: t },
          { id: `joint-pen-baffle-${key}`, partId: 'pen-baffle', tabW, tabD: t }
        );
      }
      // Internal dividers (penCompartments − 1).
      const nDiv = Math.max(0, opts.penCompartments - 1);
      for (let k = 0; k < nDiv; k++) {
        const xd = zoneX0 + ((k + 1) * zoneW) / opts.penCompartments - t / 2;
        const divDepth = baffleZ0 - layout.zBackInner;
        const dBody = rectPts(t, t, divDepth, baffleH - t);
        const rearTab = rectPts(0, baffleH * 0.55, t + TAB_ROOT, tabW);
        const frontTab = rectPts(t + divDepth - TAB_ROOT, baffleH * 0.3, t + TAB_ROOT, tabW);
        const botTab = rectPts(t + divDepth / 2 - tabW / 2, 0, tabW, t + TAB_ROOT);
        penParts.push(
          buildPanel({
            id: `pen-divider-${k + 1}`,
            name: `Pen Pocket Divider ${k + 1}`,
            nameAr: `قاطع خانات الأقلام ${k + 1}`,
            thickness: t, body: dBody,
            tabs: [rearTab, frontTab, botTab],
            assembly: xFacingAssembly(xd + t / 2, bayY0, H, layout.zBackInner, baffleZ0 + t, 1),
          })
        );
        // Rear mortise in the back wall.
        const bx = backLocalX(xd + t / 2);
        const by = bayY0 + baffleH * 0.55;
        backSlots.push({ id: `pen-divider-${k + 1}-rear`, cx: bx, cy: by, w: tabW, h: t });
        recordTab(`joint-pen-divider-${k + 1}-rear`, `pen-divider-${k + 1}`, 'back-wall', tabW, t, {
          cx: bx, cy: by, w: tabW, h: t,
        });
        // Front mortise in the baffle.
        // (The baffle's own hole is added after it is built → see deferred pen patch.)
        // Front mortise in the baffle (closed hole, exact t × tabW).
        penBaffleHoles.push({
          id: `pen-divider-${k + 1}-front`,
          pts: rectPts(
            xd + t / 2 - zoneX0 - t / 2,
            baffleH * 0.3 - tabW / 2,
            t,
            tabW
          ),
        });
        // Bottom mortise in the top shelf.
        const botWorldZ = layout.zBackInner + divDepth / 2 + t / 2;
        addShelfMortise(penShelfId, {
          id: `pen-divider-${k + 1}-bot`,
          worldX: xd + t / 2,
          worldZ: botWorldZ,
          wX: t, wZ: tabW,
        });
        const botLocal = penShelfLocal(xd + t / 2, botWorldZ);
        recordTab(`joint-pen-divider-${k + 1}-bot`, `pen-divider-${k + 1}`, penShelfId, t, tabW, {
          cx: botLocal.cx, cy: botLocal.cy, w: t, h: tabW,
        });
      }
      // Emit the baffle now that its divider mortises are known.
      penParts.push(buildPanel(baffleSpec));
    } else if (penMode === 'front_cup') {
      const cupH = Math.min(penTop.bayHeight, 62);
      const cupDepth = layout.pen.pocketDepth;
      const zFront = -D / 2 + profile.depthAtZ(bayY0 + cupH);
      const zBack = zFront - cupDepth;
      const body = rectPts(0, 0, zoneW, cupH);
      const bottomTabs = [0.22, 0.5, 0.78].map((f) =>
        rectPts(f * zoneW - tabW / 2, 0, tabW, t + TAB_ROOT)
      );
      const leftTab = rectPts(-t, cupH / 2 - tabW / 2, t + TAB_ROOT, tabW);
      const rightTab = rectPts(zoneW - TAB_ROOT, cupH / 2 - tabW / 2, t + TAB_ROOT, tabW);
      const cupFront = buildPanel({
        id: 'pen-cup-front',
        name: 'Pen Cup Front Panel',
        nameAr: 'الواجهة الأمامية لكوب الأقلام',
        thickness: t, body,
        tabs: [...bottomTabs, leftTab, rightTab],
        assembly: zFacingAssembly(zoneX0, zoneX1, bayY0, bayY0 + cupH, zFront - t / 2, 1),
      });
      // Decorative front panel cutouts, clipped away from the tabs.
      const deco = buildSidePattern({
        pattern: opts.sidePattern,
        body,
        avoid: [...bottomTabs, leftTab, rightTab],
        partId: 'pen-cup-front',
      });
      if (deco.length > 0) {
        penParts.push(
          makePart(
            'pen-cup-front', cupFront.name, cupFront.nameAr!, t,
            [cupFront.contours[0].points],
            deco.map((d, i) => holeOf(`pen-cup-deco-${i}`, d.pts)),
            cupFront.assemblyTransform!
          )
        );
        for (const d of deco) cutouts.push(d.record);
      } else {
        penParts.push(cupFront);
      }
      const nDiv = Math.max(0, opts.penCompartments - 1);
      for (let k = 0; k < nDiv; k++) {
        const xd = zoneX0 + ((k + 1) * zoneW) / opts.penCompartments - t / 2;
        const dBody = rectPts(t, t, cupDepth, cupH - t);
        const rearTab = rectPts(0, cupH * 0.55, t + TAB_ROOT, tabW);
        const frontTab = rectPts(t + cupDepth - TAB_ROOT, cupH * 0.32, t + TAB_ROOT, tabW);
        const botTab = rectPts(t + cupDepth / 2 - tabW / 2, 0, tabW, t + TAB_ROOT);
        penParts.push(
          buildPanel({
            id: `pen-cup-divider-${k + 1}`,
            name: `Pen Cup Divider ${k + 1}`,
            nameAr: `قاطع كوب الأقلام ${k + 1}`,
            thickness: t, body: dBody,
            tabs: [rearTab, frontTab, botTab],
            assembly: xFacingAssembly(xd + t / 2, bayY0, bayY0 + cupH, zBack, zFront, 1),
          })
        );
        addShelfMortise(penShelfId, {
          id: `pen-cup-divider-${k + 1}-bot`,
          worldX: xd + t / 2,
          worldZ: zBack + cupDepth / 2,
          wX: t, wZ: tabW,
        });
        const cupBotLocal = penShelfLocal(xd + t / 2, zBack + cupDepth / 2);
        recordTab(`joint-pen-cup-divider-${k + 1}-bot`, `pen-cup-divider-${k + 1}`, penShelfId, t, tabW, {
          cx: cupBotLocal.cx, cy: cupBotLocal.cy, w: t, h: tabW,
        });
      }
    } else if (penMode === 'slanted_grid') {
      const rows = opts.penGridRows;
      const cols = opts.penGridCols;
      const rowPitch = layout.pen.rowPitch || 58;
      const zDivFront = Math.min(
        layout.zBackInner + 0.86 * Math.max(24, profile.depthAtZ(bayY0) - 2 * t),
        -D / 2 + profile.depthAtZ(H) - 2 * t
      );
      const divDepth = Math.max(14, zDivFront - layout.zBackInner);

      for (let c = 0; c < cols - 1; c++) {
        const xd = zoneX0 + (zoneW * (c + 1)) / cols - t / 2;
        const body = rectPts(t, 0, divDepth, H - bayY0);
        const rearTab = rectPts(0, bayY0 + (H - bayY0) * 0.72 - bayY0, t + TAB_ROOT, tabW);
        const botTab = rectPts(t + divDepth / 2 - tabW / 2, bayY0 - t - bayY0, tabW, t + TAB_ROOT);
        penParts.push(
          buildPanel({
            id: `pen-grid-divider-${c + 1}`,
            name: `Pen Grid Column Divider ${c + 1}`,
            nameAr: `قاطع عمود شبكة الأقلام ${c + 1}`,
            thickness: t, body,
            tabs: [rearTab, botTab],
            assembly: xFacingAssembly(xd + t / 2, bayY0, H, layout.zBackInner, zDivFront, 1),
          })
        );
        const bx = backLocalX(xd + t / 2);
        const by = bayY0 + (H - bayY0) * 0.72;
        backSlots.push({ id: `pen-grid-divider-${c + 1}-rear`, cx: bx, cy: by, w: tabW, h: t });
        recordTab(`joint-pen-grid-divider-${c + 1}-rear`, `pen-grid-divider-${c + 1}`, 'back-wall', tabW, t, {
          cx: bx, cy: by, w: tabW, h: t,
        });
        addShelfMortise(penShelfId, {
          id: `pen-grid-divider-${c + 1}-bot`,
          worldX: xd + t / 2,
          worldZ: layout.zBackInner + divDepth / 2,
          wX: t, wZ: tabW,
        });
        const gridBotLocal = penShelfLocal(xd + t / 2, layout.zBackInner + divDepth / 2);
        recordTab(`joint-pen-grid-divider-${c + 1}-bot`, `pen-grid-divider-${c + 1}`, penShelfId, t, tabW, {
          cx: gridBotLocal.cx, cy: gridBotLocal.cy, w: t, h: tabW,
        });
      }

      for (let k = 1; k < rows; k++) {
        const yBack = bayY0 + k * rowPitch;
        let zf = -D / 2 + profile.depthAtZ(yBack) - t;
        for (let iter = 0; iter < 4; iter++) {
          const yFront = yBack + (zf - layout.zBackInner) * Math.tan(SLANT);
          zf = -D / 2 + Math.min(profile.depthAtZ(yFront), profile.depthAtZ(yBack)) - t / 2;
        }
        const spanZ = Math.max(24, zf - layout.zBackInner);
        const La = spanZ / Math.cos(SLANT);
        const tabLocalY = La * 0.38;
        const body = rectPts(0, 0, zoneW, La);
        const leftTab = rectPts(-t, tabLocalY, t + TAB_ROOT, tabW);
        const rightTab = rectPts(zoneW - TAB_ROOT, tabLocalY, t + TAB_ROOT, tabW);
        // Notch depth: the divider's depth projected onto the 18° slat axis
        // (`divDepth / cos θ`) plus the mitre relief at the slat/divider
        // dihedral — supplied by the angled solver in joinery mode.
        const notchDepth = Math.min(
          La - 4,
          divDepth / Math.cos(SLANT) + (joineryEnabled ? slatDihedralInset : t * 1.5)
        );

        const notches = Array.from({ length: cols - 1 }, (_, c) => {
          const xd = zoneX0 + (zoneW * (c + 1)) / cols - t / 2;
          const lx = xd + t / 2 - zoneX0;
          return rectPts(
            lx - t / 2, -DESK_ORGANIZER_NOTCH_OVERCUT_MM,
            t, notchDepth + DESK_ORGANIZER_NOTCH_OVERCUT_MM
          );
        });
        const outline = subtractRects(unionRects([body, leftTab, rightTab]), notches);
        const bbox = bboxOf(outline);
        penParts.push(
          makePart(
            `pen-grid-slat-${k}`, `Slanted Pen Slat ${k}`, `رف أقلام مائل ${k}`, t,
            [outline], [], slantedAssembly(zoneX0, layout.zBackInner, yBack, bbox, t)
          )
        );

        // Inclined end mortises on the surrounding verticals.
        const pySlot = yBack + Math.sin(SLANT) * (tabLocalY + tabW / 2) - Math.cos(SLANT) * (t / 2);
        const pxSlot = layout.zBackInner + D / 2 + Math.cos(SLANT) * (tabLocalY + tabW / 2) + Math.sin(SLANT) * (t / 2);
        for (const [face, key] of [[zoneX0, 'left'], [zoneX1, 'right']] as const) {
          const host = hostAtFace(face);
          if (!host) continue;
          pushVerticalSlot(
            host,
            {
              id: `pen-grid-slat-${k}-${key}`,
              // Oblique slot projection: the 18° slat crosses the plumb wall
              // plane as a `t / cos θ` band, so the through-slot must be that
              // tall and rotated by the storage angle (engine angled solver).
              cx: pxSlot, cy: pySlot, w: tabW, h: slatSlotDepth,
              angleDeg: DESK_ORGANIZER_PEN_GRID_ANGLE_DEG,
            },
            { id: `joint-pen-slat-${k}-${key}`, partId: `pen-grid-slat-${k}`, tabW, tabD: t }
          );
        }
      }
    }
  }

  // ── 5. Base plate ────────────────────────────────────────────────────────
  // Plate-local millimetres: x = worldX, y = D/2 − worldZ  (the plate is a
  // centred W × D sheet: x ∈ [−W/2, W/2], y ∈ [0, D], y = 0 at the FRONT edge).
  // DO-1 (fixed): every bottom-mortise below used to be authored in a
  // worldX + W/2 / D − worldZ frame, which put half of them outside the sheet
  // and left the other half in the wrong place.
  /** Back-wall bottom tenon row (shared by both back-wall build passes). */
  const backBottomRow = planRow(backWidth, [0.16, 0.38, 0.62, 0.84]);
  /** Back-wall side-nib row measured up the wall height. */
  const backSideRow = planRow(H, [0.22, 0.5, 0.78]);
  /** Back-wall bottom tenons as { rect, worldX }. */
  const backBottomTabs = () =>
    backBottomRow.offsets.map((off, i) => {
      const w = backBottomRow.widths[i];
      return { rect: rectPts(off - w / 2, 0, w, t + TAB_ROOT), worldX: backX0 + off, width: w };
    });
  /** Back-wall side nibs (one per side) as { rect, yCentre, width }. */
  const backSideTabs = () =>
    [-1, 1].map((sign) => {
      const rects: { rect: Point2D[]; yCentre: number; width: number }[] = [];
      backSideRow.offsets.forEach((off, i) => {
        const w = backSideRow.widths[i];
        const yc = clamp(off, w, H - w);
        rects.push({
          rect: sign < 0
            ? rectPts(-t, yc - w / 2, t + TAB_ROOT, w)
            : rectPts(backWidth - TAB_ROOT, yc - w / 2, t + TAB_ROOT, w),
          yCentre: yc,
          width: w,
        });
      });
      return { sign, rects };
    });

  // Bottom tabs of base-mounted verticals.
  for (const v of verticals) {
    if (v.bottomHost !== 'base') continue;
    verticalBottomTabs(v).forEach((b, i) => {
      if (v.kind === 'outer') {
        // The outer wall's bottom tenon opens on the plate's left/right edge.
        const py = D / 2 - b.worldZ;
        baseNotches.push(
          v.normalX > 0
            ? rectPts(W / 2 - t, py - b.width / 2, t + DESK_ORGANIZER_NOTCH_OVERCUT_MM, b.width)
            : rectPts(-W / 2 - DESK_ORGANIZER_NOTCH_OVERCUT_MM, py - b.width / 2, t + DESK_ORGANIZER_NOTCH_OVERCUT_MM, b.width)
        );
        recordTab(`joint-${v.id}-bottom-${i}`, v.id, 'base-plate', t, b.width, {
          cx: v.normalX > 0 ? W / 2 - t / 2 : -W / 2 + t / 2, cy: py, w: t, h: b.width,
        }, true);
      } else {
        baseSlots.push({ id: `${v.id}-base-${i}`, worldX: v.xCentre, worldZ: b.worldZ, wX: t, wZ: b.width });
        recordTab(`joint-${v.id}-bottom-${i}`, v.id, 'base-plate', t, b.width, {
          cx: v.xCentre, cy: D / 2 - b.worldZ, w: t, h: b.width,
        });
      }
    });
  }
  // Back wall bottom tabs -> rear-edge notches.
  backBottomTabs().forEach((b, i) => {
    baseNotches.push(rectPts(b.worldX - b.width / 2, D - t, b.width, t + DESK_ORGANIZER_NOTCH_OVERCUT_MM));
    recordTab(`joint-back-wall-bottom-${i}`, 'back-wall', 'base-plate', b.width, t, {
      cx: b.worldX, cy: D - t / 2, w: b.width, h: t,
    }, true);
  });

  parts.push(
    buildPanel({
      id: 'base-plate', name: 'Base Plate', nameAr: 'لوح القاعدة', thickness: t,
      body: rectPts(-W / 2, 0, W, D),
      notches: baseNotches,
      holes: baseSlots.map((s) => ({
        id: s.id,
        pts: rectPts(s.worldX - s.wX / 2, D / 2 - s.worldZ - s.wZ / 2, s.wX, s.wZ),
      })),
      assembly: horizontalAssembly(-W / 2, W / 2, -D / 2, D / 2, t / 2, -1),
    })
  );

  // ── 6. Back wall ─────────────────────────────────────────────────────────
  {
    const bodyPts = rectPts(0, t, backWidth, H - t);
    const bottomTabs = backBottomTabs().map((b) => b.rect);
    const sideTabs: Point2D[][] = [];
    for (const { sign, rects } of backSideTabs()) {
      for (const nib of rects) {
        sideTabs.push(nib.rect);
        const wall = sign < 0 ? leftWall : rightWall;
        pushVerticalSlot(
          wall,
          {
            id: `${wall.id}-back-${sign < 0 ? 'l' : 'r'}-${nib.yCentre.toFixed(2)}`,
            cx: t / 2, cy: nib.yCentre, w: t, h: nib.width,
            notch: true, notchDir: -1, notchOvercut: DESK_ORGANIZER_NOTCH_OVERCUT_MM,
          },
          { id: `joint-back-${sign < 0 ? 'left' : 'right'}-${nib.yCentre.toFixed(2)}`, partId: 'back-wall', tabW: t, tabD: nib.width }
        );
      }
    }
    parts.push(
      buildPanel({
        id: 'back-wall', name: 'Back Wall', nameAr: 'الجدار الخلفي', thickness: t,
        body: bodyPts,
        tabs: [...bottomTabs, ...sideTabs],
        holes: backSlots.map((s) => ({ id: s.id, pts: rotatedRectPts(s.cx, s.cy, s.w, s.h, 0) })),
        assembly: zFacingAssembly(backX0, backX0 + backWidth, 0, H, -D / 2 + t / 2, -1),
      })
    );
  }

  // ── 7. Deferred horizontal plates (shelves / deck / lips) ────────────────
  for (const sh of deferredShelves) {
    const mortises = (shelfMortises.get(sh.id) ?? []).map((s) => ({
      id: s.id,
      pts: rectPts(
        s.worldX - sh.col.x0 - s.wX / 2,
        sh.frontZ - s.worldZ - s.wZ / 2,
        s.wX, s.wZ
      ),
    }));
    parts.push(
      buildPanel({
        id: sh.id, name: sh.name, nameAr: sh.nameAr, thickness: t,
        body: sh.body, tabs: sh.tabs, holes: mortises, assembly: sh.assembly,
      })
    );
  }
  if (deferredDeck) {
    const d = deferredDeck;
    parts.push(
      buildPanel({
        id: 'drawer-deck', name: 'Drawer Roof Deck', nameAr: 'لوح سقف الأدراج', thickness: t,
        body: d.body, tabs: d.tabs,
        holes: deckSlots.map((s) => ({
          id: s.id,
          pts: rectPts(s.worldX - d.x0 - s.wX / 2, d.frontZ - s.worldZ - s.wZ / 2, s.wX, s.wZ),
        })),
        assembly: d.assembly,
      })
    );
  }
  for (const lip of deferredLips) {
    parts.push(
      buildPanel({
        id: lip.id, name: `File Retaining Lip ${lip.id.split('-').pop()}`, nameAr: 'الشفة الأمامية للملفات',
        thickness: t, body: lip.body, tabs: lip.tabs, assembly: lip.assembly,
      })
    );
  }

  // ── 8. Pen module parts ──────────────────────────────────────────────────
  parts.push(...penParts);

  // ── 9. Vertical profile panels ───────────────────────────────────────────
  for (const v of verticals) {
    const feet = v.kind === 'outer' && opts.includeFeet;
    const body = profileOutline(profile, v.bodyY0, v.bodyY1, D, v.backX, feet);

    const boxBottom = v.bottomHost === 'deck' ? v.bodyY0 - t : 0;
    const bottomRow = verticalBottomTabs(v);
    const bottomTabs = bottomRow.map((b, i) =>
      rectPts(b.worldZ + D / 2 - b.width / 2, boxBottom, b.width, v.bodyY0 - boxBottom + TAB_ROOT)
    );
    // Rear tenon row: engine-planned in joinery mode, historical fractions else.
    const rearSpan = Math.max(rowWidth * 3, v.bodyY1 - v.bodyY0);
    const rearRow = planRow(rearSpan, [0.22, 0.5, 0.78]);
    const rearTabs = v.kind === 'outer'
      ? []
      : rearRow.offsets.map((off, i) => {
          const w = rearRow.widths[i];
          const yc = clamp(
            v.bodyY0 + off,
            v.bodyY0 + w * 1.6,
            Math.max(v.bodyY0 + w * 1.7, v.bodyY1 - w * 1.6)
          );
          return { rect: rectPts(0, yc - w / 2, t + TAB_ROOT, w), yCentre: yc, width: w };
        });

    // Rear tabs -> back-wall mortises.
    // DO-2 (fixed): the back-wall mortise used to be emitted as tabW × t while
    // the tenon is t (across X) × tabW (up Y) — a 90° swap that no tab can
    // enter. The mortise now matches the tenon it was always meant to receive.
    rearTabs.forEach((r, i) => {
      const bx = backLocalX(v.xCentre);
      backSlots.push({ id: `${v.id}-rear-${i}`, cx: bx, cy: r.yCentre, w: t, h: r.width });
      recordTab(`joint-${v.id}-rear-${i}`, v.id, 'back-wall', t, r.width, {
        cx: bx, cy: r.yCentre, w: t, h: r.width,
      });
    });

    // Classify slots: interior → holes, edge → notches.
    const holes: { id: string; pts: Point2D[] }[] = [];
    const notches: Point2D[][] = [];
    for (const s of v.slots) {
      if (s.notch) {
        const dir = s.notchDir ?? 1;
        const oc = s.notchOvercut ?? DESK_ORGANIZER_NOTCH_OVERCUT_MM;
        notches.push(
          dir > 0
            ? rectPts(s.cx - s.w / 2, s.cy - s.h / 2, s.w + oc, s.h)
            : rectPts(s.cx - s.w / 2 - oc, s.cy - s.h / 2, s.w + oc, s.h)
        );
      } else {
        holes.push({
          id: s.id,
          pts: rotatedRectPts(s.cx, s.cy, s.w, s.h, (s.angleDeg ?? 0) * DEG),
        });
      }
    }

    // Decorative pattern clipped away from EVERY tab and mortise.
    const avoid: Point2D[][] = [...bottomTabs, ...rearTabs.map((r) => r.rect), ...notches];
    for (const s of v.slots) {
      avoid.push(rectPts(s.cx - s.w / 2 - 1, s.cy - s.h / 2 - 1, s.w + 2, s.h + 2));
    }
    if (v.kind === 'outer') {
      const deco = buildSidePattern({ pattern: opts.sidePattern, body, avoid, partId: v.id });
      for (const d of deco) {
        holes.push({ id: `${v.id}-deco-${holes.length}`, pts: d.pts });
        cutouts.push(d.record);
      }
    }

    parts.push(
      buildPanel({
        id: v.id, name: v.name, nameAr: v.nameAr, thickness: t,
        body, tabs: [...bottomTabs, ...rearTabs.map((r) => r.rect)],
        notches, holes,
        // DO-5 (fixed): `partLocalToWorld` centres a part on its BOUNDS, so the
        // assembly Y must be the bounds centre. The panel's outline spans
        // [boxBottom, bodyY1] (bottom tenons included); passing the BODY centre
        // placed every vertical panel exactly t/2 (1.3 mm) off its own
        // mortises. Upright panels are now bit-exact in 3D assembly space.
        assembly: xFacingAssembly(v.xCentre, boxBottom, v.bodyY1, -D / 2, D / 2, v.normalX),
      })
    );
  }

  // ── 10. Back wall needs the slots registered by step 9 — rebuild it ──────
  // (The back wall was emitted in step 6 before the vertical panels registered
  // their rear-tab mortises, so replace that part with the complete version.)
  {
    const idx = parts.findIndex((p) => p.id === 'back-wall');
    const bodyPts = rectPts(0, t, backWidth, H - t);
    const bottomTabs = backBottomTabs().map((b) => b.rect);
    const sideTabs: Point2D[][] = [];
    for (const { rects } of backSideTabs()) {
      for (const nib of rects) sideTabs.push(nib.rect);
    }
    // Side notches are cut into the SIDE WALLS (they receive the back wall's
    // side nibs); the back wall itself only carries its bottom tabs.
    const backPart = buildPanel({
      id: 'back-wall', name: 'Back Wall', nameAr: 'الجدار الخلفي', thickness: t,
      body: bodyPts,
      tabs: [...bottomTabs, ...sideTabs],
      holes: backSlots.map((s) => ({ id: s.id, pts: rotatedRectPts(s.cx, s.cy, s.w, s.h, 0) })),
      assembly: zFacingAssembly(backX0, backX0 + backWidth, 0, H, -D / 2 + t / 2, -1),
    });
    if (idx >= 0) parts[idx] = backPart;
    else parts.push(backPart);
  }

  // ── 11. Drawers ──────────────────────────────────────────────────────────
  for (const spec of layout.drawers) {
    parts.push(...buildDrawer(spec, t, tabW, opts.drawerSideClearance, recordTab));
  }

  // ── 12. Metrics ──────────────────────────────────────────────────────────
  const metrics: DeskOrganizerMetrics = {
    partCount: parts.length,
    drawerCount: layout.drawers.length,
    bottomDrawerCount: layout.drawers.filter((d) => d.kind === 'bottom').length,
    shelfDrawerCount: layout.drawers.filter((d) => d.kind === 'shelf').length,
    shelfCount: layout.shelfLevels.length,
    fileBayCount: layout.fileBaySpans.length,
    penMode,
    penPartCount: penParts.length,
    fixedClearanceMm: DESK_ORGANIZER_FIXED_CLEARANCE_MM,
    kerfMm: DESK_ORGANIZER_KERF_MM,
    slidingClearances: { side: sideClear, top: topClear, back: backClear },
    topDepthMm: profile.topDepth,
    shelfDepthsMm: layout.shelfLevels.map((s) => s.bodyDepth),
    drawerBoxes: layout.drawers.map((d) => ({
      id: d.id, width: d.box.width, height: d.box.height, depth: d.box.depth,
    })),
  };

  // ── SmartJoineryEngine telemetry ─────────────────────────────────────────
  // One record per structural interface, on both REAL part ids, with both local
  // centres + keep-out rects. Pure telemetry: it never changes geometry.
  attachJointRecords(parts, buildDeskOrganizerJointRecords(parts, tabs, joinery, t));

  return { options: opts, layout, parts, tabs, cutouts, metrics, joinery, joineryEnabled };
}

/* ─────────────────────────────────────────────────────────────────────────────
 *  SmartJoineryEngine telemetry
 * ───────────────────────────────────────────────────────────────────────────*/

/**
 * Turn the joint ledger into SmartJoineryEngine records.
 *
 * EVERY structural ledger row is registered — there are no phantom rows: DO-3
 * (shelf / drawer-deck rear tongue) and DO-6 (drawer back panel side nibs) were
 * repaired in the geometry, so each row now describes a real, physically
 * mating interface.
 *
 * Every ledger row already names BOTH real emitted parts and the host slot in
 * the host panel's local millimetres, so the 3D world seam point is obtained
 * straight from the host's assembly transform and then inverse-transformed into
 * both panels by `buildWorldMatingPair()` — the male tab centre and female slot
 * centre are consequently two views of one number (exact world-space mating).
 *
 * `tabWidth` is the tab cross-section measured ALONG its edge (the larger of the
 * two ledger dimensions) and the depth is ALWAYS the material thickness of the
 * fixed joint. Moving drawer clearances never appear here.
 */
function buildDeskOrganizerJointRecords(
  parts: Part2D[],
  ledger: readonly DeskOrganizerTabRecord[],
  config: JoineryConfig,
  t: number
): JointRecord[] {
  const byId = new Map(parts.map((p) => [p.id, p]));
  const records: JointRecord[] = [];
  for (const j of ledger) {
    const malePart = byId.get(j.tabPartId);
    const femalePart = byId.get(j.hostPartId);
    if (!malePart || !femalePart) continue;
    const world = partLocalToWorld(femalePart, [j.hostSlot.cx, j.hostSlot.cy]);
    const width = Math.max(j.tabWidthMm, j.tabDepthMm);
    records.push(
      buildWorldMatingPair({
        id: j.id,
        type: j.hostSlot.angleDeg ? 'angled' : 'finger',
        malePart,
        femalePart,
        config,
        worldMatingPoint: world,
        nominalWidth: width,
        maleDepth: t,
        femaleDepth: t,
        maleAxis: 'x',
        femaleAxis: j.hostSlot.w >= j.hostSlot.h ? 'x' : 'y',
      }).record
    );
  }
  return records;
}

// ─────────────────────────────────────────────────────────────────────────────
//  Drawer box builder — five interlocked parts + handle parts
// ─────────────────────────────────────────────────────────────────────────────

function buildDrawer(
  spec: DeskOrganizerDrawerSpec,
  t: number,
  tabW: number,
  sideClear: number,
  recordTab: (
    id: string, tabPartId: string, hostPartId: string, tabWmm: number, tabDmm: number,
    slot: { cx: number; cy: number; w: number; h: number; angleDeg?: number },
    isEdgeNotch?: boolean
  ) => void
): Part2D[] {
  const { bay, box } = spec;
  const { top: topClear, back: backClear } = DESK_ORGANIZER_DRAWER_CLEARANCES;
  const bx0 = bay.x0 + sideClear;
  const bx1 = bay.x1 - sideClear;
  const by0 = bay.y0;
  const bz1 = spec.frontZ;
  const bz0 = bz1 - box.depth;
  const Wd = bx1 - bx0;
  const Hd = box.height;
  const Dd = box.depth;
  const pfx = spec.id;
  const out: Part2D[] = [];

  const botX0 = bx0 + t;
  const botX1 = bx1 - t;
  const botZ0 = bz0 + t;
  const botZ1 = bz1 - t;
  const botW = botX1 - botX0;
  const botD = botZ1 - botZ0;
  // DO-6 (fixed): the side panels run the FULL box depth from the rear face
  // (worldZ = bz0) to the front panel's rear face (bz1 − t), so the back panel
  // (worldZ ∈ [bz0, bz0 + t]) now nests BETWEEN them and its side nibs land in
  // the side panels' rear notches — one physical interface instead of two
  // surfaces one material thickness apart. The box's outer footprint is
  // unchanged, so the drawer's 1.0 / 1.5 / 1.5 mm running clearances are not
  // affected.
  const sideLen = Dd - t;

  // ── Bottom plate (between the side walls, front/back panels inside it) ───
  {
    const body = rectPts(0, 0, botW, botD);
    // py = botZ1 − worldZ  →  py 0 = front, py botD = back.
    const leftTab = rectPts(-t, botD / 2 - tabW / 2, t + TAB_ROOT, tabW);
    const rightTab = rectPts(botW - TAB_ROOT, botD / 2 - tabW / 2, t + TAB_ROOT, tabW);
    const frontTab = rectPts(botW / 2 - tabW / 2, -t, tabW, t + TAB_ROOT);
    const rearTab = rectPts(botW / 2 - tabW / 2, botD - TAB_ROOT, tabW, t + TAB_ROOT);
    out.push(
      buildPanel({
        id: `${pfx}-bottom`, name: 'Drawer Bottom', nameAr: 'قاعدة الدرج', thickness: t,
        body, tabs: [leftTab, rightTab, frontTab, rearTab],
        assembly: horizontalAssembly(botX0, botX1, botZ0, botZ1, by0 + t / 2, 1),
      })
    );
  }

  const frontTabY = Hd / 2;
  const sideBottomSlotPy = sideLen / 2;

  // ── Front panel (full width, carries the handle) ─────────────────────────
  {
    const body = rectPts(0, 0, Wd, Hd);
    const holes: { id: string; pts: Point2D[] }[] = [];
    const notches: Point2D[][] = [];
    const extra: Part2D[] = [];

    // Mortises for the side walls' front tabs and the bottom plate's front tab.
    holes.push({ id: `${pfx}-front-left-slot`, pts: rectPts(t / 2 - t / 2, frontTabY - tabW / 2, t, tabW) });
    holes.push({ id: `${pfx}-front-right-slot`, pts: rectPts(Wd - t - t / 2, frontTabY - tabW / 2, t, tabW) });
    holes.push({ id: `${pfx}-front-bottom-slot`, pts: rectPts(Wd / 2 - tabW / 2, t / 2 - t / 2, tabW, t) });

    if (spec.handleStyle === 'finger_notch') {
      const r = Math.min(22, Wd * 0.16, Hd * 0.3);
      const cx = Wd / 2;
      const n = 20;
      const arc: Point2D[] = [];
      for (let i = 0; i <= n; i++) {
        const a = Math.PI + (Math.PI * i) / n;
        arc.push([cx + r * Math.cos(a), Hd + r * Math.sin(a) * -1]);
      }
      // Semicircular notch opening from the top edge downward.
      const notch: Point2D[] = [[cx - r, Hd + DESK_ORGANIZER_NOTCH_OVERCUT_MM], [cx + r, Hd + DESK_ORGANIZER_NOTCH_OVERCUT_MM]];
      for (let i = 0; i <= n; i++) {
        const a = (Math.PI * i) / n;
        notch.push([cx + r * Math.cos(a), Hd - r * Math.sin(a)]);
      }
      void arc;
      notches.push(cleanPolygon(notch));
    } else if (spec.handleStyle === 'cross_knob') {
      const span = Math.min(34, Wd * 0.3, Hd * 0.55);
      const armW = Math.min(11, span * 0.34);
      const cx = Wd / 2;
      const cy = Hd * 0.55;
      holes.push({ id: `${pfx}-front-knob-hole`, pts: plusPts(cx, cy, span, armW) });
      // Two-piece knob: the cross insert fills the plus mortise exactly and
      // the keyed cap sits on the drawer front's outer face.
      extra.push(
        makePart(
          `${pfx}-knob-cross`, 'Knob Cross', 'صليب المقبض', t,
          [plusPts(0, 0, span, armW)], [],
          zFacingAssembly(bx0 + cx, bx0 + cx, by0 + cy, by0 + cy, bz1 - t / 2, 1)
        ),
        makePart(
          `${pfx}-knob-cap`, 'Knob Cap', 'غطاء المقبض', t,
          [circlePts(0, 0, span * 0.7, 40)],
          [holeOf(`${pfx}-knob-cap-hole`, plusPts(0, 0, span, armW))],
          zFacingAssembly(bx0 + cx, bx0 + cx, by0 + cy, by0 + cy, bz1 + t / 2, 1)
        )
      );
    } else {
      // bar_pull — a horizontal bar pull: two exact tenons entering two
      // vertical mortises in the drawer front, body protruding forward.
      const span = Math.min(72, Wd * 0.6);
      const barT = Math.max(9, t * 3.2);
      const pullDepth = 16;
      const cxW = bx0 + Wd / 2;
      const barY0 = by0 + Hd * 0.62;
      // Pull plate spans Z ∈ [bz1 − t, bz1 + pullDepth]; Y ∈ [barY0, barY0+t].
      const z0 = bz1 - t;
      const z1 = bz1 + pullDepth;
      const totalD = z1 - z0;
      const bodyLocal = rectPts(span / 2 - span / 2, totalD - pullDepth, span, pullDepth);
      // local py = z1 − worldZ → py 0 = front-most (bz1 + pullDepth).
      const tenonL = rectPts(-0, totalD - pullDepth, barT, pullDepth);
      void tenonL;
      // Tenons protrude backward (-Z) at both ends: py ∈ [pullDepth, totalD].
      const tenL = rectPts(0, pullDepth, barT, t + TAB_ROOT);
      const tenR = rectPts(span - TAB_ROOT, pullDepth, barT, t + TAB_ROOT);
      // Bar body: a bowed strip (U in plan) between the tenons.
      const bow = 7;
      const barBody = cleanPolygon([
        [0, pullDepth - bow],
        [span, pullDepth - bow],
        [span, pullDepth + 1],
        [span - TAB_ROOT, pullDepth + 1],
        [span - TAB_ROOT, pullDepth],
        [TAB_ROOT, pullDepth],
        [TAB_ROOT, pullDepth + 1],
        [0, pullDepth + 1],
      ]);
      void bodyLocal;
      extra.push(
        makePart(
          `${pfx}-bar-pull`, 'Bar Pull', 'مقبض سحب عرضي', t,
          [unionRects([tenL, tenR, barBody])], [],
          horizontalAssembly(cxW - span / 2, cxW + span / 2, z0, z1, barY0 + t / 2, 1)
        )
      );
      // Two vertical mortises in the drawer front for the tenons.
      holes.push({
        id: `${pfx}-front-bar-l`,
        pts: rectPts(span / 2 - barT / 2 - span / 2 + span / 2 - span / 2, 0, 0, 0),
      });
      // (Recomputed below with explicit local coordinates.)
      holes.pop();
      holes.push({
        id: `${pfx}-front-bar-l`,
        pts: rectPts(cxW - span / 2 + barT / 2 - barT / 2 - bx0, barY0 - by0 - tabW / 2 + tabW / 2, barT, t),
      });
      holes.pop();
      holes.push({
        id: `${pfx}-front-bar-l`,
        pts: rectPts(cxW - span / 2 - bx0, barY0 - by0, barT, t),
      });
      holes.push({
        id: `${pfx}-front-bar-r`,
        pts: rectPts(cxW + span / 2 - barT - bx0, barY0 - by0, barT, t),
      });
    }
    void sideBottomSlotPy;

    out.push(
      buildPanel({
        id: `${pfx}-front`, name: 'Drawer Front', nameAr: 'واجهة الدرج', thickness: t,
        body, holes, notches,
        assembly: zFacingAssembly(bx0, bx1, by0, by0 + Hd, bz1 - t / 2, 1),
      })
    );
    out.push(...extra);
  }

  // ── Back panel (between the side walls) ──────────────────────────────────
  {
    const body = rectPts(0, 0, botW, Hd);
    const leftTab = rectPts(-t, frontTabY - tabW / 2, t + TAB_ROOT, tabW);
    const rightTab = rectPts(botW - TAB_ROOT, frontTabY - tabW / 2, t + TAB_ROOT, tabW);
    out.push(
      buildPanel({
        id: `${pfx}-back`, name: 'Drawer Back', nameAr: 'خلف الدرج', thickness: t,
        body, tabs: [leftTab, rightTab],
        holes: [{ id: `${pfx}-back-bottom-slot`, pts: rectPts(botW / 2 - tabW / 2, t / 2 - t / 2, tabW, t) }],
        assembly: zFacingAssembly(botX0, botX1, by0, by0 + Hd, bz0 + t / 2, -1),
      })
    );
  }

  // ── Left / right side walls ──────────────────────────────────────────────
  for (const side of ['left', 'right'] as const) {
    const x0 = side === 'left' ? bx0 : bx1 - t;
    const body = rectPts(0, 0, sideLen, Hd);
    // Bottom mortise for the bottom plate's side tab, at the bottom plate's
    // mid-depth (drawing px = Dd/2  ↔  worldZ = bz0 + Dd/2).
    const botSlot = rectPts(Dd / 2 - tabW / 2, t / 2 - t / 2, tabW, t);
    // Front tab (+Z) into the front panel; rear notch for the back panel's nib.
    const frontTab = rectPts(sideLen - TAB_ROOT, frontTabY - tabW / 2, t + TAB_ROOT, tabW);
    const rearNotch = rectPts(-DESK_ORGANIZER_NOTCH_OVERCUT_MM, frontTabY - tabW / 2, t + TAB_ROOT + DESK_ORGANIZER_NOTCH_OVERCUT_MM, tabW);
    out.push(
      buildPanel({
        id: `${pfx}-side-${side}`,
        name: `Drawer Side (${side})`,
        nameAr: side === 'left' ? 'جانب الدرج الأيسر' : 'جانب الدرج الأيمن',
        thickness: t,
        body,
        tabs: [frontTab],
        notches: [rearNotch],
        holes: [{ id: `${pfx}-${side}-bottom-slot`, pts: botSlot }],
        // DO-5 (fixed): `partLocalToWorld` centres a part on its BOUNDS, so the
        // assembly Z centre must be the bounds centre. The outline runs
        // [0, sideLen + t] (front tenon protruding), hence
        // centre = (sideLen + t)/2, and px = 0 must map to worldZ = bz0 (the
        // box's rear face) — the exact local↔world map is `worldZ = px + bz0`.
        assembly: xFacingAssembly(
          x0 + t / 2, by0, by0 + Hd, bz0, bz1 - t, side === 'left' ? -1 : 1,
          (sideLen + t) / 2 + bz0
        ),
      })
    );
  }

  // Every drawer part carries the pull-out kinematics: +Z (front) by 70 % of
  // its own depth at drawerPreview = 1. This is the ONLY motion the organizer
  // exposes, and it never affects the 2D / DXF geometry.
  const slideDistance = box.depth * 0.7;
  const slideDirection: [number, number, number] = [0, 0, 1];
  for (const p of out) {
    if (p.assemblyTransform) {
      p.assemblyTransform.kinematics = {
        type: 'slide',
        axis: slideDirection,
        distance: slideDistance,
      };
    }
    // Mechanism metadata for the interactive 3D viewer + drawer auditor.
    const suffix = p.id.slice(pfx.length + 1);
    const role =
      suffix === 'bottom' || suffix === 'front' || suffix === 'back' ||
      suffix === 'side-left' || suffix === 'side-right'
        ? (suffix as 'bottom' | 'front' | 'back' | 'side-left' | 'side-right')
        : 'handle';
    p.meta = {
      drawerId: spec.id,
      drawerGroupId: spec.id,
      drawerRole: role,
      slideAxis: slideDirection,
      slideDirection,
      maxSlideDistance: slideDistance,
      bayInnerW: bay.clearWidth,
      bayInnerH: bay.clearHeight,
      bayInnerD: bay.clearDepth,
      drawerOuterW: box.width,
      drawerOuterH: box.height,
      drawerOuterD: box.depth,
      sideSlideClearance: sideClear,
      topSlideClearance: topClear,
      rearStopClearance: backClear,
      source: 'desk-organizer',
    };
  }

  // Ledger entries for the drawer's own fixed joints.
  // Bottom plate tabs: side tabs enter the side walls (cross-section tabW along
  // Z × t along Y), front/back tabs enter the front/back panels (tabW along X
  // × t along Y). The side mortises sit at the bottom plate's mid-depth, i.e.
  // at drawing px = Dd/2 of the side panel (DO-6 fix).
  recordTab(`${pfx}-bottom-left`, `${pfx}-bottom`, `${pfx}-side-left`, tabW, t, { cx: Dd / 2, cy: t / 2, w: tabW, h: t });
  recordTab(`${pfx}-bottom-right`, `${pfx}-bottom`, `${pfx}-side-right`, tabW, t, { cx: Dd / 2, cy: t / 2, w: tabW, h: t });
  recordTab(`${pfx}-bottom-front`, `${pfx}-bottom`, `${pfx}-front`, tabW, t, { cx: Wd / 2, cy: t / 2, w: tabW, h: t });
  recordTab(`${pfx}-bottom-rear`, `${pfx}-bottom`, `${pfx}-back`, tabW, t, { cx: botW / 2, cy: t / 2, w: tabW, h: t });
  // Side-wall front tabs protrude +Z into the front panel (t along X × tabW along Y).
  recordTab(`${pfx}-left-front`, `${pfx}-side-left`, `${pfx}-front`, t, tabW, { cx: t / 2, cy: frontTabY, w: t, h: tabW });
  recordTab(`${pfx}-right-front`, `${pfx}-side-right`, `${pfx}-front`, t, tabW, { cx: Wd - t / 2, cy: frontTabY, w: t, h: tabW });
  // Back-panel side tabs protrude ±X into the side walls' rear notches
  // (t along the wall's depth × tabW along its height).
  recordTab(`${pfx}-left-rear`, `${pfx}-back`, `${pfx}-side-left`, t, tabW, { cx: t / 2, cy: frontTabY, w: t, h: tabW }, true);
  recordTab(`${pfx}-right-rear`, `${pfx}-back`, `${pfx}-side-right`, t, tabW, { cx: t / 2, cy: frontTabY, w: t, h: tabW }, true);

  return out;
}

/** Studio registry wrapper. */
export function deskOrganizerGenerator(params: DeskOrganizerOptions): Part2D[] {
  return solveDeskOrganizer(params).parts;
}
