/**
 * KitchenTowelOrganizer — native parametric «مولد حامل مناديل المطبخ ومنظم التوابل».
 *
 * A complete, production-grade suite of FOUR commercial archetypes built
 * strictly on the studio's verified engines:
 *
 *   1. `wall_cutting_board`   — cutting-board backplate, upper spice shelf on
 *                               two curved corbels, lower roll arms + X-spindle.
 *   2. `wall_crest_basket`    — scalloped crest backplate, 3-sided spice basket,
 *                               lower roll arms + X-spindle.
 *   3. `counter_vertical_tower` — stadium base/top, spice drawer cabinet with
 *                               1–3 five-piece sliding drawers, vertical X-spindle
 *                               through a base mortise and a top slot, semicircular
 *                               locking finial.
 *   4. `counter_aframe_drawers` — tall tapered A-frame sides, twin side-by-side
 *                               five-piece drawers, middle spice tray and the
 *                               horizontal X-spindle cradled at the very top.
 *
 * Every fixed wood-to-wood interface is a real SmartJoineryEngine tab ↔ mortise
 * pair (kerf = 0, clearance = 0) registered in 3D world space with
 * `buildWorldMatingPair`, so the CLI verifier proves ≤ 0.001 mm mating and zero
 * orphan records.
 *
 * The paper-towel roll is NEVER part of the 2D cut list. The generator only
 * writes a `meta.paperRollPreview` descriptor on the main structural part; the
 * 3D viewer draws that translucent reference cylinder and no exporter sees it.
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
  subtractRects,
  unionRects,
} from '../variant-kit';
import {
  attachJointRecords,
  buildHalfLapJoint,
  buildWorldMatingPair,
  canonicalHoleWinding,
  partWorldToLocal,
  resolveJoineryConfig,
  rotateLocalToWorld,
  type JoineryConfig,
  type JointType,
} from '../joinery-engine';
import {
  DRAWER_BOTTOM_RISE_MM,
  buildFivePieceDrawer,
  resolveDrawerSlideClearances,
  type DrawerSlideClearances,
} from '../drawer-box';
import { partWorldBox } from '../../engine-3d/grounding';
import {
  boundsOverlap,
  contourBounds,
  fitDecorContours,
  normaliseContours,
} from '../multi-svg-decor';

/* ────────────────────────────────────────────────────────────────────────── */
/*  Public contract                                                          */
/* ────────────────────────────────────────────────────────────────────────── */

export type KitchenTowelPresetId =
  | 'wall_cutting_board'
  | 'wall_crest_basket'
  | 'counter_vertical_tower'
  | 'counter_aframe_drawers';

export type KitchenShelfStyle = 'solid' | 'fretwork';
export type KitchenBasketFrontStyle = 'slotted_vintage' | 'solid_engraved' | 'arch_cutout';
export type KitchenDrawerKnobStyle = 'layered_circle' | 'finger_notch';
export type KitchenKnobPosition = 'top_left' | 'center';
export type KitchenDecorMode = 'cut' | 'engrave' | 'overlay_acrylic';
export type KitchenDecorSource = 'preset' | 'custom_svg' | 'custom_image';

export type KitchenDecorSlotId =
  | 'backplate_text'
  | 'backplate_header'
  | 'shelf_text'
  | 'basket_front'
  | 'tray_front'
  | 'drawer_1'
  | 'drawer_2'
  | 'drawer_3'
  | 'side_left'
  | 'side_right'
  | 'top_plate';

export interface KitchenDecorEntry {
  slot: KitchenDecorSlotId;
  source: KitchenDecorSource;
  presetId?: string;
  contours?: Point2D[][];
  mode: KitchenDecorMode;
  scale?: number;
  rotationDeg?: number;
  offsetX?: number;
  offsetY?: number;
  mirrorX?: boolean;
  mirrorY?: boolean;
  keepOutMm?: number;
  fileName?: string;
}

export interface KitchenDecorSlotMeta {
  id: KitchenDecorSlotId;
  group: 'backplate' | 'shelf' | 'basket' | 'drawers' | 'tray' | 'sides' | 'top';
  name: { en: string; ar: string };
}

export const KITCHEN_DECOR_SLOTS: readonly KitchenDecorSlotMeta[] = [
  { id: 'backplate_text', group: 'backplate', name: { en: 'Backplate quote', ar: 'نص ظهر الحامل' } },
  { id: 'backplate_header', group: 'backplate', name: { en: 'Backplate header', ar: 'عنوان ظهر الحامل' } },
  { id: 'shelf_text', group: 'shelf', name: { en: 'Shelf face', ar: 'واجهة الرف' } },
  { id: 'basket_front', group: 'basket', name: { en: 'Basket front', ar: 'واجهة سلة التوابل' } },
  { id: 'tray_front', group: 'tray', name: { en: 'Tray front rail', ar: 'حاجز صينية التوابل' } },
  { id: 'drawer_1', group: 'drawers', name: { en: 'Drawer 1 face', ar: 'واجهة الدرج ١' } },
  { id: 'drawer_2', group: 'drawers', name: { en: 'Drawer 2 face', ar: 'واجهة الدرج ٢' } },
  { id: 'drawer_3', group: 'drawers', name: { en: 'Drawer 3 face', ar: 'واجهة الدرج ٣' } },
  { id: 'side_left', group: 'sides', name: { en: 'Left side', ar: 'الجانب الأيسر' } },
  { id: 'side_right', group: 'sides', name: { en: 'Right side', ar: 'الجانب الأيمن' } },
  { id: 'top_plate', group: 'top', name: { en: 'Top deck', ar: 'السطح العلوي' } },
] as const;

export interface KitchenDecorPreset {
  id: string;
  name: { en: string; ar: string };
}

export const KITCHEN_DECOR_PRESETS: readonly KitchenDecorPreset[] = [
  { id: 'olive_flourish', name: { en: 'Olive flourishes', ar: 'زخرفة زيتون' } },
  { id: 'wheat', name: { en: 'Wheat sprig', ar: 'سنبلة قمح' } },
  { id: 'spice_rosette', name: { en: 'Spice rosette', ar: 'وردة التوابل' } },
  { id: 'kitchen_arch', name: { en: 'Kitchen arch', ar: 'قوس المطبخ' } },
  { id: 'apron_monogram', name: { en: 'Apron monogram', ar: 'مونوغرام المئزر' } },
  { id: 'fork_spoon', name: { en: 'Fork & spoon', ar: 'شوكة وملعقة' } },
] as const;

export interface KitchenTowelPresetMeta {
  id: KitchenTowelPresetId;
  name: { en: string; ar: string };
  short: { en: string; ar: string };
}

export const KITCHEN_TOWEL_PRESETS: readonly KitchenTowelPresetMeta[] = [
  {
    id: 'wall_cutting_board',
    name: { en: 'Wall cutting board + shelf', ar: 'بلانشة جدارية + رف توابل' },
    short: { en: 'Cutting board', ar: 'بلانشة' },
  },
  {
    id: 'wall_crest_basket',
    name: { en: 'Wall crest + spice basket', ar: 'تاج جداري + سلة توابل' },
    short: { en: 'Crest basket', ar: 'تاج وسلة' },
  },
  {
    id: 'counter_vertical_tower',
    name: { en: 'Counter vertical + drawer tower', ar: 'كاونتر عمودي + برج أدراج' },
    short: { en: 'Vertical tower', ar: 'برج عمودي' },
  },
  {
    id: 'counter_aframe_drawers',
    name: { en: 'Counter A-frame + twin drawers', ar: 'كاونتر مرتفع + درجان' },
    short: { en: 'A-frame', ar: 'إطار A' },
  },
] as const;

export interface KitchenTowelOptions {
  preset?: KitchenTowelPresetId;
  thickness?: number;
  /** Standard kitchen paper towel roll height / width (mm). */
  rollLength?: number;
  /** Maximum full-roll diameter (mm). Drives every clearance. */
  rollMaxDiameter?: number;
  /** Wooden X-spindle cross-section width (mm). */
  spindleDiameter?: number;
  /** 3D translucent reference cylinder (never exported). */
  showPaperRollPreview?: boolean;

  /* Wall archetypes */
  backplateWidth?: number;
  backplateHeight?: number;
  shelfDepth?: number;
  shelfStyle?: KitchenShelfStyle;
  includeKeyholeSlots?: boolean;
  includeHangingHole?: boolean;

  /* Wall crest basket */
  basketDepth?: number;
  basketFrontHeight?: number;
  basketBackHeight?: number;
  basketFrontStyle?: KitchenBasketFrontStyle;

  /* Counter tower / A-frame */
  drawerCount?: number;
  drawerCols?: 1 | 2;
  drawerSideClearance?: number;
  drawerKnobStyle?: KitchenDrawerKnobStyle;
  drawerKnobPosition?: KitchenKnobPosition;
  drawerLabels?: string[];
  trayRailHeight?: number;
  includeTrayDivider?: boolean;

  joinery?: Partial<JoineryConfig> | null;
  decor?: KitchenDecorEntry[];
}

/** Studio default — 2.6 mm zero-kerf contract, standard 235 mm roll. */
export const KITCHEN_TOWEL_DEFAULTS: Omit<KitchenTowelOptions, 'thickness' | 'joinery'> = {
  preset: 'wall_cutting_board',
  rollLength: 235,
  rollMaxDiameter: 130,
  spindleDiameter: 28,
  showPaperRollPreview: true,
  backplateWidth: undefined,
  backplateHeight: undefined,
  shelfDepth: 100,
  shelfStyle: 'solid',
  includeKeyholeSlots: true,
  includeHangingHole: true,
  basketDepth: 100,
  basketFrontHeight: 52,
  basketBackHeight: 90,
  basketFrontStyle: 'slotted_vintage',
  drawerCount: 2,
  drawerCols: 2,
  drawerSideClearance: 1.0,
  drawerKnobStyle: 'layered_circle',
  drawerKnobPosition: 'top_left',
  drawerLabels: [],
  trayRailHeight: 36,
  includeTrayDivider: true,
  decor: [],
};

export const KITCHEN_MIN_RADIAL_CLEARANCE_MM = 12;
export const KITCHEN_DRAWER_TOP_CLEARANCE_MM = 1.5;

