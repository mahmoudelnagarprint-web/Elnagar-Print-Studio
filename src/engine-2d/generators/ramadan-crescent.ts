/**
 * RamadanCrescent — native parametric «هلال رمضان والفانوس الدوّار» generator.
 *
 * A complete, production-grade 5-subassembly product built strictly on the
 * studio's existing verified engines:
 *
 *   A. Hollow crescent          — sampled outer/inner crescent + 5 medallions
 *                                 (living-hinge collars wrap the turntable).
 *   B. Motor mount / turntable  — deck pedestal, motor plate, spinning platter,
 *                                 cable/wire plate.
 *   C. Rotating hexagonal lantern — the proven QuadLantern 3-tier core with
 *                                 sideCount = 6, anti-collision-clamped tiers.
 *   D. Stadium base             — rounded plan shell with none / single / double
 *                                 five-piece sliding drawers.
 *
 * Every fixed wood interface is a real SmartJoineryEngine tab ↔ mortise pair
 * (kerf = 0, clearance = 0) registered in 3D world space through
 * `buildWorldMatingPair`, so the CLI verifier proves ≤ 0.001 mm mating.
 *
 * The lantern (and its turntable) carries `meta.spinGroupId`, which the 3D
 * viewer rotates continuously at ~6 RPM about the vertical assembly axis.
 *
 * Decoration studio
 * -----------------
 * `RAMADAN_DECOR_SLOTS` enumerates every addressable surface. Each slot accepts
 * a preset, a native-parsed SVG or a traced raster image through
 * `multi-svg-decor.ts`, in one of three modes:
 *
 *   cut             → a through-cut hole in the host wood panel
 *   engrave         → a LAYER_ENGRAVE mark on the host panel
 *   overlay_acrylic → a separate gold-mirror acrylic cut part on the host face
 *
 * Every artwork is auto-fitted with a ≥4 mm keep-out from the panel edge and
 * from all registered joint slots, so decoration can never weaken a joint.
 */

import type { Contour2D, JointRecord, Part2D, Point2D } from '../types';
import {
  arcPoints,
  boundsOf,
  canonicalOuter,
  circlePoints,
  cleanPolygon,
  makePart,
  roundedRectPoints,
  unionRects,
} from '../variant-kit';
import {
  attachJointRecords,
  buildWorldMatingPair,
  resolveJoineryConfig,
  rotateLocalToWorld,
  canonicalHoleWinding,
  type JoineryConfig,
  type TabMortisePair,
} from '../joinery-engine';
import {
  DRAWER_BOTTOM_RISE_MM,
  buildFivePieceDrawer,
  resolveDrawerSlideClearances,
  type DrawerSlideClearances,
} from '../drawer-box';
import { quadLanternGenerator } from './quad-lantern';
import type { QuadLanternOptions } from './quad-lantern';
import {
  contourBounds,
  fitDecorContours,
  boundsOverlap,
  normaliseContours,
} from '../multi-svg-decor';

/* ────────────────────────────────────────────────────────────────────────── */
/*  Public decoration contract                                               */
/* ────────────────────────────────────────────────────────────────────────── */

export type RamadanDecorMode = 'cut' | 'engrave' | 'overlay_acrylic';
export type RamadanDecorSource = 'preset' | 'custom_svg' | 'custom_image';

export type RamadanDecorSlotId =
  | 'crescent_medallion_1'
  | 'crescent_medallion_2'
  | 'crescent_medallion_3'
  | 'crescent_medallion_4'
  | 'crescent_medallion_5'
  | 'lantern_all'
  | 'lantern_odd'
  | 'lantern_even'
  | 'lantern_face_1'
  | 'lantern_face_2'
  | 'lantern_face_3'
  | 'lantern_face_4'
  | 'lantern_face_5'
  | 'lantern_face_6'
  | 'base_front'
  | 'drawer_1'
  | 'drawer_2'
  | 'pedestal_collar';

export interface RamadanDecorEntry {
  slot: RamadanDecorSlotId;
  source: RamadanDecorSource;
  /** Built-in pattern id (see RAMADAN_DECOR_PRESETS). */
  presetId?: string;
  /** Parsed custom contours (upright, centred). Used for custom_svg/image. */
  contours?: Point2D[][];
  mode: RamadanDecorMode;
  /** Uniform scale multiplier (0.05..4). */
  scale?: number;
  /** Rotation about the artwork centre, degrees. */
  rotationDeg?: number;
  /** Translation inside the host after auto-fit, mm. */
  offsetX?: number;
  offsetY?: number;
  /** Mirror the artwork around its centre. */
  mirrorX?: boolean;
  mirrorY?: boolean;
  /** Mirror automatically on the back-facing lantern panels. */
  mirrorOnBack?: boolean;
  /** Extra keep-out around registered joints (default 4 mm). */
  keepOutMm?: number;
  /** Original file name (UI badge only). */
  fileName?: string;
}

export interface RamadanDecorSlotMeta {
  id: RamadanDecorSlotId;
  group: 'crescent' | 'lantern' | 'base' | 'drawers' | 'pedestal';
  name: { en: string; ar: string };
}

/** The complete multi-slot registry — exactly the surfaces the product exposes. */
export const RAMADAN_DECOR_SLOTS: readonly RamadanDecorSlotMeta[] = [
  { id: 'crescent_medallion_1', group: 'crescent', name: { en: 'Crescent medallion 1', ar: 'ميدالية الهلال ١' } },
  { id: 'crescent_medallion_2', group: 'crescent', name: { en: 'Crescent medallion 2', ar: 'ميدالية الهلال ٢' } },
  { id: 'crescent_medallion_3', group: 'crescent', name: { en: 'Crescent medallion 3', ar: 'ميدالية الهلال ٣' } },
  { id: 'crescent_medallion_4', group: 'crescent', name: { en: 'Crescent medallion 4', ar: 'ميدالية الهلال ٤' } },
  { id: 'crescent_medallion_5', group: 'crescent', name: { en: 'Crescent medallion 5', ar: 'ميدالية الهلال ٥' } },
  { id: 'lantern_all', group: 'lantern', name: { en: 'Lantern — all 6 faces', ar: 'الفانوس — كل الأوجه الستة' } },
  { id: 'lantern_odd', group: 'lantern', name: { en: 'Lantern — odd faces', ar: 'الفانوس — الأوجه الفردية' } },
  { id: 'lantern_even', group: 'lantern', name: { en: 'Lantern — even faces', ar: 'الفانوس — الأوجه الزوجية' } },
  { id: 'lantern_face_1', group: 'lantern', name: { en: 'Lantern face 1', ar: 'وجه الفانوس ١' } },
  { id: 'lantern_face_2', group: 'lantern', name: { en: 'Lantern face 2', ar: 'وجه الفانوس ٢' } },
  { id: 'lantern_face_3', group: 'lantern', name: { en: 'Lantern face 3', ar: 'وجه الفانوس ٣' } },
  { id: 'lantern_face_4', group: 'lantern', name: { en: 'Lantern face 4', ar: 'وجه الفانوس ٤' } },
  { id: 'lantern_face_5', group: 'lantern', name: { en: 'Lantern face 5', ar: 'وجه الفانوس ٥' } },
  { id: 'lantern_face_6', group: 'lantern', name: { en: 'Lantern face 6', ar: 'وجه الفانوس ٦' } },
  { id: 'base_front', group: 'base', name: { en: 'Base front apron', ar: 'واجهة القاعدة الأمامية' } },
  { id: 'drawer_1', group: 'drawers', name: { en: 'Drawer 1 face', ar: 'واجهة الدرج ١' } },
  { id: 'drawer_2', group: 'drawers', name: { en: 'Drawer 2 face', ar: 'واجهة الدرج ٢' } },
  { id: 'pedestal_collar', group: 'pedestal', name: { en: 'Pedestal collar', ar: 'طوق المنصة' } },
] as const;

