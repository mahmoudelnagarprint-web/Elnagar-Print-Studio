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

import type { Contour2D, Part2D, Point2D } from '../types';
import {
  boundsOf,
  circleHole,
  circlePoints,
  makePart,
  roundedRectPoints,
  subtractPolys,
  unionRects,
} from '../variant-kit';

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
  /** Lid decoration: engrave (separate layer) or cut (closed holes). */
  lidDecorMode?: ServingTrayDecorMode;
  /** 3D preview: drawer / lid opening amount 0..1 (geometry unaffected). */
  mechanismPreview?: number;
}

export interface ServingTrayCell {
  id: string;
  /** Cross-section of the compartment opening (face offsets). */
  x0: number; x1: number; z0: number; z1: number;
}

export interface ServingTrayFence {
  /** 'Z' = panel runs along Z (normal X); 'X' = panel runs along X (normal Z). */
  run: 'X' | 'Z';
  at: number;
  from: number;
  to: number;
  /** End tenons as ABSOLUTE spans along the run (each exactly t long). */
  ends: [number, number][];
  /** Half-lap notches: [posAlongRun, edge] depth t/2. */
  laps: { at: number; from: 'top' | 'bot' }[];
  /** Top tenon centres along the run (each tabW wide, td tall). */
  topTabs: number[];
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
  /** Top tenon centres along the run, world coordinate. */
  topTabs: number[];
}

