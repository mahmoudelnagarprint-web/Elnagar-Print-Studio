/**
 * ServingTray — native parametric serving / hospitality tray generator.
 * `مولد صينية التقديم والضيافة`
 *
 * ── Geometry model (v3 — continuous top deck) ────────────────────────────────
 * World up is +Y. Single outer walls (thickness t) form the tray perimeter;
 * there is exactly ONE wall per side — no inner perimeter fences. The base
 * plate and the continuous MDF Top Deck both overhang the walls by `overhang`.
 *
 *   Base plate : rounded sheet, Y ∈ [0, t], footprint W+2t+2·oh × D+2t+2·oh.
 *   Walls      : Y ∈ [t, t+H]. Front/back walls span the full outer width and
 *                close the corners; left/right walls butt between them.
 *   Dividers   : full height Y ∈ [t, t+H], end tenons (exactly t long) enter
 *                through-mortises in the single outer wall; crossings are
 *                half-laps. Every divider carries two top tenons into the deck.
 *   Top deck   : one continuous rounded MDF sheet, Y ∈ [t+H, t+H+td],
 *                td = max(t, lidThickness). Every compartment becomes a closed
 *                opening matching `lidShape` (circle / rounded square / plain).
 *                Walls and dividers lock into it with exact t × tabW mortises.
 *   Lids       : drop-in lids sit flush in the deck openings on inner ledge
 *                frames; overlay lids rest on the deck with +6 mm overlap.
 *   Tissue bay : `drawer` keeps the deck continuous and cuts a styled slot +
 *                decorative cut-outs; `hinged_lid` cuts a bay opening and adds
 *                a flush wooden MDF hinged lid that carries the same slot.
 *   Drawer     : fully contained inside the solved tissue bay at preview 0,
 *                with 1.0 mm clearance on every side; slides out along ±Z.
 *
 * Materials: structural parts (plate, walls, dividers, deck, hinged tissue lid,
 * drawer) are `mdf`; drop-in / overlay cell lids and knobs are `acrylic`.
 *
 * All contours are closed, outers CCW, holes CW. Fixed joints carry zero kerf;
 * only genuinely moving parts (lids, drawer, hinge pin) get explicit clearance.
 */

import type { Contour2D, JoineryConfig, JointRecord, Part2D, Point2D } from '../types';
import {
  attachJointRecords,
  buildHalfLapJoint,
  buildWorldMatingPair,
  planEdgeIntervals,
  resolveJoineryConfig,
} from '../joinery-engine';
import {
  boundsOf,
  circleHole,
  circlePoints,
  makePart,
  roundedRectPoints,
  subtractPolys,
  unionRects,
} from '../variant-kit';
import {
  DRAWER_BOTTOM_RISE_MM,
  DRAWER_MAX_SIDE_CLEARANCE_MM,
  DRAWER_MIN_SIDE_CLEARANCE_MM,
  DRAWER_REAR_CLEARANCE_MM,
  DRAWER_SLIDE_RATIO,
  DRAWER_TOP_CLEARANCE_MM,
  buildFivePieceDrawer,
} from '../drawer-box';

/* ─────────────────────────────────────────────────────────────────────────────
 *  MOVING vs STRUCTURAL clearance — THE isolation rule of this generator
 *  ───────────────────────────────────────────────────────────────────────────
 *  The SmartJoineryEngine `JoineryConfig` describes FIXED wood-to-wood joints
 *  only. Two clearances in this file are *mechanism* clearances — they exist so
 *  a part can physically MOVE, and they must never be derived from, merged
 *  with, or scaled by `config.clearance` / `config.kerf`:
 *
 *    · drawer box  → 1.0 mm on every side of the solved tissue bay (slides ±Z)
 *    · drop-in lid → 0.6 mm (default) inset inside its deck opening (drops in)
 *
 *  They are declared here as named constants, used verbatim below, and asserted
 *  by `assertServingTrayClearanceIsolation()` so a future edit cannot quietly
 *  route the structural config into a moving fit. The hinge pin bore
 *  (+0.15 mm) and the knob mortises (+0.1 mm) are likewise hardware fits and
 *  stay literal.
 * ───────────────────────────────────────────────────────────────────────────*/
export const SERVING_TRAY_DRAWER_CLEARANCE_MM = 1.0;
export const SERVING_TRAY_LID_CLEARANCE_MM = 0.6;
/** Structural (fixed) fit clearance fed to the joinery engine — always 0 here. */
export const SERVING_TRAY_STRUCTURAL_CLEARANCE_MM = 0;

// ── Public option / result types ─────────────────────────────────────────────

export type ServingTrayLayoutPreset = 'grid' | 'quincunx_5' | 'asymmetric_4';
export type ServingTrayLidShape = 'rounded_square' | 'circle' | 'none';
export type ServingTrayLidMountStyle = 'drop_in' | 'overlay';
export type ServingTrayTissuePosition = 'right' | 'left' | 'center' | 'back';
export type ServingTrayTissueAccessMode = 'drawer' | 'hinged_lid';
export type ServingTraySidePattern = 'islamic_geo' | 'sunburst' | 'plain';
export type ServingTrayTissueSlotStyle = 'oval' | 'wave' | 'pill' | 'rounded_rect';
export type ServingTrayDecorMode = 'engrave' | 'cut';

export interface ServingTrayOptions {
  width: number;
  depth: number;
  height: number;
  thickness: number;
  lidThickness?: number;
  rimMargin?: number;
  cornerRadius?: number;
  tabWidth?: number;
  /** Deck / base-plate overhang beyond the wall outer face, mm. */
  overhang?: number;
  // Layout
  layoutPreset?: ServingTrayLayoutPreset;
  cols?: number;
  rows?: number;
  // Lids
  lidShape?: ServingTrayLidShape;
  lidMountStyle?: ServingTrayLidMountStyle;
  lidClearance?: number;
  includeLidKnobs?: boolean;
  // Tissue bay
  includeTissueBox?: boolean;
  tissuePosition?: ServingTrayTissuePosition;
  tissueBayWidth?: number;
  tissueAccessMode?: ServingTrayTissueAccessMode;
  /** Styled tissue pull-out slot (both access modes). */
  tissueSlotStyle?: ServingTrayTissueSlotStyle;
  /** Slot long-axis length, mm (default 110, clamped inside the bay). */
  tissueSlotLength?: number;
  /** Slot short-axis width, mm (default 36, clamped 22–55). */
  tissueSlotWidth?: number;
  /** Per-side MOVING drawer slide clearance, mm (0.5–2.5, default 1.0). */
  drawerSideClearance?: number;
  // Decoration / hardware
  sidePattern?: ServingTraySidePattern;
  includeSideHandles?: boolean;
  /** Auto-size request + preferred square cell size (mm). */
  autoSize?: boolean;
  targetCellSize?: number;
  /** Pre-normalised (upright Y) decoration loops for the side walls. */
  customSideDecor?: Point2D[][];
  /** Pre-normalised decoration loops for the tissue top (deck or hinged lid). */
  customTissueTopDecor?: Point2D[][];
  /** Pre-normalised decoration loops for every cell lid. */
  customLidDecor?: Point2D[][];
  /** Artwork fill of the safe zone, 0.2–1.0 (default 1 = largest fit). */
  sideDecorScale?: number;
  tissueTopDecorScale?: number;
  lidDecorScale?: number;
  /** Lid decoration: engrave (separate layer) or cut (closed holes). */
  lidDecorMode?: ServingTrayDecorMode;
  /** 3D preview: drawer / lid opening amount 0..1 (geometry unaffected). */
  mechanismPreview?: number;
  /**
   * SmartJoineryEngine configuration — the ONE studio-wide joinery contract.
   *
   * When supplied it drives every FIXED structural joint (outer-wall ↔ deck
   * tenons, divider through-tenons, divider half-laps, wall ↔ base-plate
   * tenons) through the engine solvers. When absent the historical hard-coded
   * distribution is preserved byte-for-byte.
   *
   * It NEVER touches the moving drawer (1.0 mm) / lid (0.6 mm) clearances.
   */
  joinery?: Partial<JoineryConfig>;
}

export interface ServingTrayCell {
  id: string;
  /** Cross-section of the compartment opening (face offsets). */
  x0: number; x1: number; z0: number; z1: number;
}

/** One half-lap notch on a divider, sourced from `buildHalfLapJoint`. */
export interface ServingTrayLap {
  /** Station along the run (world mm). */
  at: number;
  /** Which edge the notch is cut from. */
  from: 'top' | 'bot';
  /** Notch width across the run — the crossing panel thickness + fit clearance. */
  width: number;
  /** Notch depth measured from that edge. */
  depth: number;
}

export interface ServingTrayFence {
  /** 'Z' = panel runs along Z (normal X); 'X' = panel runs along X (normal Z). */
  run: 'X' | 'Z';
  at: number;
  from: number;
  to: number;
  /** End tenons as ABSOLUTE spans along the run (each exactly t long). */
  ends: [number, number][];
  /** Cross-run width of every end tenon (paired with the wall through-mortise). */
  endTabWidth: number;
  /** Half-lap notches: station, edge, exact width and depth. */
  laps: ServingTrayLap[];
  /** Top tenon centres along the run (each `topTabWidths[i]` wide, td tall). */
  topTabs: number[];
  /** Cross-run width of each top tenon (aligned with `topTabs`). */
  topTabWidths: number[];
  role: string;
}

export interface ServingTrayOpening {
  cellId: string;
  shape: ServingTrayLidShape;
  x0: number; x1: number; z0: number; z1: number;
  cx: number; cz: number;
  radius: number | null;
}

export interface ServingTrayDeckMortise {
  id: string;
  /** Plan centre + size (world X / Z). */
  cx: number; cz: number;
  w: number; h: number;
}

export interface ServingTrayWallSpec {
  id: string;
  side: 'front' | 'back' | 'left' | 'right';
  /** Plane coordinate (world Z for front/back, world X for left/right). */
  at: number;
  runLength: number;
  /** Divider mortise centres along the run, world coordinate. */
  mortises: number[];
  /** Cross-run width of each divider mortise (aligned with `mortises`). */
  mortiseWidths: number[];
  /** Top tenon centres along the run, world coordinate. */
  topTabs: number[];
  /** Cross-run width of each top tenon (aligned with `topTabs`). */
  topTabWidths: number[];
  /**
   * Bottom tenon centres along the run into the base plate. Emitted only when
   * an explicit `joinery` config is supplied (the historical tray is glued to
   * its base plate, so the default output must not grow bottom tenons).
   */
  bottomTabs: number[];
  /** Cross-run width of each bottom tenon (aligned with `bottomTabs`). */
  bottomTabWidths: number[];
}

export interface ServingTrayDrawer {
  exit: 'front' | 'back';
  /** Drawer box outer width (world X). */
  outerW: number;
  outerD: number;
  boxH: number;
  /** X extent at rest. */
  x0: number; x1: number;
  /** Z extent at rest (preview 0) — front face outer plane to rear face. */
  rearZ: number;
  frontZ: number;
  /** Opening in the exit wall (world Y for the vertical span). */
  winW: number;
  winH: number;
  winCx: number;
  winCy: number;
  winBottom: number;
  winTop: number;
  /** Per-side MOVING slide clearance (mm). */
  clearance: number;
  /** Isolated top / rear running clearances (mm). */
  topClearance: number;
  rearClearance: number;
  /** Bay clear inner opening this drawer was sized from (mm). */
  bayInnerW: number;
  bayInnerH: number;
  bayInnerD: number;
  bottomY: number;
  faceW: number;
  faceH: number;
  faceZ: number;
  slideDistance: number;
  slideDirection: 1 | -1;
  drawerId: string;
}

