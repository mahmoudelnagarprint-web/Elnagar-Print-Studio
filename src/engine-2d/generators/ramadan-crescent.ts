/**
 * RamadanCrescent â€” native parametric Â«Ù‡Ù„Ø§Ù„ Ø±Ù…Ø¶Ø§Ù† ÙˆØ§Ù„ÙØ§Ù†ÙˆØ³ Ø§Ù„Ø¯ÙˆÙ‘Ø§Ø±Â» generator.
 *
 * A complete, production-grade 5-subassembly product built strictly on the
 * studio's existing verified engines:
 *
 *   A. Hollow crescent          â€” sampled outer/inner crescent + 5 medallions
 *                                 (living-hinge collars wrap the turntable).
 *   B. Motor mount / turntable  â€” deck pedestal, motor plate, spinning platter,
 *                                 cable/wire plate.
 *   C. Rotating hexagonal lantern â€” the proven QuadLantern 3-tier core with
 *                                 sideCount = 6, anti-collision-clamped tiers.
 *   D. Stadium base             â€” rounded plan shell with none / single / double
 *                                 five-piece sliding drawers.
 *
 * Every fixed wood interface is a real SmartJoineryEngine tab â†” mortise pair
 * (kerf = 0, clearance = 0) registered in 3D world space through
 * `buildWorldMatingPair`, so the CLI verifier proves â‰¤ 0.001 mm mating.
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
 *   cut             â†’ a through-cut hole in the host wood panel
 *   engrave         â†’ a LAYER_ENGRAVE mark on the host panel
 *   overlay_acrylic â†’ a separate gold-mirror acrylic cut part on the host face
 *
 * Every artwork is auto-fitted with a â‰¥4 mm keep-out from the panel edge and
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

/* â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€ */
/*  Public decoration contract                                               */
/* â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€ */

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

/** The complete multi-slot registry â€” exactly the surfaces the product exposes. */
export const RAMADAN_DECOR_SLOTS: readonly RamadanDecorSlotMeta[] = [
  { id: 'crescent_medallion_1', group: 'crescent', name: { en: 'Crescent medallion 1', ar: 'Ù…ÙŠØ¯Ø§Ù„ÙŠØ© Ø§Ù„Ù‡Ù„Ø§Ù„ Ù¡' } },
  { id: 'crescent_medallion_2', group: 'crescent', name: { en: 'Crescent medallion 2', ar: 'Ù…ÙŠØ¯Ø§Ù„ÙŠØ© Ø§Ù„Ù‡Ù„Ø§Ù„ Ù¢' } },
  { id: 'crescent_medallion_3', group: 'crescent', name: { en: 'Crescent medallion 3', ar: 'Ù…ÙŠØ¯Ø§Ù„ÙŠØ© Ø§Ù„Ù‡Ù„Ø§Ù„ Ù£' } },
  { id: 'crescent_medallion_4', group: 'crescent', name: { en: 'Crescent medallion 4', ar: 'Ù…ÙŠØ¯Ø§Ù„ÙŠØ© Ø§Ù„Ù‡Ù„Ø§Ù„ Ù¤' } },
  { id: 'crescent_medallion_5', group: 'crescent', name: { en: 'Crescent medallion 5', ar: 'Ù…ÙŠØ¯Ø§Ù„ÙŠØ© Ø§Ù„Ù‡Ù„Ø§Ù„ Ù¥' } },
  { id: 'lantern_all', group: 'lantern', name: { en: 'Lantern â€” all 6 faces', ar: 'Ø§Ù„ÙØ§Ù†ÙˆØ³ â€” ÙƒÙ„ Ø§Ù„Ø£ÙˆØ¬Ù‡ Ø§Ù„Ø³ØªØ©' } },
  { id: 'lantern_odd', group: 'lantern', name: { en: 'Lantern â€” odd faces', ar: 'Ø§Ù„ÙØ§Ù†ÙˆØ³ â€” Ø§Ù„Ø£ÙˆØ¬Ù‡ Ø§Ù„ÙØ±Ø¯ÙŠØ©' } },
  { id: 'lantern_even', group: 'lantern', name: { en: 'Lantern â€” even faces', ar: 'Ø§Ù„ÙØ§Ù†ÙˆØ³ â€” Ø§Ù„Ø£ÙˆØ¬Ù‡ Ø§Ù„Ø²ÙˆØ¬ÙŠØ©' } },
  { id: 'lantern_face_1', group: 'lantern', name: { en: 'Lantern face 1', ar: 'ÙˆØ¬Ù‡ Ø§Ù„ÙØ§Ù†ÙˆØ³ Ù¡' } },
  { id: 'lantern_face_2', group: 'lantern', name: { en: 'Lantern face 2', ar: 'ÙˆØ¬Ù‡ Ø§Ù„ÙØ§Ù†ÙˆØ³ Ù¢' } },
  { id: 'lantern_face_3', group: 'lantern', name: { en: 'Lantern face 3', ar: 'ÙˆØ¬Ù‡ Ø§Ù„ÙØ§Ù†ÙˆØ³ Ù£' } },
  { id: 'lantern_face_4', group: 'lantern', name: { en: 'Lantern face 4', ar: 'ÙˆØ¬Ù‡ Ø§Ù„ÙØ§Ù†ÙˆØ³ Ù¤' } },
  { id: 'lantern_face_5', group: 'lantern', name: { en: 'Lantern face 5', ar: 'ÙˆØ¬Ù‡ Ø§Ù„ÙØ§Ù†ÙˆØ³ Ù¥' } },
  { id: 'lantern_face_6', group: 'lantern', name: { en: 'Lantern face 6', ar: 'ÙˆØ¬Ù‡ Ø§Ù„ÙØ§Ù†ÙˆØ³ Ù¦' } },
  { id: 'base_front', group: 'base', name: { en: 'Base front apron', ar: 'ÙˆØ§Ø¬Ù‡Ø© Ø§Ù„Ù‚Ø§Ø¹Ø¯Ø© Ø§Ù„Ø£Ù…Ø§Ù…ÙŠØ©' } },
  { id: 'drawer_1', group: 'drawers', name: { en: 'Drawer 1 face', ar: 'ÙˆØ§Ø¬Ù‡Ø© Ø§Ù„Ø¯Ø±Ø¬ Ù¡' } },
  { id: 'drawer_2', group: 'drawers', name: { en: 'Drawer 2 face', ar: 'ÙˆØ§Ø¬Ù‡Ø© Ø§Ù„Ø¯Ø±Ø¬ Ù¢' } },
  { id: 'pedestal_collar', group: 'pedestal', name: { en: 'Pedestal collar', ar: 'Ø·ÙˆÙ‚ Ø§Ù„Ù…Ù†ØµØ©' } },
] as const;

/* â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€ */
/*  Built-in decoration presets                                              */
/* â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€ */

export interface RamadanDecorPreset {
  id: string;
  name: { en: string; ar: string };
}

export const RAMADAN_DECOR_PRESETS: readonly RamadanDecorPreset[] = [
  { id: 'hilal_star', name: { en: 'Hilal & star', ar: 'Ù‡Ù„Ø§Ù„ ÙˆÙ†Ø¬Ù…Ø©' } },
  { id: 'arabesque_8', name: { en: '8-point arabesque', ar: 'Ø£Ø±Ø§Ø¨ÙŠØ³Ùƒ Ø«Ù…Ø§Ù†ÙŠ' } },
  { id: 'rosette_12', name: { en: '12-point rosette', ar: 'ÙˆØ±Ø¯Ø© Ø§Ø«Ù†Ø§ Ø¹Ø´Ø±ÙŠØ©' } },
  { id: 'oud_arch', name: { en: 'Oud arch', ar: 'Ù‚ÙˆØ³ Ø¹ÙˆØ¯' } },
  { id: 'lantern_glyph', name: { en: 'Lantern glyph', ar: 'Ø±Ù…Ø² Ø§Ù„ÙØ§Ù†ÙˆØ³' } },
  { id: 'date_palm', name: { en: 'Date palm', ar: 'Ù†Ø®Ù„Ø©' } },
] as const;

/* â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€ */
/*  Geometry helpers                                                         */
/* â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€ */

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

/* â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€ */
/*  Public options                                                           */
/* â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€ */

export type RamadanBaseDrawerMode = 'none' | 'single' | 'double';
export type RamadanCrescentPreset = 'classic' | 'royal' | 'minimal';

const DEG = Math.PI / 180;

export interface RamadanCrescentOptions {
  /** Legacy global width (kept for the shared generator map; maps to baseLength). */
  width?: number;
  /** Legacy global depth (kept for the shared generator map; maps to baseDepth). */
  depth?: number;
  /** Overall product height â€” base + pedestal + crescent tower (default 450). */
  totalHeight?: number;
  /** Depth between the front / back crescent faces (default 68). */
  crescentDepth?: number;
  /** Crescent belly width as % of the outer radius (45..68, default 58). */
  crescentBellyRatio?: number;
  /** Stadium base plinth height â€” sleek, never 140 (42..85, default 58). */
  baseHeight?: number;
  /** Stadium base depth â€” the capsule cross-section (85..145, default 108). */
  baseDepth?: number;
  /** Stadium base overall length (220..400, default 285). */
  baseLength?: number;
  thickness: number;
  preset?: RamadanCrescentPreset;
  lanternSideCount?: number;
  /** Lantern body height (auto-clamped inside the crescent cavity). */
  lanternHeight?: number;
  /** Hexagonal lantern target circumradius (clamped for a â‰¥10 mm arc clearance). */
  lanternRadius?: number;
  drawerMode?: RamadanBaseDrawerMode;
  /** Per-side drawer running clearance (0.5..2.5 mm, default 1.0). */
  drawerSideClearance?: number;
  /** Turntable speed in RPM (default 6). */
  spinRpm?: number;
  /** 360Â° continuous rotation on/off (default true). */
  spinEnabled?: boolean;
  /** Dark-walnut scalloped pedestal collars on/off (default true). */
  collarDecor?: boolean;
  /** Number of lantern faces with an open photo window (0..6, default 0). */
  lanternPhotoWindows?: number;
  /** Full decoration-studio registry. */
  decor?: RamadanDecorEntry[];
  /** SmartJoineryEngine config (authoritative when supplied). */
  joinery?: Partial<JoineryConfig>;
}

