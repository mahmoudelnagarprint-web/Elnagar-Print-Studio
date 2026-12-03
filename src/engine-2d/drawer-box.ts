/**
 * Five-Piece Sliding Drawer Box — the ONE authoritative drawer builder.
 *
 * Every drawer in the studio is a complete, rigid, laser-cut 5-panel wooden
 * box:
 *
 *   1. bottom        (horizontal plate between the side walls)
 *   2. side-left     (full functional-height wall)
 *   3. side-right    (full functional-height wall)
 *   4. back          (between the side walls)
 *   5. front         (full width/height face + ergonomic finger pull)
 *
 * All six fixed wood-to-wood interfaces are real protruding tabs entering
 * exactly matching slots (`SmartJoineryEngine`, kerf = 0, clearance = 0,
 * |tabWidth − slotWidth| = 0.000 mm):
 *
 *   bottom ↔ side-left / side-right      bottom side tabs → side bottom slots
 *   bottom ↔ front / back                bottom edge tabs → front/back slots
 *   side-left / side-right ↔ front       side front tabs → front side slots
 *   back ↔ side-left / side-right        back side tabs → side rear notches
 *
 * The outer envelope is sized STRICTLY by the caller from the receiving bay's
 * clear inner opening and the isolated MOVING clearances (never wood joints):
 *
 *   outerW = bayInnerW − 2 · sideSlideClearance   (default 1.0 mm / side)
 *   outerH = bayInnerH − topSlideClearance        (default 1.5 mm)
 *   outerD = bayInnerD − rearStopClearance        (default 1.5 mm)
 *
 * A drawer bottom sits `bottomRise` (default 0.5 mm) above the bay floor so the
 * total vertical clearance never closes up. Each panel carries `meta` with the
 * drawer id, panel role, unit slide direction and travel distance, so the 3D
 * viewer can group and animate the box as one rigid sliding mechanism.
 */

import type { Contour2D, JoineryConfig, JointRecord, Part2D, Point2D } from './types';
import { attachJointRecords, buildWorldMatingPair } from './joinery-engine';
import {
  boundsOf,
  makePart,
  subtractPolys,
  unionRects,
} from './variant-kit';

/* ── Public constants ─────────────────────────────────────────────────────── */

/** Isolated MOVING clearances (mm). Never folded into any wood joint. */
export const DRAWER_DEFAULT_SIDE_CLEARANCE_MM = 1.0;
export const DRAWER_MIN_SIDE_CLEARANCE_MM = 0.5;
export const DRAWER_MAX_SIDE_CLEARANCE_MM = 2.5;
export const DRAWER_TOP_CLEARANCE_MM = 1.5;
export const DRAWER_REAR_CLEARANCE_MM = 1.5;
/** The bottom face floats this far above the bay floor (mm). */
export const DRAWER_BOTTOM_RISE_MM = 0.5;
/** 100 % open travel as a fraction of the drawer outer depth. */
export const DRAWER_SLIDE_RATIO = 0.7;
/** Boolean root overlap so tabs weld into their host panel (trimmed at edge). */
const TAB_ROOT = 1;
/** Boolean overcut for open edge notches (trimmed at the boundary). */
const NOTCH_OVERCUT = 1;

export interface DrawerSlideClearances {
  side: number;
  top: number;
  rear: number;
}

export function resolveDrawerSlideClearances(
  overrides?: Partial<DrawerSlideClearances> | null
): DrawerSlideClearances {
  const clamp = (v: number, lo: number, hi: number) =>
    Number.isFinite(v) ? Math.max(lo, Math.min(hi, v)) : lo;
  return {
    side: clamp(
      overrides?.side ?? DRAWER_DEFAULT_SIDE_CLEARANCE_MM,
      DRAWER_MIN_SIDE_CLEARANCE_MM,
      DRAWER_MAX_SIDE_CLEARANCE_MM
    ),
    top: clamp(overrides?.top ?? DRAWER_TOP_CLEARANCE_MM, 0.5, 4),
    rear: clamp(overrides?.rear ?? DRAWER_REAR_CLEARANCE_MM, 0.5, 4),
  };
}

/** Outer envelope derived strictly from the bay opening + moving clearances. */
export function drawerEnvelopeFromBay(
  bay: { innerW: number; innerH: number; innerD: number },
  clearances: DrawerSlideClearances
): { outerW: number; outerH: number; outerD: number } {
  return {
    outerW: bay.innerW - 2 * clearances.side,
    outerH: bay.innerH - clearances.top,
    outerD: bay.innerD - clearances.rear,
  };
}

/* ── Builder ──────────────────────────────────────────────────────────────── */

export type DrawerPanelKey = 'bottom' | 'side-left' | 'side-right' | 'back' | 'front';