export interface ServingTrayDrawer {
  exit: 'front' | 'back';
  /** Drawer box outer width (world X). */
  outerW: number;
  outerD: number;
  boxH: number;
  /** X extent. */
  x0: number; x1: number;
  /** Z extent at rest (preview 0). */
  rearZ: number;
  frontZ: number;
  /** Window in the exit wall (world Y for the vertical span). */
  winW: number;
  winH: number;
  winCx: number;
  winCy: number;
  winBottom: number;
  winTop: number;
  clearance: number;
  bottomY: number;
  faceW: number;
  faceH: number;
  faceZ: number;
  slideDistance: number;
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
  walls: ServingTrayWallSpec[];
  /** Deck footprint. */
  deck: { x0: number; x1: number; z0: number; z1: number; radius: number };
  drawer: ServingTrayDrawer | null;
  hinge: ServingTrayHinge | null;
  xWall: { inner: number; outer: number };
  zWall: { inner: number; outer: number };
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
  const amp = Math.min(W * 0.18, 3);
  const top: Point2D[] = [];
  const bot: Point2D[] = [];
  const n = 40;
  for (let i = 0; i <= n; i++) {
    const t = i / n;
    const x = cx - rx + L * t;
    const env = Math.sin(Math.PI * t); // taper the ends
    const dy = amp * Math.sin(t * Math.PI * 4) * env;
    top.push([x, cy + ry + dy]);
    bot.push([x, cy - ry + dy]);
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
  const lidClearance = clamp(Number(options.lidClearance ?? 0.6), 0.3, 1.5);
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
    fences.push({ run, at, from, to, ends, laps: [], topTabs: [], role });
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
      if (crosses(zs, xs)) zs.laps.push({ at: xs.at, from: 'bot' });
    }
  }
  for (const xs of fences) {
    if (xs.run !== 'X') continue;
    for (const zs of fences) {
      if (zs.run !== 'Z') continue;
      if (crosses(zs, xs)) xs.laps.push({ at: zs.at, from: 'top' });
    }
  }
  for (const f of fences) {
    const len = f.to - f.from;
    const candidates =
      len >= 2 * tabW + 4
        ? [f.from + len * 0.3, f.from + len * 0.7]
        : [f.from + len / 2];
    f.topTabs = candidates.filter((p) => {
      if (p - tabW / 2 < f.from + 1e-6 || p + tabW / 2 > f.to - 1e-6) return false;
      // Keep the tenon clear of a half-lap notch at the same station.
      return !f.laps.some((lap) => Math.abs(lap.at - p) < tabW / 2 + t / 2);
    });
  }

  const lidCells = cellRects.filter((c) => c.x1 - c.x0 >= 18 && c.z1 - c.z0 >= 14);

  // ── Deck footprint + compartment openings ────────────────────────────────
  const deckW = W + 2 * t + 2 * oh;
  const deckD = D + 2 * t + 2 * oh;
  const deckRadius = clamp(
    cornerRadius + t + oh,
    0.5,
    Math.min(deckW, deckD) / 2 - 2
  );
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
  const walls: ServingTrayWallSpec[] = [
    {
      id: 'st-wall-front',
      side: 'front',
      at: D / 2 + t / 2,
      runLength: W + 2 * t,
      mortises: zFences.filter((f) => f.ends.some(([a]) => a >= D / 2 - 1e-6)).map((f) => f.at),
      topTabs: [-W / 4, W / 4],
    },
    {
      id: 'st-wall-back',
      side: 'back',
      at: -(D / 2 + t / 2),
      runLength: W + 2 * t,
      mortises: zFences.filter((f) => f.ends.some(([, b]) => b <= -D / 2 + 1e-6)).map((f) => f.at),
      topTabs: [-W / 4, W / 4],
    },
    {
      id: 'st-wall-left',
      side: 'left',
      at: -(W / 2 + t / 2),
      runLength: D,
      mortises: xFences.filter((f) => f.ends.some(([a]) => a <= -W / 2 + 1e-6)).map((f) => f.at),
      topTabs: [-D / 4, D / 4],
    },
    {
      id: 'st-wall-right',
      side: 'right',
      at: W / 2 + t / 2,
      runLength: D,
      mortises: xFences.filter((f) => f.ends.some(([, b]) => b >= W / 2 - 1e-6)).map((f) => f.at),
      topTabs: [-D / 4, D / 4],
    },
  ];

  // ── Drawer: derived from the bay rect, fully contained at preview 0 ───────
  let drawer: ServingTrayDrawer | null = null;
  if (bay && drawerBay) {
    const exit: 'front' | 'back' = tissuePosition === 'back' ? 'back' : 'front';
    const c = 1.0;
    const bx0 = bay.x0 + c;
    const bx1 = bay.x1 - c;
    const bz0 = bay.z0 + c;
    const bz1 = bay.z1 - c;
    const outerW = bx1 - bx0;
    const outerD = bz1 - bz0;
    const bottomY = t + 3.0;
    const boxH = Math.min(H - 8.0, 55);
    const winW = outerW + 2 * c;
    const winH = boxH + 2 * c;
    const winBottom = bottomY - c;
    const winTop = winBottom + winH;
    const winCx = (bay.x0 + bay.x1) / 2;
    if (outerW >= 30 && outerD >= 30 && boxH >= 10 && winTop <= t + H - 0.5) {
      drawer = {
        exit,
        outerW,
        outerD,
        boxH,
        x0: bx0,
        x1: bx1,
        rearZ: bz0,
        frontZ: bz1,
        winW,
        winH,
        winCx,
        winCy: (winBottom + winTop) / 2,
        winBottom,
        winTop,
        clearance: c,
        bottomY,
        faceW: outerW,
        faceH: boxH,
        faceZ: exit === 'front' ? bz1 - t / 2 : bz0 + t / 2,
        slideDistance: outerD * 0.9,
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
    const k = 1.2;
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
  const deckMortises: ServingTrayDeckMortise[] = [];
  for (const w of walls) {
    for (const p of w.topTabs) {
      if (w.side === 'front') deckMortises.push({ id: `${w.id}-top-${p}`, cx: p, cz: D / 2 + t / 2, w: tabW, h: t });
      else if (w.side === 'back') deckMortises.push({ id: `${w.id}-top-${p}`, cx: p, cz: -(D / 2 + t / 2), w: tabW, h: t });
      else if (w.side === 'left') deckMortises.push({ id: `${w.id}-top-${p}`, cx: -(W / 2 + t / 2), cz: p, w: t, h: tabW });
      else deckMortises.push({ id: `${w.id}-top-${p}`, cx: W / 2 + t / 2, cz: p, w: t, h: tabW });
    }
  }
  for (const f of fences) {
    for (const p of f.topTabs) {
      if (f.run === 'Z') deckMortises.push({ id: `mort-div-${f.at}-${p}`, cx: f.at, cz: p, w: t, h: tabW });
      else deckMortises.push({ id: `mort-div-${f.at}-${p}`, cx: p, cz: f.at, w: tabW, h: t });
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
    walls,
    deck,
    drawer,
    hinge,
    xWall: { inner: -W / 2, outer: -W / 2 - t },
    zWall: { inner: -D / 2, outer: -D / 2 - t },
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
    if (a < f.from) pieces.push(rectPts(a, H / 2 - tabW / 2, t + 1, tabW));
    else pieces.push(rectPts(f.to - 1, H / 2 - tabW / 2, t + 1, tabW));
  }
  for (const p of f.topTabs) pieces.push(rectPts(p - tabW / 2, H - 1, tabW, td + 1));
  let poly = unionRects(pieces);
  const cuts: Point2D[][] = [];
  for (const lap of f.laps) {
    const y0 = lap.from === 'top' ? H - t / 2 : -1;
    cuts.push(rectPts(lap.at - t / 2, y0, t, t / 2 + 1));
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
    parts.push(
      horiz('st-plate', 'Serving tray base plate', 'قاعدة صينية التقديم', poly, [], t / 2, t, [0, -1, 0])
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
    for (const p of wall.topTabs) pieces.push(rectPts(p - tabW / 2, H - 1, tabW, td + 1));
    let poly = unionRects(pieces);
    const holes: Contour2D[] = [];
    for (const mx of wall.mortises) {
      holes.push(slotHole(`${wall.id}-mortise-${mx.toFixed(2)}`, mx, H / 2, t, tabW));
    }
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
      const fitted = fitDecor(options.customSideDecor!, {
        x0: -run / 2 + 12,
        y0: H * 0.08,
        x1: run / 2 - 12,
        y1: H * 0.4,
      });
      fitted.forEach((loop, i) => part.contours.push(engraveFromPolygon(`${wall.id}-custom-${i}`, loop)));
    }
    parts.push(part);
  }

  // ── Interior dividers + tissue bay fences ─────────────────────────────────
  m.fences.forEach((f, i) => {
    const id =
      f.role === 'divider'
        ? `st-div-${i}`
        : f.role === 'bay-side'
          ? `st-bay-side-${i}`
          : 'st-bay-front';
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
        holes.push(
          ...tissueDecorHoles(m.sidePattern, 'st-deck-tissue-decor', m.tissueSlot, bayLocal)
        );
        if ((options.customTissueTopDecor ?? []).length > 0) {
          const sb = boundsOf(m.tissueSlot);
          const band = freeBand(bayLocal, { x0: sb.minX - 6, x1: sb.maxX + 6, y0: sb.minY - 6, y1: sb.maxY + 6 }, 4);
          const fitted = fitDecor(options.customTissueTopDecor!, band);
          fitted.forEach((loop, i) => engraves.push(engraveFromPolygon(`st-deck-tissue-custom-${i}`, loop)));
        }
      } else if (!m.drawer) {
        const g = 0.6;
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
        const fitted = fitDecor(options.customLidDecor!, band);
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

  // ── Drawer: fully contained inside the bay at preview 0 ───────────────────
  if (m.drawer) {
    const d = m.drawer;
    const sign = d.exit === 'front' ? 1 : -1;
    const kin: Kinematics = { type: 'slide', axis: [0, 0, sign], distance: d.slideDistance };

    parts.push(
      horiz(
        'st-drawer-bottom',
        'Drawer bottom',
        'قاع الدرج',
        rectPts(d.x0, -d.frontZ, d.outerW, d.outerD),
        [],
        d.bottomY + t / 2,
        t,
        [0, -1, 0],
        kin
      )
    );
    for (const [x, idx] of [
      [d.x0 + t / 2, 2],
      [d.x1 - t / 2, 1],
    ] as const) {
      parts.push(
        vert(
          `st-drawer-side-${idx}`,
          'Drawer side',
          'جانب الدرج',
          rectPts(d.rearZ, t, d.outerD, d.boxH - t),
          [],
          'X',
          x,
          d.bottomY,
          t,
          [x < 0 ? -1 : 1, 0, 0],
          kin
        )
      );
    }
    const innerPanelZ = d.exit === 'front' ? d.rearZ + t / 2 : d.frontZ - t / 2;
    parts.push(
      vert(
        'st-drawer-back',
        'Drawer back',
        'ظهر الدرج',
        rectPts(d.x0 + t, t, d.outerW - 2 * t, d.boxH - t),
        [],
        'Z',
        innerPanelZ,
        d.bottomY,
        t,
        [0, 0, -sign],
        kin
      )
    );
    const handleW = Math.min(44, d.outerW * 0.6);
    const handleCx = (d.x0 + d.x1) / 2;
    const handleHole = holeFromPolygon(
      'st-drawer-face-handle',
      roundedRectPoints(handleCx - handleW / 2, d.boxH * 0.58 - 5, handleW, 10, 4.5, 10)
    );
    parts.push(
      vert(
        'st-drawer-face',
        'Drawer pull face',
        'واجهة الدرج',
        rectPts(d.x0, 0, d.outerW, d.boxH),
        [handleHole],
        'Z',
        d.faceZ,
        d.bottomY,
        t,
        [0, 0, sign],
        kin
      )
    );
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
    holes.push(...tissueDecorHoles(m.sidePattern, 'st-bay-lid-decor', m.tissueSlot ?? lidPoly, lidLocal));
    const engraves: Contour2D[] = [];
    if (m.tissueSlot && (options.customTissueTopDecor ?? []).length > 0) {
      const sb = boundsOf(m.tissueSlot);
      const band = freeBand(lidLocal, { x0: sb.minX - 6, x1: sb.maxX + 6, y0: sb.minY - 6, y1: sb.maxY + 6 }, 4);
      const fitted = fitDecor(options.customTissueTopDecor!, band);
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