export interface ServingTrayHinge {
  axisY: number;
  axisZ: number;
  rPin: number;
  rBore: number;
  rTabHole: number;
  lidX0: number;
  lidX1: number;
  lidZ0: number;
  lidZ1: number;
  padW: number;
}

export interface ServingTrayModel {
  W: number; D: number; H: number; t: number; lt: number; td: number; oh: number;
  rm: number; cornerRadius: number; tabW: number; lidClearance: number;
  layoutPreset: ServingTrayLayoutPreset;
  cols: number; rows: number;
  lidShape: ServingTrayLidShape;
  lidMountStyle: ServingTrayLidMountStyle;
  includeLidKnobs: boolean;
  includeTissueBox: boolean;
  tissuePosition: ServingTrayTissuePosition;
  tissueBayWidth: number;
  tissueAccessMode: ServingTrayTissueAccessMode;
  tissueSlotStyle: ServingTrayTissueSlotStyle;
  tissueSlotLength: number;
  tissueSlotWidth: number;
  tissueSlot: Point2D[] | null;
  sidePattern: ServingTraySidePattern;
  includeSideHandles: boolean;
  lidDecorMode: ServingTrayDecorMode;
  mechanismPreview: number;
  xLines: number[];
  zLines: number[];
  cells: ServingTrayCell[];
  lidCells: ServingTrayCell[];
  fences: ServingTrayFence[];
  bay: { x0: number; x1: number; z0: number; z1: number } | null;
  openings: ServingTrayOpening[];
  deckMortises: ServingTrayDeckMortise[];
  /** Wall ↔ base-plate mortises in the plate (joinery mode only). */
  baseMortises: ServingTrayDeckMortise[];
  walls: ServingTrayWallSpec[];
  /** Deck footprint. */
  deck: { x0: number; x1: number; z0: number; z1: number; radius: number };
  drawer: ServingTrayDrawer | null;
  hinge: ServingTrayHinge | null;
  xWall: { inner: number; outer: number };
  zWall: { inner: number; outer: number };
  /** The ONE resolved structural joinery contract for this solve. */
  joinery: JoineryConfig;
  /** True when the caller supplied an explicit `joinery` block. */
  joineryEnabled: boolean;
  ok: boolean;
}

export interface ServingTrayMetrics {
  partCount: number;
  cellCount: number;
  dividerCount: number;
  bayW: number | null;
  drawerClearanceX: number | null;
  lidClearance: number;
  lidCount: number;
  hingeAxisZ: number | null;
  minimalFeatureMm: number;
  deckThickness: number;
}

// ── Small geometry helpers ───────────────────────────────────────────────────

const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));
const round1 = (v: number) => Math.round(v * 10) / 10;

/** Signed area (positive = CCW). */
export function signedArea2(pts: Point2D[]): number {
  let a = 0;
  for (let i = 0; i < pts.length; i++) {
    const p = pts[i];
    const q = pts[(i + 1) % pts.length];
    a += p[0] * q[1] - q[0] * p[1];
  }
  return a / 2;
}

/** Force a polygon to CCW. */
export function toCcw(pts: Point2D[]): Point2D[] {
  return signedArea2(pts) < 0 ? [...pts].reverse() : [...pts];
}

/** Axis-aligned rectangle polygon (CCW). */
export function rectPts(ox: number, oy: number, ow: number, oh: number): Point2D[] {
  return [
    [ox, oy],
    [ox + ow, oy],
    [ox + ow, oy + oh],
    [ox, oy + oh],
  ];
}

/** Clockwise rectangular hole contour. */
export function slotHole(id: string, cx: number, cy: number, w: number, h: number): Contour2D {
  return {
    id,
    points: rectPts(cx - w / 2, cy - h / 2, w, h).reverse(),
    isHole: true,
    closed: true,
    layer: 'cut',
  };
}

/** Convert a closed point loop into a CW hole contour. */
export function holeFromPolygon(id: string, points: Point2D[]): Contour2D {
  return {
    id,
    points: toCcw(points).reverse(),
    isHole: true,
    closed: true,
    layer: 'cut',
  };
}

/** Convert a closed point loop into a CCW engrave contour. */
export function engraveFromPolygon(id: string, points: Point2D[]): Contour2D {
  return {
    id,
    points: toCcw(points),
    isHole: false,
    closed: true,
    layer: 'engrave',
  };
}

function diamondHole(id: string, cx: number, cy: number, r: number): Contour2D {
  return holeFromPolygon(id, [
    [cx, cy - r],
    [cx + r, cy],
    [cx, cy + r],
    [cx - r, cy],
  ]);
}

/** n evenly spaced internal split lines over [a,b]. */
function splitLines(a: number, b: number, n: number): number[] {
  const out: number[] = [];
  for (let i = 1; i <= n - 1; i++) out.push(a + ((b - a) * i) / n);
  return out;
}

/** Deduplicate consecutive points (closed loop). */
function cleanLoop(points: Point2D[]): Point2D[] {
  const out: Point2D[] = [];
  for (const p of points) {
    if (!Number.isFinite(p[0]) || !Number.isFinite(p[1])) continue;
    const last = out[out.length - 1];
    if (last && Math.hypot(p[0] - last[0], p[1] - last[1]) < 1e-6) continue;
    out.push([p[0], p[1]]);
  }
  while (out.length > 2) {
    const a = out[0];
    const b = out[out.length - 1];
    if (Math.hypot(a[0] - b[0], a[1] - b[1]) < 1e-6) out.pop();
    else break;
  }
  return out;
}

/**
 * Styled tissue slot polygon centred on (cx, cy) with its long axis along X.
 * `length` is the long axis, `width` the short axis.
 */
export function tissueSlotPoints(
  style: ServingTrayTissueSlotStyle,
  cx: number,
  cy: number,
  length: number,
  width: number
): Point2D[] {
  const L = Math.max(8, length);
  const W = Math.max(4, width);
  const rx = L / 2;
  const ry = W / 2;
  if (style === 'oval') {
    const pts: Point2D[] = [];
    const n = 56;
    for (let i = 0; i < n; i++) {
      const a = (i / n) * Math.PI * 2;
      pts.push([cx + rx * Math.cos(a), cy + ry * Math.sin(a)]);
    }
    return pts;
  }
  if (style === 'pill') {
    const r = Math.min(ry, rx - 0.01);
    return roundedRectPoints(cx - rx, cy - ry, L, W, Math.max(0.1, r), 18);
  }
  if (style === 'rounded_rect') {
    const r = Math.min(ry - 0.01, 7);
    return roundedRectPoints(cx - rx, cy - ry, L, W, Math.max(0.1, r), 10);
  }
  // wave: sinusoidal top/bottom band.
  const amp = Math.min(W * 0.2, 4);
  const top: Point2D[] = [];
  const bot: Point2D[] = [];
  const n = 40;
  for (let i = 0; i <= n; i++) {
    const t = i / n;
    const x = cx - rx + L * t;
    const env = Math.sin(Math.PI * t); // taper the ends
    const dy = amp * Math.sin(t * Math.PI * 4) * env;
    // Amplitude stays INSIDE the nominal width envelope.
    top.push([x, cy + (ry - amp) + dy]);
    bot.push([x, cy - (ry - amp) + dy]);
  }
  return [...top, ...bot.reverse()];
}

/** Scale + centre a set of loops into a target rectangle, preserving Y up. */
function fitDecor(
  loops: Point2D[][],
  target: { x0: number; y0: number; x1: number; y1: number },
  maxScale = 1
): Point2D[][] {
  const clean = loops.map(cleanLoop).filter((l) => l.length >= 3);
  if (clean.length === 0) return [];
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const l of clean) {
    for (const [x, y] of l) {
      if (x < minX) minX = x;
      if (y < minY) minY = y;
      if (x > maxX) maxX = x;
      if (y > maxY) maxY = y;
    }
  }
  const bw = maxX - minX;
  const bh = maxY - minY;
  if (!(bw > 0) || !(bh > 0)) return [];
  const tw = target.x1 - target.x0;
  const th = target.y1 - target.y0;
  if (!(tw > 1) || !(th > 1)) return [];
  const s = Math.min(tw / bw, th / bh, maxScale);
  const ox = target.x0 + (tw - bw * s) / 2;
  const oy = target.y0 + (th - bh * s) / 2;
  return clean.map((l) => l.map(([x, y]) => [ox + (x - minX) * s, oy + (y - minY) * s] as Point2D));
}

/** Shrink a target rectangle about its centre by a fill fraction 0.2–1.0. */
function shrinkBand(
  target: { x0: number; y0: number; x1: number; y1: number },
  fill: number | undefined
): { x0: number; y0: number; x1: number; y1: number } {
  const f = clamp(fill ?? 1, 0.2, 1);
  if (f >= 0.999) return target;
  const cx = (target.x0 + target.x1) / 2;
  const cy = (target.y0 + target.y1) / 2;
  const hw = ((target.x1 - target.x0) * f) / 2;
  const hh = ((target.y1 - target.y0) * f) / 2;
  return { x0: cx - hw, y0: cy - hh, x1: cx + hw, y1: cy + hh };
}

/** Largest free sub-rectangle around a central obstacle (for decor placement). */
function freeBand(
  outer: { x0: number; x1: number; y0: number; y1: number },
  obstacle: { x0: number; x1: number; y0: number; y1: number } | null,
  margin: number
): { x0: number; y0: number; x1: number; y1: number } {
  if (!obstacle) {
    return {
      x0: outer.x0 + margin,
      y0: outer.y0 + margin,
      x1: outer.x1 - margin,
      y1: outer.y1 - margin,
    };
  }
  const bands = [
    { x0: outer.x0 + margin, y0: outer.y0 + margin, x1: obstacle.x0 - margin, y1: outer.y1 - margin },
    { x0: obstacle.x1 + margin, y0: outer.y0 + margin, x1: outer.x1 - margin, y1: outer.y1 - margin },
    { x0: outer.x0 + margin, y0: outer.y0 + margin, x1: outer.x1 - margin, y1: obstacle.y0 - margin },
    { x0: outer.x0 + margin, y0: obstacle.y1 + margin, x1: outer.x1 - margin, y1: outer.y1 - margin },
  ];
  let best = bands[0];
  let bestArea = -Infinity;
  for (const b of bands) {
    const area = Math.max(0, b.x1 - b.x0) * Math.max(0, b.y1 - b.y0);
    if (area > bestArea) {
      bestArea = area;
      best = b;
    }
  }
  return best;
}

type Kinematics = NonNullable<Part2D['assemblyTransform']>['kinematics'];

// ─────────────────────────────────────────────────────────────────────────────
//  Auto sizing
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Compute a balanced width/depth for the requested layout + tissue bay. The
 * returned size is always inside the solver's supported envelope, so clamping
 * never produces an impossible layout.
 */