/* ────────────────────────────────────────────────────────────────────────── */
/*  Layout solver — the ONE source of truth for every dimension              */
/* ────────────────────────────────────────────────────────────────────────── */

export interface KitchenTowelRollPreview {
  center: [number, number, number];
  axis: 'x' | 'y';
  diameter: number;
  length: number;
}

export interface KitchenTowelClearances {
  backplateMm: number;
  shelfMm: number;
  basketFloorMm: number;
  dividerWallMm: number;
  trayDeckMm: number;
  minMm: number;
}

export interface KitchenTowelSolve {
  preset: KitchenTowelPresetId;
  thickness: number;
  rollLength: number;
  rollMaxDiameter: number;
  spindleDiameter: number;
  /** Overall design-space extents (before the final floor centring). */
  width: number;
  depth: number;
  height: number;
  roll: KitchenTowelRollPreview;
  spindleLength: number;
  armProjection: number;
  shelfDepth: number;
  shelfHeight: number;
  basketFloorHeight: number;
  drawerCount: number;
  drawerCols: number;
  bayInnerW: number;
  bayInnerH: number;
  bayInnerD: number;
  clearances: KitchenTowelClearances;
}

const TAU = Math.PI * 2;
const clamp = (v: number, lo: number, hi: number) =>
  Number.isFinite(v) ? Math.max(lo, Math.min(hi, v)) : lo;

export function solveKitchenTowel(options: KitchenTowelOptions = {}): KitchenTowelSolve {
  const preset = options.preset ?? 'wall_cutting_board';
  const t = clamp(options.thickness ?? 2.6, 1.5, 12);
  const L = clamp(options.rollLength ?? 235, 200, 300);
  const Dr = clamp(options.rollMaxDiameter ?? 130, 100, 155);
  const SW = clamp(options.spindleDiameter ?? 28, 22, 34);
  const clear = KITCHEN_MIN_RADIAL_CLEARANCE_MM;

  if (preset === 'wall_cutting_board' || preset === 'wall_crest_basket') {
    const W = clamp(options.backplateWidth ?? L + 60, L + 30, 460);
    const Hb = clamp(options.backplateHeight ?? Math.max(330, 212 + Dr), 300, 520);
    const rollY = 24 + Dr / 2;
    const rollZ = t / 2 + clear + Dr / 2;
    const armX = L / 2 + 10 + t / 2;
    const armBottom = 12;
    const armTop = rollY + SW / 2 + 10;
    const cradleX = rollZ - t / 2;
    const armProjection = Math.max(Dr / 2 + 22, cradleX + SW / 2 + 12);
    const spindleLength = 2 * (armX + t / 2);
    const shelfDepth = clamp(options.shelfDepth ?? 100, 85, 130);

    const basketFloorHeight = rollY + Dr / 2 + 20;
    const basketDepth = clamp(options.basketDepth ?? 100, 80, 140);
    const shelfHeight = Hb - 82;
    const clearances: KitchenTowelClearances = {
      // Radial distance from the full roll surface to the backplate front face.
      backplateMm: rollZ - Dr / 2 - t / 2,
      // Clearance to the overhead shelf (preset 1) / basket floor (preset 2).
      shelfMm:
        preset === 'wall_cutting_board' ? shelfHeight - (rollY + Dr / 2) : Infinity,
      basketFloorMm:
        preset === 'wall_crest_basket' ? basketFloorHeight - (rollY + Dr / 2) : Infinity,
      dividerWallMm: Infinity,
      trayDeckMm: Infinity,
      minMm: 0,
    };
    const lateral = Math.min(
      clearances.backplateMm,
      clearances.shelfMm,
      clearances.basketFloorMm
    );
    clearances.minMm = lateral;

    return {
      preset,
      thickness: t,
      rollLength: L,
      rollMaxDiameter: Dr,
      spindleDiameter: SW,
      width: W,
      depth: Math.max(armProjection, shelfDepth + t / 2, basketDepth + t / 2),
      height: preset === 'wall_crest_basket' ? Math.max(Hb, basketFloorHeight + 120) : Hb,
      roll: {
        center: [0, rollY, rollZ],
        axis: 'x',
        diameter: Dr,
        length: L,
      },
      spindleLength,
      armProjection,
      shelfDepth,
      shelfHeight,
      basketFloorHeight,
      drawerCount: 0,
      drawerCols: 0,
      bayInnerW: 0,
      bayInnerH: 0,
      bayInnerD: 0,
      clearances,
    };
  }

  if (preset === 'counter_vertical_tower') {
    const cabinetW = 200;
    const DT = 240;
    const wingR = Dr / 2 + 16;
    const dividerX = cabinetW;
    const xRoll = dividerX + t / 2 + clear + Dr / 2;
    const topY = t + clear + L + clear; // underside of the top deck
    const height = topY + 2 * t;
    const drawerCount = Math.round(clamp(options.drawerCount ?? 2, 1, 3));
    const bayInnerW = cabinetW - 1.5 * t;
    const bayInnerH = (topY - t - (drawerCount - 1) * t) / drawerCount;
    const bayInnerD = DT - t;
    const clearances: KitchenTowelClearances = {
      backplateMm: Infinity,
      shelfMm: Infinity,
      basketFloorMm: Infinity,
      // Distance from the full-roll surface to the divider wall face.
      dividerWallMm: xRoll - Dr / 2 - (dividerX + t / 2),
      trayDeckMm: Infinity,
      minMm: 0,
    };
    clearances.minMm = clearances.dividerWallMm;
    return {
      preset,
      thickness: t,
      rollLength: L,
      rollMaxDiameter: Dr,
      spindleDiameter: SW,
      width: xRoll + wingR,
      depth: DT,
      height,
      roll: {
        center: [xRoll, t + clear + L / 2, 0],
        axis: 'y',
        diameter: Dr,
        length: L,
      },
      spindleLength: topY + 2 * t,
      armProjection: 0,
      shelfDepth: 0,
      shelfHeight: topY,
      basketFloorHeight: 0,
      drawerCount,
      drawerCols: 1,
      bayInnerW,
      bayInnerH,
      bayInnerD,
      clearances,
    };
  }

  // counter_aframe_drawers
  const W = clamp(options.backplateWidth ?? 300, L + 40, 420);
  const D = 240;
  const deckY = 126;
  const deckTop = deckY + t;
  const rollZ = -10;
  const rollY = deckTop + clear + Dr / 2 + 53; // ≥ Dr/2 + 65 above the deck
  const towerTop = Math.max(325, rollY + SW / 2 + 30);
  const drawerCols = (options.drawerCols ?? 2) === 1 ? 1 : 2;
  const bayW = drawerCols === 2 ? (W - 3 * t) / 2 : W - 2 * t;
  const bayInnerH = deckY - t;
  const bayInnerD = D - t;
  const clearanceToDeck = rollY - Dr / 2 - deckTop;
  const clearances: KitchenTowelClearances = {
    backplateMm: Infinity,
    shelfMm: Infinity,
    basketFloorMm: Infinity,
    dividerWallMm: Infinity,
    trayDeckMm: clearanceToDeck,
    minMm: clearanceToDeck,
  };
  return {
    preset,
    thickness: t,
    rollLength: L,
    rollMaxDiameter: Dr,
    spindleDiameter: SW,
    width: W,
    depth: D,
    height: towerTop,
    roll: {
      center: [0, rollY, rollZ],
      axis: 'x',
      diameter: Dr,
      length: L,
    },
    spindleLength: W - t,
    armProjection: 0,
    shelfDepth: 0,
    shelfHeight: deckTop,
    basketFloorHeight: 0,
    drawerCount: 1,
    drawerCols,
    bayInnerW: bayW,
    bayInnerH,
    bayInnerD,
    clearances,
  };
}

/* ────────────────────────────────────────────────────────────────────────── */
/*  Small geometry helpers                                                   */
/* ────────────────────────────────────────────────────────────────────────── */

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
  const clean = cleanPolygon(pts);
  return signedArea(clean) < 0 ? [...clean].reverse() : clean;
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

function rectPts(x: number, y: number, w: number, h: number): Point2D[] {
  return [
    [x, y],
    [x + w, y],
    [x + w, y + h],
    [x, y + h],
  ];
}

/** Symmetric plus-shaped polygon (arms along both local axes). */
function plusPolygon(cx: number, cy: number, armLen: number, armThick: number): Point2D[] {
  const a = Math.max(armThick, 0.6);
  return unionRects([
    rectPts(cx - armLen / 2, cy - a / 2, armLen, a),
    rectPts(cx - a / 2, cy - armLen / 2, a, armLen),
  ]);
}

/** Keyhole screw hole (round head + narrow slot). */
function keyholePolygon(cx: number, cy: number, r: number): Point2D[] {
  const w = Math.max(2.4, r * 0.85);
  return unionRects([
    circlePoints(cx, cy, r, 24),
    rectPts(cx - w / 2, cy - r * 2.4, w, r * 2.4),
  ]);
}

function quadCurve(
  a: Point2D,
  c: Point2D,
  b: Point2D,
  steps = 14
): Point2D[] {
  const out: Point2D[] = [];
  for (let i = 1; i <= steps; i++) {
    const t = i / steps;
    const mt = 1 - t;
    out.push([
      mt * mt * a[0] + 2 * mt * t * c[0] + t * t * b[0],
      mt * mt * a[1] + 2 * mt * t * c[1] + t * t * b[1],
    ]);
  }
  return out;
}

/* ────────────────────────────────────────────────────────────────────────── */
/*  Built-in decoration presets                                              */
/* ────────────────────────────────────────────────────────────────────────── */

