/**
 * HouseGiftBox — native parametric «مولد بوكس وأباجورة البيت الخشبي» generator.
 *
 * A complete commercial cottage family built strictly on the studio's verified
 * engines:
 *
 *   • SmartJoineryEngine (`../joinery-engine`) — EVERY fixed wood-to-wood
 *     interface (wall bottom tabs through the flanged base, the four corner
 *     seams, gable tabs through the roof slopes, the sloped ridge comb and the
 *     front latch bracket) is a real tab ↔ mortise pair with the workshop's
 *     strict 1:1 zero-kerf / zero-clearance contract (thickness 2.6 mm default,
 *     parametric 2.0–6.0 mm). Every pair is registered in 3D world space with
 *     `buildWorldMatingPair` so the CLI gate proves 0 orphan records and
 *     ≤ 0.001 mm alignment error on all orthogonal seams.
 *   • `buildAngledAndSlopedJoints` — the two roof slopes meet at the ridge at
 *     the real dihedral angle, so the ridge comb slot depth is the exact
 *     oblique projection `t / cos θ` and the front latch bracket enters the
 *     sloped roof through the true `t / cos θ` slot.
 *   • multi-svg-decor + text-vectorizer — raised 3-D roof scripts, backlit
 *     stencil quotes with automatic stencil bridges (so counters such as the
 *     middle of O/A/R can never drop out), intertwined hearts and uploaded
 *     SVG ornaments.
 *   • SvgExportEngine — MDF cut pieces (`LAYER_CUT_MDF`), the contrasting
 *     white 3-D acrylic overlays (`LAYER_CUT_ACRYLIC`) and every engrave
 *     (`LAYER_ENGRAVE`) are separate, clean, exactly 1:1 mm layers.
 *
 * Two commercial presets live in this one file:
 *   1. `hinged_gift_house`      — «بوكس هدايا البيت بسقف مفصلي وقفل»
 *   2. `illuminated_photo_house`— «أباجورة البيت المضيئة بصورة على السقف»
 *
 * Motion metadata (consumed by `src/engine-3d/viewer-3d.tsx`):
 *   - `hingeGroupId: 'house-roof-lid'` rotates the whole assembled gable lid
 *     (both slopes, roof overlays, gable ends for preset 1, photo bezel and
 *     front latch bracket) about the exact rear eave axis.
 *   - `hingeGroupId: 'house-latch'` with `hingeParentGroupId: 'house-roof-lid'`
 *     is the swinging hasp bar: it opens 0 → 90° before the lid lifts.
 *   - `meta.ledGlow` marks the backlit walls / photo pane so the 3-D viewer can
 *     draw its warm amber diffuser panes. That geometry is preview-only and is
 *     NEVER part of the exported 2-D cut layout.
 */

import type { Contour2D, JointRecord, Part2D, Point2D } from '../types';
import {
  attachJointRecords,
  buildAngledAndSlopedJoints,
  buildWorldMatingPair,
  canonicalHoleWinding,
  clamp,
  normalizeJoineryConfig,
  partLocalToWorld,
  partWorldToLocal,
  planEdgeIntervals,
  rotateLocalToWorld,
  sanitizePolygon,
  type JoineryConfig,
  type JointType,
  type TabMortisePair,
} from '../joinery-engine';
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
import { seamCuts } from '../joint-export-core';
import { buildGlyphContours } from './collage-frame';
import { vectorizeText } from '../text-vectorizer';
import { difference, union, FillRule, type Path64 } from 'clipper2-ts';

/* ────────────────────────────────────────────────────────────────────────── */
/*  Public contract                                                          */
/* ────────────────────────────────────────────────────────────────────────── */

export type HouseGiftBoxPresetId = 'hinged_gift_house' | 'illuminated_photo_house';
export type HouseRoofTextMode = 'both' | 'front' | 'none';
export type HousePhotoRoofSide = 'front' | 'both' | 'none';
export type HouseLampMountMode = 'tealight_38mm' | 'socket_28mm' | 'usb_strip' | 'none';
export type HouseEaveStyle = 'scalloped' | 'straight';
export type HouseRoofAccess = 'hinged_full' | 'hinged_single_slope' | 'lift_off';
export type HouseAtticWindowShape = 'round' | 'arch' | 'heart' | 'none';
export type HouseFinishScheme = 'rose_white' | 'black_white' | 'natural_walnut';
export type HouseDecorSlot = 'front_gable' | 'roof_front' | 'roof_back' | 'door_panel';

export interface HouseDecorEntry {
  slot: HouseDecorSlot;
  source: 'preset' | 'custom_svg';
  presetId?: string;
  /** Parsed SVG / traced raster contours (source units, upright). */
  contours?: Point2D[][];
  mode: 'cut' | 'engrave' | 'overlay_acrylic';
  scale?: number;
  rotationDeg?: number;
  offsetX?: number;
  offsetY?: number;
  mirrorX?: boolean;
  mirrorY?: boolean;
  fileName?: string;
}

export interface HouseGiftBoxOptions {
  /** Commercial preset (default `hinged_gift_house`). */
  preset?: HouseGiftBoxPresetId;
  /** Material thickness, mm (studio default 2.6, parametric 2.0–6.0). */
  thickness?: number;
  width?: number;
  depth?: number;
  wallHeight?: number;
  /** Gable roof pitch in degrees (25–52). */
  roofPitchDeg?: number;
  baseOverhang?: number;
  eaveOverhang?: number;
  /** Window storeys on the long walls (1 or 2). */
  windowRows?: 1 | 2;
  atticWindowShape?: HouseAtticWindowShape;
  includeWindowFrames?: boolean;
  includeFrontLatch?: boolean;
  includeIntertwinedHearts?: boolean;
  roofTextMode?: HouseRoofTextMode;
  roofText?: string;
  facadeText?: string;
  coupleNames?: string;
  roofPhotoSide?: HousePhotoRoofSide;
  eaveStyle?: HouseEaveStyle;
  roofAccess?: HouseRoofAccess;
  lampMountMode?: HouseLampMountMode;
  includeCordNotch?: boolean;
  /** PREVIEW ONLY — never changes exported geometry. */
  showLedPreview?: boolean;
  /** PREVIEW ONLY — the 3-D finish preset. */
  finishScheme?: HouseFinishScheme;
  decor?: HouseDecorEntry[];
  joinery?: Partial<JoineryConfig>;
}

export type HouseGiftBoxUiState = Omit<HouseGiftBoxOptions, 'thickness' | 'joinery'>;

/** One runway preset with its commercial bilingual label. */
export interface HouseGiftBoxPreset {
  id: HouseGiftBoxPresetId;
  ar: string;
  en: string;
  descAr: string;
  descEn: string;
}

export const HOUSE_GIFT_BOX_PRESETS: readonly HouseGiftBoxPreset[] = Object.freeze([
  {
    id: 'hinged_gift_house',
    ar: 'بوكس هدايا البيت بسقف مفصلي وقفل',
    en: 'Hinged-Roof Gift House',
    descAr:
      'بيت خشبي بسقف جملوني مفصلي يفتح ٩٥°، قفل أمامي خشبي متأرجح، قاعدة مدرجة بألسنة عبرية، نوافذ رباعية أو اثنتي عشرة ضلفة وإطارات أكريليك بارزة.',
    descEn:
      'Cottage gift box with a rear-hinged gable roof (0–95°), a swinging wooden hasp latch, a flanged through-mortise base, 4-pane windows and protruding acrylic frames.',
  },
  {
    id: 'illuminated_photo_house',
    ar: 'أباجورة البيت المضيئة بصورة',
    en: 'Illuminated Photo Cottage Lamp',
    descAr:
      'أباجورة كوخ مضيئة: سقف مموّج بفتحة صورة على أحد الوجهين مع برواز تثبيت داخلي، شبابيك مفرّغة بإطارات أكريليك بيضاء وحلقة شمعة LED في القاعدة.',
    descEn:
      'Backlit cottage lamp: scalloped roof with a glazed photo window plus an inner retention bezel, stencil-safe facade quote, acrylic window frames and an interior LED mount.',
  },
]);

/** Canonical preset dimensions — reproduced by the UI when the model changes. */
export const HOUSE_GIFT_BOX_PRESET_DEFAULTS: Record<
  HouseGiftBoxPresetId,
  Required<
    Pick<
      HouseGiftBoxOptions,
      | 'width'
      | 'depth'
      | 'wallHeight'
      | 'roofPitchDeg'
      | 'baseOverhang'
      | 'eaveOverhang'
      | 'windowRows'
      | 'atticWindowShape'
      | 'includeWindowFrames'
      | 'includeFrontLatch'
      | 'includeIntertwinedHearts'
      | 'roofTextMode'
      | 'roofText'
      | 'facadeText'
      | 'roofPhotoSide'
      | 'eaveStyle'
      | 'roofAccess'
      | 'lampMountMode'
      | 'includeCordNotch'
      | 'showLedPreview'
      | 'finishScheme'
    >
  >
> = {
  hinged_gift_house: {
    width: 240,
    depth: 200,
    wallHeight: 145,
    roofPitchDeg: 38,
    baseOverhang: 10,
    eaveOverhang: 10,
    windowRows: 2,
    atticWindowShape: 'round',
    includeWindowFrames: true,
    includeFrontLatch: true,
    includeIntertwinedHearts: true,
    roofTextMode: 'both',
    roofText: "Happy Valentine's Day",
    facadeText: 'LOVE NEVER FAILS',
    roofPhotoSide: 'none',
    eaveStyle: 'straight',
    roofAccess: 'hinged_full',
    lampMountMode: 'none',
    includeCordNotch: false,
    showLedPreview: false,
    finishScheme: 'natural_walnut',
  },
  illuminated_photo_house: {
    width: 180,
    depth: 160,
    wallHeight: 115,
    roofPitchDeg: 42,
    baseOverhang: 14,
    eaveOverhang: 16,
    windowRows: 2,
    atticWindowShape: 'arch',
    includeWindowFrames: true,
    includeFrontLatch: false,
    includeIntertwinedHearts: true,
    roofTextMode: 'none',
    roofText: 'بيتنا الحلو',
    facadeText: 'LOVE NEVER FAILS',
    roofPhotoSide: 'front',
    eaveStyle: 'scalloped',
    roofAccess: 'hinged_full',
    lampMountMode: 'tealight_38mm',
    includeCordNotch: true,
    showLedPreview: true,
    finishScheme: 'rose_white',
  },
};

export const HOUSE_GIFT_BOX_DEFAULTS: HouseGiftBoxUiState = {
  preset: 'hinged_gift_house',
  ...HOUSE_GIFT_BOX_PRESET_DEFAULTS.hinged_gift_house,
  coupleNames: '',
  decor: [],
};

/** Resolve every option against the preset defaults (pure, exported for tests). */
export function resolveHouseGiftBoxOptions(options: HouseGiftBoxOptions = {}) {
  const preset: HouseGiftBoxPresetId =
    options.preset === 'illuminated_photo_house' ? 'illuminated_photo_house' : 'hinged_gift_house';
  const p = HOUSE_GIFT_BOX_PRESET_DEFAULTS[preset];
  const num = (v: number | undefined, fallback: number, lo: number, hi: number) =>
    clamp(Number.isFinite(v as number) ? (v as number) : fallback, lo, hi);
  const thickness = num(options.thickness, 2.6, 2.0, 6.0);
  const width = num(options.width, p.width, 120, 360);
  const depth = num(options.depth, p.depth, 100, 320);
  const wallHeight = num(options.wallHeight, p.wallHeight, 70, 240);
  const roofPitchDeg = num(options.roofPitchDeg, p.roofPitchDeg, 25, 52);
  const baseOverhang = num(options.baseOverhang, p.baseOverhang, 0, 30);
  const eaveOverhang = num(options.eaveOverhang, p.eaveOverhang, 0, 35);
  const resolved = {
    preset,
    thickness,
    width,
    depth,
    wallHeight,
    roofPitchDeg,
    baseOverhang,
    eaveOverhang,
    windowRows: (options.windowRows === 1 ? 1 : 2) as 1 | 2,
    atticWindowShape: (options.atticWindowShape ?? p.atticWindowShape) as HouseAtticWindowShape,
    includeWindowFrames: options.includeWindowFrames ?? p.includeWindowFrames,
    includeFrontLatch: options.includeFrontLatch ?? p.includeFrontLatch,
    includeIntertwinedHearts: options.includeIntertwinedHearts ?? p.includeIntertwinedHearts,
    roofTextMode: (options.roofTextMode ?? p.roofTextMode) as HouseRoofTextMode,
    roofText: (options.roofText ?? p.roofText ?? '').toString(),
    facadeText: (options.facadeText ?? p.facadeText ?? '').toString(),
    coupleNames: (options.coupleNames ?? '').toString(),
    roofPhotoSide: (options.roofPhotoSide ?? p.roofPhotoSide) as HousePhotoRoofSide,
    eaveStyle: (options.eaveStyle ?? p.eaveStyle) as HouseEaveStyle,
    roofAccess: (options.roofAccess ?? p.roofAccess) as HouseRoofAccess,
    lampMountMode: (options.lampMountMode ?? p.lampMountMode) as HouseLampMountMode,
    includeCordNotch: options.includeCordNotch ?? p.includeCordNotch,
    showLedPreview: options.showLedPreview ?? p.showLedPreview,
    finishScheme: (options.finishScheme ?? p.finishScheme) as HouseFinishScheme,
    decor: options.decor ?? [],
  };
  return resolved;
}

export type HouseGiftBoxResolved = ReturnType<typeof resolveHouseGiftBoxOptions>;

/* ────────────────────────────────────────────────────────────────────────── */
/*  Derived layout (shared by the builder, the 3-D viewer and the CLI gate)  */
/* ────────────────────────────────────────────────────────────────────────── */