export function autoSizeServingTray(options: ServingTrayOptions): {
  width: number;
  depth: number;
  cellSize: number;
} {
  const t = clamp(Number(options.thickness) || 2.6, 2.6, 4);
  const oh = clamp(Number(options.overhang ?? 6), 0, 12);
  const rm = clamp(Number(options.rimMargin ?? 12), 8, 25);
  const target = clamp(Number(options.targetCellSize ?? 95), 60, 160);
  const cols = clamp(Math.round(Number(options.cols) || 2), 1, 4);
  const rows = clamp(Math.round(Number(options.rows) || 2), 1, 3);
  const layout = options.layoutPreset ?? 'grid';
  const includeBay = options.includeTissueBox !== false;
  const pos = options.tissuePosition ?? 'right';
  const bw = clamp(Number(options.tissueBayWidth ?? 115), 85, 150);

  // Number of cell columns actually needed by the preset.
  const effectiveCols = layout === 'quincunx_5' ? Math.max(cols, 3) : layout === 'asymmetric_4' ? Math.max(cols, 2) : cols;
  const effectiveRows = layout === 'quincunx_5' ? Math.max(rows, 3) : rows;

  let width = effectiveCols * target + (effectiveCols - 1) * t + 2 * rm + 2 * t + 2 * oh;
  let depth = effectiveRows * target + (effectiveRows - 1) * t + 2 * rm + 2 * t + 2 * oh;

  if (includeBay) {
    if (pos === 'back') depth += bw + t + 8;
    else width += bw + t + 8;
  }
  if (layout === 'asymmetric_4') width += target * 0.35;

  return {
    width: round1(clamp(width, 180, 600)),
    depth: round1(clamp(depth, 150, 450)),
    cellSize: target,
  };
}

// ─────────────────────────────────────────────────────────────────────────────
//  Layout solver
// ─────────────────────────────────────────────────────────────────────────────