export interface FivePieceDrawerSpec {
  /** Shared id of every panel of this drawer. */
  drawerId: string;
  /** Part id prefix (defaults to drawerId). */
  idPrefix?: string;
  /** Explicit part-id overrides (needed for legacy part names). */
  partIds?: Partial<Record<DrawerPanelKey, string>>;
  thickness: number;
  /** Structural tab width used by every internal joint (mm). */
  tabWidth: number;
  /** Outer envelope, already derived from the bay + moving clearances (mm). */
  outerW: number;
  outerH: number;
  outerD: number;
  /** World X of the drawer centre. */
  centerX: number;
  /** World Z of the drawer's outer face plane (the bay opening plane). */
  faceZ: number;
  /** World Y of the drawer's bottom outer face. */
  bottomY: number;
  /** +1 = slides toward +Z (front opening), −1 = toward −Z (back opening). */
  slideSign: 1 | -1;
  /** The receiving bay's clear inner opening (mm). */
  bayInnerW: number;
  bayInnerH: number;
  bayInnerD: number;
  clearances: DrawerSlideClearances;
  /** Face handle: a semicircular finger pull cut from the top edge. */
  handle?: 'finger_notch' | 'none';
  /** Engine config → real world-space JointRecords are emitted. */
  joinery?: JoineryConfig | null;
  /** Producer tag written to meta.source. */
  source?: string;
}

export interface FivePieceDrawer {
  parts: Part2D[];
  records: JointRecord[];
}

function rectHolePts(cx: number, cy: number, w: number, h: number): Point2D[] {
  // Clockwise hole ring.
  return [
    [cx + w / 2, cy - h / 2],
    [cx + w / 2, cy + h / 2],
    [cx - w / 2, cy + h / 2],
    [cx - w / 2, cy - h / 2],
  ];
}

function notchRect(cx: number, y0: number, w: number, h: number): Point2D[] {
  return [
    [cx - w / 2, y0],
    [cx + w / 2, y0],
    [cx + w / 2, y0 + h],
    [cx - w / 2, y0 + h],
  ];
}

/** Axis-aligned rectangle ring (CCW) with an explicit Point2D type. */
function rect(x: number, y: number, w: number, h: number): Point2D[] {
  return [
    [x, y],
    [x + w, y],
    [x + w, y + h],
    [x, y + h],
  ];
}

/**
 * Build the complete five-piece drawer box in the exact closed (seated)
 * position. All joints are fixed 1:1 (kerf = 0, clearance = 0); only the outer
 * envelope uses the isolated moving clearances supplied by the caller.
 */
