/**
 * GiftBox — Luxury Parametric Gift & Happiness Box (`مولد بوكس السعادة والهدايا`)
 * =============================================================================
 * A native manufacturing generator built strictly on the existing production
 * engines:
 *
 *   • SmartJoineryEngine  — every fixed wood-to-wood joint is a real tab/slot
 *     pair with `kerf = 0`, `clearance = 0` and full `JointRecord` telemetry.
 *   • 5-piece drawers     — bottom + two full-height side walls + back + front
 *     face, sized from the bay opening and the isolated MOVING clearances
 *     (1.0 mm / side, 1.5 mm top, 1.5 mm rear stop), with `drawerId`,
 *     `slideDirection`, `maxSlideDistance` metadata for the interactive 3D view.
 *   • SvgExportEngine     — wood on LAYER_CUT_MDF (#FF0000), gold mirror acrylic
 *     overlays on LAYER_CUT_ACRYLIC (#00AA00), quote artwork on LAYER_ENGRAVE.
 *   • 3D grounding        — the closed assembly rests exactly at `minY = 0`.
 *
 * World model: +X width, +Y up, +Z depth/front. The assembly is centred on
 * X = 0 / Z = 0 and sits between Y = 0 (bottom face) and Y = H (top face).
 *
 * Two flagship presets:
 *   1. `double_door_photo` — twin French doors + upper display stage + full-width
 *      bottom drawer + top hinged lid.
 *   2. `side_drawers_single_door` — one wide door + a 1–4 drawer side tower with
 *      an open snack pocket + right display stage + bottom drawer + top lid.
 */

import type {
  Contour2D,
  JoineryConfig,
  JointRecord,
  Part2D,
  Point2D,
} from '../types';
import {
  attachJointRecords,
  buildWorldMatingPair,
  resolveJoineryConfig,
} from '../joinery-engine';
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
  DRAWER_BOTTOM_RISE_MM,
  buildFivePieceDrawer,
  resolveDrawerSlideClearances,
  type DrawerSlideClearances,
} from '../drawer-box';
import { buildGlyphContours, heartPoints } from './collage-frame';

/* ────────────────────────────────────────────────────────────────────────── */
/*  Public options                                                            */
/* ────────────────────────────────────────────────────────────────────────── */

export type GiftBoxPreset = 'double_door_photo' | 'side_drawers_single_door';
export type GiftBoxDoorMode = 'double' | 'single_right' | 'single_left' | 'none';
export type GiftBoxLayoutMode = 'open_stage' | 'side_drawer_tower';
export type GiftBoxDrawerMotif = 'double_heart' | 'single_heart' | 'finger_notch' | 'plain';
export type GiftBoxLidPlaqueShape = 'heart' | 'scalloped_circle' | 'rounded_rect' | 'none';

export interface GiftBoxOptions {
  preset?: GiftBoxPreset;
  width?: number;
  depth?: number;
  height?: number;
  lowerDrawerHeight?: number;
  thickness?: number;
  /** Door configuration (defaults follow the preset). */
  doorMode?: GiftBoxDoorMode;
  /** Inner photo-frame bezel guidelines on both doors. */
  includePhotoRetainers?: boolean;
  /** Upper layout: open display stage or a side drawer tower. */
  layoutMode?: GiftBoxLayoutMode;
  /** Side tower width as a fraction of the inner width (0.32–0.55). */
  sideColumnRatio?: number;
  /** Number of stacked mini drawers in the side tower (1–4). */
  sideDrawerCount?: number;
  /** Mini-drawer front motif. */
  drawerMotif?: GiftBoxDrawerMotif;
  /** Gold acrylic inner-lid plaque shape. */
  lidPlaqueShape?: GiftBoxLidPlaqueShape;
  /** Quote engraved on the inner-lid plaque. */
  lidQuote?: string;
  /** Quote engraved on the bottom-drawer plaque. */
  drawerQuote?: string;
  /** Moon-lamp display stand on the upper deck. */
  includeMoonStand?: boolean;
  /** Per-side drawer running clearance (0.5–2.5 mm, default 1.0). */
  drawerSideClearance?: number;
  /** SmartJoineryEngine config (authoritative when supplied). */
  joinery?: Partial<JoineryConfig>;
}

export const GIFT_BOX_DEFAULTS: Required<
  Omit<GiftBoxOptions, 'joinery'>
> = {
  preset: 'double_door_photo',
  width: 280,
  depth: 260,
  height: 300,
  lowerDrawerHeight: 75,
  thickness: 2.6,
  doorMode: 'double',
  includePhotoRetainers: true,
  layoutMode: 'open_stage',
  sideColumnRatio: 0.44,
  sideDrawerCount: 3,
  drawerMotif: 'double_heart',
  lidPlaqueShape: 'heart',
  lidQuote: 'HAPPINESS',
  drawerQuote: 'GIFT & JOY',
  includeMoonStand: true,
  drawerSideClearance: 1.0,
};

export const GIFT_BOX_PRESETS: Record<
  GiftBoxPreset,
  { width: number; depth: number; height: number; lowerDrawerHeight: number; doorMode: GiftBoxDoorMode; layoutMode: GiftBoxLayoutMode }
> = {
  double_door_photo: {
    width: 280,
    depth: 260,
    height: 300,
    lowerDrawerHeight: 75,
    doorMode: 'double',
    layoutMode: 'open_stage',
  },
  side_drawers_single_door: {
    width: 300,
    depth: 260,
    height: 320,
    lowerDrawerHeight: 75,
    doorMode: 'single_right',
    layoutMode: 'side_drawer_tower',
  },
};

/* ────────────────────────────────────────────────────────────────────────── */
/*  Small geometry helpers                                                    */
/* ────────────────────────────────────────────────────────────────────────── */

const ROOT = 1;
const OVERCUT = 1;
const ACRYLIC_T = 2.0;

const clamp = (v: number, lo: number, hi: number) =>
  Number.isFinite(v) ? Math.max(lo, Math.min(hi, v)) : lo;

function rect(x: number, y: number, w: number, h: number): Point2D[] {
  return [
    [x, y],
    [x + w, y],
    [x + w, y + h],
    [x, y + h],
  ];
}

function holePolygonPts(id: string, points: Point2D[]): Contour2D {
  return { id, points, isHole: true, closed: true, layer: 'cut' };
}

/** Clockwise rectangular hole. */
function holeRect(id: string, x: number, y: number, w: number, h: number): Contour2D {
  return holePolygonPts(id, rect(x, y, w, h).reverse());
}

/** Clockwise circular hole. */
function holeCircle(id: string, cx: number, cy: number, d: number, segments = 28): Contour2D {
  return holePolygonPts(id, circlePoints(cx, cy, d / 2, segments).slice().reverse());
}

function areaOf(points: Point2D[]): number {
  let a = 0;
  for (let i = 0; i < points.length; i++) {
    const p = points[i];
    const q = points[(i + 1) % points.length];
    a += p[0] * q[1] - q[0] * p[1];
  }
  return a / 2;
}

/** Force a ring to clockwise (holes are CW in the studio contract). */
function cwRing(points: Point2D[]): Point2D[] {
  return areaOf(points) > 0 ? points.slice().reverse() : points.slice();
}