export function solveServingTray(options: ServingTrayOptions): ServingTrayModel {
  const sized = options.autoSize ? autoSizeServingTray(options) : null;
  const W = clamp(Number(sized?.width ?? options.width) || 340, 180, 600);
  const D = clamp(Number(sized?.depth ?? options.depth) || 240, 150, 450);
  const H = clamp(Number(options.height) || 75, 45, 130);
  const t = clamp(Number(options.thickness) || 2.6, 2.6, 4);
  const lt = clamp(Number(options.lidThickness ?? 2.0), 1.5, 4);
  const td = Math.max(t, lt);
  const oh = clamp(Number(options.overhang ?? 6), 0, 12);
  const rm = clamp(Number(options.rimMargin ?? 12), 8, 25);
  const cornerRadius = clamp(Number(options.cornerRadius ?? 10), 0, 25);
  const tabW = clamp(Number(options.tabWidth ?? 10), 8, 16);
  // ── THE one joinery contract for this solve ────────────────────────────────
  // Resolved exactly ONCE and carried on the model, so `solveServingTray()` and
  // `servingTrayGenerator()` can never disagree about tab widths or counts.
  // `clearance` is the STRUCTURAL (fixed-joint) fit clearance. The moving
  // drawer (1.0 mm) and lid (0.6 mm) clearances are deliberately NOT routed
  // through the config — see SERVING_TRAY_*_CLEARANCE_MM above.
  const joineryEnabled = options.joinery != null;
  const joinery = resolveJoineryConfig({
    joinery: options.joinery,
    thickness: t,
    fingerWidth: tabW,
    clearance: SERVING_TRAY_STRUCTURAL_CLEARANCE_MM,
  });
  /** Structural cross-section width for an engine-driven (non-legacy) tenon. */
  const structuralTabWidth = (span: number): number =>
    joineryEnabled
      ? clamp(joinery.tabWidth, joinery.minTabWidth, Math.max(joinery.minTabWidth, Math.min(24, span / 2)))
      : tabW;
  /**
   * `planEdgeIntervals()` plan for one run, kept clear of the deck / base-plate
   * corner arcs (`cornerKeep` at each end) and of any obstacle (half-lap
   * stations) so an engine-planned tenon can never land outside the sheet that
   * receives it, nor on top of a crossing divider.
   */
  const planRun = (
    runLength: number,
    cornerKeep: number,
    obstacles: readonly { start: number; end: number; reason?: string }[] = []
  ) => {
    const blocked: { start: number; end: number; reason?: string }[] = [...obstacles];
    if (cornerKeep > 0.5 && cornerKeep * 2 < runLength) {
      blocked.push({ start: 0, end: cornerKeep, reason: 'deck/base corner arc' });
      blocked.push({ start: runLength - cornerKeep, end: runLength, reason: 'deck/base corner arc' });
    }
    return planEdgeIntervals(runLength, joinery, blocked, { preserveMargin: true });
  };
  /**
   * Deck = base-plate footprint corner radius. Hoisted ahead of the tenon
   * planning so engine-planned rows can stay inside the rounded sheet.
   */
  const plateRadius = clamp(
    cornerRadius + t + oh,
    0.5,
    Math.min(W + 2 * t + 2 * oh, D + 2 * t + 2 * oh) / 2 - 2
  );
  /** Run-end length consumed by a rounded corner (0 when the corner is inside). */
  const cornerKeep = Math.max(0, plateRadius - oh);
  /**
   * Tenon row for one run. With no explicit `joinery` block this returns the
   * historical `legacyCentres`/`tabW` pair byte-identically; with one it follows
   * `planEdgeIntervals()` (widths and count straight from the contract).
   */
  const makeTenonRow = (
    runLength: number,
    legacyCentres: number[],
    cornerKeep: number,
    obstacles: readonly { start: number; end: number; reason?: string }[] = [],
    /** Panel-local coordinate of the run start (walls are centred, fences are absolute). */
    origin: number = -runLength / 2
  ): { centres: number[]; widths: number[] } => {
    if (!joineryEnabled) {
      return { centres: [...legacyCentres], widths: legacyCentres.map(() => tabW) };
    }
    const plan = planRun(runLength, cornerKeep, obstacles);
    if (plan.tabCount === 0) {
      return { centres: [...legacyCentres], widths: legacyCentres.map(() => tabW) };
    }
    return {
      centres: plan.intervals.map((iv) => (iv.start + iv.end) / 2 + origin),
      widths: plan.intervals.map((iv) => iv.end - iv.start),
    };
  };
  const layoutPreset: ServingTrayLayoutPreset = ['grid', 'quincunx_5', 'asymmetric_4'].includes(
    options.layoutPreset as ServingTrayLayoutPreset
  )
    ? (options.layoutPreset as ServingTrayLayoutPreset)
    : 'grid';
  const includeTissueBox = options.includeTissueBox !== false;
  const tissuePosition: ServingTrayTissuePosition = ['right', 'left', 'center', 'back'].includes(
    options.tissuePosition as ServingTrayTissuePosition
  )
    ? (options.tissuePosition as ServingTrayTissuePosition)
    : 'right';
  const tissueBayWidth = clamp(Number(options.tissueBayWidth ?? 115), 85, 150);
  const tissueAccessMode: ServingTrayTissueAccessMode =
    options.tissueAccessMode === 'hinged_lid' ? 'hinged_lid' : 'drawer';
  const tissueSlotStyle: ServingTrayTissueSlotStyle = ['oval', 'wave', 'pill', 'rounded_rect'].includes(
    options.tissueSlotStyle as ServingTrayTissueSlotStyle
  )
    ? (options.tissueSlotStyle as ServingTrayTissueSlotStyle)
    : 'oval';
  const sidePattern: ServingTraySidePattern = ['islamic_geo', 'sunburst', 'plain'].includes(
    options.sidePattern as ServingTraySidePattern
  )
    ? (options.sidePattern as ServingTraySidePattern)
    : 'islamic_geo';
  const includeSideHandles = options.includeSideHandles === true;
  const lidShape: ServingTrayLidShape = ['rounded_square', 'circle', 'none'].includes(
    options.lidShape as ServingTrayLidShape
  )
    ? (options.lidShape as ServingTrayLidShape)
    : 'rounded_square';
  const lidMountStyle: ServingTrayLidMountStyle =
    options.lidMountStyle === 'overlay' ? 'overlay' : 'drop_in';
  const includeLidKnobs = options.includeLidKnobs !== false;
  // MOVING clearance (drop-in lids). Explicitly independent of the structural
  // joinery contract: `options.lidClearance` is the only thing that can change
  // it, never `joinery.clearance` / `joinery.kerf`.
  const lidClearance = clamp(
    Number(options.lidClearance ?? SERVING_TRAY_LID_CLEARANCE_MM),
    0.3,
    1.5
  );
  const lidDecorMode: ServingTrayDecorMode = options.lidDecorMode === 'cut' ? 'cut' : 'engrave';
  const mechanismPreview = clamp(Number(options.mechanismPreview ?? 0), 0, 1);

  let cols = clamp(Math.round(Number(options.cols) || 2), 1, 4);
  let rows = clamp(Math.round(Number(options.rows) || 2), 1, 3);
  const bayCentered = includeTissueBox && tissuePosition === 'center';
  if (bayCentered && cols % 2 !== 0) cols += 1;
  cols = clamp(cols, 1, 4);

  const Xf0 = -W / 2 + rm;
  const Xf1 = W / 2 - rm;
  const Zf0 = -D / 2 + rm;
  const Zf1 = D / 2 - rm;
  const fieldW = Xf1 - Xf0;
  const fieldD = Zf1 - Zf0;

  // ── Tissue bay footprint (always inside the inset compartment field) ──────
  let bay: ServingTrayModel['bay'] = null;
  if (includeTissueBox) {
    if (tissuePosition === 'back') {
      const bid = Math.min(tissueBayWidth, fieldD - 3 * t - 8);
      if (bid >= 70) bay = { x0: Xf0, x1: Xf1, z0: Zf0, z1: Zf0 + bid };
    } else {
      const bid = Math.min(tissueBayWidth, fieldW - 3 * t - 8);
      if (bid >= 70) {
        let x0: number;
        if (tissuePosition === 'right') x0 = Xf1 - bid;
        else if (tissuePosition === 'left') x0 = Xf0;
        else x0 = (Xf0 + Xf1 - bid) / 2;
        bay = { x0, x1: x0 + bid, z0: Zf0, z1: Zf1 };
      }
    }
  }
  const drawerBay = !!bay && tissueAccessMode === 'drawer';

  // ── Compartment strips (the bay is not tiled with cells) ──────────────────
  const strips: { xa: number; xb: number; n: number }[] = [];
  const cellZa = bay && tissuePosition === 'back' ? bay.z1 : Zf0;
  const cellZb = Zf1;
  if (bay && tissuePosition !== 'back') {
    const nSide = tissuePosition === 'center' ? Math.max(1, Math.floor(cols / 2)) : cols;
    if (bay.x0 - Xf0 > 3 * t + 6) strips.push({ xa: Xf0, xb: bay.x0, n: nSide });
    if (Xf1 - bay.x1 > 3 * t + 6) strips.push({ xa: bay.x1, xb: Xf1, n: nSide });
  } else {
    strips.push({ xa: Xf0, xb: Xf1, n: cols });
  }
  if (strips.length === 0) strips.push({ xa: Xf0, xb: Xf1, n: Math.min(cols, 2) });

  const fences: ServingTrayFence[] = [];
  const cellRects: ServingTrayCell[] = [];

  const addFence = (
    run: 'X' | 'Z',
    at: number,
    from: number,
    to: number,
    role: string,
    ends: [number, number][] = []
  ) => {
    if (to - from < 2) return;
    fences.push({
      run,
      at,
      from,
      to,
      ends,
      // End tenons enter the single outer wall: legacy width is `tabW`, the
      // engine contract drives it when an explicit `joinery` block is given.
      endTabWidth: structuralTabWidth(H),
      laps: [],
      topTabs: [],
      topTabWidths: [],
      role,
    });
  };

  const wallEndsZ = (): [number, number][] => [
    [-D / 2 - t, -D / 2],
    [D / 2, D / 2 + t],
  ];
  const wallEndsX = (): [number, number][] => [
    [-W / 2 - t, -W / 2],
    [W / 2, W / 2 + t],
  ];

  const openCell = (left: number, right: number, back: number, front: number): ServingTrayCell => ({
    id: '',
    x0: left + t / 2,
    x1: right - t / 2,
    z0: back + t / 2,
    z1: front - t / 2,
  });

  strips.forEach((st, si) => {
    const maxN = Math.max(1, Math.floor((st.xb - st.xa) / (3 * t + 6)));
    const nx = Math.max(1, Math.min(st.n, maxN));
    const maxR = Math.max(1, Math.floor((cellZb - cellZa) / (3 * t + 6)));
    const nz = Math.max(1, Math.min(rows, maxR));

    if (layoutPreset === 'grid') {
      const xs = splitLines(st.xa, st.xb, nx);
      const zs = splitLines(cellZa, cellZb, nz);
      for (const c of xs) {
        const from = cellZa <= Zf0 + 1e-6 && !(bay && tissuePosition === 'back') ? -D / 2 : cellZa;
        const to = cellZb >= Zf1 - 1e-6 ? D / 2 : cellZb;
        const ends: [number, number][] = [];
        if (from < -D / 2 + 1e-6) ends.push([-D / 2 - t, -D / 2]);
        if (to > D / 2 - 1e-6) ends.push([D / 2, D / 2 + t]);
        addFence('Z', c, from, to, 'divider', ends);
      }
      for (const d of zs) {
        const from = st.xa <= Xf0 + 1e-6 ? -W / 2 : st.xa + t / 2;
        const to = st.xb >= Xf1 - 1e-6 ? W / 2 : st.xb - t / 2;
        const ends: [number, number][] = [];
        if (from < -W / 2 + 1e-6) ends.push([-W / 2 - t, -W / 2]);
        if (to > W / 2 - 1e-6) ends.push([W / 2, W / 2 + t]);
        addFence('X', d, from, to, 'divider', ends);
      }
      const xe = [st.xa, ...xs, st.xb];
      const ze = [cellZa, ...zs, cellZb];
      for (let i = 0; i < xe.length - 1; i++) {
        for (let j = 0; j < ze.length - 1; j++) {
          const c = openCell(xe[i], xe[i + 1], ze[j], ze[j + 1]);
          c.id = `cell-${si}-${i}-${j}`;
          if (c.x1 - c.x0 > 4 && c.z1 - c.z0 > 4) cellRects.push(c);
        }
      }
    } else if (layoutPreset === 'quincunx_5') {
      const cx0 = st.xa + (st.xb - st.xa) / 3;
      const cx1 = st.xa + (2 * (st.xb - st.xa)) / 3;
      const cz0 = cellZa + (cellZb - cellZa) / 3;
      const cz1 = cellZa + (2 * (cellZb - cellZa)) / 3;
      addFence('Z', cx0, cellZa, cellZb, 'divider');
      addFence('Z', cx1, cellZa, cellZb, 'divider');
      addFence('X', cz0, st.xa, st.xb, 'divider');
      addFence('X', cz1, st.xa, st.xb, 'divider');
      const xe = [st.xa, cx0, cx1, st.xb];
      const ze = [cellZa, cz0, cz1, cellZb];
      const picks: [number, number][] = [[0, 0], [2, 0], [1, 1], [0, 2], [2, 2]];
      for (const [i, j] of picks) {
        const c = openCell(xe[i], xe[i + 1], ze[j], ze[j + 1]);
        c.id = `cell-${si}-q${i}${j}`;
        if (c.x1 - c.x0 > 4 && c.z1 - c.z0 > 4) cellRects.push(c);
      }
    } else {
      const splitX = st.xa + (st.xb - st.xa) * 0.4;
      addFence('Z', splitX, cellZa, cellZb, 'divider');
      const tall = openCell(st.xa, splitX, cellZa, cellZb);
      tall.id = `cell-${si}-a1`;
      if (tall.x1 - tall.x0 > 4 && tall.z1 - tall.z0 > 4) cellRects.push(tall);
      if (st.xb - splitX > 4 * t + 6 && cellZb - cellZa > 4 * t + 6) {
        const xMid = (splitX + st.xb) / 2;
        const zMid = (cellZa + cellZb) / 2;
        addFence('X', zMid, splitX + t / 2, st.xb - t / 2, 'divider');
        addFence('Z', xMid, cellZa, cellZb, 'divider');
        const blocks: [number, number, number, number][] = [
          [splitX, xMid, cellZa, zMid],
          [splitX, xMid, zMid, cellZb],
          [xMid, st.xb, cellZa, zMid],
          [xMid, st.xb, zMid, cellZb],
        ];
        blocks.forEach(([l, r, b, f], k) => {
          const c = openCell(l, r, b, f);
          c.id = `cell-${si}-a${k + 2}`;
          if (c.x1 - c.x0 > 4 && c.z1 - c.z0 > 4) cellRects.push(c);
        });
      }
    }
  });

  // ── Tissue bay fences run wall-to-wall so they tie into the single wall ────
  if (bay) {
    if (tissuePosition === 'back') {
      addFence('X', bay.z1, -W / 2, W / 2, 'bay-front', wallEndsX());
    } else {
      if (bay.x0 > Xf0 + t) addFence('Z', bay.x0, -D / 2, D / 2, 'bay-side', wallEndsZ());
      if (bay.x1 < Xf1 - t) addFence('Z', bay.x1, -D / 2, D / 2, 'bay-side', wallEndsZ());
    }
  }

  // ── Half-lap crossings + top tenons ───────────────────────────────────────
  const crosses = (zs: ServingTrayFence, xs: ServingTrayFence) =>
    xs.at > zs.from + t / 2 - 1e-6 &&
    xs.at < zs.to - t / 2 + 1e-6 &&
    zs.at > xs.from + t / 2 - 1e-6 &&
    zs.at < xs.to - t / 2 + 1e-6;
  for (const zs of fences) {
    if (zs.run !== 'Z') continue;
    for (const xs of fences) {
      if (xs.run !== 'X') continue;
      if (crosses(zs, xs)) zs.laps.push({ at: xs.at, from: 'bot', width: t, depth: t / 2 });
    }
  }
  for (const xs of fences) {
    if (xs.run !== 'X') continue;
    for (const zs of fences) {
      if (zs.run !== 'Z') continue;
      if (crosses(zs, xs)) xs.laps.push({ at: zs.at, from: 'top', width: t, depth: t / 2 });
    }
  }
  // The exact notch geometry (width across the run + depth from the chosen
  // edge) comes from ONE `buildHalfLapJoint()` call per divider, so the two
  // halves of a crossing can never drift apart.
  //
  // Depth contract: the historical tray uses a documented SHALLOW lap of t/2
  // (see the file header) and the geometry verifier pins it, so the legacy path
  // keeps exactly that. With an explicit `joinery` block the engine's true
  // mid-height half-lap (H/2) is emitted — a real interlock instead of a
  // decorative notch — and the two crossing dividers finally meet at the same
  // height.
  for (const f of fences) {
    if (f.laps.length === 0) continue;
    const lapPlan = buildHalfLapJoint({
      length: f.to - f.from,
      height: H,
      config: joinery,
      slotPositions: f.laps.map((lap) => lap.at - f.from),
      slotFromTop: f.laps[0].from === 'top',
      partId: fencePartId(f, fences.indexOf(f)),
    });
    const deepDepth = Math.min(lapPlan.slotDepth, H / 2);
    for (const lap of f.laps) {
      lap.width = lapPlan.slotWidth;
      lap.depth = joineryEnabled ? deepDepth : Math.min(deepDepth, t / 2);
    }
  }
  for (const f of fences) {
    const len = f.to - f.from;
    if (joineryEnabled) {
      // Obstacle-aware planning: every half-lap station is a forbidden zone
      // (padded by one material thickness so a tenon can never undercut a lap).
      const lapBlocked = f.laps.map((lap) => ({
        start: lap.at - f.from - lap.width / 2 - t,
        end: lap.at - f.from + lap.width / 2 + t,
        reason: 'half-lap station',
      }));
      const row = makeTenonRow(len, [], cornerKeep, lapBlocked, f.from);
      if (row.centres.length > 0) {
        f.topTabs = row.centres;
        f.topTabWidths = row.widths;
      }
    }
    if (f.topTabs.length > 0) continue;
    const candidates =
      len >= 2 * tabW + 4
        ? [f.from + len * 0.3, f.from + len * 0.7]
        : [f.from + len / 2];
    const kept = candidates.filter((p) => {
      if (p - tabW / 2 < f.from + 1e-6 || p + tabW / 2 > f.to - 1e-6) return false;
      // Keep the tenon clear of a half-lap notch at the same station.
      return !f.laps.some((lap) => Math.abs(lap.at - p) < tabW / 2 + t / 2);
    });
    f.topTabs = kept;
    f.topTabWidths = kept.map(() => tabW);
    if (f.topTabs.length === 0 && len >= tabW + 2) {
      const lo = f.from + tabW / 2 + 1e-6;
      const hi = f.to - tabW / 2 - 1e-6;
      f.topTabs = [clamp((f.from + f.to) / 2, lo, hi)];
      f.topTabWidths = [tabW];
    }
  }

  const lidCells = cellRects.filter((c) => c.x1 - c.x0 >= 18 && c.z1 - c.z0 >= 14);

  // ── Deck footprint + compartment openings ────────────────────────────────
  const deckW = W + 2 * t + 2 * oh;
  const deckD = D + 2 * t + 2 * oh;
  // `plateRadius` (hoisted above the tenon planning) is the SAME value as the
  // historical local `deckRadius`; one shared corner law keeps the deck, the
  // base plate and the engine-planned tenon rows in agreement.
  const deckRadius = plateRadius;
  const deck = { x0: -deckW / 2, x1: deckW / 2, z0: -deckD / 2, z1: deckD / 2, radius: deckRadius };

  // A small inset keeps every deck opening clear of the t-wide divider top
  // tenon slots (which run down the middle of each divider line).
  const OPEN_GAP = 0.6;
  const openings: ServingTrayOpening[] = cellRects
    .filter((c) => c.x1 - c.x0 > 8 && c.z1 - c.z0 > 8)
    .map((c) => {
      const x0 = c.x0 + OPEN_GAP;
      const x1 = c.x1 - OPEN_GAP;
      const z0 = c.z0 + OPEN_GAP;
      const z1 = c.z1 - OPEN_GAP;
      const w = x1 - x0;
      const d = z1 - z0;
      return {
        cellId: c.id,
        shape: lidShape,
        x0,
        x1,
        z0,
        z1,
        cx: (x0 + x1) / 2,
        cz: (z0 + z1) / 2,
        radius: lidShape === 'circle' ? Math.min(w, d) / 2 : null,
      };
    });

  // ── Tissue slot (both modes) ──────────────────────────────────────────────
  let tissueSlot: Point2D[] | null = null;
  let tissueSlotLength = clamp(Number(options.tissueSlotLength ?? 110), 40, 180);
  let tissueSlotWidth = clamp(Number(options.tissueSlotWidth ?? 36), 22, 55);
  if (bay) {
    const bayW = bay.x1 - bay.x0;
    const bayD = bay.z1 - bay.z0;
    const maxLen = Math.max(40, bayW - 2 * rm - 12);
    const maxWid = Math.max(22, Math.min(55, bayD - 2 * rm - 12));
    tissueSlotLength = clamp(tissueSlotLength, 40, Math.max(40, maxLen));
    tissueSlotWidth = clamp(tissueSlotWidth, 22, maxWid);
    tissueSlot = tissueSlotPoints(
      tissueSlotStyle,
      (bay.x0 + bay.x1) / 2,
      -(bay.z0 + bay.z1) / 2,
      tissueSlotLength,
      tissueSlotWidth
    );
  }

  // ── Walls: one per side, divider mortises, top tenons ─────────────────────
  const zFences = fences.filter((f) => f.run === 'Z');
  const xFences = fences.filter((f) => f.run === 'X');
  /** Divider through-mortises on a wall = the end tenons that reach it. */
  const wallMortises = (sel: ServingTrayFence[]) => ({
    mortises: sel.map((f) => f.at),
    mortiseWidths: sel.map((f) => f.endTabWidth),
  });
  /** Bottom tenon row of a wall into the base plate (joinery mode only). */
  const wallBottomRow = (runLength: number) =>
    joineryEnabled ? makeTenonRow(runLength, [], cornerKeep) : { centres: [], widths: [] };
  const frontRow = makeTenonRow(W + 2 * t, [-W / 4, W / 4], cornerKeep);
  const sideRow = makeTenonRow(D, [-D / 4, D / 4], cornerKeep);
  const frontBottom = wallBottomRow(W + 2 * t);
  const sideBottom = wallBottomRow(D);
  const walls: ServingTrayWallSpec[] = [
    {
      id: 'st-wall-front',
      side: 'front',
      at: D / 2 + t / 2,
      runLength: W + 2 * t,
      ...wallMortises(zFences.filter((f) => f.ends.some(([a]) => a >= D / 2 - 1e-6))),
      topTabs: frontRow.centres,
      topTabWidths: frontRow.widths,
      bottomTabs: frontBottom.centres,
      bottomTabWidths: frontBottom.widths,
    },
    {
      id: 'st-wall-back',
      side: 'back',
      at: -(D / 2 + t / 2),
      runLength: W + 2 * t,
      ...wallMortises(zFences.filter((f) => f.ends.some(([, b]) => b <= -D / 2 + 1e-6))),
      topTabs: frontRow.centres,
      topTabWidths: frontRow.widths,
      bottomTabs: frontBottom.centres,
      bottomTabWidths: frontBottom.widths,
    },
    {
      id: 'st-wall-left',
      side: 'left',
      at: -(W / 2 + t / 2),
      runLength: D,
      ...wallMortises(xFences.filter((f) => f.ends.some(([a]) => a <= -W / 2 + 1e-6))),
      topTabs: sideRow.centres,
      topTabWidths: sideRow.widths,
      bottomTabs: sideBottom.centres,
      bottomTabWidths: sideBottom.widths,
    },
    {
      id: 'st-wall-right',
      side: 'right',
      at: W / 2 + t / 2,
      runLength: D,
      ...wallMortises(xFences.filter((f) => f.ends.some(([, b]) => b >= W / 2 - 1e-6))),
      topTabs: sideRow.centres,
      topTabWidths: sideRow.widths,
      bottomTabs: sideBottom.centres,
      bottomTabWidths: sideBottom.widths,
    },
  ];

  // ── Drawer: sized STRICTLY from the bay opening + isolated MOVING fits ────
  let drawer: ServingTrayDrawer | null = null;
  if (bay && drawerBay) {
    const exit: 'front' | 'back' = tissuePosition === 'back' ? 'back' : 'front';
    // MOVING clearances (drawer slides out of the bay). These are consumed
    // verbatim by the geometry + the drawer/grounding verifier. NOT structural:
    // never route `joinery.clearance` / kerf or any wood-joint value in here.
    const c = clamp(
      options.drawerSideClearance ?? SERVING_TRAY_DRAWER_CLEARANCE_MM,
      DRAWER_MIN_SIDE_CLEARANCE_MM,
      DRAWER_MAX_SIDE_CLEARANCE_MM
    );
    const topClear = DRAWER_TOP_CLEARANCE_MM;
    const rearClear = DRAWER_REAR_CLEARANCE_MM;
    const rise = DRAWER_BOTTOM_RISE_MM;
    // Bay opening in the exit wall = the sliding corridor. The deck opening is
    // bounded by dividers/walls whose panels are centred on the opening edges,
    // so the TRUE clear corridor is the panel-face-to-panel-face span.
    const bayOpeningW = bay.x1 - bay.x0;
    const bayOpeningD = bay.z1 - bay.z0;
    const bayInnerW = bayOpeningW - t; // divider inner faces (t/2 each)
    const bayInnerD = bayOpeningD - t / 2; // face plane → rear wall inner face
    // Nominal drawer outer height target (unchanged workshop proportion).
    const drawerH = Math.min(H - 8.0, 55);
    const bayInnerH = drawerH + topClear;
    // Outer envelope: bay − moving clearances, exactly.
    const outerW = bayInnerW - 2 * c;
    const outerD = bayInnerD - rearClear;
    const boxH = bayInnerH - topClear;
    const centerX = (bay.x0 + bay.x1) / 2;
    const bx0 = centerX - outerW / 2;
    const bx1 = centerX + outerW / 2;
    // Face plane = the opening plane (front flush / back flush).
    const faceZ = exit === 'front' ? bay.z1 : bay.z0;
    const frontZ = exit === 'front' ? faceZ : faceZ + outerD;
    const rearZ = frontZ - outerD;
    // Opening in the wall: exactly the clear sliding corridor.
    const winW = bayInnerW;
    const winH = bayInnerH;
    const winCx = centerX;
    // Bottom face floats `rise` above the bay floor.
    const winBottom = t + 2.5;
    const winTop = winBottom + winH;
    const bottomY = winBottom + rise;
    if (outerW >= 30 && outerD >= 30 && boxH >= 10 && winTop <= t + H - 0.5) {
      drawer = {
        exit,
        outerW,
        outerD,
        boxH,
        x0: bx0,
        x1: bx1,
        rearZ,
        frontZ,
        winW,
        winH,
        winCx,
        winCy: (winBottom + winTop) / 2,
        winBottom,
        winTop,
        clearance: c,
        topClearance: topClear,
        rearClearance: rearClear,
        bayInnerW,
        bayInnerH,
        bayInnerD,
        bottomY,
        faceW: outerW,
        faceH: boxH,
        faceZ,
        slideDistance: outerD * DRAWER_SLIDE_RATIO,
        slideDirection: exit === 'front' ? 1 : -1,
        drawerId: 'st-drawer',
      };
      // A drawer window cannot share the wall with a divider mortise.
      if (exit === 'front' || exit === 'back') {
        const wall = walls.find((w) => w.side === exit);
        if (wall) {
          wall.mortises = wall.mortises.filter(
            (m) => Math.abs(m - winCx) > winW / 2 + t
          );
        }
      }
    }
  }

  // ── Hinged wooden tissue lid ──────────────────────────────────────────────
  let hinge: ServingTrayHinge | null = null;
  if (bay && !drawerBay) {
    const k = t / 2 + 0.8 + lidClearance;
    const lx0 = bay.x0 + k;
    const lx1 = bay.x1 - k;
    const lz0 = bay.z0 + k;
    const lz1 = bay.z1 - k;
    const rPin = Math.max(1.2, t * 0.55);
    if (lx1 - lx0 > 30 && lz1 - lz0 > 30) {
      hinge = {
        axisY: t + H + td / 2,
        axisZ: lz0,
        rPin,
        rBore: rPin + 0.15,
        rTabHole: rPin + 0.1,
        lidX0: lx0,
        lidX1: lx1,
        lidZ0: lz0,
        lidZ1: lz1,
        padW: 2 * (rPin + 0.8 * t),
      };
    }
  }

  // ── Deck mortises: wall top tenons + divider top tenons ───────────────────
  // Every slot size is copied from the EXACT tenon that enters it, so a tab and
  // its mortise are two views of one number and can never drift apart.
  const deckMortises: ServingTrayDeckMortise[] = [];
  for (const w of walls) {
    w.topTabs.forEach((p, i) => {
      const width = w.topTabWidths[i] ?? tabW;
      if (w.side === 'front') deckMortises.push({ id: `${w.id}-top-${p}`, cx: p, cz: D / 2 + t / 2, w: width, h: t });
      else if (w.side === 'back') deckMortises.push({ id: `${w.id}-top-${p}`, cx: p, cz: -(D / 2 + t / 2), w: width, h: t });
      else if (w.side === 'left') deckMortises.push({ id: `${w.id}-top-${p}`, cx: -(W / 2 + t / 2), cz: p, w: t, h: width });
      else deckMortises.push({ id: `${w.id}-top-${p}`, cx: W / 2 + t / 2, cz: p, w: t, h: width });
    });
  }
  for (const f of fences) {
    f.topTabs.forEach((p, i) => {
      const width = f.topTabWidths[i] ?? tabW;
      if (f.run === 'Z') deckMortises.push({ id: `mort-div-${f.at}-${p}`, cx: f.at, cz: p, w: t, h: width });
      else deckMortises.push({ id: `mort-div-${f.at}-${p}`, cx: p, cz: f.at, w: width, h: t });
    });
  }

  // ── Base-plate mortises: wall bottom tenons (joinery mode only) ───────────
  const baseMortises: ServingTrayDeckMortise[] = [];
  if (joineryEnabled) {
    for (const w of walls) {
      const zFacing = w.side === 'front' || w.side === 'back';
      w.bottomTabs.forEach((p, i) => {
        const width = w.bottomTabWidths[i] ?? tabW;
        baseMortises.push(
          zFacing
            ? { id: `st-plate-${w.id}-${i}`, cx: p, cz: w.at, w: width, h: t }
            : { id: `st-plate-${w.id}-${i}`, cx: w.at, cz: p, w: t, h: width }
        );
      });
    }
  }

  const ok =
    Xf1 - Xf0 >= t + 2 &&
    Zf1 - Zf0 >= t + 2 &&
    cellRects.length > 0 &&
    deck.x1 > deck.x0 &&
    deck.z1 > deck.z0;

  return {
    W, D, H, t, lt, td, oh, rm, cornerRadius, tabW, lidClearance,
    layoutPreset, cols, rows, lidShape, lidMountStyle, includeLidKnobs,
    includeTissueBox, tissuePosition, tissueBayWidth, tissueAccessMode,
    tissueSlotStyle, tissueSlotLength, tissueSlotWidth, tissueSlot,
    sidePattern, includeSideHandles, lidDecorMode, mechanismPreview,
    xLines: zFences.map((f) => f.at),
    zLines: xFences.map((f) => f.at),
    cells: cellRects,
    lidCells,
    fences,
    bay,
    openings,
    deckMortises,
    baseMortises,
    walls,
    deck,
    drawer,
    hinge,
    xWall: { inner: -W / 2, outer: -W / 2 - t },
    zWall: { inner: -D / 2, outer: -D / 2 - t },
    joinery,
    joineryEnabled,
    ok,
  };
}