export function kitchenTowelPresetContours(id: string): Point2D[][] {
  switch (id) {
    case 'wheat': {
      const stalk: Point2D[] = rectPts(-1.4, 0, 2.8, 40);
      const grains: Point2D[][] = [stalk];
      for (let i = 0; i < 6; i++) {
        const y = 8 + i * 5.6;
        grains.push(
          cleanPolygon([
            [0, y],
            [7.5, y + 2.4],
            [10.5, y + 6.2],
            [3.2, y + 4.8],
            [0.4, y + 1.8],
          ])
        );
        grains.push(
          cleanPolygon([
            [0, y],
            [-7.5, y + 2.4],
            [-10.5, y + 6.2],
            [-3.2, y + 4.8],
            [-0.4, y + 1.8],
          ])
        );
      }
      return grains;
    }
    case 'spice_rosette': {
      const out: Point2D[] = [];
      const petals = 8;
      for (let i = 0; i < petals * 2; i++) {
        const a = (i / (petals * 2)) * TAU;
        const r = i % 2 === 0 ? 17 : 7.5;
        out.push([Math.cos(a) * r, Math.sin(a) * r]);
      }
      const inner = circlePoints(0, 0, 4.2, 24);
      return [toCcw(out), [...inner].reverse()];
    }
    case 'kitchen_arch': {
      const outer = cleanPolygon([
        [-22, -14],
        [22, -14],
        [22, 4],
        ...arcPoints(0, 4, 22, 0, 180, 24),
        [-22, 4],
      ]);
      const inner = cleanPolygon([
        [-14, -8],
        [14, -8],
        [14, 3],
        ...arcPoints(0, 3, 14, 0, 180, 20),
        [-14, 3],
      ]);
      return [toCcw(outer), canonicalHoleWinding(inner)];
    }
    case 'apron_monogram': {
      return [
        cleanPolygon([
          [-18, -18], [18, -18], [22, -6], [22, 6], [18, 18], [-18, 18], [-22, 6], [-22, -6],
        ]),
        canonicalHoleWinding(
          cleanPolygon([
            [-11, -11], [11, -11], [14, 0], [11, 11], [-11, 11], [-14, 0],
          ])
        ),
      ];
    }
    case 'fork_spoon': {
      return [
        cleanPolygon([
          [-16, -20], [-12, -20], [-12, 4], [-13, 9], [-11, 13], [-7, 16], [-6, 20],
          [-11, 23], [-17, 21], [-19, 15], [-16, 9], [-15, 4],
        ]),
        cleanPolygon([
          [10, -20], [14, -20], [14, -6], [19, -2], [19, 6], [16, 12], [11, 12],
          [8, 6], [8, -2], [12, -6],
        ]),
      ];
    }
    case 'olive_flourish':
    default: {
      const out: Point2D[][] = [];
      const stem = quadCurve([-30, -8], [0, 22], [30, -8], 26).map(
        ([x, y]) => [x, y + 10] as Point2D
      );
      const thickStem: Point2D[] = [];
      const n = stem.length;
      for (let i = 0; i < n; i++) {
        const p = stem[i];
        const q = stem[Math.min(n - 1, i + 1)];
        const dx = q[0] - p[0];
        const dy = q[1] - p[1];
        const len = Math.hypot(dx, dy) || 1;
        const nx = -dy / len;
        const ny = dx / len;
        thickStem.push([p[0] + nx * 1.1, p[1] + ny * 1.1]);
      }
      for (let i = n - 1; i >= 0; i--) {
        const p = stem[i];
        const q = stem[Math.max(0, i - 1)];
        const dx = q[0] - p[0];
        const dy = q[1] - p[1];
        const len = Math.hypot(dx, dy) || 1;
        const nx = -dy / len;
        const ny = dx / len;
        thickStem.push([p[0] + nx * 1.1, p[1] + ny * 1.1]);
      }
      out.push(toCcw(thickStem));
      for (let i = 0; i < 5; i++) {
        const a = Math.PI * 0.2 + (i / 4) * Math.PI * 0.6;
        const cx = Math.cos(a) * 24;
        const cy = Math.sin(a) * 24 + 8;
        const leaf: Point2D[] = [];
        for (let k = 0; k < 16; k++) {
          const th = (k / 16) * TAU;
          const rx = 7.5 * Math.cos(th);
          const ry = 3.4 * Math.sin(th);
          const rot = a - Math.PI / 2;
          leaf.push([
            cx + rx * Math.cos(rot) - ry * Math.sin(rot),
            cy + rx * Math.sin(rot) + ry * Math.cos(rot),
          ]);
        }
        out.push(toCcw(leaf));
      }
      return out;
    }
  }
}

/* ────────────────────────────────────────────────────────────────────────── */
/*  Generator                                                               */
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
  type?: JointType;
  maleDepth?: number;
  femaleDepth?: number;
  /** Record-only fit (already cut by dedicated geometry) — never punch tabs. */
  telemetryOnly?: boolean;
}