function engraveContour(id: string, points: Point2D[]): Contour2D {
  return { id, points, isHole: false, closed: true, layer: 'engrave' };
}

function pointInPolygon(p: Point2D, poly: Point2D[]): boolean {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, yi] = poly[i];
    const [xj, yj] = poly[j];
    if ((yi > p[1]) !== (yj > p[1]) && p[0] < ((xj - xi) * (p[1] - yi)) / (yj - yi) + xi) {
      inside = !inside;
    }
  }
  return inside;
}

function rectFullyInside(poly: Point2D[], r: Point2D[]): boolean {
  return r.every((corner) => pointInPolygon(corner, poly));
}

function scaleContours(
  contours: { points: Point2D[]; isHole?: boolean }[],
  targetW: number,
  targetH: number,
  cx: number,
  cy: number
): Contour2D[] {
  if (contours.length === 0) return [];
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const contour of contours) {
    for (const [x, y] of contour.points) {
      if (x < minX) minX = x;
      if (y < minY) minY = y;
      if (x > maxX) maxX = x;
      if (y > maxY) maxY = y;
    }
  }
  const w = Math.max(1e-6, maxX - minX);
  const h = Math.max(1e-6, maxY - minY);
  const k = Math.min(targetW / w, targetH / h);
  const out: Contour2D[] = [];
  contours.forEach((contour, index) => {
    if (contour.points.length < 3) return;
    out.push({
      id: `quote-${index}`,
      points: contour.points.map(
        ([x, y]) => [cx + (x - (minX + maxX) / 2) * k, cy + (y - (minY + maxY) / 2) * k] as Point2D
      ),
      isHole: Boolean(contour.isHole),
      closed: true,
      layer: 'engrave',
    });
  });
  return out;
}

/** Vector quote artwork (engrave layer) fitted inside a w × h box. */
function quoteContours(text: string | undefined, w: number, h: number, cx: number, cy: number): Contour2D[] {
  const value = (text ?? '').trim();
  if (!value) return [];
  try {
    const contours = buildGlyphContours(value, Math.max(6, h * 0.5), 0, false);
    return scaleContours(contours, w * 0.82, h * 0.7, cx, cy);
  } catch {
    return [];
  }
}

/* ────────────────────────────────────────────────────────────────────────── */
/*  Panel drafts (designed in flat plane coordinates, then placed in world)   */
/* ────────────────────────────────────────────────────────────────────────── */

type PanelPlane = 'xy' | 'yz' | 'xz';

interface PanelDraft {
  id: string;
  name: string;
  nameAr: string;
  thickness: number;
  material?: 'mdf' | 'acrylic';
  extrudeDepth?: number;
  plane: PanelPlane;
  /** XY: world Z of the slab centre; YZ: world X of the slab centre; XZ: world Y of the slab centre. */
  planeAt: number;
  outer: Point2D[];
  holes: Contour2D[];
  engraves: Point2D[][];
  /** +1 / -1 outward normal sign for YZ (X) and XY (Z). */
  normalSign: 1 | -1;
}

function designToWorld(draft: PanelDraft, p: Point2D): [number, number, number] {
  if (draft.plane === 'xy') return [p[0], p[1], draft.planeAt];
  if (draft.plane === 'yz') return [draft.planeAt, p[1], p[0]];
  return [p[0], draft.planeAt, -p[1]];
}

function worldToDesign(draft: PanelDraft, w: [number, number, number]): Point2D {
  if (draft.plane === 'xy') return [w[0], w[1]];
  if (draft.plane === 'yz') return [w[2], w[1]];
  return [w[0], -w[2]];
}

function finalizePanel(draft: PanelDraft): Part2D {
  const b = boundsOf(draft.outer);
  const cx = (b.minX + b.maxX) / 2;
  const cy = (b.minY + b.maxY) / 2;
  const holes: Contour2D[] = [
    ...draft.holes,
    ...draft.engraves.map((points, index) =>
      engraveContour(`${draft.id}-engrave-${index}`, points)
    ),
  ];
  let position: [number, number, number];
  let rotation: [number, number, number];
  let normal: [number, number, number];
  if (draft.plane === 'xy') {
    position = [cx, cy, draft.planeAt];
    rotation = [0, 0, 0];
    normal = [0, 0, draft.normalSign];
  } else if (draft.plane === 'yz') {
    position = [draft.planeAt, cy, cx];
    rotation = [0, -Math.PI / 2, 0];
    normal = [draft.normalSign, 0, 0];
  } else {
    position = [cx, draft.planeAt, -cy];
    rotation = [-Math.PI / 2, 0, 0];
    normal = [0, draft.normalSign, 0];
  }
  const part = makePart(
    draft.id,
    draft.name,
    draft.nameAr,
    draft.thickness,
    [draft.outer],
    holes,
    { position, rotation, normal },
    draft.extrudeDepth
  );
  if (draft.material) part.material = draft.material;
  return part;
}

/**
 * Male tab: exactly one material thickness through the host (flush at the far
 * face) plus a ROOT overlap into the male panel body. The overlap direction is
 * inferred from the panel's own bounds centre, so a tab never protrudes past
 * the host's outer face (and never below the grounded Y = 0 plane).
 */
function addTab(draft: PanelDraft, world: [number, number, number], width: number, axis: 'x' | 'y', t: number): void {
  const c = worldToDesign(draft, world);
  const b = boundsOf(draft.outer);
  const widthAxis = axis === 'x' ? 0 : 1;
  const depthAxis = 1 - widthAxis;
  const centreDepth = depthAxis === 0 ? (b.minX + b.maxX) / 2 : (b.minY + b.maxY) / 2;
  const sign = Math.sign(centreDepth - c[depthAxis]) || 1;
  const w = width + 2 * ROOT;
  let d0 = c[depthAxis] - t / 2;
  let d1 = c[depthAxis] + t / 2;
  if (sign > 0) d1 += ROOT;
  else d0 -= ROOT;
  const r =
    widthAxis === 0
      ? rect(c[0] - w / 2, d0, w, d1 - d0)
      : rect(d0, c[1] - w / 2, d1 - d0, w);
  draft.outer = unionRects([draft.outer, r]);
}

/** Female slot: interior mortise when fully inside, edge notch otherwise. */
function addSlot(draft: PanelDraft, world: [number, number, number], width: number, axis: 'x' | 'y', t: number): void {
  const c = worldToDesign(draft, world);
  const r =
    axis === 'x'
      ? rect(c[0] - width / 2, c[1] - t / 2, width, t)
      : rect(c[0] - t / 2, c[1] - width / 2, t, width);
  if (rectFullyInside(draft.outer, r)) {
    draft.holes.push({
      id: `${draft.id}-slot-${draft.holes.length}`,
      points: r.slice().reverse(),
      isHole: true,
      closed: true,
      layer: 'cut',
    });
  } else {
    draft.outer = subtractRects(draft.outer, [r]);
  }
}

/* ────────────────────────────────────────────────────────────────────────── */
/*  Joint plan                                                                */
/* ────────────────────────────────────────────────────────────────────────── */