// ─────────────────────────────────────────────────────────────────────────────
//  Part builders
// ─────────────────────────────────────────────────────────────────────────────

function fencePolygon(f: ServingTrayFence, m: ServingTrayModel): Point2D[] {
  const { t, H, tabW, td } = m;
  const pieces: Point2D[][] = [rectPts(f.from, 0, f.to - f.from, H)];
  for (const [a, b] of f.ends) {
    // End tenon: exactly `endTabWidth` across the run, exactly t long outward
    // (+1 mm boolean overcut that is trimmed at the boundary).
    if (a < f.from) pieces.push(rectPts(a, H / 2 - f.endTabWidth / 2, t + 1, f.endTabWidth));
    else pieces.push(rectPts(f.to - 1, H / 2 - f.endTabWidth / 2, t + 1, f.endTabWidth));
  }
  f.topTabs.forEach((p, i) => {
    const width = f.topTabWidths[i] ?? tabW;
    pieces.push(rectPts(p - width / 2, H - 1, width, td + 1));
  });
  let poly = unionRects(pieces);
  const cuts: Point2D[][] = [];
  for (const lap of f.laps) {
    // Notch width/depth come from `buildHalfLapJoint` (see solveServingTray);
    // +1 mm overcut on the open edge, trimmed by the boolean.
    const y0 = lap.from === 'top' ? H - lap.depth : -1;
    cuts.push(rectPts(lap.at - lap.width / 2, y0, lap.width, lap.depth + 1));
  }
  if (cuts.length > 0) poly = subtractPolys(poly, cuts);
  return poly;
}