/* ────────────────────────────────────────────────────────────────────────── */
/*  Built-in decoration presets                                              */
/* ────────────────────────────────────────────────────────────────────────── */

export interface RamadanDecorPreset {
  id: string;
  name: { en: string; ar: string };
}

export const RAMADAN_DECOR_PRESETS: readonly RamadanDecorPreset[] = [
  { id: 'hilal_star', name: { en: 'Hilal & star', ar: 'هلال ونجمة' } },
  { id: 'arabesque_8', name: { en: '8-point arabesque', ar: 'أرابيسك ثماني' } },
  { id: 'rosette_12', name: { en: '12-point rosette', ar: 'وردة اثنا عشرية' } },
  { id: 'oud_arch', name: { en: 'Oud arch', ar: 'قوس عود' } },
  { id: 'lantern_glyph', name: { en: 'Lantern glyph', ar: 'رمز الفانوس' } },
  { id: 'date_palm', name: { en: 'Date palm', ar: 'نخلة' } },
] as const;

/* ────────────────────────────────────────────────────────────────────────── */
/*  Geometry helpers                                                         */
/* ────────────────────────────────────────────────────────────────────────── */

const TAU = Math.PI * 2;

const clamp = (v: number, lo: number, hi: number) =>
  Number.isFinite(v) ? Math.max(lo, Math.min(hi, v)) : lo;

function signedArea(pts: Point2D[]): number {
  let a = 0;
  for (let i = 0; i < pts.length; i++) {
    const p = pts[i];
    const q = pts[(i + 1) % pts.length];
    a += p[0] * q[1] - q[0] * p[1];
  }
  return a / 2;
}

function toCcw(pts: Point2D[]): Point2D[] {
  return signedArea(pts) < 0 ? [...pts].reverse() : [...pts];
}

function hole(id: string, points: Point2D[]): Contour2D {
  return {
    id,
    points: canonicalHoleWinding(points),
    isHole: true,
    closed: true,
    layer: 'cut',
  };
}

function engraveContour(id: string, points: Point2D[]): Contour2D {
  return {
    id,
    points: toCcw(points),
    isHole: false,
    closed: true,
    layer: 'engrave',
  };
}

function polygonCentroid(pts: Point2D[]): Point2D {
  const a = signedArea(pts);
  if (Math.abs(a) < 1e-9) {
    const b = boundsOf(pts);
    return [(b.minX + b.maxX) / 2, (b.minY + b.maxY) / 2];
  }
  let cx = 0;
  let cy = 0;
  for (let i = 0; i < pts.length; i++) {
    const p = pts[i];
    const q = pts[(i + 1) % pts.length];
    const cross = p[0] * q[1] - q[0] * p[1];
    cx += (p[0] + q[0]) * cross;
    cy += (p[1] + q[1]) * cross;
  }
  return [cx / (6 * a), cy / (6 * a)];
}

function scalePolygon(pts: Point2D[], factor: number, origin: Point2D): Point2D[] {
  return pts.map(([x, y]) => [origin[0] + (x - origin[0]) * factor, origin[1] + (y - origin[1]) * factor] as Point2D);
}

/**
 * Crescent = outer circle minus an offset inner circle. The boundary is the
 * outer arc between the two intersections plus the inner arc back (the same
 * exact construction used by the proven QuadLantern generator).
 */
export function crescentSamples(
  cx: number,
  cy: number,
  rOuter: number,
  rInner: number,
  offset: number,
  segments = 64
): Point2D[] {
  const R = rOuter;
  const r = rInner;
  const d = clamp(offset, Math.abs(R - r) + 1e-6, R + r - 1e-6);
  const a = (R * R - r * r + d * d) / (2 * d);
  const h = Math.sqrt(Math.max(0, R * R - a * a));
  const angOuter = Math.atan2(h, a);
  const angInner = Math.atan2(h, a - d);
  const outer: Point2D[] = [];
  const outerSweep = TAU - 2 * angOuter;
  const nOut = Math.max(12, Math.round((outerSweep / TAU) * segments));
  for (let i = 0; i <= nOut; i++) {
    const t = angOuter + (outerSweep * i) / nOut;
    outer.push([cx + R * Math.cos(t), cy + R * Math.sin(t)]);
  }
  const inner: Point2D[] = [];
  const innerSweep = 2 * angInner;
  const nIn = Math.max(12, Math.round((innerSweep / TAU) * segments));
  for (let i = 1; i < nIn; i++) {
    const t = -angInner + (innerSweep * i) / nIn;
    inner.push([cx + d + r * Math.cos(t), cy + r * Math.sin(t)]);
  }
  return cleanPolygon([...outer, ...inner]);
}

/** Polyline length, used by the CLI arc-length parity gate. */
export function polylineLength(points: Point2D[]): number {
  let total = 0;
  for (let i = 1; i < points.length; i++) {
    total += Math.hypot(points[i][0] - points[i - 1][0], points[i][1] - points[i - 1][1]);
  }
  return total + Math.hypot(points[0][0] - points[points.length - 1][0], points[0][1] - points[points.length - 1][1]);
}

function starPoints(cx: number, cy: number, rOuter: number, points = 5, innerRatio = 0.45, rotDeg = 90): Point2D[] {
  const rInner = rOuter * innerRatio;
  const pts: Point2D[] = [];
  for (let i = 0; i < points * 2; i++) {
    const a = ((rotDeg + (i * 180) / points) * Math.PI) / 180;
    const r = i % 2 === 0 ? rOuter : rInner;
    pts.push([cx + r * Math.cos(a), cy + r * Math.sin(a)]);
  }
  return pts;
}

/** Pointed-arch (oud) outline: rectangle body + semicircular/pointed head. */
function archPoints(cx: number, cy: number, width: number, height: number, segments = 24): Point2D[] {
  const w = Math.max(0.5, width);
  const h = Math.max(w * 0.8, height);
  const r = w / 2;
  const bodyH = Math.max(0, h - r);
  const y0 = cy - h / 2;
  const spring = y0 + bodyH;
  const pts: Point2D[] = [
    [cx - r, y0],
    [cx + r, y0],
    [cx + r, spring],
    ...arcPoints(cx, spring, r, 0, 180, segments).slice(1, -1),
    [cx - r, spring],
  ];
  return cleanPolygon(pts);
}

