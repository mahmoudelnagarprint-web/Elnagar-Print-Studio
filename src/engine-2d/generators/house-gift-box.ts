/**
 * HouseGiftBox — native parametric «مولد بوكس وأباجورة البيت الخشبي» generator.
 *
 * Overhauled architecture (V2):
 *   • FOUR accurate roof-opening modes with real 3-D hinge math:
 *       rear_hinged_full  — one rigid gable lid on the rear eave line
 *       ridge_dual_wings  — two independent gullwing slopes on flanking ridge axes
 *       ridge_single_wing — fixed back slope, front slope on a ridge pin
 *       lift_off          — rigid vertical lift with locator stops
 *   • Every fixed interface is a SmartJoineryEngine tab ↔ through-mortise pair
 *     (strict 1:1: thickness 2.6 mm, kerf 0, clearance 0). Moving hinges use
 *     isolated swing clearances only.
 *   • Convex scalloped eaves (`scalloped_oval` / `scalloped_round`), zero-gap
 *     mitered ridge, full window/door/attic style libraries, stencil-safe
 *     quotes, welded twin-heart rings, engraved shingles/siding, top collar,
 *     carry handle and an optional miniature wall lantern.
 *   • Overlays inherit the exact hinge/lift group of the slope they sit on.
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

/* ══════════════════════════════════════════════════════════════════════════ */
/*  Public contract                                                          */
/* ══════════════════════════════════════════════════════════════════════════ */

export type HouseGiftBoxPresetId = 'hinged_gift_house' | 'illuminated_photo_house';
export type HouseRoofTextMode = 'both' | 'front' | 'none';
export type HousePhotoRoofSide = 'front' | 'both' | 'none';
export type HouseLampMountMode = 'tealight_38mm' | 'socket_28mm' | 'usb_strip' | 'none';
export type HouseEaveStyle = 'straight' | 'scalloped_oval' | 'scalloped_round';
export type HouseRoofAccess = 'rear_hinged_full' | 'ridge_dual_wings' | 'ridge_single_wing' | 'lift_off';
export type HouseWindowStyle =
  | 'rect_4pane'
  | 'arched_4pane'
  | 'shuttered_rect'
  | 'round_sunburst'
  | 'arched_sunburst'
  | 'heart';
export type HouseDoorStyle =
  | 'arched_classic'
  | 'arched_heart_window'
  | 'rect_panel'
  | 'french_tall'
  | 'none';
export type HouseAtticWindowStyle = 'round_4pane' | 'arched_4pane' | 'arched_sunburst' | 'heart' | 'none';
/** @deprecated legacy alias kept for saved projects. */
export type HouseAtticWindowShape = HouseAtticWindowStyle | 'round' | 'arch';
export type HouseFinishScheme = 'rose_white' | 'black_white' | 'natural_walnut';
export type HouseRoofShinglePattern = 'none' | 'rounded_scales' | 'hex_tiles';
export type HouseWallEngraveStyle = 'none' | 'bricks' | 'vertical_siding' | 'timber_frame';
export type HouseDecorSlot = 'front_gable' | 'roof_front' | 'roof_back' | 'door_panel';

export interface HouseDecorEntry {
  slot: HouseDecorSlot;
  source: 'preset' | 'custom_svg';
  presetId?: string;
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
  preset?: HouseGiftBoxPresetId;
  thickness?: number;
  width?: number;
  depth?: number;
  wallHeight?: number;
  roofPitchDeg?: number;
  baseOverhang?: number;
  eaveOverhang?: number;
  windowRows?: 1 | 2;
  windowStyle?: HouseWindowStyle;
  doorStyle?: HouseDoorStyle;
  atticWindowStyle?: HouseAtticWindowStyle;
  /** Legacy field accepted from old saves. */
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
  /** New commercial reference features. */
  hasCarryHandle?: boolean;
  roofShinglePattern?: HouseRoofShinglePattern;
  wallEngraveStyle?: HouseWallEngraveStyle;
  hasWallLantern?: boolean;
  hasTopCollar?: boolean;
  /** PREVIEW ONLY. */
  showLedPreview?: boolean;
  finishScheme?: HouseFinishScheme;
  decor?: HouseDecorEntry[];
  joinery?: Partial<JoineryConfig>;
}

export type HouseGiftBoxUiState = Omit<HouseGiftBoxOptions, 'thickness' | 'joinery'>;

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
      'بيت خشبي بسقف جملوني مفصلي من الخلف أو ضلفتين مستقلتين من القمة، قفل أمامي خشبي متأرجح، قاعدة مدرجة بألسنة عبرية، نوافذ وأبواب بأشكال متعددة وإطارات أكريليك بارزة.',
    descEn:
      'Wooden cottage gift box with a rear-hinged or independent gullwing roof, a swinging wooden hasp latch, a flanged through-mortise base, selectable window/door styles and protruding acrylic frames.',
  },
  {
    id: 'illuminated_photo_house',
    ar: 'أباجورة البيت المضيئة بصورة',
    en: 'Illuminated Photo Cottage Lamp',
    descAr:
      'أباجورة كوخ مضيئة: سقف مموّج بفتحة صورة مع برواز تثبيت داخلي، أبواب ونوافذ مفرّغة بإطارات أكريليك، حلقة تقوية داخلية، مقبض حمل اختياري وقاعدة بشمعة LED.',
    descEn:
      'Backlit cottage lamp: scalloped roof with a glazed photo window and inner retention bezel, stencil-safe facade quote, acrylic window frames, an internal stiffening collar, an optional carry handle and an LED base.',
  },
]);

type PresetDefaults = Required<
  Pick<
    HouseGiftBoxOptions,
    | 'width' | 'depth' | 'wallHeight' | 'roofPitchDeg' | 'baseOverhang' | 'eaveOverhang'
    | 'windowRows' | 'windowStyle' | 'doorStyle' | 'atticWindowStyle'
    | 'includeWindowFrames' | 'includeFrontLatch' | 'includeIntertwinedHearts'
    | 'roofTextMode' | 'roofText' | 'facadeText' | 'roofPhotoSide' | 'eaveStyle'
    | 'roofAccess' | 'lampMountMode' | 'includeCordNotch' | 'hasCarryHandle'
    | 'roofShinglePattern' | 'wallEngraveStyle' | 'hasWallLantern' | 'hasTopCollar'
    | 'showLedPreview' | 'finishScheme'
  >
>;

export const HOUSE_GIFT_BOX_PRESET_DEFAULTS: Record<HouseGiftBoxPresetId, PresetDefaults> = {
  hinged_gift_house: {
    width: 240,
    depth: 200,
    wallHeight: 145,
    roofPitchDeg: 38,
    baseOverhang: 10,
    eaveOverhang: 10,
    windowRows: 2,
    windowStyle: 'arched_4pane',
    doorStyle: 'arched_classic',
    atticWindowStyle: 'round_4pane',
    includeWindowFrames: true,
    includeFrontLatch: true,
    includeIntertwinedHearts: true,
    roofTextMode: 'both',
    roofText: "Happy Valentine's Day",
    facadeText: 'LOVE NEVER FAILS',
    roofPhotoSide: 'none',
    eaveStyle: 'straight',
    roofAccess: 'rear_hinged_full',
    lampMountMode: 'none',
    includeCordNotch: false,
    hasCarryHandle: false,
    roofShinglePattern: 'none',
    wallEngraveStyle: 'none',
    hasWallLantern: false,
    hasTopCollar: false,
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
    windowStyle: 'arched_4pane',
    doorStyle: 'french_tall',
    atticWindowStyle: 'arched_4pane',
    includeWindowFrames: true,
    includeFrontLatch: false,
    includeIntertwinedHearts: true,
    roofTextMode: 'none',
    roofText: 'بيتنا الحلو',
    facadeText: 'LOVE NEVER FAILS',
    roofPhotoSide: 'front',
    eaveStyle: 'scalloped_oval',
    roofAccess: 'ridge_dual_wings',
    lampMountMode: 'tealight_38mm',
    includeCordNotch: true,
    hasCarryHandle: false,
    roofShinglePattern: 'none',
    wallEngraveStyle: 'none',
    hasWallLantern: false,
    hasTopCollar: true,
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

const ATTIC_ALIASES: Record<string, HouseAtticWindowStyle> = {
  round: 'round_4pane',
  arch: 'arched_4pane',
  round_4pane: 'round_4pane',
  arched_4pane: 'arched_4pane',
  arched_sunburst: 'arched_sunburst',
  heart: 'heart',
  none: 'none',
};

const WINDOW_STYLES: readonly HouseWindowStyle[] = [
  'rect_4pane', 'arched_4pane', 'shuttered_rect', 'round_sunburst', 'arched_sunburst', 'heart',
];
const DOOR_STYLES: readonly HouseDoorStyle[] = [
  'arched_classic', 'arched_heart_window', 'rect_panel', 'french_tall', 'none',
];
const EAVE_STYLES: readonly HouseEaveStyle[] = ['straight', 'scalloped_oval', 'scalloped_round'];
const ROOF_MODES: readonly HouseRoofAccess[] = ['rear_hinged_full', 'ridge_dual_wings', 'ridge_single_wing', 'lift_off'];

const pickEnum = <T extends string>(value: unknown, allowed: readonly T[], fallback: T): T =>
  typeof value === 'string' && (allowed as readonly string[]).includes(value) ? (value as T) : fallback;

/** Resolve every option against the preset defaults. */
export function resolveHouseGiftBoxOptions(options: HouseGiftBoxOptions = {}) {
  const preset: HouseGiftBoxPresetId =
    options.preset === 'illuminated_photo_house' ? 'illuminated_photo_house' : 'hinged_gift_house';
  const p = HOUSE_GIFT_BOX_PRESET_DEFAULTS[preset];
  const num = (v: unknown, fallback: number, lo: number, hi: number) =>
    clamp(Number.isFinite(v as number) ? (v as number) : fallback, lo, hi);
  const atticStyle = ATTIC_ALIASES[String(options.atticWindowStyle ?? options.atticWindowShape ?? p.atticWindowStyle)] ?? p.atticWindowStyle;
  return {
    preset,
    thickness: num(options.thickness, 2.6, 2.0, 6.0),
    width: num(options.width, p.width, 120, 360),
    depth: num(options.depth, p.depth, 100, 320),
    wallHeight: num(options.wallHeight, p.wallHeight, 70, 240),
    roofPitchDeg: num(options.roofPitchDeg, p.roofPitchDeg, 25, 52),
    baseOverhang: num(options.baseOverhang, p.baseOverhang, 0, 30),
    eaveOverhang: num(options.eaveOverhang, p.eaveOverhang, 0, 35),
    windowRows: (options.windowRows === 1 ? 1 : 2) as 1 | 2,
    windowStyle: pickEnum(options.windowStyle, WINDOW_STYLES, p.windowStyle),
    doorStyle: pickEnum(options.doorStyle, DOOR_STYLES, p.doorStyle),
    atticWindowStyle: atticStyle,
    includeWindowFrames: options.includeWindowFrames ?? p.includeWindowFrames,
    includeFrontLatch: options.includeFrontLatch ?? p.includeFrontLatch,
    includeIntertwinedHearts: options.includeIntertwinedHearts ?? p.includeIntertwinedHearts,
    roofTextMode: pickEnum(options.roofTextMode, ['both', 'front', 'none'] as const, p.roofTextMode),
    roofText: String(options.roofText ?? p.roofText ?? ''),
    facadeText: String(options.facadeText ?? p.facadeText ?? ''),
    coupleNames: String(options.coupleNames ?? ''),
    roofPhotoSide: pickEnum(options.roofPhotoSide, ['front', 'both', 'none'] as const, p.roofPhotoSide),
    eaveStyle: pickEnum(options.eaveStyle, EAVE_STYLES, p.eaveStyle),
    roofAccess: pickEnum(options.roofAccess, ROOF_MODES, p.roofAccess),
    lampMountMode: pickEnum(options.lampMountMode, ['tealight_38mm', 'socket_28mm', 'usb_strip', 'none'] as const, p.lampMountMode),
    includeCordNotch: options.includeCordNotch ?? p.includeCordNotch,
    hasCarryHandle: options.hasCarryHandle ?? p.hasCarryHandle,
    roofShinglePattern: pickEnum(options.roofShinglePattern, ['none', 'rounded_scales', 'hex_tiles'] as const, p.roofShinglePattern),
    wallEngraveStyle: pickEnum(options.wallEngraveStyle, ['none', 'bricks', 'vertical_siding', 'timber_frame'] as const, p.wallEngraveStyle),
    hasWallLantern: options.hasWallLantern ?? p.hasWallLantern,
    hasTopCollar: options.hasTopCollar ?? p.hasTopCollar,
    showLedPreview: options.showLedPreview ?? p.showLedPreview,
    finishScheme: pickEnum(options.finishScheme, ['rose_white', 'black_white', 'natural_walnut'] as const, p.finishScheme),
    decor: options.decor ?? [],
  };
}

export type HouseGiftBoxResolved = ReturnType<typeof resolveHouseGiftBoxOptions>;

/* ────────────────────────────────────────────────────────────────────────── */
/*  Derived layout                                                           */
/* ────────────────────────────────────────────────────────────────────────── */

export interface HouseHingeSpec {
  groupId: string;
  pivot: [number, number, number];
  axis: [number, number, number];
  direction: 1 | -1;
  maxAngleDeg: number;
}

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
  roofAccess: HouseRoofAccess;
  eaveStyle: HouseEaveStyle;
  windowStyle: HouseWindowStyle;
  doorStyle: HouseDoorStyle;
  atticWindowStyle: HouseAtticWindowStyle;
  baseWidth: number;
  baseDepth: number;
  baseTop: number;
  wallTop: number;
  peak: number;
  ridgeY: number;
  slopeRun: number;
  slopeLen: number;
  roofSlopeLen: number;
  /** Extra convex lobe depth beyond the valley line (0 for straight). */
  lobeDepth: number;
  /** Full cut slope length: valleys + lobe depth. */
  roofCutLen: number;
  lobeCount: number;
  ridgeLen: number;
  ridgeProjection: number;
  gableHalfBase: number;
  gableApex: number;
  gableX: number;
  /** Gable/pentagon plane positions. */
  gablePlaneX: number;
  gablePlaneZ: number;
  hingePivot: [number, number, number];
  hingeAxis: [number, number, number];
  hingeMaxAngleDeg: number;
  /** Per-slope hinge specs for the ridge modes. */
  frontHinge: HouseHingeSpec | null;
  backHinge: HouseHingeSpec | null;
  lidHinge: HouseHingeSpec | null;
  liftGroupId: string | null;
  liftDistance: number;
  latchPivot: [number, number, number];
  stapleCenter: [number, number, number];
  collarY: number;
  overlayThickness: number;
  /** True when the side walls are full-height pentagons (ridge modes). */
  sidePentagons: boolean;
  /** True when the roof is a single rigid lid that must be tabbed to its gables. */
  rigidLid: boolean;
  /** True when the back slope is fixed (single-wing mode). */
  fixedBackSlope: boolean;
}

export function houseGiftBoxLayout(options: HouseGiftBoxOptions = {}): HouseGiftBoxLayout {
  const o = resolveHouseGiftBoxOptions(options);
  const t = o.thickness;
  const W = o.width;
  const D = o.depth;
  const H = o.wallHeight;
  const pitchRad = (o.roofPitchDeg * Math.PI) / 180;
  const baseWidth = W + 2 * o.baseOverhang;
  const baseDepth = D + 2 * o.baseOverhang;
  const wallTop = t + H;
  const overlayThickness = Math.min(2.0, Math.max(1.6, t));
  const isP1 = o.preset === 'hinged_gift_house';
  const ridgeModes = o.roofAccess === 'ridge_dual_wings' || o.roofAccess === 'ridge_single_wing';
  const sidePentagons = isP1 && ridgeModes;

  const slopeRun = isP1 ? D / 2 : W / 2;
  const peak = slopeRun * Math.tan(pitchRad);
  const slopeLen = slopeRun / Math.cos(pitchRad);
  const roofSlopeLen = slopeLen + o.eaveOverhang;
  const lobeDepth = o.eaveStyle === 'straight' ? 0 : clamp(o.eaveOverhang * 0.85, 6, 12);
  const roofCutLen = roofSlopeLen + lobeDepth;
  const lobeCount = o.eaveStyle === 'straight' ? 0 : Math.max(3, Math.round((isP1 ? W : D) / 22));
  const ridgeLen = (isP1 ? W : D) + 2 * o.eaveOverhang;
  const ridgeY = wallTop + peak + t / (2 * Math.cos(pitchRad));
  const angled = buildAngledAndSlopedJoints(roofCutLen, pitchRad, Math.PI / 2, { thickness: t });
  const swingGap = 0.5;
  const gableHalfBase = Math.max(20, slopeRun - swingGap / Math.tan(pitchRad));
  const gableApex = gableHalfBase * Math.tan(pitchRad);
  const gableX = W / 2 - t - 0.6 - t / 2;
  const gablePlaneX = W / 2 - t / 2;
  const gablePlaneZ = D / 2 - t / 2;
  const flipZ = isP1 ? 1 : -1;

  const earOffset = t + 3;
  const earRise = earOffset * Math.tan(pitchRad);
  const frontGroup = ridgeModes ? 'house-roof-front' : 'house-roof-lid';
  const backGroup = o.roofAccess === 'ridge_dual_wings' ? 'house-roof-back' : 'house-roof-lid';
  const frontHinge: HouseHingeSpec | null =
    o.roofAccess === 'ridge_dual_wings' || o.roofAccess === 'ridge_single_wing'
      ? isP1
        ? { groupId: frontGroup, pivot: [0, ridgeY + earRise, -earOffset], axis: [1, 0, 0], direction: -1, maxAngleDeg: o.roofAccess === 'ridge_single_wing' ? 100 : 95 }
        : { groupId: frontGroup, pivot: [-earOffset, ridgeY + earRise, 0], axis: [0, 0, 1], direction: 1, maxAngleDeg: o.roofAccess === 'ridge_single_wing' ? 100 : 95 }
      : null;
  const backHinge: HouseHingeSpec | null =
    o.roofAccess === 'ridge_dual_wings'
      ? isP1
        ? { groupId: backGroup, pivot: [0, ridgeY + earRise, earOffset], axis: [1, 0, 0], direction: 1, maxAngleDeg: 95 }
        : { groupId: backGroup, pivot: [earOffset, ridgeY + earRise, 0], axis: [0, 0, 1], direction: -1, maxAngleDeg: 95 }
      : null;

  // Rear hinge: the rear eave line of the cut panel (lobe tips included).
  const rearPivot = isP1
    ? [
        0,
        ridgeY - roofCutLen * Math.sin(pitchRad),
        -(roofCutLen * Math.cos(pitchRad)),
      ] as [number, number, number]
    : [0, ridgeY, -(D / 2 + o.eaveOverhang)] as [number, number, number];
  const lidHinge: HouseHingeSpec | null =
    o.roofAccess === 'rear_hinged_full'
      ? { groupId: 'house-roof-lid', pivot: rearPivot, axis: [1, 0, 0], direction: -1, maxAngleDeg: 95 }
      : null;
  const liftGroupId = o.roofAccess === 'lift_off' ? 'house-roof-lid' : null;
  const liftDistance = Math.max(60, peak + 45);

  const latchPivot: [number, number, number] = [0, wallTop - 4, D / 2 + 2];
  // Staple sits >= 4 mm above the door-frame top (computed in the wall builder);
  // this default is replaced by the exact value there.
  const stapleCenter: [number, number, number] = [0, wallTop - 26, D / 2 + 6];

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
    roofAccess: o.roofAccess,
    eaveStyle: o.eaveStyle,
    windowStyle: o.windowStyle,
    doorStyle: o.doorStyle,
    atticWindowStyle: o.atticWindowStyle,
    baseWidth,
    baseDepth,
    baseTop: t,
    wallTop,
    peak,
    ridgeY,
    slopeRun,
    slopeLen,
    roofSlopeLen,
    lobeDepth,
    roofCutLen,
    lobeCount,
    ridgeLen,
    ridgeProjection: angled.projectedDepth,
    gableHalfBase,
    gableApex,
    gableX,
    gablePlaneX,
    gablePlaneZ,
    hingePivot: lidHinge?.pivot ?? frontHinge?.pivot ?? [0, ridgeY, 0],
    hingeAxis: lidHinge?.axis ?? frontHinge?.axis ?? [1, 0, 0],
    hingeMaxAngleDeg: lidHinge?.maxAngleDeg ?? frontHinge?.maxAngleDeg ?? 95,
    frontHinge,
    backHinge,
    lidHinge,
    liftGroupId,
    liftDistance,
    latchPivot,
    stapleCenter,
    collarY: wallTop - t - 2,
    overlayThickness,
    sidePentagons,
    rigidLid: o.roofAccess === 'rear_hinged_full' || o.roofAccess === 'lift_off',
    fixedBackSlope: o.roofAccess === 'ridge_single_wing',
  };
  void flipZ;
}