/** Decorative cut-outs around the tissue slot (matching the side pattern). */
function tissueDecorHoles(
  style: ServingTraySidePattern,
  prefix: string,
  slot: Point2D[],
  bayLocal: { x0: number; x1: number; y0: number; y1: number }
): Contour2D[] {
  if (style === 'plain') return [];
  const sb = boundsOf(slot);
  const outer = {
    x0: bayLocal.x0 + 5,
    x1: bayLocal.x1 - 5,
    y0: bayLocal.y0 + 5,
    y1: bayLocal.y1 - 5,
  };
  const band = freeBand(
    outer,
    { x0: sb.minX - 5, x1: sb.maxX + 5, y0: sb.minY - 5, y1: sb.maxY + 5 },
    2
  );
  const bw = band.x1 - band.x0;
  const bh = band.y1 - band.y0;
  if (bw < 9 || bh < 9) return [];
  const alongX = bw >= bh;
  const span = alongX ? bw : bh;
  const n = clamp(Math.floor(span / 16), 1, 3);
  const r = Math.min(4, Math.max(1.6, Math.min(bw, bh) * 0.24));
  const holes: Contour2D[] = [];
  for (let i = 0; i < n; i++) {
    const f = n === 1 ? 0.5 : 0.2 + (0.6 * i) / (n - 1);
    const x = alongX ? band.x0 + bw * f : (band.x0 + band.x1) / 2;
    const y = alongX ? (band.y0 + band.y1) / 2 : band.y0 + bh * f;
    if (style === 'islamic_geo') holes.push(diamondHole(`${prefix}-${i}`, x, y, r));
    else holes.push(circleHole(`${prefix}-${i}`, x, y, r * 0.8, 18));
  }
  return holes;
}

/* ─────────────────────────────────────────────────────────────────────────────
 *  SmartJoineryEngine telemetry — ONE record per structural interface
 * ───────────────────────────────────────────────────────────────────────────*/

/** Deterministic Part2D id of a solved fence (shared by the builder + telemetry). */
function fencePartId(f: ServingTrayFence, index: number): string {
  return f.role === 'divider'
    ? `st-div-${index}`
    : f.role === 'bay-side'
      ? `st-bay-side-${index}`
      : 'st-bay-front';
}

interface ServingTrayJointStation {
  id: string;
  type: JointRecord['type'];
  malePartId: string;
  femalePartId: string;
  /** 3D assembly point lying on BOTH mating panel mid-planes. */
  world: [number, number, number];
  /** Nominal width measured along the mating edge (mm). */
  width: number;
  maleAxis: 'x' | 'y';
  femaleAxis: 'x' | 'y';
}

/**
 * Every FIXED structural interface of the tray, expressed as ONE shared 3D
 * world point per joint. `buildWorldMatingPair()` inverse-transforms that point
 * into both panels, so the male tab centre and the female slot centre are two
 * views of a single number and physically coincide in assembly space (the CLI
 * verifier proves this independently through the real assembly transforms).
 *
 * Moving hardware — drawer box, cell lids, knobs, hinge pin/bore — is
 * deliberately ABSENT: those are mechanism clearances, not wood joints.
 */
function servingTrayJointStations(m: ServingTrayModel): ServingTrayJointStation[] {
  const stations: ServingTrayJointStation[] = [];
  const deckMidY = m.t + m.H + m.td / 2;
  const plateMidY = m.t / 2;
  const panelMidY = m.t + m.H / 2;

  // 1. Outer walls ↔ continuous top deck (wall top tenons → deck mortises).
  // 5. Outer walls ↔ base plate (joinery mode only; see solveServingTray).
  for (const w of m.walls) {
    const zFacing = w.side === 'front' || w.side === 'back';
    w.topTabs.forEach((p, i) => {
      stations.push({
        id: `st-j-wall-deck-${w.side}-${i}`,
        type: 'finger',
        malePartId: w.id,
        femalePartId: 'st-deck',
        world: zFacing ? [p, deckMidY, w.at] : [w.at, deckMidY, p],
        width: w.topTabWidths[i] ?? m.tabW,
        maleAxis: 'x',
        femaleAxis: zFacing ? 'x' : 'y',
      });
    });
    if (!m.joineryEnabled) continue;
    w.bottomTabs.forEach((p, i) => {
      stations.push({
        id: `st-j-wall-plate-${w.side}-${i}`,
        type: 'finger',
        malePartId: w.id,
        femalePartId: 'st-plate',
        world: zFacing ? [p, plateMidY, w.at] : [w.at, plateMidY, p],
        width: w.bottomTabWidths[i] ?? m.tabW,
        maleAxis: 'x',
        femaleAxis: zFacing ? 'x' : 'y',
      });
    });
  }

  // 2. Dividers ↔ deck (top tenons) and 3. divider end tenons ↔ walls.
  m.fences.forEach((f, fi) => {
    const id = fencePartId(f, fi);
    f.topTabs.forEach((p, i) => {
      stations.push({
        id: `st-j-div-deck-${fi}-${i}`,
        type: 'finger',
        malePartId: id,
        femalePartId: 'st-deck',
        // 'Z' runs have their plane at world X = f.at and their run along Z.
        world: f.run === 'Z' ? [f.at, deckMidY, p] : [p, deckMidY, f.at],
        width: f.topTabWidths[i] ?? m.tabW,
        maleAxis: 'x',
        femaleAxis: f.run === 'Z' ? 'y' : 'x',
      });
    });
    f.ends.forEach(([a, b], ei) => {
      const centre = (a + b) / 2;
      const wallId = f.run === 'Z'
        ? (centre > 0 ? 'st-wall-front' : 'st-wall-back')
        : (centre > 0 ? 'st-wall-right' : 'st-wall-left');
      stations.push({
        id: `st-j-div-wall-${fi}-${ei}`,
        type: 'finger',
        malePartId: id,
        femalePartId: wallId,
        world: f.run === 'Z' ? [f.at, panelMidY, centre] : [centre, panelMidY, f.at],
        width: f.endTabWidth,
        maleAxis: 'x',
        femaleAxis: 'y',
      });
    });
  });

  // 4. Divider ↔ divider half-laps (one record per crossing).
  m.fences.forEach((zs, zi) => {
    if (zs.run !== 'Z') return;
    for (const lap of zs.laps) {
      const xi = m.fences.findIndex((f) => f.run === 'X' && Math.abs(f.at - lap.at) < 1e-6);
      if (xi < 0) continue;
      const xs = m.fences[xi];
      stations.push({
        id: `st-j-lap-${zi}-${xi}`,
        type: 'half_lap',
        malePartId: fencePartId(zs, zi),
        femalePartId: fencePartId(xs, xi),
        world: [zs.at, panelMidY, xs.at],
        width: lap.width,
        maleAxis: 'x',
        femaleAxis: 'x',
      });
    }
  });

  return stations;
}

/** Resolve the station list into engine records for the REAL emitted parts. */
function buildServingTrayJointRecords(parts: Part2D[], m: ServingTrayModel): JointRecord[] {
  const byId = new Map(parts.map((p) => [p.id, p]));
  const records: JointRecord[] = [];
  for (const station of servingTrayJointStations(m)) {
    const malePart = byId.get(station.malePartId);
    const femalePart = byId.get(station.femalePartId);
    if (!malePart || !femalePart) continue;
    records.push(
      buildWorldMatingPair({
        id: station.id,
        type: station.type,
        malePart,
        femalePart,
        config: m.joinery,
        worldMatingPoint: station.world,
        nominalWidth: station.width,
        // Depth is ALWAYS the material thickness of the fixed joint itself:
        // the joinery contract exempts nothing but moving hardware.
        maleDepth: m.t,
        femaleDepth: m.t,
        maleAxis: station.maleAxis,
        femaleAxis: station.femaleAxis,
      }).record
    );
  }
  return records;
}

/**
 * HARD ISOLATION ASSERTION — moving clearances are mechanism fits, never
 * structural joinery. Both expected values are recomputed from the raw options
 * (never from `JoineryConfig`), so any future edit that routes
 * `config.clearance` / `config.kerf` into a drawer or lid fit throws here.
 */
export function assertServingTrayClearanceIsolation(
  m: ServingTrayModel,
  options: ServingTrayOptions
): void {
  const expectedLid = clamp(
    Number(options.lidClearance ?? SERVING_TRAY_LID_CLEARANCE_MM),
    0.3,
    1.5
  );
  if (Math.abs(m.lidClearance - expectedLid) > 1e-12) {
    throw new Error(
      `ServingTray: drop-in lid clearance ${m.lidClearance} mm is not the isolated moving value ${expectedLid} mm`
    );
  }
  if (m.drawer) {
    const expectedDrawer = clamp(
      Number(options.drawerSideClearance ?? SERVING_TRAY_DRAWER_CLEARANCE_MM),
      DRAWER_MIN_SIDE_CLEARANCE_MM,
      DRAWER_MAX_SIDE_CLEARANCE_MM
    );
    if (Math.abs(m.drawer.clearance - expectedDrawer) > 1e-12) {
      throw new Error(
        `ServingTray: drawer clearance ${m.drawer.clearance} mm is not the isolated moving value ${expectedDrawer} mm`
      );
    }
    if (
      Math.abs(m.drawer.topClearance - DRAWER_TOP_CLEARANCE_MM) > 1e-12 ||
      Math.abs(m.drawer.rearClearance - DRAWER_REAR_CLEARANCE_MM) > 1e-12
    ) {
      throw new Error('ServingTray: drawer top/rear clearances are not the isolated moving values.');
    }
  }
}

/**
 * Build every part of the tray. All dimensions come from `solveServingTray`;
 * this function only turns the solved model into cut-ready Part2D records.
 */