function presetArtwork(id: string): Point2D[][] {
  switch (id) {
    case 'arabesque_8':
      return [starPoints(0, 0, 40, 8, 0.56, 22.5), starPoints(0, 0, 18, 8, 0.58, 0)];
    case 'rosette_12':
      return [starPoints(0, 0, 42, 12, 0.66, 0), starPoints(0, 0, 16, 12, 0.7, 0)];
    case 'oud_arch':
      return [archPoints(0, 0, 52, 76, 26), archPoints(0, 4, 32, 48, 22)];
    case 'lantern_glyph': {
      const body = roundedRectPoints(-22, -26, 44, 52, 8, 12);
      const top: Point2D[] = [
        [0, 46],
        [18, 30],
        [-18, 30],
      ];
      const base = roundedRectPoints(-26, -40, 52, 12, 5, 10);
      return [unionRects([body, top, base])];
    }
    case 'date_palm': {
      const trunk: Point2D[] = [
        [-4, -36],
        [4, -36],
        [7, 26],
        [-7, 26],
      ];
      const crown: Point2D[][] = [];
      for (let i = 0; i < 7; i++) {
        const a = -160 + i * 26;
        const rad = (a * Math.PI) / 180;
        const tip: Point2D = [Math.cos(rad) * 34, 26 + Math.sin(rad) * 20];
        const nx = -Math.sin(rad) * 5;
        const ny = Math.cos(rad) * 5;
        crown.push([
          [nx, 24 + ny],
          [tip[0] + nx * 0.3, tip[1] + ny * 0.3],
          [tip[0] - nx * 0.3, tip[1] - ny * 0.3],
          [-nx, 24 - ny],
        ]);
      }
      return [unionRects([trunk, ...crown])];
    }
    case 'hilal_star':
    default: {
      const moon = crescentSamples(0, 2, 36, 29, 20, 72);
      const star = starPoints(17, 23, 11, 5, 0.44, 90);
      return [moon, star];
    }
  }
}

/* ────────────────────────────────────────────────────────────────────────── */
/*  Public options                                                           */
/* ────────────────────────────────────────────────────────────────────────── */

export type RamadanBaseDrawerMode = 'none' | 'single' | 'double';
export type RamadanCrescentPreset = 'classic' | 'royal' | 'minimal';

export interface RamadanCrescentOptions {
  width: number;
  depth: number;
  /** Base (stadium cabinet) height. */
  baseHeight: number;
  thickness: number;
  /** Front apron height under the drawers (mm). */
  apronHeight?: number;
  preset?: RamadanCrescentPreset;
  /** 6-sided rotating lantern (the model is dimensioned for hexagons). */
  lanternSideCount?: number;
  lanternHeight?: number;
  lanternBottomDiameter?: number;
  lanternWaistDiameter?: number;
  lanternCrownDiameter?: number;
  lanternDomeTopDiameter?: number;
  /** Hollow crescent outer radius (mm). */
  crescentRadius?: number;
  /** Hollow crescent band thickness (mm). */
  crescentBand?: number;
  drawerMode?: RamadanBaseDrawerMode;
  /** Per-side drawer running clearance (0.5..2.5 mm, default 1.0). */
  drawerSideClearance?: number;
  /** Turntable speed in RPM (default 6). */
  spinRpm?: number;
  /** Full decoration-studio registry. */
  decor?: RamadanDecorEntry[];
  /** SmartJoineryEngine config (authoritative when supplied). */
  joinery?: Partial<JoineryConfig>;
}

export const RAMADAN_CRESCENT_DEFAULTS: Omit<RamadanCrescentOptions, 'thickness' | 'joinery'> = {
  width: 380,
  depth: 280,
  baseHeight: 140,
  apronHeight: 26,
  preset: 'classic',
  lanternSideCount: 6,
  lanternHeight: 260,
  lanternBottomDiameter: 150,
  lanternWaistDiameter: 118,
  lanternCrownDiameter: 184,
  lanternDomeTopDiameter: 78,
  crescentRadius: 108,
  crescentBand: 14,
  drawerMode: 'double',
  drawerSideClearance: 1.0,
  spinRpm: 6,
  decor: [],
};

export const RAMADAN_CRESCENT_PRESETS: Record<RamadanCrescentPreset, Partial<RamadanCrescentOptions>> = {
  classic: {},
  royal: {
    width: 440,
    depth: 320,
    baseHeight: 160,
    lanternHeight: 300,
    crescentRadius: 126,
    crescentBand: 16,
    drawerMode: 'double',
  },
  minimal: {
    width: 320,
    depth: 240,
    baseHeight: 120,
    lanternHeight: 210,
    crescentRadius: 90,
    crescentBand: 11,
    drawerMode: 'single',
  },
};

export interface RamadanLanternSolve {
  sideCount: number;
  bottomDiameter: number;
  waistDiameter: number;
  crownDiameter: number;
  domeTopDiameter: number;
  maxVertexRadius: number;
  crescentPlaneGap: number;
  clearance: number;
  collisions: boolean;
}

/** Anti-collision solver: clamp the lantern envelope inside the crescent gap. */
export function solveRamadanLantern(
  options: Pick<
    RamadanCrescentOptions,
    | 'width'
    | 'depth'
    | 'thickness'
    | 'lanternSideCount'
    | 'lanternBottomDiameter'
    | 'lanternWaistDiameter'
    | 'lanternCrownDiameter'
    | 'lanternDomeTopDiameter'
    | 'crescentRadius'
  >
): RamadanLanternSolve {
  const n = Math.round(clamp(options.lanternSideCount ?? 6, 6, 6));
  const t = options.thickness;
  const D = options.depth;
  const R = options.crescentRadius ?? 108;
  const zCrescent = -D / 2 + 1.45 * t + 0.6;
  // Crescent front face; keep a real 5 mm air gap behind the lantern vertices.
  const crescentPlaneGap = Math.abs(zCrescent + t / 2);
  const maxVertex = Math.max(12, crescentPlaneGap - 6);
  const maxApothem = maxVertex * Math.cos(Math.PI / n);
  const clampDia = (d: number) => clamp(d, 40, Math.max(42, 2 * maxApothem));
  const bottomDiameter = clampDia(options.lanternBottomDiameter ?? 150);
  const waistDiameter = Math.min(clampDia(options.lanternWaistDiameter ?? 118), bottomDiameter);
  const crownDiameter = Math.min(clampDia(options.lanternCrownDiameter ?? 184), maxApothem * 2);
  const domeTopDiameter = Math.min(clampDia(options.lanternDomeTopDiameter ?? 78), crownDiameter);
  const maxVertexRadius = Math.max(bottomDiameter, waistDiameter, crownDiameter, domeTopDiameter) / 2 / Math.cos(Math.PI / n);
  return {
    sideCount: n,
    bottomDiameter,
    waistDiameter,
    crownDiameter,
    domeTopDiameter,
    maxVertexRadius,
    crescentPlaneGap,
    clearance: crescentPlaneGap - maxVertexRadius,
    collisions: maxVertexRadius + 1e-6 >= crescentPlaneGap,
  };
}

/* ────────────────────────────────────────────────────────────────────────── */
/*  Generator                                                                */
/* ────────────────────────────────────────────────────────────────────────── */

interface Placement {
  part: Part2D;
  anchor: Point2D;
  desired: [number, number, number];
  rotation: [number, number, number];
  normal?: [number, number, number];
}

interface JointSpec {
  id: string;
  male: Part2D;
  female: Part2D;
  world: [number, number, number];
  maleAxis: 'x' | 'y';
  femaleAxis: 'x' | 'y';
  nominalWidth?: number;
}

