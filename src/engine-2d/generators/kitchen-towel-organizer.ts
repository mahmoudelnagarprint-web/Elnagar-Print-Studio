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
  | 'counter_aframe_drawers'
  | 'counter_open_caddy';

export type KitchenShelfStyle = 'solid' | 'fretwork';
export type KitchenBasketFrontStyle = 'slotted_vintage' | 'solid_engraved' | 'arch_cutout';
export type KitchenDrawerKnobStyle = 'layered_circle' | 'finger_notch';
export type KitchenKnobPosition = 'top_left' | 'center';
export type KitchenDecorMode = 'cut' | 'engrave' | 'overlay_acrylic';
export type KitchenDecorSource = 'preset' | 'custom_svg' | 'custom_image';

/** Lock hardware fitted on the wooden X-spindle. */
export type KitchenSpindleLockStyle = 'd_lock' | 'collar_wedge' | 'c_clip';
/** Nine parametric wall-backplate silhouettes + a user SVG silhouette. */
export type KitchenBackplateShapeId =
  | 'cutting_board'
  | 'paddle_round'
  | 'ornamental_crown'
  | 'arch'
  | 'rounded_rect'
  | 'kitchen_house'
  | 'chamfered_hex'
  | 'scalloped_frame'
  | 'chef_hat'
  | 'custom_svg';
export type KitchenWallMount = 'hanging_hole' | 'keyhole' | 'screw_5mm' | 'none';
export type KitchenCorbelStyle = 'classic_curved' | 'mitered_triangle' | 'arched';
export type KitchenDrawerTopStyle = 'flat' | 'back_lip' | 'side_lips';
export type KitchenCaddyPlaqueMode = 'overlay' | 'engrave';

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
  | 'top_plate'
  | 'compartment_1'
  | 'compartment_2'
  | 'compartment_3';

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
  group: 'backplate' | 'shelf' | 'basket' | 'drawers' | 'tray' | 'sides' | 'top' | 'compartments';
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
  { id: 'compartment_1', group: 'compartments', name: { en: 'Open compartment 1 plaque', ar: 'لوحة الخانة المفتوحة ١' } },
  { id: 'compartment_2', group: 'compartments', name: { en: 'Open compartment 2 plaque', ar: 'لوحة الخانة المفتوحة ٢' } },
  { id: 'compartment_3', group: 'compartments', name: { en: 'Open compartment 3 plaque', ar: 'لوحة الخانة المفتوحة ٣' } },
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
  {
    id: 'counter_open_caddy',
    name: { en: 'Open-top divided counter caddy', ar: 'كاونتر بصندوق مفتوح مقسّم' },
    short: { en: 'Open caddy', ar: 'صندوق مفتوح' },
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
  /** Parametric wall silhouette (nine presets + custom SVG). */
  backplateShape?: KitchenBackplateShapeId;
  /** Parsed custom SVG silhouette loops (upright, normalised by the caller). */
  backplateCustomContours?: Point2D[][];
  /** Wall mounting hole family. */
  wallMount?: KitchenWallMount;
  shelfDepth?: number;
  shelfStyle?: KitchenShelfStyle;
  corbelStyle?: KitchenCorbelStyle;
  /** Legacy aliases (kept for saved projects). */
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
  /** Deck directly above the drawer bay (drawerTopDeck). */
  drawerTopStyle?: KitchenDrawerTopStyle;
  trayRailHeight?: number;
  includeTrayDivider?: boolean;

  /* Open-top divided caddy (fifth archetype) */
  caddyCompartments?: number;
  /** Horizontal crate slots per side wall (0–3). */
  crateSlots?: number;
  /** Vertical gap between the open caddy rim and the roll underside (90–110). */
  caddyTopClearance?: number;
  caddyPlaqueMode?: KitchenCaddyPlaqueMode;

  /* X-spindle lock hardware */
  spindleLockStyle?: KitchenSpindleLockStyle;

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
  backplateShape: 'cutting_board',
  backplateCustomContours: [],
  wallMount: 'hanging_hole',
  shelfDepth: 100,
  shelfStyle: 'solid',
  corbelStyle: 'classic_curved',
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
  drawerTopStyle: 'flat',
  trayRailHeight: 36,
  includeTrayDivider: true,
  caddyCompartments: 2,
  crateSlots: 2,
  caddyTopClearance: 100,
  caddyPlaqueMode: 'overlay',
  spindleLockStyle: 'd_lock',
  decor: [],
};

export const KITCHEN_LOCK_STYLES: readonly { id: KitchenSpindleLockStyle; name: { en: string; ar: string } }[] = [
  { id: 'd_lock', name: { en: 'Semicircular D-lock', ar: 'قرص نصف دائري D' } },
  { id: 'collar_wedge', name: { en: 'Collar + wedge pin', ar: 'حلقة + خابور تثبيت' } },
  { id: 'c_clip', name: { en: 'C-clip snap ring', ar: 'حلقة مشقوقة C' } },
] as const;

export const KITCHEN_BACKPLATE_SHAPES: readonly {
  id: KitchenBackplateShapeId;
  name: { en: string; ar: string };
}[] = [
  { id: 'cutting_board', name: { en: 'Classic cutting board', ar: 'بلانشة كلاسيكية بمقبض' } },
  { id: 'paddle_round', name: { en: 'Round paddle', ar: 'بلانشة دائرية / مضرب' } },
  { id: 'ornamental_crown', name: { en: 'Ornamental crown', ar: 'تاج زخرفي كلاسيكي' } },
  { id: 'arch', name: { en: 'Arch / half-round', ar: 'قوس علوي' } },
  { id: 'rounded_rect', name: { en: 'Rounded rectangle', ar: 'مستطيل بزوايا مستديرة' } },
  { id: 'kitchen_house', name: { en: 'Kitchen house roof', ar: 'شكل منزل / مطبخ' } },
  { id: 'chamfered_hex', name: { en: 'Chamfered hex', ar: 'سداسي / حواف مشطوفة' } },
  { id: 'scalloped_frame', name: { en: 'Scalloped frame', ar: 'إطار متموج / سحابة' } },
  { id: 'chef_hat', name: { en: 'Chef hat', ar: 'قبعة شيف' } },
  { id: 'custom_svg', name: { en: 'Custom SVG silhouette', ar: 'شكل SVG مخصص' } },
] as const;