export function buildFivePieceDrawer(spec: FivePieceDrawerSpec): FivePieceDrawer {
  const {
    drawerId,
    thickness: t,
    tabWidth: tabW,
    outerW: W,
    outerH: H,
    outerD: D,
    centerX: cx,
    faceZ,
    bottomY,
    slideSign,
    joinery,
    source,
  } = spec;
  const prefix = spec.idPrefix ?? drawerId;
  const ids: Record<DrawerPanelKey, string> = {
    bottom: spec.partIds?.bottom ?? `${prefix}-bottom`,
    front: spec.partIds?.front ?? `${prefix}-front`,
    back: spec.partIds?.back ?? `${prefix}-back`,
    'side-left': spec.partIds?.['side-left'] ?? `${prefix}-side-left`,
    'side-right': spec.partIds?.['side-right'] ?? `${prefix}-side-right`,
  };

  const c = spec.clearances;
  const maxSlideDistance = Math.max(0.1, D * DRAWER_SLIDE_RATIO);
  const slideDirection: [number, number, number] = [0, 0, slideSign];
  const tableWidth = Math.max(4, Math.min(tabW, W / 4));
  const halfW = W / 2;
  const halfD = D / 2;
  const xL = cx - halfW;
  const xR = cx + halfW;

  const metaBase = {
    drawerId,
    drawerGroupId: drawerId,
    slideAxis: slideDirection,
    slideDirection,
    maxSlideDistance,
    bayInnerW: spec.bayInnerW,
    bayInnerH: spec.bayInnerH,
    bayInnerD: spec.bayInnerD,
    drawerOuterW: W,
    drawerOuterH: H,
    drawerOuterD: D,
    sideSlideClearance: c.side,
    topSlideClearance: c.top,
    rearStopClearance: c.rear,
    source,
  };

  const parts: Part2D[] = [];

  /* ── 1. Bottom plate (between the side walls and front/back panels) ─────── */
  {
    // Local frame: x = world X, y = depth-from-face d.
    const body = rect(xL + t, t, W - 2 * t, D - 2 * t);
    const tabs: Point2D[][] = [
      // Left/right side tabs (enter the side walls' bottom slots).
      rect(xL, halfD - tableWidth / 2, t + TAB_ROOT, tableWidth),
      rect(xR - t - TAB_ROOT, halfD - tableWidth / 2, t + TAB_ROOT, tableWidth),
      // Front/back edge tabs (enter the front/back panels' bottom slots).
      notchRect(cx, 0, tableWidth, t + TAB_ROOT),
      notchRect(cx, D - t - TAB_ROOT, tableWidth, t + TAB_ROOT),
    ];
    const outline = unionRects([body, ...tabs]);
    const b = boundsOf(outline);
    parts.push(
      makePart(
        ids.bottom,
        'Drawer Bottom',
        'قاعدة الدرج',
        t,
        [outline],
        [],
        {
          position: [b.minX + b.width / 2, bottomY + t / 2, faceZ - slideSign * (b.minY + b.height / 2)],
          rotation: [-slideSign * (Math.PI / 2), 0, 0],
          normal: [0, -1, 0],
        }
      )
    );
    const last = parts[parts.length - 1];
    last.meta = { ...metaBase, drawerRole: 'bottom' };
  }

  /* ── 2. Left / right side walls (full functional height) ────────────────── */
  for (const side of ['side-left', 'side-right'] as const) {
    const planeX = side === 'side-left' ? xL + t / 2 : xR - t / 2;
    // Local frame: u = depth-from-face d, v = height above the drawer bottom.
    const body = rect(t, 0, D - t, H);
    // Front tab protrudes toward d = 0 and enters the front face side slot.
    const frontTab: Point2D[] = rect(0, H / 2 - tableWidth / 2, t + TAB_ROOT, tableWidth);
    const merged = unionRects([body, frontTab]);
    // Bottom slot: open notch in the bottom edge, centred on the bottom plate
    // mid-depth, receiving the bottom plate's side tab.
    const bottomSlot = notchRect(halfD, -NOTCH_OVERCUT, tableWidth, t + NOTCH_OVERCUT);
    // Rear notch: open at the rear edge (u = D), receiving the back panel's
    // side tab.
    const rearNotch: Point2D[] = rect(
      D - t - TAB_ROOT,
      H / 2 - tableWidth / 2,
      t + TAB_ROOT + NOTCH_OVERCUT,
      tableWidth
    );
    const outline = subtractPolys(merged, [bottomSlot, rearNotch]);
    const b = boundsOf(outline);
    const cu = b.minX + b.width / 2;
    const cv = b.minY + b.height / 2;
    parts.push(
      makePart(
        ids[side],
        side === 'side-left' ? 'Drawer Side (left)' : 'Drawer Side (right)',
        side === 'side-left' ? 'جانب الدرج الأيسر' : 'جانب الدرج الأيمن',
        t,
        [outline],
        [],
        {
          position: [planeX, bottomY + cv, faceZ - slideSign * cu],
          rotation: [0, slideSign * (Math.PI / 2), 0],
          normal: [side === 'side-left' ? -1 : 1, 0, 0],
        }
      )
    );
    const last = parts[parts.length - 1];
    last.meta = { ...metaBase, drawerRole: side };
  }

  /* ── 3. Back panel (between the side walls) ─────────────────────────────── */
  {
    // Local frame: x = world X, y = height above the drawer bottom.
    const body = rect(xL + t, 0, W - 2 * t, H);
    const sideTabs: Point2D[][] = [
      rect(xL, H / 2 - tableWidth / 2, t + TAB_ROOT, tableWidth),
      rect(xR - t - TAB_ROOT, H / 2 - tableWidth / 2, t + TAB_ROOT, tableWidth),
    ];
    const merged = unionRects([body, ...sideTabs]);
    const bottomSlot = notchRect(cx, -NOTCH_OVERCUT, tableWidth, t + NOTCH_OVERCUT);
    const outline = subtractPolys(merged, [bottomSlot]);
    const b = boundsOf(outline);
    parts.push(
      makePart(
        ids.back,
        'Drawer Back',
        'ظهر الدرج',
        t,
        [outline],
        [],
        {
          position: [b.minX + b.width / 2, bottomY + (b.minY + b.height / 2), faceZ - slideSign * (D - t / 2)],
          rotation: [0, 0, 0],
          normal: [0, 0, -slideSign],
        }
      )
    );
    const last = parts[parts.length - 1];
    last.meta = { ...metaBase, drawerRole: 'back' };
  }

  /* ── 4. Front face (full width/height + ergonomic finger pull) ──────────── */
  {
    // Local frame: x = world X, y = height above the drawer bottom.
    const body = rect(xL, 0, W, H);
    const cuts: Point2D[][] = [
      // Side-wall front tabs enter through side-edge slots.
      notchRect(xL + t / 2, H / 2 - tableWidth / 2, t + NOTCH_OVERCUT, tableWidth),
      notchRect(xR - t / 2, H / 2 - tableWidth / 2, t + NOTCH_OVERCUT, tableWidth),
      // Bottom plate front tab enters through a bottom-edge slot.
      notchRect(cx, -NOTCH_OVERCUT, tableWidth, t + NOTCH_OVERCUT),
    ];
    if ((spec.handle ?? 'finger_notch') === 'finger_notch') {
      // Semicircular finger pull cut from the top edge (r clamped to the face).
      const r = Math.max(6, Math.min(14, W * 0.14, H * 0.24));
      const notch: Point2D[] = [];
      const n = 24;
      for (let i = 0; i <= n; i++) {
        const a = Math.PI + (Math.PI * i) / n; // lower half circle
        notch.push([cx + r * Math.cos(a), H + r * Math.sin(a) * 0.6]);
      }
      cuts.push(notch);
    }
    const outline = subtractPolys(body, cuts);
    const b = boundsOf(outline);
    parts.push(
      makePart(
        ids.front,
        'Drawer Front',
        'واجهة الدرج',
        t,
        [outline],
        [],
        {
          position: [b.minX + b.width / 2, bottomY + (b.minY + b.height / 2), faceZ - slideSign * (t / 2)],
          rotation: [0, 0, 0],
          normal: [0, 0, slideSign],
        }
      )
    );
    const last = parts[parts.length - 1];
    last.meta = { ...metaBase, drawerRole: 'front' };
  }

  /* ── 5. World-space joint telemetry (fixed 1:1 wood joints only) ────────── */
  const records: JointRecord[] = [];
  if (joinery) {
    const byKey = new Map<DrawerPanelKey, Part2D>();
    byKey.set('bottom', parts.find((p) => p.id === ids.bottom)!);
    byKey.set('side-left', parts.find((p) => p.id === ids['side-left'])!);
    byKey.set('side-right', parts.find((p) => p.id === ids['side-right'])!);
    byKey.set('front', parts.find((p) => p.id === ids.front)!);
    byKey.set('back', parts.find((p) => p.id === ids.back)!);

    const z = (d: number) => faceZ - slideSign * d;
    const addPair = (
      id: string,
      male: DrawerPanelKey,
      female: DrawerPanelKey,
      world: [number, number, number],
      maleAxis: 'x' | 'y',
      femaleAxis: 'x' | 'y'
    ) => {
      const malePart = byKey.get(male);
      const femalePart = byKey.get(female);
      if (!malePart || !femalePart) return;
      records.push(
        buildWorldMatingPair({
          id,
          type: 'finger',
          malePart,
          femalePart,
          config: joinery,
          worldMatingPoint: world,
          nominalWidth: tableWidth,
          maleDepth: t,
          femaleDepth: t,
          maleAxis,
          femaleAxis,
        }).record
      );
    };

    const sideX = (side: 'side-left' | 'side-right') =>
      side === 'side-left' ? xL + t / 2 : xR - t / 2;

    addPair(
      `${drawerId}-j-bottom-left`,
      'bottom',
      'side-left',
      [sideX('side-left'), bottomY + t / 2, z(halfD)],
      'y',
      'x'
    );
    addPair(
      `${drawerId}-j-bottom-right`,
      'bottom',
      'side-right',
      [sideX('side-right'), bottomY + t / 2, z(halfD)],
      'y',
      'x'
    );
    addPair(
      `${drawerId}-j-bottom-front`,
      'bottom',
      'front',
      [cx, bottomY + t / 2, z(t / 2)],
      'x',
      'x'
    );
    addPair(
      `${drawerId}-j-bottom-back`,
      'bottom',
      'back',
      [cx, bottomY + t / 2, z(D - t / 2)],
      'x',
      'x'
    );
    addPair(
      `${drawerId}-j-left-front`,
      'side-left',
      'front',
      [sideX('side-left'), bottomY + H / 2, z(t / 2)],
      'y',
      'y'
    );
    addPair(
      `${drawerId}-j-right-front`,
      'side-right',
      'front',
      [sideX('side-right'), bottomY + H / 2, z(t / 2)],
      'y',
      'y'
    );
    addPair(
      `${drawerId}-j-left-back`,
      'back',
      'side-left',
      [sideX('side-left'), bottomY + H / 2, z(D - t / 2)],
      'y',
      'y'
    );
    addPair(
      `${drawerId}-j-right-back`,
      'back',
      'side-right',
      [sideX('side-right'), bottomY + H / 2, z(D - t / 2)],
      'y',
      'y'
    );

    attachJointRecords(parts, records);
  }

  return { parts, records };
}