/** Explicit hardware contract (used by the CLI gate). */
export function houseGiftBoxHardware(options: HouseGiftBoxOptions = {}) {
  const o = resolveHouseGiftBoxOptions(options);
  const L = houseGiftBoxLayout(options);
  const t = L.thickness;
  return {
    thickness: t,
    preset: L.preset,
    pitchDeg: L.pitchDeg,
    roofAccess: L.roofAccess,
    eaveStyle: L.eaveStyle,
    slopeLength: L.roofSlopeLen,
    cutSlopeLength: L.roofCutLen,
    lobeDepth: L.lobeDepth,
    ridgeLength: L.ridgeLen,
    ridgeProjection: L.ridgeProjection,
    latchSlotWidth: t + 1.2,
    latchSlotDepth: 20,
    bracketTabWidth: 18,
    bracketTabLength: L.ridgeProjection + 0.6,
    wallNotchDepth: 10,
    wallNotchWidth: Math.min(46, L.width * 0.2),
    stapleThickness: t,
    stapleHeight: 12,
    stapleLength: 24,
    hingeHoleDiameter: t + 1,
    swingGap: 0.5,
    gableBase: 2 * L.gableHalfBase,
    gableApex: L.gableApex,
    photoWidthRatio: 0.62,
    photoHeightRatio: 0.42,
    frontHinge: L.frontHinge,
    backHinge: L.backHinge,
    lidHinge: L.lidHinge,
    liftDistance: L.liftDistance,
    expectedWindowRows: o.windowRows,
  };
}

/* ────────────────────────────────────────────────────────────────────────── */
/*  Math / geometry helpers                                                  */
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
function eulerFromFrame(xAxis: V3, yAxis: V3): V3 {
  const x = norm3(xAxis);
  const y = norm3(yAxis);
  const z = cross(x, y);
  const R = [[x[0], y[0], z[0]], [x[1], y[1], z[1]], [x[2], y[2], z[2]]];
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
  return [[x, y], [x + w, y], [x + w, y + h], [x, y + h]];
}
function thickSegment(a: Point2D, b: Point2D, width: number): Point2D[] {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const len = Math.hypot(dx, dy) || 1;
  const nx = (-dy / len) * (width / 2);
  const ny = (dx / len) * (width / 2);
  return [[a[0] + nx, a[1] + ny], [b[0] + nx, b[1] + ny], [b[0] - nx, b[1] - ny], [a[0] - nx, a[1] - ny]];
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
function archOutline(cx: number, y0: number, w: number, h: number): Point2D[] {
  const r = w / 2;
  const straight = Math.max(0.001, h - r);
  return cleanPolygon([
    [cx - r, y0],
    [cx + r, y0],
    [cx + r, y0 + straight],
    ...arcPoints(cx, y0 + straight, r, 0, 180, 26).slice(1),
    [cx - r, y0 + straight],
  ]);
}
function windowPanePolys(cx: number, cy: number, w: number, h: number, archTop: boolean, mullion: number): Point2D[][] {
  const opening = archTop ? archOutline(cx, cy - h / 2, w, h) : rectPts(cx - w / 2, cy - h / 2, w, h);
  const mx = mullion / 2;
  const quads = [
    { x0: cx - w / 2 - 1, x1: cx - mx, y0: cy + mx, y1: cy + h / 2 + 1 },
    { x0: cx + mx, x1: cx + w / 2 + 1, y0: cy + mx, y1: cy + h / 2 + 1 },
    { x0: cx - w / 2 - 1, x1: cx - mx, y0: cy - h / 2 - 1, y1: cy - mx },
    { x0: cx + mx, x1: cx + w / 2 + 1, y0: cy - h / 2 - 1, y1: cy - mx },
  ];
  const out: Point2D[][] = [];
  for (const q of quads) {
    let piece = clipPolygonToBand(opening, 0, q.x0, q.x1);
    if (piece.length < 3) continue;
    piece = clipPolygonToBand(piece, 1, q.y0, q.y1);
    if (piece.length >= 3) out.push(cleanPolygon(piece));
  }
  return out;
}
function circlePanePolys(cx: number, cy: number, r: number, mullion: number): Point2D[][] {
  const circle = circlePoints(cx, cy, r, 48);
  const mx = mullion / 2;
  const bands = [
    { x0: cx - r - 1, x1: cx - mx, y0: cy + mx, y1: cy + r + 1 },
    { x0: cx + mx, x1: cx + r + 1, y0: cy + mx, y1: cy + r + 1 },
    { x0: cx - r - 1, x1: cx - mx, y0: cy - r - 1, y1: cy - mx },
    { x0: cx + mx, x1: cx + r + 1, y0: cy - r - 1, y1: cy - mx },
  ];
  const out: Point2D[][] = [];
  for (const b of bands) {
    let piece = clipPolygonToBand(circle, 0, b.x0, b.x1);
    if (piece.length < 3) continue;
    piece = clipPolygonToBand(piece, 1, b.y0, b.y1);
    if (piece.length >= 3) out.push(cleanPolygon(piece));
  }
  return out;
}
function twoPanePolys(cx: number, cy: number, w: number, h: number, mullion: number): Point2D[][] {
  const opening = rectPts(cx - w / 2, cy - h / 2, w, h);
  const left = clipPolygonToBand(opening, 0, cx - w / 2 - 1, cx - mullion / 2);
  const right = clipPolygonToBand(opening, 0, cx + mullion / 2, cx + w / 2 + 1);
  return [left, right].filter((p) => p.length >= 3).map(cleanPolygon);
}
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
function heartRingShape(cx: number, cy: number, w: number, h: number): { outer: Point2D[]; inner: Point2D[] } {
  const outer = heartPoints(cx, cy, w, h, 72);
  const inner = heartPoints(cx, cy - h * 0.02, w * 0.62, h * 0.62, 64);
  return { outer, inner };
}

/** Radial sunburst sectors (a solid hub + spokes stays as wall/acrylic material). */
function sunburstHoles(cx: number, cy: number, r: number, spokes: number, spokeMm: number): Point2D[][] {
  const out: Point2D[][] = [];
  const hub = Math.max(2.4, r * 0.16);
  const halfAngle = Math.max(0.02, spokeMm / (2 * Math.max(6, r)));
  for (let i = 0; i < spokes; i++) {
    const a0 = (i / spokes) * Math.PI * 2 + halfAngle;
    const a1 = ((i + 1) / spokes) * Math.PI * 2 - halfAngle;
    if (a1 <= a0) continue;
    const pts: Point2D[] = [];
    const steps = 8;
    for (let k = 0; k <= steps; k++) {
      const a = a0 + ((a1 - a0) * k) / steps;
      pts.push([cx + hub * Math.cos(a), cy + hub * Math.sin(a)]);
    }
    for (let k = steps; k >= 0; k--) {
      const a = a0 + ((a1 - a0) * k) / steps;
      pts.push([cx + r * Math.cos(a), cy + r * Math.sin(a)]);
    }
    out.push(cleanPolygon(pts));
  }
  return out;
}

/** Arched fanlight sectors: the arch outline split by radial spokes. */
function archSunburstHoles(cx: number, y0: number, w: number, h: number, spokes: number): Point2D[][] {
  const r = w / 2;
  const cy = y0 + h - r;
  const halfAngle = Math.max(0.03, 1.6 / Math.max(8, r));
  const out: Point2D[][] = [];
  for (let i = 0; i < spokes; i++) {
    const a0 = Math.PI * (i / spokes) + halfAngle;
    const a1 = Math.PI * ((i + 1) / spokes) - halfAngle;
    if (a1 <= a0) continue;
    const pts: Point2D[] = [];
    const hub = r * 0.2;
    const steps = 6;
    for (let k = 0; k <= steps; k++) {
      const a = a0 + ((a1 - a0) * k) / steps;
      pts.push([cx + hub * Math.cos(a), cy + hub * Math.sin(a)]);
    }
    const top = r;
    for (let k = steps; k >= 0; k--) {
      const a = a0 + ((a1 - a0) * k) / steps;
      pts.push([cx + top * Math.cos(a), cy + top * Math.sin(a)]);
    }
    out.push(cleanPolygon(pts));
  }
  return out;
}

/* ────────────────────────────────────────────────────────────────────────── */
/*  Clipper helpers                                                          */
/* ────────────────────────────────────────────────────────────────────────── */

const CLIP_GRID = 1_000_000;
function toPath(points: readonly Point2D[]): Path64 {
  return points.map(([x, y]) => ({ x: Math.round(x * CLIP_GRID), y: Math.round(y * CLIP_GRID) }));
}
function fromPath(path: Path64): Point2D[] {
  return cleanPolygon(path.map((p) => [p.x / CLIP_GRID, p.y / CLIP_GRID] as Point2D));
}
function unionShapes(polys: Point2D[][]): Point2D[][] {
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
  const solidCuts = cuts.map((p) => cleanPolygon(p)).filter((p) => p.length >= 3).map((p) => canonicalOuter(p));
  return difference(subject.map(toPath), solidCuts.map(toPath), FillRule.NonZero).map(fromPath).filter((p) => p.length >= 3);
}

/* ────────────────────────────────────────────────────────────────────────── */
/*  Text                                                                     */
/* ────────────────────────────────────────────────────────────────────────── */

const TEXT_CACHE = new Map<string, { outers: Point2D[][]; holes: Point2D[][] }>();

function raisedTextShape(text: string, sizeMm: number): { outers: Point2D[][]; holes: Point2D[][] } {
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

/** Stencil-safe cut letters: every counter is opened by a bridge so nothing drops out. */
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
    const bridges = owned.map((h) => {
      const hb = boundsOf(h);
      const cy = (hb.minY + hb.maxY) / 2;
      return rectPts(hb.maxX - Math.max(1, bridgeW), cy - bridgeW / 2, b.maxX - hb.maxX + bridgeW + 4, bridgeW);
    });
    for (const piece of differenceShapes([cleanPolygon(outer), ...owned], bridges)) {
      if (piece.length >= 3) result.push(piece);
    }
  }
  const shape = { outers: result.filter((p) => p.length >= 3), holes: [] as Point2D[][] };
  if (TEXT_CACHE.size < 200) TEXT_CACHE.set(key, shape);
  return [...shape.outers];
}

/** Fit a set of contours into a box with ONE shared transform (keeps holes aligned). */
function fitShapes(
  shapes: { outers: Point2D[][]; holes: Point2D[][] },
  cx: number,
  cy: number,
  maxW: number,
  maxH: number
): { outers: Point2D[][]; holes: Point2D[][] } {
  const all = [...shapes.outers, ...shapes.holes].flat();
  if (all.length === 0) return { outers: [], holes: [] };
  const b = boundsOf(all);
  const s = Math.min(maxW / Math.max(1e-6, b.width), maxH / Math.max(1e-6, b.height));
  const mx = (b.minX + b.maxX) / 2;
  const my = (b.minY + b.maxY) / 2;
  const map = (pts: Point2D[]): Point2D[] =>
    cleanPolygon(pts.map(([x, y]) => [cx + (x - mx) * s, cy + (y - my) * s] as Point2D));
  return { outers: shapes.outers.map(map), holes: shapes.holes.map(map) };
}

function fitPolyList(polys: Point2D[][], cx: number, cy: number, maxW: number, maxH: number): Point2D[][] {
  return fitShapes({ outers: polys, holes: [] }, cx, cy, maxW, maxH).outers;
}

/* ────────────────────────────────────────────────────────────────────────── */
/*  Parts / placement                                                        */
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
  const part = makePart(spec.id, spec.name, spec.nameAr, spec.thickness, [outer], holes, undefined, spec.extrudeDepth);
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
/*  Edge plans / eave / engrave helpers                                      */
/* ────────────────────────────────────────────────────────────────────────── */

interface SpanPlan {
  spans: { start: number; end: number }[];
  width: number;
}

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

function cornerSeamPlan(height: number, config: JoineryConfig): SpanPlan {
  const plan = planEdgeIntervals(height, config, [], { preserveMargin: true });
  const spans = plan.intervals.length > 0 ? plan.intervals : [{ start: height * 0.3, end: height * 0.55 }];
  return { spans, width: plan.tabWidth };
}

/**
 * CONVEX scalloped eave (outward/downward lobes). The valley baseline sits at
 * `baseY` and every lobe bulges to `baseY − lobeDepth`; there is no concave
 * cut-out (no bat-wing spikes), only soft rounded shingle lobes.
 */