type JointTypeName = 'finger' | 'mortise' | 'half_lap';

interface JointPlan {
  id: string;
  maleId: string;
  femaleId: string;
  world: [number, number, number];
  width: number;
  maleAxis: 'x' | 'y';
  femaleAxis: 'x' | 'y';
  type?: JointTypeName;
  /** Skip record depth == t exemption (half-lap is H/2 deep). */
  halfLap?: boolean;
}

/* ────────────────────────────────────────────────────────────────────────── */
/*  Main generator                                                            */
/* ────────────────────────────────────────────────────────────────────────── */

export function giftBoxGenerator(
  options: GiftBoxOptions = {},
  joineryConfig?: Partial<JoineryConfig> | null
): Part2D[] {
  const preset = options.preset ?? 'double_door_photo';
  const presetDef = GIFT_BOX_PRESETS[preset] ?? GIFT_BOX_PRESETS.double_door_photo;
  const W = clamp(options.width ?? presetDef.width, 140, 600);
  const D = clamp(options.depth ?? presetDef.depth, 120, 500);
  const H = clamp(options.height ?? presetDef.height, 140, 600);
  const t = clamp(options.thickness ?? GIFT_BOX_DEFAULTS.thickness, 2, 6);
  const lowerDrawerH = clamp(options.lowerDrawerHeight ?? presetDef.lowerDrawerHeight, 40, H * 0.55);
  const doorMode: GiftBoxDoorMode = options.doorMode ?? presetDef.doorMode;
  const layoutMode: GiftBoxLayoutMode = options.layoutMode ?? presetDef.layoutMode;
  const sideDrawerCount = clamp(Math.round(options.sideDrawerCount ?? 3), 1, 4);
  const sideColumnRatio = clamp(options.sideColumnRatio ?? 0.44, 0.32, 0.55);
  const motif = options.drawerMotif ?? 'double_heart';
  const lidQuote = options.lidQuote ?? GIFT_BOX_DEFAULTS.lidQuote;
  const drawerQuote = options.drawerQuote ?? GIFT_BOX_DEFAULTS.drawerQuote;
  const includeMoon = options.includeMoonStand ?? true;
  const includePhoto = options.includePhotoRetainers ?? true;

  // THE one engine contract for every fixed structural joint.
  const config = resolveJoineryConfig({
    joinery: options.joinery ?? joineryConfig ?? undefined,
    thickness: t,
    clearance: 0,
  });
  const sideClearance = clamp(
    options.drawerSideClearance ?? 1.0,
    0.5,
    2.5
  );
  const clearances: DrawerSlideClearances = resolveDrawerSlideClearances({
    side: sideClearance,
  });
  const tabW = clamp(config.tabWidth, 6, 20);

  const innerW = W - 2 * t;
  const innerD = D - 2 * t;
  const xInnerL = -W / 2 + t;
  const xInnerR = W / 2 - t;
  const zBackInner = -D / 2 + t;
  const zFrontOuter = D / 2;
  const zFrontInner = D / 2 - t;
  const baseY1 = t;
  const deckY0 = lowerDrawerH;
  const deckY1 = lowerDrawerH + t;
  const upperY0 = deckY1;
  const railH = 18;
  const railY0 = H - t;
  const railY1 = H;
  const railZ0 = zFrontOuter - railH;
  const upperY1 = railY0;
  const upperInnerH = upperY1 - upperY0;
  if (upperInnerH <= 4 * t) {
    throw new Error('GiftBox: the upper stage is too short at this height.');
  }

  const parts: Part2D[] = [];
  const drafts = new Map<string, PanelDraft>();
  const jointPlans: JointPlan[] = [];
  const records: JointRecord[] = [];

  const addDraft = (draft: PanelDraft) => {
    drafts.set(draft.id, draft);
    return draft;
  };

  const planJoint = (plan: JointPlan) => {
    const male = drafts.get(plan.maleId);
    const female = drafts.get(plan.femaleId);
    if (!male || !female) return;
    try { addTab(male, plan.world, plan.width, plan.maleAxis, t); }
    catch (err) { console.error('TABFAIL', plan.id, plan.maleId, (err as Error).message); throw err; }
    addSlot(female, plan.world, plan.width, plan.femaleAxis, t);
    jointPlans.push(plan);
  };

  /* ── 1. Cabinet shell ──────────────────────────────────────────────────── */

  const base = addDraft({
    id: 'gift-base',
    name: 'Cabinet Base Plate',
    nameAr: 'قاعدة البوكس',
    thickness: t,
    plane: 'xz',
    planeAt: t / 2,
    outer: rect(-W / 2, -D / 2, W, D),
    holes: [],
    engraves: [],
    normalSign: 1,
  });
  // Base holes for the lid latch + door bottom pivot holes are cut later.

  const sideLeft = addDraft({
    id: 'gift-side-left',
    name: 'Left Outer Wall',
    nameAr: 'الجدار الخارجي الأيسر',
    thickness: t,
    plane: 'yz',
    planeAt: -W / 2 + t / 2,
    outer: rect(-D / 2, baseY1, D, H - baseY1),
    holes: [],
    engraves: [],
    normalSign: -1,
  });
  const sideRight = addDraft({
    id: 'gift-side-right',
    name: 'Right Outer Wall',
    nameAr: 'الجدار الخارجي الأيمن',
    thickness: t,
    plane: 'yz',
    planeAt: W / 2 - t / 2,
    outer: rect(-D / 2, baseY1, D, H - baseY1),
    holes: [],
    engraves: [],
    normalSign: 1,
  });
  const back = addDraft({
    id: 'gift-back',
    name: 'Back Wall',
    nameAr: 'الجدار الخلفي',
    thickness: t,
    plane: 'xy',
    planeAt: zBackInner - t / 2,
    outer: rect(xInnerL, baseY1, innerW, H - baseY1),
    holes: [],
    engraves: [],
    normalSign: -1,
  });
  const deck = addDraft({
    id: 'gift-deck',
    name: 'Middle Horizontal Deck',
    nameAr: 'لوح الفصل الأوسط',
    thickness: t,
    plane: 'xz',
    planeAt: deckY0 + t / 2,
    outer: rect(xInnerL, -zFrontOuter, innerW, zFrontOuter - zBackInner),
    holes: [],
    engraves: [],
    normalSign: 1,
  });
  const topRail = addDraft({
    id: 'gift-top-rail',
    name: 'Upper Front Top Rail',
    nameAr: 'العارضة العلوية الأمامية',
    thickness: t,
    plane: 'xz',
    planeAt: railY0 + t / 2,
    outer: rect(xInnerL, -zFrontOuter, innerW, railH),
    holes: [],
    engraves: [],
    normalSign: 1,
  });

  // Base ↔ side walls.
  planJoint({
    id: 'gj-base-left', maleId: sideLeft.id, femaleId: base.id,
    world: [-W / 2 + t / 2, t / 2, -D / 2 + 28], width: tabW,
    maleAxis: 'x', femaleAxis: 'y',
  });
  planJoint({
    id: 'gj-base-right', maleId: sideRight.id, femaleId: base.id,
    world: [W / 2 - t / 2, t / 2, -D / 2 + 28], width: tabW,
    maleAxis: 'x', femaleAxis: 'y',
  });
  // Base ↔ back wall.
  planJoint({
    id: 'gj-base-back', maleId: back.id, femaleId: base.id,
    world: [0, t / 2, zBackInner - t / 2], width: tabW,
    maleAxis: 'x', femaleAxis: 'x',
  });
  // Back ↔ side walls.
  planJoint({
    id: 'gj-back-left', maleId: back.id, femaleId: sideLeft.id,
    world: [sideLeft.planeAt, (baseY1 + H) / 2, zBackInner - t / 2],
    width: tabW, maleAxis: 'y', femaleAxis: 'y',
  });
  planJoint({
    id: 'gj-back-right', maleId: back.id, femaleId: sideRight.id,
    world: [sideRight.planeAt, (baseY1 + H) / 2, zBackInner - t / 2],
    width: tabW, maleAxis: 'y', femaleAxis: 'y',
  });
  // Deck ↔ side walls.
  for (const [side, sign] of [[sideLeft, -1], [sideRight, 1]] as const) {
    planJoint({
      id: `gj-deck-${sign > 0 ? 'right' : 'left'}`,
      maleId: deck.id, femaleId: side.id,
      world: [side.planeAt, deckY0 + t / 2, 0], width: tabW,
      maleAxis: 'y', femaleAxis: 'x',
    });
  }
  // Deck ↔ back wall.
  planJoint({
    id: 'gj-deck-back', maleId: deck.id, femaleId: back.id,
    world: [0, deckY0 + t / 2, zBackInner - t / 2], width: tabW,
    maleAxis: 'x', femaleAxis: 'x',
  });
  // Top rail ↔ side walls.
  for (const [side, sign] of [[sideLeft, -1], [sideRight, 1]] as const) {
    planJoint({
      id: `gj-rail-${sign > 0 ? 'right' : 'left'}`,
      maleId: topRail.id, femaleId: side.id,
      world: [side.planeAt, railY0 + t / 2, railZ0 + railH / 2], width: tabW,
      maleAxis: 'y', femaleAxis: 'x',
    });
  }

  /* ── 2. Vertical divider + side drawer tower (preset 2) ────────────────── */

  let dividerX: number | null = null;
  let columnClearW = 0;
  let sideTower = false;
  if (layoutMode === 'side_drawer_tower') {
    sideTower = true;
    const columnW = clamp(innerW * sideColumnRatio, 80, innerW - 90);
    dividerX = xInnerL + columnW;
    const divider = addDraft({
      id: 'gift-divider',
      name: 'Vertical Divider Wall',
      nameAr: 'القاطع الرأسي',
      thickness: t,
      plane: 'yz',
      planeAt: dividerX,
      outer: rect(zBackInner, upperY0, D - 2 * t, upperInnerH),
      holes: [],
      engraves: [],
      normalSign: 1,
    });
    // Divider ↔ deck (bottom), ↔ rail (top), ↔ back (rear).
    planJoint({
      id: 'gj-div-deck', maleId: divider.id, femaleId: deck.id,
      world: [dividerX, deckY0 + t / 2, (zBackInner + zFrontInner) / 2],
      width: tabW, maleAxis: 'x', femaleAxis: 'y',
    });
    planJoint({
      id: 'gj-div-rail', maleId: divider.id, femaleId: topRail.id,
      world: [dividerX, railY0 + t / 2, railZ0 + railH / 2],
      width: tabW, maleAxis: 'x', femaleAxis: 'y',
    });
    planJoint({
      id: 'gj-div-back', maleId: divider.id, femaleId: back.id,
      world: [dividerX, (upperY0 + upperY1) / 2, zBackInner - t / 2],
      width: tabW, maleAxis: 'y', femaleAxis: 'y',
    });
    columnClearW = dividerX - t / 2 - xInnerL;
  }

  /* ── 3. Top hinged lid (+ hinge lugs) ──────────────────────────────────── */

  const lidW = innerW - 0.6;
  const lidD = (zFrontOuter - railH) - zBackInner - 0.6;
  const lidZ0 = zBackInner + 0.3;
  const lidZ1 = lidZ0 + lidD;
  const hingeZ = lidZ0 + 6;
  const lidY = H - t / 2 - 3;
  const hingeY = lidY;
  const hingeX = W / 2 - t / 2;
  const lid = addDraft({
    id: 'gift-lid',
    name: 'Top Hinged Lid',
    nameAr: 'الغطاء العلوي المفصلي',
    thickness: t,
    plane: 'xz',
    planeAt: lidY,
    outer: rect(-lidW / 2, -lidZ1, lidW, lidD),
    holes: [],
    engraves: [],
    normalSign: 1,
  });
  // Rear hinge lugs: rounded tongues that pass through the side-wall holes.
  {
    const lugLen = t / 2 + 0.3;
    const lugW = t;
    const lidEdge = -lidW / 2 + ROOT;
    const lugTip = -lidW / 2 - lugLen + lugW / 2;
    const leftLug: Point2D[] = [
      [lidEdge, -hingeZ - lugW / 2],
      [lugTip, -hingeZ - lugW / 2],
      ...arcPoints(lugTip, -hingeZ, lugW / 2, 270, 90, 12),
      [lugTip, -hingeZ + lugW / 2],
      [lidEdge, -hingeZ + lugW / 2],
    ];
    const rightLug = leftLug.map(([x, y]) => [-x, y] as Point2D);
    // Union sequentially: the two lugs are disjoint from each other.
    // Canonical CCW windings: Clipper's NonZero union would otherwise cancel
    // the overlap between an opposite-wound lug and the lid body.
    lid.outer = unionRects([
      lid.outer,
      canonicalOuter(cleanPolygon(leftLug)),
      canonicalOuter(cleanPolygon(rightLug)),
    ]);
  }
  // Lid latch slot on the front edge (a small open notch).
  lid.outer = subtractRects(lid.outer, [rect(-11, -lidZ1 - OVERCUT, 22, 8 + OVERCUT)]);
  // Side-wall circular pivot holes (d = t + 0.6).
  for (const side of [sideLeft, sideRight]) {
    side.holes.push(holeCircle(`${side.id}-hinge`, hingeZ, hingeY, t + 1.2));
  }
  // Two barrel hinge pins (cylinders extruded along X).
  const pinLen = t + 2;
  for (const [sideSign, side] of [[-1, sideLeft], [1, sideRight]] as const) {
    const pinX = sideSign * (lidW / 2 + pinLen / 2);
    const pin = makePart(
      `gift-hinge-pin-${sideSign < 0 ? 'left' : 'right'}`,
      'Hinge Barrel Pin',
      'مسمار المفصلة',
      t,
      [circlePoints(0, 0, t / 2, 20)],
      [],
      {
        position: [pinX, hingeY, hingeZ],
        rotation: [0, -Math.PI / 2, 0],
        normal: [sideSign, 0, 0],
      },
      pinLen
    );
    pin.meta = { source: 'gift-box' };
    parts.push(pin);
    void side;
  }

  /* ── 4. Doors ──────────────────────────────────────────────────────────── */

  const doorY0 = upperY0 + 0.5;
  const doorY1 = upperY1 - 0.5;
  const doorH = Math.max(3 * t, doorY1 - doorY0);
  const doorZ = D / 2 - 1.6;
  const doorPivotR = (t + 1.2) / 2; // circular pivot hole radius (flat-pin clearance)
  const doorPinLen = t / 2 + 1.5;
  const doors: { id: 'door-left' | 'door-right'; sideSign: -1 | 1; width: number; draft?: PanelDraft }[] = [];

  const makeDoor = (
    id: 'door-left' | 'door-right',
    hingeSign: -1 | 1,
    width: number
  ): PanelDraft => {
    const hingeXPos = hingeSign < 0 ? -innerW / 2 + t / 2 : innerW / 2 - t / 2;
    // Door body spans from the hinge edge inward.
    const bodyX0 = hingeSign < 0 ? hingeXPos - t / 2 : hingeXPos - width + t / 2;
    const bodyX1 = bodyX0 + width;
    const outer = rect(bodyX0, doorY0, width, doorH);
    // Rounded pivot pins (d = t) protruding above and below.
    const pinR = t / 2;
    const pinW = t;
    const topTipY = doorY1 + doorPinLen - pinR;
    const topPin: Point2D[] = [
      [hingeXPos - pinW / 2, doorY1 - 1],
      [hingeXPos - pinW / 2, topTipY],
      ...arcPoints(hingeXPos, topTipY, pinR, 180, 0, 12),
      [hingeXPos + pinW / 2, doorY1 - 1],
    ];
    const bottomTipY = doorY0 - doorPinLen + pinR;
    const bottomPin: Point2D[] = [
      [hingeXPos - pinW / 2, doorY0 + 1],
      [hingeXPos - pinW / 2, bottomTipY],
      ...arcPoints(hingeXPos, bottomTipY, pinR, 180, 360, 12),
      [hingeXPos + pinW / 2, doorY0 + 1],
    ];
    const draft = addDraft({
      id: `gift-${id}`,
      name: id === 'door-left' ? 'Left French Door' : 'Right French Door',
      nameAr: id === 'door-left' ? 'الباب الفرنسي الأيسر' : 'الباب الفرنسي الأيمن',
      thickness: t,
      plane: 'xy',
      planeAt: doorZ,
      outer: unionRects([
        outer,
        canonicalOuter(cleanPolygon(topPin)),
        canonicalOuter(cleanPolygon(bottomPin)),
      ]),
      holes: [],
      engraves: [],
      normalSign: 1,
    });
    // Inner photo-frame bezel guideline (engrave, never a through cut).
    if (includePhoto) {
      const inset = Math.min(14, width * 0.16, doorH * 0.14);
      draft.engraves.push(
        rect(bodyX0 + inset, doorY0 + inset, width - 2 * inset, doorH - 2 * inset)
      );
    }
    // Pivot holes in the deck (bottom) and top rail (top).
    const pivotZWorld = doorZ;
    const holeX = worldToDesign(deck, [hingeXPos, deckY0 + t / 2, pivotZWorld])[0];
    const holeY = worldToDesign(deck, [hingeXPos, deckY0 + t / 2, pivotZWorld])[1];
    deck.holes.push(holeCircle(`${draft.id}-deck-pivot`, holeX, holeY, doorPivotR * 2, 22));
    const railLocal = worldToDesign(topRail, [hingeXPos, railY0 + t / 2, pivotZWorld]);
    topRail.holes.push(
      holeCircle(`${draft.id}-rail-pivot`, railLocal[0], railLocal[1], doorPivotR * 2, 22)
    );
    return draft;
  };

  if (doorMode === 'double' || doorMode === 'none' || doorMode === 'single_left' || doorMode === 'single_right') {
    if (doorMode === 'double') {
      const doorW = innerW / 2 - 1.5;
      const left = makeDoor('door-left', -1, doorW);
      const right = makeDoor('door-right', 1, doorW);
      doors.push({ id: 'door-left', sideSign: -1, width: doorW, draft: left });
      doors.push({ id: 'door-right', sideSign: 1, width: doorW, draft: right });
    } else if (doorMode === 'single_right') {
      const doorW = innerW - 2;
      doors.push({ id: 'door-right', sideSign: 1, width: doorW, draft: makeDoor('door-right', 1, doorW) });
    } else if (doorMode === 'single_left') {
      const doorW = innerW - 2;
      doors.push({ id: 'door-left', sideSign: -1, width: doorW, draft: makeDoor('door-left', -1, doorW) });
    }
  }

  /* ── 5. Side drawer tower internals ────────────────────────────────────── */

  interface SideDrawerSlot {
    index: number;
    y0: number;
    bayH: number;
  }
  const sideDrawerSlots: SideDrawerSlot[] = [];
  let pocketY0 = 0;
  if (sideTower && dividerX !== null) {
    const divider = drafts.get('gift-divider')!;
    const pocketH = clamp(upperInnerH * 0.25, 40, 70);
    const bayH = Math.max(3 * t + 2, (upperInnerH - pocketH - sideDrawerCount * t) / sideDrawerCount);
    for (let k = 0; k < sideDrawerCount; k++) {
      const y0 = upperY0 + k * (bayH + t);
      sideDrawerSlots.push({ index: k, y0, bayH });
      if (k > 0) {
        // Shelf beneath drawer k (between k-1 and k).
        const shelfY0 = y0 - t;
        const shelf = addDraft({
          id: `gift-side-shelf-${k}`,
          name: `Side Tower Shelf ${k}`,
          nameAr: `رف برج الأدراج ${k}`,
          thickness: t,
          plane: 'xz',
          planeAt: shelfY0 + t / 2,
          outer: rect(xInnerL, -zFrontInner, columnClearW, zFrontInner - zBackInner),
          holes: [],
          engraves: [],
          normalSign: 1,
        });
        planJoint({
          id: `gj-shelf-${k}-left`, maleId: shelf.id, femaleId: sideLeft.id,
          world: [sideLeft.planeAt, shelfY0 + t / 2, 0], width: tabW,
          maleAxis: 'y', femaleAxis: 'x',
        });
        planJoint({
          id: `gj-shelf-${k}-div`, maleId: shelf.id, femaleId: divider.id,
          world: [dividerX, shelfY0 + t / 2, 0], width: tabW,
          maleAxis: 'y', femaleAxis: 'x',
        });
      }
    }
    // Pocket shelf above the top mini drawer.
    const pocketShelfY0 = upperY0 + sideDrawerCount * (bayH + t) - t;
    const pocketShelf = addDraft({
      id: 'gift-pocket-shelf',
      name: 'Snack Pocket Shelf',
      nameAr: 'رف جيب الحلوى',
      thickness: t,
      plane: 'xz',
      planeAt: pocketShelfY0 + t / 2,
      outer: rect(xInnerL, -zFrontInner, columnClearW, zFrontInner - zBackInner),
      holes: [],
      engraves: [],
      normalSign: 1,
    });
    planJoint({
      id: 'gj-pocket-left', maleId: pocketShelf.id, femaleId: sideLeft.id,
      world: [sideLeft.planeAt, pocketShelfY0 + t / 2, 0], width: tabW,
      maleAxis: 'y', femaleAxis: 'x',
    });
    planJoint({
      id: 'gj-pocket-div', maleId: pocketShelf.id, femaleId: divider.id,
      world: [dividerX, pocketShelfY0 + t / 2, 0], width: tabW,
      maleAxis: 'y', femaleAxis: 'x',
    });
    pocketY0 = pocketShelfY0 + t;
    void pocketY0;
  }

  /* ── 6. Finalize the drafted structural panels ─────────────────────────── */

  for (const draft of drafts.values()) {
    parts.push(finalizePanel(draft));
  }

  /* ── 7. Joint telemetry from the ONE engine contract ───────────────────── */

  const partById = new Map(parts.map((p) => [p.id, p]));
  for (const plan of jointPlans) {
    const malePart = partById.get(plan.maleId);
    const femalePart = partById.get(plan.femaleId);
    if (!malePart || !femalePart) continue;
    const pair = buildWorldMatingPair({
      id: plan.id,
      type: plan.type ?? 'finger',
      malePart,
      femalePart,
      config,
      worldMatingPoint: plan.world,
      nominalWidth: plan.width,
      maleDepth: t,
      femaleDepth: plan.halfLap ? Math.max(t, 10) : t,
      maleAxis: plan.maleAxis,
      femaleAxis: plan.femaleAxis,
    });
    records.push(pair.record);
  }

  /* ── 8. Bottom sliding drawer (5-piece box) ────────────────────────────── */

  const bottomBayH = Math.max(3 * t + 2, deckY0 - baseY1);
  const bottomBayD = zFrontOuter - zBackInner;
  const bottomDrawerId = 'gift-drawer-bottom';
  const bottomEnvelope = {
    outerW: innerW - 2 * clearances.side,
    outerH: bottomBayH - clearances.top,
    outerD: bottomBayD - clearances.rear,
  };
  const bottomDrawer = (() => { try { return buildFivePieceDrawer({
    drawerId: bottomDrawerId,
    idPrefix: bottomDrawerId,
    thickness: t,
    tabWidth: clamp(tabW, 6, Math.min(bottomEnvelope.outerW, bottomEnvelope.outerH) / 4),
    outerW: bottomEnvelope.outerW,
    outerH: bottomEnvelope.outerH,
    outerD: bottomEnvelope.outerD,
    centerX: 0,
    faceZ: zFrontOuter,
    bottomY: baseY1 + DRAWER_BOTTOM_RISE_MM,
    slideSign: 1,
    bayInnerW: innerW,
    bayInnerH: bottomBayH,
    bayInnerD: bottomBayD,
    clearances,
    handle: 'finger_notch',
    joinery: config,
    source: 'gift-box',
  }); } catch (err) { console.error('BOTTOMDRAWER FAIL', (err as Error).message); throw err; } })();
  parts.push(...bottomDrawer.parts);
  records.push(...bottomDrawer.records);

  /* ── 9. Side mini sliding drawers (5-piece boxes) ──────────────────────── */

  if (sideTower && dividerX !== null) {
    const miniFaceZ = zFrontInner - 0.5;
    const miniBayD = miniFaceZ - zBackInner;
    const miniBayW = columnClearW;
    const miniCenterX = xInnerL + columnClearW / 2;
    for (const slot of sideDrawerSlots) {
      const outerH = Math.max(3 * t, slot.bayH - clearances.top);
      const outerW = miniBayW - 2 * clearances.side;
      const drawerId = `gift-drawer-side-${slot.index + 1}`;
      const mini = (() => { try { return buildFivePieceDrawer({
        drawerId,
        idPrefix: drawerId,
        thickness: t,
        tabWidth: clamp(tabW, 6, Math.min(outerW, outerH) / 4),
        outerW,
        outerH,
        outerD: Math.max(3 * t, miniBayD - clearances.rear),
        centerX: miniCenterX,
        faceZ: miniFaceZ,
        bottomY: slot.y0 + DRAWER_BOTTOM_RISE_MM,
        slideSign: 1,
        bayInnerW: miniBayW,
        bayInnerH: slot.bayH,
        bayInnerD: miniBayD,
        clearances,
        handle: 'finger_notch',
        joinery: config,
        source: 'gift-box',
      }); } catch (err) { console.error('MINIDRAWER FAIL', drawerId, (err as Error).message); throw err; } })();
      parts.push(...mini.parts);
      records.push(...mini.records);
      // Apply the selected front motif as engraved/cut decorations on the face.
      applyDrawerMotif(parts, `${drawerId}-front`, motif, t);
    }
  }

  /* ── 10. Moon-lamp display stand (2 interlocking MDF panels) ───────────── */

  if (includeMoon) {
    const standH = clamp(upperInnerH * 0.42, 55, 110);
    const standSpan = clamp(innerW * 0.34, 55, 130);
    const standCx = sideTower && dividerX !== null
      ? (dividerX + xInnerR) / 2
      : 0;
    const standZ = 0;
    const standY0 = upperY0;
    const slotD = standH / 2;
    // Panel A — XY plane (faces front).
    const panelAOuter = rect(standCx - standSpan / 2, standY0, standSpan, standH);
    const panelA = addDraft({
      id: 'gift-moon-stand-a',
      name: 'Moon Lamp Stand A',
      nameAr: 'قاعدة الأباجورة القمر A',
      thickness: t,
      plane: 'xy',
      planeAt: standZ,
      outer: panelAOuter,
      holes: [],
      engraves: [],
      normalSign: 1,
    });
    panelA.outer = subtractRects(panelA.outer, [
      rect(standCx - t / 2, standY0 + standH - slotD - OVERCUT, t, slotD + OVERCUT),
    ]);
    // Panel B — YZ plane (crosses A at 90°).
    const panelB = addDraft({
      id: 'gift-moon-stand-b',
      name: 'Moon Lamp Stand B',
      nameAr: 'قاعدة الأباجورة القمر B',
      thickness: t,
      plane: 'yz',
      planeAt: standCx,
      outer: rect(standZ - standSpan / 2, standY0, standSpan, standH),
      holes: [],
      engraves: [],
      normalSign: 1,
    });
    panelB.outer = subtractRects(panelB.outer, [
      rect(standZ - t / 2, standY0 - OVERCUT, t, slotD + OVERCUT),
    ]);
    // Register the half-lap interface.
    jointPlans.push({
      id: 'gj-moon-stand',
      maleId: 'gift-moon-stand-a',
      femaleId: 'gift-moon-stand-b',
      world: [standCx, standY0 + slotD, standZ],
      width: t,
      maleAxis: 'x',
      femaleAxis: 'y',
      type: 'half_lap',
      halfLap: true,
    });
    void panelB;
  }

  finalizeMoonStand(parts, drafts, jointPlans, partById, config, t, records);

  /* ── 11. Gold Mirror Acrylic overlay layer + quote engraving ───────────── */

  buildAcrylicOverlays({
    parts,
    W,
    D,
    H,
    t,
    innerW,
    lidZ0,
    lidZ1,
    hingeY,
    hingeZ,
    lidCenterX: sideTower && dividerX !== null ? (dividerX + xInnerR) / 2 : 0,
    lidStageWidth: sideTower && dividerX !== null ? xInnerR - dividerX : innerW,
    bottomBayH,
    bottomBayD,
    clearances,
    doorZ: zFrontInner + t / 2,
    doorY0,
    doorH,
    doors,
    bottomDrawerId,
    bottomEnvelope,
    zFrontOuter,
    lidQuote,
    drawerQuote,
    lidPlaqueShape: options.lidPlaqueShape ?? 'heart',
    includePhoto,
  });

  /* ── 12. Lid / door hinge metadata ─────────────────────────────────────── */

  for (const part of parts) {
    if (part.id.startsWith('gift-lid') || part.id.startsWith('gift-lid-plaque')) {
      part.meta = {
        ...(part.meta ?? {}),
        hingeGroupId: 'top-lid',
        hingePivotWorld: [0, hingeY, hingeZ],
        hingeAxis: [1, 0, 0],
        maxOpenAngleDeg: 95,
        hingeDirection: -1,
        source: 'gift-box',
      };
    }
    for (const door of doors) {
      const groupId = door.id;
      if (part.id === `gift-${groupId}` || part.id.startsWith(`gift-${groupId}-plaque`)) {
        const maxAngle = doorMode === 'double' ? 105 : 110;
        part.meta = {
          ...(part.meta ?? {}),
          hingeGroupId: groupId,
          hingePivotWorld: [
            door.sideSign < 0 ? -innerW / 2 + t / 2 : innerW / 2 - t / 2,
            (doorY0 + doorY0 + doorH) / 2,
            doorZ,
          ],
          hingeAxis: [0, 1, 0],
          maxOpenAngleDeg: maxAngle,
          hingeDirection: door.sideSign,
          source: 'gift-box',
        };
      }
    }
  }

  attachJointRecords(parts, records);
  return parts;
}