export function servingTrayGenerator(options: ServingTrayOptions): Part2D[] {
  const m = solveServingTray(options);
  const { W, D, H, t, lt, td, oh, tabW } = m;
  const deckTop = t + H + td;
  const deckBottom = t + H;
  const parts: Part2D[] = [];

  const vert = (
    id: string,
    name: string,
    nameAr: string,
    poly: Point2D[],
    holes: Contour2D[],
    plane: 'X' | 'Z',
    at: number,
    baseY: number,
    thickness: number,
    normal: [number, number, number],
    kin?: Kinematics,
    extrudeDepth?: number,
    material?: Part2D['material']
  ): Part2D => {
    const b = boundsOf(poly);
    const cx = (b.minX + b.maxX) / 2;
    const cy = (b.minY + b.maxY) / 2;
    const position: [number, number, number] =
      plane === 'X' ? [at, baseY + cy, cx] : [cx, baseY + cy, at];
    const rotation: [number, number, number] =
      plane === 'X' ? [0, -Math.PI / 2, 0] : [0, 0, 0];
    const assembly: NonNullable<Part2D['assemblyTransform']> = { position, rotation, normal };
    if (kin) assembly.kinematics = kin;
    const part = makePart(id, name, nameAr, thickness, [poly], holes, assembly, extrudeDepth);
    if (material) part.material = material;
    return part;
  };

  const horiz = (
    id: string,
    name: string,
    nameAr: string,
    poly: Point2D[],
    holes: Contour2D[],
    midY: number,
    thickness: number,
    normal: [number, number, number] = [0, 1, 0],
    kin?: Kinematics,
    extrudeDepth?: number,
    material?: Part2D['material']
  ): Part2D => {
    const b = boundsOf(poly);
    const cx = (b.minX + b.maxX) / 2;
    const cy = (b.minY + b.maxY) / 2;
    const assembly: NonNullable<Part2D['assemblyTransform']> = {
      position: [cx, midY, -cy],
      rotation: [-Math.PI / 2, 0, 0],
      normal,
    };
    if (kin) assembly.kinematics = kin;
    const part = makePart(id, name, nameAr, thickness, [poly], holes, assembly, extrudeDepth);
    if (material) part.material = material;
    return part;
  };

  // ── Base plate: one rounded continuous sheet under the walls ──────────────
  {
    const pw = W + 2 * t + 2 * oh;
    const pd = D + 2 * t + 2 * oh;
    const r = clamp(m.cornerRadius + t + oh, 0.5, Math.min(pw, pd) / 2 - 2);
    const poly = roundedRectPoints(-pw / 2, -pd / 2, pw, pd, r, 20);
    // Plate-local millimetres: x = world X, y = −world Z (the plate is drawn
    // centred on the bed, exactly like the top deck).
    const holes: Contour2D[] = m.baseMortises.map((mo) =>
      slotHole(mo.id, mo.cx, -mo.cz, mo.w, mo.h)
    );
    parts.push(
      horiz('st-plate', 'Serving tray base plate', 'قاعدة صينية التقديم', poly, holes, t / 2, t, [0, -1, 0])
    );
  }

  // ── One outer wall per side ───────────────────────────────────────────────
  for (const wall of m.walls) {
    const run = wall.runLength;
    const sideName: Record<string, [string, string]> = {
      front: ['Front wall', 'الجدار الأمامي'],
      back: ['Back wall', 'الجدار الخلفي'],
      left: ['Left side wall', 'الجدار الجانبي الأيسر'],
      right: ['Right side wall', 'الجدار الجانبي الأيمن'],
    };
    const [name, nameAr] = sideName[wall.side];
    const pieces: Point2D[][] = [rectPts(-run / 2, 0, run, H)];
    wall.topTabs.forEach((p, i) => {
      const width = wall.topTabWidths[i] ?? tabW;
      pieces.push(rectPts(p - width / 2, H - 1, width, td + 1));
    });
    // Joinery mode only: bottom tenons of the wall enter the base plate. The
    // tab is exactly t deep (the plate thickness) plus 1 mm of union overlap
    // with the wall body, trimmed at the boundary — so nothing changes for the
    // historical (glued) tray.
    wall.bottomTabs.forEach((p, i) => {
      const width = wall.bottomTabWidths[i] ?? tabW;
      pieces.push(rectPts(p - width / 2, -t, width, t + 1));
    });
    let poly = unionRects(pieces);
    const holes: Contour2D[] = [];
    wall.mortises.forEach((mx, i) => {
      holes.push(slotHole(`${wall.id}-mortise-${mx.toFixed(2)}`, mx, H / 2, t, wall.mortiseWidths[i] ?? tabW));
    });
    if (m.drawer && (wall.side === m.drawer.exit) && (wall.side === 'front' || wall.side === 'back')) {
      holes.push(
        slotHole(
          `${wall.id}-drawer-window`,
          m.drawer.winCx - (wall.side === 'front' ? 0 : 0),
          m.drawer.winCy - t,
          m.drawer.winW,
          m.drawer.winH
        )
      );
    }
    if (wall.side === 'left' || wall.side === 'right') {
      if (m.includeSideHandles) {
        const hw = Math.min(60, run * 0.55);
        const hh = 10;
        holes.push(
          holeFromPolygon(
            `${wall.id}-handle`,
            roundedRectPoints(-hw / 2, H * 0.72 - hh / 2, hw, hh, hh / 2 - 0.5, 10)
          )
        );
      }
      if ((options.customSideDecor ?? []).length > 0) {
        // engrave, added after the part is built
      } else if (m.sidePattern === 'islamic_geo') {
        const n = clamp(Math.floor((run - 30) / 16), 3, 7);
        const r = Math.min(3.5, H * 0.06);
        for (let i = 0; i < n; i++) {
          const x = (i - (n - 1) / 2) * 16;
          holes.push(diamondHole(`${wall.id}-geo-${i}`, x, H * 0.3, r));
        }
      } else if (m.sidePattern === 'sunburst') {
        const cy = H * 0.3;
        holes.push(circleHole(`${wall.id}-sun-core`, 0, cy, Math.min(5, H * 0.08), 20));
        holes.push(circleHole(`${wall.id}-sun-l`, -14, cy, Math.min(2.2, H * 0.04), 14));
        holes.push(circleHole(`${wall.id}-sun-r`, 14, cy, Math.min(2.2, H * 0.04), 14));
      }
    }
    const part = vert(
      wall.id,
      name,
      nameAr,
      poly,
      holes,
      wall.side === 'front' || wall.side === 'back' ? 'Z' : 'X',
      wall.at,
      t,
      t,
      wall.side === 'front' ? [0, 0, 1] : wall.side === 'back' ? [0, 0, -1] : wall.side === 'left' ? [-1, 0, 0] : [1, 0, 0]
    );
    if ((wall.side === 'left' || wall.side === 'right') && (options.customSideDecor ?? []).length > 0) {
      const fitted = fitDecor(
        options.customSideDecor!,
        shrinkBand(
          {
            x0: -run / 2 + 12,
            y0: H * 0.08,
            x1: run / 2 - 12,
            y1: H * 0.4,
          },
          options.sideDecorScale
        )
      );
      fitted.forEach((loop, i) => part.contours.push(engraveFromPolygon(`${wall.id}-custom-${i}`, loop)));
    }
    parts.push(part);
  }

  // ── Interior dividers + tissue bay fences ─────────────────────────────────
  m.fences.forEach((f, i) => {
    const id = fencePartId(f, i);
    const poly = fencePolygon(f, m);
    parts.push(
      vert(
        id,
        `Fence ${f.role}`,
        `قاطع ${f.role}`,
        poly,
        [],
        f.run === 'Z' ? 'X' : 'Z',
        f.at,
        t,
        t,
        f.run === 'Z' ? [1, 0, 0] : [0, 0, 1]
      )
    );
  });

  // ── Continuous top deck ───────────────────────────────────────────────────
  {
    const dw = m.deck.x1 - m.deck.x0;
    const dd = m.deck.z1 - m.deck.z0;
    const outer = roundedRectPoints(m.deck.x0, -m.deck.z1, dw, dd, m.deck.radius, 22);
    const holes: Contour2D[] = [];
    for (const o of m.openings) {
      const w = o.x1 - o.x0;
      const d = o.z1 - o.z0;
      if (o.shape === 'circle' && o.radius) {
        holes.push(circleHole(`st-deck-open-${o.cellId}`, o.cx, -o.cz, o.radius, 56));
      } else if (o.shape === 'rounded_square') {
        const r = clamp(m.cornerRadius, 0, Math.min(w, d) / 2 - 1);
        holes.push(
          holeFromPolygon(
            `st-deck-open-${o.cellId}`,
            r > 0.2
              ? roundedRectPoints(o.x0, -o.z1, w, d, r, 14)
              : rectPts(o.x0, -o.z1, w, d)
          )
        );
      } else {
        holes.push(holeFromPolygon(`st-deck-open-${o.cellId}`, rectPts(o.x0, -o.z1, w, d)));
      }
    }
    for (const mo of m.deckMortises) {
      holes.push(slotHole(mo.id, mo.cx, -mo.cz, mo.w, mo.h));
    }
    const engraves: Contour2D[] = [];
    if (m.bay) {
      const bayLocal = { x0: m.bay.x0, x1: m.bay.x1, y0: -m.bay.z1, y1: -m.bay.z0 };
      if (m.drawer && m.tissueSlot) {
        holes.push(holeFromPolygon('st-deck-tissue-slot', m.tissueSlot));
        if ((options.customTissueTopDecor ?? []).length === 0) {
          holes.push(
            ...tissueDecorHoles(m.sidePattern, 'st-deck-tissue-decor', m.tissueSlot, bayLocal)
          );
        }
        if ((options.customTissueTopDecor ?? []).length > 0) {
          const sb = boundsOf(m.tissueSlot);
          const band = freeBand(bayLocal, { x0: sb.minX - 6, x1: sb.maxX + 6, y0: sb.minY - 6, y1: sb.maxY + 6 }, 4);
          const fitted = fitDecor(options.customTissueTopDecor!, shrinkBand(band, options.tissueTopDecorScale));
          fitted.forEach((loop, i) => engraves.push(engraveFromPolygon(`st-deck-tissue-custom-${i}`, loop)));
        }
      } else if (!m.drawer) {
        const g = t / 2 + 0.8;
        const bx = m.bay.x0 + g;
        const bz = m.bay.z1 - g;
        const bw = m.bay.x1 - m.bay.x0 - 2 * g;
        const bd = m.bay.z1 - m.bay.z0 - 2 * g;
        holes.push(
          holeFromPolygon(
            'st-deck-tissue-opening',
            roundedRectPoints(
              bx,
              -bz,
              bw,
              bd,
              Math.min(8, Math.min(bw, bd) / 2 - 2),
              10
            )
          )
        );
      }
    }
    const deckPart = horiz(
      'st-deck',
      'Continuous top deck',
      'الوش العلوي الكامل',
      outer,
      holes,
      deckBottom + td / 2,
      td,
      [0, 1, 0]
    );
    deckPart.contours.push(...engraves);
    parts.push(deckPart);
  }

  // ── Cell lids, ledge frames and knobs ─────────────────────────────────────
  if (m.lidShape !== 'none') {
    for (const c of m.lidCells) {
      const op = m.openings.find((o) => o.cellId === c.id);
      if (!op) continue;
      const cw = op.x1 - op.x0;
      const cd = op.z1 - op.z0;
      const isDropIn = m.lidMountStyle === 'drop_in';
      const lidCx = op.cx;
      const lidCz = op.cz;
      let lx0: number;
      let lx1: number;
      let lz0: number;
      let lz1: number;
      let radius: number | null = null;
      if (isDropIn) {
        lx0 = op.x0 + m.lidClearance;
        lx1 = op.x1 - m.lidClearance;
        lz0 = op.z0 + m.lidClearance;
        lz1 = op.z1 - m.lidClearance;
      } else {
        lx0 = op.x0 - t / 2 - 3;
        lx1 = op.x1 + t / 2 + 3;
        lz0 = op.z0 - t / 2 - 3;
        lz1 = op.z1 + t / 2 + 3;
      }
      const lw = lx1 - lx0;
      const ld = lz1 - lz0;
      if (lw < 10 || ld < 10) continue;
      let lidPoly: Point2D[];
      if (m.lidShape === 'circle') {
        radius = Math.min(lw, ld) / 2;
        lidPoly = circlePoints(lidCx, -lidCz, radius, 52);
      } else {
        const r = isDropIn
          ? clamp(m.cornerRadius, 0, Math.min(lw, ld) / 2 - 0.5)
          : clamp(m.cornerRadius, 0, Math.min(lw, ld) / 2 - 0.5);
        lidPoly =
          r > 0.2 ? roundedRectPoints(lx0, -lz1, lw, ld, r, 14) : rectPts(lx0, -lz1, lw, ld);
      }
      const lidThickness = isDropIn ? td : lt;
      const lidTop = isDropIn ? deckTop : deckTop + lt;
      const lidMid = lidTop - lidThickness / 2;
      const holes: Contour2D[] = [];
      let knobR = 0;
      let knobX = lidCx;
      let knobY = -lidCz;
      if (m.includeLidKnobs && Math.min(lw, ld) >= 20) {
        knobR = Math.min(4.5, Math.min(lw, ld) * 0.09);
        holes.push(circleHole(`st-lid-${c.id}-knob-mortise`, knobX, knobY, knobR + 0.1, 20));
      }
      const engraves: Contour2D[] = [];
      if ((options.customLidDecor ?? []).length > 0) {
        const lidB = boundsOf(lidPoly);
        const target = {
          x0: lidB.minX + 4,
          y0: lidB.minY + 4,
          x1: lidB.maxX - 4,
          y1: lidB.maxY - 4,
        };
        const obstacle =
          knobR > 0
            ? {
                x0: knobX - knobR - 3,
                x1: knobX + knobR + 3,
                y0: knobY - knobR - 3,
                y1: knobY + knobR + 3,
              }
            : null;
        const band = freeBand(target, obstacle, knobR > 0 ? 1 : 4);
        const fitted = fitDecor(options.customLidDecor!, shrinkBand(band, options.lidDecorScale));
        if (m.lidDecorMode === 'cut') {
          fitted.forEach((loop, i) => holes.push(holeFromPolygon(`st-lid-${c.id}-decor-${i}`, loop)));
        } else {
          fitted.forEach((loop, i) => engraves.push(engraveFromPolygon(`st-lid-${c.id}-decor-${i}`, loop)));
        }
      }
      const lidPart = horiz(
        `st-lid-${c.id}`,
        isDropIn ? 'Drop-in cell lid' : 'Overlay cell lid',
        isDropIn ? 'غطاء خلية غاطس' : 'غطاء خلية فوقي',
        lidPoly,
        holes,
        lidMid,
        lidThickness,
        [0, 1, 0],
        undefined,
        undefined,
        'acrylic'
      );
      lidPart.contours.push(...engraves);
      parts.push(lidPart);

      if (isDropIn) {
        const lwFrame = clamp(Math.min(cw, cd) * 0.14, 3, 7);
        let framePoly: Point2D[];
        let frameHole: Contour2D;
        if (m.lidShape === 'circle') {
          const r = op.radius ?? Math.min(cw, cd) / 2;
          framePoly = circlePoints(lidCx, -lidCz, r + lwFrame, 52);
          frameHole = circleHole(`st-ledge-${c.id}-hole`, lidCx, -lidCz, r, 52);
        } else if (m.lidShape === 'rounded_square') {
          const r = clamp(m.cornerRadius, 0, Math.min(cw, cd) / 2 - 1);
          framePoly =
            r > 0.2
              ? roundedRectPoints(op.x0 - lwFrame, -op.z1 - lwFrame, cw + 2 * lwFrame, cd + 2 * lwFrame, r + lwFrame, 16)
              : rectPts(op.x0 - lwFrame, -op.z1 - lwFrame, cw + 2 * lwFrame, cd + 2 * lwFrame);
          frameHole = holeFromPolygon(
            `st-ledge-${c.id}-hole`,
            r > 0.2 ? roundedRectPoints(op.x0, -op.z1, cw, cd, r, 14) : rectPts(op.x0, -op.z1, cw, cd)
          );
        } else {
          framePoly = rectPts(op.x0 - lwFrame, -op.z1 - lwFrame, cw + 2 * lwFrame, cd + 2 * lwFrame);
          frameHole = holeFromPolygon(`st-ledge-${c.id}-hole`, rectPts(op.x0, -op.z1, cw, cd));
        }
        parts.push(
          horiz(
            `st-ledge-${c.id}`,
            'Drop-in lid support frame',
            'إطار حمل الغطاء',
            framePoly,
            [frameHole],
            deckBottom - t / 2,
            t
          )
        );
      }

      if (knobR > 0) {
        parts.push(
          horiz(
            `st-knob-${c.id}`,
            'Lid knob',
            'مقبض الغطاء',
            circlePoints(knobX, knobY, knobR + 1.5, 24),
            [],
            lidTop + lt / 2,
            lt,
            [0, 1, 0],
            undefined,
            undefined,
            'acrylic'
          )
        );
      }
    }
  }

  // ── Drawer: true five-piece interlocked box, seated inside the bay ────────
  if (m.drawer) {
    const d = m.drawer;
    const tabW = clamp(
      m.joinery?.tabWidth ?? Math.max(8, options.tabWidth ?? 10),
      6,
      Math.min(d.outerW, d.boxH) / 3
    );
    const built = buildFivePieceDrawer({
      drawerId: d.drawerId,
      idPrefix: d.drawerId,
      partIds: {
        bottom: 'st-drawer-bottom',
        'side-left': 'st-drawer-side-2',
        'side-right': 'st-drawer-side-1',
        back: 'st-drawer-back',
        front: 'st-drawer-face',
      },
      thickness: t,
      tabWidth: tabW,
      outerW: d.outerW,
      outerH: d.boxH,
      outerD: d.outerD,
      centerX: (d.x0 + d.x1) / 2,
      faceZ: d.faceZ,
      bottomY: d.bottomY,
      slideSign: d.slideDirection,
      bayInnerW: d.bayInnerW,
      bayInnerH: d.bayInnerH,
      bayInnerD: d.bayInnerD,
      clearances: {
        side: d.clearance,
        top: d.topClearance,
        rear: d.rearClearance,
      },
      handle: 'finger_notch',
      joinery: m.joineryEnabled ? m.joinery : null,
      source: 'serving-tray',
    });
    // Backwards-compatible kinematics (the viewer now also uses `meta`).
    const slideAxis: [number, number, number] = [0, 0, d.slideDirection];
    for (const part of built.parts) {
      if (part.assemblyTransform) {
        part.assemblyTransform.kinematics = {
          type: 'slide',
          axis: slideAxis,
          distance: d.slideDistance,
        };
      }
    }
    parts.push(...built.parts);
  }

  // ── Hinged wooden MDF tissue lid (flush in the deck opening) ──────────────
  if (m.hinge && m.bay) {
    const h = m.hinge;
    const kin: Kinematics = {
      type: 'hinge',
      origin: [0, h.axisY, h.axisZ],
      axis: [1, 0, 0],
      openAngle: Math.PI / 2,
    };
    const lidW = h.lidX1 - h.lidX0;
    const lidD = h.lidZ1 - h.lidZ0;
    const lidCx = (h.lidX0 + h.lidX1) / 2;
    const r = clamp(m.cornerRadius, 0, Math.min(lidW, lidD) / 2 - 1);
    const lidPoly =
      r > 0.2
        ? roundedRectPoints(h.lidX0, -h.lidZ1, lidW, lidD, r, 16)
        : rectPts(h.lidX0, -h.lidZ1, lidW, lidD);
    const lidLocal = { x0: h.lidX0, x1: h.lidX1, y0: -h.lidZ1, y1: -h.lidZ0 };
    const holes: Contour2D[] = [];
    if (m.tissueSlot) holes.push(holeFromPolygon('st-bay-lid-slot', m.tissueSlot));
    if ((options.customTissueTopDecor ?? []).length === 0) {
      holes.push(...tissueDecorHoles(m.sidePattern, 'st-bay-lid-decor', m.tissueSlot ?? lidPoly, lidLocal));
    }
    const engraves: Contour2D[] = [];
    if (m.tissueSlot && (options.customTissueTopDecor ?? []).length > 0) {
      const sb = boundsOf(m.tissueSlot);
      const band = freeBand(lidLocal, { x0: sb.minX - 6, x1: sb.maxX + 6, y0: sb.minY - 6, y1: sb.maxY + 6 }, 4);
      const fitted = fitDecor(options.customTissueTopDecor!, shrinkBand(band, options.tissueTopDecorScale));
      fitted.forEach((loop, i) => engraves.push(engraveFromPolygon(`st-bay-lid-custom-${i}`, loop)));
    }
    let knobR = 0;
    let knobX = lidCx;
    let knobY = -h.lidZ1 + 8;
    if (m.includeLidKnobs) {
      knobR = Math.min(4.5, Math.min(lidW, lidD) * 0.08);
      holes.push(circleHole('st-bay-lid-knob-mortise', knobX, knobY, knobR + 0.1, 20));
    }
    const lidPart = horiz(
      'st-bay-lid',
      'Hinged tissue lid',
      'غطاء المناديل المفصلي',
      lidPoly,
      holes,
      deckTop - t / 2,
      t,
      [0, 1, 0],
      kin,
      undefined,
      'mdf'
    );
    lidPart.contours.push(...engraves);
    parts.push(lidPart);

    if (knobR > 0) {
      parts.push(
        horiz(
          'st-bay-knob',
          'Hinged lid knob',
          'مقبض الغطاء المفصلي',
          circlePoints(knobX, knobY, knobR + 1.5, 24),
          [],
          deckTop + lt / 2,
          lt,
          [0, 1, 0],
          kin,
          undefined,
          'mdf'
        )
      );
    }

    // Thin stop frame under the deck opening.
    const lwFrame = 5;
    parts.push(
      horiz(
        'st-bay-ledge',
        'Hinged lid stop frame',
        'إطار توقيف الغطاء',
        rectPts(m.bay.x0 - lwFrame, -m.bay.z1 - lwFrame, (m.bay.x1 - m.bay.x0) + 2 * lwFrame, (m.bay.z1 - m.bay.z0) + 2 * lwFrame),
        [holeFromPolygon('st-bay-ledge-hole', rectPts(m.bay.x0, -m.bay.z1, m.bay.x1 - m.bay.x0, m.bay.z1 - m.bay.z0))],
        deckBottom - t / 2,
        t
      )
    );
  }

  // ── Moving-clearance isolation gate (throws on any structural leak) ───────
  assertServingTrayClearanceIsolation(m, options);

  // ── SmartJoineryEngine telemetry ─────────────────────────────────────────
  // Every fixed tab ↔ slot / half-lap is registered on BOTH real part ids, with
  // both local centres and its keep-out rectangles, so the 3D viewer inspector,
  // the decorative-cutout keep-out API and the CLI world verifier can prove the
  // physical mating independently. Geometry is untouched by this step.
  attachJointRecords(parts, buildServingTrayJointRecords(parts, m));

  return parts;
}