export const KITCHEN_WALL_MOUNTS: readonly { id: KitchenWallMount; name: { en: string; ar: string } }[] = [
  { id: 'hanging_hole', name: { en: 'Top circular hanging hole', ar: 'فتحة دائرية علوية' } },
  { id: 'keyhole', name: { en: 'Two hidden keyholes', ar: 'فتحتان Keyhole مخفيتان' } },
  { id: 'screw_5mm', name: { en: 'Two 5 mm screw holes', ar: 'فتحتان مسمار 5 مم' } },
  { id: 'none', name: { en: 'No wall holes', ar: 'بدون فتحات' } },
] as const;

export const KITCHEN_CORBEL_STYLES: readonly { id: KitchenCorbelStyle; name: { en: string; ar: string } }[] = [
  { id: 'classic_curved', name: { en: 'Classic curved', ar: 'منحني كلاسيكي' } },
  { id: 'mitered_triangle', name: { en: 'Mitered triangle', ar: 'مثلث مشطوف' } },
  { id: 'arched', name: { en: 'Arched', ar: 'مقوّس' } },
] as const;

export const KITCHEN_MIN_RADIAL_CLEARANCE_MM = 12;
export const KITCHEN_DRAWER_TOP_CLEARANCE_MM = 1.5;

const TAU = Math.PI * 2;
const clamp = (v: number, lo: number, hi: number) =>
  Number.isFinite(v) ? Math.max(lo, Math.min(hi, v)) : lo;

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
  caddyRimMm: number;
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
  /** World Y of the lowest point of the full roll. */
  rollBottomY: number;
  spindleAxis: 'x' | 'y';
  spindleLength: number;
  armProjection: number;
  /** |X| of the left/right arm (or A-frame side) centre. */
  armCenterX: number;
  innerWasherX: number;
  outerCollarX: number;
  sideArmRadius: number;
  /** Top of the drawer / open-caddy box. */
  boxTop: number;
  shelfDepth: number;
  shelfHeight: number;
  basketFloorHeight: number;
  drawerCount: number;
  drawerCols: number;
  caddyCompartments: number;
  caddyPlaqueHeight: number;
  bayInnerW: number;
  bayInnerH: number;
  bayInnerD: number;
  clearances: KitchenTowelClearances;
}

export function solveKitchenTowel(options: KitchenTowelOptions = {}): KitchenTowelSolve {
  const preset = options.preset ?? 'wall_cutting_board';
  const t = clamp(options.thickness ?? 2.6, 1.5, 12);
  const L = clamp(options.rollLength ?? 235, 200, 300);
  const Dr = clamp(options.rollMaxDiameter ?? 130, 100, 155);
  const SW = clamp(options.spindleDiameter ?? 28, 22, 34);
  const clear = KITCHEN_MIN_RADIAL_CLEARANCE_MM;
  const caddyClear = clamp(options.caddyTopClearance ?? 100, 90, 110);
  const lockStyle = options.spindleLockStyle ?? 'd_lock';
  void lockStyle;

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
    const outerCollarX = armX + t;
    const innerWasherX = Math.max(L / 2 + 2, armX - t - 1);
    const spindleLength = 2 * (outerCollarX + t / 2 + 2);
    const shelfDepth = clamp(options.shelfDepth ?? 100, 85, 130);

    const basketFloorHeight = rollY + Dr / 2 + 20;
    const basketDepth = clamp(options.basketDepth ?? options.shelfDepth ?? 100, 80, 140);
    const shelfHeight = Hb - 82;
    const clearances: KitchenTowelClearances = {
      backplateMm: rollZ - Dr / 2 - t / 2,
      shelfMm:
        preset === 'wall_cutting_board' ? shelfHeight - (rollY + Dr / 2) : Infinity,
      basketFloorMm:
        preset === 'wall_crest_basket' ? basketFloorHeight - (rollY + Dr / 2) : Infinity,
      dividerWallMm: Infinity,
      trayDeckMm: Infinity,
      caddyRimMm: Infinity,
      minMm: 0,
    };
    clearances.minMm = Math.min(
      clearances.backplateMm,
      clearances.shelfMm,
      clearances.basketFloorMm
    );

    return {
      preset,
      thickness: t,
      rollLength: L,
      rollMaxDiameter: Dr,
      spindleDiameter: SW,
      width: W,
      depth: Math.max(armProjection, shelfDepth + t / 2, basketDepth + t / 2),
      height: Math.max(Hb, basketFloorHeight + 130),
      roll: { center: [0, rollY, rollZ], axis: 'x', diameter: Dr, length: L },
      rollBottomY: rollY - Dr / 2,
      spindleAxis: 'x',
      spindleLength,
      armProjection,
      armCenterX: armX,
      innerWasherX,
      outerCollarX,
      sideArmRadius: 0,
      boxTop: 0,
      shelfDepth,
      shelfHeight,
      basketFloorHeight,
      drawerCount: 0,
      drawerCols: 0,
      caddyCompartments: 0,
      caddyPlaqueHeight: 0,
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
    // Vertical roll: seated 4 mm above the base plate, 12 mm below the top.
    const rollBottomY = t + 4;
    const topY = rollBottomY + L + clear;
    const height = topY + 2 * t;
    const drawerCount = Math.round(clamp(options.drawerCount ?? 2, 1, 3));
    const bayInnerW = cabinetW - 1.5 * t;
    const bayInnerH = (topY - t - (drawerCount - 1) * t) / drawerCount;
    const bayInnerD = DT - t;
    const clearances: KitchenTowelClearances = {
      backplateMm: Infinity,
      shelfMm: Infinity,
      basketFloorMm: Infinity,
      dividerWallMm: xRoll - Dr / 2 - (dividerX + t / 2),
      trayDeckMm: Infinity,
      caddyRimMm: Infinity,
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
      roll: { center: [xRoll, rollBottomY + L / 2, 0], axis: 'y', diameter: Dr, length: L },
      rollBottomY,
      spindleAxis: 'y',
      spindleLength: topY + 2 * t,
      armProjection: 0,
      armCenterX: 0,
      innerWasherX: 0,
      outerCollarX: 0,
      sideArmRadius: 0,
      boxTop: 0,
      shelfDepth: 0,
      shelfHeight: topY,
      basketFloorHeight: 0,
      drawerCount,
      drawerCols: 1,
      caddyCompartments: 0,
      caddyPlaqueHeight: 0,
      bayInnerW,
      bayInnerH,
      bayInnerD,
      clearances,
    };
  }

  if (preset === 'counter_open_caddy') {
    const W = clamp(options.backplateWidth ?? L + 60, L + 30, 420);
    const D = 240;
    const boxTop = 130;
    const rollZ = 0;
    const sideArmRadius = 58;
    const rollY = boxTop + caddyClear + Dr / 2;
    const compartments = Math.round(clamp(options.caddyCompartments ?? 2, 1, 3));
    const armCenterX = W / 2 - t / 2;
    const outerCollarX = W / 2 + t / 2;
    const innerWasherX = Math.max(L / 2 + 2, armCenterX - t - 1);
    const clearances: KitchenTowelClearances = {
      backplateMm: Infinity,
      shelfMm: Infinity,
      basketFloorMm: Infinity,
      dividerWallMm: Infinity,
      trayDeckMm: Infinity,
      caddyRimMm: caddyClear,
      minMm: caddyClear,
    };
    return {
      preset,
      thickness: t,
      rollLength: L,
      rollMaxDiameter: Dr,
      spindleDiameter: SW,
      width: W,
      depth: D,
      height: rollY + sideArmRadius,
      roll: { center: [0, rollY, rollZ], axis: 'x', diameter: Dr, length: L },
      rollBottomY: rollY - Dr / 2,
      spindleAxis: 'x',
      spindleLength: W + 2 * t + 4,
      armProjection: 0,
      armCenterX,
      innerWasherX,
      outerCollarX,
      sideArmRadius,
      boxTop,
      shelfDepth: 0,
      shelfHeight: boxTop,
      basketFloorHeight: 0,
      drawerCount: 0,
      drawerCols: 0,
      caddyCompartments: compartments,
      caddyPlaqueHeight: Math.max(30, boxTop - t - 28),
      bayInnerW: 0,
      bayInnerH: 0,
      bayInnerD: 0,
      clearances,
    };
  }

  // counter_aframe_drawers
  const W = clamp(options.backplateWidth ?? 300, L + 40, 420);
  const D = 240;
  const deckY = 126;
  const deckTop = deckY + t;
  const rollZ = -10;
  const sideArmRadius = 58;
  const rollY = deckTop + clear + Dr / 2 + 53;
  const armCenterX = W / 2 - t / 2;
  const outerCollarX = W / 2 + t / 2;
  const innerWasherX = Math.max(L / 2 + 2, armCenterX - t - 1);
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
    caddyRimMm: Infinity,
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
    height: rollY + sideArmRadius,
    roll: { center: [0, rollY, rollZ], axis: 'x', diameter: Dr, length: L },
    rollBottomY: rollY - Dr / 2,
    spindleAxis: 'x',
    spindleLength: W + 2 * t + 4,
    armProjection: 0,
    armCenterX,
    innerWasherX,
    outerCollarX,
    sideArmRadius,
    boxTop: deckY,
    shelfDepth: 0,
    shelfHeight: deckTop,
    basketFloorHeight: 0,
    drawerCount: 1,
    drawerCols,
    caddyCompartments: 0,
    caddyPlaqueHeight: 0,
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
/*  Wall backplate silhouettes                                                */
/* ────────────────────────────────────────────────────────────────────────── */

function pointInPolygon(p: Point2D, poly: Point2D[]): boolean {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const xi = poly[i][0];
    const yi = poly[i][1];
    const xj = poly[j][0];
    const yj = poly[j][1];
    const hit = yi > p[1] !== yj > p[1] && p[0] < ((xj - xi) * (p[1] - yi)) / (yj - yi || 1e-12) + xi;
    if (hit) inside = !inside;
  }
  return inside;
}