/* ────────────────────────────────────────────────────────────────────────── */
/*  Drawer face motif                                                         */
/* ────────────────────────────────────────────────────────────────────────── */

function applyDrawerMotif(parts: Part2D[], frontId: string, motif: GiftBoxDrawerMotif, t: number): void {
  if (motif === 'plain' || motif === 'finger_notch') return;
  const front = parts.find((p) => p.id === frontId);
  if (!front) return;
  const b = front.bounds;
  const cx = (b.minX + b.maxX) / 2;
  const cy = (b.minY + b.maxY) / 2;
  const h = b.height * 0.42;
  const w = Math.min(b.width * 0.34, h * 1.15);
  const hearts: Point2D[][] = [];
  if (motif === 'single_heart') {
    hearts.push(heartPoints(cx, cy, w, h, 64));
  } else {
    hearts.push(heartPoints(cx - w * 0.44, cy + h * 0.08, w * 0.72, h * 0.8, 56));
    hearts.push(heartPoints(cx + w * 0.44, cy + h * 0.08, w * 0.72, h * 0.8, 56));
  }
  for (const [index, heart] of hearts.entries()) {
    front.contours.push({
      id: `${frontId}-heart-${index}`,
      points: cwRing(heart),
      isHole: true,
      closed: true,
      layer: 'cut',
    });
  }
  void t;
}