export function kitchenTowelGenerator(
  options: KitchenTowelOptions = {},
  joineryOverride?: JoineryConfig | null
): Part2D[] {
  const solve = solveKitchenTowel(options);
  const t = solve.thickness;
  const config = resolveJoineryConfig({
    joinery: options.joinery ?? joineryOverride ?? undefined,
    thickness: t,
    fingerWidth: 10,
    clearance: 0,
    kerf: 0,
  });
  const preset = solve.preset;
  const tabW = clamp(config.tabWidth, 6, 16);
  const joinW = clamp(Math.min(tabW, 12), 6, 16);
  const clearances: DrawerSlideClearances = resolveDrawerSlideClearances({
    side: options.drawerSideClearance ?? 1.0,
  });
  const source = 'kitchen-towel';

  const parts: Part2D[] = [];
  const placements: Placement[] = [];
  const jointSpecs: JointSpec[] = [];
  const byId = new Map<string, Part2D>();

  /* ── placement helpers ────────────────────────────────────────────────── */
  const placePart = (p: Placement) => {
    const b = p.part.bounds;
    const cx = (b.minX + b.maxX) / 2;
    const cy = (b.minY + b.maxY) / 2;
    const rel = rotateLocalToWorld([p.anchor[0] - cx, p.anchor[1] - cy, 0], p.rotation);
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
    part.bounds = boundsOf(part.contours.flatMap((c) => c.points));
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

  const addJoint = (
    id: string,
    male: Part2D,
    female: Part2D,
    world: [number, number, number],
    maleAxis: 'x' | 'y',
    femaleAxis: 'x' | 'y',
    nominalWidth?: number,
    type: JointType = 'finger',
    maleDepth?: number,
    femaleDepth?: number,
    telemetryOnly = false
  ) => {
    jointSpecs.push({
      id,
      male,
      female,
      world,
      maleAxis,
      femaleAxis,
      nominalWidth,
      type,
      maleDepth,
      femaleDepth,
      telemetryOnly,
    });
  };

  /* ── shared roll hardware ─────────────────────────────────────────────── */
  const SW = solve.spindleDiameter;
  const dropGap = 0.8;
  const capR = SW / 2 + 10;
  const makeSpindleCaps = (
    capXs: [number, number] | null,
    capY: number,
    capZ: number,
    vertical: boolean
  ) => {
    if (!capXs) return;
    const plus = plusPolygon(0, 0, SW + dropGap, t + dropGap);
    for (const side of ['l', 'r'] as const) {
      const x = side === 'l' ? capXs[0] : capXs[1];
      const p = makePart(
        `kt-spindle-cap-${side}`,
        `Spindle End Lock Disc (${side})`,
        `قرص تثبيت طرف العمود (${side === 'l' ? 'يسار' : 'يمين'})`,
        t,
        [circlePoints(0, 0, capR, 48)],
        [hole(`kt-spindle-cap-${side}-slot`, plus)],
        {
          position: [0, 0, 0],
          rotation: vertical ? [-Math.PI / 2, 0, 0] : [0, Math.PI / 2, 0],
          normal: vertical ? [0, 1, 0] : [1, 0, 0],
        }
      );
      p.material = 'overlay';
      register(
        p,
        [0, 0],
        vertical ? [x, capY, capZ] : [x, capY, capZ],
        vertical ? [-Math.PI / 2, 0, 0] : [0, Math.PI / 2, 0],
        vertical ? [0, 1, 0] : [side === 'l' ? -1 : 1, 0, 0]
      );
    }
  };

  /* ── build the four archetypes ────────────────────────────────────────── */
  let mainPart: Part2D | null = null;
  let drawerFronts: Record<number, Part2D | null> = {};
  let basketFront: Part2D | null = null;
  let shelfPart: Part2D | null = null;
  let trayFront: Part2D | null = null;
  let topPlate: Part2D | null = null;
  let sideLeft: Part2D | null = null;
  let sideRight: Part2D | null = null;

  if (preset === 'wall_cutting_board' || preset === 'wall_crest_basket') {
    const L = solve.rollLength;
    const Dr = solve.rollMaxDiameter;
    const W = solve.width;
    const Hb = preset === 'wall_cutting_board' ? solve.height : Math.max(solve.height, solve.basketFloorHeight + 130);
    const rollY = solve.roll.center[1];
    const rollZ = solve.roll.center[2];
    const armX = L / 2 + 10 + t / 2;
    const armBottom = 12;
    const armTop = rollY + SW / 2 + 10;
    const armH = Math.max(60, armTop - armBottom);
    const armProj = solve.armProjection;
    const cradleX = rollZ - t / 2;
    const notchW = SW + dropGap;
    const notchBottom = rollY - SW / 2 - 3 - armBottom;

    /* backplate silhouette */
    let backOuter: Point2D[];
    if (preset === 'wall_cutting_board') {
      const domeR = Math.min(46, W * 0.18);
      backOuter = unionRects([
        roundedRectPoints(-W / 2, 0, W, Hb - 30, Math.min(22, W * 0.08), 12),
        circlePoints(0, Hb - domeR, domeR, 64),
      ]);
    } else {
      const domeR = Math.min(72, W * 0.28);
      backOuter = unionRects([
        roundedRectPoints(-W / 2, 0, W, Hb - 48, Math.min(26, W * 0.08), 12),
        circlePoints(0, Hb - domeR, domeR, 64),
        circlePoints(-W * 0.35, Hb - 62, 26, 40),
        circlePoints(W * 0.35, Hb - 62, 26, 40),
      ]);
    }
    const holes: Contour2D[] = [];
    if (options.includeHangingHole !== false) {
      holes.push(hole('kt-backplate-hang', circlePoints(0, Hb - 38, 7, 32)));
    }
    if (options.includeKeyholeSlots !== false) {
      holes.push(hole('kt-backplate-keyhole-l', keyholePolygon(-W * 0.29, Hb - 72, 4.2)));
      holes.push(hole('kt-backplate-keyhole-r', keyholePolygon(W * 0.29, Hb - 72, 4.2)));
    }
    const backplate = makePart(
      'kt-backplate',
      'Backplate',
      'اللوح الخلفي',
      t,
      [backOuter],
      holes,
      { position: [0, 0, 0], rotation: [0, 0, 0], normal: [0, 0, 1] }
    );
    mainPart = register(backplate, [0, Hb / 2], [0, Hb / 2, 0], [0, 0, 0], [0, 0, 1]);

    /* support arms */
    for (const side of ['l', 'r'] as const) {
      const sign = side === 'l' ? -1 : 1;
      const outline: Point2D[] = [
        [0, 0],
        [armProj, 0],
        [armProj, armH],
        [0, armH],
      ];
      const body = subtractRects(outline, [
        rectPts(cradleX - notchW / 2, notchBottom, notchW, armH - notchBottom + 4),
      ]);
      const arm = makePart(
        `kt-arm-${side}`,
        `Roll Support Arm (${side})`,
        `ذراع حمل الرول (${side === 'l' ? 'يسار' : 'يمين'})`,
        t,
        [body],
        [],
        { position: [0, 0, 0], rotation: [0, -Math.PI / 2, 0], normal: [sign, 0, 0] }
      );
      register(
        arm,
        [0, 0],
        [sign * armX, armBottom, t / 2],
        [0, -Math.PI / 2, 0],
        [sign, 0, 0]
      );
      addJoint(
        `kt-j-arm-${side}-low`,
        arm,
        backplate,
        [sign * armX, armBottom + armH * 0.32, 0],
        'y',
        'y',
        joinW
      );
      addJoint(
        `kt-j-arm-${side}-high`,
        arm,
        backplate,
        [sign * armX, armBottom + armH * 0.72, 0],
        'y',
        'y',
        joinW
      );
    }

    /* upper shelf + curved corbels (preset 1) */
    if (preset === 'wall_cutting_board') {
      const shelfY = solve.shelfHeight;
      const DS = solve.shelfDepth;
      const shelfW = W - 24;
      const shelfHoles: Contour2D[] = [];
      if (options.shelfStyle === 'fretwork') {
        const rows = 2;
        const cols = 4;
        for (let r = 0; r < rows; r++) {
          for (let c = 0; c < cols; c++) {
            const cx = 24 + (shelfW - 48) * ((c + 0.5) / cols);
            const cy = 18 + (DS - 36) * ((r + 0.5) / rows);
            shelfHoles.push(
              hole(
                `kt-shelf-fret-${r}-${c}`,
                roundedRectPoints(cx - 16, cy - 4.5, 32, 9, 4.5, 8)
              )
            );
          }
        }
      }
      const shelf = makePart(
        'kt-shelf',
        'Upper Spice Shelf',
        'رف التوابل العلوي',
        t,
        [rectPts(0, 0, shelfW, DS)],
        shelfHoles,
        { position: [0, 0, 0], rotation: [-Math.PI / 2, 0, 0], normal: [0, 1, 0] }
      );
      shelfPart = register(
        shelf,
        [shelfW / 2, DS / 2],
        [0, shelfY + t / 2, t / 2 + DS / 2],
        [-Math.PI / 2, 0, 0],
        [0, 1, 0]
      );
      addJoint(
        'kt-j-shelf-back-l',
        shelf,
        backplate,
        [-W * 0.3, shelfY + t / 2, 0],
        'x',
        'x',
        joinW
      );
      addJoint(
        'kt-j-shelf-back-r',
        shelf,
        backplate,
        [W * 0.3, shelfY + t / 2, 0],
        'x',
        'x',
        joinW
      );

      const bracketH = 62;
      const bracketD = Math.min(DS - 18, 78);
      const bracketX = W / 2 - 78;
      for (const side of ['l', 'r'] as const) {
        const sign = side === 'l' ? -1 : 1;
        const top: Point2D = [bracketD, bracketH];
        const curve = quadCurve([0, 0], [bracketD * 1.15, bracketH * 0.12], top, 20);
        const outline = cleanPolygon([
          [0, bracketH],
          [0, 0],
          ...curve,
        ]);
        const bracket = makePart(
          `kt-bracket-${side}`,
          `Curved Corbel (${side})`,
          `كوربيل منحنٍ (${side === 'l' ? 'يسار' : 'يمين'})`,
          t,
          [toCcw(outline)],
          [],
          { position: [0, 0, 0], rotation: [0, -Math.PI / 2, 0], normal: [sign, 0, 0] }
        );
        register(
          bracket,
          [0, bracketH],
          [sign * bracketX, shelfY, t / 2],
          [0, -Math.PI / 2, 0],
          [sign, 0, 0]
        );
        addJoint(
          `kt-j-bracket-${side}-back`,
          bracket,
          backplate,
          [sign * bracketX, shelfY - bracketH * 0.5, 0],
          'y',
          'y',
          joinW
        );
        addJoint(
          `kt-j-bracket-${side}-shelf`,
          bracket,
          shelf,
          [sign * bracketX, shelfY + t / 2, t / 2 + bracketD * 0.55],
          'x',
          'y',
          joinW
        );
      }
    }

    /* enclosed 3-sided spice basket (preset 2) */
    if (preset === 'wall_crest_basket') {
      const BW = W - 40;
      const BD = solve.shelfDepth;
      const floorY = solve.basketFloorHeight;
      const frontH = clamp(options.basketFrontHeight ?? 52, 34, 80);
      const backH = clamp(options.basketBackHeight ?? 90, 55, 120);
      const floorHoles: Contour2D[] = [hole('kt-basket-floor-drain', circlePoints(0, BD / 2, 8, 28))];
      const floor = makePart(
        'kt-basket-floor',
        'Spice Basket Floor',
        'أرضية سلة التوابل',
        t,
        [rectPts(0, 0, BW, BD)],
        floorHoles,
        { position: [0, 0, 0], rotation: [-Math.PI / 2, 0, 0], normal: [0, 1, 0] }
      );
      register(
        floor,
        [BW / 2, BD / 2],
        [0, floorY + t / 2, t / 2 + BD / 2],
        [-Math.PI / 2, 0, 0],
        [0, 1, 0]
      );
      addJoint(
        'kt-j-basket-floor-l',
        floor,
        backplate,
        [-BW * 0.3, floorY + t / 2, 0],
        'x',
        'x',
        joinW
      );
      addJoint(
        'kt-j-basket-floor-r',
        floor,
        backplate,
        [BW * 0.3, floorY + t / 2, 0],
        'x',
        'x',
        joinW
      );

      for (const side of ['l', 'r'] as const) {
        const sign = side === 'l' ? -1 : 1;
        const outline = cleanPolygon([
          [0, 0],
          [BD, 0],
          [BD, frontH],
          [0, backH],
        ]);
        const guard = makePart(
          `kt-basket-side-${side}`,
          `Spice Basket Side (${side})`,
          `جانب سلة التوابل (${side === 'l' ? 'يسار' : 'يمين'})`,
          t,
          [toCcw(outline)],
          [],
          { position: [0, 0, 0], rotation: [0, -Math.PI / 2, 0], normal: [sign, 0, 0] }
        );
        register(
          guard,
          [0, 0],
          [sign * (BW / 2), floorY + t, t / 2],
          [0, -Math.PI / 2, 0],
          [sign, 0, 0]
        );
        addJoint(
          `kt-j-basket-side-${side}-floor`,
          guard,
          floor,
          [sign * (BW / 2), floorY + t / 2, t / 2 + BD * 0.42],
          'x',
          'y',
          joinW
        );
        addJoint(
          `kt-j-basket-side-${side}-back`,
          guard,
          backplate,
          [sign * (BW / 2), floorY + t + backH * 0.5, 0],
          'y',
          'y',
          joinW
        );
      }

      // The gallery front sits one thickness inboard so its through-mortise
      // stays fully inside the basket floor.
      const frontZ = BD - t;
      const frontHoles: Contour2D[] = [];
      const style = options.basketFrontStyle ?? 'slotted_vintage';
      if (style === 'slotted_vintage') {
        for (let i = 0; i < 4; i++) {
          const cx = 18 + ((BW - 36) * (i + 0.5)) / 4;
          frontHoles.push(
            hole(
              `kt-basket-slot-${i}`,
              roundedRectPoints(cx - 10, frontH * 0.28, 20, frontH * 0.46, 9, 10)
            )
          );
        }
      } else if (style === 'arch_cutout') {
        const ax = BW / 2;
        const arch = cleanPolygon([
          [ax - 38, 8],
          ...arcPoints(ax, 8, 38, 0, 180, 28),
        ]);
        frontHoles.push(hole('kt-basket-arch', arch));
      }
      const front = makePart(
        'kt-basket-front',
        'Spice Basket Front',
        'واجهة سلة التوابل',
        t,
        [rectPts(0, 0, BW, frontH)],
        frontHoles,
        { position: [0, 0, 0], rotation: [0, 0, 0], normal: [0, 0, 1] }
      );
      basketFront = register(
        front,
        [BW / 2, frontH / 2],
        [0, floorY + t + frontH / 2, frontZ],
        [0, 0, 0],
        [0, 0, 1]
      );
      const frontJointZ = frontZ;
      addJoint(
        'kt-j-basket-front-l',
        front,
        floor,
        [-BW * 0.28, floorY + t / 2, frontJointZ],
        'x',
        'x',
        joinW
      );
      addJoint(
        'kt-j-basket-front-r',
        front,
        floor,
        [BW * 0.28, floorY + t / 2, frontJointZ],
        'x',
        'x',
        joinW
      );
    }

    /* horizontal X-spindle + end caps */
    const spindleLen = solve.spindleLength;
    const halfLapA = buildHalfLapJoint({
      length: spindleLen,
      height: SW,
      config,
      slotPositions: [spindleLen / 2],
      slotFromTop: true,
      partId: 'kt-spindle-a',
    });
    const halfLapB = buildHalfLapJoint({
      length: spindleLen,
      height: SW,
      config,
      slotPositions: [spindleLen / 2],
      slotFromTop: false,
      partId: 'kt-spindle-b',
    });
    const stripAOutline = subtractRects(
      rectPts(0, 0, spindleLen, SW),
      halfLapA.cuts.map((r) => rectPts(r.x, r.y, r.w, r.h))
    );
    const stripBOutline = subtractRects(
      rectPts(0, 0, spindleLen, SW),
      halfLapB.cuts.map((r) => rectPts(r.x, r.y, r.w, r.h))
    );
    const stripA = makePart(
      'kt-spindle-a',
      'X-Spindle Strip A',
      'شريط العمود الصليبي A',
      t,
      [stripAOutline],
      [],
      { position: [0, 0, 0], rotation: [0, 0, 0], normal: [0, 1, 0] }
    );
    const stripB = makePart(
      'kt-spindle-b',
      'X-Spindle Strip B',
      'شريط العمود الصليبي B',
      t,
      [stripBOutline],
      [],
      { position: [0, 0, 0], rotation: [Math.PI / 2, 0, 0], normal: [0, 0, 1] }
    );
    register(stripA, [spindleLen / 2, SW / 2], [0, rollY, rollZ], [0, 0, 0], [0, 1, 0]);
    register(
      stripB,
      [spindleLen / 2, SW / 2],
      [0, rollY, rollZ],
      [Math.PI / 2, 0, 0],
      [0, 0, 1]
    );
    makeSpindleCaps(
      [-(L / 2 + 5), L / 2 + 5],
      rollY,
      rollZ,
      false
    );

    // Caps are already registered individually; add the two cap fit records.
    const capL = byId.get('kt-spindle-cap-l')!;
    const capR = byId.get('kt-spindle-cap-r')!;
    addJoint(
      'kt-j-cap-l',
      stripA,
      capL,
      [-(L / 2 + 5), rollY, rollZ],
      'x',
      'x',
      t,
      'mortise',
      t,
      t,
      true
    );
    addJoint(
      'kt-j-cap-r',
      stripA,
      capR,
      [L / 2 + 5, rollY, rollZ],
      'x',
      'x',
      t,
      'mortise',
      t,
      t,
      true
    );

    // X-spindle half-lap telemetry records (both engagement directions).
    addJoint(
      'kt-j-spindle-half-lap-a',
      stripA,
      stripB,
      [0, rollY, rollZ],
      'x',
      'x',
      t,
      'half_lap',
      SW / 2,
      SW / 2
    );
    addJoint(
      'kt-j-spindle-half-lap-b',
      stripB,
      stripA,
      [0, rollY, rollZ],
      'x',
      'x',
      t,
      'half_lap',
      SW / 2,
      SW / 2
    );
  } else if (preset === 'counter_vertical_tower') {
    const t2 = t;
    const DT = solve.depth;
    const cabinetW = 200;
    const dividerX = cabinetW;
    const xRoll = solve.roll.center[0];
    const wingR = solve.rollMaxDiameter / 2 + 16;
    const topY = solve.shelfHeight;
    const H = solve.height;

    const planPts = () => {
      const xLeft = 0;
      const rect = roundedRectPoints(xLeft, -DT / 2, dividerX - xLeft, DT, 20, 14);
      const taper: Point2D[] = [
        [dividerX, -DT / 2],
        [xRoll, -wingR],
        [xRoll, wingR],
        [dividerX, DT / 2],
      ];
      const wing = circlePoints(xRoll, 0, wingR, 64);
      return unionRects([rect, taper, wing]);
    };
    const plan = planPts();
    const planBounds = boundsOf(plan);
    const planCx = (planBounds.minX + planBounds.maxX) / 2;
    const xRollLocal = xRoll;
    const plus = plusPolygon(xRollLocal, 0, SW + dropGap, t2 + dropGap);

    const base = makePart(
      'kt-base',
      'Base Plate',
      'لوحة القاعدة',
      t2,
      [plan],
      [hole('kt-base-spindle-mortise', plus)],
      { position: [0, 0, 0], rotation: [-Math.PI / 2, 0, 0], normal: [0, 1, 0] }
    );
    mainPart = register(base, [planCx, 0], [planCx, t2 / 2, 0], [-Math.PI / 2, 0, 0], [0, 1, 0]);

    const top = makePart(
      'kt-top',
      'Top Deck',
      'السطح العلوي',
      t2,
      [plan],
      [hole('kt-top-spindle-slot', plus)],
      { position: [0, 0, 0], rotation: [-Math.PI / 2, 0, 0], normal: [0, 1, 0] }
    );
    topPlate = register(top, [planCx, 0], [planCx, topY + t2 / 2, 0], [-Math.PI / 2, 0, 0], [0, 1, 0]);

    const leftWallX = planBounds.minX + t2 / 2;
    const wallH = topY - t2;
    const wallDepth = DT;
    const leftWall = panelPart(
      'kt-wall-left',
      'Cabinet Left Wall',
      'الجدار الأيسر للخزانة',
      wallDepth,
      wallH,
      [],
      [wallDepth / 2, wallH / 2],
      [leftWallX, t2 + wallH / 2, 0],
      [0, -Math.PI / 2, 0],
      [-1, 0, 0]
    );
    const dividerWall = panelPart(
      'kt-wall-divider',
      'Cabinet / Roll Divider Wall',
      'الجدار الفاصل بين الخزانة والرول',
      wallDepth,
      wallH,
      [],
      [wallDepth / 2, wallH / 2],
      [dividerX, t2 + wallH / 2, 0],
      [0, -Math.PI / 2, 0],
      [1, 0, 0]
    );
    const backWall = panelPart(
      'kt-wall-back',
      'Cabinet Back Wall',
      'الجدار الخلفي للخزانة',
      dividerX - t2 / 2 - (leftWallX + t2 / 2),
      wallH,
      [],
      [(dividerX - t2 / 2 - (leftWallX + t2 / 2)) / 2, wallH / 2],
      [(leftWallX + t2 / 2 + dividerX - t2 / 2) / 2, t2 + wallH / 2, -DT / 2 + t2 / 2],
      [0, 0, 0],
      [0, 0, -1]
    );

    addJoint('kt-j-leftwall-base', leftWall, base, [leftWallX, t2 / 2, -DT * 0.2], 'x', 'y', joinW);
    addJoint('kt-j-leftwall-top', leftWall, top, [leftWallX, topY + t2 / 2, -DT * 0.2], 'x', 'y', joinW);
    addJoint('kt-j-divider-base', dividerWall, base, [dividerX, t2 / 2, -DT * 0.2], 'x', 'y', joinW);
    addJoint('kt-j-divider-top', dividerWall, top, [dividerX, topY + t2 / 2, -DT * 0.2], 'x', 'y', joinW);
    addJoint('kt-j-backwall-base', backWall, base, [(leftWallX + t2 / 2 + dividerX - t2 / 2) / 2, t2 / 2, -DT / 2 + t2 / 2], 'x', 'x', joinW);
    addJoint('kt-j-backwall-top', backWall, top, [(leftWallX + t2 / 2 + dividerX - t2 / 2) / 2, topY + t2 / 2, -DT / 2 + t2 / 2], 'x', 'x', joinW);

    const n = solve.drawerCount;
    const bayH = solve.bayInnerH;
    const bayW = solve.bayInnerW;
    const interiorBottom = t2;
    const dividers: Part2D[] = [];
    for (let i = 1; i < n; i++) {
      const y = interiorBottom + i * bayH + (i - 0.5) * t2;
      const w = dividerX - t2 / 2 - (leftWallX + t2 / 2);
      const shelf = makePart(
        `kt-drawer-divider-${i}`,
        `Drawer Divider Shelf ${i}`,
        `رف فاصل الأدراج ${i}`,
        t2,
        [rectPts(0, 0, w, DT)],
        [],
        { position: [0, 0, 0], rotation: [-Math.PI / 2, 0, 0], normal: [0, 1, 0] }
      );
      register(shelf, [w / 2, DT / 2], [leftWallX + t2 / 2 + w / 2, y, 0], [-Math.PI / 2, 0, 0], [0, 1, 0]);
      dividers.push(shelf);
      addJoint(`kt-j-drawer-divider-${i}-l`, shelf, leftWall, [leftWallX, y, 0], 'y', 'x', joinW);
      addJoint(`kt-j-drawer-divider-${i}-r`, shelf, dividerWall, [dividerX, y, 0], 'y', 'x', joinW);
    }

    const drawerCenterX = (leftWallX + t2 / 2 + dividerX - t2 / 2) / 2;
    for (let i = 0; i < n; i++) {
      const bayBottom = interiorBottom + i * (bayH + t2);
      drawerFronts[i + 1] = addFivePieceDrawer({
        drawerId: `kt-drawer-${i + 1}`,
        centerX: drawerCenterX,
        bottomY: bayBottom + DRAWER_BOTTOM_RISE_MM,
        faceZ: DT / 2,
        bayW,
        bayH,
        bayD: solve.bayInnerD,
        clearances,
        knobStyle: options.drawerKnobStyle ?? 'layered_circle',
        knobPosition: options.drawerKnobPosition ?? 'top_left',
        slideSign: 1,
      });
    }

    /* vertical X-spindle from the base mortise through the top slot */
    const spindleLen = solve.spindleLength;
    const halfLapA = buildHalfLapJoint({
      length: spindleLen,
      height: SW,
      config,
      slotPositions: [spindleLen / 2],
      slotFromTop: true,
      partId: 'kt-spindle-a',
    });
    const halfLapB = buildHalfLapJoint({
      length: spindleLen,
      height: SW,
      config,
      slotPositions: [spindleLen / 2],
      slotFromTop: false,
      partId: 'kt-spindle-b',
    });
    const stripAOutline = subtractRects(
      rectPts(0, 0, spindleLen, SW),
      halfLapA.cuts.map((r) => rectPts(r.x, r.y, r.w, r.h))
    );
    const stripBOutline = subtractRects(
      rectPts(0, 0, spindleLen, SW),
      halfLapB.cuts.map((r) => rectPts(r.x, r.y, r.w, r.h))
    );
    const spindleCenterY = spindleLen / 2;
    const stripA = makePart(
      'kt-spindle-a',
      'Vertical X-Spindle Strip A',
      'شريط العمود الرأسي A',
      t2,
      [stripAOutline],
      [],
      { position: [0, 0, 0], rotation: [0, 0, Math.PI / 2], normal: [0, 0, 1] }
    );
    const stripB = makePart(
      'kt-spindle-b',
      'Vertical X-Spindle Strip B',
      'شريط العمود الرأسي B',
      t2,
      [stripBOutline],
      [],
      { position: [0, 0, 0], rotation: [0, Math.PI / 2, Math.PI / 2], normal: [1, 0, 0] }
    );
    register(stripA, [spindleLen / 2, SW / 2], [xRoll, spindleCenterY, 0], [0, 0, Math.PI / 2], [0, 0, 1]);
    register(stripB, [spindleLen / 2, SW / 2], [xRoll, spindleCenterY, 0], [0, Math.PI / 2, Math.PI / 2], [1, 0, 0]);

    addJoint('kt-j-spindle-base-a', stripA, base, [xRoll, t2 / 2, 0], 'x', 'x', t2, 'mortise', t2, t2, true);
    addJoint('kt-j-spindle-base-b', stripB, base, [xRoll, t2 / 2, 0], 'y', 'y', t2, 'mortise', t2, t2, true);
    addJoint('kt-j-spindle-top-a', stripA, top, [xRoll, topY + t2 / 2, 0], 'x', 'x', t2, 'mortise', t2, t2, true);
    addJoint('kt-j-spindle-top-b', stripB, top, [xRoll, topY + t2 / 2, 0], 'y', 'y', t2, 'mortise', t2, t2, true);

    /* semicircular removable locking finial on the top deck */
    const finR = SW / 2 + 12;
    const finOuter = unionRects([
      circlePoints(0, 0, finR, 48),
      rectPts(-finR * 0.55, -finR * 1.1, finR * 1.1, finR * 1.1),
    ]);
    const finial = makePart(
      'kt-spindle-top-cap',
      'Semicircular Locking Finial',
      'مقبض القفل نصف الدائري',
      t2,
      [finOuter],
      [hole('kt-spindle-top-cap-slot', plusPolygon(0, 0, SW + dropGap, t2 + dropGap))],
      { position: [0, 0, 0], rotation: [-Math.PI / 2, 0, 0], normal: [0, 1, 0] }
    );
    finial.material = 'overlay';
    register(
      finial,
      [0, 0],
      [xRoll, topY + 1.5 * t2, 0],
      [-Math.PI / 2, 0, 0],
      [0, 1, 0]
    );
    addJoint(
      'kt-j-finial',
      stripA,
      finial,
      [xRoll, topY + 1.5 * t2, 0],
      'x',
      'x',
      t2,
      'mortise',
      t2,
      t2,
      true
    );

    addJoint(
      'kt-j-spindle-half-lap-a',
      stripA,
      stripB,
      [xRoll, spindleCenterY, 0],
      'x',
      'x',
      t2,
      'half_lap',
      SW / 2,
      SW / 2
    );
    addJoint(
      'kt-j-spindle-half-lap-b',
      stripB,
      stripA,
      [xRoll, spindleCenterY, 0],
      'x',
      'x',
      t2,
      'half_lap',
      SW / 2,
      SW / 2
    );
    void H;
  } else {
    /* ── counter_aframe_drawers ─────────────────────────────────────────── */
    const W = solve.width;
    const D = solve.depth;
    const deckY = 126;
    const deckTop = deckY + t;
    const rollY = solve.roll.center[1];
    const rollZ = solve.roll.center[2];
    const towerTop = solve.height;
    const sideX = W / 2 - t / 2;

    const profile: Point2D[] = [
      [0, 0],
      [D, 0],
      [D, deckY],
      [165, deckY],
      [165, towerTop],
      [55, towerTop],
      [55, deckY],
      [0, deckY],
    ];
    const notchW = SW + dropGap;
    const notchBottom = rollY - SW / 2 - 3;
    const notchLocalX = rollZ + D / 2;
    const cutProfile = subtractRects(profile, [
      rectPts(notchLocalX - notchW / 2, notchBottom, notchW, towerTop - notchBottom + 4),
    ]);

    for (const side of ['l', 'r'] as const) {
      const sign = side === 'l' ? -1 : 1;
      const p = makePart(
        `kt-side-${side}`,
        `A-Frame Side (${side})`,
        `جانب الإطار A (${side === 'l' ? 'يسار' : 'يمين'})`,
        t,
        [cutProfile],
        [],
        { position: [0, 0, 0], rotation: [0, -Math.PI / 2, 0], normal: [sign, 0, 0] }
      );
      register(
        p,
        [0, 0],
        [sign * sideX, 0, -D / 2],
        [0, -Math.PI / 2, 0],
        [sign, 0, 0]
      );
      if (side === 'l') sideLeft = p;
      else sideRight = p;
    }

    const base = makePart(
      'kt-base',
      'A-Frame Base Plate',
      'لوحة قاعدة الإطار A',
      t,
      [rectPts(0, 0, W - 2 * t, D - 2 * t)],
      [],
      { position: [0, 0, 0], rotation: [-Math.PI / 2, 0, 0], normal: [0, 1, 0] }
    );
    mainPart = register(base, [(W - 2 * t) / 2, (D - 2 * t) / 2], [0, t / 2, 0], [-Math.PI / 2, 0, 0], [0, 1, 0]);

    const backWall = makePart(
      'kt-back',
      'Cabinet Back Wall',
      'الجدار الخلفي',
      t,
      [rectPts(0, 0, W - 2 * t, deckY - t)],
      [],
      { position: [0, 0, 0], rotation: [0, 0, 0], normal: [0, 0, -1] }
    );
    register(
      backWall,
      [(W - 2 * t) / 2, (deckY - t) / 2],
      [0, t + (deckY - t) / 2, -D / 2 + t / 2],
      [0, 0, 0],
      [0, 0, -1]
    );

    const deck = makePart(
      'kt-deck',
      'Middle Spice Deck',
      'السطح الأوسط للتوابل',
      t,
      [rectPts(0, 0, W - 2 * t, D - 2 * t)],
      [],
      { position: [0, 0, 0], rotation: [-Math.PI / 2, 0, 0], normal: [0, 1, 0] }
    );
    register(deck, [(W - 2 * t) / 2, (D - 2 * t) / 2], [0, deckY + t / 2, 0], [-Math.PI / 2, 0, 0], [0, 1, 0]);

    addJoint('kt-j-side-l-base', base, sideLeft!, [-sideX, t / 2, 0], 'y', 'x', joinW);
    addJoint('kt-j-side-r-base', base, sideRight!, [sideX, t / 2, 0], 'y', 'x', joinW);
    addJoint('kt-j-side-l-deck', deck, sideLeft!, [-sideX, deckY + t / 2, 0], 'y', 'x', joinW);
    addJoint('kt-j-side-r-deck', deck, sideRight!, [sideX, deckY + t / 2, 0], 'y', 'x', joinW);
    addJoint('kt-j-back-base', backWall, base, [0, t / 2, -D / 2 + t / 2], 'x', 'x', joinW);
    addJoint('kt-j-back-deck', backWall, deck, [0, deckY + t / 2, -D / 2 + t / 2], 'x', 'x', joinW);
    addJoint('kt-j-back-l', backWall, sideLeft!, [-sideX, deckY * 0.55, -D / 2 + t / 2], 'y', 'y', joinW);
    addJoint('kt-j-back-r', backWall, sideRight!, [sideX, deckY * 0.55, -D / 2 + t / 2], 'y', 'y', joinW);

    const cols = solve.drawerCols;
    if (cols === 2) {
      const midDivider = makePart(
        'kt-mid-divider',
        'Central Drawer Divider',
        'الفاصل الأوسط للأدراج',
        t,
        [rectPts(0, 0, D - t, deckY - t)],
        [],
        { position: [0, 0, 0], rotation: [0, -Math.PI / 2, 0], normal: [1, 0, 0] }
      );
      register(midDivider, [0, 0], [0, t, -D / 2 + t], [0, -Math.PI / 2, 0], [1, 0, 0]);
      addJoint('kt-j-mid-base', midDivider, base, [0, t / 2, 0], 'x', 'y', joinW);
      addJoint('kt-j-mid-deck', midDivider, deck, [0, deckY + t / 2, 0], 'x', 'y', joinW);
      addJoint('kt-j-mid-back', midDivider, backWall, [0, deckY * 0.55, -D / 2 + t / 2], 'y', 'y', joinW);
    }

    const bayW = solve.bayInnerW;
    const bayH = solve.bayInnerH;
    const bayD = solve.bayInnerD;
    const centers =
      cols === 2
        ? [-(bayW / 2 + t / 2), bayW / 2 + t / 2]
        : [0];
    for (let i = 0; i < cols; i++) {
      drawerFronts[i + 1] = addFivePieceDrawer({
        drawerId: `kt-drawer-${i + 1}`,
        centerX: centers[i],
        bottomY: t + DRAWER_BOTTOM_RISE_MM,
        faceZ: D / 2,
        bayW,
        bayH,
        bayD,
        clearances,
        knobStyle: options.drawerKnobStyle ?? 'layered_circle',
        knobPosition: options.drawerKnobPosition ?? 'top_left',
        slideSign: 1,
      });
    }

    /* middle spice tray: front rail + optional centre divider on the deck */
    const railH = clamp(options.trayRailHeight ?? 36, 24, 55);
    const railZ = D / 2 - t / 2;
    const trayFrontPart = makePart(
      'kt-tray-front',
      'Spice Tray Front Rail',
      'حاجز صينية التوابل الأمامي',
      t,
      [rectPts(0, 0, W - 2 * t, railH)],
      [],
      { position: [0, 0, 0], rotation: [0, 0, 0], normal: [0, 0, 1] }
    );
    trayFront = register(
      trayFrontPart,
      [(W - 2 * t) / 2, railH / 2],
      [0, deckTop + railH / 2, railZ],
      [0, 0, 0],
      [0, 0, 1]
    );
    addJoint('kt-j-tray-front-base', trayFrontPart, deck, [0, deckY + t / 2, railZ], 'x', 'x', joinW);
    addJoint('kt-j-tray-front-l', trayFrontPart, sideLeft!, [-sideX, deckTop + railH / 2, railZ], 'y', 'y', joinW);
    addJoint('kt-j-tray-front-r', trayFrontPart, sideRight!, [sideX, deckTop + railH / 2, railZ], 'y', 'y', joinW);
    if (options.includeTrayDivider !== false) {
      const tdH = Math.max(24, railH - 10);
      const td = makePart(
        'kt-tray-divider',
        'Spice Tray Divider',
        'فاصل صينية التوابل',
        t,
        [rectPts(0, 0, D / 2 - t, tdH)],
        [],
        { position: [0, 0, 0], rotation: [0, -Math.PI / 2, 0], normal: [1, 0, 0] }
      );
      register(td, [0, 0], [0, deckTop, 0], [0, -Math.PI / 2, 0], [1, 0, 0]);
      addJoint('kt-j-tray-divider-deck', td, deck, [0, deckY + t / 2, 0], 'x', 'y', joinW);
      addJoint('kt-j-tray-divider-front', td, trayFrontPart, [0, deckTop + tdH / 2, railZ], 'y', 'y', joinW);
    }

    /* top horizontal X-spindle cradled by the twin towers */
    const spindleLen = solve.spindleLength;
    const halfLapA = buildHalfLapJoint({
      length: spindleLen,
      height: SW,
      config,
      slotPositions: [spindleLen / 2],
      slotFromTop: true,
      partId: 'kt-spindle-a',
    });
    const halfLapB = buildHalfLapJoint({
      length: spindleLen,
      height: SW,
      config,
      slotPositions: [spindleLen / 2],
      slotFromTop: false,
      partId: 'kt-spindle-b',
    });
    const stripAOutline = subtractRects(
      rectPts(0, 0, spindleLen, SW),
      halfLapA.cuts.map((r) => rectPts(r.x, r.y, r.w, r.h))
    );
    const stripBOutline = subtractRects(
      rectPts(0, 0, spindleLen, SW),
      halfLapB.cuts.map((r) => rectPts(r.x, r.y, r.w, r.h))
    );
    const stripA = makePart(
      'kt-spindle-a',
      'Top X-Spindle Strip A',
      'شريط العمود العلوي A',
      t,
      [stripAOutline],
      [],
      { position: [0, 0, 0], rotation: [0, 0, 0], normal: [0, 1, 0] }
    );
    const stripB = makePart(
      'kt-spindle-b',
      'Top X-Spindle Strip B',
      'شريط العمود العلوي B',
      t,
      [stripBOutline],
      [],
      { position: [0, 0, 0], rotation: [Math.PI / 2, 0, 0], normal: [0, 0, 1] }
    );
    register(stripA, [spindleLen / 2, SW / 2], [0, rollY, rollZ], [0, 0, 0], [0, 1, 0]);
    register(stripB, [spindleLen / 2, SW / 2], [0, rollY, rollZ], [Math.PI / 2, 0, 0], [0, 0, 1]);
    makeSpindleCaps([-(solve.rollLength / 2 + 5), solve.rollLength / 2 + 5], rollY, rollZ, false);

    addJoint('kt-j-spindle-side-l', stripA, sideLeft!, [-sideX, rollY, rollZ], 'x', 'y', SW + dropGap, 'mortise', t, t, true);
    addJoint('kt-j-spindle-side-r', stripA, sideRight!, [sideX, rollY, rollZ], 'x', 'y', SW + dropGap, 'mortise', t, t, true);
    addJoint('kt-j-spindle-half-lap-a', stripA, stripB, [0, rollY, rollZ], 'x', 'x', t, 'half_lap', SW / 2, SW / 2);
    addJoint('kt-j-spindle-half-lap-b', stripB, stripA, [0, rollY, rollZ], 'x', 'x', t, 'half_lap', SW / 2, SW / 2);
  }

  /* ── drawer builder (adds parts + records + knobs) ─────────────────────── */
  function addFivePieceDrawer(spec: {
    drawerId: string;
    centerX: number;
    bottomY: number;
    faceZ: number;
    bayW: number;
    bayH: number;
    bayD: number;
    clearances: DrawerSlideClearances;
    knobStyle: KitchenDrawerKnobStyle;
    knobPosition: KitchenKnobPosition;
    slideSign: 1 | -1;
  }): Part2D | null {
    const drawer = buildFivePieceDrawer({
      drawerId: spec.drawerId,
      idPrefix: spec.drawerId,
      thickness: t,
      tabWidth: tabW,
      outerW: spec.bayW - 2 * spec.clearances.side,
      outerH: spec.bayH - spec.clearances.top,
      outerD: spec.bayD - spec.clearances.rear,
      centerX: spec.centerX,
      faceZ: spec.faceZ,
      bottomY: spec.bottomY,
      slideSign: spec.slideSign,
      bayInnerW: spec.bayW,
      bayInnerH: spec.bayH,
      bayInnerD: spec.bayD,
      clearances: spec.clearances,
      handle: spec.knobStyle === 'finger_notch' ? 'finger_notch' : 'none',
      joinery: config,
      source,
    });
    for (const part of drawer.parts) {
      parts.push(part);
      byId.set(part.id, part);
    }
    attachJointRecords(drawer.parts, drawer.records);
    const front = byId.get(`${spec.drawerId}-front`) ?? null;
    if (front && spec.knobStyle === 'layered_circle') {
      const W = spec.bayW - 2 * spec.clearances.side;
      const H = spec.bayH - spec.clearances.top;
      const kx =
        spec.centerX + (spec.knobPosition === 'top_left' ? -W / 2 + 18 : 0);
      const ky =
        spec.bottomY + (spec.knobPosition === 'top_left' ? H * 0.72 : H * 0.45);
      const baseMeta = front.meta ?? {};
      const knobBase = makePart(
        `${spec.drawerId}-knob-base`,
        'Drawer Knob Base',
        'قاعدة مقبض الدرج',
        t,
        [circlePoints(0, 0, 13, 36)],
        [],
        { position: [0, 0, 0], rotation: [0, 0, 0], normal: [0, 0, 1] }
      );
      knobBase.material = 'overlay';
      knobBase.assemblyTransform = {
        position: [kx, ky, spec.faceZ],
        rotation: [0, 0, 0],
        normal: [0, 0, 1],
      };
      knobBase.meta = {
        ...baseMeta,
        drawerRole: 'handle',
        source,
      };
      const knobCap = makePart(
        `${spec.drawerId}-knob-cap`,
        'Drawer Knob Cap',
        'تاج مقبض الدرج',
        t,
        [circlePoints(0, 0, 8, 32)],
        [],
        { position: [0, 0, 0], rotation: [0, 0, 0], normal: [0, 0, 1] }
      );
      knobCap.material = 'acrylic';
      knobCap.assemblyTransform = {
        position: [kx, ky, spec.faceZ + t],
        rotation: [0, 0, 0],
        normal: [0, 0, 1],
      };
      knobCap.meta = { ...baseMeta, drawerRole: 'handle', source };
      parts.push(knobBase, knobCap);
      byId.set(knobBase.id, knobBase);
      byId.set(knobCap.id, knobCap);
      // The two-tier knob is a face-mounted overlay: the 2D world-mating
      // contract only describes coplanar wood joints, so the knob deliberately
      // carries no JointRecord (its bearing face is fully seated on the front).
    }
    return front;
  }

  /* ── pass 1: cut the real tab / slot geometry ─────────────────────────── */
  for (const spec of jointSpecs) {
    try {
      const pair = buildWorldMatingPair({
        id: spec.id,
        type: spec.type ?? 'finger',
        malePart: spec.male,
        femalePart: spec.female,
        config,
        worldMatingPoint: spec.world,
        nominalWidth: spec.nominalWidth ?? joinW,
        maleDepth: spec.maleDepth ?? t,
        femaleDepth: spec.femaleDepth ?? t,
        maleAxis: spec.maleAxis,
        femaleAxis: spec.femaleAxis,
      });
      // Half-lap / pure telemetry joints must never punch an extra slot through
      // the spindle cross (their interlock is already cut by the half-lap solver).
      if (!spec.telemetryOnly && (spec.type ?? 'finger') !== 'half_lap') {
        addTab(spec.male, pair.malePolygon);
        addHole(spec.female, pair.femalePolygon, `${spec.id}-slot`);
      }
    } catch {
      /* Deterministic generators only; a rejected pair is simply skipped. */
    }
  }

  /* Re-seat every panel after its bounds changed so its world datum is exact. */
  for (const placement of placements) placePart(placement);

  /* ── pass 2: register exact final telemetry ───────────────────────────── */
  const records: JointRecord[] = [];
  for (const spec of jointSpecs) {
    try {
      records.push(
        buildWorldMatingPair({
          id: spec.id,
          type: spec.type ?? 'finger',
          malePart: spec.male,
          femalePart: spec.female,
          config,
          worldMatingPoint: spec.world,
          nominalWidth: spec.nominalWidth ?? joinW,
          maleDepth: spec.maleDepth ?? t,
          femaleDepth: spec.femaleDepth ?? t,
          maleAxis: spec.maleAxis,
          femaleAxis: spec.femaleAxis,
        }).record
      );
    } catch {
      /* unreachable for valid panels */
    }
  }
  attachJointRecords(parts, records);

  /* ── decoration studio ────────────────────────────────────────────────── */
  applyKitchenDecor({
    options,
    parts,
    byId,
    t,
    source,
    backplate: mainPart && preset.startsWith('wall') ? mainPart : null,
    shelf: shelfPart,
    basketFront,
    trayFront,
    topPlate,
    sideLeft,
    sideRight,
    drawerFronts,
  });

  /* ── exact 3D floor grounding + centring ─────────────────────────────── */
  if (parts.length > 0) {
    let minX = Infinity;
    let minY = Infinity;
    let minZ = Infinity;
    let maxX = -Infinity;
    let maxZ = -Infinity;
    for (const part of parts) {
      const b = partWorldBox(part, t);
      if (!Number.isFinite(b.minX)) continue;
      minX = Math.min(minX, b.minX);
      minY = Math.min(minY, b.minY);
      minZ = Math.min(minZ, b.minZ);
      maxX = Math.max(maxX, b.maxX);
      maxZ = Math.max(maxZ, b.maxZ);
    }
    if (Number.isFinite(minY)) {
      const shift: [number, number, number] = [
        -(minX + maxX) / 2,
        -minY,
        -(minZ + maxZ) / 2,
      ];
      if (Math.abs(shift[0]) > 1e-9 || Math.abs(shift[1]) > 1e-9 || Math.abs(shift[2]) > 1e-9) {
        for (const part of parts) {
          const tf = part.assemblyTransform;
          if (!tf) continue;
          tf.position = [
            tf.position[0] + shift[0],
            tf.position[1] + shift[1],
            tf.position[2] + shift[2],
          ];
        }
      }
      if (mainPart && options.showPaperRollPreview !== false) {
        mainPart.meta = {
          ...(mainPart.meta ?? {}),
          paperRollPreview: {
            center: [
              solve.roll.center[0] + shift[0],
              solve.roll.center[1] + shift[1],
              solve.roll.center[2] + shift[2],
            ],
            axis: solve.roll.axis,
            diameter: solve.roll.diameter,
            length: solve.roll.length,
          },
        };
      }
    }
  }

  /* Final deterministic ordering: structural wood, overlay, acrylic last. */
  parts.sort((a, b) => {
    const rank = (p: Part2D) => (p.material === 'acrylic' ? 2 : p.material === 'overlay' ? 1 : 0);
    const d = rank(a) - rank(b);
    return d !== 0 ? d : a.id.localeCompare(b.id);
  });
  return parts;
}

/* ────────────────────────────────────────────────────────────────────────── */
/*  Decoration application                                                   */
/* ────────────────────────────────────────────────────────────────────────── */

function applyKitchenDecor(args: {
  options: KitchenTowelOptions;
  parts: Part2D[];
  byId: Map<string, Part2D>;
  t: number;
  source: string;
  backplate: Part2D | null;
  shelf: Part2D | null;
  basketFront: Part2D | null;
  trayFront: Part2D | null;
  topPlate: Part2D | null;
  sideLeft: Part2D | null;
  sideRight: Part2D | null;
  drawerFronts: Record<number, Part2D | null>;
}): void {
  const { options, parts, byId, t, source } = args;
  const result = {
    backplate: args.backplate,
    shelf: args.shelf,
    basketFront: args.basketFront,
    trayFront: args.trayFront,
    topPlate: args.topPlate,
    sideLeft: args.sideLeft,
    sideRight: args.sideRight,
  } as const;

  const hostsForSlot = (slot: KitchenDecorSlotId): Part2D[] => {
    switch (slot) {
      case 'backplate_text':
      case 'backplate_header':
        return result.backplate ? [result.backplate] : [];
      case 'shelf_text':
        return result.shelf ? [result.shelf] : [];
      case 'basket_front':
        return result.basketFront ? [result.basketFront] : [];
      case 'tray_front':
        return result.trayFront ? [result.trayFront] : [];
      case 'top_plate':
        return result.topPlate ? [result.topPlate] : [];
      case 'side_left':
        return result.sideLeft ? [result.sideLeft] : [];
      case 'side_right':
        return result.sideRight ? [result.sideRight] : [];
      case 'drawer_1':
        return args.drawerFronts[1] ? [args.drawerFronts[1]!] : [];
      case 'drawer_2':
        return args.drawerFronts[2] ? [args.drawerFronts[2]!] : [];
      case 'drawer_3':
        return args.drawerFronts[3] ? [args.drawerFronts[3]!] : [];
      default:
        return [];
    }
  };

  const reservedBounds = (host: Part2D) =>
    host.contours
      .filter((c) => c.isHole && (c.layer ?? 'cut') === 'cut')
      .map((c) => boundsOf(c.points))
      .filter((b) => b.width > 0.2 || b.height > 0.2);

  const fitToHost = (
    host: Part2D,
    art: Point2D[][],
    entry: KitchenDecorEntry
  ): Point2D[][] | null => {
    const margin = Math.max(4, entry.keepOutMm ?? 4);
    const b = host.bounds;
    const availableW = Math.max(4, b.width - 2 * margin);
    const availableH = Math.max(4, b.height - 2 * margin);
    const reserved = reservedBounds(host);
    const cx0 = (b.minX + b.maxX) / 2 + (entry.offsetX ?? 0);
    const cy0 = (b.minY + b.maxY) / 2 + (entry.offsetY ?? 0);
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

  const artworkFor = (entry: KitchenDecorEntry): Point2D[][] => {
    if (entry.contours && entry.contours.length > 0) {
      return normaliseContours(entry.contours, { uprightY: true, centre: true });
    }
    return normaliseContours(kitchenTowelPresetContours(entry.presetId ?? 'olive_flourish'), {
      uprightY: true,
      centre: true,
    });
  };

  let overlaySeq = 0;
  const apply = (entry: KitchenDecorEntry) => {
    const hosts = hostsForSlot(entry.slot);
    if (hosts.length === 0) return;
    const art = artworkFor(entry);
    if (art.length === 0) return;
    for (const host of hosts) {
      const fitted = fitToHost(host, art, entry);
      if (!fitted) continue;
      if (entry.mode === 'overlay_acrylic') {
        const fb = contourBounds(fitted);
        const ox = (fb.minX + fb.maxX) / 2;
        const oy = (fb.minY + fb.maxY) / 2;
        const centred = fitted.map((loop) =>
          loop.map(([x, y]) => [x - ox, y - oy] as Point2D)
        );
        const rotation = (host.assemblyTransform?.rotation ?? [0, 0, 0]) as [
          number,
          number,
          number,
        ];
        const normalWorld = rotateLocalToWorld([0, 0, 1], rotation);
        const hostBounds = host.bounds;
        const hostCx = (hostBounds.minX + hostBounds.maxX) / 2;
        const hostCy = (hostBounds.minY + hostBounds.maxY) / 2;
        const plane = rotateLocalToWorld([ox - hostCx, oy - hostCy, 0], rotation);
        const basePos = host.assemblyTransform?.position ?? [0, 0, 0];
        const lift = (host.extrudeDepth ?? t) / 2 + 0.4;
        overlaySeq += 1;
        const p = makePart(
          `${host.id}-decor-acrylic-${overlaySeq}`,
          `${host.name} — Acrylic Overlay`,
          `${host.nameAr ?? host.name} — زخرفة أكريليك`,
          t,
          centred,
          [],
          {
            position: [
              basePos[0] + plane[0] + normalWorld[0] * lift,
              basePos[1] + plane[1] + normalWorld[1] * lift,
              basePos[2] + plane[2] + normalWorld[2] * lift,
            ],
            rotation,
            normal: normalWorld,
          }
        );
        p.material = 'acrylic';
        p.meta = { ...(host.meta ?? {}), source };
        byId.set(p.id, p);
        parts.push(p);
        continue;
      }
      if (entry.mode === 'cut') {
        fitted.forEach((loop, i) => {
          host.contours.push(hole(`${host.id}-decor-cut-${overlaySeq}-${i}`, loop));
        });
      } else {
        fitted.forEach((loop, i) => {
          host.contours.push(
            engraveContour(`${host.id}-decor-engrave-${overlaySeq}-${i}`, loop)
          );
        });
      }
      overlaySeq += 1;
      host.bounds = boundsOf(host.contours.flatMap((c) => c.points));
    }
  };

  const touched = new Set<KitchenDecorSlotId>();
  for (const entry of options.decor ?? []) {
    if (!entry || !entry.slot) continue;
    touched.add(entry.slot);
    apply(entry);
  }

  // Tasteful defaults so every product ships decorated, unless the user
  // explicitly addressed that surface.
  const preset = options.preset ?? 'wall_cutting_board';
  if (preset === 'wall_cutting_board') {
    if (!touched.has('backplate_text') && result.backplate) {
      apply({ slot: 'backplate_text', source: 'preset', presetId: 'olive_flourish', mode: 'engrave' });
    }
  } else if (preset === 'wall_crest_basket') {
    if (!touched.has('backplate_header') && result.backplate) {
      apply({ slot: 'backplate_header', source: 'preset', presetId: 'wheat', mode: 'engrave' });
    }
    if (!touched.has('basket_front') && result.basketFront) {
      apply({ slot: 'basket_front', source: 'preset', presetId: 'spice_rosette', mode: 'engrave' });
    }
  } else if (preset === 'counter_vertical_tower') {
    if (!touched.has('top_plate') && result.topPlate) {
      apply({ slot: 'top_plate', source: 'preset', presetId: 'spice_rosette', mode: 'engrave' });
    }
    for (let i = 1; i <= 3; i++) {
      const slot = `drawer_${i}` as KitchenDecorSlotId;
      if (!touched.has(slot) && args.drawerFronts[i]) {
        apply({ slot, source: 'preset', presetId: 'spice_rosette', mode: 'engrave', offsetY: -4 });
      }
    }
  } else {
    if (!touched.has('tray_front') && result.trayFront) {
      apply({ slot: 'tray_front', source: 'preset', presetId: 'olive_flourish', mode: 'engrave' });
    }
    for (let i = 1; i <= 2; i++) {
      const slot = `drawer_${i}` as KitchenDecorSlotId;
      if (!touched.has(slot) && args.drawerFronts[i]) {
        apply({ slot, source: 'preset', presetId: 'spice_rosette', mode: 'engrave', offsetY: -4 });
      }
    }
  }
}

/* ────────────────────────────────────────────────────────────────────────── */
/*  Public helpers used by the CLI / UI                                     */
/* ────────────────────────────────────────────────────────────────────────── */

export function kitchenTowelDecorSlotHostIds(slot: KitchenDecorSlotId): string[] {
  switch (slot) {
    case 'backplate_text':
    case 'backplate_header':
      return ['kt-backplate'];
    case 'shelf_text':
      return ['kt-shelf'];
    case 'basket_front':
      return ['kt-basket-front'];
    case 'tray_front':
      return ['kt-tray-front'];
    case 'top_plate':
      return ['kt-top'];
    case 'side_left':
      return ['kt-side-l', 'kt-wall-left', 'kt-arm-l', 'kt-basket-side-l'];
    case 'side_right':
      return ['kt-side-r', 'kt-wall-divider', 'kt-arm-r', 'kt-basket-side-r'];
    case 'drawer_1':
      return ['kt-drawer-1-front'];
    case 'drawer_2':
      return ['kt-drawer-2-front'];
    case 'drawer_3':
      return ['kt-drawer-3-front'];
    default:
      return [];
  }
}

export function kitchenTowelPresetArtwork(id: string): Point2D[][] {
  return kitchenTowelPresetContours(id);
}