function distanceToSegment(p: Point2D, a: Point2D, b: Point2D): number {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const len2 = dx * dx + dy * dy;
  const t = len2 > 1e-12 ? clamp(((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / len2, 0, 1) : 0;
  return Math.hypot(p[0] - (a[0] + t * dx), p[1] - (a[1] + t * dy));
}

function distanceToBoundary(p: Point2D, poly: Point2D[]): number {
  let best = Infinity;
  for (let i = 0; i < poly.length; i++) {
    best = Math.min(best, distanceToSegment(p, poly[i], poly[(i + 1) % poly.length]));
  }
  return best;
}

function largestLoop(contours: Point2D[][]): Point2D[] | null {
  let best: Point2D[] | null = null;
  let bestArea = 0;
  for (const loop of contours) {
    if (!loop || loop.length < 3) continue;
    const area = Math.abs(signedArea(loop));
    if (area > bestArea) {
      bestArea = area;
      best = loop;
    }
  }
  return best;
}

function fitSilhouette(
  loop: Point2D[],
  maxW: number,
  maxH: number,
  cx = 0,
  cy = 0
): Point2D[] {
  const b = boundsOf(loop);
  const bw = Math.max(b.width, 1e-6);
  const bh = Math.max(b.height, 1e-6);
  const scale = Math.min(maxW / bw, maxH / bh);
  const ox = (b.minX + b.maxX) / 2;
  const oy = (b.minY + b.maxY) / 2;
  return loop.map(([x, y]) => [cx + (x - ox) * scale, cy + (y - oy) * scale] as Point2D);
}

export interface KitchenBackplateShapeResult {
  outer: Point2D[];
  holes: Contour2D[];
  warning?: string;
}

/** Required joint-station points in the backplate's local (x, y) mm. */
export function kitchenBackplateStations(
  options: KitchenTowelOptions = {}
): { points: Point2D[]; xHalf: number; topY: number } {
  const solve = solveKitchenTowel(options);
  const t = solve.thickness;
  const W = solve.width;
  const armX = solve.armCenterX;
  const rollY = solve.roll.center[1];
  const SW = solve.spindleDiameter;
  const points: Point2D[] = [];
  const armBottom = 12;
  const armTop = rollY + SW / 2 + 10;
  const armH = Math.max(60, armTop - armBottom);
  for (const sign of [-1, 1]) {
    points.push([sign * armX, armBottom + armH * 0.32]);
    points.push([sign * armX, armBottom + armH * 0.72]);
  }
  if (options.preset === 'wall_cutting_board' || !options.preset) {
    const shelfY = solve.shelfHeight;
    points.push([-W * 0.3, shelfY + t / 2], [W * 0.3, shelfY + t / 2]);
    points.push([-(W / 2 - 78), shelfY - 31], [W / 2 - 78, shelfY - 31]);
    points.push([-(W / 2 - 78), shelfY + t / 2], [W / 2 - 78, shelfY + t / 2]);
  } else {
    const floorY = solve.basketFloorHeight;
    const BW = W - 40;
    const backH = 90;
    points.push([-BW * 0.3, floorY + t / 2], [BW * 0.3, floorY + t / 2]);
    points.push([-BW * 0.28, floorY + t / 2], [BW * 0.28, floorY + t / 2]);
    points.push([-BW / 2, floorY + t + backH * 0.5], [BW / 2, floorY + t + backH * 0.5]);
  }
  const xHalf = Math.max(...points.map((p) => Math.abs(p[0])));
  const topY = Math.max(...points.map((p) => p[1]));
  return { points, xHalf, topY };
}

/** True when every joint station is ≥ margin mm inside the silhouette. */
export function backplateContainsStations(
  outer: Point2D[],
  points: Point2D[],
  margin = 12
): boolean {
  return points.every(
    (p) => pointInPolygon(p, outer) && distanceToBoundary(p, outer) >= margin - 1e-6
  );
}

function topInsideY(outer: Point2D[], x: number, radius: number, margin = 4): number {
  const b = boundsOf(outer);
  const step = 0.5;
  for (let y = b.maxY - margin - radius; y > b.minY + radius; y -= step) {
    const p: Point2D = [x, y];
    if (pointInPolygon(p, outer) && distanceToBoundary(p, outer) >= radius + margin) return y;
  }
  return b.maxY;
}

/**
 * Build one of the nine parametric wall silhouettes (or a fitted custom SVG
 * outer loop). The wide lower body always contains every joint station with a
 * ≥ 12 mm keep-in; the upper lobe carries the style identity and the wall
 * mounting holes.
 */
export function buildKitchenBackplateShape(
  options: KitchenTowelOptions = {},
  solveArg?: KitchenTowelSolve
): KitchenBackplateShapeResult {
  const solve = solveArg ?? solveKitchenTowel(options);
  const t = solve.thickness;
  const W = solve.width;
  const Hb = solve.height;
  const preset = solve.preset;
  const shapeId = options.backplateShape ?? 'cutting_board';
  const stations = kitchenBackplateStations(options);
  const bodyTop = Math.max(stations.topY + 14, 220);
  const targetH = Math.max(Hb, bodyTop + 40);
  const cornerR = Math.min(22, W * 0.09);
  const body = roundedRectPoints(-W / 2, 0, W, bodyTop, cornerR, 14);
  const bodyTopY = bodyTop;
  const lobeH = Math.max(36, targetH - bodyTopY);

  const classicShape = (): Point2D[] => {
    const domeR = Math.min(52, Math.max(38, lobeH * 0.62));
    return unionRects([
      body,
      circlePoints(0, bodyTopY + Math.max(0, domeR - lobeH * 0.15), domeR, 64),
    ]);
  };

  let outer: Point2D[];
  let warning: string | undefined;

  switch (shapeId) {
    case 'rounded_rect':
      outer = roundedRectPoints(-W / 2, 0, W, targetH, 24, 16);
      break;
    case 'paddle_round': {
      const r = Math.min(W * 0.43, bodyTopY + lobeH - 4);
      outer = unionRects([body, circlePoints(0, bodyTopY, r, 72)]);
      break;
    }
    case 'ornamental_crown': {
      const rTop = Math.min(W * 0.3, lobeH + 10);
      outer = unionRects([
        body,
        circlePoints(0, bodyTopY - 4, rTop, 64),
        circlePoints(-W * 0.31, bodyTopY - 16, Math.min(W * 0.16, 44), 48),
        circlePoints(W * 0.31, bodyTopY - 16, Math.min(W * 0.16, 44), 48),
      ]);
      break;
    }
    case 'arch': {
      const ry = Math.max(36, lobeH);
      const arch: Point2D[] = [];
      for (let i = 0; i <= 48; i++) {
        const a = (Math.PI * i) / 48;
        arch.push([(W / 2) * Math.cos(a), bodyTopY + ry * Math.sin(a)]);
      }
      outer = unionRects([body, arch]);
      break;
    }
    case 'kitchen_house': {
      const roof: Point2D[] = [
        [-W / 2 - 4, bodyTopY - Math.min(24, bodyTopY * 0.2)],
        [0, bodyTopY + lobeH],
        [W / 2 + 4, bodyTopY - Math.min(24, bodyTopY * 0.2)],
      ];
      outer = unionRects([body, toCcw(roof)]);
      break;
    }
    case 'chamfered_hex': {
      const hex: Point2D[] = [
        [-W / 2, bodyTopY],
        [-W * 0.3, bodyTopY + lobeH],
        [W * 0.3, bodyTopY + lobeH],
        [W / 2, bodyTopY],
      ];
      outer = unionRects([body, hex]);
      break;
    }
    case 'scalloped_frame': {
      const r = Math.min(W * 0.17, 52);
      outer = unionRects([
        body,
        circlePoints(-W * 0.3, bodyTopY - 2, r, 48),
        circlePoints(0, bodyTopY + 12, r * 1.08, 56),
        circlePoints(W * 0.3, bodyTopY - 2, r, 48),
      ]);
      break;
    }
    case 'chef_hat': {
      const r = Math.min(W * 0.17, 50);
      outer = unionRects([
        body,
        circlePoints(-W * 0.22, bodyTopY + 14, r, 48),
        circlePoints(0, bodyTopY + 46, r * 1.12, 56),
        circlePoints(W * 0.22, bodyTopY + 14, r, 48),
      ]);
      break;
    }
    case 'custom_svg': {
      const loops = options.backplateCustomContours ?? [];
      const loop = largestLoop(loops);
      if (!loop) {
        outer = classicShape();
        warning = 'custom SVG has no closed outer loop — classic cutting board used';
      } else {
        // Fit the imported loop so its bounding box genuinely ENCLOSES the
        // internal safe area: required width = all joint stations + 12 mm on
        // each side. The silhouette may end up larger than the nominal plate.
        const reqMinX = -stations.xHalf - 12;
        const reqMaxX = stations.xHalf + 12;
        const reqMinY = 12;
        const reqMaxY = stations.topY + 12;
        const reqW = reqMaxX - reqMinX;
        const reqH = reqMaxY - reqMinY;
        const lb = boundsOf(loop);
        const lbw = Math.max(lb.width, 1e-6);
        const lbh = Math.max(lb.height, 1e-6);
        const scale = Math.max(reqW / lbw, reqH / lbh);
        const lox = (lb.minX + lb.maxX) / 2;
        const loy = (lb.minY + lb.maxY) / 2;
        const cy = (reqMinY + reqMaxY) / 2;
        const fitted = loop.map(
          ([x, y]) => [0 + (x - lox) * scale, cy + (y - loy) * scale] as Point2D
        );
        if (backplateContainsStations(fitted, stations.points, 12)) {
          outer = fitted;
        } else {
          outer = classicShape();
          warning =
            'custom SVG silhouette is too narrow at the joint heights to enclose every station with 12 mm clearance — classic board used';
        }
      }
      break;
    }
    case 'cutting_board':
    default:
      outer = classicShape();
      break;
  }

  const holes: Contour2D[] = [];
  const mount = options.wallMount ?? 'hanging_hole';
  if (mount !== 'none') {
    if (mount === 'hanging_hole') {
      const y = topInsideY(outer, 0, 7, 3);
      holes.push(hole('kt-backplate-hang', circlePoints(0, y, 7, 36)));
    } else if (mount === 'keyhole') {
      for (const sign of [-1, 1] as const) {
        const x = sign * W * 0.27;
        const y = topInsideY(outer, x, 5, 3);
        holes.push(hole(`kt-backplate-keyhole-${sign < 0 ? 'l' : 'r'}`, keyholePolygon(x, y, 4.2)));
      }
    } else {
      for (const sign of [-1, 1] as const) {
        const x = sign * W * 0.27;
        const y = topInsideY(outer, x, 2.5, 3);
        holes.push(hole(`kt-backplate-screw-${sign < 0 ? 'l' : 'r'}`, circlePoints(x, y, 2.5, 24)));
      }
    }
  }
  void preset;
  void t;

  return { outer, holes, ...(warning ? { warning } : {}) };
}

/** UI pre-flight: null when the selected silhouette is safe, else a message. */
export function kitchenBackplateIssue(options: KitchenTowelOptions = {}): string | null {
  const solve = solveKitchenTowel(options);
  if (solve.preset !== 'wall_cutting_board' && solve.preset !== 'wall_crest_basket') return null;
  const shape = buildKitchenBackplateShape(options, solve);
  if (shape.warning) return shape.warning;
  const stations = kitchenBackplateStations(options);
  if (!backplateContainsStations(shape.outer, stations.points, 12)) {
    return 'the silhouette leaves a joint station closer than 12 mm to the outer edge';
  }
  return null;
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

  /* ── shared roll hardware (washers + locking collars) ─────────────────── */
  const SW = solve.spindleDiameter;
  const dropGap = 0.8;
  const collarR = SW / 2 + 12;
  const washerR = SW / 2 + 8;
  const lockStyle = options.spindleLockStyle ?? 'd_lock';
  const plusHole = () => plusPolygon(0, 0, SW + dropGap, t + dropGap);

  /** Style-specific outer loop of one locking collar / D-lock / C-clip. */
  const lockOuterLoop = (r: number): Point2D[] => {
    const disc = circlePoints(0, 0, r, 56);
    if (lockStyle === 'c_clip') {
      // Radial snap slot that stops just outside the spindle plus-hole.
      return subtractRects(disc, [rectPts(r * 0.64, -3.6, r * 0.42, 7.2)]);
    }
    if (lockStyle === 'collar_wedge') {
      // Top rectangular recess that receives the vertical wooden wedge pin.
      return subtractRects(disc, [rectPts(-3.6, r - 15, 7.2, 20)]);
    }
    // D-lock: semicircular handle lobe welded to the ring.
    return unionRects([
      disc,
      rectPts(-r * 0.55, -r * 1.05, r * 1.1, r * 1.05),
    ]);
  };

  const makeHorizontalHardware = (stripA: Part2D): void => {
    const rollY = solve.roll.center[1];
    const rollZ = solve.roll.center[2];
    for (const side of ['l', 'r'] as const) {
      const sign = side === 'l' ? -1 : 1;
      const label = side === 'l' ? 'left' : 'right';
      const labelAr = side === 'l' ? 'يسار' : 'يمين';
      const washer = makePart(
        `kt-washer-inner-${side}`,
        `Inner Spacer Washer (${label})`,
        `حلقة فاصلة داخلية (${labelAr})`,
        t,
        [circlePoints(0, 0, washerR, 48)],
        [hole(`kt-washer-inner-${side}-slot`, plusHole())],
        { position: [0, 0, 0], rotation: [0, Math.PI / 2, 0], normal: [sign, 0, 0] }
      );
      washer.material = 'mdf';
      register(
        washer,
        [0, 0],
        [sign * solve.innerWasherX, rollY, rollZ],
        [0, Math.PI / 2, 0],
        [sign, 0, 0]
      );
      addJoint(
        `kt-j-washer-inner-${side}`,
        stripA,
        washer,
        [sign * solve.innerWasherX, rollY, rollZ],
        'x',
        'x',
        t,
        'mortise',
        t,
        t,
        true
      );

      const collar = makePart(
        `kt-lock-collar-${side}`,
        `Outer Locking Collar (${label})`,
        `حلقة قفل خارجية (${labelAr})`,
        t,
        [lockOuterLoop(collarR)],
        [hole(`kt-lock-collar-${side}-slot`, plusHole())],
        { position: [0, 0, 0], rotation: [0, Math.PI / 2, 0], normal: [sign, 0, 0] }
      );
      collar.material = 'overlay';
      register(
        collar,
        [0, 0],
        [sign * solve.outerCollarX, rollY, rollZ],
        [0, Math.PI / 2, 0],
        [sign, 0, 0]
      );
      addJoint(
        `kt-j-lock-collar-${side}`,
        stripA,
        collar,
        [sign * solve.outerCollarX, rollY, rollZ],
        'x',
        'x',
        t,
        'mortise',
        t,
        t,
        true
      );

      if (lockStyle === 'collar_wedge') {
        const wedge = makePart(
          `kt-lock-wedge-${side}`,
          `Wooden Wedge Pin (${label})`,
          `خابور تثبيت خشبي (${labelAr})`,
          t,
          [rectPts(-4, -13, 8, 26)],
          [],
          { position: [0, 0, 0], rotation: [0, Math.PI / 2, 0], normal: [sign, 0, 0] }
        );
        wedge.material = 'overlay';
        register(
          wedge,
          [0, 0],
          [sign * (solve.outerCollarX + t / 2 + 1), rollY + collarR * 0.55, rollZ],
          [0, Math.PI / 2, 0],
          [sign, 0, 0]
        );
      }
    }
  };

  const makeVerticalHardware = (stripA: Part2D, xRoll: number, topY: number): void => {
    const bottomWasher = makePart(
      'kt-washer-inner-bottom',
      'Bottom Support Washer',
      'قرص ارتكاز سفلي',
      t,
      [circlePoints(0, 0, washerR, 48)],
      [hole('kt-washer-inner-bottom-slot', plusHole())],
      { position: [0, 0, 0], rotation: [-Math.PI / 2, 0, 0], normal: [0, 1, 0] }
    );
    bottomWasher.material = 'mdf';
    const bottomY = clamp(solve.rollBottomY - 2, t + t / 2, t + 4);
    register(
      bottomWasher,
      [0, 0],
      [xRoll, bottomY, 0],
      [-Math.PI / 2, 0, 0],
      [0, 1, 0]
    );
    addJoint(
      'kt-j-washer-inner-bottom',
      stripA,
      bottomWasher,
      [xRoll, bottomY, 0],
      'x',
      'x',
      t,
      'mortise',
      t,
      t,
      true
    );

    const topLock = makePart(
      'kt-spindle-top-cap',
      `Top Locking Collar (${lockStyle})`,
      'قرص قفل علوي',
      t,
      [lockOuterLoop(collarR)],
      [hole('kt-spindle-top-cap-slot', plusHole())],
      { position: [0, 0, 0], rotation: [-Math.PI / 2, 0, 0], normal: [0, 1, 0] }
    );
    topLock.material = 'overlay';
    const lockY = topY + 1.5 * t;
    register(topLock, [0, 0], [xRoll, lockY, 0], [-Math.PI / 2, 0, 0], [0, 1, 0]);
    addJoint(
      'kt-j-finial',
      stripA,
      topLock,
      [xRoll, lockY, 0],
      'x',
      'x',
      t,
      'mortise',
      t,
      t,
      true
    );

    if (lockStyle === 'collar_wedge') {
      const wedge = makePart(
        'kt-lock-wedge-top',
        'Top Wedge Pin',
        'خابور تثبيت علوي',
        t,
        [rectPts(-4, -13, 8, 26)],
        [],
        { position: [0, 0, 0], rotation: [-Math.PI / 2, 0, 0], normal: [0, 1, 0] }
      );
      wedge.material = 'overlay';
      register(
        wedge,
        [0, 0],
        [xRoll + collarR * 0.55, topY + 2 * t + t / 2, 0],
        [-Math.PI / 2, 0, 0],
        [0, 1, 0]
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
  let caddyFront: Part2D | null = null;
  const caddyPlaques: Record<number, Part2D | null> = {};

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

    /* backplate silhouette — one of the nine parametric shapes or custom SVG */
    const shapeResult = buildKitchenBackplateShape({ ...options, preset }, solve);
    const backOuter = shapeResult.outer;
    const backBounds = boundsOf(backOuter);
    const backCenterY = (backBounds.minY + backBounds.maxY) / 2;
    const backplate = makePart(
      'kt-backplate',
      `Backplate (${options.backplateShape ?? 'cutting_board'})`,
      'اللوح الخلفي',
      t,
      [backOuter],
      shapeResult.holes,
      { position: [0, 0, 0], rotation: [0, 0, 0], normal: [0, 0, 1] }
    );
    if (shapeResult.warning) {
      (backplate as Part2D & { designWarning?: string }).designWarning = shapeResult.warning;
    }
    mainPart = register(
      backplate,
      [0, backCenterY],
      [0, backCenterY, 0],
      [0, 0, 0],
      [0, 0, 1]
    );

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
        const style = options.corbelStyle ?? 'classic_curved';
        let outline: Point2D[];
        if (style === 'mitered_triangle') {
          outline = cleanPolygon([
            [0, bracketH],
            [0, 0],
            [bracketD * 0.66, 0],
            [bracketD, bracketH * 0.38],
          ]);
        } else if (style === 'arched') {
          outline = cleanPolygon([
            [0, bracketH],
            [0, bracketH * 0.36],
            ...quadCurve([0, bracketH * 0.36], [bracketD * 0.52, -bracketH * 0.1], [bracketD, bracketH * 0.58], 20),
            [bracketD, bracketH],
          ]);
        } else {
          const top: Point2D = [bracketD, bracketH];
          const curve = quadCurve([0, 0], [bracketD * 1.15, bracketH * 0.12], top, 20);
          outline = cleanPolygon([
            [0, bracketH],
            [0, 0],
            ...curve,
          ]);
        }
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
    makeHorizontalHardware(stripA);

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

    makeVerticalHardware(stripA, xRoll, topY);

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
  } else if (preset === 'counter_open_caddy') {
    /* ── counter_open_caddy: open-top divided counter caddy ─────────────── */
    const W = solve.width;
    const D = solve.depth;
    const boxTop = solve.boxTop;
    const rollY = solve.roll.center[1];
    const rollZ = solve.roll.center[2];
    const armR = solve.sideArmRadius;
    const sideX = W / 2 - t / 2;
    const capTopY = rollY + armR;
    const notchW = SW + dropGap;
    const notchBottom = rollY - SW / 2 - 3;
    const notchLocalX = D / 2 + rollZ;
    const crateCount = Math.round(clamp(options.crateSlots ?? 2, 0, 3));

    const sideProfile: Point2D[] = [
      [0, 0],
      [D, 0],
      [D, boxTop],
      [notchLocalX + armR, rollY],
      ...arcPoints(notchLocalX, rollY, armR, 0, 180, 40),
      [notchLocalX - armR, rollY],
      [0, boxTop],
    ];
    const sideOutline = subtractRects(sideProfile, [
      rectPts(notchLocalX - notchW / 2, notchBottom, notchW, capTopY - notchBottom + 4),
    ]);

    for (const side of ['l', 'r'] as const) {
      const sign = side === 'l' ? -1 : 1;
      const slots: Contour2D[] = [];
      const slotW = Math.min(D * 0.48, 120);
      const slotH = 11;
      for (let i = 0; i < crateCount; i++) {
        const y = 34 + i * ((boxTop - 72) / Math.max(1, crateCount - 1 || 1));
        slots.push(
          hole(
            `kt-crate-side-${side}-slot-${i}`,
            roundedRectPoints(notchLocalX - slotW / 2, y, slotW, slotH, 4, 6)
          )
        );
      }
      const p = makePart(
        `kt-caddy-side-${side}`,
        `Integrated Crate Side (${side})`,
        `جانب الصندوق المتكامل (${side === 'l' ? 'يسار' : 'يمين'})`,
        t,
        [sideOutline],
        slots,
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
      'Open Caddy Base Plate',
      'قاعدة الصندوق المفتوح',
      t,
      [rectPts(0, 0, W - 2 * t, D - 2 * t)],
      [],
      { position: [0, 0, 0], rotation: [-Math.PI / 2, 0, 0], normal: [0, 1, 0] }
    );
    mainPart = register(base, [(W - 2 * t) / 2, (D - 2 * t) / 2], [0, t / 2, 0], [-Math.PI / 2, 0, 0], [0, 1, 0]);

    const wallH = boxTop - t;
    const zFront = D / 2 - t / 2;
    const zBack = -D / 2 + t / 2;
    const frontWall = makePart(
      'kt-caddy-front',
      'Open Caddy Front Wall',
      'الجدار الأمامي للصندوق المفتوح',
      t,
      [rectPts(0, 0, W - 2 * t, wallH)],
      [],
      { position: [0, 0, 0], rotation: [0, 0, 0], normal: [0, 0, 1] }
    );
    caddyFront = register(
      frontWall,
      [(W - 2 * t) / 2, wallH / 2],
      [0, t + wallH / 2, zFront],
      [0, 0, 0],
      [0, 0, 1]
    );
    const backWall = makePart(
      'kt-caddy-back',
      'Open Caddy Back Wall',
      'الجدار الخلفي للصندوق المفتوح',
      t,
      [rectPts(0, 0, W - 2 * t, wallH)],
      [],
      { position: [0, 0, 0], rotation: [0, 0, 0], normal: [0, 0, -1] }
    );
    register(
      backWall,
      [(W - 2 * t) / 2, wallH / 2],
      [0, t + wallH / 2, zBack],
      [0, 0, 0],
      [0, 0, -1]
    );

    addJoint('kt-j-caddy-base-l', base, sideLeft!, [-sideX, t / 2, 0], 'y', 'x', joinW);
    addJoint('kt-j-caddy-base-r', base, sideRight!, [sideX, t / 2, 0], 'y', 'x', joinW);
    addJoint('kt-j-caddy-front-base', frontWall, base, [0, t / 2, zFront], 'x', 'x', joinW);
    addJoint('kt-j-caddy-back-base', backWall, base, [0, t / 2, zBack], 'x', 'x', joinW);
    addJoint('kt-j-caddy-front-l', frontWall, sideLeft!, [-sideX, t + wallH / 2, zFront], 'y', 'y', joinW);
    addJoint('kt-j-caddy-front-r', frontWall, sideRight!, [sideX, t + wallH / 2, zFront], 'y', 'y', joinW);
    addJoint('kt-j-caddy-back-l', backWall, sideLeft!, [-sideX, t + wallH / 2, zBack], 'y', 'y', joinW);
    addJoint('kt-j-caddy-back-r', backWall, sideRight!, [sideX, t + wallH / 2, zBack], 'y', 'y', joinW);

    const compartments = solve.caddyCompartments;
    const innerW = W - 2 * t;
    const compW = innerW / compartments;
    const xInnerLeft = -(W / 2 - t);
    for (let i = 1; i < compartments; i++) {
      const xDiv = xInnerLeft + i * compW;
      const divider = makePart(
        `kt-caddy-divider-${i}`,
        `Compartment Divider ${i}`,
        `فاصل الخانات ${i}`,
        t,
        [rectPts(0, 0, D - 2 * t, wallH)],
        [],
        { position: [0, 0, 0], rotation: [0, -Math.PI / 2, 0], normal: [1, 0, 0] }
      );
      register(
        divider,
        [0, 0],
        [xDiv, t, -D / 2 + t],
        [0, -Math.PI / 2, 0],
        [1, 0, 0]
      );
      addJoint(`kt-j-caddy-divider-${i}-base`, divider, base, [xDiv, t / 2, 0], 'x', 'y', joinW);
      addJoint(`kt-j-caddy-divider-${i}-front`, divider, frontWall, [xDiv, t + wallH / 2, zFront], 'y', 'y', joinW);
      addJoint(`kt-j-caddy-divider-${i}-back`, divider, backWall, [xDiv, t + wallH / 2, zBack], 'y', 'y', joinW);
    }

    const plaqueMode = options.caddyPlaqueMode ?? 'overlay';
    const plaqueH = solve.caddyPlaqueHeight;
    for (let i = 1; i <= compartments; i++) {
      const cx = xInnerLeft + (i - 0.5) * compW;
      if (plaqueMode === 'overlay') {
        const pw = Math.max(30, compW - 18);
        const plaque = makePart(
          `kt-caddy-plaque-${i}`,
          `Front Overlay Plaque ${i}`,
          `لوحة الواجهة الأمامية ${i}`,
          t,
          [rectPts(0, 0, pw, plaqueH)],
          [],
          { position: [0, 0, 0], rotation: [0, 0, 0], normal: [0, 0, 1] }
        );
        plaque.material = 'overlay';
        caddyPlaques[i] = register(
          plaque,
          [pw / 2, plaqueH / 2],
          [cx, t + (boxTop - t) / 2, D / 2 + t / 2],
          [0, 0, 0],
          [0, 0, 1]
        );
      }
    }

    /* horizontal X-spindle with washers + outer locking collars */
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
      'Caddy X-Spindle Strip A',
      'شريط العمود الصليبي A',
      t,
      [stripAOutline],
      [],
      { position: [0, 0, 0], rotation: [0, 0, 0], normal: [0, 1, 0] }
    );
    const stripB = makePart(
      'kt-spindle-b',
      'Caddy X-Spindle Strip B',
      'شريط العمود الصليبي B',
      t,
      [stripBOutline],
      [],
      { position: [0, 0, 0], rotation: [Math.PI / 2, 0, 0], normal: [0, 0, 1] }
    );
    register(stripA, [spindleLen / 2, SW / 2], [0, rollY, rollZ], [0, 0, 0], [0, 1, 0]);
    register(stripB, [spindleLen / 2, SW / 2], [0, rollY, rollZ], [Math.PI / 2, 0, 0], [0, 0, 1]);
    makeHorizontalHardware(stripA);
    addJoint('kt-j-spindle-side-l', stripA, sideLeft!, [-sideX, rollY, rollZ], 'x', 'y', SW + dropGap, 'mortise', t, t, true);
    addJoint('kt-j-spindle-side-r', stripA, sideRight!, [sideX, rollY, rollZ], 'x', 'y', SW + dropGap, 'mortise', t, t, true);
    addJoint('kt-j-spindle-half-lap-a', stripA, stripB, [0, rollY, rollZ], 'x', 'x', t, 'half_lap', SW / 2, SW / 2);
    addJoint('kt-j-spindle-half-lap-b', stripB, stripA, [0, rollY, rollZ], 'x', 'x', t, 'half_lap', SW / 2, SW / 2);
    void compW;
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

    // Tapered A-frame: the wide lower cabinet rises with a smooth inward slope
    // into a semicircular head centred exactly on the X-spindle axis.
    const armR = solve.sideArmRadius > 0 ? solve.sideArmRadius : 58;
    const notchLocalX = rollZ + D / 2;
    const capTopY = rollY + armR;
    const profile: Point2D[] = [
      [0, 0],
      [D, 0],
      [D, deckY],
      [notchLocalX + armR, rollY],
      ...arcPoints(notchLocalX, rollY, armR, 0, 180, 40),
      [notchLocalX - armR, rollY],
      [0, deckY],
    ];
    const notchW = SW + dropGap;
    const notchBottom = rollY - SW / 2 - 3;
    const cutProfile = subtractRects(profile, [
      rectPts(notchLocalX - notchW / 2, notchBottom, notchW, capTopY - notchBottom + 4),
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
      'kt-drawer-top-deck',
      'Drawer Top Deck / Spice Tray Floor',
      'سقف الأدراج / أرضية صينية التوابل',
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

    /* optional raised deck lip (flat / back rail / two side rails) */
    const lipStyle = options.drawerTopStyle ?? 'flat';
    const lipH = 18;
    if (lipStyle === 'back_lip' || lipStyle === 'side_lips') {
      const lipPanel = (
        id: string,
        name: string,
        nameAr: string,
        len: number,
        anchor: Point2D,
        desired: [number, number, number],
        rotation: [number, number, number],
        normal: [number, number, number]
      ) => {
        const p = makePart(id, name, nameAr, t, [rectPts(0, 0, len, lipH)], [], {
          position: [0, 0, 0],
          rotation,
          normal,
        });
        return register(p, anchor, desired, rotation, normal);
      };
      if (lipStyle === 'back_lip') {
        const zLip = -D / 2 + t / 2;
        const lip = lipPanel(
          'kt-deck-lip-back',
          'Drawer Deck Back Lip',
          'حافة خلفية لسقف الأدراج',
          W - 2 * t,
          [(W - 2 * t) / 2, lipH / 2],
          [0, deckTop + lipH / 2, zLip],
          [0, 0, 0],
          [0, 0, -1]
        );
        addJoint('kt-j-deck-lip-back', lip, deck, [0, deckTop, zLip], 'x', 'x', joinW);
      } else {
        for (const side of ['l', 'r'] as const) {
          const sign = side === 'l' ? -1 : 1;
          const xLip = sign * (W / 2 - t / 2);
          const lip = lipPanel(
            `kt-deck-lip-${side}`,
            `Drawer Deck Side Lip (${side})`,
            'حافة جانبية لسقف الأدراج',
            D - 2 * t,
            [0, 0],
            [xLip, deckTop, -D / 2 + t],
            [0, -Math.PI / 2, 0],
            [sign, 0, 0]
          );
          addJoint(`kt-j-deck-lip-${side}`, lip, deck, [xLip, deckTop, 0], 'x', 'y', joinW);
        }
      }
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
    makeHorizontalHardware(stripA);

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
      // The knob is centred on ITS OWN drawer front (localX = 0): the old
      // fixed left-edge offset threw the pull toward the divider on twin bays.
      const kx = spec.centerX;
      const ky =
        spec.bottomY + (spec.knobPosition === 'top_left' ? H * 0.68 : H * 0.48);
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
    caddyFront,
    caddyPlaques,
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
  caddyFront: Part2D | null;
  caddyPlaques: Record<number, Part2D | null>;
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
    caddyFront: args.caddyFront,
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
      case 'compartment_1':
      case 'compartment_2':
      case 'compartment_3': {
        const idx = Number(slot.slice('compartment_'.length));
        if (args.caddyPlaques[idx]) return [args.caddyPlaques[idx]!];
        return result.caddyFront ? [result.caddyFront] : [];
      }
      default:
        return [];
    }
  };

  /** Compartment-local engrave window when the caddy uses engrave mode. */
  const compartmentRegion = (
    slot: KitchenDecorSlotId,
    host: Part2D
  ): { minX: number; minY: number; maxX: number; maxY: number } | null => {
    if (!slot.startsWith('compartment_')) return null;
    if (args.caddyPlaques[Number(slot.slice('compartment_'.length))]) return null;
    if (host.id !== 'kt-caddy-front') return null;
    const count = Math.max(1, Math.round(options.caddyCompartments ?? 2));
    const idx = Number(slot.slice('compartment_'.length)) - 1;
    const compW = host.bounds.width / count;
    return {
      minX: host.bounds.minX + idx * compW + 8,
      minY: host.bounds.minY + 8,
      maxX: host.bounds.minX + (idx + 1) * compW - 8,
      maxY: host.bounds.maxY - 8,
    };
  };

  const reservedBounds = (host: Part2D) =>
    host.contours
      .filter((c) => c.isHole && (c.layer ?? 'cut') === 'cut')
      .map((c) => boundsOf(c.points))
      .filter((b) => b.width > 0.2 || b.height > 0.2);

  const fitToHost = (
    host: Part2D,
    art: Point2D[][],
    entry: KitchenDecorEntry,
    region?: { minX: number; minY: number; maxX: number; maxY: number } | null
  ): Point2D[][] | null => {
    const margin = Math.max(4, entry.keepOutMm ?? 4);
    const b = region ?? host.bounds;
    const availableW = Math.max(4, b.maxX - b.minX - 2 * margin);
    const availableH = Math.max(4, b.maxY - b.minY - 2 * margin);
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
      const fitted = fitToHost(host, art, entry, compartmentRegion(entry.slot, host));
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
  } else if (preset === 'counter_open_caddy') {
    const count = Math.max(1, Math.round(options.caddyCompartments ?? 2));
    for (let i = 1; i <= count; i++) {
      const slot = `compartment_${i}` as KitchenDecorSlotId;
      if (!touched.has(slot) && hostsForSlot(slot).length > 0) {
        apply({ slot, source: 'preset', presetId: 'apron_monogram', mode: 'engrave' });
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
      return ['kt-side-l', 'kt-wall-left', 'kt-arm-l', 'kt-basket-side-l', 'kt-caddy-side-l'];
    case 'side_right':
      return ['kt-side-r', 'kt-wall-divider', 'kt-arm-r', 'kt-basket-side-r', 'kt-caddy-side-r'];
    case 'drawer_1':
      return ['kt-drawer-1-front'];
    case 'drawer_2':
      return ['kt-drawer-2-front'];
    case 'drawer_3':
      return ['kt-drawer-3-front'];
    case 'compartment_1':
      return ['kt-caddy-plaque-1', 'kt-caddy-front'];
    case 'compartment_2':
      return ['kt-caddy-plaque-2', 'kt-caddy-front'];
    case 'compartment_3':
      return ['kt-caddy-plaque-3', 'kt-caddy-front'];
    default:
      return [];
  }
}

export function kitchenTowelPresetArtwork(id: string): Point2D[][] {
  return kitchenTowelPresetContours(id);
}