/* ────────────────────────────────────────────────────────────────────────── */
/*  Moon stand finalisation helper                                            */
/* ────────────────────────────────────────────────────────────────────────── */

function finalizeMoonStand(
  parts: Part2D[],
  drafts: Map<string, PanelDraft>,
  jointPlans: JointPlan[],
  partById: Map<string, Part2D>,
  config: JoineryConfig,
  t: number,
  records: JointRecord[]
): void {
  for (const id of ['gift-moon-stand-a', 'gift-moon-stand-b']) {
    const draft = drafts.get(id);
    if (!draft) continue;
    drafts.delete(id); // finalized here instead of the structural loop
    const part = finalizePanel(draft);
    parts.push(part);
    partById.set(part.id, part);
  }
  const plan = jointPlans.find((p) => p.id === 'gj-moon-stand');
  if (!plan) return;
  const male = partById.get(plan.maleId);
  const female = partById.get(plan.femaleId);
  if (!male || !female) return;
  const width = Math.max(t, plan.width);
  records.push(
    buildWorldMatingPair({
      id: plan.id,
      type: 'half_lap',
      malePart: male,
      femalePart: female,
      config,
      worldMatingPoint: plan.world,
      nominalWidth: width,
      maleDepth: Math.max(t, 10),
      femaleDepth: Math.max(t, 10),
      maleAxis: plan.maleAxis,
      femaleAxis: plan.femaleAxis,
    }).record
  );
}