function convexEave(x0: number, x1: number, baseY: number, lobeDepth: number, style: HouseEaveStyle): Point2D[] {
  if (style === 'straight' || lobeDepth <= 0) return [[x0, baseY], [x1, baseY]];
  const width = x1 - x0;
  const count = Math.max(3, Math.round(width / 22));
  const pitch = width / count;
  const samples = 16;
  const pts: Point2D[] = [[x0, baseY]];
  for (let i = 0; i < count; i++) {
    for (let k = 1; k <= samples; k++) {
      const u = k / samples;
      const x = x0 + (i + u) * pitch;
      const s = Math.sin(Math.PI * u);
      const depth = style === 'scalloped_round'
        ? lobeDepth * Math.sqrt(Math.max(0, 1 - (2 * u - 1) ** 2))
        : lobeDepth * s;
      pts.push([x, baseY - depth]);
    }
  }
  return cleanPolygon(pts);
}

/** A closed engrave stroke of the given width along A→B. */
function engraveStroke(a: Point2D, b: Point2D, width = 0.3): Point2D[] {
  return canonicalOuter(thickSegment(a, b, width));
}

/** One closed thin outline for a whole polyline (no shared end caps). */
function thickPolyline(points: readonly Point2D[], width = 0.3): Point2D[] {
  const pts = cleanPolygon(points);
  if (pts.length < 2) return [];
  const left: Point2D[] = [];
  const right: Point2D[] = [];
  const half = width / 2;
  for (let i = 0; i < pts.length; i++) {
    const prev = pts[Math.max(0, i - 1)];
    const next = pts[Math.min(pts.length - 1, i + 1)];
    const dx = next[0] - prev[0];
    const dy = next[1] - prev[1];
    const len = Math.hypot(dx, dy) || 1;
    const nx = -dy / len;
    const ny = dx / len;
    left.push([pts[i][0] + nx * half, pts[i][1] + ny * half]);
    right.push([pts[i][0] - nx * half, pts[i][1] - ny * half]);
  }
  return canonicalOuter([...left, ...right.reverse()]);
}

interface Box2 {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}
function bboxOf(points: readonly Point2D[]): Box2 {
  const xs = points.map((p) => p[0]);
  const ys = points.map((p) => p[1]);
  return { x0: Math.min(...xs), y0: Math.min(...ys), x1: Math.max(...xs), y1: Math.max(...ys) };
}
function boxesOverlap(a: Box2, b: Box2, pad = 0): boolean {
  return !(a.x1 + pad < b.x0 || b.x1 + pad < a.x0 || a.y1 + pad < b.y0 || b.y1 + pad < a.y0);
}
function insideBox(p: Point2D, b: Box2, pad = 0): boolean {
  return p[0] > b.x0 - pad && p[0] < b.x1 + pad && p[1] > b.y0 - pad && p[1] < b.y1 + pad;
}

/** Split a horizontal/vertical engrave line around rectangular keep-outs. */
function clipLineToBoxes(
  a: Point2D,
  b: Point2D,
  boxes: Box2[],
  pad = 2
): [Point2D, Point2D][] {
  const horizontal = Math.abs(a[1] - b[1]) < 1e-9;
  const lo = horizontal ? Math.min(a[0], b[0]) : Math.min(a[1], b[1]);
  const hi = horizontal ? Math.max(a[0], b[0]) : Math.max(a[1], b[1]);
  const at = horizontal ? a[1] : a[0];
  const blockers = boxes
    .filter((box) => at > (horizontal ? box.y0 : box.x0) - pad && at < (horizontal ? box.y1 : box.x1) + pad)
    .map((box) => ({
      start: (horizontal ? box.x0 : box.y0) - pad,
      end: (horizontal ? box.x1 : box.y1) + pad,
    }))
    .sort((p, q) => p.start - q.start);
  const out: [Point2D, Point2D][] = [];
  let cursor = lo;
  for (const blk of blockers) {
    if (blk.end <= cursor || blk.start >= hi) continue;
    if (blk.start > cursor + 1) {
      out.push(horizontal ? [[cursor, at], [blk.start, at]] : [[at, cursor], [at, blk.start]]);
    }
    cursor = Math.max(cursor, blk.end);
  }
  if (hi > cursor + 1) out.push(horizontal ? [[cursor, at], [hi, at]] : [[at, cursor], [at, hi]]);
  return out;
}

/* ────────────────────────────────────────────────────────────────────────── */
/*  Window / door / attic shape libraries                                    */
/* ────────────────────────────────────────────────────────────────────────── */

interface OpeningShape {
  holes: Point2D[][];
  frameOuter: Point2D[];
  frameHoles: Point2D[][];
  /** Extra wall engravings (shutter louvers, sill guides). */
  engraves: Point2D[][];
  /** Optional separate acrylic sill overlay (window box). */
  sill: Point2D[] | null;
}

const frameBorder = 3;

function windowShape(style: HouseWindowStyle, cx: number, cy: number, w: number, h: number, mullion: number): OpeningShape {
  const arch = style === 'arched_4pane' || style === 'arched_sunburst';
  if (style === 'heart') {
    const outer = heartPoints(cx, cy, w, h, 72);
    const ring = heartRingShape(cx, cy, w + frameBorder * 2, h + frameBorder * 2);
    return {
      holes: [outer],
      frameOuter: ring.outer,
      frameHoles: [ring.inner],
      engraves: [],
      sill: null,
    };
  }
  if (style === 'round_sunburst') {
    const r = Math.min(w, h) / 2;
    const holes = sunburstHoles(cx, cy, r, 8, Math.max(3, r * 0.16));
    const ring = ornateRing(cx, cy, r);
    return { holes, frameOuter: ring, frameHoles: holes, engraves: [], sill: null };
  }
  if (style === 'arched_sunburst') {
    const holes = archSunburstHoles(cx, cy - h / 2, w, h, 5);
    const outer = archOutline(cx, cy - h / 2 - frameBorder, w + frameBorder * 2, h + frameBorder * 2);
    return { holes, frameOuter: outer, frameHoles: holes.map((p) => p), engraves: [], sill: null };
  }
  const holes = windowPanePolys(cx, cy, w, h, arch, mullion);
  const frameOuter = arch
    ? archOutline(cx, cy - h / 2 - frameBorder, w + frameBorder * 2, h + frameBorder * 2)
    : roundedRectPoints(cx - w / 2 - frameBorder, cy - h / 2 - frameBorder, w + frameBorder * 2, h + frameBorder * 2, 3, 8);
  // A uniform 4 mm protruding frame reads as the same cottage trim without
  // introducing coincident corner-tab edges (0 duplicate SVG segments).
  const outer = arch
    ? archOutline(cx, cy - h / 2 - 4, w + 8, h + 8)
    : roundedRectPoints(cx - w / 2 - 4, cy - h / 2 - 4, w + 8, h + 8, 3, 8);
  const engraves: Point2D[][] = [];
  let sill: Point2D[] | null = null;
  if (style === 'shuttered_rect') {
    const shutterW = Math.min(12, w * 0.32);
    const y0 = cy - h / 2;
    for (const sx of [-1, 1]) {
      const x0 = sx < 0 ? cx - w / 2 - frameBorder - shutterW : cx + w / 2 + frameBorder;
      engraves.push(roundedRectPoints(x0, y0, shutterW, h, 2, 6));
      const louvres = Math.max(3, Math.floor((h - 6) / 5));
      for (let i = 1; i < louvres; i++) {
        const yy = y0 + 3 + (i * (h - 6)) / louvres;
        engraves.push(engraveStroke([x0 + 1.5, yy], [x0 + shutterW - 1.5, yy], 0.32));
      }
    }
    sill = roundedRectPoints(cx - w / 2 - 6, cy - h / 2 - 7, w + 12, 5, 1.5, 4);
  }
  return { holes, frameOuter: outer, frameHoles: holes, engraves, sill };
}

function atticShape(style: HouseAtticWindowStyle, cx: number, cy: number, w: number, h: number, mullion: number): OpeningShape {
  if (style === 'none') return { holes: [], frameOuter: [], frameHoles: [], engraves: [], sill: null };
  if (style === 'heart') {
    const outer = heartPoints(cx, cy, w, h, 64);
    const ring = heartRingShape(cx, cy, w + 6, h + 6);
    return { holes: [outer], frameOuter: ring.outer, frameHoles: [ring.inner], engraves: [], sill: null };
  }
  if (style === 'round_4pane') {
    const r = Math.min(w, h) / 2;
    const holes = circlePanePolys(cx, cy, r, mullion);
    return { holes, frameOuter: ornateRing(cx, cy, r), frameHoles: holes, engraves: [], sill: null };
  }
  if (style === 'arched_sunburst') {
    const holes = archSunburstHoles(cx, cy - h / 2, w, h, 5);
    const outer = archOutline(cx, cy - h / 2 - 3, w + 6, h + 6);
    return { holes, frameOuter: outer, frameHoles: holes, engraves: [], sill: null };
  }
  const holes = windowPanePolys(cx, cy, w, h, true, mullion);
  const outer = archOutline(cx, cy - h / 2 - 3, w + 6, h + 6);
  return { holes, frameOuter: outer, frameHoles: holes, engraves: [], sill: null };
}

function doorOpening(style: HouseDoorStyle, cx: number, y0: number, w: number, h: number, mullion: number): Point2D[][] {
  if (style === 'none') return [];
  if (style === 'french_tall') {
    const top = y0 + h;
    const rows = 3;
    const cols = 2;
    const paneH = (h - (rows - 1) * mullion) / rows;
    const paneW = (w - (cols - 1) * mullion) / cols;
    const holes: Point2D[][] = [];
    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        holes.push(rectPts(cx - w / 2 + c * (paneW + mullion), top - (r + 1) * paneH - r * mullion, paneW, paneH));
      }
    }
    return holes;
  }
  return [style === 'rect_panel' ? rectPts(cx - w / 2, y0, w, h) : archOutline(cx, y0, w, h)];
}

function doorFrameShape(style: HouseDoorStyle, cx: number, y0: number, w: number, h: number, doorHoles: Point2D[][]): { outer: Point2D[]; holes: Point2D[][] } | null {
  if (style === 'none') return null;
  if (style === 'rect_panel' || style === 'french_tall') {
    return { outer: roundedRectPoints(cx - w / 2 - 4, y0 - 4, w + 8, h + 8, 3, 8), holes: doorHoles };
  }
  return { outer: archOutline(cx, y0 - 4, w + 8, h + 8), holes: doorHoles };
}

/* ══════════════════════════════════════════════════════════════════════════ */
/*  Generator                                                                */
/* ══════════════════════════════════════════════════════════════════════════ */