export interface HouseGiftBoxLayout {
  preset: HouseGiftBoxPresetId;
  thickness: number;
  width: number;
  depth: number;
  wallHeight: number;
  pitchRad: number;
  pitchDeg: number;
  baseOverhang: number;
  eaveOverhang: number;
  /** Base footprint (mm). */
  baseWidth: number;
  baseDepth: number;
  /** World Y of the base top / wall body bottom. */
  baseTop: number;
  /** World Y of the wall top. */
  wallTop: number;
  /** Roof inner-surface apex above the wall top (mm). */
  peak: number;
  /** Ridge (mid-surface) world Y. */
  ridgeY: number;
  /** Slope run from ridge to the wall (mm) — half the gable base. */
  slopeRun: number;
  /** Slope surface length ridge → wall (mm). */
  slopeLen: number;
  /** Roof panel slope length including the eave overhang (mm). */
  roofSlopeLen: number;
  /** Roof panel width along the ridge (mm). */
  ridgeLen: number;
  /** Ridge comb tooth length / notch depth (mm). */
  ridgeToothLen: number;
  ridgeNotchDepth: number;
  /** Exact oblique ridge projection, `t / cos θ`. */
  ridgeProjection: number;
  /** Gable half base at the wall top (mm) — preset 1. */
  gableHalfBase: number;
  /** Gable apex height above the wall top (mm) — preset 1. */
  gableApex: number;
  /** World X of the gable plane (centre of the gable plate) — preset 1. */
  gableX: number;
  /** World hinge pivot + axis + max opening angle. */
  hingePivot: [number, number, number];
  hingeAxis: [number, number, number];
  hingeMaxAngleDeg: number;
  /** Front latch pivot (world). */
  latchPivot: [number, number, number];
  /** Front staple centre (world). */
  stapleCenter: [number, number, number];
  /** Acrylic overlay thickness (mm). */
  overlayThickness: number;
}

/**
 * Exact mathematical layout for both presets. Everything downstream (parts,
 * 3-D motion, SVG gate) reads these numbers so the trigonometry can never drift.
 */
export function houseGiftBoxLayout(options: HouseGiftBoxOptions = {}): HouseGiftBoxLayout {
  const o = resolveHouseGiftBoxOptions(options);
  const t = o.thickness;
  const W = o.width;
  const D = o.depth;
  const H = o.wallHeight;
  const pitchRad = (o.roofPitchDeg * Math.PI) / 180;
  const baseWidth = W + 2 * o.baseOverhang;
  const baseDepth = D + 2 * o.baseOverhang;
  const baseTop = t;
  const wallTop = t + H;
  const overhangRun = o.eaveOverhang;
  const overlayThickness = Math.min(2.0, Math.max(1.6, t));

  if (o.preset === 'illuminated_photo_house') {
    // Ridge runs front → back (the gable faces the viewer). Slopes at ±X.
    const slopeRun = W / 2;
    const peak = slopeRun * Math.tan(pitchRad);
    const slopeLen = slopeRun / Math.cos(pitchRad);
    const roofSlopeLen = slopeLen + overhangRun;
    const ridgeLen = D + 2 * overhangRun;
    const ridgeY = wallTop + peak + (t / 2) / Math.cos(pitchRad);
    const angled = buildAngledAndSlopedJoints(roofSlopeLen, pitchRad, Math.PI / 2, {
      thickness: t,
    });
    return {
      preset: o.preset,
      thickness: t,
      width: W,
      depth: D,
      wallHeight: H,
      pitchRad,
      pitchDeg: o.roofPitchDeg,
      baseOverhang: o.baseOverhang,
      eaveOverhang: o.eaveOverhang,
      baseWidth,
      baseDepth,
      baseTop,
      wallTop,
      peak,
      ridgeY,
      slopeRun,
      slopeLen,
      roofSlopeLen,
      ridgeLen,
      ridgeToothLen: Math.max(4, t * 1.6),
      ridgeNotchDepth: Math.max(4, t * 1.6) + angled.projectedDepth * 0.5,
      ridgeProjection: angled.projectedDepth,
      gableHalfBase: 0,
      gableApex: 0,
      gableX: 0,
      // The rear ridge point is the true rear hinge line of a front-to-back
      // ridge roof: every other point of the lid sits forward of it, so the
      // 0–95° swing can never drive the rear overhang through the back wall.
      hingePivot: [0, ridgeY, -(D / 2 + overhangRun)],
      hingeAxis: [1, 0, 0],
      hingeMaxAngleDeg: 95,
      latchPivot: [0, wallTop - 12, D / 2 + 2],
      stapleCenter: [0, wallTop - 26, D / 2 + 6],
      overlayThickness,
    };
  }

  // Preset 1 — ridge runs left → right; the rear eave is the hinge line.
  const slopeRun = D / 2;
  const peak = slopeRun * Math.tan(pitchRad);
  const slopeLen = slopeRun / Math.cos(pitchRad);
  const roofSlopeLen = slopeLen + overhangRun;
  const ridgeLen = W + 2 * overhangRun;
  const ridgeY = wallTop + peak + (t / 2) / Math.cos(pitchRad);
  const angled = buildAngledAndSlopedJoints(roofSlopeLen, pitchRad, Math.PI / 2, {
    thickness: t,
  });
  const swingGap = 0.5;
  const gableHalfBase = Math.max(20, D / 2 - swingGap / Math.tan(pitchRad));
  const gableApex = gableHalfBase * Math.tan(pitchRad);
  return {
    preset: 'hinged_gift_house',
    thickness: t,
    width: W,
    depth: D,
    wallHeight: H,
    pitchRad,
    pitchDeg: o.roofPitchDeg,
    baseOverhang: o.baseOverhang,
    eaveOverhang: o.eaveOverhang,
    baseWidth,
    baseDepth,
    baseTop,
    wallTop,
    peak,
    ridgeY,
    slopeRun,
    slopeLen,
    roofSlopeLen,
    ridgeLen,
    ridgeToothLen: Math.max(4, t * 1.6),
    ridgeNotchDepth: Math.max(4, t * 1.6) + angled.projectedDepth * 0.5,
    ridgeProjection: angled.projectedDepth,
    gableHalfBase,
    gableApex,
    gableX: W / 2 - t - 0.6 - t / 2,
    hingePivot: [0, wallTop - overhangRun * Math.sin(pitchRad), -(D / 2 + overhangRun * Math.cos(pitchRad))],
    hingeAxis: [1, 0, 0],
    hingeMaxAngleDeg: 95,
    latchPivot: [0, wallTop - 12, D / 2 + 2],
    stapleCenter: [0, wallTop - 26, D / 2 + 6],
    overlayThickness,
  };
}

/**
 * Explicit hardware / clearance contract used by the CLI gate. Every value is
 * derived from the SAME layout the generator cuts, so a clearance regression
 * cannot hide in prose.
 */
export function houseGiftBoxHardware(options: HouseGiftBoxOptions = {}) {
  const o = resolveHouseGiftBoxOptions(options);
  const L = houseGiftBoxLayout(options);
  const t = L.thickness;
  return {
    thickness: t,
    preset: L.preset,
    pitchDeg: L.pitchDeg,
    slopeLength: L.roofSlopeLen,
    ridgeLength: L.ridgeLen,
    ridgeProjection: L.ridgeProjection,
    ridgeToothLen: L.ridgeToothLen,
    ridgeNotchDepth: L.ridgeNotchDepth,
    /** Hasp bar U-slot width (thickness + 1.2 mm). */
    latchSlotWidth: t + 1.2,
    latchSlotDepth: 16,
    /** Vertical bracket tab through the sloped roof. */
    bracketTabWidth: 18,
    bracketTabLength: L.ridgeProjection + 0.6,
    /** Front wall top notch that clears the bracket when the lid closes. */
    wallNotchDepth: 10,
    wallNotchWidth: Math.min(46, L.width * 0.2),
    /** Protruding staple strip through the front wall. */
    stapleThickness: t,
    stapleHeight: 12,
    stapleLength: 24,
    /** Clearance of the rear hinge hole through the gable / side-wall lug. */
    hingeHoleDiameter: t + 1,
    /** Lid swing gap above the wall top per side. */
    swingGap: 0.5,
    /** Gable triangle (preset 1) — base and apex above the wall top. */
    gableBase: 2 * L.gableHalfBase,
    gableApex: L.gableApex,
    /** Photo roof window (preset 2) as a fraction of the slope area. */
    photoWidthRatio: 0.62,
    photoHeightRatio: 0.42,
    expectedWindowRows: o.windowRows,
  };
}

/* ────────────────────────────────────────────────────────────────────────── */
/*  Small math / geometry helpers                                            */
/* ────────────────────────────────────────────────────────────────────────── */

type V3 = [number, number, number];
const DEG = Math.PI / 180;

function cross(a: V3, b: V3): V3 {
  return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
}

function norm3(v: V3): V3 {
  const l = Math.hypot(v[0], v[1], v[2]) || 1;
  return [v[0] / l, v[1] / l, v[2] / l];
}

/** three.js-compatible Euler 'XYZ' angles for an orthonormal local frame. */
function eulerFromFrame(xAxis: V3, yAxis: V3): V3 {
  const x = norm3(xAxis);
  const y = norm3(yAxis);
  const z = cross(x, y);
  const R = [
    [x[0], y[0], z[0]],
    [x[1], y[1], z[1]],
    [x[2], y[2], z[2]],
  ];
  const ry = Math.asin(clamp(R[0][2], -1, 1));
  const rx = Math.atan2(-R[1][2], R[2][2]);
  const rz = Math.atan2(-R[0][1], R[0][0]);
  return [rx, ry, rz];
}

function planeArea(points: readonly Point2D[]): number {
  let a = 0;
  for (let i = 0; i < points.length; i++) {
    const p = points[i];
    const q = points[(i + 1) % points.length];
    a += p[0] * q[1] - q[0] * p[1];
  }
  return a / 2;
}

function rectPts(x: number, y: number, w: number, h: number): Point2D[] {
  return [
    [x, y],
    [x + w, y],
    [x + w, y + h],
    [x, y + h],
  ];
}

/** Thick line segment as a CCW quad (used for hinge ears / necks). */
function thickSegment(a: Point2D, b: Point2D, width: number): Point2D[] {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const len = Math.hypot(dx, dy) || 1;
  const nx = (-dy / len) * (width / 2);
  const ny = (dx / len) * (width / 2);
  return [
    [a[0] + nx, a[1] + ny],
    [b[0] + nx, b[1] + ny],
    [b[0] - nx, b[1] - ny],
    [a[0] - nx, a[1] - ny],
  ];
}

function clipPolygonToBand(poly: Point2D[], axis: 0 | 1, lo: number, hi: number): Point2D[] {
  let pts = cleanPolygon(poly);
  const clip = (keep: (v: number) => boolean, lerp: (a: Point2D, b: Point2D) => Point2D) => {
    const out: Point2D[] = [];
    for (let i = 0; i < pts.length; i++) {
      const a = pts[i];
      const b = pts[(i + 1) % pts.length];
      const ka = keep(a[axis]);
      const kb = keep(b[axis]);
      if (ka) out.push(a);
      if (ka !== kb) out.push(lerp(a, b));
    }
    pts = out;
  };
  const lerpAt = (a: Point2D, b: Point2D, v: number): Point2D => {
    const f = (v - a[axis]) / (b[axis] - a[axis]);
    const p: Point2D = [a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f];
    p[axis] = v;
    return p;
  };
  clip((v) => v >= lo - 1e-9, (a, b) => lerpAt(a, b, lo));
  clip((v) => v <= hi + 1e-9, (a, b) => lerpAt(a, b, hi));
  return pts.length >= 3 ? pts : [];
}

/** Arched opening: straight sides + semicircular head. */
function archOutline(cx: number, y0: number, w: number, h: number): Point2D[] {
  const r = w / 2;
  const straight = Math.max(0.001, h - r);
  const pts: Point2D[] = [
    [cx - r, y0],
    [cx + r, y0],
    [cx + r, y0 + straight],
    ...arcPoints(cx, y0 + straight, r, 0, 180, 26).slice(1),
    [cx - r, y0 + straight],
  ];
  return cleanPolygon(pts);
}

/** 4-pane window: arched (or square) opening split by a crisp cross mullion. */
function windowPanePolys(
  cx: number,
  cy: number,
  w: number,
  h: number,
  archTop: boolean,
  mullion: number
): Point2D[][] {
  const opening = archTop ? archOutline(cx, cy - h / 2, w, h) : rectPts(cx - w / 2, cy - h / 2, w, h);
  const mx = mullion / 2;
  const my = mullion / 2;
  const quadrants: { x0: number; x1: number; y0: number; y1: number }[] = [
    { x0: cx - w / 2 - 1, x1: cx - mx, y0: cy + my, y1: cy + h / 2 + 1 },
    { x0: cx + mx, x1: cx + w / 2 + 1, y0: cy + my, y1: cy + h / 2 + 1 },
    { x0: cx - w / 2 - 1, x1: cx - mx, y0: cy - h / 2 - 1, y1: cy - my },
    { x0: cx + mx, x1: cx + w / 2 + 1, y0: cy - h / 2 - 1, y1: cy - my },
  ];
  const out: Point2D[][] = [];
  for (const q of quadrants) {
    let piece = clipPolygonToBand(opening, 0, q.x0, q.x1);
    if (piece.length < 3) continue;
    piece = clipPolygonToBand(piece, 1, q.y0, q.y1);
    if (piece.length >= 3) out.push(cleanPolygon(piece));
  }
  return out;
}