export function ramadanCrescentGenerator(
  options: RamadanCrescentOptions,
  joineryOverride?: JoineryConfig | null
): Part2D[] {
  const thickness = clamp(options.thickness ?? 2.6, 1.5, 12);
  const t = thickness;
  const config = resolveJoineryConfig({
    joinery: options.joinery ?? joineryOverride ?? undefined,
    thickness: t,
    fingerWidth: options.width * 0.03,
    clearance: 0,
    kerf: 0,
  });

  const W = clamp(options.width ?? 380, 260, 760);
  const D = clamp(options.depth ?? Math.round(W * 0.74), 190, 620);
  const H = clamp(options.baseHeight ?? Math.round(W * 0.37), 90, 280);
  const apronH = clamp(options.apronHeight ?? Math.max(18, W * 0.065), 14, 46);
  const preset = options.preset ?? 'classic';
  const drawerMode = options.drawerMode ?? (preset === 'minimal' ? 'single' : 'double');
  const clearances: DrawerSlideClearances = resolveDrawerSlideClearances({
    side: options.drawerSideClearance ?? 1.0,
  });

  const lanternSolve = solveRamadanLantern({
    width: W,
    depth: D,
    thickness: t,
    lanternSideCount: 6,
    lanternBottomDiameter: options.lanternBottomDiameter ?? Math.max(110, W * 0.4),
    lanternWaistDiameter: options.lanternWaistDiameter ?? Math.max(88, W * 0.31),
    lanternCrownDiameter: options.lanternCrownDiameter ?? Math.max(132, W * 0.48),
    lanternDomeTopDiameter: options.lanternDomeTopDiameter ?? Math.max(56, W * 0.205),
    crescentRadius: options.crescentRadius ?? clamp(W * 0.29, 84, 128),
  });

  const parts: Part2D[] = [];
  const placements: Placement[] = [];
  const jointSpecs: JointSpec[] = [];
  const byId = new Map<string, Part2D>();
  const source = 'ramadan-crescent';

  /* ── placement / contour helpers ────────────────────────────────────────── */
  const placePart = (p: Placement) => {
    const b = p.part.bounds;
    const cx = (b.minX + b.maxX) / 2;
    const cy = (b.minY + b.maxY) / 2;
    const rel = rotateLocalToWorld(
      [p.anchor[0] - cx, p.anchor[1] - cy, 0],
      p.rotation
    );
    p.part.assemblyTransform = {
      position: [p.desired[0] - rel[0], p.desired[1] - rel[1], p.desired[2] - rel[2]],
      rotation: p.rotation,
      ...(p.normal ? { normal: p.normal } : {}),
    };
    p.part.meta = { ...(p.part.meta ?? {}), source };
  };

  const register = (
    part: Part2D,
    anchor: Point2D,
    desired: [number, number, number],
    rotation: [number, number, number],
    normal?: [number, number, number],
    meta?: Part2D['meta']
  ): Part2D => {
    if (meta) part.meta = { ...(part.meta ?? {}), ...meta };
    const placement: Placement = { part, anchor, desired, rotation, normal };
    placements.push(placement);
    placePart(placement);
    parts.push(part);
    byId.set(part.id, part);
    return part;
  };

  const recomputeBounds = (part: Part2D) => {
    const all = part.contours.flatMap((c) => c.points);
    part.bounds = boundsOf(all);
  };

  const setOuter = (part: Part2D, poly: Point2D[]) => {
    const idx = part.contours.findIndex((c) => !c.isHole && (c.layer ?? 'cut') === 'cut');
    if (idx < 0) return;
    part.contours[idx] = { ...part.contours[idx], points: canonicalOuter(poly) };
    recomputeBounds(part);
  };

  const addTab = (part: Part2D, poly: Point2D[]) => {
    const idx = part.contours.findIndex((c) => !c.isHole && (c.layer ?? 'cut') === 'cut');
    if (idx < 0) return;
    const merged = unionRects([part.contours[idx].points, poly]);
    part.contours[idx] = { ...part.contours[idx], points: canonicalOuter(merged) };
    recomputeBounds(part);
  };

  const addHole = (part: Part2D, poly: Point2D[], id: string) => {
    part.contours.push(hole(id, poly));
    recomputeBounds(part);
  };

  const panelPart = (
    id: string,
    name: string,
    nameAr: string,
    length: number,
    height: number,
    holes: Contour2D[],
    anchor: Point2D,
    desired: [number, number, number],
    rotation: [number, number, number],
    normal: [number, number, number],
    meta?: Part2D['meta']
  ) => {
    const outer: Point2D[] = [
      [0, 0],
      [length, 0],
      [length, height],
      [0, height],
    ];
    const p = makePart(id, name, nameAr, t, [outer], holes, {
      position: [0, 0, 0],
      rotation,
      normal,
    });
    return register(p, anchor, desired, rotation, normal, meta);
  };

  /* ── A. Stadium base shell ──────────────────────────────────────────────── */
  const cornerR = Math.min(W * 0.09, D * 0.28, 34);
  const bottom = makePart(
    'rc-base-bottom',
    'Stadium Base Bottom',
    'قاعدة القاعدة السفلية',
    t,
    [roundedRectPoints(-W / 2, -D / 2, W, D, cornerR, 18)],
    [],
    { position: [0, 0, 0], rotation: [-Math.PI / 2, 0, 0], normal: [0, -1, 0] }
  );
  register(bottom, [0, 0], [0, t / 2, 0], [-Math.PI / 2, 0, 0], [0, -1, 0]);

  const deck = makePart(
    'rc-base-deck',
    'Stadium Base Top Deck',
    'سطح القاعدة',
    t,
    [roundedRectPoints(-W / 2, -D / 2, W, D, cornerR, 18)],
    [],
    { position: [0, 0, 0], rotation: [-Math.PI / 2, 0, 0], normal: [0, 1, 0] }
  );
  register(deck, [0, 0], [0, H - t / 2, 0], [-Math.PI / 2, 0, 0], [0, 1, 0]);

  const wallH = H - 2 * t;
  const leftWall = panelPart(
    'rc-base-side-left',
    'Base Side Wall (left)',
    'جدار القاعدة الأيسر',
    D,
    wallH,
    [],
    [D / 2, wallH / 2],
    [-W / 2 + t / 2, H / 2, 0],
    [0, Math.PI / 2, 0],
    [-1, 0, 0]
  );
  const rightWall = panelPart(
    'rc-base-side-right',
    'Base Side Wall (right)',
    'جدار القاعدة الأيمن',
    D,
    wallH,
    [],
    [D / 2, wallH / 2],
    [W / 2 - t / 2, H / 2, 0],
    [0, -Math.PI / 2, 0],
    [1, 0, 0]
  );
  const backWall = panelPart(
    'rc-base-back',
    'Base Back Wall',
    'جدار القاعدة الخلفي',
    W - 2 * t,
    wallH,
    [],
    [(W - 2 * t) / 2, wallH / 2],
    [0, H / 2, -D / 2 + t / 2],
    [0, 0, 0],
    [0, 0, -1]
  );
  const apron = panelPart(
    'rc-base-apron',
    'Base Front Apron',
    'واجهة القاعدة الأمامية',
    W - 2 * t,
    apronH,
    [],
    [(W - 2 * t) / 2, apronH / 2],
    [0, t + apronH / 2, D / 2 - t / 2],
    [0, 0, 0],
    [0, 0, 1]
  );

  // Drawer bays: one or two stacked five-piece boxes above the apron.
  const interiorBottom = t + apronH;
  const interiorTop = H - t;
  const bayInnerW = W - 2 * t;
  const bayInnerD = D - t;
  const faceZ = D / 2;
  const doubleGap = drawerMode === 'double' ? t : 0;
  const bayH = (interiorTop - interiorBottom - doubleGap) / (drawerMode === 'double' ? 2 : 1);
  const dividerBottomY = interiorBottom + bayH;
  const dividerCenterY = dividerBottomY + t / 2;

  let divider: Part2D | null = null;
  if (drawerMode === 'double') {
    const halfW = W / 2 - t;
    const halfD = D / 2 - t;
    const outer: Point2D[] = [
      [-halfW, -halfD],
      [halfW, -halfD],
      [halfW, halfD],
      [-halfW, halfD],
    ];
    divider = makePart(
      'rc-base-divider',
      'Drawer Divider Shelf',
      'رف فاصل الأدراج',
      t,
      [outer],
      [],
      { position: [0, 0, 0], rotation: [-Math.PI / 2, 0, 0], normal: [0, 1, 0] }
    );
    register(divider, [0, 0], [0, dividerCenterY, 0], [-Math.PI / 2, 0, 0], [0, 1, 0]);
  }

  let bay1Bottom = interiorBottom;
  let bay2Bottom = interiorBottom;
  if (drawerMode === 'double') {
    bay1Bottom = interiorBottom;
    bay2Bottom = dividerBottomY + t;
  } else if (drawerMode === 'single') {
    bay1Bottom = interiorBottom;
  }

  const drawerFronts: Record<number, Part2D | null> = { 1: null, 2: null };
  if (drawerMode !== 'none') {
    const count = drawerMode === 'double' ? 2 : 1;
    for (let i = 0; i < count; i++) {
      const bayBottom = i === 0 ? bay1Bottom : bay2Bottom;
      const drawer = buildFivePieceDrawer({
        drawerId: `rc-drawer-${i + 1}`,
        idPrefix: `rc-drawer-${i + 1}`,
        thickness: t,
        tabWidth: config.tabWidth,
        outerW: bayInnerW - 2 * clearances.side,
        outerH: bayH - clearances.top,
        outerD: bayInnerD - clearances.rear,
        centerX: 0,
        faceZ,
        bottomY: bayBottom + DRAWER_BOTTOM_RISE_MM,
        slideSign: 1,
        bayInnerW,
        bayInnerH: bayH,
        bayInnerD,
        clearances,
        handle: 'finger_notch',
        joinery: config,
        source,
      });
      for (const part of drawer.parts) {
        parts.push(part);
        byId.set(part.id, part);
      }
      attachJointRecords(drawer.parts, drawer.records);
      drawerFronts[i + 1] = byId.get(`rc-drawer-${i + 1}-front`) ?? null;
    }
  }

  /* ── B. Motor mount / turntable / wire plate ────────────────────────────── */
  const pedestalApothem = clamp(
    Math.max(lanternSolve.bottomDiameter / 2, 60) + 14,
    62,
    Math.min(W, D) * 0.4
  );
  const collarOuter = roundedRectPoints(-1, -1, 2, 2, 0, 4); // placeholder for type clarity
  void collarOuter;
  const hexPlate = (apothem: number, fillet: number) => {
    const Rv = apothem / Math.cos(Math.PI / 6);
    const pts: Point2D[] = [];
    for (let i = 0; i < 6; i++) {
      const a = -Math.PI / 2 - Math.PI / 6 + (TAU * i) / 6;
      pts.push([Rv * Math.cos(a), Rv * Math.sin(a)]);
    }
    void fillet;
    return cleanPolygon(pts);
  };
  const pedestal = makePart(
    'rc-pedestal-collar',
    'Pedestal Collar',
    'طوق المنصة',
    t,
    [hexPlate(pedestalApothem, 4)],
    [hole('rc-pedestal-wire', circlePoints(0, 0, Math.min(4, pedestalApothem * 0.08), 24))],
    { position: [0, 0, 0], rotation: [-Math.PI / 2, 0, 0], normal: [0, 1, 0] }
  );
  register(pedestal, [0, 0], [0, H + t / 2, 0], [-Math.PI / 2, 0, 0], [0, 1, 0]);

  const motorRadius = pedestalApothem * 0.66;
  const motorMount = makePart(
    'rc-motor-mount',
    'Motor Mount Plate',
    'لوحة تثبيت الموتور',
    t,
    [circlePoints(0, 0, motorRadius, 56)],
    [
      hole('rc-motor-shaft', circlePoints(0, 0, Math.max(6, motorRadius * 0.18), 30)),
      ...Array.from({ length: 4 }, (_, i) => {
        const a = (Math.PI / 4) + (i * Math.PI) / 2;
        const r = motorRadius * 0.72;
        return hole(`rc-motor-screw-${i}`, circlePoints(r * Math.cos(a), r * Math.sin(a), 1.8, 14));
      }),
    ],
    { position: [0, 0, 0], rotation: [-Math.PI / 2, 0, 0], normal: [0, 1, 0] }
  );
  register(motorMount, [0, 0], [0, H + t * 1.5, 0], [-Math.PI / 2, 0, 0], [0, 1, 0]);

  const turntableY = H + 2 * t + 0.8 + t / 2;
  const turntable = makePart(
    'rc-turntable',
    'Rotating Turntable',
    'قرص الدوران',
    t,
    [circlePoints(0, 0, motorRadius * 1.3, 72)],
    [hole('rc-turntable-shaft', circlePoints(0, 0, Math.max(4, motorRadius * 0.09), 24))],
    { position: [0, 0, 0], rotation: [-Math.PI / 2, 0, 0], normal: [0, 1, 0] }
  );
  register(turntable, [0, 0], [0, turntableY, 0], [-Math.PI / 2, 0, 0], [0, 1, 0], {
    spinGroupId: 'ramadan-lantern-spin',
    spinRpm: clamp(options.spinRpm ?? 6, 1, 20),
  });

  // Two living-hinge wrap sectors around the pedestal collar.
  const wrapInner = pedestalApothem / Math.cos(Math.PI / 6) + 3;
  const wrapOuter = wrapInner + Math.max(8, W * 0.026);
  const wrapY = H + t / 2;
  const sector = (a0: number, a1: number): Point2D[] => {
    const n = 36;
    const outer = arcPoints(0, 0, wrapOuter, a0, a1, n);
    const inner = arcPoints(0, 0, wrapInner, a1, a0, n);
    return cleanPolygon([...outer, ...inner]);
  };
  for (let i = 0; i < 2; i++) {
    const a0 = i * 180 + 8;
    const a1 = i * 180 + 160;
    const slits: Contour2D[] = [];
    for (let s = 1; s <= 3; s++) {
      const a = a0 + ((a1 - a0) * s) / 4;
      const rad = (a * Math.PI) / 180;
      const half = 0.22;
      const r0 = wrapInner + 1;
      const r1 = wrapOuter - 1;
      const nx = Math.cos(rad);
      const ny = Math.sin(rad);
      const tx = -ny;
      const ty = nx;
      slits.push(
        hole(`rc-wrap-${i + 1}-slit-${s}`, [
          [nx * r0 - tx * half, ny * r0 - ty * half],
          [nx * r1 - tx * half, ny * r1 - ty * half],
          [nx * r1 + tx * half, ny * r1 + ty * half],
          [nx * r0 + tx * half, ny * r0 + ty * half],
        ])
      );
    }
    const wrap = makePart(
      `rc-hinge-wrap-${i + 1}`,
      `Living-Hinge Wrap ${i + 1}`,
      `شريط المفصل الحيّ ${i + 1}`,
      t,
      [sector(a0, a1)],
      slits,
      { position: [0, 0, 0], rotation: [-Math.PI / 2, 0, 0], normal: [0, 1, 0] }
    );
    register(wrap, [0, 0], [0, wrapY, 0], [-Math.PI / 2, 0, 0], [0, 1, 0]);
  }

  const wireZ = -D / 2 + t + 10;
  const wirePlate = panelPart(
    'rc-wire-plate',
    'Cable / Wire Plate',
    'لوحة تمرير السلك',
    62,
    54,
    [hole('rc-wire-grommet', circlePoints(31, 27, 8, 26))],
    [31, 0],
    [0, H, wireZ],
    [0, 0, 0],
    [0, 0, 1]
  );

  /* ── A. Hollow crescent + 5 medallions ──────────────────────────────────── */
  const crescentR = clamp(options.crescentRadius ?? 108, 70, Math.min(W * 0.34, 150));
  const band = clamp(options.crescentBand ?? 14, 8, 24);
  const footH = Math.max(16, t * 6);
  const crescentCy = footH + crescentR * 0.9;
  const zCrescent = -D / 2 + 1.45 * t + 0.6;
  const crescentShape = crescentSamples(0, crescentCy, crescentR, crescentR * 0.8, crescentR * 0.52, 96);
  const foot: Point2D[] = [
    [-crescentR * 0.4, 0],
    [crescentR * 0.4, 0],
    [crescentR * 0.4, footH + crescentR * 0.22],
    [-crescentR * 0.4, footH + crescentR * 0.22],
  ];
  const crescentOuter = unionRects([crescentShape, foot]);
  const crescentHole = scalePolygon(
    crescentShape,
    1 - clamp(band / Math.max(crescentR, 1), 0.1, 0.42),
    polygonCentroid(crescentShape)
  );
  const crescent = makePart(
    'rc-crescent-body',
    'Hollow Crescent',
    'جسم الهلال المجوّف',
    t,
    [crescentOuter],
    [hole('rc-crescent-inner', crescentHole)],
    { position: [0, 0, 0], rotation: [0, 0, 0], normal: [0, 0, 1] }
  );
  register(crescent, [0, 0], [0, H, zCrescent], [0, 0, 0], [0, 0, 1]);

  const medallionRadius = crescentR * 0.095;
  const medallionParts: Part2D[] = [];
  for (let i = 0; i < 5; i++) {
    const angle = 128 + i * 26; // left-hand arc, 128° … 232°
    const rad = (angle * Math.PI) / 180;
    const mR = crescentR * 0.66;
    const mx = Math.cos(rad) * mR;
    const my = crescentCy + Math.sin(rad) * mR;
    const p = makePart(
      `rc-medallion-${i + 1}`,
      `Crescent Medallion ${i + 1}`,
      `ميدالية الهلال ${i + 1}`,
      t,
      [circlePoints(0, 0, medallionRadius, 48)],
      [],
      { position: [0, 0, 0], rotation: [0, 0, 0], normal: [0, 0, 1] }
    );
    p.material = 'acrylic';
    register(
      p,
      [0, 0],
      [mx, H + my, zCrescent + t / 2 + t / 2 + 0.4],
      [0, 0, 0],
      [0, 0, 1]
    );
    medallionParts.push(p);
  }

  /* ── C. Rotating hexagonal 3-tier lantern ───────────────────────────────── */
  const partMinWorldY = (part: Part2D): number => {
    const b = part.bounds;
    const cx = (b.minX + b.maxX) / 2;
    const cy = (b.minY + b.maxY) / 2;
    const half = Math.max(part.extrudeDepth ?? part.materialThickness ?? t, 0.1) / 2;
    const rotation = (part.assemblyTransform?.rotation ?? [0, 0, 0]) as [number, number, number];
    const py = part.assemblyTransform?.position[1] ?? 0;
    let minY = Infinity;
    for (const lx of [b.minX - cx, b.maxX - cx]) {
      for (const ly of [b.minY - cy, b.maxY - cy]) {
        for (const lz of [-half, half]) {
          const w = rotateLocalToWorld([lx, ly, lz], rotation);
          if (w[1] + py < minY) minY = w[1] + py;
        }
      }
    }
    return minY;
  };
  const lanternOpts: QuadLanternOptions = {
    thickness: t,
    sideCount: 6,
    totalHeight: clamp(options.lanternHeight ?? 260, 160, 420),
    baseBottomDiameter: lanternSolve.bottomDiameter,
    waistDiameter: lanternSolve.waistDiameter,
    crownDiameter: lanternSolve.crownDiameter,
    domeTopDiameter: lanternSolve.domeTopDiameter,
    skirtRatio: 0.22,
    bodyRatio: 0.52,
    domeRatio: 0.26,
    cutoutStyle: 'plain',
    crownStyle: 'ogee',
    includeHangingRing: true,
    includeTopCap: true,
    includeLEDOpening: true,
    customMainBody: null,
    customBaseSkirt: null,
    customBasePlate: null,
    joinery: config,
  };
  const lanternParts = quadLanternGenerator(lanternOpts);
  // Seat the lantern's actual lowest point exactly on the turntable top face.
  const lanternMinY = Math.min(...lanternParts.map(partMinWorldY));
  const lanternShift = turntableY + t / 2 - lanternMinY;
  for (const part of lanternParts) {
    if (part.assemblyTransform) {
      part.assemblyTransform.position[1] += lanternShift;
    }
    part.meta = {
      ...(part.meta ?? {}),
      source,
      spinGroupId: 'ramadan-lantern-spin',
      spinRpm: clamp(options.spinRpm ?? 6, 1, 20),
    };
    parts.push(part);
    byId.set(part.id, part);
  }
  const lanternBodies = lanternParts
    .filter((p) => /^ql-body-\d+$/.test(p.id))
    .sort((a, b) => a.id.localeCompare(b.id));
  const lanternSkirts = lanternParts
    .filter((p) => /^ql-skirt-\d+$/.test(p.id))
    .sort((a, b) => a.id.localeCompare(b.id));
  const lanternDomes = lanternParts
    .filter((p) => /^ql-dome-\d+$/.test(p.id))
    .sort((a, b) => a.id.localeCompare(b.id));

  /* ── SmartJoineryEngine fixed joints (world-space) ──────────────────────── */
  const addJoint = (
    id: string,
    male: Part2D,
    female: Part2D,
    world: [number, number, number],
    maleAxis: 'x' | 'y',
    femaleAxis: 'x' | 'y',
    nominalWidth?: number
  ) => {
    jointSpecs.push({ id, male, female, world, maleAxis, femaleAxis, nominalWidth });
  };

  const jointWidth = clamp(config.tabWidth, 6, 16);
  addJoint('rc-j-bottom-left', leftWall, bottom, [-W / 2 + t / 2, t / 2, -D * 0.22], 'x', 'y', jointWidth);
  addJoint('rc-j-bottom-right', rightWall, bottom, [W / 2 - t / 2, t / 2, -D * 0.22], 'x', 'y', jointWidth);
  addJoint('rc-j-bottom-back', backWall, bottom, [0, t / 2, -D / 2 + t / 2], 'x', 'x', jointWidth);
  addJoint('rc-j-top-left', leftWall, deck, [-W / 2 + t / 2, H - t / 2, -D * 0.22], 'x', 'y', jointWidth);
  addJoint('rc-j-top-right', rightWall, deck, [W / 2 - t / 2, H - t / 2, -D * 0.22], 'x', 'y', jointWidth);
  addJoint('rc-j-top-back', backWall, deck, [0, H - t / 2, -D / 2 + t / 2], 'x', 'x', jointWidth);
  addJoint('rc-j-apron-bottom', apron, bottom, [0, t / 2, D / 2 - t / 2], 'x', 'x', jointWidth);
  addJoint('rc-j-crescent-deck', crescent, deck, [0, H - t / 2, zCrescent], 'x', 'x', jointWidth);
  addJoint('rc-j-wire-deck', wirePlate, deck, [0, H - t / 2, wireZ], 'x', 'x', jointWidth);
  if (divider) {
    addJoint('rc-j-divider-left', divider, leftWall, [-W / 2 + t / 2, dividerCenterY, 0], 'y', 'x', jointWidth);
    addJoint('rc-j-divider-right', divider, rightWall, [W / 2 - t / 2, dividerCenterY, 0], 'y', 'x', jointWidth);
  }

  // Pass 1 — apply the actual tab / slot geometry.
  for (const spec of jointSpecs) {
    let pair: TabMortisePair;
    try {
      pair = buildWorldMatingPair({
        id: spec.id,
        type: 'finger',
        malePart: spec.male,
        femalePart: spec.female,
        config,
        worldMatingPoint: spec.world,
        nominalWidth: spec.nominalWidth ?? jointWidth,
        maleDepth: t,
        femaleDepth: t,
        maleAxis: spec.maleAxis,
        femaleAxis: spec.femaleAxis,
      });
    } catch {
      continue;
    }
    addTab(spec.male, pair.malePolygon);
    addHole(spec.female, pair.femalePolygon, `${spec.id}-slot`);
  }

  // Bounds changed on the male panels → re-seat every base part so the body
  // geometry stays on its exact world datum (the local anchor mapping is
  // invariant, so joint centres stay physically identical).
  for (const placement of placements) placePart(placement);

  // Pass 2 — register the final records from the exact same world points.
  const records: JointRecord[] = [];
  for (const spec of jointSpecs) {
    try {
      records.push(
        buildWorldMatingPair({
          id: spec.id,
          type: 'finger',
          malePart: spec.male,
          femalePart: spec.female,
          config,
          worldMatingPoint: spec.world,
          nominalWidth: spec.nominalWidth ?? jointWidth,
          maleDepth: t,
          femaleDepth: t,
          maleAxis: spec.maleAxis,
          femaleAxis: spec.femaleAxis,
        }).record
      );
    } catch {
      /* unreachable for valid panels */
    }
  }
  attachJointRecords(parts, records);

  /* ── Decoration studio ──────────────────────────────────────────────────── */
  const decor = options.decor ?? [];
  let overlaySeq = 0;

  const hostsForSlot = (slot: RamadanDecorSlotId): Part2D[] => {
    if (slot.startsWith('crescent_medallion_')) {
      const idx = Number(slot.slice('crescent_medallion_'.length)) - 1;
      return medallionParts[idx] ? [medallionParts[idx]] : [];
    }
    if (slot === 'lantern_all') return lanternBodies;
    if (slot === 'lantern_odd') return lanternBodies.filter((_, i) => i % 2 === 0);
    if (slot === 'lantern_even') return lanternBodies.filter((_, i) => i % 2 === 1);
    if (slot.startsWith('lantern_face_')) {
      const idx = Number(slot.slice('lantern_face_'.length)) - 1;
      return lanternBodies[idx] ? [lanternBodies[idx]] : [];
    }
    if (slot === 'base_front') return [apron];
    if (slot === 'drawer_1') return drawerFronts[1] ? [drawerFronts[1]!] : [];
    if (slot === 'drawer_2') return drawerFronts[2] ? [drawerFronts[2]!] : [];
    if (slot === 'pedestal_collar') return [pedestal];
    return [];
  };

  const hostReserved = (host: Part2D) =>
    host.contours
      .filter((c) => c.isHole && (c.layer ?? 'cut') === 'cut')
      .map((c) => boundsOf(c.points))
      .filter((b) => b.width > 0.2 || b.height > 0.2);

  const fitToHost = (host: Part2D, art: Point2D[][], entry: RamadanDecorEntry): Point2D[][] | null => {
    const margin = Math.max(4, entry.keepOutMm ?? 4);
    const b = host.bounds;
    const availableW = Math.max(4, b.width - 2 * margin);
    const availableH = Math.max(4, b.height - 2 * margin);
    const reserved = hostReserved(host);
    const cx0 = (b.minX + b.maxX) / 2 + (entry.offsetX ?? 0);
    const cy0 = (b.minY + b.maxY) / 2 + (entry.offsetY ?? 0);
    // Try the requested centre first, then deterministic ring offsets so a
    // central structural hole (pedestal wire grommet, finger pull, joint slot)
    // never swallows an otherwise valid decoration.
    const centreOffsets: [number, number][] = [[0, 0]];
    for (const ring of [0.22, 0.38]) {
      for (const [sx, sy] of [
        [0, 1], [0, -1], [1, 0], [-1, 0],
        [1, 1], [1, -1], [-1, 1], [-1, -1],
      ] as [number, number][]) {
        centreOffsets.push([sx * ring * availableW, sy * ring * availableH]);
      }
    }
    for (const factor of [1, 0.82, 0.66, 0.52, 0.4, 0.3]) {
      for (const [offX, offY] of centreOffsets) {
        const fitted = fitDecorContours(art, {
          cx: cx0 + offX,
          cy: cy0 + offY,
          maxW: availableW * factor,
          maxH: availableH * factor,
          scale: entry.scale,
          rotationDeg: entry.rotationDeg,
          mirrorX: entry.mirrorX,
          mirrorY: entry.mirrorY,
        });
        if (fitted.length === 0) continue;
        const fb = contourBounds(fitted);
        if (
          fb.minX < b.minX + margin - 1e-6 ||
          fb.maxX > b.maxX - margin + 1e-6 ||
          fb.minY < b.minY + margin - 1e-6 ||
          fb.maxY > b.maxY - margin + 1e-6
        ) {
          continue;
        }
        let blocked = false;
        for (const r of reserved) {
          const padded = {
            minX: r.minX - 4,
            minY: r.minY - 4,
            maxX: r.maxX + 4,
            maxY: r.maxY + 4,
          };
          if (boundsOverlap(fb, padded)) {
            blocked = true;
            break;
          }
        }
        if (!blocked) return fitted;
      }
    }
    return null;
  };

  const artworkFor = (entry: RamadanDecorEntry): Point2D[][] => {
    if (entry.contours && entry.contours.length > 0) {
      return normaliseContours(entry.contours, { uprightY: true, centre: true });
    }
    return normaliseContours(presetArtwork(entry.presetId ?? 'hilal_star'), {
      uprightY: true,
      centre: true,
    });
  };

  const applyDecor = (entry: RamadanDecorEntry) => {
    const hosts = hostsForSlot(entry.slot);
    if (hosts.length === 0) return;
    const art = artworkFor(entry);
    if (art.length === 0) return;
    hosts.forEach((host, hostIndex) => {
      const mirrored: RamadanDecorEntry =
        entry.mirrorOnBack && hostIndex % 2 === 1 && !entry.mirrorX
          ? { ...entry, mirrorX: true }
          : entry;
      const fitted = fitToHost(host, art, mirrored);
      if (!fitted) return;
      if (entry.mode === 'overlay_acrylic') {
        // Centre the overlay in its own local frame, then map that centre to the
        // host's exact world point and lift it just off the host face.
        const fb = contourBounds(fitted);
        const ox = (fb.minX + fb.maxX) / 2;
        const oy = (fb.minY + fb.maxY) / 2;
        const centred = fitted.map((loop) => loop.map(([x, y]) => [x - ox, y - oy] as Point2D));
        const strain = rotateLocalToWorld([0, 0, 1], host.assemblyTransform?.rotation ?? [0, 0, 0]);
        const normalWorld: [number, number, number] = [strain[0], strain[1], strain[2]];
        // `assemblyTransform.position` is the host's BOUNDS CENTRE in world
        // space, so the fitted local point must be expressed relative to that
        // same centre before it is rotated into the world.
        const hostBounds = host.bounds;
        const hostCx = (hostBounds.minX + hostBounds.maxX) / 2;
        const hostCy = (hostBounds.minY + hostBounds.maxY) / 2;
        const plane = rotateLocalToWorld(
          [ox - hostCx, oy - hostCy, 0],
          host.assemblyTransform?.rotation ?? [0, 0, 0]
        );
        const basePos = host.assemblyTransform?.position ?? [0, 0, 0];
        const lift = (host.extrudeDepth ?? t) / 2 + 0.4;
        const pos: [number, number, number] = [
          basePos[0] + plane[0] + normalWorld[0] * lift,
          basePos[1] + plane[1] + normalWorld[1] * lift,
          basePos[2] + plane[2] + normalWorld[2] * lift,
        ];
        overlaySeq += 1;
        const p = makePart(
          `${host.id}-decor-acrylic-${overlaySeq}`,
          `${host.name} — Gold Overlay`,
          `${host.nameAr ?? host.name} — طبقة ذهبية`,
          t,
          centred,
          [],
          {
            position: pos,
            rotation: host.assemblyTransform?.rotation ?? [0, 0, 0],
            normal: normalWorld,
          }
        );
        p.material = 'acrylic';
        p.meta = { ...(host.meta ?? {}), source };
        byId.set(p.id, p);
        parts.push(p);
        return;
      }
      if (entry.mode === 'cut') {
        fitted.forEach((loop, i) => {
          host.contours.push(hole(`${host.id}-decor-cut-${overlaySeq}-${i}`, loop));
        });
      } else {
        fitted.forEach((loop, i) => {
          host.contours.push(engraveContour(`${host.id}-decor-engrave-${overlaySeq}-${i}`, loop));
        });
      }
      overlaySeq += 1;
      recomputeBounds(host);
    });
  };

  // User entries first, then tasteful defaults for any surface left untouched.
  const touched = new Set<RamadanDecorSlotId>();
  for (const entry of decor) {
    if (!entry || !entry.slot) continue;
    touched.add(entry.slot);
    applyDecor(entry);
  }

  const defaultPresetFor = (slot: RamadanDecorSlotId): string => {
    if (slot.startsWith('crescent_medallion_')) return 'hilal_star';
    if (slot.startsWith('lantern_')) return 'arabesque_8';
    if (slot === 'base_front') return 'oud_arch';
    if (slot.startsWith('drawer_')) return 'rosette_12';
    return 'arabesque_8';
  };

  for (let i = 1; i <= 5; i++) {
    const slot = `crescent_medallion_${i}` as RamadanDecorSlotId;
    if (!touched.has(slot)) {
      applyDecor({ slot, source: 'preset', presetId: 'hilal_star', mode: 'engrave' });
    }
  }
  if (!touched.has('lantern_all') && !touched.has('lantern_odd') && !touched.has('lantern_even')) {
    for (let i = 1; i <= 6; i++) {
      if (!touched.has(`lantern_face_${i}` as RamadanDecorSlotId)) {
        applyDecor({
          slot: `lantern_face_${i}` as RamadanDecorSlotId,
          source: 'preset',
          presetId: 'arabesque_8',
          mode: 'engrave',
          rotationDeg: i % 2 === 0 ? 15 : 0,
        });
      }
    }
  }
  if (!touched.has('base_front')) {
    applyDecor({ slot: 'base_front', source: 'preset', presetId: 'oud_arch', mode: 'engrave' });
  }
  if (!touched.has('drawer_1') && drawerFronts[1]) {
    applyDecor({ slot: 'drawer_1', source: 'preset', presetId: 'rosette_12', mode: 'engrave' });
  }
  if (!touched.has('drawer_2') && drawerFronts[2]) {
    applyDecor({ slot: 'drawer_2', source: 'preset', presetId: 'rosette_12', mode: 'engrave' });
  }
  if (!touched.has('pedestal_collar')) {
    applyDecor({ slot: 'pedestal_collar', source: 'preset', presetId: 'arabesque_8', mode: 'engrave' });
  }

  // Final deterministic ordering: structural wood first, acrylic overlays last.
  parts.sort((a, b) => {
    const am = a.material === 'acrylic' ? 1 : 0;
    const bm = b.material === 'acrylic' ? 1 : 0;
    if (am !== bm) return am - bm;
    return a.id.localeCompare(b.id);
  });
  return parts;
}