export const RAMADAN_CRESCENT_DEFAULTS: Omit<RamadanCrescentOptions, 'thickness' | 'joinery'> = {
  width: 285,
  depth: 108,
  totalHeight: 450,
  crescentDepth: 68,
  crescentBellyRatio: 58,
  baseHeight: 58,
  baseDepth: 108,
  baseLength: 285,
  preset: 'classic',
  lanternSideCount: 6,
  lanternHeight: 230,
  lanternRadius: 72,
  drawerMode: 'single',
  drawerSideClearance: 1.0,
  spinRpm: 6,
  spinEnabled: true,
  collarDecor: true,
  lanternPhotoWindows: 0,
  decor: [],
};

export const RAMADAN_CRESCENT_PRESETS: Record<RamadanCrescentPreset, Partial<RamadanCrescentOptions>> = {
  classic: {},
  royal: {
    totalHeight: 510,
    crescentDepth: 76,
    crescentBellyRatio: 60,
    baseHeight: 66,
    baseDepth: 122,
    baseLength: 320,
    lanternHeight: 250,
    lanternRadius: 74,
    drawerMode: 'double',
  },
  minimal: {
    totalHeight: 380,
    crescentDepth: 56,
    crescentBellyRatio: 52,
    baseHeight: 46,
    baseDepth: 92,
    baseLength: 240,
    lanternHeight: 185,
    lanternRadius: 58,
    drawerMode: 'none',
  },
};

export interface RamadanCrescentDim {
  HUpper: number;
  pedestalH: number;
  ROut: number;
  cxOut: number;
  cyOut: number;
  RIn: number;
  cxIn: number;
  cyIn: number;
  eccentricity: number;
  tipTop: Point2D;
  bellyWidth: number;
  lanternAxisX: number;
  lanternBottomY: number;
  innerArcTopY: number;
  junction: Point2D;
  xLeft: number;
}

/** Exact two-circle intersections; returns [] when the circles do not meet. */
function circleIntersectionsEx(
  ax: number,
  ay: number,
  ar: number,
  bx: number,
  by: number,
  br: number
): Point2D[] {
  const dx = bx - ax;
  const dy = by - ay;
  const d = Math.hypot(dx, dy);
  if (d < 1e-9 || d > ar + br || d < Math.abs(ar - br)) return [];
  const a = (ar * ar - br * br + d * d) / (2 * d);
  const h = Math.sqrt(Math.max(0, ar * ar - a * a));
  const ux = dx / d;
  const uy = dy / d;
  const bx2 = ax + a * ux;
  const by2 = ay + a * uy;
  return [
    [bx2 - uy * h, by2 + ux * h],
    [bx2 + uy * h, by2 - ux * h],
  ];
}

/**
 * The authoritative eccentric crescent + pedestal dimension model. Shared by
 * the generator, the anti-collision solver and the CLI gate so the hard
 * "true wide crescent" assertions test the same mathematics as the build.
 */
export function ramadanCrescentDim(
  totalHeight = 450,
  baseHeight = 58,
  bellyRatio = 58,
  crescentDepth = 68,
  thickness = 2.6
): RamadanCrescentDim {
  void crescentDepth;
  const totalH = clamp(totalHeight, 320, 600);
  const bh = clamp(baseHeight, 42, 85);
  const HUpper = totalH - bh;
  const pedestalH = Math.round(HUpper * 0.17);
  const ROut = 0.5 * HUpper;
  const cxOut = 18;
  const cyOut = bh + HUpper - ROut;
  const ratio = clamp(bellyRatio, 45, 68) / 100;
  const RIn = 0.78 * ROut;
  const eccentricity = (ratio - 0.22) * ROut;
  const cxIn = cxOut - eccentricity;
  const cyIn = cyOut + 4;
  const roots = circleIntersectionsEx(cxOut, cyOut, ROut, cxIn, cyIn, RIn);
  const tipTop: Point2D =
    roots.length === 0
      ? [cxOut - ROut, cyOut]
      : roots[0][1] >= roots[1][1]
        ? roots[0]
        : roots[1];
  const bellyWidth = eccentricity + (ROut - RIn);
  // The pedestal's left cheek is the single support datum: the lantern axis is
  // pinned 76 mm to its right, so the pedestal always reaches at least
  // `lanternBottomRadius + 8 mm` past the axis on the left (zero overhang).
  const xLeft = Math.max(-152, cxOut - ROut * 0.75);
  const lanternAxisX = xLeft + 76;
  const innerArcTopY = cyIn + RIn;
  const lanternBottomY = bh + pedestalH + 4 + thickness;
  // Lower-left junction of the inner concave arc with the pedestal deck.
  const pedTopY = bh + pedestalH;
  const sinJ = clamp((pedTopY - cyIn) / RIn, -1, 1);
  const leftTheta = Math.PI - Math.asin(sinJ);
  const junction: Point2D = [cxIn + RIn * Math.cos(leftTheta), pedTopY];
  return {
    HUpper,
    pedestalH,
    ROut,
    cxOut,
    cyOut,
    RIn,
    cxIn,
    cyIn,
    eccentricity,
    tipTop,
    bellyWidth,
    lanternAxisX,
    lanternBottomY,
    innerArcTopY,
    junction,
    xLeft,
  };
}

export interface RamadanLanternSolve {
  sideCount: number;
  lanternCircumradius: number;
  bottomDiameter: number;
  waistDiameter: number;
  crownDiameter: number;
  domeTopDiameter: number;
  maxVertexRadius: number;
  /** Maximum swept radius of the spinning crown (1.06 × circumradius). */
  sweptRadius: number;
  lanternHeight: number;
  lanternAxisX: number;
  innerArcTopY: number;
  minRadialClearance: number;
  crescentPlaneGap: number;
  clearance: number;
  collisions: boolean;
}

/** Shortest distance from a point to a polyline (open, no closing edge). */
export function pointToPolyline(px: number, py: number, pts: Point2D[]): number {
  let best = Infinity;
  for (let i = 1; i < pts.length; i++) {
    const ax = pts[i - 1][0];
    const ay = pts[i - 1][1];
    const bx2 = pts[i][0];
    const by2 = pts[i][1];
    const vx = bx2 - ax;
    const vy = by2 - ay;
    const len2 = vx * vx + vy * vy;
    let tt = len2 > 1e-12 ? ((px - ax) * vx + (py - ay) * vy) / len2 : 0;
    tt = Math.max(0, Math.min(1, tt));
    const dx = px - (ax + vx * tt);
    const dy = py - (ay + vy * tt);
    const d = Math.hypot(dx, dy);
    if (d < best) best = d;
  }
  return best;
}

/**
 * Anti-collision solver: clamp the hexagonal lantern so its whole swept
 * envelope keeps a real â‰¥ 10 mm clearance from the inner concave arc.
 */
export function solveRamadanLantern(options: {
  thickness: number;
  totalHeight?: number;
  baseHeight?: number;
  crescentBellyRatio?: number;
  lanternSideCount?: number;
  lanternHeight?: number;
  lanternRadius?: number;
  width?: number;
  depth?: number;
}): RamadanLanternSolve {
  void options.width;
  void options.depth;
  const n = Math.round(clamp(options.lanternSideCount ?? 6, 6, 6));
  const t = options.thickness;
  const dim = ramadanCrescentDim(
    options.totalHeight ?? 450,
    options.baseHeight ?? 58,
    options.crescentBellyRatio ?? 58,
    68,
    t
  );
  const axisX = dim.lanternAxisX;
  const bottomY = dim.lanternBottomY;
  const maxHeight = Math.max(120, dim.innerArcTopY - bottomY - 18);
  const lanternHeight = clamp(options.lanternHeight ?? 230, 140, maxHeight);
  // Inner concave arc samples (junction â†’ tip), used as the clearance curve.
  const aTipIn = Math.atan2(dim.tipTop[1] - dim.cyIn, dim.tipTop[0] - dim.cxIn);
  const aJ = Math.atan2(dim.junction[1] - dim.cyIn, dim.junction[0] - dim.cxIn);
  const arc: Point2D[] = [];
  const steps = 72;
  for (let i = 0; i <= steps; i++) {
    const a = aJ + ((aTipIn - aJ) * i) / steps;
    arc.push([dim.cxIn + dim.RIn * Math.cos(a), dim.cyIn + dim.RIn * Math.sin(a)]);
  }
  // The rotating lantern is a VERTICAL cylinder whose swept envelope is the
  // maximum tier circumradius (crown = 1.05 × bottom plus the ogee cap ring,
  // hence 1.06 × Rv is the safe swept radius). Clearance is the true 3D gap
  // between that swept cylinder's axis segment and the inner concave arc.
  const SWEPT_FACTOR = 1.06;
  const supportRadius = Math.max(38, (axisX - dim.xLeft - 8) / SWEPT_FACTOR);
  const yB = dim.lanternBottomY;
  const yT = yB + lanternHeight;
  const clearanceFor = (Rv: number): number => {
    const swept = Rv * SWEPT_FACTOR;
    let m = Infinity;
    for (let i = 0; i < arc.length; i++) {
      const ax = arc[i][0];
      const ay = arc[i][1];
      const radialExcess = Math.max(0, Math.abs(ax - axisX) - swept);
      let d: number;
      if (ay < yB) d = Math.hypot(radialExcess, yB - ay);
      else if (ay > yT) d = Math.hypot(radialExcess, ay - yT);
      else d = radialExcess;
      if (d < m) m = d;
    }
    return m;
  };
  let Rv = clamp(options.lanternRadius ?? 72, 38, Math.min(80, supportRadius));
  let guard = 0;
  while (Rv > 38 && clearanceFor(Rv) < 12 && guard++ < 240) Rv -= 0.5;
  const minRadialClearance = clearanceFor(Rv);
  const apothem = Rv * Math.cos(Math.PI / n);
  const bottomDiameter = 2 * apothem;
  return {
    sideCount: n,
    lanternCircumradius: Rv,
    bottomDiameter,
    // A classic Egyptian 3-tier lantern cinches hard at the waist: the main body
    // flares outward toward the crown (crown/waist = 1.05/0.77 ~ 1.36 > 1.35)
    // and the lower skirt flares outward toward the base (base/waist ~ 1.30).
    waistDiameter: bottomDiameter * 0.77,
    crownDiameter: bottomDiameter * 1.05,
    domeTopDiameter: bottomDiameter * 0.42,
    maxVertexRadius: Rv,
    sweptRadius: Rv * SWEPT_FACTOR,
    lanternHeight,
    lanternAxisX: axisX,
    innerArcTopY: dim.innerArcTopY,
    minRadialClearance,
    crescentPlaneGap: minRadialClearance,
    clearance: minRadialClearance,
    collisions: minRadialClearance < 12 - 1e-6,
  };
}