/** Circular window split by a cross mullion into four quadrant panes. */
function circlePanePolys(cx: number, cy: number, r: number, mullion: number): Point2D[][] {
  const circle = circlePoints(cx, cy, r, 48);
  const mx = mullion / 2;
  const out: Point2D[][] = [];
  const bands: { x0: number; x1: number; y0: number; y1: number }[] = [
    { x0: cx - r - 1, x1: cx - mx, y0: cy + mx, y1: cy + r + 1 },
    { x0: cx + mx, x1: cx + r + 1, y0: cy + mx, y1: cy + r + 1 },
    { x0: cx - r - 1, x1: cx - mx, y0: cy - r - 1, y1: cy - mx },
    { x0: cx + mx, x1: cx + r + 1, y0: cy - r - 1, y1: cy - mx },
  ];
  for (const b of bands) {
    let piece = clipPolygonToBand(circle, 0, b.x0, b.x1);
    if (piece.length < 3) continue;
    piece = clipPolygonToBand(piece, 1, b.y0, b.y1);
    if (piece.length >= 3) out.push(cleanPolygon(piece));
  }
  return out;
}

/** Two-pane window: opening split by one mullion. */
function twoPanePolys(cx: number, cy: number, w: number, h: number, mullion: number): Point2D[][] {
  const opening = rectPts(cx - w / 2, cy - h / 2, w, h);
  const left = clipPolygonToBand(opening, 0, cx - w / 2 - 1, cx - mullion / 2);
  const right = clipPolygonToBand(opening, 0, cx + mullion / 2, cx + w / 2 + 1);
  return [left, right].filter((p) => p.length >= 3).map(cleanPolygon);
}

/** Heart outline centred at (cx, cy). */
function heartPoints(cx: number, cy: number, w: number, h: number, segments = 64): Point2D[] {
  const pts: Point2D[] = [];
  for (let i = 0; i < segments; i++) {
    const t = (i / segments) * Math.PI * 2;
    const x = 16 * Math.sin(t) ** 3;
    const y = 13 * Math.cos(t) - 5 * Math.cos(2 * t) - 2 * Math.cos(3 * t) - Math.cos(4 * t);
    pts.push([cx + (x / 17) * (w / 2), cy + (y / 17) * (h / 2)]);
  }
  return cleanPolygon(pts);
}

/** Ornate 4-point attic trim ring (scalloped outer, circular bore). */
function ornateRing(cx: number, cy: number, r: number, segments = 96): Point2D[] {
  const pts: Point2D[] = [];
  for (let i = 0; i < segments; i++) {
    const a = (i / segments) * Math.PI * 2;
    const rr = r + 2.6 + 2.0 * Math.cos(4 * a);
    pts.push([cx + rr * Math.cos(a), cy + rr * Math.sin(a)]);
  }
  return cleanPolygon(pts);
}