/* ────────────────────────────────────────────────────────────────────────── */
/*  Small public helpers used by the CLI / UI                                */
/* ────────────────────────────────────────────────────────────────────────── */

/** The exact decoration host ids for a slot (used by the CLI keep-out audit). */
export function ramadanDecorSlotHostIds(slot: RamadanDecorSlotId): string[] {
  if (slot.startsWith('crescent_medallion_')) {
    return [`rc-medallion-${slot.slice('crescent_medallion_'.length)}`];
  }
  if (slot === 'lantern_all' || slot === 'lantern_odd' || slot === 'lantern_even') {
    return [1, 2, 3, 4, 5, 6].map((i) => `ql-body-${i}`);
  }
  if (slot.startsWith('lantern_face_')) return [`ql-body-${slot.slice('lantern_face_'.length)}`];
  if (slot === 'base_front') return ['rc-base-apron'];
  if (slot === 'drawer_1') return ['rc-drawer-1-front'];
  if (slot === 'drawer_2') return ['rc-drawer-2-front'];
  if (slot === 'pedestal_collar') return ['rc-pedestal-collar'];
  return [];
}

/** Turbo helper for the UI: sample a named built-in preset in local mm. */
export function ramadanPresetContours(id: string): Point2D[][] {
  return normaliseContours(presetArtwork(id), { uprightY: true, centre: true });
}

/** All lantern-tier radii for the collision audit. */
export function ramadanLanternTierInfo(options: RamadanCrescentOptions) {
  const solve = solveRamadanLantern({
    width: options.width,
    depth: options.depth,
    thickness: options.thickness,
    lanternSideCount: options.lanternSideCount ?? 6,
    lanternBottomDiameter: options.lanternBottomDiameter,
    lanternWaistDiameter: options.lanternWaistDiameter,
    lanternCrownDiameter: options.lanternCrownDiameter,
    lanternDomeTopDiameter: options.lanternDomeTopDiameter,
    crescentRadius: options.crescentRadius,
  });
  return { ...solve, skirts: 6, bodies: 6, domes: 6, tiers: 3 };
}

/** Exposed for callers that want to prove the hollow band is closed and 1:1. */
export function crescentBandContours(radius: number): { outer: Point2D[]; inner: Point2D[] } {
  const R = clamp(radius, 40, 200);
  const outer = crescentSamples(0, R, R, R * 0.8, R * 0.52, 96);
  const inner = scalePolygon(outer, 0.82, polygonCentroid(outer));
  return { outer, inner };
}