// ─────────────────────────────────────────────────────────────────────────────
//  Metrics (read-only summary for the UI / verifier)
// ─────────────────────────────────────────────────────────────────────────────

export function servingTrayMetrics(options: ServingTrayOptions): ServingTrayMetrics {
  const m = solveServingTray(options);
  const parts = servingTrayGenerator(options);
  const features: number[] = [m.t, m.tabW, m.lt, m.td];
  if (m.drawer) features.push(m.drawer.winH, m.drawer.outerW, m.drawer.outerD);
  if (m.hinge) features.push(2 * m.hinge.rPin, m.hinge.padW);
  if (m.lidCells.length > 0) features.push(m.lidCells[0].x1 - m.lidCells[0].x0);
  return {
    partCount: parts.length,
    cellCount: m.cells.length,
    dividerCount: m.fences.filter((f) => f.role === 'divider').length,
    bayW: m.bay ? +(m.bay.x1 - m.bay.x0).toFixed(2) : null,
    drawerClearanceX: m.drawer ? m.drawer.clearance : null,
    lidClearance: m.lidClearance,
    lidCount: m.lidShape === 'none' ? 0 : m.lidCells.length,
    hingeAxisZ: m.hinge ? +m.hinge.axisZ.toFixed(2) : null,
    minimalFeatureMm: +Math.min(...features).toFixed(2),
    deckThickness: m.td,
  };
}