export function houseGiftBoxGenerator(options: HouseGiftBoxOptions = {}): Part2D[] {
  const o = resolveHouseGiftBoxOptions(options);
  const L = houseGiftBoxLayout(options);
  const t = L.thickness;
  const W = L.width;
  const D = L.depth;
  const H = L.wallHeight;
  const isP1 = o.preset === 'hinged_gift_house';
  const config = normalizeJoineryConfig({ ...(options.joinery ?? {}), thickness: t });
  const records: JointRecord[] = [];
  const parts: Part2D[] = [];
  const aT = L.overlayThickness;
  const mullion = Math.max(3.2, t * 1.25);

  const register = (
    type: JointType,
    male: Part2D,
    female: Part2D,
    world: V3,
    width: number,
    maleDepth: number,
    femaleDepth: number,
    label: string
  ): void => {
    records.push(
      buildWorldMatingPair({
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
      }).record
    );
  };

  /* ── 1. Flanged base ───────────────────────────────────────────────────── */
  const baseOrigin: V3 = [0, L.baseTop - t / 2, 0];
  const baseRotation: V3 = eulerFromFrame([1, 0, 0], [0, 0, -1]);
  const baseLocalFromWorld = (wx: number, wz: number): Point2D => [wx, -wz];
  const frontZ = D / 2 - t / 2;
  const backZ = -(D / 2 - t / 2);
  const leftX = -(W / 2 - t / 2);
  const rightX = W / 2 - t / 2;

  const wallTabPlans: Record<'front' | 'back' | 'left' | 'right', SpanPlan> = {
    front: bottomTabPlan(isP1 || L.sidePentagons ? W : W, config, t),
    back: bottomTabPlan(W, config, t),
    left: bottomTabPlan(D, config, t),
    right: bottomTabPlan(D, config, t),
  };
  // The pentagon facades span W (front/back) and the side pentagons span D.
  const frontLength = W;
  const backLength = W;
  const leftLength = D;
  const rightLength = D;
  void frontLength;
  void backLength;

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
  const bottomTabWorlds: Record<string, V3[]> = {};
  const planBottomTabs = (wall: 'front' | 'back' | 'left' | 'right', worldAtCentre: (c: number) => V3) => {
    bottomTabWorlds[wall] = wallTabPlans[wall].spans.map((s) => worldAtCentre((s.start + s.end) / 2));
  };
  planBottomTabs('front', (c) => [c - W / 2, t / 2, frontZ]);
  planBottomTabs('back', (c) => [W / 2 - c, t / 2, backZ]);
  planBottomTabs('left', (c) => [leftX, t / 2, c - D / 2]);
  planBottomTabs('right', (c) => [rightX, t / 2, D / 2 - c]);

  wallTabPlans.front.spans.forEach((span, i) => {
    const local = baseLocalFromWorld((span.start + span.end) / 2 - W / 2, frontZ);
    addBaseSlot(`hb-base-slot-front-${i}`, local[0], local[1], span.end - span.start, t);
  });
  wallTabPlans.back.spans.forEach((span, i) => {
    const local = baseLocalFromWorld(W / 2 - (span.start + span.end) / 2, backZ);
    addBaseSlot(`hb-base-slot-back-${i}`, local[0], local[1], span.end - span.start, t);
  });
  wallTabPlans.left.spans.forEach((span, i) => {
    const local = baseLocalFromWorld(leftX, (span.start + span.end) / 2 - D / 2);
    addBaseSlot(`hb-base-slot-left-${i}`, local[0], local[1], t, span.end - span.start);
  });
  wallTabPlans.right.spans.forEach((span, i) => {
    const local = baseLocalFromWorld(rightX, D / 2 - (span.start + span.end) / 2);
    addBaseSlot(`hb-base-slot-right-${i}`, local[0], local[1], t, span.end - span.start);
  });

  const ledCut: Point2D[] | null = (() => {
    switch (o.lampMountMode) {
      case 'tealight_38mm': return circlePoints(0, 0, 19, 48);
      case 'socket_28mm': return circlePoints(0, 0, 14, 40);
      case 'usb_strip': return roundedRectPoints(-22, -6, 44, 12, 4, 8);
      default: return null;
    }
  })();
  if (ledCut) {
    baseHoles.push({ id: 'hb-base-led-mount', points: canonicalHoleWinding(ledCut), isHole: true, closed: true, layer: 'cut' });
  }
  let baseOuter = roundedRectPoints(-L.baseWidth / 2, -L.baseDepth / 2, L.baseWidth, L.baseDepth, Math.min(8, L.baseOverhang + 2), 12);
  if (o.includeCordNotch) {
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
      { id: 'hb-base-engrave-ring', points: circlePoints(0, 0, 26, 60), isHole: false, closed: true },
      { id: 'hb-base-engrave-inner', points: circlePoints(0, 0, 24, 60), isHole: false, closed: true },
    ],
  });
  placeAtLocalOrigin(basePart, baseOrigin, baseRotation);
  parts.push(basePart);

  /* ── 2. Walls ──────────────────────────────────────────────────────────── */
  interface WindowSpec {
    id: string;
    cx: number;
    cy: number;
    w: number;
    h: number;
    style: HouseWindowStyle;
  }
  interface WallBuild {
    id: string;
    name: string;
    nameAr: string;
    length: number;
    role: 'A' | 'B';
    origin: V3;
    rotation: V3;
    outward: V3;
    windows: WindowSpec[];
    attic?: { cx: number; cy: number; w: number; h: number };
    door?: { cx: number; y0: number; w: number; h: number };
    notch?: { cx: number; w: number; depth: number };
    /** Shallow shoulder notch at a top corner (rear-hinge ear recess). */
    cornerNotch?: { x0: number; x1: number; depth: number };
    stapleSlot?: { cx: number; y: number; w: number; h: number };
    lanternSlot?: { cx: number; y: number; w: number; h: number };
    extraOutline?: Point2D[][];
    extraHoles?: Contour2D[];
    engravings?: Contour2D[];
    overlayFrames: boolean;
    wallEngrave: HouseWallEngraveStyle;
    /** Local x positions of the top-collar slots. */
    collarSlots?: number[];
  }
  interface FrameJob {
    wall: WallBuild;
    shape: OpeningShape;
    cx: number;
    cy: number;
    w: number;
    h: number;
    kind: 'window' | 'attic';
    label: string;
  }

  const wallParts: Record<string, Part2D> = {};
  const wallSpecs: Record<string, WallBuild> = {};
  const frameJobs: FrameJob[] = [];
  const seamPlan = cornerSeamPlan(H, config);

  const wallEngrave = (
    style: HouseWallEngraveStyle,
    length: number,
    height: number,
    keepOuts: Box2[]
  ): Point2D[][] => {
    if (style === 'none') return [];
    const out: Point2D[][] = [];
    const pushSeg = (a: Point2D, b: Point2D) => {
      if (Math.hypot(b[0] - a[0], b[1] - a[1]) > 1) out.push(engraveStroke(a, b, 0.32));
    };
    const noHoles = keepOuts.length === 0;
    if (style === 'bricks') {
      for (let y = 16; y < height - 10; y += 16) {
        const runs: [Point2D, Point2D][] = noHoles ? [[[4, y], [length - 4, y]]] : clipLineToBoxes([4, y], [length - 4, y], keepOuts, 2);
        for (const [a, b] of runs) pushSeg(a, b);
        const row = Math.round(y / 16);
        const offset = row % 2 ? 18 : 0;
        for (let x = 8 + offset; x < length - 8; x += 34) {
          const runsV: [Point2D, Point2D][] = noHoles ? [[[x, y + 1], [x, y + 15]]] : clipLineToBoxes([x, y + 1], [x, y + 15], keepOuts, 2);
          for (const [a, b] of runsV) pushSeg(a, b);
        }
      }
      for (const [a, b] of clipLineToBoxes([4, 4], [length - 4, 4], keepOuts, 2)) pushSeg(a, b);
    } else if (style === 'vertical_siding') {
      for (let x = 10; x < length - 8; x += 20) {
        const runs: [Point2D, Point2D][] = noHoles ? [[[x, 4], [x, height - 6]]] : clipLineToBoxes([x, 4], [x, height - 6], keepOuts, 2);
        for (const [a, b] of runs) pushSeg(a, b);
      }
      // One continuous scalloped band (a single thin outline: no shared caps).
      const bandY = height - 12;
      const wave: Point2D[] = [];
      for (let x = 8; x <= length - 8; x += 4) {
        wave.push([x, bandY + Math.sin(((x - 8) / 18) * Math.PI) * 1.8]);
      }
      const blocked = keepOuts.some((b) => wave.some((p) => insideBox(p, b, 1)));
      if (!blocked) {
        const outline = thickPolyline(wave, 0.3);
        if (outline.length >= 3) out.push(outline);
      }
    } else {
      const beam = (y: number) => {
        for (const [a, b] of clipLineToBoxes([4, y], [length - 4, y], keepOuts, 2)) pushSeg(a, b);
      };
      beam(height * 0.42);
      beam(height * 0.72);
      for (const [a, b] of clipLineToBoxes([6, 4], [6, height - 6], keepOuts, 2)) pushSeg(a, b);
      for (const [a, b] of clipLineToBoxes([length - 6, 4], [length - 6, height - 6], keepOuts, 2)) pushSeg(a, b);
      const diag = (x0: number, y0: number, x1: number, y1: number) => {
        const n = 20;
        let run: Point2D[] = [];
        const flush = () => {
          if (run.length >= 2) {
            const outline = thickPolyline(run, 0.32);
            if (outline.length >= 3) out.push(outline);
          }
          run = [];
        };
        for (let i = 0; i <= n; i++) {
          const p: Point2D = [x0 + ((x1 - x0) * i) / n, y0 + ((y1 - y0) * i) / n];
          if (keepOuts.some((b) => insideBox(p, b, 1))) flush();
          else run.push(p);
        }
        flush();
      };
      diag(8, height * 0.42, length * 0.3, 6);
      diag(length - 8, height * 0.42, length * 0.7, 6);
    }
    return out;
  };

  const buildWall = (w: WallBuild): void => {
    const tabPlan = wallTabPlans[tabKeyOf(w)];
    const pieces: Point2D[][] = [rectPts(0, 0, w.length, H)];
    for (const span of tabPlan.spans) pieces.push(rectPts(span.start, -t, span.end - span.start, t + 1));
    for (const extra of w.extraOutline ?? []) pieces.push(extra);
    const mergedOuter = unionShapes(pieces).sort((a, b) => Math.abs(planeArea(b)) - Math.abs(planeArea(a)));
    let outer = mergedOuter[0] ?? rectPts(0, 0, w.length, H);

    const cuts: Point2D[][] = [];
    for (const edge of ['start', 'end'] as const) {
      for (const rc of seamCuts(w.role, seamPlan.spans, {
        panelLength: w.length,
        height: H,
        thickness: t,
        clearance: config.clearance,
        edge,
      })) {
        cuts.push(rectPts(rc.x, rc.y, rc.w, rc.h));
      }
    }
    if (w.notch) cuts.push(rectPts(w.notch.cx - w.notch.w / 2, H - w.notch.depth, w.notch.w, w.notch.depth + 2));
    if (w.cornerNotch) {
      cuts.push(rectPts(w.cornerNotch.x0, H - w.cornerNotch.depth, w.cornerNotch.x1 - w.cornerNotch.x0, w.cornerNotch.depth + 2));
    }
    if (cuts.length > 0) {
      const cut = differenceShapes([outer], cuts).sort((a, b) => Math.abs(planeArea(b)) - Math.abs(planeArea(a)));
      outer = cut[0] ?? outer;
    }

    const holes: Contour2D[] = [];
    let idx = 0;
    const addHole = (pts: Point2D[], label: string) => {
      holes.push({ id: `${w.id}-${label}-${idx++}`, points: canonicalHoleWinding(pts), isHole: true, closed: true, layer: 'cut' });
    };
    for (const win of w.windows) {
      const shape = windowShape(win.style, win.cx, win.cy, win.w, win.h, mullion);
      shape.holes.forEach((hole) => addHole(hole, `win-${win.id}`));
      frameJobs.push({ wall: w, shape, cx: win.cx, cy: win.cy, w: win.w, h: win.h, kind: 'window', label: win.id });
    }
    if (w.attic && o.atticWindowStyle !== 'none') {
      const shape = atticShape(o.atticWindowStyle, w.attic.cx, w.attic.cy, w.attic.w, w.attic.h, mullion);
      shape.holes.forEach((hole) => addHole(hole, 'attic'));
      frameJobs.push({ wall: w, shape, cx: w.attic.cx, cy: w.attic.cy, w: w.attic.w, h: w.attic.h, kind: 'attic', label: 'attic' });
    }
    let doorHoles: Point2D[][] = [];
    if (w.door && o.doorStyle !== 'none') {
      doorHoles = doorOpening(o.doorStyle, w.door.cx, w.door.y0, w.door.w, w.door.h, mullion);
      doorHoles.forEach((hole) => addHole(hole, 'door'));
    }
    if (w.stapleSlot) {
      const s = w.stapleSlot;
      addHole(rectPts(s.cx - s.w / 2, s.y - s.h / 2, s.w, s.h), 'staple-slot');
    }
    if (w.lanternSlot) {
      const s = w.lanternSlot;
      addHole(rectPts(s.cx - s.w / 2, s.y - s.h / 2, s.w, s.h), 'lantern-slot');
    }
    for (const extra of w.extraHoles ?? []) holes.push(extra);

    const keepOuts = holes.map((h) => bboxOf(h.points));
    const engravings: Contour2D[] = [...(w.engravings ?? [])];
    // Close glue guides: trace the ACTUAL frame outline (never a generic box).
    frameJobs
      .filter((f) => f.wall.id === w.id)
      .forEach((f, i) => {
        if (f.shape.frameOuter.length >= 3) {
          engravings.push({
            id: `${w.id}-glue-${i}`,
            points: sanitizePolygon(f.shape.frameOuter, { isHole: false }).points,
            isHole: false,
            closed: true,
          });
        }
      });
    if (w.door && doorHoles.length > 0) {
      const fr = doorFrameShape(o.doorStyle, w.door.cx, w.door.y0, w.door.w, w.door.h, doorHoles);
      if (fr) {
        engravings.push({ id: `${w.id}-door-glue`, points: sanitizePolygon(fr.outer, { isHole: false }).points, isHole: false, closed: true });
      }
    }
    for (const stroke of wallEngrave(w.wallEngrave, w.length, H, keepOuts)) {
      engravings.push({ id: `${w.id}-decor-${engravings.length}`, points: stroke, isHole: false, closed: true });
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

    // Door panel (solid styles only) sits in the opening with a 0.4 mm gap.
    if (w.door && doorHoles.length > 0 && (o.doorStyle === 'arched_classic' || o.doorStyle === 'arched_heart_window' || o.doorStyle === 'rect_panel')) {
      const d = w.door;
      const panelOuter = o.doorStyle === 'rect_panel'
        ? roundedRectPoints(d.cx - d.w / 2 + 0.4, d.y0 + 0.4, d.w - 0.8, d.h - 0.8, 1.5, 6)
        : archOutline(d.cx, d.y0 + 0.4, d.w - 0.8, d.h - 0.8);
      const panelEngravings: Contour2D[] = [];
      const plankGap = Math.max(10, d.w / 6);
      for (let x = d.cx - d.w / 2 + plankGap; x < d.cx + d.w / 2 - 4; x += plankGap) {
        panelEngravings.push({
          id: `${w.id}-door-plank-${x.toFixed(1)}`,
          points: engraveStroke([x, d.y0 + 6], [x, d.y0 + d.h - 8], 0.4),
          isHole: false,
          closed: true,
        });
      }
      panelEngravings.push({
        id: `${w.id}-door-handle`,
        points: circlePoints(d.cx + d.w * 0.28, d.y0 + d.h * 0.42, 2.4, 20),
        isHole: false,
        closed: true,
      });
      for (const sy of [0.22, 0.78]) {
        panelEngravings.push({
          id: `${w.id}-door-hinge-${sy}`,
          points: roundedRectPoints(d.cx - d.w / 2 + 3, d.y0 + d.h * sy - 4, 8, 8, 1.5, 4),
          isHole: false,
          closed: true,
        });
      }
      const panelHoles: Contour2D[] = [];
      if (o.doorStyle === 'arched_heart_window') {
        panelHoles.push({
          id: `${w.id}-door-heart`,
          points: canonicalHoleWinding(heartPoints(d.cx, d.y0 + d.h * 0.62, d.w * 0.4, d.w * 0.36, 64)),
          isHole: true,
          closed: true,
          layer: 'cut',
        });
      }
      const panel = buildPanelPart({
        id: 'hb-door-panel',
        name: 'Cottage Door Panel',
        nameAr: 'ضلفة الباب الخشبية',
        thickness: t,
        outer: panelOuter,
        holes: panelHoles,
        engravings: panelEngravings,
      });
      placeAtLocalOrigin(panel, w.origin, w.rotation);
      parts.push(panel);
    }
  };
  const tabKeyOf = (w: WallBuild): 'front' | 'back' | 'left' | 'right' => {
    if (w.id.includes('front')) return 'front';
    if (w.id.includes('back')) return 'back';
    if (w.id.includes('left')) return 'left';
    return 'right';
  };

  /* ── 3. Preset-specific walls ──────────────────────────────────────────── */
  const winW = Math.min(44, W * 0.19);
  const winH = Math.min(42, H * 0.3);
  const winCols = [W / 2 - W * 0.28, W / 2 + W * 0.28];
  const winRows = o.windowRows === 2
    ? [Math.max(20, 26 + winH / 2), Math.max(20, 26 + winH / 2 + winH + 14)]
    : [Math.max(20, H * 0.42)];

  const pentagonOutline = (): Point2D[] => {
    const half = W / 2 - 0.5 / Math.tan(L.pitchRad);
    return cleanPolygon([
      [0, 0], [W, 0], [W, H], [W / 2, H + Math.max(12, half * Math.tan(L.pitchRad))], [0, H],
    ]);
  };
  const sidePentagonOutline = (length: number): Point2D[] => {
    const half = length / 2 - 0.5 / Math.tan(L.pitchRad);
    return cleanPolygon([
      [0, 0], [length, 0], [length, H], [length / 2, H + Math.max(12, half * Math.tan(L.pitchRad))], [0, H],
    ]);
  };
  const apexEarOutline = (center: number, apexH: number, pivots: Point2D[]): { extra: Point2D[][]; holes: Contour2D[] } => {
    const extra: Point2D[][] = [];
    const holes: Contour2D[] = [];
    for (const p of pivots) {
      extra.push(circlePoints(p[0], p[1], 7, 32));
      extra.push(thickSegment([center, apexH - 1], p, 9));
      holes.push({
        id: `apex-pivot-${p[0].toFixed(1)}-${p[1].toFixed(1)}`,
        points: canonicalHoleWinding(circlePoints(p[0], p[1], (t + 1) / 2, 32)),
        isHole: true,
        closed: true,
        layer: 'cut',
      });
    }
    return { extra, holes };
  };
  /**
   * Fixed-back-slope locking tabs on a pentagon's REAR sloped edge. The tabs
   * protrude along the back roof normal (in the pentagon plane) and enter the
   * exact through-slots cut into the back roof panel.
   */
  const backEdgeTabs = (center: number, apexRise: number, halfBase: number, rightEdge: boolean): Point2D[][] => {
    const edgeLen = Math.hypot(halfBase, apexRise);
    const cos = halfBase / edgeLen;
    const sin = apexRise / edgeLen;
    const dir: Point2D = rightEdge ? [cos, -sin] : [-cos, -sin];
    const nrm: Point2D = rightEdge ? [sin, cos] : [-sin, cos];
    const tabLen = 0.5 + t + 0.4;
    const hw = Math.max(4, t * 1.3);
    const polys: Point2D[][] = [];
    const apex: Point2D = [center, H + apexRise];
    for (const d of [edgeLen * 0.34, edgeLen * 0.62, edgeLen * 0.86]) {
      if (d > edgeLen - 10) continue;
      const p: Point2D = [apex[0] + dir[0] * d, apex[1] + dir[1] * d];
      const base: Point2D = [p[0] - nrm[0] * 1.5, p[1] - nrm[1] * 1.5];
      const tip: Point2D = [p[0] + nrm[0] * (tabLen - 1.5), p[1] + nrm[1] * (tabLen - 1.5)];
      polys.push(cleanPolygon([
        [base[0] - dir[0] * hw, base[1] - dir[1] * hw],
        [base[0] + dir[0] * hw, base[1] + dir[1] * hw],
        [tip[0] + dir[0] * hw, tip[1] + dir[1] * hw],
        [tip[0] - dir[0] * hw, tip[1] - dir[1] * hw],
      ]));
    }
    return polys;
  };

  /**
   * Pentagon apex pivot lobes. The pentagon local frame starts at world y = t,
   * so the hinge world height (ridge + ear rise) maps to `ridgeY + earRise - t`.
   */
  const apexPivotLocal = (center: number): Point2D[] => {
    const yLocal = L.ridgeY + (t + 3) * Math.tan(L.pitchRad) - t;
    return [[center - (t + 3), yLocal], [center + (t + 3), yLocal]];
  };

  const buildAll = () => {
    if (isP1 && L.sidePentagons) {
      const sideApexH = H + Math.max(12, (D / 2 - 0.5 / Math.tan(L.pitchRad)) * Math.tan(L.pitchRad));
      const sidePivots = apexPivotLocal(D / 2);
      // Front/back rectangular walls.
      const frontWindows: WindowSpec[] = [];
      for (const cx of winCols) for (const cy of winRows) frontWindows.push({ id: `f${cx.toFixed(0)}-${cy.toFixed(0)}`, cx, cy, w: winW, h: winH, style: o.windowStyle });
      buildWall({
        id: 'hb-wall-front', name: 'Front Wall', nameAr: 'الجدار الأمامي', length: W, role: 'A',
        origin: [-W / 2, t, frontZ], rotation: [0, 0, 0], outward: [0, 0, 1],
        windows: frontWindows,
        door: o.doorStyle !== 'none' ? { cx: W / 2, y0: 10, w: Math.min(58, W * 0.26), h: Math.min(96, H * 0.68) } : undefined,
        notch: { cx: W / 2, w: Math.min(46, W * 0.2), depth: 10 },
        stapleSlot: o.includeFrontLatch ? { cx: W / 2, y: H - 22, w: t + 0.2, h: 10.4 } : undefined,
        overlayFrames: o.includeWindowFrames,
        wallEngrave: o.wallEngraveStyle,
      });
      const backWindows: WindowSpec[] = [];
      for (const cx of winCols) for (const cy of winRows) backWindows.push({ id: `b${cx.toFixed(0)}-${cy.toFixed(0)}`, cx, cy, w: winW, h: winH, style: o.windowStyle });
      buildWall({
        id: 'hb-wall-back', name: 'Back Wall', nameAr: 'الجدار الخلفي', length: W, role: 'A',
        origin: [W / 2, t, backZ], rotation: [0, Math.PI, 0], outward: [0, 0, -1],
        windows: backWindows,
        attic: o.atticWindowStyle !== 'none' ? { cx: W / 2, cy: H - 24, w: Math.min(30, W * 0.14), h: Math.min(27, W * 0.126) } : undefined,
        overlayFrames: o.includeWindowFrames,
        wallEngrave: o.wallEngraveStyle,
      });
      // Full-height pentagon gables replace the side walls.
      const sideWin = (len: number): WindowSpec[] => {
        const ww = Math.min(46, len * 0.24);
        const hh = Math.min(38, H * 0.26);
        const rows = o.windowRows === 2 ? [Math.max(22, 24 + hh / 2), Math.max(22, 24 + hh / 2 + hh + 16)] : [Math.max(22, H * 0.45)];
        return rows.map((cy) => ({ id: `s${cy.toFixed(0)}`, cx: len / 2, cy, w: ww, h: hh, style: o.windowStyle }));
      };
      const ear = apexEarOutline(D / 2, sideApexH, sidePivots);
      const sideRise = Math.max(12, (D / 2 - 0.5 / Math.tan(L.pitchRad)) * Math.tan(L.pitchRad));
      const sideHalf = D / 2 - 0.5 / Math.tan(L.pitchRad);
      buildWall({
        id: 'hb-gable-left', name: 'Left Gable Wall', nameAr: 'الجدار الجملوني الأيسر', length: D, role: 'B',
        origin: [leftX, t, -D / 2], rotation: [0, -Math.PI / 2, 0], outward: [-1, 0, 0],
        windows: sideWin(D),
        attic: o.atticWindowStyle !== 'none' ? { cx: D / 2, cy: H + Math.min(28, L.gableApex * 0.42), w: Math.min(34, W * 0.16), h: Math.min(34, L.gableApex * 0.5) } : undefined,
        extraOutline: [sidePentagonOutline(D), ...ear.extra, ...(L.fixedBackSlope ? backEdgeTabs(D / 2, sideRise, sideHalf, false) : [])],
        extraHoles: ear.holes,
        overlayFrames: o.includeWindowFrames,
        wallEngrave: o.wallEngraveStyle,
      });
      const earR = apexEarOutline(D / 2, sideApexH, sidePivots);
      buildWall({
        id: 'hb-gable-right', name: 'Right Gable Wall', nameAr: 'الجدار الجملوني الأيمن', length: D, role: 'B',
        origin: [rightX, t, D / 2], rotation: [0, Math.PI / 2, 0], outward: [1, 0, 0],
        windows: sideWin(D),
        attic: o.atticWindowStyle !== 'none' ? { cx: D / 2, cy: H + Math.min(28, L.gableApex * 0.42), w: Math.min(34, W * 0.16), h: Math.min(34, L.gableApex * 0.5) } : undefined,
        extraOutline: [sidePentagonOutline(D), ...earR.extra, ...(L.fixedBackSlope ? backEdgeTabs(D / 2, sideRise, sideHalf, true) : [])],
        extraHoles: earR.holes,
        overlayFrames: o.includeWindowFrames,
        wallEngrave: o.wallEngraveStyle,
      });
    } else if (isP1) {
      // Rear-hinged / lift-off: four rectangular walls (lid gables built later).
      const frontWindows: WindowSpec[] = [];
      for (const cx of winCols) for (const cy of winRows) frontWindows.push({ id: `f${cx.toFixed(0)}-${cy.toFixed(0)}`, cx, cy, w: winW, h: winH, style: o.windowStyle });
      buildWall({
        id: 'hb-wall-front', name: 'Front Wall', nameAr: 'الجدار الأمامي', length: W, role: 'A',
        origin: [-W / 2, t, frontZ], rotation: [0, 0, 0], outward: [0, 0, 1],
        windows: frontWindows,
        door: o.doorStyle !== 'none' ? { cx: W / 2, y0: 10, w: Math.min(58, W * 0.26), h: Math.min(96, H * 0.68) } : undefined,
        notch: { cx: W / 2, w: Math.min(46, W * 0.2), depth: 10 },
        stapleSlot: o.includeFrontLatch ? { cx: W / 2, y: H - 22, w: t + 0.2, h: 10.4 } : undefined,
        overlayFrames: o.includeWindowFrames,
        wallEngrave: o.wallEngraveStyle,
      });
      const backWindows: WindowSpec[] = [];
      for (const cx of winCols) for (const cy of winRows) backWindows.push({ id: `b${cx.toFixed(0)}-${cy.toFixed(0)}`, cx, cy, w: winW, h: winH, style: o.windowStyle });
      buildWall({
        id: 'hb-wall-back', name: 'Back Wall', nameAr: 'الجدار الخلفي', length: W, role: 'A',
        origin: [W / 2, t, backZ], rotation: [0, Math.PI, 0], outward: [0, 0, -1],
        windows: backWindows,
        attic: o.atticWindowStyle !== 'none' ? { cx: W / 2, cy: H - 24, w: Math.min(30, W * 0.14), h: Math.min(27, W * 0.126) } : undefined,
        overlayFrames: o.includeWindowFrames,
        wallEngrave: o.wallEngraveStyle,
      });
      const sideWin = (): WindowSpec[] => {
        const ww = Math.min(46, D * 0.24);
        const hh = Math.min(38, H * 0.26);
        const rows = o.windowRows === 2 ? [Math.max(22, 24 + hh / 2), Math.max(22, 24 + hh / 2 + hh + 16)] : [Math.max(22, H * 0.45)];
        return rows.map((cy) => ({ id: `s${cy.toFixed(0)}`, cx: D / 2, cy, w: ww, h: hh, style: o.windowStyle }));
      };
      const rearPivot = L.lidHinge?.pivot ?? [0, L.ridgeY, -D / 2];
      const lugLocalLeft: Point2D = [rearPivot[2] + D / 2, rearPivot[1] - t];
      const lugLocalRight: Point2D = [D / 2 - rearPivot[2], rearPivot[1] - t];
      const lugFor = (p: Point2D, corner: Point2D): Point2D[][] => [
        circlePoints(p[0], p[1], 6, 32),
        thickSegment(corner, p, 9),
      ];
      buildWall({
        id: 'hb-wall-left', name: 'Left Wall (hinge lug)', nameAr: 'الجدار الأيسر (مفصل)', length: D, role: 'B',
        origin: [leftX, t, -D / 2], rotation: [0, -Math.PI / 2, 0], outward: [-1, 0, 0],
        windows: sideWin(),
        extraOutline: o.roofAccess === 'rear_hinged_full' ? lugFor(lugLocalLeft, [0, H - 12]) : undefined,
        extraHoles: o.roofAccess === 'rear_hinged_full'
          ? [{ id: 'hb-wall-left-hinge', points: canonicalHoleWinding(circlePoints(lugLocalLeft[0], lugLocalLeft[1], (t + 1) / 2, 32)), isHole: true, closed: true, layer: 'cut' }]
          : undefined,
        cornerNotch: o.roofAccess === 'rear_hinged_full' ? { x0: 0, x1: 18, depth: 5 } : undefined,
        overlayFrames: o.includeWindowFrames,
        wallEngrave: o.wallEngraveStyle,
      });
      buildWall({
        id: 'hb-wall-right', name: 'Right Wall (hinge lug)', nameAr: 'الجدار الأيمن (مفصل)', length: D, role: 'B',
        origin: [rightX, t, D / 2], rotation: [0, Math.PI / 2, 0], outward: [1, 0, 0],
        windows: sideWin(),
        extraOutline: o.roofAccess === 'rear_hinged_full' ? lugFor(lugLocalRight, [D, H - 12]) : undefined,
        extraHoles: o.roofAccess === 'rear_hinged_full'
          ? [{ id: 'hb-wall-right-hinge', points: canonicalHoleWinding(circlePoints(lugLocalRight[0], lugLocalRight[1], (t + 1) / 2, 32)), isHole: true, closed: true, layer: 'cut' }]
          : undefined,
        cornerNotch: o.roofAccess === 'rear_hinged_full' ? { x0: D - 18, x1: D, depth: 5 } : undefined,
        overlayFrames: o.includeWindowFrames,
        wallEngrave: o.wallEngraveStyle,
      });
    } else {
      // Preset 2: fixed pentagon facades + side walls.
      const apexH = Math.max(20, (W / 2 - 0.5 / Math.tan(L.pitchRad)) * Math.tan(L.pitchRad));
      const faceApexH = H + Math.max(12, (W / 2 - 0.5 / Math.tan(L.pitchRad)) * Math.tan(L.pitchRad));
      const facePivots = apexPivotLocal(W / 2);
      const ear = apexEarOutline(W / 2, faceApexH, facePivots);
      const frontWindows: WindowSpec[] = [];
      const atticCy = H + Math.min(30, apexH * 0.45);
      const frenchCx = W * 0.3;
      const frenchW = Math.min(44, W * 0.25);
      const frenchH = Math.min(54, H * 0.46);
      const heartsHoles: Contour2D[] = [];
      if (o.includeIntertwinedHearts) {
        const hx = W * 0.76;
        const hy = Math.max(24, H * 0.24);
        const hw = Math.min(36, W * 0.2);
        const hh = hw * 0.94;
        const outerA = heartPoints(hx - hw * 0.28, hy, hw * 0.82, hh * 0.82, 64);
        const outerB = heartPoints(hx + hw * 0.28, hy + 3, hw * 0.82, hh * 0.82, 64);
        const innerA = heartPoints(hx - hw * 0.28, hy, hw * 0.42, hh * 0.42, 48);
        const innerB = heartPoints(hx + hw * 0.28, hy + 3, hw * 0.42, hh * 0.42, 48);
        const outer = unionShapes([outerA, outerB]);
        const inner = unionShapes([innerA, innerB]);
        // A stencil bridge through the top of the merged ring keeps the twin
        // heart centres attached to the wall (one C-shaped, valid cut loop).
        const bridge = [rectPts(hx - 3, hy - hh * 0.05, 6, hh * 0.95)];
        const rings = differenceShapes(outer, [...inner, ...bridge]);
        rings.forEach((ring, i) => heartsHoles.push({
          id: `hb-gable-front-hearts-${i}`,
          points: canonicalHoleWinding(ring),
          isHole: true,
          closed: true,
          layer: 'cut',
        }));
      }
      // Auto-fit stencil quote inside the wall with 14 mm side margins.
      const quoteHoles: Contour2D[] = [];
      const rawQuote = stencilTextPolys(o.facadeText, Math.max(9, H * 0.11));
      if (rawQuote.length > 0) {
        const fitted = fitPolyList(rawQuote, W / 2, H * 0.76, W - 28, Math.max(9, H * 0.11));
        fitted.forEach((poly, i) => quoteHoles.push({
          id: `hb-gable-front-quote-${i}`,
          points: canonicalHoleWinding(poly),
          isHole: true,
          closed: true,
          layer: 'cut',
        }));
      }
      buildWall({
        id: 'hb-gable-front', name: 'Front Gable Facade', nameAr: 'واجهة البيت الأمامية', length: W, role: 'A',
        origin: [-W / 2, t, frontZ], rotation: [0, 0, 0], outward: [0, 0, 1],
        windows: o.doorStyle === 'french_tall' ? [] : [],
        attic: o.atticWindowStyle !== 'none' ? { cx: W / 2, cy: atticCy, w: Math.min(36, W * 0.22), h: Math.min(34, apexH * 0.55) } : undefined,
        door: o.doorStyle !== 'none' ? { cx: frenchCx, y0: 8, w: frenchW, h: frenchH } : undefined,
        extraOutline: [pentagonOutline(), ...ear.extra, ...(L.fixedBackSlope ? backEdgeTabs(W / 2, Math.max(12, apexH), W / 2 - 0.5 / Math.tan(L.pitchRad), false) : [])],
        extraHoles: [...ear.holes, ...heartsHoles, ...quoteHoles],
        overlayFrames: o.includeWindowFrames,
        wallEngrave: o.wallEngraveStyle,
      });
      const earB = apexEarOutline(W / 2, faceApexH, facePivots);
      buildWall({
        id: 'hb-gable-back', name: 'Back Gable Facade', nameAr: 'الواجهة الخلفية', length: W, role: 'A',
        origin: [W / 2, t, backZ], rotation: [0, Math.PI, 0], outward: [0, 0, -1],
        windows: [{ id: 'b0', cx: W / 2, cy: Math.max(24, H * 0.34), w: Math.min(52, W * 0.3), h: Math.min(44, H * 0.34), style: o.windowStyle }],
        attic: o.atticWindowStyle !== 'none' ? { cx: W / 2, cy: atticCy, w: Math.min(34, W * 0.2), h: Math.min(30, apexH * 0.5) } : undefined,
        extraOutline: [pentagonOutline(), ...earB.extra, ...(L.fixedBackSlope ? backEdgeTabs(W / 2, Math.max(12, apexH), W / 2 - 0.5 / Math.tan(L.pitchRad), true) : [])],
        extraHoles: earB.holes,
        overlayFrames: o.includeWindowFrames,
        wallEngrave: o.wallEngraveStyle,
      });
      const sideW = Math.min(44, D * 0.3);
      const sideH = Math.min(36, H * 0.3);
      const sideRows = o.windowRows === 2 ? [Math.max(22, 22 + sideH / 2), Math.max(22, 22 + sideH / 2 + sideH + 16)] : [Math.max(22, H * 0.4)];
      const sideWin = (): WindowSpec[] =>
        sideRows.map((cy) => ({ id: `s${cy.toFixed(0)}`, cx: D / 2, cy, w: sideW, h: sideH, style: o.windowStyle }));
      buildWall({
        id: 'hb-wall-left', name: 'Left Illuminated Wall', nameAr: 'الجدار الأيسر المضيء', length: D, role: 'B',
        origin: [leftX, t, -D / 2], rotation: [0, -Math.PI / 2, 0], outward: [-1, 0, 0],
        windows: sideWin(), overlayFrames: o.includeWindowFrames, wallEngrave: o.wallEngraveStyle,
      });
      buildWall({
        id: 'hb-wall-right', name: 'Right Illuminated Wall', nameAr: 'الجدار الأيمن المضيء', length: D, role: 'B',
        origin: [rightX, t, D / 2], rotation: [0, Math.PI / 2, 0], outward: [1, 0, 0],
        windows: sideWin(), overlayFrames: o.includeWindowFrames, wallEngrave: o.wallEngraveStyle,
      });
    }
  };
  buildAll();

  /* ── 4. Bottom-tab and corner-seam records ─────────────────────────────── */
  const registerBottomTabs = (wallId: string, key: 'front' | 'back' | 'left' | 'right') => {
    const wallPart = wallParts[wallId];
    if (!wallPart) return;
    wallTabPlans[key].spans.forEach((span, i) => {
      const world = bottomTabWorlds[key]?.[i];
      if (!world) return;
      register('mortise', wallPart, basePart, world, span.end - span.start, t, t, `hb-j-base-${key}-${i}`);
    });
  };
  registerBottomTabs('hb-wall-front', 'front');
  registerBottomTabs('hb-gable-front', 'front');
  registerBottomTabs('hb-wall-back', 'back');
  registerBottomTabs('hb-gable-back', 'back');
  registerBottomTabs('hb-wall-left', 'left');
  registerBottomTabs('hb-gable-left', 'left');
  registerBottomTabs('hb-wall-right', 'right');
  registerBottomTabs('hb-gable-right', 'right');

  const seamWorld = (x: number, z: number, y: number): V3 => [x, t + y, z];
  const registerSeam = (maleId: string, femaleId: string, world: V3, span: { start: number; end: number }, label: string) => {
    const male = wallParts[maleId];
    const female = wallParts[femaleId];
    if (!male || !female) return;
    register('finger', male, female, world, span.end - span.start, t, t, label);
  };
  const frontWallId = isP1 ? 'hb-wall-front' : 'hb-gable-front';
  const backWallId = isP1 ? 'hb-wall-back' : 'hb-gable-back';
  const leftWallId = isP1 && L.sidePentagons ? 'hb-gable-left' : 'hb-wall-left';
  const rightWallId = isP1 && L.sidePentagons ? 'hb-gable-right' : 'hb-wall-right';
  const seamX = W / 2 - t / 2;
  const seamZ = D / 2 - t / 2;
  seamPlan.spans.forEach((span, i) => {
    const cy = (span.start + span.end) / 2;
    registerSeam(frontWallId, leftWallId, seamWorld(-seamX, seamZ, cy), span, `hb-j-seam-fl-${i}`);
    registerSeam(frontWallId, rightWallId, seamWorld(seamX, seamZ, cy), span, `hb-j-seam-fr-${i}`);
    registerSeam(backWallId, rightWallId, seamWorld(seamX, -seamZ, cy), span, `hb-j-seam-br-${i}`);
    registerSeam(backWallId, leftWallId, seamWorld(-seamX, -seamZ, cy), span, `hb-j-seam-bl-${i}`);
  });

  /* ── 5. Top collar ─────────────────────────────────────────────────────── */
  let collarPart: Part2D | null = null;
  if (o.hasTopCollar) {
    const ox = W / 2 - t;
    const oz = D / 2 - t;
    const body = roundedRectPoints(-ox, -oz, ox * 2, oz * 2, 4, 8);
    const tabs: Point2D[][] = [];
    for (const sx of [-1, 1]) {
      tabs.push(rectPts(sx * (W / 2 - 16), -9, 18, 18));
      tabs.push(rectPts(sx * (W / 2 - 16), -oz, 18, t));
    }
    for (const sx of [-1, 1]) {
      tabs.push(rectPts(-9, sx * (D / 2 - 16), 18, 18));
      tabs.push(rectPts(-ox, sx * (D / 2 - 16) + (sx > 0 ? 0 : -t), t, 18));
    }
    // Rebuild tabs cleanly: front/back tabs extend through the wall thickness.
    const tabRects: Point2D[][] = [];
    for (const sx of [-1, 1]) {
      tabRects.push(rectPts(sx * (W / 2 - 16) - 9, oz - 1, 18, t + 1));
      tabRects.push(rectPts(sx * (W / 2 - 16) - 9, -oz - t, 18, t + 1));
      tabRects.push(rectPts(ox - 1, sx * (D / 2 - 16) - 9, t + 1, 18));
      tabRects.push(rectPts(-ox - t, sx * (D / 2 - 16) - 9, t + 1, 18));
    }
    void tabs;
    const outer = body;
    void tabRects;
    const inner = roundedRectPoints(-ox + 12, -oz + 12, (ox - 12) * 2, (oz - 12) * 2, 3, 6);
    const collar = buildPanelPart({
      id: 'hb-top-collar',
      name: 'Internal Top Stiffening Collar',
      nameAr: 'حلقة التقوية العلوية الداخلية',
      thickness: t,
      outer,
      holes: [{ id: 'hb-top-collar-opening', points: canonicalHoleWinding(inner), isHole: true, closed: true, layer: 'cut' }],
    });
    placeAtLocalOrigin(collar, [0, L.collarY, 0], baseRotation);
    parts.push(collar);
    collarPart = collar;
  }

  /* ── 6. Roof slopes ────────────────────────────────────────────────────── */
  const roofFrames: Record<'front' | 'back', { origin: V3; rotation: V3 }> = {} as never;
  const roofParts: Record<'front' | 'back', Part2D> = {} as never;
  const roofHoles: Record<'front' | 'back', { cx: number; cy: number; w: number; h: number } | null> = {
    front: null,
    back: null,
  };
  const lidTabDistances = (): number[] => {
    const edgeLen = Math.hypot(L.gableHalfBase, L.gableApex);
    return [edgeLen * 0.34, edgeLen * 0.62, edgeLen * 0.86];
  };
  const tabWidth = Math.max(8, t * 2.6);
  const gableSlotX = (side: 'front' | 'back'): number => {
    if (isP1) return L.gableX;
    return side === 'front' ? L.gablePlaneZ : L.gablePlaneZ;
  };

  const sideFrames = (side: 'front' | 'back'): { xAxis: V3; yAxis: V3; rotation: V3 } => {
    const s = Math.sin(L.pitchRad);
    const c = Math.cos(L.pitchRad);
    const xAxis: V3 = isP1
      ? side === 'front' ? [1, 0, 0] : [-1, 0, 0]
      : side === 'front' ? [0, 0, -1] : [0, 0, 1];
    const yAxis: V3 = isP1
      ? side === 'front' ? [0, s, -c] : [0, s, c]
      : side === 'front' ? [-c, s, 0] : [c, s, 0];
    return { xAxis, yAxis, rotation: eulerFromFrame(xAxis, yAxis) };
  };

  const buildRoof = (side: 'front' | 'back'): Part2D => {
    const { rotation } = sideFrames(side);
    roofFrames[side] = { origin: [0, L.ridgeY, 0], rotation };
    const halfW = L.ridgeLen / 2;
    const valleyY = -L.roofSlopeLen;
    const eavePts = convexEave(-halfW, halfW, valleyY, L.lobeDepth, o.eaveStyle);
    const pts: Point2D[] = [...eavePts, [halfW, 0], [-halfW, 0]];
    let outer = cleanPolygon(pts);
    void outer;

    const holes: Contour2D[] = [];
    // Seam slots for a fixed back slope / rigid lid (gable/pentagon tabs).
    const needSlots = (L.rigidLid && isP1) || (L.fixedBackSlope && side === 'back');
    if (needSlots) {
      const slotX = isP1
        ? L.fixedBackSlope
          ? [L.gablePlaneX, -L.gablePlaneX]
          : [L.gableX, -L.gableX]
        : [L.gablePlaneZ, -L.gablePlaneZ];
      for (const gx of slotX) {
        lidTabDistances().forEach((d, i) => {
          holes.push({
            id: `hb-roof-${side}-tab-slot-${gx.toFixed(1)}-${i}`,
            points: canonicalHoleWinding(rectPts(gx - t / 2, -d - tabWidth / 2, t, tabWidth)),
            isHole: true,
            closed: true,
            layer: 'cut',
          });
        });
      }
      void gableSlotX;
    }

    // Photo roof window.
    const photoWanted =
      (side === 'front' && o.roofPhotoSide !== 'none') ||
      (side === 'back' && o.roofPhotoSide === 'both');
    if (photoWanted) {
      const w = L.ridgeLen * 0.62;
      const maxEaveY = (L.width / 2 - t - 2) / Math.cos(L.pitchRad);
      const h = Math.min(L.roofSlopeLen * 0.42, Math.max(18, maxEaveY - L.roofSlopeLen * 0.3));
      const cx = 0;
      const cy = -(L.roofSlopeLen * 0.3 + h / 2);
      roofHoles[side] = { cx, cy, w, h };
      holes.push({
        id: `hb-roof-${side}-photo-opening`,
        points: canonicalHoleWinding(roundedRectPoints(cx - w / 2, cy - h / 2, w, h, Math.min(10, w * 0.12), 12)),
        isHole: true,
        closed: true,
        layer: 'cut',
      });
    }

    // Two hinge through-mortise slots for the roof's own pivot ears.
    const movingHinge = side === 'front' ? L.frontHinge : L.backHinge;
    const earSpan = isP1 ? L.gablePlaneX + t + 0.4 : L.gablePlaneZ + t + 0.4;
    const hingeTabW = Math.max(12, t * 4.5);
    const hingeSlotDist = 20;
    if (movingHinge) {
      for (const sign of [-1, 1]) {
        const slotLocalX = isP1
          ? side === 'front' ? sign * earSpan : -sign * earSpan
          : side === 'front' ? -sign * earSpan : sign * earSpan;
        holes.push({
          id: `hb-roof-${side}-hinge-slot-${sign < 0 ? 'a' : 'b'}`,
          points: canonicalHoleWinding(
            rectPts(slotLocalX - t / 2, -hingeSlotDist - hingeTabW / 2, t, hingeTabW)
          ),
          isHole: true,
          closed: true,
          layer: 'cut',
        });
      }
    }

    // Latch bracket slot through the front roof.
    if (side === 'front' && o.includeFrontLatch) {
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

    const engravings: Contour2D[] = [];
    const hinge = side === 'front' ? L.frontHinge : L.backHinge;
    const groupId = hinge?.groupId ?? (L.liftGroupId ?? 'house-roof-lid');
    const activeHinge = hinge ?? L.lidHinge;
    const meta: Part2D['meta'] = {
      ledGlow: photoWanted,
      ...(activeHinge
        ? {
            hingeGroupId: activeHinge.groupId,
            hingePivotWorld: activeHinge.pivot,
            hingeAxis: activeHinge.axis,
            maxOpenAngleDeg: activeHinge.maxAngleDeg,
            hingeDirection: activeHinge.direction,
          }
        : L.liftGroupId
          ? { liftGroupId: L.liftGroupId, liftDistanceMm: L.liftDistance }
          : {}),
    };
    void groupId;

    const part = buildPanelPart({
      id: `hb-roof-${side}`,
      name: side === 'front' ? 'Sloped Roof — Front' : 'Sloped Roof — Back',
      nameAr: side === 'front' ? 'سقف مائل — أمامي' : 'سقف مائل — خلفي',
      thickness: t,
      outer,
      holes,
      engravings,
      meta,
    });
    placeAtLocalOrigin(part, roofFrames[side].origin, rotation);
    parts.push(part);
    roofParts[side] = part;

    // Shingle engraving (kept clear of the photo opening and the latch slot).
    if (o.roofShinglePattern !== 'none') {
      const keep: Box2[] = holes.map((h) => bboxOf(h.points));
      const strokes: Contour2D[] = [];
      const addStroke = (pts: Point2D[], id: string) => {
        const box = bboxOf(pts);
        if (keep.some((k) => boxesOverlap(box, k, 3))) return;
        strokes.push({ id: `hb-roof-${side}-shingle-${id}`, points: canonicalWinding(pts), isHole: false, closed: true, layer: 'engrave' });
      };
      const rows = Math.max(2, Math.floor(L.roofSlopeLen / 20));
      if (o.roofShinglePattern === 'rounded_scales') {
        for (let r = 0; r < rows; r++) {
          const y = -14 - r * 18;
          if (y < valleyY + 6) break;
          const offset = (r % 2) * 11;
          for (let x = -halfW + 12 + offset; x < halfW - 8; x += 22) {
            const arc: Point2D[] = [];
            for (let k = 0; k <= 10; k++) {
              const a = Math.PI * (k / 10);
              arc.push([x + Math.cos(a) * 10, y + Math.sin(a) * 5]);
            }
            arc.push([x - 10, y], [x + 10, y]);
            addStroke(cleanPolygon(arc), `s${r}-${x.toFixed(0)}`);
          }
        }
      } else {
        for (let r = 0; r < rows; r++) {
          const y = -16 - r * 18;
          if (y < valleyY + 8) break;
          const offset = (r % 2) * 12;
          for (let x = -halfW + 12 + offset; x < halfW - 8; x += 24) {
            const hex = [...arcPoints(x, y, 10, 0, 360, 6)];
            addStroke(cleanPolygon(hex), `h${r}-${x.toFixed(0)}`);
          }
        }
      }
      part.contours.push(...strokes);
      part.bounds = boundsOf(part.contours.flatMap((c) => c.points));
    }
    return part;
  };
  const canonicalWinding = (pts: Point2D[]): Point2D[] => canonicalOuter(cleanPolygon(pts));

  const roofFront = buildRoof('front');
  const roofBack = buildRoof('back');

  /* ── 7. Ridge ears, keepers and lid gables ─────────────────────────────── */
  // Ear slabs sit strictly OUTBOARD of the gable plate (0.4 mm clearance).
  const earX = (sign: number): number => sign * (L.gablePlaneX + t + 0.4);
  const earZ = (sign: number): number => sign * (L.gablePlaneZ + t + 0.4);
  const ridgeModes = o.roofAccess === 'ridge_dual_wings' || o.roofAccess === 'ridge_single_wing';
  const pivotRise = L.ridgeY + (t + 3) * Math.tan(L.pitchRad) - L.wallTop;
  const slopeEar = (side: 'front' | 'back', sign: number): void => {
    const hinge = side === 'front' ? L.frontHinge : L.backHinge;
    if (!hinge) return;
    const pz = side === 'front' ? -(t + 3) : t + 3;
    const rotation: V3 = isP1 ? eulerFromFrame([0, 0, 1], [0, 1, 0]) : [0, 0, 0];
    const origin: V3 = isP1 ? [earX(sign), L.wallTop, 0] : [0, L.wallTop, earZ(sign)];
    const pivotLocal: Point2D = [pz, pivotRise];
    const roofPart = roofParts[side];
    const earSpan = isP1 ? L.gablePlaneX + t + 0.4 : L.gablePlaneZ + t + 0.4;
    const slotLocalX = isP1
      ? side === 'front' ? sign * earSpan : -sign * earSpan
      : side === 'front' ? -sign * earSpan : sign * earSpan;
    const d = 20;
    const tw = Math.max(12, t * 4.5);
    const c = Math.cos(L.pitchRad);
    const sn = Math.sin(L.pitchRad);
    const hingeWorld = partLocalToWorld(roofPart, [slotLocalX, -d]);
    const pLocal: Point2D = isP1
      ? [hingeWorld[2], hingeWorld[1] - L.wallTop]
      : [hingeWorld[0], hingeWorld[1] - L.wallTop];
    const slopeDir: Point2D = [side === 'front' ? c : -c, -sn];
    const normalDir: Point2D = [side === 'front' ? sn : -sn, c];
    const tabHalfLen = (t + 1.2) / 2;
    const tabHalfW = tw / 2;
    const tabPoly = cleanPolygon([
      [pLocal[0] + slopeDir[0] * tabHalfW + normalDir[0] * tabHalfLen, pLocal[1] + slopeDir[1] * tabHalfW + normalDir[1] * tabHalfLen],
      [pLocal[0] - slopeDir[0] * tabHalfW + normalDir[0] * tabHalfLen, pLocal[1] - slopeDir[1] * tabHalfW + normalDir[1] * tabHalfLen],
      [pLocal[0] - slopeDir[0] * tabHalfW - normalDir[0] * tabHalfLen, pLocal[1] - slopeDir[1] * tabHalfW - normalDir[1] * tabHalfLen],
      [pLocal[0] + slopeDir[0] * tabHalfW - normalDir[0] * tabHalfLen, pLocal[1] + slopeDir[1] * tabHalfW - normalDir[1] * tabHalfLen],
    ]);
    const disc = circlePoints(pivotLocal[0], pivotLocal[1], 7, 32);
    const tabOuter: Point2D = [
      pLocal[0] + normalDir[0] * tabHalfLen,
      pLocal[1] + normalDir[1] * tabHalfLen,
    ];
    const neck = thickSegment(pivotLocal, tabOuter, Math.max(8, tw * 0.7));
    const earShape = unionShapes([disc, neck, tabPoly]).sort((a, b) => Math.abs(planeArea(b)) - Math.abs(planeArea(a)))[0] ?? disc;
    const ear = buildPanelPart({
      id: `hb-roof-ear-${side}-${sign < 0 ? 'a' : 'b'}`,
      name: 'Roof Pivot Ear',
      nameAr: 'أذن مفصل السقف',
      thickness: t,
      outer: earShape,
      holes: [
        {
          id: `hb-roof-ear-${side}-${sign < 0 ? 'a' : 'b'}-hole`,
          points: canonicalHoleWinding(circlePoints(pivotLocal[0], pivotLocal[1], (t + 1) / 2, 32)),
          isHole: true,
          closed: true,
          layer: 'cut',
        },
      ],
      meta: {
        hingeGroupId: hinge.groupId,
        hingePivotWorld: hinge.pivot,
        hingeAxis: hinge.axis,
        maxOpenAngleDeg: hinge.maxAngleDeg,
        hingeDirection: hinge.direction,
      },
    });
    placeAtLocalOrigin(ear, origin, rotation);
    parts.push(ear);
    // Real SmartJoineryEngine tab -> through-slot registration into the host roof.
    register('mortise', ear, roofPart, hingeWorld, tw, t + 1.2, t, `hb-j-roof-ear-${side}-${sign < 0 ? 'a' : 'b'}`);
    void gableSlotX;
  };
  if (ridgeModes) {
    for (const sign of [-1, 1]) {
      slopeEar('front', sign);
      if (o.roofAccess === 'ridge_dual_wings') slopeEar('back', sign);
    }
  }

  // Rigid lid gable triangles (preset 1 rear/lift modes).
  if (isP1 && L.rigidLid) {
    const buildLidGable = (side: 'left' | 'right'): Part2D => {
      const origin: V3 = [side === 'left' ? -L.gableX : L.gableX, L.wallTop, 0];
      const rotation: V3 = eulerFromFrame([0, 0, 1], [0, 1, 0]);
      const rearPivot: Point2D = [(L.lidHinge?.pivot[2] ?? -D / 2), (L.lidHinge?.pivot[1] ?? L.ridgeY) - L.wallTop];
      const rearX = L.lidHinge?.pivot[2] ?? -(D / 2 + o.eaveOverhang * Math.cos(L.pitchRad));
      const rearY = (L.lidHinge?.pivot[1] ?? (L.ridgeY - L.roofCutLen * Math.sin(L.pitchRad))) - L.wallTop;
      const baseY = 0.5;
      const triangle = [[-L.gableHalfBase, baseY], [L.gableHalfBase, baseY], [0, L.gableApex + baseY]] as Point2D[];
      // The pivot neck leaves from the REAR BASE CORNER only, then steps
      // OUTSIDE the rear wall's Z band before it descends to the pivot, so the
      // closed lid never passes through the back wall and the bottom edge stays
      // perfectly straight across the front/middle span.
      const neck = thickPolyline(
        [[-L.gableHalfBase + 2, baseY + 2.5], [-(D / 2 + 6), baseY + 2.5], [rearX, rearY]],
        5
      );
      const ear = circlePoints(rearX, rearY, 6, 32);
      // Tabs on both sloped edges (through-slots in both roofs).
      const edgeLen = Math.hypot(L.gableHalfBase, L.gableApex);
      const tabs: Point2D[][] = [];
      for (const edge of [-1, 1] as const) {
        for (const d of lidTabDistances()) {
          const px = edge * L.gableHalfBase * (d / edgeLen);
          const py = 0.5 + L.gableApex * (1 - d / edgeLen);
          const nx = edge * Math.sin(L.pitchRad);
          const ny = Math.cos(L.pitchRad);
          const ux = -edge * Math.cos(L.pitchRad);
          const uy = Math.sin(L.pitchRad);
          const tabLen = 0.5 + t + 0.4;
          const baseX = px - nx * 1.5;
          const baseY = py - ny * 1.5;
          const tipX = px + nx * (tabLen - 1.5);
          const tipY = py + ny * (tabLen - 1.5);
          const hw = tabWidth / 2;
          tabs.push(cleanPolygon([
            [baseX - ux * hw, baseY - uy * hw],
            [baseX + ux * hw, baseY + uy * hw],
            [tipX + ux * hw, tipY + uy * hw],
            [tipX - ux * hw, tipY - uy * hw],
          ]));
        }
      }
      void rearPivot;
      const outer = unionShapes([triangle, neck, ear, ...tabs])[0] ?? triangle;
      const holes: Contour2D[] = [];
      if (o.atticWindowStyle !== 'none') {
        const atticR = Math.min(17, L.gableApex * 0.34);
        const atticCy = Math.max(atticR + 4, L.gableApex * 0.42);
        const shape = atticShape(o.atticWindowStyle, 0, atticCy, atticR * 2, atticR * 2, mullion);
        shape.holes.forEach((h, i) => holes.push({
          id: `hb-gable-${side}-attic-${i}`, points: canonicalHoleWinding(h), isHole: true, closed: true, layer: 'cut',
        }));
        // The lid-gable attic overlay is attached directly to the gable below
        // (it must inherit the lid hinge group, so it cannot ride the wall
        // overlay pass).
      }
      if (o.roofAccess === 'rear_hinged_full') {
        holes.push({ id: `hb-gable-${side}-hinge`, points: canonicalHoleWinding(circlePoints(rearX, rearY, (t + 1) / 2, 32)), isHole: true, closed: true, layer: 'cut' });
      }
      const part = buildPanelPart({
        id: `hb-gable-${side}`,
        name: `Gable End — ${side}`,
        nameAr: side === 'left' ? 'مثلث جانبي — يسار' : 'مثلث جانبي — يمين',
        thickness: t,
        outer,
        holes,
        meta: L.lidHinge
          ? {
              hingeGroupId: L.lidHinge.groupId,
              hingePivotWorld: L.lidHinge.pivot,
              hingeAxis: L.lidHinge.axis,
              maxOpenAngleDeg: L.lidHinge.maxAngleDeg,
              hingeDirection: L.lidHinge.direction,
            }
          : L.liftGroupId
            ? { liftGroupId: L.liftGroupId, liftDistanceMm: L.liftDistance }
            : {},
      });
      placeAtLocalOrigin(part, origin, rotation);
      parts.push(part);
      // Register the gable tabs to the roofs for the rigid lid.
      for (const roofSide of ['front', 'back'] as const) {
        const roofPart = roofSide === 'front' ? roofFront : roofBack;
        for (const d of lidTabDistances()) {
          const world = partLocalToWorld(roofPart, partWorldToLocal(roofPart, partLocalToWorld(part, [0, L.gableApex * (1 - d / Math.hypot(L.gableHalfBase, L.gableApex))])));
          register('angled', part, roofPart, world, tabWidth, 0.5 + t + 0.4, t, `hb-j-gable-${side}-${roofSide}-${d.toFixed(1)}`);
        }
      }
      return part;
    };
    const lidLeft = buildLidGable('left');
    const lidRight = buildLidGable('right');
    if (o.atticWindowStyle !== 'none' && o.includeWindowFrames) {
      for (const [side, gable] of [['left', lidLeft], ['right', lidRight]] as const) {
        const atticR = Math.min(17, L.gableApex * 0.34);
        const atticCy = Math.max(atticR + 4, L.gableApex * 0.42);
        const shape = atticShape(o.atticWindowStyle, 0, atticCy, atticR * 2, atticR * 2, mullion);
        if (shape.frameOuter.length < 3) continue;
        const overlay = buildPanelPart({
          id: `hb-attic-frame-${side}`,
          name: 'Attic Window Overlay Frame',
          nameAr: side === 'left' ? 'إطار النافذة العلوية — يسار' : 'إطار النافذة العلوية — يمين',
          thickness: aT,
          outer: shape.frameOuter,
          holes: shape.frameHoles.map((h, i) => ({ id: `attic-bore-${i}`, points: canonicalHoleWinding(h), isHole: true, closed: true, layer: 'cut' })),
          extrudeDepth: aT,
          material: 'acrylic',
          meta: L.lidHinge
            ? {
                hingeGroupId: L.lidHinge.groupId,
                hingePivotWorld: L.lidHinge.pivot,
                hingeAxis: L.lidHinge.axis,
                maxOpenAngleDeg: L.lidHinge.maxAngleDeg,
                hingeDirection: L.lidHinge.direction,
              }
            : L.liftGroupId
              ? { liftGroupId: L.liftGroupId, liftDistanceMm: L.liftDistance }
              : {},
        });
        const rotation: V3 = eulerFromFrame([0, 0, 1], [0, 1, 0]);
        const origin: V3 = [side === 'left' ? -L.gableX : L.gableX, L.wallTop, 0];
        placeAtLocalOrigin(overlay, origin, rotation, (side === 'left' ? 1 : -1) * (t / 2 + aT / 2 + 0.15));
        parts.push(overlay);
        void gable;
      }
    }
  }

  /* ── 8. Front hasp latch ───────────────────────────────────────────────── */
  let stapleCenterWorld: V3 = [0, t + H - 22, D / 2 + 8];
  if (o.includeFrontLatch) {
    const frontWall = wallParts['hb-wall-front'];
    const doorFrameTop = frontWall
      ? t + 10 + Math.min(96, H * 0.68) + 4
      : t + H - 40;
    const stapleWorldY = Math.max(doorFrameTop + 8, t + H - 22);
    const slotLocalY = stapleWorldY - t;
    stapleCenterWorld = [0, stapleWorldY, D / 2 + 8];
    if (frontWall) {
      // The wall already carries the staple slot at H-22; move it if the door
      // frame is taller. Both are generated here for exact clearance.
      const slot = frontWall.contours.find((c) => c.id?.includes('staple-slot'));
      if (slot) {
        const localY = slotLocalY;
        const b = bboxOf(slot.points);
        const dy = localY - (b.y0 + b.y1) / 2;
        if (Math.abs(dy) > 0.01) {
          slot.points = canonicalHoleWinding(slot.points.map(([x, y]) => [x, y + dy] as Point2D));
          frontWall.bounds = boundsOf(frontWall.contours.flatMap((c) => c.points));
        }
      }
    }
    const pivot = L.latchPivot;
    const bracketRotation: V3 = eulerFromFrame([1, 0, 0], [0, 1, 0]);
    const bracketOuter = [[-10, -4], [10, -4], [10, 8], [-10, 8]] as Point2D[];
    const tabLen = L.ridgeProjection + 0.6;
    const bracketPart = buildPanelPart({
      id: 'hb-latch-bracket',
      name: 'Hasp Latch Bracket',
      nameAr: 'حاملة القفل الأمامي',
      thickness: t,
      // The plate itself crosses the sloped roof through its slot: no extra tab.
      outer: cleanPolygon(bracketOuter),
      holes: [{ id: 'hb-latch-bracket-pivot', points: canonicalHoleWinding(circlePoints(0, 0, (t + 1.2) / 2, 32)), isHole: true, closed: true, layer: 'cut' }],
      meta: (() => {
        const host = L.frontHinge ?? L.lidHinge;
        if (host) {
          return {
            hingeGroupId: host.groupId,
            hingePivotWorld: host.pivot,
            hingeAxis: host.axis,
            maxOpenAngleDeg: host.maxAngleDeg,
            hingeDirection: host.direction,
          };
        }
        return L.liftGroupId ? { liftGroupId: L.liftGroupId, liftDistanceMm: L.liftDistance } : {};
      })(),
    });
    placeAtLocalOrigin(bracketPart, [pivot[0], pivot[1], pivot[2]], bracketRotation);
    parts.push(bracketPart);
    const roofSlotLy = -pivot[2] / Math.cos(L.pitchRad);
    register('angled', bracketPart, roofFront, partLocalToWorld(roofFront, [0, roofSlotLy]), 18, tabLen, L.ridgeProjection, 'hb-j-latch-bracket-roof');

    const barLength = 26;
    const barSlotW = t + 1.2;
    const barOuter = [[-5, 0], [5, 0], [5, -barLength], [-5, -barLength]] as Point2D[];
    const barSlot = rectPts(-barSlotW / 2, -barLength - 1, barSlotW, 24);
    const barPart = buildPanelPart({
      id: 'hb-latch-bar',
      name: 'Swinging Hasp Bar',
      nameAr: 'قضيب القفل المتأرجح',
      thickness: t,
      outer: differenceShapes([barOuter], [barSlot])[0] ?? barOuter,
      holes: [{ id: 'hb-latch-bar-pivot', points: canonicalHoleWinding(circlePoints(0, 0, (t + 1.2) / 2, 32)), isHole: true, closed: true, layer: 'cut' }],
      meta: (() => {
        const host = L.frontHinge ?? L.lidHinge;
        if (!host) return { liftGroupId: L.liftGroupId ?? 'house-roof-lid', liftDistanceMm: L.liftDistance };
        return {
          hingeGroupId: 'house-latch',
          hingeParentGroupId: host.groupId,
          hingePivotWorld: [pivot[0], pivot[1], pivot[2] + 6],
          hingeAxis: [0, 0, 1],
          maxOpenAngleDeg: 90,
          hingeDirection: 1,
        };
      })(),
    });
    placeAtLocalOrigin(barPart, [pivot[0], pivot[1], pivot[2] + 6], bracketRotation);
    parts.push(barPart);

    const pinCenterZ = pivot[2] + 5;
    const pinRotation: V3 = eulerFromFrame([0, 0, 1], [1, 0, 0]);
    const pinPart = buildPanelPart({
      id: 'hb-latch-pin',
      name: 'Wooden Latch Pin',
      nameAr: 'مسمار القفل الخشبي',
      thickness: t,
      outer: roundedRectPoints(-5, -(t * 0.36), 10, t * 0.72, t * 0.28, 8),
      meta: (() => {
        const host = L.frontHinge ?? L.lidHinge;
        if (!host) return { liftGroupId: L.liftGroupId ?? 'house-roof-lid', liftDistanceMm: L.liftDistance };
        return {
          hingeGroupId: 'house-latch',
          hingeParentGroupId: host.groupId,
          hingePivotWorld: [pivot[0], pivot[1], pinCenterZ],
          hingeAxis: [0, 0, 1],
          maxOpenAngleDeg: 90,
          hingeDirection: 1,
        };
      })(),
    });
    placeAtLocalOrigin(pinPart, [pivot[0], pivot[1], pinCenterZ], pinRotation);
    parts.push(pinPart);

    // Protruding staple strip through the front wall.
    const stapleRotation: V3 = eulerFromFrame([0, 0, 1], [0, 1, 0]);
    const staplePart = buildPanelPart({
      id: 'hb-latch-staple',
      name: 'Protruding Wooden Staple',
      nameAr: 'عرشور القفل الخشبي',
      thickness: t,
      outer: roundedRectPoints(-12, -5, 24, 10, 3, 8),
      holes: [{ id: 'hb-latch-staple-hole', points: canonicalHoleWinding(circlePoints(7, 0, 2.4, 24)), isHole: true, closed: true, layer: 'cut' }],
    });
    placeAtLocalOrigin(staplePart, [0, stapleCenterWorld[1], D / 2 + 8], stapleRotation);
    parts.push(staplePart);
    if (frontWall) register('mortise', staplePart, frontWall, [0, stapleCenterWorld[1], frontZ], t, t, t, 'hb-j-staple-wall');

    // Flat white padlock silhouette, strictly coplanar with the front wall.
    // 20 mm body seated between the door frame top and the wall notch.
    const padlockCy = t + H - 23;
    const padlockOuter = roundedRectPoints(W / 2 - 14, padlockCy - 10, 28, 20, 4, 8);
    const padlock = buildPanelPart({
      id: 'hb-padlock-decor',
      name: 'White Padlock Silhouette',
      nameAr: 'زخرفة القفل الأبيض',
      thickness: aT,
      outer: padlockOuter,
      holes: [{ id: 'hb-padlock-bore', points: canonicalHoleWinding(roundedRectPoints(W / 2 - 9, padlockCy - 7, 18, 14, 4, 8)), isHole: true, closed: true, layer: 'cut' }],
      extrudeDepth: aT,
      material: 'acrylic',
    });
    const spec = wallSpecs['hb-wall-front'];
    if (spec) placeOverlay(parts, padlock, spec, 0);
  }

  /* ── 9. Carry handle ───────────────────────────────────────────────────── */
  if (o.hasCarryHandle) {
    const handleHeight = 52;
    const baseY = L.ridgeY + t / (2 * Math.cos(L.pitchRad)) + 2;
    const span = (isP1 ? W : D) - 2 * t - 16;
    const outer = cleanPolygon([
      [-span / 2, 0], [span / 2, 0], [span / 2, 14], [10, handleHeight], [-10, handleHeight], [-span / 2, 14],
    ]);
    const rotation: V3 = isP1 ? eulerFromFrame([1, 0, 0], [0, 1, 0]) : eulerFromFrame([0, 0, 1], [0, 1, 0]);
    const origin: V3 = isP1 ? [0, baseY, 0] : [0, baseY, 0];
    const handle = buildPanelPart({
      id: 'hb-carry-handle',
      name: 'Cottage Carry Handle',
      nameAr: 'مقبض حمل البيت',
      thickness: t,
      outer,
      holes: [{
        id: 'hb-carry-handle-grip',
        points: canonicalHoleWinding(roundedRectPoints(-span * 0.18, handleHeight * 0.55, span * 0.36, 9, 4.5, 8)),
        isHole: true,
        closed: true,
        layer: 'cut',
      }],
      meta: L.lidHinge
        ? { hingeGroupId: L.lidHinge.groupId, hingePivotWorld: L.lidHinge.pivot, hingeAxis: L.lidHinge.axis, maxOpenAngleDeg: L.lidHinge.maxAngleDeg, hingeDirection: L.lidHinge.direction }
        : L.liftGroupId
          ? { liftGroupId: L.liftGroupId, liftDistanceMm: L.liftDistance }
          : {},
    });
    placeAtLocalOrigin(handle, origin, rotation);
    parts.push(handle);
  }

  /* ── 10b. Lift-off corner locator stops ────────────────────────────────── */
  if (L.liftGroupId) {
    const locRot: V3 = eulerFromFrame([1, 0, 0], [0, 0, -1]);
    for (const sx of [-1, 1]) {
      for (const sz of [-1, 1]) {
        const stop = buildPanelPart({
          id: `hb-lift-locator-${sx < 0 ? 'l' : 'r'}-${sz < 0 ? 'b' : 'f'}`,
          name: 'Lift-Off Locator Stop',
          nameAr: 'مصد التوجيه لرفع السقف',
          thickness: t,
          outer: roundedRectPoints(-6, -6, 12, 12, 2, 4),
          meta: { liftGroupId: L.liftGroupId, liftDistanceMm: L.liftDistance },
        });
        placeAtLocalOrigin(
          stop,
          [sx * (W / 2 - t - 8), L.wallTop - 3, sz * (D / 2 - t - 8)],
          locRot
        );
        parts.push(stop);
      }
    }
  }

  /* ── 10. Acrylic overlays (windows, attic, door) ──────────────────────── */
  function repositionOverlay(part: Part2D, wall: WallBuild): void {
    const b = part.bounds;
    const cx = (b.minX + b.maxX) / 2;
    const cy = (b.minY + b.maxY) / 2;
    const off = rotateLocalToWorld([cx, cy, 0], wall.rotation);
    const offset = t / 2 + aT / 2 + 0.15;
    part.assemblyTransform = {
      position: [
        wall.origin[0] + off[0] + wall.outward[0] * offset,
        wall.origin[1] + off[1] + wall.outward[1] * offset,
        wall.origin[2] + off[2] + wall.outward[2] * offset,
      ],
      rotation: wall.rotation,
      normal: wall.outward,
    };
  }
  function placeOverlay(_parts: Part2D[], part: Part2D, wall: WallBuild, _extra: number): void {
    repositionOverlay(part, wall);
    _parts.push(part);
  }
  if (o.includeWindowFrames) {
    frameJobs.forEach((job, index) => {
      if (!job.shape.frameOuter || job.shape.frameOuter.length < 3) return;
      const wall = wallSpecs[job.wall.id];
      if (!wall) return;
      const overlay = buildPanelPart({
        id: `hb-frame-${job.kind}-${wall.id.replace('hb-wall-', '').replace('hb-gable-', 'g')}-${index}`,
        name: job.kind === 'attic' ? 'Attic Window Frame' : 'Protruding Window Frame',
        nameAr: job.kind === 'attic' ? 'إطار نافذة علوية' : 'إطار نافذة أكريليك بارز',
        thickness: aT,
        outer: job.shape.frameOuter,
        holes: job.shape.frameHoles.map((h, i) => ({
          id: `bore-${i}`, points: canonicalHoleWinding(h), isHole: true, closed: true, layer: 'cut',
        })),
        extrudeDepth: aT,
        material: 'acrylic',
      });
      placeOverlay(parts, overlay, wall, 0);
      if (job.shape.sill) {
        const sill = buildPanelPart({
          id: `hb-sill-${wall.id.replace('hb-wall-', '')}-${index}`,
          name: 'Window Box Sill',
          nameAr: 'حافة صندوق النافذة',
          thickness: aT,
          outer: job.shape.sill,
          extrudeDepth: aT,
          material: 'acrylic',
        });
        placeOverlay(parts, sill, wall, 0);
      }
    });
    // Door frame overlay.
    if (o.doorStyle !== 'none') {
      const frontWall = wallParts[isP1 ? 'hb-wall-front' : 'hb-gable-front'];
      const spec = wallSpecs[isP1 ? 'hb-wall-front' : 'hb-gable-front'];
      if (frontWall && spec) {
        const d = isP1
          ? { cx: W / 2, y0: 10, w: Math.min(58, W * 0.26), h: Math.min(96, H * 0.68) }
          : { cx: W * 0.3, y0: 8, w: Math.min(44, W * 0.25), h: Math.min(54, H * 0.46) };
        const holes = doorOpening(o.doorStyle, d.cx, d.y0, d.w, d.h, mullion);
        const fr = doorFrameShape(o.doorStyle, d.cx, d.y0, d.w, d.h, holes);
        if (fr) {
          const overlay = buildPanelPart({
            id: 'hb-door-frame',
            name: 'Door Overlay Frame',
            nameAr: 'إطار الباب البارز',
            thickness: aT,
            outer: fr.outer,
            holes: fr.holes.map((h, i) => ({ id: `door-bore-${i}`, points: canonicalHoleWinding(h), isHole: true, closed: true, layer: 'cut' })),
            extrudeDepth: aT,
            material: 'acrylic',
          });
          placeOverlay(parts, overlay, spec, 0);
        }
      }
    }
  }

  /* ── 11. Raised roof script + hearts (same group as their slope) ──────── */
  const roofOverlay = (side: 'front' | 'back', part: Part2D): void => {
    const hinge = side === 'front' ? L.frontHinge : L.backHinge;
    const meta = hinge
      ? {
          hingeGroupId: hinge.groupId,
          hingePivotWorld: hinge.pivot,
          hingeAxis: hinge.axis,
          maxOpenAngleDeg: hinge.maxAngleDeg,
          hingeDirection: hinge.direction,
        }
      : L.liftGroupId
        ? { liftGroupId: L.liftGroupId, liftDistanceMm: L.liftDistance }
        : L.lidHinge
          ? {
              hingeGroupId: L.lidHinge.groupId,
              hingePivotWorld: L.lidHinge.pivot,
              hingeAxis: L.lidHinge.axis,
              maxOpenAngleDeg: L.lidHinge.maxAngleDeg,
              hingeDirection: L.lidHinge.direction,
            }
          : {};
    part.meta = { ...(part.meta ?? {}), ...meta };
  };
  const roofTextSize = Math.max(8, Math.min(26, L.roofSlopeLen * 0.16));
  const addRoofText = (side: 'front' | 'back') => {
    if (o.roofTextMode === 'none' || (o.roofTextMode === 'front' && side !== 'front')) return;
    const text = o.roofText.trim();
    if (!text) return;
    const shape = raisedTextShape(text, roofTextSize);
    if (shape.outers.length === 0) return;
    const cy = roofHoles[side] ? -L.roofSlopeLen + 20 : -L.roofSlopeLen * 0.6;
    const fitted = fitShapes(shape, 0, cy, L.ridgeLen * 0.64, Math.max(10, L.roofSlopeLen * 0.2));
    fitted.outers.forEach((outer, i) => {
      const ownHoles = fitted.holes.filter((h) => pointInPoly(h[0], outer));
      const part = buildPanelPart({
        id: `hb-roof-text-${side}${fitted.outers.length > 1 ? `-${i}` : ''}`,
        name: 'Raised Roof Script',
        nameAr: 'عبارة السقف البارزة',
        thickness: aT,
        outer,
        holes: ownHoles.map((h, hi) => ({ id: `counter-${hi}`, points: canonicalHoleWinding(h), isHole: true, closed: true, layer: 'cut' })),
        extrudeDepth: aT,
        material: 'acrylic',
      });
      placeAtLocalOrigin(part, roofFrames[side].origin, roofFrames[side].rotation, t / 2 + aT / 2 + 0.12);
      roofOverlay(side, part);
      parts.push(part);
    });
    if (o.includeIntertwinedHearts) {
      const heartW = Math.min(20, L.ridgeLen * 0.12);
      for (const sign of [-1, 1]) {
        const heart = buildPanelPart({
          id: `hb-roof-heart-${side}-${sign < 0 ? 'a' : 'b'}`,
          name: 'Raised Roof Heart',
          nameAr: 'قلب بارز على السقف',
          thickness: aT,
          outer: heartPoints(sign * (L.ridgeLen * 0.36), cy, heartW, heartW * 0.92, 64),
          extrudeDepth: aT,
          material: 'acrylic',
        });
        placeAtLocalOrigin(heart, roofFrames[side].origin, roofFrames[side].rotation, t / 2 + aT / 2 + 0.12);
        roofOverlay(side, heart);
        parts.push(heart);
      }
    }
  };
  addRoofText('front');
  addRoofText('back');

  /* ── 12. Photo retention bezel + preview pane ─────────────────────────── */
  for (const side of ['front', 'back'] as const) {
    const slot = roofHoles[side];
    if (!slot) continue;
    const bezel = roundedRectPoints(slot.cx - slot.w / 2 - 6, slot.cy - slot.h / 2 - 6, slot.w + 12, slot.h + 12, 12, 12);
    const retainer = buildPanelPart({
      id: `hb-photo-retainer-${side}`,
      name: 'Photo Retention Bezel',
      nameAr: 'برواز تثبيت الصورة',
      thickness: t,
      outer: bezel,
      holes: [{ id: `hb-photo-retainer-${side}-opening`, points: canonicalHoleWinding(roundedRectPoints(slot.cx - slot.w / 2 - 1, slot.cy - slot.h / 2 - 1, slot.w + 2, slot.h + 2, 12, 12)), isHole: true, closed: true, layer: 'cut' }],
      meta: { ledGlow: true },
    });
    placeAtLocalOrigin(retainer, roofFrames[side].origin, roofFrames[side].rotation, -(t / 2 + t / 2 + 0.15));
    roofOverlay(side, retainer);
    parts.push(retainer);
    const pane = buildPanelPart({
      id: `hb-photo-pane-${side}`,
      name: 'Photo Diffuser Pane (3D only)',
      nameAr: 'لوح إضاءة الصورة (عرض فقط)',
      thickness: aT,
      outer: roundedRectPoints(slot.cx - slot.w / 2, slot.cy - slot.h / 2, slot.w, slot.h, 10, 12),
      extrudeDepth: aT,
      material: 'acrylic',
      renderOnly: true,
      meta: { ledGlow: true, previewOnly: true },
    });
    placeAtLocalOrigin(pane, roofFrames[side].origin, roofFrames[side].rotation, -(t / 2 + aT / 2 + 0.4));
    roofOverlay(side, pane);
    parts.push(pane);
  }

  /* ── 13. Wall lantern (2 pieces) ──────────────────────────────────────── */
  if (o.hasWallLantern) {
    const spec = wallSpecs[isP1 ? 'hb-wall-front' : 'hb-gable-front'];
    const wall = wallParts[isP1 ? 'hb-wall-front' : 'hb-gable-front'];
    if (spec && wall) {
      const lanternX = -W * 0.28;
      const slotY = H - 36;
      // Mortise slot in the wall (additive cut, keeps the wall's other holes intact).
      wall.contours.push({
        id: 'hb-wall-lantern-slot',
        points: canonicalHoleWinding(rectPts(W / 2 + lanternX - t / 2 - 0.1, slotY - 6, t + 0.2, 12)),
        isHole: true,
        closed: true,
        layer: 'cut',
      });
      wall.bounds = boundsOf(wall.contours.flatMap((c) => c.points));
      const bracket = buildPanelPart({
        id: 'hb-lantern-bracket',
        name: 'Wall Lantern Bracket',
        nameAr: 'حاملة فانوس الحائط',
        thickness: t,
        outer: roundedRectPoints(-10, -5, 20, 10, 2, 6),
      });
      const rotation: V3 = eulerFromFrame([0, 0, 1], [0, 1, 0]);
      placeAtLocalOrigin(bracket, [lanternX, t + slotY, D / 2 + 8], rotation);
      parts.push(bracket);
      register('mortise', bracket, wall, [lanternX, t + slotY, frontZ], t, t, t, 'hb-j-lantern-bracket');
      const cage = buildPanelPart({
        id: 'hb-lantern-cage',
        name: 'Mini Cottage Lantern Cage',
        nameAr: 'قفص فانوس الكوخ الصغير',
        thickness: aT,
        outer: cleanPolygon([
          [lanternX - 13, 0], [lanternX + 13, 0], [lanternX + 13, 18], [lanternX, 30], [lanternX - 13, 18],
        ]),
        holes: [{ id: 'hb-lantern-cage-window', points: canonicalHoleWinding(rectPts(lanternX - 7, 7, 14, 12)), isHole: true, closed: true, layer: 'cut' }],
        extrudeDepth: aT,
        material: 'acrylic',
      });
      placeAtLocalOrigin(cage, [0, t + slotY + 18, D / 2 + 18], [0, 0, 0]);
      parts.push(cage);
    }
  }

  /* ── 14. Uploaded SVG ornaments ───────────────────────────────────────── */
  for (const [entryIndex, entry] of (o.decor ?? []).entries()) {
    if (!entry.contours || entry.contours.length === 0) continue;
    let contours = entry.contours.map((c) => cleanPolygon(c)).filter((c) => c.length >= 3);
    if (entry.mirrorX) contours = contours.map((c) => c.map(([x, y]) => [-x, y] as Point2D));
    if (entry.mirrorY) contours = contours.map((c) => c.map(([x, y]) => [x, -y] as Point2D));
    if (entry.rotationDeg) {
      const a = entry.rotationDeg * DEG;
      contours = contours.map((c) => c.map(([x, y]) => [x * Math.cos(a) - y * Math.sin(a), x * Math.sin(a) + y * Math.cos(a)] as Point2D));
    }
    if (entry.slot === 'roof_front' || entry.slot === 'roof_back') {
      const side = entry.slot === 'roof_front' ? 'front' : 'back';
      const fitted = fitPolyList(contours, 0, -L.roofSlopeLen * 0.55, L.ridgeLen * 0.5, L.roofSlopeLen * 0.3);
      if (entry.mode === 'overlay_acrylic') {
        const part = buildPanelPart({
          id: `hb-decor-acrylic-${entryIndex}`,
          name: 'Uploaded Roof Ornament',
          nameAr: 'زخرفة سقف مرفوعة',
          thickness: aT,
          outer: fitted[0],
          holes: fitted.slice(1).map((poly, i) => ({ id: `decor-hole-${i}`, points: canonicalHoleWinding(poly), isHole: true, closed: true, layer: 'cut' })),
          extrudeDepth: aT,
          material: 'acrylic',
        });
        placeAtLocalOrigin(part, roofFrames[side].origin, roofFrames[side].rotation, t / 2 + aT / 2 + 0.14);
        roofOverlay(side, part);
        parts.push(part);
      } else {
        const roofPart = side === 'front' ? roofFront : roofBack;
        fitted.forEach((poly, i) => roofPart.contours.push({
          id: `hb-decor-${side}-${entryIndex}-${i}`,
          points: entry.mode === 'cut' ? canonicalHoleWinding(poly) : sanitizePolygon(poly, { isHole: false }).points,
          isHole: entry.mode === 'cut',
          closed: true,
          layer: entry.mode === 'cut' ? 'cut' : 'engrave',
        }));
        roofPart.bounds = boundsOf(roofPart.contours.flatMap((c) => c.points));
      }
    } else if (entry.slot === 'front_gable' || entry.slot === 'door_panel') {
      if (isP1) {
        const fitted = fitPolyList(contours, 0, -L.roofSlopeLen * 0.24, L.ridgeLen * 0.42, L.roofSlopeLen * 0.14);
        if (entry.mode === 'overlay_acrylic') {
          const part = buildPanelPart({
            id: `hb-decor-acrylic-${entryIndex}`,
            name: 'Uploaded Front Ornament',
            nameAr: 'زخرفة الواجهة المرفوعة',
            thickness: aT,
            outer: fitted[0],
            holes: fitted.slice(1).map((poly, i) => ({ id: `decor-hole-${i}`, points: canonicalHoleWinding(poly), isHole: true, closed: true, layer: 'cut' })),
            extrudeDepth: aT,
            material: 'acrylic',
          });
          placeAtLocalOrigin(part, roofFrames.front.origin, roofFrames.front.rotation, t / 2 + aT / 2 + 0.14);
          roofOverlay('front', part);
          parts.push(part);
        } else {
          fitted.forEach((poly, i) => roofFront.contours.push({
            id: `hb-decor-front-${entryIndex}-${i}`,
            points: entry.mode === 'cut' ? canonicalHoleWinding(poly) : sanitizePolygon(poly, { isHole: false }).points,
            isHole: entry.mode === 'cut',
            closed: true,
            layer: entry.mode === 'cut' ? 'cut' : 'engrave',
          }));
          roofFront.bounds = boundsOf(roofFront.contours.flatMap((c) => c.points));
        }
      } else {
        const wall = wallParts['hb-gable-front'];
        const spec = wallSpecs['hb-gable-front'];
        if (!wall || !spec) continue;
        const fitted = fitPolyList(contours, W / 2, H * 0.88, W * 0.34, H * 0.075);
        if (entry.mode === 'overlay_acrylic') {
          const part = buildPanelPart({
            id: `hb-decor-acrylic-${entryIndex}`,
            name: 'Uploaded Facade Ornament',
            nameAr: 'زخرفة الواجهة المرفوعة',
            thickness: aT,
            outer: fitted[0],
            holes: fitted.slice(1).map((poly, i) => ({ id: `decor-hole-${i}`, points: canonicalHoleWinding(poly), isHole: true, closed: true, layer: 'cut' })),
            extrudeDepth: aT,
            material: 'acrylic',
          });
          repositionOverlay(part, spec);
          parts.push(part);
        } else {
          fitted.forEach((poly, i) => wall.contours.push({
            id: `hb-decor-front-${entryIndex}-${i}`,
            points: entry.mode === 'cut' ? canonicalHoleWinding(poly) : sanitizePolygon(poly, { isHole: false }).points,
            isHole: entry.mode === 'cut',
            closed: true,
            layer: entry.mode === 'cut' ? 'cut' : 'engrave',
          }));
          wall.bounds = boundsOf(wall.contours.flatMap((c) => c.points));
        }
      }
    }
  }

  attachJointRecords(parts, records);
  return parts;
}

/** Convenience alias matching the other native generators. */
export const houseGiftBoxGeneratorFactory = houseGiftBoxGenerator;

/* __GEN_TAIL__ */


/* __GEN_TAIL__ */