/* ────────────────────────────────────────────────────────────────────────── */
/*  Gold mirror acrylic overlays + quote artwork                              */
/* ────────────────────────────────────────────────────────────────────────── */

function overlayPart(
  id: string,
  name: string,
  nameAr: string,
  outline: Point2D[],
  holes: Contour2D[],
  engravings: Contour2D[],
  assembly: Part2D['assemblyTransform'],
  extrudeDepth = ACRYLIC_T
): Part2D {
  const part = makePart(id, name, nameAr, ACRYLIC_T, [outline], holes, assembly, extrudeDepth);
  part.material = 'acrylic';
  part.contours.push(...engravings);
  part.bounds = boundsOf(part.contours.flatMap((c) => c.points));
  return part;
}

function buildAcrylicOverlays(args: {
  parts: Part2D[];
  W: number;
  D: number;
  H: number;
  t: number;
  innerW: number;
  lidZ0: number;
  lidZ1: number;
  hingeY: number;
  hingeZ: number;
  lidCenterX: number;
  lidStageWidth: number;
  bottomBayH: number;
  bottomBayD: number;
  clearances: DrawerSlideClearances;
  doorZ: number;
  doorY0: number;
  doorH: number;
  doors: { id: string; sideSign: -1 | 1; width: number }[];
  bottomDrawerId: string;
  bottomEnvelope: { outerW: number; outerH: number; outerD: number };
  zFrontOuter: number;
  lidQuote: string;
  drawerQuote: string;
  lidPlaqueShape: GiftBoxLidPlaqueShape;
  includePhoto: boolean;
}): void {
  const {
    parts, t, innerW, lidZ0, lidZ1, hingeY, hingeZ, doorZ, doorY0, doorH,
    doors, bottomDrawerId, bottomEnvelope, zFrontOuter, lidQuote, drawerQuote,
    lidPlaqueShape, lidCenterX, lidStageWidth, bottomBayH, bottomBayD, clearances,
  } = args;

  /* 1. Inner lid plaque — travels + rotates with the top lid. */
  if (lidPlaqueShape !== 'none') {
    const lidCx = lidCenterX;
    const lidCz = (lidZ0 + lidZ1) / 2;
    const plaqueW = Math.min(lidStageWidth * 0.6, (lidZ1 - lidZ0) * 0.7);
    const plaqueH = plaqueW * (lidPlaqueShape === 'heart' ? 0.86 : 0.92);
    const designCx = lidCx;
    const designCy = -lidCz;
    let outline: Point2D[];
    if (lidPlaqueShape === 'heart') {
      outline = heartPoints(designCx, designCy, plaqueW, plaqueH, 80);
    } else if (lidPlaqueShape === 'scalloped_circle') {
      const n = 96;
      const r = plaqueW / 2;
      outline = [];
      for (let i = 0; i < n; i++) {
        const a = (Math.PI * 2 * i) / n;
        const wobble = 1 + 0.055 * Math.cos(12 * a);
        outline.push([designCx + r * wobble * Math.cos(a), designCy + r * wobble * Math.sin(a)]);
      }
    } else {
      outline = roundedRectPoints(
        designCx - plaqueW / 2,
        designCy - plaqueH / 2,
        plaqueW,
        plaqueH,
        Math.min(16, plaqueH / 3),
        12
      );
    }
    const engravings = quoteContours(
      lidQuote,
      plaqueW * 0.9,
      plaqueH * 0.9,
      designCx,
      designCy
    );
    const plaque = overlayPart(
      'gift-lid-plaque',
      'Inner Lid Gold Plaque',
      'لوحة الغطاء الداخلي الذهبية',
      outline,
      [],
      engravings,
      {
        position: [designCx, hingeY - t / 2 - ACRYLIC_T / 2 - 0.2, -designCy],
        rotation: [-Math.PI / 2, 0, 0],
        normal: [0, -1, 0],
      }
    );
    plaque.meta = {
      hingeGroupId: 'top-lid',
      hingePivotWorld: [0, hingeY, hingeZ],
      hingeAxis: [1, 0, 0],
      maxOpenAngleDeg: 95,
      hingeDirection: -1,
      source: 'gift-box',
    };
    parts.push(plaque);
  }

  /* 2. Bottom drawer front plaque — slides with the bottom drawer. */
  {
    const plaqueW = Math.min(bottomEnvelope.outerW * 0.72, 190);
    const plaqueH = Math.min(bottomEnvelope.outerH * 0.62, 48);
    const cy = t + 0.5 + bottomEnvelope.outerH / 2;
    const outline = roundedRectPoints(-plaqueW / 2, cy - plaqueH / 2, plaqueW, plaqueH, 12, 12);
    // Corner heart accents.
    const holes: Contour2D[] = [];
    for (const sx of [-1, 1]) {
      const heart = heartPoints(sx * (plaqueW / 2 - 14), cy + plaqueH / 2 - 14, 14, 13, 40);
      holes.push({ id: `gift-drawer-plaque-heart-${sx}`, points: cwRing(heart), isHole: true, closed: true, layer: 'cut' });
    }
    const engravings = quoteContours(drawerQuote, plaqueW * 0.8, plaqueH * 0.7, 0, cy);
    const plaque = overlayPart(
      'gift-drawer-plaque',
      'Bottom Drawer Gold Plaque',
      'لوحة واجهة الدرج السفلي',
      outline,
      holes,
      engravings,
      {
        position: [0, cy, zFrontOuter + ACRYLIC_T / 2 + 0.2],
        rotation: [0, 0, 0],
        normal: [0, 0, 1],
      }
    );
    plaque.meta = {
      drawerId: bottomDrawerId,
      drawerGroupId: bottomDrawerId,
      drawerRole: 'handle',
      slideAxis: [0, 0, 1],
      slideDirection: [0, 0, 1],
      maxSlideDistance: bottomEnvelope.outerD * 0.7,
      bayInnerW: innerW,
      bayInnerH: bottomBayH,
      bayInnerD: bottomBayD,
      drawerOuterW: bottomEnvelope.outerW,
      drawerOuterH: bottomEnvelope.outerH,
      drawerOuterD: bottomEnvelope.outerD,
      sideSlideClearance: clearances.side,
      topSlideClearance: clearances.top,
      rearStopClearance: clearances.rear,
      source: 'gift-box',
    };
    parts.push(plaque);
  }

  /* 3. Door plaques + acrylic clasp tabs — swing with their door. */
  for (const door of doors) {
    const groupId = door.id;
    const hingeSign = door.sideSign;
    const plaqueW = Math.min(door.width * 0.52, 70, doorH * 0.42);
    const cy = doorY0 + doorH * 0.5;
    const heart = heartPoints(0, cy, plaqueW, plaqueW * 0.92, 64);
    // Centre of this specific door panel.
    const doorCentreX = hingeSign < 0
      ? -innerW / 2 + door.width / 2
      : innerW / 2 - door.width / 2;
    const shifted = heart.map(([x, y]) => [x + doorCentreX, y] as Point2D);
    const engravings = quoteContours('LOVE', plaqueW * 0.6, plaqueW * 0.5, doorCentreX, cy);
    const plaque = overlayPart(
      `gift-${groupId}-plaque`,
      'Door Gold Heart Plaque',
      'لوحة قلب ذهبية للباب',
      shifted,
      [],
      engravings,
      {
        position: [doorCentreX, cy, doorZ + ACRYLIC_T / 2 + 0.2],
        rotation: [0, 0, 0],
        normal: [0, 0, 1],
      }
    );
    plaque.meta = {
      hingeGroupId: groupId,
      hingePivotWorld: [
        hingeSign < 0 ? -innerW / 2 + t / 2 : innerW / 2 - t / 2,
        doorY0 + doorH / 2,
        doorZ,
      ],
      hingeAxis: [0, 1, 0],
      maxOpenAngleDeg: 105,
      hingeDirection: hingeSign,
      source: 'gift-box',
    };
    parts.push(plaque);

    // Clasp tab on the free (meeting) edge.
    const singleDoor = doors.length === 1;
    const claspX = singleDoor
      ? hingeSign > 0 ? -innerW / 2 + 9 : innerW / 2 - 9
      : hingeSign < 0 ? -8.5 : 8.5;
    const clasp = overlayPart(
      `gift-${groupId}-clasp`,
      'Magnetic Clasp Tab',
      'لسان القفل المغناطيسي',
      roundedRectPoints(-7, doorY0 + doorH * 0.5 - 9, 14, 18, 4, 8),
      [],
      [],
      {
        position: [claspX, doorY0 + doorH * 0.5, doorZ + ACRYLIC_T / 2 + 1.4],
        rotation: [0, 0, 0],
        normal: [0, 0, 1],
      }
    );
    clasp.meta = plaque.meta;
    parts.push(clasp);
  }

  /* 4. Lid latch tab (static acrylic keeper on the top rail). */
  {
    const keeper = overlayPart(
      'gift-rail-latch',
      'Lid Latch Keeper',
      'مثبت قفل الغطاء',
      roundedRectPoints(-12, args.H - t - 14, 24, 14, 4, 8),
      [],
      [],
      {
        position: [0, args.H - t - 7, zFrontOuter + ACRYLIC_T / 2 + 0.2],
        rotation: [0, 0, 0],
        normal: [0, 0, 1],
      }
    );
    keeper.meta = { source: 'gift-box' };
    parts.push(keeper);
  }

  void args.includePhoto;
  void t;
}