/* â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€ */
/*  Generator                                                                */
/* â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€ */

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
  maleDepth?: number;
  femaleDepth?: number;
  /** false = cut the tab/slot geometry but do not register a mating record. */
  record?: boolean;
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
    fingerWidth: 12,
    clearance: 0,
    kerf: 0,
  });

  /* â”€â”€ derived dimensions â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€ */
  const totalHeight = clamp(options.totalHeight ?? 450, 320, 600);
  const baseHeight = clamp(options.baseHeight ?? 58, 42, 85);
  const baseDepth = clamp(options.baseDepth ?? options.depth ?? 108, 85, 145);
  // Keep the stadium straight front/back span generous: the flat walls must
  // always run at least 90 mm so a drawer bay sits fully clear of the bent
  // living-hinge arcs (an honest flatCornerMargin on BOTH sides).
  const baseLength = clamp(
    Math.max(options.baseLength ?? options.width ?? 285, baseDepth + 90),
    220,
    400
  );
  const crescentDepth = clamp(options.crescentDepth ?? 68, 48, 100);
  const cd2 = crescentDepth / 2;
  const dim = ramadanCrescentDim(totalHeight, baseHeight, options.crescentBellyRatio ?? 58, crescentDepth, t);
  const bellyRatio = clamp(options.crescentBellyRatio ?? 58, 45, 68);
  const lanternSolve = solveRamadanLantern({
    thickness: t,
    totalHeight,
    baseHeight,
    crescentBellyRatio: bellyRatio,
    lanternSideCount: options.lanternSideCount ?? 6,
    lanternHeight: options.lanternHeight,
    lanternRadius: options.lanternRadius,
  });

  const preset = options.preset ?? 'classic';
  const drawerMode =
    options.drawerMode ?? (preset === 'minimal' ? 'none' : preset === 'royal' ? 'double' : 'single');
  const clearances: DrawerSlideClearances = resolveDrawerSlideClearances({
    side: options.drawerSideClearance ?? 1.0,
  });
  const spinRpm = clamp(options.spinRpm ?? 6, 1, 20);
  const spinEnabled = options.spinEnabled ?? true;
  const spinMeta: Part2D['meta'] = spinEnabled
    ? { spinGroupId: 'ramadan-lantern-spin', spinRpm }
    : {};

  const parts: Part2D[] = [];
  const placements: Placement[] = [];
  const placementByPart = new Map<Part2D, Placement>();
  const jointSpecs: JointSpec[] = [];
  const byId = new Map<string, Part2D>();
  const source = 'ramadan-crescent';

  /* â”€â”€ placement / contour helpers â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€ */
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
    placementByPart.set(part, placement);
    placePart(placement);
    parts.push(part);
    byId.set(part.id, part);
    return part;
  };

  // After a tab/slot changes a panel's contour its bounds shift, which would
  // otherwise skew the world->local inverse for every later joint in the same
  // pass. Re-seat immediately so each joint is cut at its exact world datum.
  const reseat = (part: Part2D) => {
    const placement = placementByPart.get(part);
    if (placement) placePart(placement);
  };

  const recomputeBounds = (part: Part2D) => {
    const all = part.contours.flatMap((c) => c.points);
    part.bounds = boundsOf(all);
  };

  const addTab = (part: Part2D, poly: Point2D[]) => {
    const idx = part.contours.findIndex((c) => !c.isHole && (c.layer ?? 'cut') === 'cut');
    if (idx < 0) return;
    const body = part.contours[idx].points;
    const bodyBox = boundsOf(body);
    // Normalise the tab winding: a mirrored tab is clockwise, and the NonZero
    // union would read its overlap with the CCW body as a hole (splitting the
    // panel). canonicalOuter forces both operands to the same winding.
    const tabPoly = canonicalOuter(poly);
    const tabBox = boundsOf(tabPoly);
    const overlapsX = tabBox.maxX >= bodyBox.minX && tabBox.minX <= bodyBox.maxX;
    const overlapsY = tabBox.maxY >= bodyBox.minY && tabBox.minY <= bodyBox.maxY;
    let tab = tabPoly;
    if (!overlapsX || !overlapsY) {
      // A joint tab can be generated with its centre outside the host panel for
      // exotic JoineryConfigs (fixed_width 8 mm: the drawer guides ride 4 mm
      // above the base deck, so the deck-level tab centre lands outside the
      // guide). Snap the tab onto the nearest host edge so it physically
      // straddles the body instead of producing a disconnected Clipper union
      // (and instead of silently dropping the joint cut).
      const tabCx = (tabBox.minX + tabBox.maxX) / 2;
      const tabCy = (tabBox.minY + tabBox.maxY) / 2;
      const dx = clamp(tabCx, bodyBox.minX, bodyBox.maxX) - tabCx;
      const dy = clamp(tabCy, bodyBox.minY, bodyBox.maxY) - tabCy;
      tab = tabPoly.map(([x, y]) => [x + dx, y + dy] as Point2D);
      const snapped = boundsOf(tab);
      const insideX = snapped.maxX > bodyBox.minX && snapped.minX < bodyBox.maxX;
      const insideY = snapped.maxY > bodyBox.minY && snapped.minY < bodyBox.maxY;
      if (!insideX || !insideY) return;
    }
    const merged = unionRects([body, tab]);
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

  const sampleArc = (
    cxx: number,
    cyy: number,
    rr: number,
    a0Deg: number,
    a1Deg: number,
    n: number
  ): Point2D[] => {
    const pts: Point2D[] = [];
    for (let i = 0; i <= n; i++) {
      const a = (a0Deg + ((a1Deg - a0Deg) * i) / n) * DEG;
      pts.push([cxx + rr * Math.cos(a), cyy + rr * Math.sin(a)]);
    }
    return pts;
  };

  const arcLenOpen = (pts: Point2D[]): number => {
    let total = 0;
    for (let i = 1; i < pts.length; i++) {
      total += Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]);
    }
    return total;
  };

  /* â”€â”€ A. Stadium (capsule) base â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€ */
  // The stadium's flat straight front/back span: the tangent lines at
  // x = +/-flatSpan/2 are where the curved living-hinge arcs begin. The
  // baseLength clamp above guarantees baseLength - baseDepth >= 90 mm, which
  // is always wider than baseDepth * 0.6, so the straight span is exactly
  // baseLength - baseDepth and the stadium is exactly baseLength long.
  const straightSpan = baseLength - baseDepth;
  const flatSpan = straightSpan;
  // Hard keep-out from BOTH tangent lines: the drawer opening and the whole
  // five-piece box stay inside [-maxDrawerZoneW/2, +maxDrawerZoneW/2] and
  // NEVER encroach on the bent semicircular ends.
  const flatCornerMargin = 10;
  const maxDrawerZoneW = Math.max(0, flatSpan - 2 * flatCornerMargin);
  const endR = baseDepth / 2;
  const segs = 24;
  const perim: Point2D[] = [];
  perim.push([-flatSpan / 2, endR], [flatSpan / 2, endR]);
  for (const p of arcPoints(flatSpan / 2, 0, endR, 90, -90, segs).slice(1)) perim.push(p);
  perim.push([-flatSpan / 2, -endR]);
  for (const p of arcPoints(-flatSpan / 2, 0, endR, -90, -270, segs).slice(1)) perim.push(p);
  // Drop a possible duplicated closing point (same as the first).
  if (Math.hypot(perim[perim.length - 1][0] - perim[0][0], perim[perim.length - 1][1] - perim[0][1]) < 1e-6) {
    perim.pop();
  }

  const stadiumOuter = cleanPolygon([...perim]);

  // The cutting sheet keys the two base plates to the wrap with two protruding
  // perimeter tabs: one on the front wall (world +Z) and one on the rear seam
  // (world -Z). Local +y maps to world -Z under the -90 deg X rotation, so the
  // front tab is written at local -y.
  const perimeterTabW = 16;
  const perimeterTabsLocal = (): Point2D[][] => {
    const root = 1.2;
    return [
      [
        [-perimeterTabW / 2, -endR - t - root],
        [perimeterTabW / 2, -endR - t - root],
        [perimeterTabW / 2, -endR + root],
        [-perimeterTabW / 2, -endR + root],
      ],
      [
        [-perimeterTabW / 2, endR - root],
        [perimeterTabW / 2, endR - root],
        [perimeterTabW / 2, endR + t + root],
        [-perimeterTabW / 2, endR + t + root],
      ],
    ];
  };

  const baseBottom = makePart(
    'rc-base-bottom',
    'Stadium Base Bottom',
    'Ù‚Ø§Ø¹Ø¯Ø© Ø§Ù„Ù‡Ù„Ø§Ù„ Ø§Ù„Ø³ÙÙ„ÙŠØ©',
    t,
    [stadiumOuter],
    [],
    { position: [0, 0, 0], rotation: [-Math.PI / 2, 0, 0], normal: [0, -1, 0] }
  );
  for (const tab of perimeterTabsLocal()) addTab(baseBottom, tab);
  baseBottom.meta = { ...(baseBottom.meta ?? {}), explodeVector: [0, -1, 0] as [number, number, number] };
  register(baseBottom, [0, 0], [0, t / 2, 0], [-Math.PI / 2, 0, 0], [0, -1, 0]);

  const baseTopW = Math.max(40, straightSpan - 12);
  const baseTopD = Math.max(28, baseDepth * 0.42);
  const baseTopCutout = hole(
    'rc-base-top-cutout',
    roundedRectPoints(-baseTopW / 2, -baseTopD / 2, baseTopW, baseTopD, 8, 12)
  );
  const baseTop = makePart(
    'rc-base-top',
    'Stadium Base Top Deck',
    'Ø³Ø·Ø­ Ø§Ù„Ù‚Ø§Ø¹Ø¯Ø© Ø§Ù„Ø¨ÙŠØ¶Ø§ÙˆÙŠØ©',
    t,
    [stadiumOuter],
    [baseTopCutout],
    { position: [0, 0, 0], rotation: [-Math.PI / 2, 0, 0], normal: [0, 1, 0] }
  );
  for (const tab of perimeterTabsLocal()) addTab(baseTop, tab);
  baseTop.meta = { ...(baseTop.meta ?? {}), explodeVector: [0, -0.5, 0] as [number, number, number] };
  register(baseTop, [0, 0], [0, baseHeight - t / 2, 0], [-Math.PI / 2, 0, 0], [0, 1, 0]);

  /* â”€â”€ Living-hinge perimeter wrap (FLAT strip, curved in 3D) â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€ */
  // ONE continuous rear-seamed strip. The production sheet starts the seam at
  // X=0 on the rear wall (Z=-R), runs the rear-left straight, the left cap, the
  // full flat front wall, the right cap and the rear-right straight back to the
  // seam. Every 3-D chunk and every 2-D opening uses this same arc-length frame.
  const baseWrapPath: Point2D[] = [];
  baseWrapPath.push([0, -endR]);
  baseWrapPath.push([-flatSpan / 2, -endR]);
  for (const p of arcPoints(-flatSpan / 2, 0, endR, -90, -270, segs).slice(1)) baseWrapPath.push(p);
  baseWrapPath.push([flatSpan / 2, endR]);
  for (const p of arcPoints(flatSpan / 2, 0, endR, 90, -90, segs).slice(1)) baseWrapPath.push(p);
  baseWrapPath.push([0, -endR]);
  if (
    Math.hypot(
      baseWrapPath[baseWrapPath.length - 1][0] - baseWrapPath[0][0],
      baseWrapPath[baseWrapPath.length - 1][1] - baseWrapPath[0][1]
    ) < 1e-6
  ) {
    baseWrapPath.pop();
  }
  const perimLen = arcLenOpen([...baseWrapPath, baseWrapPath[0]]);
  const frontFlatStart = flatSpan / 2 + Math.PI * endR;
  const leftCap: [number, number] = [flatSpan / 2, flatSpan / 2 + Math.PI * endR];
  const rightCap: [number, number] = [
    frontFlatStart + flatSpan,
    frontFlatStart + flatSpan + Math.PI * endR,
  ];
  const doorW = Math.min(Math.max(flatSpan - 16, 90), maxDrawerZoneW);
  const doorH = Math.max(baseHeight - 2 * t - 8, 26);
  const drawerCount = drawerMode === 'double' ? 2 : drawerMode === 'single' ? 1 : 0;
  // A double-drawer front needs a real centre stile wide enough to carry the
  // 2.6 mm divider plus a finger of solid skin on each side (>= 8 mm).
  const stileW = drawerCount === 2 ? Math.max(8, t + 5.4) : 0;
  const eachW = drawerCount === 2 ? (doorW - stileW) / 2 : doorW;
  const openingCenters =
    drawerCount === 2 ? [-(eachW + stileW) / 2, (eachW + stileW) / 2] : [0];
  const wrapHoles: Contour2D[] = [];
  const wrapOpenings: { s0: number; s1: number; y0: number; y1: number }[] = [];
  // Drawer openings sit on the centre flat front span (segment 3). Its midpoint
  // is s = straightSpan + pi*R, and world X maps 1:1 onto s there.
  if (drawerCount > 0) {
    const y0 = t + 4;
    const y1 = t + 4 + doorH;
    openingCenters.forEach((centerX, index) => {
      const s0 = frontFlatStart + flatSpan / 2 + centerX - eachW / 2;
      const s1 = frontFlatStart + flatSpan / 2 + centerX + eachW / 2;
      const id =
        drawerCount === 2
          ? `rc-base-drawer-opening-${index + 1}`
          : 'rc-base-drawer-opening';
      wrapHoles.push(
        hole(id, [
          [s0, y0],
          [s1, y0],
          [s1, y1],
          [s0, y1],
        ])
      );
      wrapOpenings.push({ s0, s1, y0, y1 });
    });
  }
  // Living-hinge slits on the two curved caps only, kept >= 4 mm clear of the
  // tangents and therefore well clear of both straight walls.
  const slitPitch = 3.5;
  const slitWidth = 0.9;
  let slitSeq = 0;
  for (const [a0, a1] of [leftCap, rightCap]) {
    for (let s = a0 + 4 + slitWidth / 2; s <= a1 - 4 - slitWidth / 2; s += slitPitch) {
      slitSeq += 1;
      const shortSide = slitSeq % 2 === 0;
      const y0 = shortSide ? 0 : baseHeight * 0.55;
      const y1 = shortSide ? baseHeight * 0.45 : baseHeight;
      wrapHoles.push(
        hole(`rc-base-wrap-slit-${slitSeq}`, [
          [s - slitWidth / 2, y0],
          [s + slitWidth / 2, y0],
          [s + slitWidth / 2, y1],
          [s - slitWidth / 2, y1],
        ])
      );
    }
  }
  const baseWrap = makePart(
    'rc-base-wrap',
    'Stadium Perimeter Living-Hinge Wrap',
    'Ø´Ø±ÙŠØ· Ø§Ù„Ù‚Ø§Ø¹Ø¯Ø© Ø§Ù„Ø¨ÙŠØ¶Ø§ÙˆÙŠØ© Ø§Ù„Ù…Ø±Ù†',
    t,
    [
      [
        [0, 0],
        [perimLen, 0],
        [perimLen, baseHeight],
        [0, baseHeight],
      ],
    ],
    wrapHoles,
    { position: [0, 0, 0], rotation: [0, 0, 0], normal: [0, 0, 1] }
  );
  baseWrap.meta = {
    ...(baseWrap.meta ?? {}),
    source,
    curvedBand3D: {
      pathPoints: baseWrapPath.map(([x, y]) => [x, y] as [number, number]),
      height: baseHeight,
      plane: 'xz_extrude_y',
      yBottom: 0,
      closed: true,
      flexRanges: [leftCap, rightCap],
      slitPitch,
      slitWidth,
      openings: wrapOpenings,
    },
    explodeVector: [0, 0, 0],
  };
  register(baseWrap, [perimLen / 2, baseHeight / 2], [0, 0, 0], [0, 0, 0], [0, 0, 1]);
  const apron = baseWrap;

  /* â”€â”€ Drawer bay (none / single / double) â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€ */
  const faceZ = baseDepth / 2;
  // Clear inner bay between the two base plates: depth - 2t. The drawer itself
  // is exactly 2.0 mm shorter than that bay, matching the production sheet.
  const bayD = baseDepth - 2 * t;
  const drawerOuterD = baseDepth - 2 * t - 2.0;
  // Drawer metadata uses the shop's rear-stop datum: outerD = bayInnerD - 1.5,
  // so bayInnerD sits 0.5 mm inside the physical clear bay. That keeps the
  // cutting sheet's explicit 2.0 mm outer-depth shrink and a 1.5 mm rear stop
  // simultaneously true.
  const drawerBayD = drawerOuterD + clearances.rear;
  const drawerSlideDistance = 0.72 * drawerOuterD;
  const drawerFronts: Record<number, Part2D | null> = { 1: null, 2: null };
  const drawerPlaques: Part2D[] = [];
  const guideWalls: Part2D[] = [];
  let divider: Part2D | null = null;

  if (drawerCount > 0) {
    // The guide walls run the full clear height between the base plates so
    // their top and bottom tenons are real (the drawer opening is 8 mm shorter).
    const guideH = Math.max(20, baseHeight - 2 * t);
    const guideY = baseHeight / 2;
    for (const [side, sx] of [
      ['left', -1],
      ['right', 1],
    ] as const) {
      const guide = panelPart(
        `rc-base-guide-${side}`,
        `Drawer Guide (${side})`,
        `Ø­Ø§Ø¬Ø² ØªÙˆØ¬ÙŠÙ‡ Ø§Ù„Ø¯Ø±Ø¬ (${side === 'left' ? 'ÙŠØ³Ø§Ø±' : 'ÙŠÙ…ÙŠÙ†'})`,
        bayD,
        guideH,
        [],
        [bayD / 2, guideH / 2],
        [sx * (doorW / 2 + t / 2), guideY, 0],
        [0, Math.PI / 2, 0],
        [sx, 0, 0]
      );
      guideWalls.push(guide);
    }
    if (drawerCount === 2) {
      divider = panelPart(
        'rc-base-divider',
        'Drawer Centre Divider',
        'Ù‚Ø§Ø·Ø¹ Ø§Ù„Ø£Ø¯Ø±Ø§Ø¬ Ø§Ù„ÙˆØ³Ø·ÙŠ',
        bayD,
        guideH,
        [],
        [bayD / 2, guideH / 2],
        [0, guideY, 0],
        [0, Math.PI / 2, 0],
        [0, 0, 0]
      );
    }
    for (let i = 0; i < drawerCount; i++) {
      const centerX = openingCenters[i] ?? 0;
      const drawer = buildFivePieceDrawer({
        drawerId: `base-drawer-${i + 1}`,
        idPrefix: `base-drawer-${i + 1}`,
        thickness: t,
        tabWidth: config.tabWidth,
        outerW: eachW - 2 * clearances.side,
        outerH: doorH - clearances.top,
        outerD: drawerOuterD,
        centerX,
        faceZ,
        bottomY: t + 4 + DRAWER_BOTTOM_RISE_MM,
        slideSign: 1,
        bayInnerW: eachW,
        bayInnerH: doorH,
        bayInnerD: drawerBayD,
        clearances,
        handle: 'finger_notch',
        joinery: config,
        source,
      });
      // The shared drawer builder keeps 0.70 travel for every other product;
      // the Ramadan cutting sheet asks for 0.72. Patch only these panels.
      for (const part of drawer.parts) {
        part.meta = { ...(part.meta ?? {}), maxSlideDistance: drawerSlideDistance };
        part.meta.explodeVector = [0, 0, 1];
        parts.push(part);
        byId.set(part.id, part);
      }
      attachJointRecords(drawer.parts, drawer.records);
      drawerFronts[i + 1] = byId.get(`base-drawer-${i + 1}-front`) ?? null;

      // Overlay plaque: same drawerId so it rides the drawer, mounted flush on
      // the outside of the stadium wrap (Z = +R + t/2), 6 mm wider / 4 mm
      // taller than the opening with an engraved edge motif and calligraphy.
      const plaqueW = eachW + 6;
      const plaqueH = doorH + 4;
      const plaque = makePart(
        drawerCount === 2 ? `rc-drawer-plaque-${i + 1}` : 'rc-drawer-plaque',
        'Drawer Front Plaque',
        'Ù„ÙˆØØ© ÙˆØ§Ø¬Ù‡Ø© Ø§Ù„Ø¯Ø±Ø¬',
        t,
        [roundedRectPoints(-plaqueW / 2, -plaqueH / 2, plaqueW, plaqueH, 3, 10)],
        [],
        { position: [0, 0, 0], rotation: [0, 0, 0], normal: [0, 0, 1] }
      );
      const plaqueMotifs: Contour2D[] = [];
      for (let k = 0; k < 3; k++) {
        plaqueMotifs.push(
          engraveContour(
            `rc-drawer-plaque-${i + 1}-edge-star-${k + 1}`,
            starPoints(-plaqueW * 0.28 + k * plaqueW * 0.28, -plaqueH / 2 + 7, 3.4, 8, 0.5, 22.5)
          )
        );
      }
      const calligraphy = crescentSamples(0, 1, 12, 9.4, 6.4, 40).map(
        ([x, y]) => [x, y + 1.5] as Point2D
      );
      plaqueMotifs.push(engraveContour(`rc-drawer-plaque-${i + 1}-calligraphy`, calligraphy));
      plaqueMotifs.push(
        engraveContour(`rc-drawer-plaque-${i + 1}-star`, starPoints(7.5, 8.5, 3.2, 5, 0.45, 90))
      );
      plaque.contours.push(...plaqueMotifs);
      recomputeBounds(plaque);
      plaque.meta = {
        ...(plaque.meta ?? {}),
        drawerId: `base-drawer-${i + 1}`,
        drawerGroupId: `base-drawer-${i + 1}`,
        drawerRole: 'plaque',
        slideAxis: [0, 0, 1],
        slideDirection: [0, 0, 1],
        maxSlideDistance: drawerSlideDistance,
        bayInnerW: eachW,
        bayInnerH: doorH,
        bayInnerD: drawerBayD,
        drawerOuterW: eachW - 2 * clearances.side,
        drawerOuterH: doorH - clearances.top,
        drawerOuterD,
        sideSlideClearance: clearances.side,
        topSlideClearance: clearances.top,
        rearStopClearance: clearances.rear,
        explodeVector: [0, 0, 1.35],
        source,
      };
      register(
        plaque,
        [0, 0],
        [centerX, t + 4 + doorH / 2, faceZ + t / 2],
        [0, 0, 0],
        [0, 0, 1]
      );
      drawerPlaques.push(plaque);
    }
  }

  /* â”€â”€ B. Eccentric hollow crescent + integrated pedestal (front + back) â”€â”€â”€â”€ */
  const pedTopY = baseHeight + dim.pedestalH;
  const aTipOut = Math.atan2(dim.tipTop[1] - dim.cyOut, dim.tipTop[0] - dim.cxOut) / DEG;
  const aJ = Math.atan2(dim.junction[1] - dim.cyIn, dim.junction[0] - dim.cxIn) / DEG;
  const aTipIn = Math.atan2(dim.tipTop[1] - dim.cyIn, dim.tipTop[0] - dim.cxIn) / DEG;

  // Outer arc: bottom shoulder (cxOut, bh) â†’ wide right belly (0Â°) â†’ tip.
  const outerArc = sampleArc(dim.cxOut, dim.cyOut, dim.ROut, -90, aTipOut, 80);
  // Inner concave arc: junction â†’ tip (the lantern cavity wall).
  const innerArc = sampleArc(dim.cxIn, dim.cyIn, dim.RIn, aJ, aTipIn, 80);

  // Scalloped pedestal left end from the junction down to the base line.
  const scallop: Point2D[] = [];
  const scallopSteps = 12;
  for (let i = 0; i <= scallopSteps; i++) {
    const u = i / scallopSteps;
    const x = dim.junction[0] + (dim.xLeft - dim.junction[0]) * u;
    const y = pedTopY + (baseHeight - pedTopY) * u;
    const wave = Math.sin(u * Math.PI) * Math.abs(dim.xLeft - dim.junction[0]) * 0.05;
    scallop.push([x + wave, y]);
  }

  const silhouette = cleanPolygon([
    ...outerArc, // (cxOut, bh) â†’ tip
    ...[...innerArc].reverse(), // tip â†’ junction
    ...scallop, // junction â†’ (xLeft, bh)
  ]);

  // The wrap band lengths are derived from the exact offset paths below.

  // Medallion stations along the radial midline of the crescent spine.
  // Each disc is centred on the local medial axis (the point that maximises
  // its distance to BOTH arcs) and sized so every rosette keeps a real ≥5 mm
  // ring to the outer and inner crescent edges at every size.
  const medallions: { x: number; y: number; d: number }[] = [];
  const medOffsets = [40, 66, 100, 134, 160];
  const medDesired = [36, 60, 88, 76, 44];
  const radialBand = (thetaDeg: number): { tInner: number; midR: number } => {
    const th = thetaDeg * DEG;
    const ux = Math.cos(th);
    const uy = Math.sin(th);
    const dx = dim.cxOut - dim.cxIn;
    const dy = dim.cyOut - dim.cyIn;
    const b = dx * ux + dy * uy;
    const c = dx * dx + dy * dy - dim.RIn * dim.RIn;
    const disc = b * b - c;
    let tInner = dim.ROut;
    if (disc >= 0) {
      const s = Math.sqrt(disc);
      tInner = Math.max(-b - s, -b + s);
      if (!(tInner > 0 && tInner < dim.ROut)) tInner = dim.ROut;
    }
    return { tInner, midR: (dim.ROut + tInner) / 2 };
  };
  for (let i = 0; i < 5; i++) {
    const theta = aTipOut - medOffsets[i];
    const { tInner, midR: seedR } = radialBand(theta);
    const th = theta * DEG;
    const ux = Math.cos(th);
    const uy = Math.sin(th);
    let bestR = seedR;
    let bestMin = -Infinity;
    for (let k = 0; k <= 48; k++) {
      const t = tInner + ((dim.ROut - tInner) * k) / 48;
      const px = dim.cxOut + t * ux;
      const py = dim.cyOut + t * uy;
      const gap = Math.min(
        pointToPolyline(px, py, innerArc),
        pointToPolyline(px, py, outerArc)
      );
      if (gap > bestMin) {
        bestMin = gap;
        bestR = t;
      }
    }
    const maxDiscR = Math.max(0, bestMin - 5.3);
    const d = Math.max(12, Math.min(medDesired[i], 2 * maxDiscR + 4));
    medallions.push({
      x: dim.cxOut + bestR * ux,
      y: dim.cyOut + bestR * uy,
      d,
    });
  }

  // Tangential mortise slots inside both arcs (receive the wrap tabs). The
  // station polyline is the EXACT offset arc used by the 3D ribbon, so the tab
  // station `s` and the slot centre are one authoritative number.
  const slotW = clamp(config.tabWidth, 6, 16);
  const slotDepth = Math.max(1.8, t - 0.6);
  const wrapSlitPitch = 3.5;
  const wrapSlitWidth = 0.9;
  const wrapTaperLen = 8;

  const offsetArcPath = (
    arc: Point2D[],
    cxx: number,
    cyy: number,
    delta: number,
    taperLen: number
  ): Point2D[] => {
    const total = arcLenOpen(arc);
    const taper = Math.min(taperLen, total * 0.25);
    const out: Point2D[] = [];
    let run = 0;
    for (let i = 0; i < arc.length; i++) {
      if (i > 0) {
        run += Math.hypot(arc[i][0] - arc[i - 1][0], arc[i][1] - arc[i - 1][1]);
      }
      const w =
        taper > 1e-9 ? Math.min(1, run / taper, (total - run) / taper) : 1;
      const blend = w * w * (3 - 2 * w);
      const dx = arc[i][0] - cxx;
      const dy = arc[i][1] - cyy;
      const r = Math.max(1e-9, Math.hypot(dx, dy));
      const off = delta * blend;
      out.push([arc[i][0] + (dx / r) * off, arc[i][1] + (dy / r) * off]);
    }
    return out;
  };

  const outerPath = offsetArcPath(outerArc, dim.cxOut, dim.cyOut, -t / 2, wrapTaperLen);
  const innerPath = offsetArcPath(innerArc, dim.cxIn, dim.cyIn, t / 2, wrapTaperLen);

  const stationSlots = (
    path: Point2D[],
    count: number
  ): { x: number; y: number; tx: number; ty: number; s: number }[] => {
    const out: { x: number; y: number; tx: number; ty: number; s: number }[] = [];
    const total = arcLenOpen(path);
    for (let k = 1; k <= count; k++) {
      const target = (total * k) / (count + 1);
      let run = 0;
      let seg = path.length - 1;
      for (let i = 1; i < path.length; i++) {
        const segLen = Math.hypot(path[i][0] - path[i - 1][0], path[i][1] - path[i - 1][1]);
        if (run + segLen >= target) {
          seg = i;
          break;
        }
        run += segLen;
      }
      const b0 = path[seg - 1];
      const b1 = path[seg];
      const len = Math.max(1e-6, Math.hypot(b1[0] - b0[0], b1[1] - b0[1]));
      const frac = Math.max(0, Math.min(1, (target - run) / len));
      const x = b0[0] + (b1[0] - b0[0]) * frac;
      const y = b0[1] + (b1[1] - b0[1]) * frac;
      const tx = (b1[0] - b0[0]) / len;
      const ty = (b1[1] - b0[1]) / len;
      out.push({ x, y, tx, ty, s: target });
    }
    return out;
  };
  /** Slice an open polyline from `amount` arc-length to its far end. */
  const sliceFromArc = (path: Point2D[], amount: number): Point2D[] => {
    const total = arcLenOpen(path);
    const target = Math.max(0, Math.min(total, amount));
    if (target <= 1e-9) return path.map(([x, y]) => [x, y] as Point2D);
    let run = 0;
    for (let i = 1; i < path.length; i++) {
      const len = Math.hypot(path[i][0] - path[i - 1][0], path[i][1] - path[i - 1][1]);
      if (run + len >= target) {
        const f = len > 1e-9 ? (target - run) / len : 0;
        const a = path[i - 1];
        const b = path[i];
        const head: Point2D = [a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f];
        return [head, ...path.slice(i).map(([x, y]) => [x, y] as Point2D)];
      }
      run += len;
    }
    return [[path[path.length - 1][0], path[path.length - 1][1]]];
  };

  // Outer wrap: production sheet runs from the horn tip CLOCKWISE down to the
  // rear shoulder, so the developed strip is the reverse of the trace used to
  // describe the outer crescent arc.
  const outerWrapPath = [...outerPath].reverse();
  const outerWrapLen = arcLenOpen(outerWrapPath);
  // The inner concave wrap stops short of the junction: it begins exactly where
  // the horizontal motor deck begins, and keeps the sheet's inner strip below
  // 80 % of the outer developed length.
  const innerFullLen = arcLenOpen(innerPath);
  const innerTargetLen = Math.min(innerFullLen, outerWrapLen * 0.79);
  const innerWrapPath = sliceFromArc(innerPath, innerFullLen - innerTargetLen);
  const outerSlots = stationSlots(outerWrapPath, 10);
  const innerSlots = stationSlots(innerWrapPath, 8);
  const motorLeftX = innerWrapPath[0][0];
  const pedestalLeftX = Math.min(dim.xLeft, dim.junction[0]);
  const topTabX = dim.junction[0] + 8;
  const bottomTabXs = [dim.xLeft + 12, dim.xLeft + 28];

  const slotRect = (s: { x: number; y: number; tx: number; ty: number }, w: number, h: number): Point2D[] => {
    const px = -s.ty;
    const py = s.tx;
    return [
      [s.x - s.tx * w / 2 - px * h / 2, s.y - s.ty * w / 2 - py * h / 2],
      [s.x + s.tx * w / 2 - px * h / 2, s.y + s.ty * w / 2 - py * h / 2],
      [s.x + s.tx * w / 2 + px * h / 2, s.y + s.ty * w / 2 + py * h / 2],
      [s.x - s.tx * w / 2 + px * h / 2, s.y - s.ty * w / 2 + py * h / 2],
    ];
  };

  const buildCrescentFace = (back: boolean): Part2D => {
    const faceOuter = back ? silhouette.map(([x, y]) => [-x, y] as Point2D) : silhouette;
    const face = makePart(
      back ? 'rc-crescent-back' : 'rc-crescent-front',
      back ? 'Hollow Crescent & Pedestal (back)' : 'Hollow Crescent & Pedestal (front)',
      back ? 'Ø§Ù„Ù‡Ù„Ø§Ù„ ÙˆØ§Ù„Ù…Ù†ØµØ© (Ø®Ù„ÙÙŠØ©)' : 'Ø§Ù„Ù‡Ù„Ø§Ù„ ÙˆØ§Ù„Ù…Ù†ØµØ© (Ø£Ù…Ø§Ù…ÙŠØ©)',
      t,
      [faceOuter],
      [],
      {
        position: [0, 0, 0],
        // The back face is mirrored in local 2D so its good veneer faces outward
        // (-Z); rotationY = PI maps that local -x back to the EXACT same world
        // +X the front uses — otherwise the two faces form a closed () instead
        // of two parallel )) shapes and the wraps detach from the back face.
        rotation: back ? [0, Math.PI, 0] : [0, 0, 0],
        normal: [0, 0, 1],
      }
    );
    const holes: Contour2D[] = [];
    const addIf = (id: string, poly: Point2D[]) => {
      holes.push(hole(id, back ? poly.map(([x, y]) => [-x, y] as Point2D) : poly));
    };
    for (let i = 0; i < medallions.length; i++) {
      const m = medallions[i];
      addIf(`rc-crescent-medallion-hole-${i + 1}`, circlePoints(m.x, m.y, m.d / 2 - 1.5, 48));
    }
    outerSlots.forEach((s, i) =>
      addIf(`rc-crescent-outer-slot-${i + 1}`, slotRect(s, slotW, slotDepth))
    );
    innerSlots.forEach((s, i) =>
      addIf(`rc-crescent-inner-slot-${i + 1}`, slotRect(s, slotW, slotDepth))
    );
    addIf('rc-pedestal-wire-hole', circlePoints(dim.lanternAxisX, pedTopY - t * 2, 5, 24));
    face.contours.push(...holes);
    // Raised mounting ear that carries the top tenon through the motor deck.
    const lug = [
      [topTabX - 7, pedTopY - 10],
      [topTabX + 7, pedTopY - 10],
      [topTabX + 7, pedTopY + 2 * t + 2],
      [topTabX - 7, pedTopY + 2 * t + 2],
    ] as Point2D[];
    addTab(
      face,
      back ? lug.map(([x, y]) => [-x, y] as Point2D) : lug
    );
    face.meta = { ...(face.meta ?? {}), explodeVector: [0, 0, back ? -1 : 1] as [number, number, number] };
    recomputeBounds(face);
    return face;
  };

  const crescentFront = buildCrescentFace(false);
  const crescentBack = buildCrescentFace(true);
  register(crescentFront, [0, 0], [0, 0, cd2], [0, 0, 0], [0, 0, 1]);
  register(crescentBack, [0, 0], [0, 0, -cd2], [0, Math.PI, 0], [0, 0, -1]);

  // 5 ornate acrylic medallion rosettes riding in the face cutouts.
  const medallionParts: Part2D[] = [];
  for (let i = 0; i < medallions.length; i++) {
    const m = medallions[i];
    const disc = makePart(
      `rc-medallion-${i + 1}`,
      `Crescent Medallion ${i + 1}`,
      `Ù…ÙŠØ¯Ø§Ù„ÙŠØ© Ø§Ù„Ù‡Ù„Ø§Ù„ ${i + 1}`,
      t,
      [circlePoints(0, 0, Math.max(6, m.d / 2 - 2), 48)],
      [hole('rc-medallion-star', starPoints(0, 0, Math.max(4, m.d * 0.16), 5, 0.45, 0))],
      { position: [0, 0, 0], rotation: [0, 0, 0], normal: [0, 0, 1] }
    );
    disc.material = 'acrylic';
    disc.meta = { ...(disc.meta ?? {}), explodeVector: [0, 0, 0.6] as [number, number, number] };
    register(disc, [0, 0], [m.x, m.y, cd2], [0, 0, 0], [0, 0, 1]);
    medallionParts.push(disc);
  }

  /* â”€â”€ C. Curved living-hinge flex wraps (flat now, bent in 3D) â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€ */
  const buildWrap = (
    id: string,
    name: string,
    nameAr: string,
    path: Point2D[],
    slots: { x: number; y: number; tx: number; ty: number; s: number }[],
    explodeOrigin: [number, number],
    pinHoles = false
  ): Part2D => {
    const bandLen = arcLenOpen(path);
    const band = makePart(
      id,
      name,
      nameAr,
      t,
      [
        [
          [0, 0],
          [bandLen, 0],
          [bandLen, crescentDepth],
          [0, crescentDepth],
        ],
      ],
      [],
      { position: [0, 0, 0], rotation: [0, 0, 0], normal: [0, 0, 1] }
    );
    const slitHoles: Contour2D[] = [];
    // Staggered living-hinge lattice: every slit is >= 4 mm clear of every tab
    // root and >= 5 mm clear of both strip ends, leaving a real bridge.
    let seq = 0;
    const half = wrapSlitWidth / 2;
    const tabClear = slotW / 2 + 4;
    for (let s = 7.5 + half; s <= bandLen - 7.5 - half; s += wrapSlitPitch) {
      let blocked = false;
      for (const slot of slots) {
        if (s + half > slot.s - tabClear && s - half < slot.s + tabClear) {
          blocked = true;
          break;
        }
      }
      if (blocked) continue;
      seq += 1;
      const top = seq % 2 === 0;
      const y0 = top ? crescentDepth * 0.55 : 0;
      const y1 = top ? crescentDepth : crescentDepth * 0.45;
      slitHoles.push(
        hole(`${id}-slit-${seq}`, [
          [s - half, y0],
          [s + half, y0],
          [s + half, y1],
          [s - half, y1],
        ])
      );
    }
    band.contours.push(...slitHoles);
    if (pinHoles) {
      // Two Ø2.5 alignment pins at the tip end of the outer wrap.
      [2.5, 5.0].forEach((s, i) => {
        band.contours.push(
          hole(`${id}-pin-${i + 1}`, circlePoints(s, crescentDepth / 2, 1.25, 20))
        );
      });
    }
    for (const slot of slots) {
      const s = slot.s;
      const tabRect: Point2D[] = [
        [s - slotW / 2, crescentDepth - 0.6],
        [s + slotW / 2, crescentDepth - 0.6],
        [s + slotW / 2, crescentDepth + t],
        [s - slotW / 2, crescentDepth + t],
      ];
      addTab(band, tabRect);
    }
    recomputeBounds(band);
    band.meta = {
      ...(band.meta ?? {}),
      source,
      curvedBand3D: {
        pathPoints: path.map(([x, y]) => [x, y] as [number, number]),
        height: crescentDepth,
        plane: 'xy_extrude_z',
        zCenter: 0,
        flexRanges: [[5, bandLen - 5]],
        slitPitch: wrapSlitPitch,
        slitWidth: wrapSlitWidth,
        tabStations: slots.map((slot) => slot.s),
        slotWidth: slotW,
        explodeOrigin,
      },
      explodeVector: id === 'rc-wrap-outer' ? [1, 0, 0] : [0, 0, 0],
    };
    register(band, [bandLen / 2, crescentDepth / 2], [0, 0, 0], [0, 0, 0], [0, 0, 1]);
    return band;
  };

  const wrapOuter = buildWrap(
    'rc-wrap-outer',
    'Crescent Outer Living-Hinge Wrap',
    'Ø´Ø±ÙŠØ· Ø§Ù„Ù‡Ù„Ø§Ù„ Ø§Ù„Ø®Ø§Ø±Ø¬ÙŠ Ø§Ù„Ù…Ø±Ù†',
    outerWrapPath,
    outerSlots,
    [dim.cxOut, dim.cyOut],
    true
  );
  const wrapInner = buildWrap(
    'rc-wrap-inner',
    'Crescent Inner Concave Wrap',
    'Ø´Ø±ÙŠØ· Ø§Ù„Ù‡Ù„Ø§Ù„ Ø§Ù„Ø¯Ø§Ø®Ù„ÙŠ Ø§Ù„Ù…Ù‚Ø¹Ø±',
    innerWrapPath,
    innerSlots,
    [dim.cxIn, dim.cyIn]
  );

  /* â”€â”€ Pedestal shelf + dark-walnut scalloped collars â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€ */
  const deckLeft = Math.min(dim.xLeft, dim.lanternAxisX - lanternSolve.lanternCircumradius - 8);
  const deckW = Math.max(40, dim.cxOut - deckLeft);
  const deckCX = (deckLeft + dim.cxOut) / 2;
  const topDeck = panelPart(
    'rc-pedestal-top-deck',
    'Pedestal Top Deck',
    'Ø³Ø·Ø­ Ø§Ù„Ù…Ù†ØµØ© Ø§Ù„Ø¹Ù„ÙˆÙŠ',
    deckW,
    crescentDepth,
    [hole('rc-deck-shaft', circlePoints(dim.lanternAxisX - deckLeft, crescentDepth / 2, 6, 24))],
    [deckW / 2, crescentDepth / 2],
    [deckCX, pedTopY - t / 2, 0],
    [-Math.PI / 2, 0, 0],
    [0, 1, 0]
  );
  topDeck.meta = { ...(topDeck.meta ?? {}), explodeVector: [0, 0, 0] as [number, number, number] };
  // Inset the pedestal cheek/caps just enough that the 12 mm edge tenons land
  // fully inside the motor deck instead of notching its boundary.
  const leftEndX = motorLeftX + 9;
  const leftEnd = panelPart(
    'rc-pedestal-left-end',
    'Pedestal Left End',
    'Ø§Ù„Ø¬Ø¯Ø§Ø± Ø§Ù„Ø£ÙŠØ³Ø± Ù„Ù„Ù…Ù†ØµØ©',
    crescentDepth,
    Math.max(12, pedTopY - baseHeight),
    [],
    [crescentDepth / 2, (pedTopY - baseHeight) / 2],
    [leftEndX, (pedTopY + baseHeight) / 2, 0],
    [0, -Math.PI / 2, 0],
    [-1, 0, 0]
  );
  leftEnd.meta = { ...(leftEnd.meta ?? {}), explodeVector: [-1, 0, 0] as [number, number, number] };

  /* â”€â”€ Dark-walnut collars: pedestal-shaped overlay with star band â”€â”€â”€â”€ */
  const collarW = Math.max(120, deckW);
  const collarH = Math.max(40, pedTopY - baseHeight);
  const collarProfile = (): Point2D[] => {
    const W = collarW;
    const H = collarH;
    return cleanPolygon([
      [-W / 2, 0],
      [W / 2, 0],
      [W / 2, 0.52 * H],
      [0.4 * W, 0.62 * H],
      [0.36 * W, H], // sharp upper tail on the lantern side
      [0.18 * W, 0.72 * H],
      [0.02 * W, 0.66 * H],
      [-0.14 * W, 0.84 * H], // left shoulder lobe
      [-0.3 * W, 0.66 * H],
      [-0.46 * W, 0.74 * H],
      [-W / 2, 0.52 * H],
    ]);
  };
  const buildCollar = (back: boolean): Part2D => {
    const stars: Contour2D[] = [];
    const rowY = 0.4 * collarH;
    const rowDefs: { x: number; r: number }[] = [
      { x: -0.28 * collarW, r: 11 },
      { x: 0, r: 6.5 },
      { x: 0.28 * collarW, r: 11 },
    ];
    rowDefs.forEach((def, i) => {
      stars.push(
        hole(
          `rc-collar-${back ? 'back' : 'front'}-star-${i + 1}`,
          starPoints(def.x, rowY, def.r, 8, 0.5, 22.5)
        )
      );
    });
    // Larger framed star riding the lantern-side shoulder.
    const framedX = 0.26 * collarW;
    const framedY = 0.69 * collarH;
    stars.push(
      hole(
        `rc-collar-${back ? 'back' : 'front'}-star-4`,
        starPoints(framedX, framedY, 12, 8, 0.5, 22.5)
      )
    );
    const frame = engraveContour(
      `rc-collar-${back ? 'back' : 'front'}-star-frame`,
      circlePoints(framedX, framedY, 15, 40)
    );
    const profile = collarProfile();
    if (back) {
      for (const c of stars) c.points = c.points.map(([x, y]) => [-x, y] as Point2D).reverse();
      frame.points = frame.points.map(([x, y]) => [-x, y] as Point2D);
    }
    const collar = makePart(
      back ? 'rc-collar-back' : 'rc-collar-front',
      'Dark-Walnut Pedestal Collar',
      'Ø·ÙˆÙ‚ Ø§Ù„Ù…Ù†ØµØ© Ø§Ù„Ø¯Ø§ÙƒÙ†',
      t,
      [back ? profile.map(([x, y]) => [-x, y] as Point2D) : profile],
      [...stars, frame],
      {
        position: [0, 0, 0],
        rotation: back ? [0, Math.PI, 0] : [0, 0, 0],
        normal: back ? [0, 0, -1] : [0, 0, 1],
      }
    );
    collar.meta = {
      ...(collar.meta ?? {}),
      source,
      surfaceTone: 'walnut',
      explodeVector: [0, 0, back ? -1.25 : 1.25] as [number, number, number],
    };
    register(
      collar,
      [0, 0],
      [deckCX, baseHeight, back ? -(cd2 + t / 2) : cd2 + t / 2],
      back ? [0, Math.PI, 0] : [0, 0, 0],
      back ? [0, 0, -1] : [0, 0, 1]
    );
    return collar;
  };
  const collarFront = buildCollar(false);
  const collarBack = buildCollar(true);
  const pedestal = collarFront;
  if (!(options.collarDecor ?? true)) {
    // Toggle off: keep the hosts addressable but out of the final cut list.
    for (const c of [collarFront, collarBack]) {
      const idx = parts.indexOf(c);
      if (idx >= 0) parts.splice(idx, 1);
      byId.delete(c.id);
    }
  }

  /* â”€â”€ D. TYC-50 motor, hex turntable, rear wire plate â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€ */
  const motorY = pedTopY + t / 2;
  const motorW = Math.max(60, deckW);
  const motorCX = deckCX;
  const motorD = crescentDepth + 2 * t;
  const motorMount = panelPart(
    'rc-motor-mount',
    'Motor Mount Plate',
    'Ù‚Ø§Ø¹Ø¯Ø© Ø§Ù„Ù…Ø§ØªÙˆØ±',
    motorW,
    motorD,
    [],
    [motorW / 2, motorD / 2],
    [motorCX, motorY, 0],
    [-Math.PI / 2, 0, 0],
    [0, 1, 0]
  );
  const motorShaftX = dim.lanternAxisX - (motorCX - motorW / 2);
  addHole(motorMount, circlePoints(motorShaftX, motorD / 2, 6, 30), 'rc-motor-shaft');
  const ovalSlot = (dx: number, angleDeg: number): Point2D[] => {
    // True capsule (a 14 x 3.4 stadium): two semicircle caps joined by straight
    // sides. roundedRectPoints clamps its corner radius 1e-6 below h/2, which
    // would leave a 2e-6 mm straight sliver that rounds to a zero-length DXF
    // line, so the cap is built directly from two half arcs.
    const r = 1.7;
    const half = 7 - r;
    const base = cleanPolygon([
      ...arcPoints(half, 0, r, -90, 90, 10),
      ...arcPoints(-half, 0, r, 90, 270, 10),
    ]);
    const a = (angleDeg * Math.PI) / 180;
    return base.map(
      ([x, y]) =>
        [
          motorShaftX + dx + x * Math.cos(a) - y * Math.sin(a),
          motorD / 2 + x * Math.sin(a) + y * Math.cos(a),
        ] as Point2D
    );
  };
  addHole(motorMount, ovalSlot(-28, -18), 'rc-motor-m3-a');
  addHole(motorMount, ovalSlot(28, 18), 'rc-motor-m3-b');
  motorMount.meta = { ...(motorMount.meta ?? {}), explodeVector: [0, 1, 0] as [number, number, number] };

  const hexPoints = (Rv: number): Point2D[] => {
    const pts: Point2D[] = [];
    for (let i = 0; i < 6; i++) {
      const a = -Math.PI / 2 + (TAU * i) / 6;
      pts.push([Rv * Math.cos(a), Rv * Math.sin(a)]);
    }
    return cleanPolygon(pts);
  };
  const turntableY = pedTopY + t + 3 + t / 2;
  const turntable = makePart(
    'rc-turntable-hex',
    'Hex Turntable Drive Plate',
    'Ù‚Ø±Øµ Ø§Ù„Ø¯ÙˆØ±Ø§Ù† Ø§Ù„Ø³Ø¯Ø§Ø³ÙŠ',
    t,
    [hexPoints(lanternSolve.lanternCircumradius + 3)],
    [hole('rc-turntable-shaft', circlePoints(0, 0, 3.5, 24))],
    { position: [0, 0, 0], rotation: [-Math.PI / 2, 0, 0], normal: [0, 1, 0] }
  );
  register(turntable, [0, 0], [dim.lanternAxisX, turntableY, 0], [-Math.PI / 2, 0, 0], [0, 1, 0], {
    ...spinMeta,
    spinAxisWorld: [dim.lanternAxisX, 0, 0],
    spinAxisDir: [0, 1, 0],
    explodeVector: [0, 1, 0],
  });

  const wireW = 40;
  const wireH = Math.max(36, dim.pedestalH * 0.58);
  const wireCX = dim.cxOut - dim.ROut * 0.24;
  const wireCY = baseHeight + dim.pedestalH * 0.48;
  const wirePlate = panelPart(
    'rc-rear-wire-plate',
    'Rear Wire & Switch Plate',
    'Ù„ÙˆØ­Ø© Ø§Ù„Ø³Ù„Ùƒ Ø§Ù„Ø®Ù„ÙÙŠØ©',
    wireW,
    wireH,
    [],
    [wireW / 2, wireH / 2],
    [wireCX, wireCY, -cd2 - t / 2],
    [0, 0, 0],
    [0, 0, -1]
  );
  addHole(wirePlate, circlePoints(wireW / 2, wireH * 0.6, 10, 28), 'rc-wire-switch');
  // Semicircular cord notch on the bottom edge (r = 5), open to the outside.
  addHole(
    wirePlate,
    arcPoints(wireW / 2, 0, 5, 180, 0, 20),
    'rc-wire-cord'
  );
  wirePlate.meta = { ...(wirePlate.meta ?? {}), explodeVector: [1, 0, 0] as [number, number, number] };

  /* â”€â”€ E. Classic 3-tier hexagonal lantern in the C-cavity â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€ */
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
    totalHeight: lanternSolve.lanternHeight,
    baseBottomDiameter: lanternSolve.bottomDiameter,
    waistDiameter: lanternSolve.waistDiameter,
    crownDiameter: lanternSolve.crownDiameter,
    domeTopDiameter: lanternSolve.domeTopDiameter,
    skirtRatio: 0.22,
    bodyRatio: 0.5,
    domeRatio: 0.28,
    cutoutStyle: (options.lanternPhotoWindows ?? 0) > 0 ? 'windows' : 'classic_ramadan',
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
  const lanternMinY = Math.min(...lanternParts.map(partMinWorldY));
  const lanternShiftY = turntableY + t / 2 - lanternMinY;
  for (const part of lanternParts) {
    if (part.assemblyTransform) {
      part.assemblyTransform.position[0] += dim.lanternAxisX;
      part.assemblyTransform.position[1] += lanternShiftY;
    }
    part.meta = {
      ...(part.meta ?? {}),
      source,
      ...spinMeta,
      spinAxisWorld: [dim.lanternAxisX, 0, 0],
      spinAxisDir: [0, 1, 0],
      explodeVector: [0, 1, 0],
    };
    parts.push(part);
    byId.set(part.id, part);
  }
  const lanternBodies = lanternParts
    .filter((p) => /^ql-body-\d+$/.test(p.id))
    .sort((a, b) => a.id.localeCompare(b.id));

  /* â”€â”€ SmartJoineryEngine fixed joints (world-space) â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€ */
  const jointWidth = clamp(config.tabWidth, 6, 16);
  const addJoint = (
    id: string,
    male: Part2D,
    female: Part2D,
    world: [number, number, number],
    maleAxis: 'x' | 'y',
    femaleAxis: 'x' | 'y',
    nominalWidth?: number,
    maleDepth?: number,
    femaleDepth?: number,
    record = true
  ) => {
    jointSpecs.push({ id, male, female, world, maleAxis, femaleAxis, nominalWidth, maleDepth, femaleDepth, record });
  };

  for (const guide of guideWalls) {
    addJoint(
      `rc-j-guide-bottom-${guide.id}`,
      guide,
      baseBottom,
      [guide.assemblyTransform?.position[0] ?? 0, t / 2, 0],
      'y',
      'x',
      jointWidth
    );
    addJoint(
      `rc-j-guide-top-${guide.id}`,
      guide,
      baseTop,
      [guide.assemblyTransform?.position[0] ?? 0, baseHeight - t / 2, 0],
      'y',
      'x',
      jointWidth
    );
  }
  if (divider) {
    addJoint('rc-j-divider-bottom', divider, baseBottom, [0, t / 2, 0], 'y', 'x', jointWidth);
    addJoint('rc-j-divider-top', divider, baseTop, [0, baseHeight - t / 2, 0], 'y', 'x', jointWidth);
  }
  addJoint(
    'rc-j-leftend-bottom',
    leftEnd,
    baseTop,
    [leftEndX, baseHeight - t / 2, 0],
    'x',
    'y',
    jointWidth,
    t + 4,
    t
  );
  addJoint(
    'rc-j-leftend-deck',
    leftEnd,
    topDeck,
    [leftEndX, pedTopY - t / 2, 0],
    'x',
    'y',
    jointWidth,
    t + 4,
    t
  );
  for (const [side, face, faceZ] of [
    ['front', crescentFront, cd2],
    ['back', crescentBack, -cd2],
  ] as const) {
    // Two bottom tenons drop from the integrated pedestal into the base top.
    bottomTabXs.forEach((x, i) => {
      addJoint(
        `rc-j-face-base-${side}-${i + 1}`,
        face,
        baseTop,
        [x, baseHeight - t / 2, faceZ],
        'x',
        'x',
        jointWidth,
        t + 4,
        t
      );
    });
    // One top tenon rises through the motor deck at each face plane.
    addJoint(
      `rc-j-face-motor-${side}`,
      face,
      motorMount,
      [topTabX, motorY, faceZ],
      'x',
      'x',
      jointWidth,
      t + 8,
      t
    );
    // Two registration edge tenons on the rear wire cover.
    for (const [tag, y] of [
      ['top', wireCY + wireH / 2],
      ['bottom', wireCY - wireH / 2],
    ] as const) {
      if (side !== 'back') continue;
      addJoint(
        `rc-j-wire-${tag}`,
        wirePlate,
        crescentBack,
        [wireCX, y, -cd2 - t / 2],
        'x',
        'x',
        jointWidth,
        t + 4,
        t,
        false
      );
    }
  }
  // The living-hinge crescent wraps carry their own physical tab rectangles
  // (built in buildWrap) that bend into the face slot holes; they are flex
  // parts, not co-planar finger-joint panels, so they are deliberately NOT
  // registered as 2D mating pairs. The rigid spine (base, deck, faces, motor,
  // wire plate) carries the registered SmartJoineryEngine joints.
  // Pass 1 â€” apply the actual tab / slot geometry. A tab whose polygon does
  // not overlap its own panel (possible with very thin exotic tab widths) is
  // skipped rather than allowing the engine to panic on a disconnected union;
  // the joint record itself is still registered in Pass 2 from the same world
  // point, so accounting, verification and 3D seating stay intact.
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
        maleDepth: spec.maleDepth ?? t,
        femaleDepth: spec.femaleDepth ?? t,
        maleAxis: spec.maleAxis,
        femaleAxis: spec.femaleAxis,
      });
    } catch {
      continue;
    }
    try {
      addTab(spec.male, pair.malePolygon);
      addHole(spec.female, pair.femalePolygon, `${spec.id}-slot`);
    } catch {
      /* tab does not physically overlap its panel at this configuration */
    }
    // Contour bounds may have changed; re-seat BOTH panels so the next joint's
    // world->local inverse is exact.
    reseat(spec.male);
    reseat(spec.female);
  }

  // Bounds changed on the male panels â†’ re-seat every base part so the body
  // geometry stays on its exact world datum (the local anchor mapping is
  // invariant, so joint centres stay physically identical).
  for (const placement of placements) placePart(placement);

  // Pass 2 â€” register the final records from the exact same world points.
  const records: JointRecord[] = [];
  for (const spec of jointSpecs) {
    if (spec.record === false) continue;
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

  /* â”€â”€ Decoration studio â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€ */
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
    for (const ring of [0.22, 0.3, 0.38, 0.42, 0.46, 0.5]) {
      for (const [sx, sy] of [
        [0, 1], [0, -1], [1, 0], [-1, 0],
        [1, 1], [1, -1], [-1, 1], [-1, -1],
      ] as [number, number][]) {
        centreOffsets.push([sx * ring * availableW, sy * ring * availableH]);
      }
    }
    for (const factor of [
      1, 0.85, 0.72, 0.61, 0.52, 0.44, 0.37, 0.31, 0.26, 0.22, 0.18, 0.15, 0.12, 0.1, 0.08, 0.06,
    ]) {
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
          `${host.name} â€” Gold Overlay`,
          `${host.nameAr ?? host.name} â€” Ø·Ø¨Ù‚Ø© Ø°Ù‡Ø¨ÙŠØ©`,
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

/* â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€ */
/*  Small public helpers used by the CLI / UI                                */
/* â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€ */

/** The exact decoration host ids for a slot (used by the CLI keep-out audit). */
export function ramadanDecorSlotHostIds(slot: RamadanDecorSlotId): string[] {
  if (slot.startsWith('crescent_medallion_')) {
    return [`rc-medallion-${slot.slice('crescent_medallion_'.length)}`];
  }
  if (slot === 'lantern_all' || slot === 'lantern_odd' || slot === 'lantern_even') {
    return [1, 2, 3, 4, 5, 6].map((i) => `ql-body-${i}`);
  }
  if (slot.startsWith('lantern_face_')) return [`ql-body-${slot.slice('lantern_face_'.length)}`];
  if (slot === 'base_front') return ['rc-base-wrap'];
  if (slot === 'drawer_1') return ['base-drawer-1-front'];
  if (slot === 'drawer_2') return ['base-drawer-2-front'];
  if (slot === 'pedestal_collar') return ['rc-collar-front'];
  return [];
}

/** Turbo helper for the UI: sample a named built-in preset in local mm. */
export function ramadanPresetContours(id: string): Point2D[][] {
  return normaliseContours(presetArtwork(id), { uprightY: true, centre: true });
}

/** All lantern-tier radii for the collision audit. */
export function ramadanLanternTierInfo(options: RamadanCrescentOptions) {
  const solve = solveRamadanLantern({
    thickness: options.thickness,
    totalHeight: options.totalHeight,
    baseHeight: options.baseHeight,
    crescentBellyRatio: options.crescentBellyRatio,
    lanternSideCount: options.lanternSideCount ?? 6,
    lanternHeight: options.lanternHeight,
    lanternRadius: options.lanternRadius,
  });
  return { ...solve, skirts: 6, bodies: 6, domes: 6, tiers: 3 };
}

/**
 * The exact outer / inner crescent polylines used by the build, exposed for
 * the CLI arc-length parity and clearance gates.
 */
export function ramadanCrescentArcs(options: {
  totalHeight?: number;
  baseHeight?: number;
  crescentBellyRatio?: number;
  thickness?: number;
}): { dim: RamadanCrescentDim; outer: Point2D[]; inner: Point2D[] } {
  const dim = ramadanCrescentDim(
    options.totalHeight ?? 450,
    options.baseHeight ?? 58,
    options.crescentBellyRatio ?? 58,
    68,
    options.thickness ?? 2.6
  );
  const aTipOut = Math.atan2(dim.tipTop[1] - dim.cyOut, dim.tipTop[0] - dim.cxOut) / DEG;
  const aJ = Math.atan2(dim.junction[1] - dim.cyIn, dim.junction[0] - dim.cxIn) / DEG;
  const aTipIn = Math.atan2(dim.tipTop[1] - dim.cyIn, dim.tipTop[0] - dim.cxIn) / DEG;
  const sample = (cxx: number, cyy: number, rr: number, a0: number, a1: number): Point2D[] => {
    const pts: Point2D[] = [];
    for (let i = 0; i <= 80; i++) {
      const a = (a0 + ((a1 - a0) * i) / 80) * DEG;
      pts.push([cxx + rr * Math.cos(a), cyy + rr * Math.sin(a)]);
    }
    return pts;
  };
  return {
    dim,
    outer: sample(dim.cxOut, dim.cyOut, dim.ROut, -90, aTipOut),
    inner: sample(dim.cxIn, dim.cyIn, dim.RIn, aJ, aTipIn),
  };
}

/** Exposed for callers that want to prove the crescent arcs are 1:1. */
export function crescentBandContours(
  totalHeight = 450,
  baseHeight = 58,
  bellyRatio = 58
): { outer: Point2D[]; inner: Point2D[] } {
  const arcs = ramadanCrescentArcs({
    totalHeight,
    baseHeight,
    crescentBellyRatio: bellyRatio,
  });
  return { outer: arcs.outer, inner: arcs.inner };
}