function pointInPoly(pt: Point2D, poly: readonly Point2D[]): boolean {
  const [px, py] = pt;
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, yi] = poly[i];
    const [xj, yj] = poly[j];
    if (yi > py !== yj > py && px < ((xj - xi) * (py - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

/* ────────────────────────────────────────────────────────────────────────── */
/*  Clipper helpers (text welding / stencil bridges / scalloped edges)       */
/* ────────────────────────────────────────────────────────────────────────── */

const CLIP_GRID = 1_000_000;

function toPath(points: readonly Point2D[]): Path64 {
  return points.map(([x, y]) => ({ x: Math.round(x * CLIP_GRID), y: Math.round(y * CLIP_GRID) }));
}

function fromPath(path: Path64): Point2D[] {
  const pts = path.map((p) => [p.x / CLIP_GRID, p.y / CLIP_GRID] as Point2D);
  return cleanPolygon(pts);
}

function unionShapes(polys: Point2D[][]): Point2D[][] {
  if (polys.length === 0) return [];
  // Every operand must be a solid CCW ring: a clockwise helper polygon would
  // be read as a HOLE by NonZero and silently delete the panel body.
  const solid = polys
    .map((p) => cleanPolygon(p))
    .filter((p) => p.length >= 3)
    .map((p) => canonicalOuter(p));
  if (solid.length === 0) return [];
  return union(solid.map(toPath), FillRule.NonZero).map(fromPath).filter((p) => p.length >= 3);
}

function differenceShapes(subject: Point2D[][], cuts: Point2D[][]): Point2D[][] {
  if (subject.length === 0) return [];
  if (cuts.length === 0) return subject.map(cleanPolygon);
  const solidCuts = cuts
    .map((p) => cleanPolygon(p))
    .filter((p) => p.length >= 3)
    .map((p) => canonicalOuter(p));
  return difference(subject.map(toPath), solidCuts.map(toPath), FillRule.NonZero)
    .map(fromPath)
    .filter((p) => p.length >= 3);
}

/* ────────────────────────────────────────────────────────────────────────── */
/*  Text engines — raised acronyms and stencil-safe cut letters               */
/* ────────────────────────────────────────────────────────────────────────── */

interface TextShape {
  outers: Point2D[][];
  holes: Point2D[][];
}

const TEXT_CACHE = new Map<string, TextShape>();

/**
 * Solid, welded wordmark outlines (canvas vectoriser in the browser, the
 * deterministic block font in Node). Counters stay as real holes: this is for
 * RAISED acrylic pieces where a falling counter is part of the design.
 */
function raisedTextShape(text: string, sizeMm: number): TextShape {
  const clean = (text ?? '').trim();
  if (clean.length === 0) return { outers: [], holes: [] };
  const key = `raised|${clean}|${sizeMm.toFixed(2)}`;
  const cached = TEXT_CACHE.get(key);
  if (cached) return cached;
  const traced = vectorizeText({ text: clean, fontId: 'bold_classic', sizeMm });
  let outers: Point2D[][] = [];
  let holes: Point2D[][] = [];
  if (traced && traced.contours.length > 0) {
    outers = traced.contours.filter((c) => !c.isHole).map((c) => cleanPolygon(c.points));
    holes = traced.contours.filter((c) => c.isHole).map((c) => canonicalHoleWinding(cleanPolygon(c.points)));
  } else {
    const contours = buildGlyphContours(clean, sizeMm, 0, true).filter((c) => c.points.length >= 3);
    const merged = unionShapes(contours.filter((c) => !c.isHole).map((c) => c.points));
    for (const p of merged) {
      if (planeArea(p) >= 0) outers.push(p);
      else holes.push(canonicalHoleWinding(p));
    }
  }
  const shape = { outers: outers.filter((p) => p.length >= 3), holes: holes.filter((p) => p.length >= 3) };
  if (TEXT_CACHE.size < 200) TEXT_CACHE.set(key, shape);
  return shape;
}

/**
 * STENCIL-SAFE cut letters.
 *
 * Every isolated counter (the middle of O/A/R, etc.) is bridged by a narrow
 * strip of plate material that crosses the letter stroke, so a laser-cut quote
 * can never leave a loose island behind. Returns closed, directly cuttable
 * polygons that are safe to add as hole contours to a wall.
 */
function stencilTextPolys(text: string, sizeMm: number): Point2D[][] {
  const clean = (text ?? '').trim().toUpperCase();
  if (clean.length === 0) return [];
  const key = `stencil|${clean}|${sizeMm.toFixed(2)}`;
  const cached = TEXT_CACHE.get(key);
  if (cached) return [...cached.outers];
  let contours: { points: Point2D[]; isHole: boolean }[] = [];
  const traced = vectorizeText({ text: clean, fontId: 'bold_classic', sizeMm });
  if (traced && traced.contours.length > 0) {
    contours = traced.contours.map((c) => ({ points: cleanPolygon(c.points), isHole: Boolean(c.isHole) }));
  } else {
    contours = buildGlyphContours(clean, sizeMm, 0, true)
      .filter((c) => c.points.length >= 3)
      .map((c) => ({ points: cleanPolygon(c.points), isHole: Boolean(c.isHole) }));
  }
  let outers = contours.filter((c) => !c.isHole && c.points.length >= 3).map((c) => c.points);
  let holes = contours.filter((c) => c.isHole && c.points.length >= 3).map((c) => c.points);
  if (holes.length === 0) {
    const merged = unionShapes(outers);
    outers = merged.filter((p) => planeArea(p) >= 0);
    holes = merged.filter((p) => planeArea(p) < 0).map(canonicalHoleWinding);
  }
  const bridgeW = Math.max(1.4, sizeMm * 0.09);
  const result: Point2D[][] = [];
  for (const outer of outers) {
    const b = boundsOf(outer);
    const owned = holes.filter((h) => pointInPoly(h[0], outer));
    if (owned.length === 0) {
      result.push(cleanPolygon(outer));
      continue;
    }
    const bridges: Point2D[][] = owned.map((h) => {
      const hb = boundsOf(h);
      const cy = (hb.minY + hb.maxY) / 2;
      return rectPts(hb.maxX - Math.max(1, bridgeW), cy - bridgeW / 2, b.maxX - hb.maxX + bridgeW + 4, bridgeW);
    });
    const pieces = differenceShapes([cleanPolygon(outer), ...owned], bridges);
    for (const piece of pieces) result.push(piece);
  }
  const shape = { outers: result.filter((p) => p.length >= 3), holes: [] };
  if (TEXT_CACHE.size < 200) TEXT_CACHE.set(key, shape);
  return [...shape.outers];
}

function fitPolyList(polys: Point2D[][], cx: number, cy: number, maxW: number, maxH: number): Point2D[][] {
  const all = polys.flat();
  if (all.length === 0) return [];
  const b = boundsOf(all);
  const w = Math.max(1e-6, b.width);
  const h = Math.max(1e-6, b.height);
  const s = Math.min(maxW / w, maxH / h);
  const mx = (b.minX + b.maxX) / 2;
  const my = (b.minY + b.maxY) / 2;
  return polys.map((pts) =>
    cleanPolygon(pts.map(([x, y]) => [cx + (x - mx) * s, cy + (y - my) * s] as Point2D))
  );
}

/* ────────────────────────────────────────────────────────────────────────── */
/*  Part construction / placement                                            */
/* ────────────────────────────────────────────────────────────────────────── */

interface PartSpec {
  id: string;
  name: string;
  nameAr: string;
  thickness: number;
  outer: Point2D[];
  holes?: Contour2D[];
  engravings?: Contour2D[];
  extrudeDepth?: number;
  material?: 'mdf' | 'acrylic' | 'overlay';
  renderOnly?: boolean;
  meta?: Part2D['meta'];
}

/**
 * Weld vertices closer than 0.1 µm. Boolean output on the 1 µm Clipper grid can
 * leave sub-micron collinear stubs that a DXF LINE cannot represent (the export
 * gate rejects any line shorter than 10 nm). This is far below any real cut.
 */
function weldRing(points: readonly Point2D[]): Point2D[] {
  const out: Point2D[] = [];
  for (const p of points) {
    const last = out[out.length - 1];
    if (!last || Math.hypot(p[0] - last[0], p[1] - last[1]) > 1e-4) out.push([p[0], p[1]]);
  }
  while (out.length > 1) {
    const first = out[0];
    const last = out[out.length - 1];
    if (Math.hypot(first[0] - last[0], first[1] - last[1]) <= 1e-4) out.pop();
    else break;
  }
  return out;
}

function buildPanelPart(spec: PartSpec): Part2D {
  const outer = weldRing(sanitizePolygon(spec.outer, { isHole: false }).points);
  const holes = (spec.holes ?? []).map((h) => ({
    ...h,
    points: weldRing(sanitizePolygon(h.points, { isHole: true }).points),
  }));
  const part = makePart(
    spec.id,
    spec.name,
    spec.nameAr,
    spec.thickness,
    [outer],
    holes,
    undefined,
    spec.extrudeDepth
  );
  for (const engrave of spec.engravings ?? []) {
    const cleaned = weldRing(sanitizePolygon(engrave.points, { isHole: false }).points);
    if (cleaned.length >= 2) part.contours.push({ ...engrave, points: cleaned, layer: 'engrave' });
  }
  if (spec.material) part.material = spec.material;
  if (spec.renderOnly) part.renderOnly = true;
  part.meta = { source: 'house-box', ...(spec.meta ?? {}) };
  part.bounds = boundsOf(part.contours.flatMap((c) => c.points));
  return part;
}

/**
 * Place a part whose local (0, 0) must land exactly on `originWorld`.
 * The stored transform is the viewer's bounds-centred convention, so the
 * bounds centre is folded into the position here (never into the geometry).
 */
function placeAtLocalOrigin(part: Part2D, originWorld: V3, rotation: V3, outwardOffset = 0): void {
  const b = part.bounds;
  const cx = (b.minX + b.maxX) / 2;
  const cy = (b.minY + b.maxY) / 2;
  const off = rotateLocalToWorld([cx, cy, 0], rotation);
  const normal = rotateLocalToWorld([0, 0, 1], rotation);
  part.assemblyTransform = {
    position: [
      originWorld[0] + off[0] + normal[0] * outwardOffset,
      originWorld[1] + off[1] + normal[1] * outwardOffset,
      originWorld[2] + off[2] + normal[2] * outwardOffset,
    ],
    rotation,
    normal,
  };
}

/* ────────────────────────────────────────────────────────────────────────── */
/*  Shared wall / roof cutting plans                                         */
/* ────────────────────────────────────────────────────────────────────────── */

interface SpanPlan {
  spans: { start: number; end: number }[];
  width: number;
}

/** Bottom entry tabs — symmetric, kept clear of the corner seam bands. */
function bottomTabPlan(length: number, config: JoineryConfig, thickness: number): SpanPlan {
  const corner = thickness * 2 + 2;
  const plan = planEdgeIntervals(
    length,
    config,
    [
      { start: 0, end: corner, reason: 'corner seam keep-out' },
      { start: length - corner, end: length, reason: 'corner seam keep-out' },
    ],
    { preserveMargin: true }
  );
  const spans = plan.intervals.length > 0 ? plan.intervals : [{ start: length / 2 - 12, end: length / 2 + 12 }];
  return { spans, width: plan.tabWidth };
}

/** Vertical corner-seam bands (one shared plan for all four corners). */
function cornerSeamPlan(height: number, config: JoineryConfig): SpanPlan {
  const plan = planEdgeIntervals(height, config, [], { preserveMargin: true });
  const spans = plan.intervals.length > 0 ? plan.intervals : [{ start: height * 0.3, end: height * 0.55 }];
  return { spans, width: plan.tabWidth };
}

/** Ridge comb plan: alternating tooth / notch intervals along the ridge. */
function ridgeCombPlan(ridgeLen: number, config: JoineryConfig): { spans: { start: number; end: number }[]; width: number } {
  const margin = Math.max(config.cornerMargin * 1.5, 10);
  const usable = Math.max(12, ridgeLen - 2 * margin);
  const count = Math.max(2, Math.round(usable / Math.max(14, config.tabWidth * 1.6)));
  const width = usable / (count * 2 - 1);
  const spans: { start: number; end: number }[] = [];
  for (let i = 0; i < count; i++) {
    const start = ridgeLen / 2 - usable / 2 + i * 2 * width;
    spans.push({ start, end: start + width });
  }
  return { spans, width };
}

/* ────────────────────────────────────────────────────────────────────────── */
/*  The generator                                                            */
/* ────────────────────────────────────────────────────────────────────────── */

export function houseGiftBoxGenerator(options: HouseGiftBoxOptions = {}): Part2D[] {
  const o = resolveHouseGiftBoxOptions(options);
  const L = houseGiftBoxLayout(options);
  const t = L.thickness;
  const config = normalizeJoineryConfig({ ...(options.joinery ?? {}), thickness: t });
  const records: JointRecord[] = [];
  const parts: Part2D[] = [];

  const emit = (pair: TabMortisePair): void => {
    records.push(pair.record);
  };

  const register = (
    type: JointType,
    male: Part2D,
    female: Part2D,
    world: V3,
    width: number,
    maleDepth: number,
    femaleDepth: number,
    label: string,
    extra: { status?: JointRecord['status']; reason?: string } = {}
  ): void => {
    const pair = buildWorldMatingPair({
      id: label,
      type,
      malePart: male,
      femalePart: female,
      config,
      worldMatingPoint: world,
      nominalWidth: width,
      maleDepth,
      femaleDepth,
      maleAxis: 'x',
      femaleAxis: 'x',
      ...(extra.status ? { status: extra.status } : {}),
      ...(extra.reason ? { warningReason: extra.reason } : {}),
    });
    emit(pair);
  };

  /* ── 1. Flanged base plate ─────────────────────────────────────────────── */
  const baseOrigin: V3 = [0, L.baseTop - t / 2, 0];
  const baseRotation: V3 = eulerFromFrame([1, 0, 0], [0, 0, -1]);
  // Local frame of the base: x → +worldX, y → −worldZ, normal → +worldY.
  const baseLocalFromWorld = (wx: number, wz: number): Point2D => [wx, -wz];

  const wallTabPlans: Record<'front' | 'back' | 'left' | 'right', SpanPlan> = {
    front: bottomTabPlan(L.width, config, t),
    back: bottomTabPlan(L.width, config, t),
    left: bottomTabPlan(L.depth, config, t),
    right: bottomTabPlan(L.depth, config, t),
  };

  const baseHoles: Contour2D[] = [];

  const addBaseSlot = (id: string, cx: number, cy: number, w: number, h: number) => {
    baseHoles.push({
      id,
      points: canonicalHoleWinding(rectPts(cx - w / 2, cy - h / 2, w, h)),
      isHole: true,
      closed: true,
      layer: 'cut',
    });
  };

  // Bottom-tab world points (wall → base records) — collected before the
  // walls exist, paired after the parts have been built.
  const bottomTabWorlds: Record<string, V3[]> = {};
  const planBottomTabs = (
    wall: 'front' | 'back' | 'left' | 'right',
    worldAtCentre: (c: number) => V3
  ): void => {
    const plan = wallTabPlans[wall];
    bottomTabWorlds[wall] = plan.spans.map((s) => worldAtCentre((s.start + s.end) / 2));
  };

  // Base slot geometry (wall centre planes). The base local frame is CENTRED on
  // the plate centre: local x → world X, local y → −world Z, normal → +world Y.
  const frontZ = L.depth / 2 - t / 2;
  const backZ = -(L.depth / 2 - t / 2);
  const leftX = -(L.width / 2 - t / 2);
  const rightX = L.width / 2 - t / 2;

  planBottomTabs('front', (c) => [c - L.width / 2, t / 2, frontZ]);
  planBottomTabs('back', (c) => [L.width / 2 - c, t / 2, backZ]);
  planBottomTabs('left', (c) => [leftX, t / 2, c - L.depth / 2]);
  planBottomTabs('right', (c) => [rightX, t / 2, L.depth / 2 - c]);

  wallTabPlans.front.spans.forEach((span, i) => {
    const c = (span.start + span.end) / 2;
    const local = baseLocalFromWorld(c - L.width / 2, frontZ);
    addBaseSlot(`hb-base-slot-front-${i}`, local[0], local[1], span.end - span.start, t);
  });
  wallTabPlans.back.spans.forEach((span, i) => {
    const c = (span.start + span.end) / 2;
    const local = baseLocalFromWorld(L.width / 2 - c, backZ);
    addBaseSlot(`hb-base-slot-back-${i}`, local[0], local[1], span.end - span.start, t);
  });
  wallTabPlans.left.spans.forEach((span, i) => {
    const c = (span.start + span.end) / 2;
    const local = baseLocalFromWorld(leftX, c - L.depth / 2);
    addBaseSlot(`hb-base-slot-left-${i}`, local[0], local[1], t, span.end - span.start);
  });
  wallTabPlans.right.spans.forEach((span, i) => {
    const c = (span.start + span.end) / 2;
    const local = baseLocalFromWorld(rightX, L.depth / 2 - c);
    addBaseSlot(`hb-base-slot-right-${i}`, local[0], local[1], t, span.end - span.start);
  });

  // LED mount cutout (through the base) + rear power-cord notch.
  const ledCut: Point2D[] | null = (() => {
    switch (o.lampMountMode) {
      case 'tealight_38mm':
        return circlePoints(0, 0, 19, 48);
      case 'socket_28mm':
        return circlePoints(0, 0, 14, 40);
      case 'usb_strip':
        return roundedRectPoints(-22, -6, 44, 12, 4, 8);
      default:
        return null;
    }
  })();
  if (ledCut) {
    baseHoles.push({
      id: 'hb-base-led-mount',
      points: canonicalHoleWinding(ledCut),
      isHole: true,
      closed: true,
      layer: 'cut',
    });
  }

  let baseOuter = roundedRectPoints(
    -L.baseWidth / 2,
    -L.baseDepth / 2,
    L.baseWidth,
    L.baseDepth,
    Math.min(8, L.baseOverhang + 2),
    12
  );
  if (o.includeCordNotch) {
    // Rear edge notch: local y = +baseDepth/2 is world Z = −baseDepth/2.
    const notch: Point2D[] = [
      ...arcPoints(0, L.baseDepth / 2, 5, 0, 180, 20),
      [-5, L.baseDepth / 2 + 2],
      [5, L.baseDepth / 2 + 2],
    ];
    const pieces = differenceShapes([baseOuter], [cleanPolygon(notch)]);
    if (pieces.length > 0) baseOuter = pieces[0];
  }
  const basePart = buildPanelPart({
    id: 'hb-base',
    name: 'Flanged House Base',
    nameAr: 'قاعدة البيت المدرجة',
    thickness: t,
    outer: baseOuter,
    holes: baseHoles,
    engravings: [
      {
        id: 'hb-base-engrave-ring',
        points: circlePoints(0, 0, 26, 60),
        isHole: false,
        closed: true,
      },
      {
        id: 'hb-base-engrave-inner',
        points: circlePoints(0, 0, 24, 60),
        isHole: false,
        closed: true,
      },
    ],
    meta: { ledGlow: false },
  });
  placeAtLocalOrigin(basePart, baseOrigin, baseRotation);
  parts.push(basePart);

  /* ── 2. Walls ──────────────────────────────────────────────────────────── */
  const seamPlan = cornerSeamPlan(L.wallHeight, config);
  const mullion = Math.max(3.2, t * 1.25);

  interface WallBuild {
    id: string;
    name: string;
    nameAr: string;
    length: number;
    /** Local x direction is +world axis when true, negative when false. */
    role: 'A' | 'B';
    origin: V3;
    rotation: V3;
    windows: { cx: number; cy: number; w: number; h: number; arch: boolean; panes: 'quad' | 'two' | 'circ' }[];
    attic?: { cx: number; cy: number; w: number; h: number; shape: HouseAtticWindowShape };
    door?: { cx: number; y0: number; w: number; h: number };
    notch?: { cx: number; w: number; depth: number };
    stapleSlot?: { cx: number; y: number; w: number; h: number };
    hingeLug?: { local: Point2D };
    rearEdge: 'start' | 'end';
    extraOutline?: Point2D[][];
    extraHoles?: Contour2D[];
    engravings?: Contour2D[];
    overlayFrames: boolean;
    outward: V3;
  }

  const wallParts: Record<string, Part2D> = {};
  const wallSpecs: Record<string, WallBuild> = {};
  const overlayFramesFor: { part: Part2D; wall: WallBuild }[] = [];

  const buildWall = (w: WallBuild): void => {
    const tabPlan = bottomTabPlan(w.length, config, t);
    const pieces: Point2D[][] = [rectPts(0, 0, w.length, L.wallHeight)];
    // Tabs overlap 1 mm into the body so the union can never be a zero-area
    // edge contact (Clipper2 would report a disconnected part).
    for (const span of tabPlan.spans) pieces.push(rectPts(span.start, -t, span.end - span.start, t + 1));
    for (const extra of w.extraOutline ?? []) pieces.push(extra);
    let outer = unionShapes(pieces)[0] ?? rectPts(0, 0, w.length, L.wallHeight);
    // Corner seams (role A keeps the solid fingers, role B the matching slots).
    const cuts: Point2D[][] = [];
    for (const edge of ['start', 'end'] as const) {
      for (const rc of seamCuts(w.role, seamPlan.spans, {
        panelLength: w.length,
        height: L.wallHeight,
        thickness: t,
        clearance: config.clearance,
        edge,
      })) {
        cuts.push(rectPts(rc.x, rc.y, rc.w, rc.h));
      }
    }
    if (w.notch) {
      cuts.push(
        rectPts(w.notch.cx - w.notch.w / 2, L.wallHeight - w.notch.depth, w.notch.w, w.notch.depth + 2)
      );
    }
    if (cuts.length > 0) {
      const pieces2 = differenceShapes([outer], cuts);
      outer = pieces2[0] ?? outer;
    }

    const holes: Contour2D[] = [];
    let idx = 0;
    for (const win of w.windows) {
      const panes =
        win.panes === 'circ'
          ? circlePanePolys(win.cx, win.cy, Math.min(win.w, win.h) / 2, mullion)
          : win.panes === 'two'
            ? twoPanePolys(win.cx, win.cy, win.w, win.h, mullion)
            : windowPanePolys(win.cx, win.cy, win.w, win.h, win.arch, mullion);
      for (const pane of panes) {
        holes.push({
          id: `${w.id}-pane-${idx++}`,
          points: canonicalHoleWinding(pane),
          isHole: true,
          closed: true,
          layer: 'cut',
        });
      }
    }
    if (w.attic && w.attic.shape !== 'none') {
      const a = w.attic;
      if (a.shape === 'round') {
        for (const pane of circlePanePolys(a.cx, a.cy, Math.min(a.w, a.h) / 2, mullion)) {
          holes.push({
            id: `${w.id}-attic-pane-${idx++}`,
            points: canonicalHoleWinding(pane),
            isHole: true,
            closed: true,
            layer: 'cut',
          });
        }
      } else if (a.shape === 'heart') {
        holes.push({
          id: `${w.id}-attic-heart`,
          points: canonicalHoleWinding(heartPoints(a.cx, a.cy, a.w, a.h, 64)),
          isHole: true,
          closed: true,
          layer: 'cut',
        });
      } else {
        for (const pane of windowPanePolys(a.cx, a.cy, a.w, a.h, true, mullion)) {
          holes.push({
            id: `${w.id}-attic-pane-${idx++}`,
            points: canonicalHoleWinding(pane),
            isHole: true,
            closed: true,
            layer: 'cut',
          });
        }
      }
    }
    if (w.door) {
      holes.push({
        id: `${w.id}-door-opening`,
        points: canonicalHoleWinding(archOutline(w.door.cx, w.door.y0, w.door.w, w.door.h)),
        isHole: true,
        closed: true,
        layer: 'cut',
      });
    }
    if (w.stapleSlot) {
      holes.push({
        id: `${w.id}-staple-slot`,
        points: canonicalHoleWinding(
          rectPts(
            w.stapleSlot.cx - w.stapleSlot.w / 2,
            w.stapleSlot.y - w.stapleSlot.h / 2,
            w.stapleSlot.w,
            w.stapleSlot.h
          )
        ),
        isHole: true,
        closed: true,
        layer: 'cut',
      });
    }
    for (const extra of w.extraHoles ?? []) holes.push(extra);
    if (w.hingeLug) {
      holes.push({
        id: `${w.id}-hinge-hole`,
        points: canonicalHoleWinding(circlePoints(w.hingeLug.local[0], w.hingeLug.local[1], (t + 1) / 2, 32)),
        isHole: true,
        closed: true,
        layer: 'cut',
      });
    }

    // Glue-alignment engrave outlines around every overlay frame.
    const engravings: Contour2D[] = [...(w.engravings ?? [])];
    w.windows.forEach((win, i) => {
      engravings.push({
        id: `${w.id}-glue-guide-${i}`,
        points: roundedRectPoints(win.cx - win.w / 2 - 6, win.cy - win.h / 2 - 6, win.w + 12, win.h + 12, 3, 8),
        isHole: false,
        closed: true,
      });
    });
    if (w.door) {
      engravings.push({
        id: `${w.id}-door-engrave-outer`,
        points: archOutline(w.door.cx, w.door.y0 + 8, w.door.w - 12, w.door.h - 12),
        isHole: false,
        closed: true,
      });
      engravings.push({
        id: `${w.id}-door-engrave-inner`,
        points: archOutline(w.door.cx, w.door.y0 + 15, w.door.w - 26, w.door.h - 26),
        isHole: false,
        closed: true,
      });
    }

    const part = buildPanelPart({
      id: w.id,
      name: w.name,
      nameAr: w.nameAr,
      thickness: t,
      outer,
      holes,
      engravings,
      meta: { ledGlow: true },
    });
    placeAtLocalOrigin(part, w.origin, w.rotation);
    parts.push(part);
    wallParts[w.id] = part;
    wallSpecs[w.id] = w;
    if (w.overlayFrames) overlayFramesFor.push({ part, wall: w });
  };

  /* ── 2a. Preset 1 walls ────────────────────────────────────────────────── */
  if (o.preset === 'hinged_gift_house') {
    const W = L.width;
    const D = L.depth;
    const H = L.wallHeight;
    const frontWindows: WallBuild['windows'] = [];
    const winW = Math.min(44, W * 0.19);
    const winH = Math.min(42, H * 0.3);
    const cols = [W / 2 - W * 0.28, W / 2 + W * 0.28];
    const rows = o.windowRows === 2
      ? [Math.max(20, 26 + winH / 2), Math.max(20, 26 + winH / 2 + winH + 14)]
      : [Math.max(20, H * 0.42)];
    for (const cx of cols) for (const cy of rows) frontWindows.push({ cx, cy, w: winW, h: winH, arch: true, panes: 'quad' });
    const doorW = Math.min(58, W * 0.26);
    const doorH = Math.min(96, H * 0.68);
    const notchW = Math.min(46, W * 0.2);

    buildWall({
      id: 'hb-wall-front',
      name: 'Front Wall (door + 4 windows)',
      nameAr: 'الجدار الأمامي (باب ونوافذ)',
      length: W,
      role: 'A',
      origin: [-W / 2, t, frontZ],
      rotation: [0, 0, 0],
      windows: frontWindows,
      door: { cx: W / 2, y0: 10, w: doorW, h: doorH },
      notch: { cx: W / 2, w: notchW, depth: 10 },
      stapleSlot: { cx: W / 2, y: H - 26, w: t + 0.2, h: 12.2 },
      rearEdge: 'start',
      overlayFrames: o.includeWindowFrames,
      outward: [0, 0, 1],
    });

    const backWindows: WallBuild['windows'] = [];
    for (const cx of cols) for (const cy of rows) backWindows.push({ cx, cy, w: winW, h: winH, arch: true, panes: 'quad' });
    const atticW = Math.min(30, W * 0.14);
    buildWall({
      id: 'hb-wall-back',
      name: 'Back Wall (4 windows + attic)',
      nameAr: 'الجدار الخلفي (نوافذ ونافذة علوية)',
      length: W,
      role: 'A',
      origin: [W / 2, t, backZ],
      rotation: [0, Math.PI, 0],
      windows: backWindows,
      attic: { cx: W / 2, cy: H - 24, w: atticW, h: atticW * 0.9, shape: o.atticWindowShape },
      rearEdge: 'start',
      overlayFrames: o.includeWindowFrames,
      outward: [0, 0, -1],
    });

    const sideWindows = (): WallBuild['windows'] => {
      const w = Math.min(46, D * 0.24);
      const h = Math.min(38, H * 0.26);
      const rowsSide = o.windowRows === 2 ? [Math.max(22, 24 + h / 2), Math.max(22, 24 + h / 2 + h + 16)] : [Math.max(22, H * 0.45)];
      return rowsSide.map((cy) => ({ cx: D / 2, cy, w, h, arch: true, panes: 'quad' as const }));
    };

    // Integral rear hinge lugs: the side wall grows a rounded ear out past the
    // rear eave so the lid pivot hole is anchored in real wall material.
    const pivotLocalY = H - o.eaveOverhang * Math.sin(L.pitchRad);
    const lugLeft: Point2D = [-o.eaveOverhang * Math.cos(L.pitchRad), pivotLocalY];
    const lugRight: Point2D = [D + o.eaveOverhang * Math.cos(L.pitchRad), pivotLocalY];
    buildWall({
      id: 'hb-wall-left',
      name: 'Left Wall (windows + hinge lug)',
      nameAr: 'الجدار الأيسر (نوافذ ومفصل)',
      length: D,
      role: 'B',
      origin: [-(W / 2 - t / 2), t, -D / 2],
      rotation: [0, -Math.PI / 2, 0],
      windows: sideWindows(),
      extraOutline: [circlePoints(lugLeft[0], lugLeft[1], 6, 32), thickSegment([0, H], lugLeft, 9)],
      hingeLug: { local: lugLeft },
      rearEdge: 'start',
      overlayFrames: o.includeWindowFrames,
      outward: [-1, 0, 0],
    });
    buildWall({
      id: 'hb-wall-right',
      name: 'Right Wall (windows + hinge lug)',
      nameAr: 'الجدار الأيمن (نوافذ ومفصل)',
      length: D,
      role: 'B',
      origin: [W / 2 - t / 2, t, D / 2],
      rotation: [0, Math.PI / 2, 0],
      windows: sideWindows(),
      extraOutline: [circlePoints(lugRight[0], lugRight[1], 6, 32), thickSegment([D, H], lugRight, 9)],
      hingeLug: { local: lugRight },
      rearEdge: 'end',
      overlayFrames: o.includeWindowFrames,
      outward: [1, 0, 0],
    });
  } else {
    /* ── 2b. Preset 2 walls: front/back pentagons + side walls ───────────── */
    const W = L.width;
    const D = L.depth;
    const H = L.wallHeight;
    const apexH = Math.max(20, (W / 2 - 0.5 / Math.tan(L.pitchRad)) * Math.tan(L.pitchRad));

    const pentagonOutline = (): Point2D[] => {
      const half = W / 2 - 0.5 / Math.tan(L.pitchRad);
      return cleanPolygon([
        [0, 0],
        [W, 0],
        [W, H],
        [W / 2, H + Math.max(12, half * Math.tan(L.pitchRad))],
        [0, H],
      ]);
    };

    // Attic window shape helper (also used for the overlay ring).
    const attic = (cx: number, cy: number, w: number, h: number): WallBuild['attic'] => ({
      cx,
      cy,
      w,
      h,
      shape: o.atticWindowShape,
    });

    const quoteSize = Math.max(9, Math.min(18, W * 0.1));
    const frontEngravings: Contour2D[] = [];
    const quote = stencilTextPolys(o.facadeText, quoteSize * 1.5);
    // Mid-height band, safely ABOVE the French window and BELOW the attic pane.
    const fittedQuote = fitPolyList(quote, W / 2, H * 0.7, W * 0.72, Math.max(9, H * 0.1));
    fittedQuote.forEach((poly, i) =>
      frontEngravings.push({
        id: `hb-gable-front-quote-cut-${i}`,
        points: canonicalHoleWinding(poly),
        isHole: true,
        closed: true,
        layer: 'cut',
      })
    );

    const frenchCx = W * 0.3;
    const frenchW = Math.min(44, W * 0.25);
    const frenchH = Math.min(54, H * 0.46);
    const heartW = Math.min(34, W * 0.19);
    const heartH = heartW * 0.92;

    const frontWall: WallBuild = {
      id: 'hb-gable-front',
      name: 'Front Gable Facade',
      nameAr: 'واجهة البيت (مثلث أمامي)',
      length: W,
      role: 'A',
      origin: [-W / 2, t, frontZ],
      rotation: [0, 0, 0],
      windows: [{ cx: frenchCx, cy: 10 + frenchH / 2, w: frenchW, h: frenchH, arch: true, panes: 'quad' }],
      attic: attic(W / 2, H + Math.min(30, apexH * 0.45), Math.min(36, W * 0.22), Math.min(34, apexH * 0.55)),
      extraOutline: [pentagonOutline()],
      extraHoles: frontEngravings,
      engravings: [],
      rearEdge: 'start',
      overlayFrames: o.includeWindowFrames,
      outward: [0, 0, 1],
    };
    // Twin intertwined hearts (lower right) are real cut-outs. The two hearts
    // overlap by design, so they are WELDED into one closed cut contour — two
    // overlapping loops would be an invalid double-cut.
    if (o.includeIntertwinedHearts) {
      const hx = W * 0.74;
      const hy = Math.max(22, 8 + heartH / 2);
      const heartA = heartPoints(hx - heartW * 0.3, hy, heartW * 0.82, heartH * 0.82, 64);
      const heartB = heartPoints(hx + heartW * 0.3, hy + 3, heartW * 0.82, heartH * 0.82, 64);
      const welded = unionShapes([heartA, heartB]);
      welded.forEach((poly, i) =>
        frontWall.extraHoles!.push({
          id: `hb-gable-front-hearts-${i}`,
          points: canonicalHoleWinding(poly),
          isHole: true,
          closed: true,
          layer: 'cut',
        })
      );
    }
    buildWall(frontWall);

    const backWall: WallBuild = {
      id: 'hb-gable-back',
      name: 'Back Gable Facade',
      nameAr: 'الواجهة الخلفية (مثلث خلفي)',
      length: W,
      role: 'A',
      origin: [W / 2, t, backZ],
      rotation: [0, Math.PI, 0],
      windows: [{ cx: W / 2, cy: Math.max(24, H * 0.34), w: Math.min(52, W * 0.3), h: Math.min(44, H * 0.34), arch: true, panes: 'quad' }],
      attic: attic(W / 2, H + Math.min(30, apexH * 0.45), Math.min(34, W * 0.2), Math.min(30, apexH * 0.5)),
      extraOutline: [pentagonOutline()],
      rearEdge: 'start',
      overlayFrames: o.includeWindowFrames,
      outward: [0, 0, -1],
    };
    buildWall(backWall);

    const sideW = Math.min(44, D * 0.3);
    const sideH = Math.min(36, H * 0.3);
    const sideRows = o.windowRows === 2 ? [Math.max(22, 22 + sideH / 2), Math.max(22, 22 + sideH / 2 + sideH + 16)] : [Math.max(22, H * 0.4)];
    const sideWin = (): WallBuild['windows'] =>
      sideRows.map((cy) => ({ cx: D / 2, cy, w: sideW, h: sideH, arch: true, panes: 'quad' as const }));
    buildWall({
      id: 'hb-wall-left',
      name: 'Left Illuminated Wall',
      nameAr: 'الجدار الأيسر المضيء',
      length: D,
      role: 'B',
      origin: [-(W / 2 - t / 2), t, -D / 2],
      rotation: [0, -Math.PI / 2, 0],
      windows: sideWin(),
      rearEdge: 'start',
      overlayFrames: o.includeWindowFrames,
      outward: [-1, 0, 0],
    });
    buildWall({
      id: 'hb-wall-right',
      name: 'Right Illuminated Wall',
      nameAr: 'الجدار الأيمن المضيء',
      length: D,
      role: 'B',
      origin: [W / 2 - t / 2, t, D / 2],
      rotation: [0, Math.PI / 2, 0],
      windows: sideWin(),
      rearEdge: 'end',
      overlayFrames: o.includeWindowFrames,
      outward: [1, 0, 0],
    });
  }

  /* ── 3. Bottom-tab ↔ base records ──────────────────────────────────────── */
  const registerBottomTabs = (wallId: string, wallKey: 'front' | 'back' | 'left' | 'right') => {
    const wallPart = wallParts[wallId];
    if (!wallPart) return;
    const plan = wallTabPlans[wallKey];
    const worlds = bottomTabWorlds[wallKey] ?? [];
    plan.spans.forEach((span, i) => {
      const world = worlds[i];
      if (!world) return;
      register('mortise', wallPart, basePart, world, span.end - span.start, t, t, `hb-j-base-${wallKey}-${i}`);
    });
  };
  registerBottomTabs('hb-wall-front', 'front');
  registerBottomTabs('hb-wall-back', 'back');
  registerBottomTabs('hb-wall-left', 'left');
  registerBottomTabs('hb-wall-right', 'right');
  registerBottomTabs('hb-gable-front', 'front');
  registerBottomTabs('hb-gable-back', 'back');

  /* ── 4. Corner-seam records ────────────────────────────────────────────── */
  const seamWorld = (
    x: number,
    z: number,
    spanCentreY: number
  ): V3 => [x, t + spanCentreY, z];
  const registerSeam = (maleId: string, femaleId: string, world: V3, span: { start: number; end: number }, label: string) => {
    const male = wallParts[maleId];
    const female = wallParts[femaleId];
    if (!male || !female) return;
    register('finger', male, female, world, span.end - span.start, t, t, label);
  };
  const xl = -(L.width / 2 - t / 2);
  const xr = L.width / 2 - t / 2;
  const zf = L.depth / 2 - t / 2;
  const zb = -(L.depth / 2 - t / 2);
  const wallFrontId = o.preset === 'hinged_gift_house' ? 'hb-wall-front' : 'hb-gable-front';
  const wallBackId = o.preset === 'hinged_gift_house' ? 'hb-wall-back' : 'hb-gable-back';
  seamPlan.spans.forEach((span, i) => {
    const cy = (span.start + span.end) / 2;
    registerSeam(wallFrontId, 'hb-wall-left', seamWorld(xl, zf, cy), span, `hb-j-seam-fl-${i}`);
    registerSeam(wallFrontId, 'hb-wall-right', seamWorld(xr, zf, cy), span, `hb-j-seam-fr-${i}`);
    registerSeam(wallBackId, 'hb-wall-right', seamWorld(xr, zb, cy), span, `hb-j-seam-br-${i}`);
    registerSeam(wallBackId, 'hb-wall-left', seamWorld(xl, zb, cy), span, `hb-j-seam-bl-${i}`);
  });

  /* ── 5. Roof slopes (hinged gable lid) ─────────────────────────────────── */
  const roofFrames: Record<'front' | 'back', { origin: V3; rotation: V3 }> = {} as never;
  const roofHolePlan: Record<'front' | 'back', { cx: number; cy: number; w: number; h: number } | null> = {
    front: null,
    back: null,
  };

  const buildRoof = (side: 'front' | 'back'): Part2D => {
    const isP1 = o.preset === 'hinged_gift_house';
    const s = Math.sin(L.pitchRad);
    const c = Math.cos(L.pitchRad);
    const xAxis: V3 = isP1
      ? side === 'front'
        ? [1, 0, 0]
        : [-1, 0, 0]
      : side === 'front'
        ? [0, 0, -1]
        : [0, 0, 1];
    const yAxis: V3 = isP1
      ? side === 'front'
        ? [0, s, -c]
        : [0, s, c]
      : side === 'front'
        ? [-c, s, 0]
        : [c, s, 0];
    const rotation = eulerFromFrame(xAxis, yAxis);
    roofFrames[side] = { origin: [0, L.ridgeY, 0], rotation };

    const halfW = L.ridgeLen / 2;
    const SL = L.roofSlopeLen;
    // Local: x ∈ [-halfW, halfW] (ridge direction), y ∈ [-SL, 0] (eave → ridge).
    const pts: Point2D[] = [];
    const eaveY = -SL;
    // Start at the left eave corner and walk the eave edge. Scallops are CUT
    // INTO the overhang (never added beyond it, so the lid swing is clean).
    pts.push([-halfW, eaveY], [halfW, eaveY]);
    pts.push([halfW, 0]);
    // Ridge comb: teeth (up) on the even spans, notches (down) in between.
    const comb = ridgeCombPlan(L.ridgeLen, config);
    const tooth = L.ridgeToothLen;
    const notch = L.ridgeNotchDepth;
    const ownIsEven = side === 'front';
    const combStart = -L.ridgeLen / 2;
    // Rebuild the ridge profile explicitly: walk from +halfW back to −halfW.
    type Seg = { a: number; b: number; kind: 'tooth' | 'notch' | 'flat' };
    const segs: Seg[] = [];
    let cursor = combStart;
    comb.spans.forEach((s, i) => {
      const a = combStart + s.start;
      const b = combStart + s.end;
      if (a > cursor + 1e-9) segs.push({ a: cursor, b: a, kind: 'flat' });
      const isOwn = (i % 2 === 0) === ownIsEven;
      segs.push({ a, b, kind: isOwn ? 'tooth' : 'notch' });
      cursor = b;
    });
    if (cursor < halfW - 1e-9) segs.push({ a: cursor, b: halfW, kind: 'flat' });
    // The profile is generated left→right then appended in reverse at the ridge.
    const ridgeProfile: Point2D[] = [];
    for (let i = segs.length - 1; i >= 0; i--) {
      const s = segs[i];
      const yAt = s.kind === 'tooth' ? tooth : s.kind === 'notch' ? -notch : 0;
      ridgeProfile.push([s.b, yAt], [s.a, yAt]);
    }
    pts.push(...ridgeProfile);
    pts.push([-halfW, eaveY]);

    let outer = cleanPolygon(pts);
    if (o.eaveStyle === 'scalloped') {
      const count = Math.max(3, Math.round(L.ridgeLen / 44));
      const r = L.ridgeLen / (2 * count);
      const scallops = Array.from({ length: count }, (_, i) =>
        circlePoints(-halfW + r * (2 * i + 1), eaveY, r, 30)
      );
      const cut = differenceShapes([outer], scallops);
      outer = cut[0] ?? outer;
    }

    // Gable slots (preset 1 only — the gables are part of the rotating lid).
    const holes: Contour2D[] = [];
    if (o.preset === 'hinged_gift_house') {
      for (const gx of [-L.gableX, L.gableX]) {
        const slots = gableSlotPositions();
        for (const [i, slot] of slots.entries()) {
          holes.push({
            id: `hb-roof-${side}-gable-slot-${gx < 0 ? 'l' : 'r'}-${i}`,
            points: canonicalHoleWinding(
              rectPts(gx - t / 2, -(slot.distance + slot.width / 2), t, slot.width)
            ),
            isHole: true,
            closed: true,
            layer: 'cut',
          });
        }
      }
    }

    // Photo roof window (preset 2) + retention bezel tabs.
    const photoWanted =
      (side === 'front' && o.roofPhotoSide !== 'none') ||
      (side === 'back' && o.roofPhotoSide === 'both');
    if (photoWanted) {
      // The opening is kept clear of the wall top: its eave-side edge stays at
      // least one wall thickness inboard of the side wall's outer face.
      const w = L.ridgeLen * 0.62;
      const maxEaveY = (L.width / 2 - t - 2) / Math.cos(L.pitchRad);
      const h = Math.min(L.roofSlopeLen * 0.42, Math.max(20, maxEaveY - L.roofSlopeLen * 0.28));
      const cx = 0;
      const cy = -(L.roofSlopeLen * 0.28 + h / 2);
      roofHolePlan[side] = { cx, cy, w, h };
      holes.push({
        id: `hb-roof-${side}-photo-opening`,
        points: canonicalHoleWinding(roundedRectPoints(cx - w / 2, cy - h / 2, w, h, Math.min(10, w * 0.12), 12)),
        isHole: true,
        closed: true,
        layer: 'cut',
      });
    }

    // Front latch bracket slot through the sloped roof (preset 1).
    if (side === 'front' && o.preset === 'hinged_gift_house' && o.includeFrontLatch) {
      const ly = -L.latchPivot[2] / Math.cos(L.pitchRad);
      const slotLen = L.ridgeProjection + 1.2;
      holes.push({
        id: 'hb-roof-front-latch-slot',
        points: canonicalHoleWinding(rectPts(-9, ly - slotLen / 2, 18, slotLen)),
        isHole: true,
        closed: true,
        layer: 'cut',
      });
    }

    const part = buildPanelPart({
      id: `hb-roof-${side}`,
      name: side === 'front' ? 'Sloped Roof — Front' : 'Sloped Roof — Back',
      nameAr: side === 'front' ? 'سقف مائل — أمامي' : 'سقف مائل — خلفي',
      thickness: t,
      outer,
      holes,
      meta: {
        ledGlow: photoWanted,
        hingeGroupId: 'house-roof-lid',
        hingePivotWorld: L.hingePivot,
        hingeAxis: L.hingeAxis,
        maxOpenAngleDeg: L.hingeMaxAngleDeg,
        hingeDirection: -1,
      },
    });
    placeAtLocalOrigin(part, roofFrames[side].origin, rotation);
    parts.push(part);
    return part;
  };

  /** Tab positions along the gable's sloped edge (distance from apex). */
  const gableSlotPositions = (): { distance: number; width: number }[] => {
    const edgeLen = Math.hypot(L.gableHalfBase, L.gableApex);
    const width = Math.max(8, t * 2.6);
    const count = Math.max(2, Math.round(edgeLen / (width * 3.2)));
    const first = Math.max(width * 1.4, edgeLen * 0.3);
    const last = Math.max(first + width * 2, edgeLen * 0.78);
    const out: { distance: number; width: number }[] = [];
    for (let i = 0; i < count; i++) {
      const d = first + ((last - first) * i) / Math.max(1, count - 1);
      out.push({ distance: d, width });
    }
    return out;
  };

  const roofFront = buildRoof('front');
  const roofBack = buildRoof('back');

  // Ridge comb records (angled projection t / cos θ).
  {
    const comb = ridgeCombPlan(L.ridgeLen, config);
    comb.spans.forEach((s, i) => {
      const cx = -L.ridgeLen / 2 + (s.start + s.end) / 2;
      // The ridge line itself is the intersection of BOTH roof mid-planes.
      const world: V3 =
        o.preset === 'hinged_gift_house' ? [cx, L.ridgeY, 0] : [0, L.ridgeY, cx];
      register(
        'angled',
        roofFront,
        roofBack,
        world,
        s.end - s.start,
        L.ridgeNotchDepth,
        L.ridgeNotchDepth,
        `hb-j-ridge-${i}`
      );
    });
  }

  /* ── 6. Gable ends (preset 1) or pentagon facades (preset 2) ───────────── */
  if (o.preset === 'hinged_gift_house') {
    const gableTabLen = 0.5 + t + 0.4;
    /** Tab prisms on the gable's sloped edges (the same geometry the roof slots use). */
    const gableTabs = (): { edge: -1 | 1; poly: Point2D[]; centre: Point2D; width: number }[] => {
      const edgeLen = Math.hypot(L.gableHalfBase, L.gableApex);
      const sinP = Math.sin(L.pitchRad);
      const cosP = Math.cos(L.pitchRad);
      const out: { edge: -1 | 1; poly: Point2D[]; centre: Point2D; width: number }[] = [];
      for (const edge of [-1, 1] as const) {
        for (const slot of gableSlotPositions()) {
          const along = slot.distance;
          const px = edge * L.gableHalfBase * (along / edgeLen);
          const py = L.gableApex * (1 - along / edgeLen);
          const nx = edge * sinP;
          const ny = cosP;
          const ux = -edge * cosP;
          const uy = sinP;
          const baseX = px - nx * 1.5;
          const baseY = py - ny * 1.5;
          const tipX = px + nx * (gableTabLen - 1.5);
          const tipY = py + ny * (gableTabLen - 1.5);
          const hw = slot.width / 2;
          const poly = cleanPolygon([
            [baseX - ux * hw, baseY - uy * hw],
            [baseX + ux * hw, baseY + uy * hw],
            [tipX + ux * hw, tipY + uy * hw],
            [tipX - ux * hw, tipY - uy * hw],
          ]);
          out.push({
            edge,
            poly,
            centre: [(baseX + tipX) / 2, (baseY + tipY) / 2],
            width: slot.width,
          });
        }
      }
      return out;
    };

    const buildGable = (side: 'left' | 'right'): Part2D => {
      const origin: V3 = [side === 'left' ? -L.gableX : L.gableX, L.wallTop, 0];
      const rotation: V3 = eulerFromFrame([0, 0, 1], [0, 1, 0]);
      const gb = L.gableHalfBase;
      const apex = L.gableApex;
      const rearX = -(L.depth / 2 + o.eaveOverhang * Math.cos(L.pitchRad));
      const rearY = -o.eaveOverhang * Math.sin(L.pitchRad);
      const triangle: Point2D[] = [
        [-gb, 0],
        [gb, 0],
        [0, apex],
      ];
      const pivotLocal: Point2D = [rearX, rearY];
      const neck = thickSegment([0, 0], pivotLocal, 9);
      const ear = circlePoints(pivotLocal[0], pivotLocal[1], 6, 32);
      const tabs = gableTabs();
      const outer = unionShapes([triangle, neck, ear, ...tabs.map((tab) => tab.poly)])[0] ?? triangle;

      const holes: Contour2D[] = [];
      // Circular 4-pane attic window.
      const atticR = Math.min(17, apex * 0.34);
      const atticCy = Math.max(atticR + 4, apex * 0.42);
      if (o.atticWindowShape !== 'none') {
        const panes =
          o.atticWindowShape === 'round'
            ? circlePanePolys(0, atticCy, atticR, mullion)
            : windowPanePolys(0, atticCy, atticR * 2, atticR * 2, true, mullion);
        panes.forEach((pane, i) =>
          holes.push({
            id: `hb-gable-${side}-attic-${i}`,
            points: canonicalHoleWinding(pane),
            isHole: true,
            closed: true,
            layer: 'cut',
          })
        );
      }
      holes.push({
        id: `hb-gable-${side}-hinge-hole`,
        points: canonicalHoleWinding(circlePoints(pivotLocal[0], pivotLocal[1], (t + 1) / 2, 32)),
        isHole: true,
        closed: true,
        layer: 'cut',
      });
      const part = buildPanelPart({
        id: `hb-gable-${side}`,
        name: `Gable End — ${side}`,
        nameAr: side === 'left' ? 'مثلث جانبي — يسار' : 'مثلث جانبي — يمين',
        thickness: t,
        outer,
        holes,
        engravings: [
          {
            id: `hb-gable-${side}-attic-guide`,
            points: circlePoints(0, atticCy, atticR + 3.5, 48),
            isHole: false,
            closed: true,
          },
        ],
        meta: {
          hingeGroupId: 'house-roof-lid',
          hingePivotWorld: L.hingePivot,
          hingeAxis: L.hingeAxis,
          maxOpenAngleDeg: L.hingeMaxAngleDeg,
          hingeDirection: -1,
        },
      });
      placeAtLocalOrigin(part, origin, rotation);
      parts.push(part);
      return part;
    };
    const gableLeft = buildGable('left');
    const gableRight = buildGable('right');

    // Gable tabs → roof slot records (angled through-joints).
    const tabs = gableTabs();
    for (const gablePart of [gableLeft, gableRight]) {
      for (const tab of tabs) {
        const roofPart = tab.edge > 0 ? roofFront : roofBack;
        const raw = partLocalToWorld(gablePart, tab.centre);
        // The gable mid-plane and the roof mid-plane intersect in a line; the
        // pair centre must lie exactly on that line or the world audit sees a
        // half-thickness projection error.
        const world = partLocalToWorld(roofPart, partWorldToLocal(roofPart, raw));
        register(
          'angled',
          gablePart,
          roofPart,
          world,
          tab.width,
          gableTabLen,
          t,
          `hb-j-gable-${gablePart.id}-${tab.edge > 0 ? 'f' : 'b'}-${Math.round(tab.centre[0] * 10)}`
        );
      }
    }
  }

  /* ── 7. Front swinging hasp latch (preset 1) ───────────────────────────── */
  if (o.preset === 'hinged_gift_house' && o.includeFrontLatch) {
    const pivot = L.latchPivot;
    const bracketRotation: V3 = eulerFromFrame([1, 0, 0], [0, 1, 0]);
    // Bracket local origin = pivot; plate 20 wide, from y=-6 to y=+8,
    // with a vertical tab 18 wide rising through the sloped roof.
    const bracketOuter: Point2D[] = [
      [-10, -6],
      [10, -6],
      [10, 8],
      [-10, 8],
    ];
    const tabLen = (L.ridgeProjection + 0.6);
    const bracketTab = rectPts(-9, 8, 18, tabLen + 6);
    const bracketPart = buildPanelPart({
      id: 'hb-latch-bracket',
      name: 'Hasp Latch Bracket',
      nameAr: 'حاملة القفل الأمامي',
      thickness: t,
      outer: unionShapes([bracketOuter, bracketTab])[0] ?? bracketOuter,
      holes: [
        {
          id: 'hb-latch-bracket-pivot',
          points: canonicalHoleWinding(circlePoints(0, 0, (t + 1.2) / 2, 32)),
          isHole: true,
          closed: true,
          layer: 'cut',
        },
      ],
      meta: {
        hingeGroupId: 'house-roof-lid',
        hingePivotWorld: L.hingePivot,
        hingeAxis: L.hingeAxis,
        maxOpenAngleDeg: L.hingeMaxAngleDeg,
        hingeDirection: -1,
      },
    });
    // The bracket hangs from the roof's front eave, in front of the wall.
    placeAtLocalOrigin(bracketPart, [pivot[0], pivot[1], pivot[2]], bracketRotation);
    parts.push(bracketPart);

    // Register the bracket tab through the sloped roof. The mating point is the
    // exact intersection of the bracket's z-plane and the roof's mid-plane.
    const roofSlotLy = -pivot[2] / Math.cos(L.pitchRad);
    register(
      'angled',
      bracketPart,
      roofFront,
      partLocalToWorld(roofFront, [0, roofSlotLy]),
      18,
      tabLen,
      L.ridgeProjection,
      'hb-j-latch-bracket-roof'
    );

    const barRotation: V3 = eulerFromFrame([1, 0, 0], [0, 1, 0]);
    const barLength = 26;
    const barSlotW = t + 1.2;
    // Deep enough that the full staple strip (y 115.6–127.6) clears the bar.
    const barSlotDepth = 20;
    const barOuter: Point2D[] = [
      [-5, 0],
      [5, 0],
      [5, -barLength],
      [-5, -barLength],
    ];
    const slotPts = rectPts(-barSlotW / 2, -barLength - 1, barSlotW, barSlotDepth + 1);
    const barPieces = differenceShapes([barOuter], [slotPts]);
    const barPart = buildPanelPart({
      id: 'hb-latch-bar',
      name: 'Swinging Hasp Bar',
      nameAr: 'قضيب القفل المتأرجح',
      thickness: t,
      outer: barPieces[0] ?? barOuter,
      holes: [
        {
          id: 'hb-latch-bar-pivot',
          points: canonicalHoleWinding(circlePoints(0, 0, (t + 1.2) / 2, 32)),
          isHole: true,
          closed: true,
          layer: 'cut',
        },
      ],
      meta: {
        hingeGroupId: 'house-latch',
        hingeParentGroupId: 'house-roof-lid',
        hingePivotWorld: [pivot[0], pivot[1], pivot[2] + 6],
        hingeAxis: [0, 0, 1],
        maxOpenAngleDeg: 90,
        hingeDirection: 1,
      },
    });
    placeAtLocalOrigin(barPart, [pivot[0], pivot[1], pivot[2] + 6], barRotation);
    parts.push(barPart);

    // Wooden pin through bracket + bar (a flat key so it can be laser cut).
    // Cross-section t·0.75 × t fits through the Ø(t + 1.2) holes.
    const pinCenterZ = pivot[2] + 5;
    const pinRotation: V3 = eulerFromFrame([0, 0, 1], [1, 0, 0]);
    const pinPart = buildPanelPart({
      id: 'hb-latch-pin',
      name: 'Wooden Latch Pin',
      nameAr: 'مسمار القفل الخشبي',
      thickness: t,
      outer: roundedRectPoints(-5, -(t * 0.36), 10, t * 0.72, t * 0.28, 8),
      meta: {
        hingeGroupId: 'house-latch',
        hingeParentGroupId: 'house-roof-lid',
        hingePivotWorld: [pivot[0], pivot[1], pinCenterZ],
        hingeAxis: [0, 0, 1],
        maxOpenAngleDeg: 90,
        hingeDirection: 1,
      },
    });
    placeAtLocalOrigin(pinPart, [pivot[0], pivot[1], pinCenterZ], pinRotation);
    parts.push(pinPart);

    // Protruding wooden staple through the front wall + wall joint record.
    const stapleWorld = L.stapleCenter;
    const stapleRotation: V3 = eulerFromFrame([0, 0, 1], [0, 1, 0]);
    const stapleLength = 24;
    const staplePart = buildPanelPart({
      id: 'hb-latch-staple',
      name: 'Protruding Wooden Staple',
      nameAr: 'عرشور القفل الخشبي',
      thickness: t,
      outer: roundedRectPoints(-stapleLength / 2, -6, stapleLength, 12, 3, 8),
      holes: [
        {
          id: 'hb-latch-staple-hole',
          points: canonicalHoleWinding(circlePoints(7, 0, 2.4, 24)),
          isHole: true,
          closed: true,
          layer: 'cut',
        },
      ],
    });
    placeAtLocalOrigin(staplePart, [stapleWorld[0], stapleWorld[1], stapleWorld[2] + 2], stapleRotation);
    parts.push(staplePart);
    const frontWall = wallParts['hb-wall-front'];
    if (frontWall) {
      register('mortise', staplePart, frontWall, [0, stapleWorld[1], frontZ], t, t, t, 'hb-j-staple-wall');
    }
  }

  /* ── 8. Hinge keeper rings + side-wall lugs (preset 1) ─────────────────── */
  if (o.preset === 'hinged_gift_house') {
    for (const side of ['left', 'right'] as const) {
      const x = side === 'left' ? -(L.width / 2 - t / 2) : L.width / 2 - t / 2;
      const ring = buildPanelPart({
        id: `hb-hinge-ring-${side}`,
        name: `Hinge Keeper Ring — ${side}`,
        nameAr: side === 'left' ? 'حلقة مفصل — يسار' : 'حلقة مفصل — يمين',
        thickness: t,
        outer: circlePoints(0, 0, 6, 32),
        holes: [
          {
            id: `hb-hinge-ring-${side}-bore`,
            points: canonicalHoleWinding(circlePoints(0, 0, (t + 1) / 2, 32)),
            isHole: true,
            closed: true,
            layer: 'cut',
          },
        ],
      });
      const rotation: V3 = eulerFromFrame([0, 0, 1], [0, 1, 0]);
      placeAtLocalOrigin(ring, [x + (side === 'left' ? -t / 2 - 0.4 : t / 2 + 0.4), L.hingePivot[1], L.hingePivot[2]], rotation);
      parts.push(ring);
    }
  }

  /* ── 9. Raised acrylic overlays ────────────────────────────────────────── */
  const aT = L.overlayThickness;
  const overlayOffset = t / 2 + aT / 2 + 0.15;


  const addWindowOverlay = (
    wall: WallBuild,
    win: { cx: number; cy: number; w: number; h: number; arch: boolean },
    idx: number
  ) => {
    const wallPart = wallParts[wall.id];
    if (!wallPart) return;
    const frameOuter = win.arch
      ? archOutline(win.cx, win.cy - win.h / 2 - 3, win.w + 6, win.h + 6)
      : roundedRectPoints(win.cx - win.w / 2 - 3, win.cy - win.h / 2 - 3, win.w + 6, win.h + 6, 3, 8);
    const panes = windowPanePolys(win.cx, win.cy, win.w, win.h, win.arch, mullion);
    const part = buildPanelPart({
      id: `hb-win-frame-${wall.id.replace('hb-wall-', '').replace('hb-gable-', '')}-${idx}`,
      name: 'Protruding Acrylic Window Frame',
      nameAr: 'إطار نافذة أكريليك بارز',
      thickness: aT,
      outer: frameOuter,
      holes: panes.map((pane, i) => ({
        id: `pane-${i}`,
        points: canonicalHoleWinding(pane),
        isHole: true,
        closed: true,
        layer: 'cut',
      })),
      extrudeDepth: aT,
      material: 'acrylic',
    });
    repositionOverlayOnWall(part, wall);
    parts.push(part);
  };

  if (o.includeWindowFrames) {
    for (const { wall } of overlayFramesFor) {
      wall.windows.forEach((win, i) => addWindowOverlay(wall, win, i));
    }
  }

  // Arched door overlay frame (preset 1).
  if (o.preset === 'hinged_gift_house') {
    const frontWallPart = wallParts['hb-wall-front'];
    if (frontWallPart) {
      const W = L.width;
      const doorW = Math.min(58, W * 0.26);
      const doorH = Math.min(96, L.wallHeight * 0.68);
      const frame = archOutline(W / 2, 10 - 4, doorW + 8, doorH + 8);
      const hole = archOutline(W / 2, 10, doorW, doorH);
      const part = buildPanelPart({
        id: 'hb-door-frame',
        name: 'Arched Door Overlay Frame',
        nameAr: 'إطار الباب المقوّس البارز',
        thickness: aT,
        outer: frame,
        holes: [{ id: 'hb-door-frame-bore', points: canonicalHoleWinding(hole), isHole: true, closed: true, layer: 'cut' }],
        extrudeDepth: aT,
        material: 'acrylic',
      });
      const wall = wallSpecs['hb-wall-front'];
      if (wall) repositionOverlayOnWall(part, wall);
      parts.push(part);
    }

    // Decorative white padlock silhouette around the staple.
    if (o.includeFrontLatch) {
      const frontWallPart = wallParts['hb-wall-front'];
      if (frontWallPart) {
        const cx = L.width / 2;
        const cy = L.wallHeight - 26;
        const body = roundedRectPoints(cx - 14, cy - 16, 28, 26, 6, 10);
        const shackle = [
          ...arcPoints(cx, cy + 10, 9, 0, 180, 24).map(([x, y]) => [x, y + 0] as Point2D),
        ];
        const outer = unionShapes([body, ...shackle.map((_, i) => thickSegment(shackle[i], shackle[(i + 1) % shackle.length], 4))])[0] ?? body;
        // Bore tall enough that the protruding staple passes cleanly through.
        const bore = roundedRectPoints(cx - 9, cy - 11, 18, 22, 4, 8);
        const part = buildPanelPart({
          id: 'hb-padlock-decor',
          name: 'White Padlock Silhouette',
          nameAr: 'زخرفة القفل الأبيض',
          thickness: aT,
          outer,
          holes: [
            {
              id: 'hb-padlock-bore',
              points: canonicalHoleWinding(bore),
              isHole: true,
              closed: true,
              layer: 'cut',
            },
          ],
          extrudeDepth: aT,
          material: 'acrylic',
        });
        const wall = wallSpecs['hb-wall-front'];
        if (wall) repositionOverlayOnWall(part, wall);
        parts.push(part);
      }
    }
  }

  function repositionOverlayOnWall(part: Part2D, wall: WallBuild): void {
    const b = part.bounds;
    const cx = (b.minX + b.maxX) / 2;
    const cy = (b.minY + b.maxY) / 2;
    const off = rotateLocalToWorld([cx, cy, 0], wall.rotation);
    part.assemblyTransform = {
      position: [
        wall.origin[0] + off[0] + wall.outward[0] * overlayOffset,
        wall.origin[1] + off[1] + wall.outward[1] * overlayOffset,
        wall.origin[2] + off[2] + wall.outward[2] * overlayOffset,
      ],
      rotation: wall.rotation,
      normal: wall.outward,
    };
  }

  // Ornate attic rings on preset 1 gables.
  if (o.preset === 'hinged_gift_house' && o.atticWindowShape !== 'none' && o.includeWindowFrames) {
    for (const side of ['left', 'right'] as const) {
      const gable = wallParts[`hb-gable-${side}`];
      if (!gable) continue;
      const gableT = gable.assemblyTransform;
      if (!gableT) continue;
      const atticR = Math.min(17, L.gableApex * 0.34);
      const atticCy = Math.max(atticR + 4, L.gableApex * 0.42);
      const rotation: V3 = eulerFromFrame([0, 0, 1], [0, 1, 0]);
      const origin: V3 = [side === 'left' ? -L.gableX : L.gableX, L.wallTop, 0];
      const part = buildPanelPart({
        id: `hb-attic-ring-${side}`,
        name: 'Ornate Attic Window Ring',
        nameAr: 'حلقة نافذة علوية مزخرفة',
        thickness: aT,
        outer: ornateRing(0, atticCy, atticR),
        holes: [
          {
            id: `hb-attic-ring-${side}-bore`,
            points: canonicalHoleWinding(circlePoints(0, atticCy, atticR, 48)),
            isHole: true,
            closed: true,
            layer: 'cut',
          },
        ],
        extrudeDepth: aT,
        material: 'acrylic',
      });
      placeAtLocalOrigin(
        part,
        origin,
        rotation,
        (side === 'left' ? 1 : -1) * (t / 2 + aT / 2 + 0.15)
      );
      parts.push(part);
    }
  }

  // Preset 2 attic window overlays (arched white acrylic frames).
  if (o.preset === 'illuminated_photo_house' && o.includeWindowFrames && o.atticWindowShape !== 'none') {
    const W = L.width;
    const apexH = Math.max(20, (W / 2 - 0.5 / Math.tan(L.pitchRad)) * Math.tan(L.pitchRad));
    const atticCy = L.wallHeight + Math.min(30, apexH * 0.45);
    const atticW = Math.min(36, W * 0.22);
    const atticH = Math.min(34, apexH * 0.55);
    for (const side of ['front', 'back'] as const) {
      const wall = wallSpecs[`hb-gable-${side}`];
      if (!wall) continue;
      const outer = archOutline(W / 2, atticCy - atticH / 2 - 3, atticW + 6, atticH + 6);
      const hole = archOutline(W / 2, atticCy - atticH / 2, atticW, atticH);
      const part = buildPanelPart({
        id: `hb-attic-frame-${side}`,
        name: `Attic Window Overlay Frame — ${side}`,
        nameAr: side === 'front' ? 'إطار النافذة العلوية — أمامي' : 'إطار النافذة العلوية — خلفي',
        thickness: aT,
        outer,
        holes: [
          {
            id: `hb-attic-frame-${side}-bore`,
            points: canonicalHoleWinding(hole),
            isHole: true,
            closed: true,
            layer: 'cut',
          },
        ],
        extrudeDepth: aT,
        material: 'acrylic',
      });
      repositionOverlayOnWall(part, wall);
      parts.push(part);
    }
  }

  /* ── 10. Raised roof script + accent hearts ────────────────────────────── */
  const roofTextSize = Math.max(8, Math.min(26, L.roofSlopeLen * 0.16));
  const addRoofText = (side: 'front' | 'back') => {
    if (o.roofTextMode === 'none') return;
    if (o.roofTextMode === 'front' && side !== 'front') return;
    const text = o.roofText.trim();
    if (!text) return;
    const shape = raisedTextShape(text, roofTextSize);
    if (shape.outers.length === 0) return;
    const slot = roofHolePlan[side];
    const cy = slot ? -L.roofSlopeLen + 18 : -L.roofSlopeLen * 0.62;
    const maxTextW = L.ridgeLen * 0.68;
    const maxTextH = Math.max(10, L.roofSlopeLen * 0.22);
    const all = [...shape.outers, ...shape.holes].flat();
    const b = boundsOf(all);
    const s = Math.min(maxTextW / Math.max(1e-6, b.width), maxTextH / Math.max(1e-6, b.height));
    const mx = (b.minX + b.maxX) / 2;
    const my = (b.minY + b.maxY) / 2;
    const map = (pts: Point2D[]): Point2D[] =>
      cleanPolygon(pts.map(([x, y]) => [0 + (x - mx) * s, cy + (y - my) * s] as Point2D));
    const mappedOuters = shape.outers.map(map);
    const mappedHoles = shape.holes.map(map);
    const rotation = roofFrames[side].rotation;
    mappedOuters.forEach((outer, i) => {
      const ownHoles = mappedHoles.filter((h) => pointInPoly(h[0], outer));
      const part = buildPanelPart({
        id: `hb-roof-text-${side}${mappedOuters.length > 1 ? `-${i}` : ''}`,
        name: 'Raised Roof Script',
        nameAr: 'عبارة السقف البارزة',
        thickness: aT,
        outer,
        holes: ownHoles.map((poly, hi) => ({
          id: `counter-${hi}`,
          points: canonicalHoleWinding(poly),
          isHole: true,
          closed: true,
          layer: 'cut',
        })),
        extrudeDepth: aT,
        material: 'acrylic',
      });
      placeAtLocalOrigin(part, roofFrames[side].origin, rotation, t / 2 + aT / 2 + 0.12);
      parts.push(part);
    });

    if (o.includeIntertwinedHearts) {
      const heartW = Math.min(20, L.ridgeLen * 0.12);
      for (const sign of [-1, 1]) {
        const hx = sign * (L.ridgeLen * 0.36);
        const heart = buildPanelPart({
          id: `hb-roof-heart-${side}-${sign < 0 ? 'a' : 'b'}`,
          name: 'Raised Roof Heart',
          nameAr: 'قلب بارز على السقف',
          thickness: aT,
          outer: heartPoints(hx, cy, heartW, heartW * 0.92, 64),
          extrudeDepth: aT,
          material: 'acrylic',
        });
        placeAtLocalOrigin(heart, roofFrames[side].origin, rotation, t / 2 + aT / 2 + 0.12);
        parts.push(heart);
      }
    }
  };
  addRoofText('front');
  addRoofText('back');

  /* ── 11. Photo retention bezel + preview-only pane (preset 2) ──────────── */
  if (o.preset === 'illuminated_photo_house') {
    for (const side of ['front', 'back'] as const) {
      const slot = roofHolePlan[side];
      if (!slot) continue;
      const wallT = L.thickness;
      const bezelOuter = roundedRectPoints(slot.cx - slot.w / 2 - 6, slot.cy - slot.h / 2 - 6, slot.w + 12, slot.h + 12, 12, 12);
      const tabs: Point2D[][] = [];
      const tabW = Math.max(10, t * 2.4);
      for (const sx of [-1, 1]) {
        for (const sy of [-1, 1]) {
          tabs.push(
            rectPts(
              slot.cx + sx * (slot.w / 2 + 4) - tabW / 2,
              slot.cy + sy * (slot.h / 2 + 4) - 3,
              tabW,
              6
            )
          );
        }
      }
      const retainer = buildPanelPart({
        id: `hb-photo-retainer-${side}`,
        name: 'Photo Retention Bezel',
        nameAr: 'برواز تثبيت الصورة',
        thickness: wallT,
        outer: unionShapes([bezelOuter, ...tabs])[0] ?? bezelOuter,
        holes: [
          {
            id: `hb-photo-retainer-${side}-opening`,
            points: canonicalHoleWinding(roundedRectPoints(slot.cx - slot.w / 2 - 1, slot.cy - slot.h / 2 - 1, slot.w + 2, slot.h + 2, 12, 12)),
            isHole: true,
            closed: true,
            layer: 'cut',
          },
        ],
        engravings: [
          {
            id: `hb-photo-retainer-${side}-glue`,
            points: roundedRectPoints(slot.cx - slot.w / 2 - 5, slot.cy - slot.h / 2 - 5, slot.w + 10, slot.h + 10, 12, 12),
            isHole: false,
            closed: true,
          },
        ],
        meta: { ledGlow: true },
      });
      placeAtLocalOrigin(retainer, roofFrames[side].origin, roofFrames[side].rotation, -(t / 2 + wallT / 2 + 0.15));
      retainer.meta = {
        ...(retainer.meta ?? {}),
        hingeGroupId: 'house-roof-lid',
        hingePivotWorld: L.hingePivot,
        hingeAxis: L.hingeAxis,
        maxOpenAngleDeg: L.hingeMaxAngleDeg,
        hingeDirection: -1,
      };
      parts.push(retainer);

      const pane = buildPanelPart({
        id: `hb-photo-pane-${side}`,
        name: 'Photo Diffuser Pane (3D only)',
        nameAr: 'لوح إضاءة الصورة (عرض ثلاثي الأبعاد فقط)',
        thickness: aT,
        outer: roundedRectPoints(slot.cx - slot.w / 2, slot.cy - slot.h / 2, slot.w, slot.h, 10, 12),
        extrudeDepth: aT,
        material: 'acrylic',
        renderOnly: true,
        meta: { ledGlow: true },
      });
      placeAtLocalOrigin(pane, roofFrames[side].origin, roofFrames[side].rotation, -(t / 2 + aT / 2 + 0.4));
      pane.meta = {
        ...(pane.meta ?? {}),
        hingeGroupId: 'house-roof-lid',
        hingePivotWorld: L.hingePivot,
        hingeAxis: L.hingeAxis,
        maxOpenAngleDeg: L.hingeMaxAngleDeg,
        hingeDirection: -1,
      };
      parts.push(pane);
    }
  }

  /* ── 12. Uploaded SVG ornaments (multi-svg-decor) ──────────────────────── */
  for (const [entryIndex, entry] of (o.decor ?? []).entries()) {
    if (!entry.contours || entry.contours.length === 0) continue;
    let contours = entry.contours.map((c) => cleanPolygon(c)).filter((c) => c.length >= 3);
    if (entry.mirrorX) contours = contours.map((c) => c.map(([x, y]) => [-x, y] as Point2D));
    if (entry.mirrorY) contours = contours.map((c) => c.map(([x, y]) => [x, -y] as Point2D));
    if (entry.rotationDeg) {
      const a = entry.rotationDeg * DEG;
      contours = contours.map((c) =>
        c.map(([x, y]) => [x * Math.cos(a) - y * Math.sin(a), x * Math.sin(a) + y * Math.cos(a)] as Point2D)
      );
    }
    if (entry.slot === 'roof_front' || entry.slot === 'roof_back') {
      const side = entry.slot === 'roof_front' ? 'front' : 'back';
      const frame = roofFrames[side];
      const cy = -L.roofSlopeLen * 0.55;
      const fitted = fitPolyList(contours, 0, cy, L.ridgeLen * 0.5, L.roofSlopeLen * 0.3);
      if (entry.mode === 'overlay_acrylic') {
        const part = buildPanelPart({
          id: `hb-decor-acrylic-${entryIndex}`,
          name: 'Uploaded Roof Ornament',
          nameAr: 'زخرفة سقف مرفوعة',
          thickness: aT,
          outer: fitted[0],
          holes: fitted.slice(1).map((poly, i) => ({
            id: `decor-hole-${i}`,
            points: canonicalHoleWinding(poly),
            isHole: true,
            closed: true,
            layer: 'cut',
          })),
          extrudeDepth: aT,
          material: 'acrylic',
        });
        placeAtLocalOrigin(part, frame.origin, frame.rotation, t / 2 + aT / 2 + 0.14);
        parts.push(part);
      } else {
        const roofPart = side === 'front' ? roofFront : roofBack;
        fitted.forEach((poly, i) => {
          roofPart.contours.push({
            id: `hb-decor-${side}-${entryIndex}-${i}`,
            points: entry.mode === 'cut' ? canonicalHoleWinding(poly) : sanitizePolygon(poly, { isHole: false }).points,
            isHole: entry.mode === 'cut',
            closed: true,
            layer: entry.mode === 'cut' ? 'cut' : 'engrave',
          });
        });
        roofPart.bounds = boundsOf(roofPart.contours.flatMap((c) => c.points));
      }
    } else if (entry.slot === 'front_gable' || entry.slot === 'door_panel') {
      // KEEP-OUT-AWARE PLACEMENT. The preset-1 front wall is fully occupied by
      // the door, the four windows and the latch staple, so the uploaded
      // facade ornament goes on the front ROOF slope's clear band near the
      // ridge. The preset-2 pentagon has a clear band above its quote.
      if (o.preset === 'hinged_gift_house') {
        const cy = -L.roofSlopeLen * 0.24;
        const frame = roofFrames.front;
        const fitted = fitPolyList(contours, 0, cy, L.ridgeLen * 0.42, L.roofSlopeLen * 0.14);
        if (entry.mode === 'overlay_acrylic') {
          const part = buildPanelPart({
            id: `hb-decor-acrylic-${entryIndex}`,
            name: 'Uploaded Front Ornament',
            nameAr: 'زخرفة الواجهة الأمامية المرفوعة',
            thickness: aT,
            outer: fitted[0],
            holes: fitted.slice(1).map((poly, i) => ({
              id: `decor-hole-${i}`,
              points: canonicalHoleWinding(poly),
              isHole: true,
              closed: true,
              layer: 'cut',
            })),
            extrudeDepth: aT,
            material: 'acrylic',
          });
          placeAtLocalOrigin(part, frame.origin, frame.rotation, t / 2 + aT / 2 + 0.14);
          parts.push(part);
        } else {
          fitted.forEach((poly, i) => {
            roofFront.contours.push({
              id: `hb-decor-front-${entryIndex}-${i}`,
              points: entry.mode === 'cut' ? canonicalHoleWinding(poly) : sanitizePolygon(poly, { isHole: false }).points,
              isHole: entry.mode === 'cut',
              closed: true,
              layer: entry.mode === 'cut' ? 'cut' : 'engrave',
            });
          });
          roofFront.bounds = boundsOf(roofFront.contours.flatMap((c) => c.points));
        }
        continue;
      }
      const wall = wallParts['hb-gable-front'];
      if (!wall) continue;
      const cy = L.wallHeight * 0.88;
      const fitted = fitPolyList(contours, L.width / 2, cy, L.width * 0.34, L.wallHeight * 0.075);
      if (entry.mode === 'overlay_acrylic') {
        const build = wallSpecs[wall.id];
        const part = buildPanelPart({
          id: `hb-decor-acrylic-${entryIndex}`,
          name: 'Uploaded Facade Ornament',
          nameAr: 'زخرفة واجهة مرفوعة',
          thickness: aT,
          outer: fitted[0],
          holes: fitted.slice(1).map((poly, i) => ({
            id: `decor-hole-${i}`,
            points: canonicalHoleWinding(poly),
            isHole: true,
            closed: true,
            layer: 'cut',
          })),
          extrudeDepth: aT,
          material: 'acrylic',
        });
        if (build) repositionOverlayOnWall(part, build);
        parts.push(part);
      } else {
        fitted.forEach((poly, i) => {
          wall.contours.push({
            id: `hb-decor-front-${entryIndex}-${i}`,
            points: entry.mode === 'cut' ? canonicalHoleWinding(poly) : sanitizePolygon(poly, { isHole: false }).points,
            isHole: entry.mode === 'cut',
            closed: true,
            layer: entry.mode === 'cut' ? 'cut' : 'engrave',
          });
        });
        wall.bounds = boundsOf(wall.contours.flatMap((c) => c.points));
      }
    }
  }

  attachJointRecords(parts, records);
  return parts;
}

/** Convenience alias matching the other native generators. */
export const houseGiftBoxGeneratorFactory = houseGiftBoxGenerator;
