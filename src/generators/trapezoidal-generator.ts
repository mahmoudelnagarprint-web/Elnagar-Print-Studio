/**
 * Trapezoidal Box Generator (Task 4 variant 1).
 *
 * Independent front/back wall heights with mathematically exact sloped
 * left/right walls and a sloped lid resting on the exact slope plane:
 *
 *   Hb      back wall height (the box height H)
 *   Hf      front wall height (derived, < Hb)
 *   ΔH      = Hb − Hf, slope angle α = atan(ΔH / D)
 *   slope   the plane through both wall tops: y(z) = Hf + (D/2 − z)·tan(α)
 *   lid     flat plate W × √(D² + ΔH²), rotated by (α − 90°) about X so its
 *           underside lies exactly on the slope plane
 *
 * All joints reuse the verified Task 2 conventions verbatim: the bottom plate
 * carries tabs through every wall band, A-walls keep fingers at the vertical
 * seam spans and B-walls cut the complementary slots — here the left/right
 * walls use the front seam spans on one edge and the back seam spans on the
 * other, because their vertical edges genuinely have two different lengths.
 */

import type { Part2D, Point2D } from '../engine-2d/types';
import type { GeneratorParams } from './index';
import {
  FingerJointSolver,
  rectPoints,
  unionPolygons,
  toPath
} from '../engine-2d/joint-solver';
import { subtractPolys } from '../engine-2d/variant-kit';
import { fingerWallCuts } from '../engine-2d/joint-export-core';
import { resolveJoineryConfig } from '../engine-2d/joinery-engine';

type Span = { start: number; end: number };

/** Standard Task 2 bottom plate: inner rectangle + tabs through all wall bands. */
function buildPlate(W: number, D: number, t: number, xs: Span[], ys: Span[]): Point2D[] {
  const rects: Point2D[][] = [rectPoints(t, t, W - 2 * t, D - 2 * t)];
  for (const s of xs) {
    const w = s.end - s.start;
    rects.push(rectPoints(s.start, 0, w, t));
    rects.push(rectPoints(s.start, D - t, w, t));
  }
  for (const s of ys) {
    const w = s.end - s.start;
    rects.push(rectPoints(0, s.start, t, w));
    rects.push(rectPoints(W - t, s.start, t, w));
  }
  return unionPolygons(rects.map(toPath));
}

/**
 * A wall in local [0..length, 0..height].
 * `roleA` keeps finger material at the vertical seam spans; `roleB` cuts the
 * complementary slots. `leftSpans` / `rightSpans` allow the two vertical edges
 * to have different seam patterns (required for the sloped side walls).
 */
function buildWallPanel(
  length: number,
  height: number,
  t: number,
  clearance: number,
  roleA: boolean,
  bottom: Span[],
  leftSpans: Span[],
  rightSpans: Span[],
  outline?: Point2D[]
): Point2D[] {
  const outer = outline ?? rectPoints(0, 0, length, height);
  // All joint cuts from the joint-export-core: slot/seam depths are EXACTLY
  // the material thickness, clearance only widens slots. The trapezoid walls
  // carry different finger spans at the slanted start/end seams.
  const cuts = fingerWallCuts({
    length,
    height,
    thickness: t,
    clearance,
    seamRole: roleA ? 'A' : 'B',
    bottomSpans: bottom,
    topSpans: null,
    seamSpans: leftSpans,
    seamSpansEnd: rightSpans,
  }).map((rc) => rectPoints(rc.x, rc.y, rc.w, rc.h));

  return subtractPolys(outer, cuts);
}

export function trapezoidalGenerator(params: GeneratorParams): Part2D[] {
  const { width: W, depth: D, height: H, thickness: t, fingerWidth, fingerCount, clearance, hasLid } = params;

  if (!(W > 4 * t) || !(D > 4 * t) || !(H > 4 * t)) {
    throw new Error('Trapezoidal box dimensions must exceed four times the material thickness.');
  }

  const Hb = H;
  const Hf = Math.min(Math.max(3 * t, Math.round(H * 0.55)), H - 2 * t);
  const dH = Hb - Hf;
  const slope = Math.sqrt(D * D + dH * dH);
  const alpha = Math.atan2(dH, D);

  const xs = FingerJointSolver.calculateFingerSpans({
    edgeLength: W, materialThickness: t, targetFingerWidth: fingerWidth, fingerCount, maleStarts: true,
    joinery: params.joinery
  });
  const ys = FingerJointSolver.calculateFingerSpans({
    edgeLength: D, materialThickness: t, targetFingerWidth: fingerWidth, fingerCount, maleStarts: true,
    joinery: params.joinery
  });
  const zsF = FingerJointSolver.calculateFingerSpans({
    edgeLength: Hf, materialThickness: t, targetFingerWidth: fingerWidth, fingerCount, maleStarts: true,
    joinery: params.joinery
  });
  const zsB = FingerJointSolver.calculateFingerSpans({
    edgeLength: Hb, materialThickness: t, targetFingerWidth: fingerWidth, fingerCount, maleStarts: true,
    joinery: params.joinery
  });
  // Live SmartJoineryEngine configuration: the resolved clearance drives every
  // slot/seam widening below; without `joinery` the legacy parameter is used
  // byte-identically.
  const config = params.joinery
    ? resolveJoineryConfig({ joinery: params.joinery, thickness: t, fingerWidth, fingerCount, clearance })
    : null;
  const c = config ? config.clearance : Math.max(0, clearance);

  const parts: Part2D[] = [];

  parts.push({
    id: 'panel-bottom',
    name: 'Trapezoidal Bottom',
    nameAr: 'قاعدة الصندوق المائل',
    materialThickness: t,
    contours: [{ id: 'panel-bottom-outer', points: buildPlate(W, D, t, xs, ys), isHole: false, closed: true, layer: 'cut' }],
    bounds: { minX: 0, minY: 0, maxX: W, maxY: D, width: W, height: D },
    assemblyTransform: {
      position: [0, -(Hb - t) / 2, 0],
      rotation: [-Math.PI / 2, 0, 0],
      normal: [0, -1, 0]
    }
  });

  const frontPoly = buildWallPanel(W, Hf, t, c, true, xs, zsF, zsF);
  parts.push({
    id: 'panel-front',
    name: 'Front Wall (Low)',
    nameAr: 'الجدار الأمامي المنخفض',
    materialThickness: t,
    contours: [{ id: 'panel-front-outer', points: frontPoly, isHole: false, closed: true, layer: 'cut' }],
    bounds: { minX: 0, minY: 0, maxX: W, maxY: Hf, width: W, height: Hf },
    assemblyTransform: {
      position: [0, (Hf - Hb) / 2, (D - t) / 2],
      rotation: [0, 0, 0],
      normal: [0, 0, 1]
    }
  });

  const backPoly = buildWallPanel(W, Hb, t, c, true, xs, zsB, zsB);
  parts.push({
    id: 'panel-back',
    name: 'Back Wall (Tall)',
    nameAr: 'الجدار الخلفي المرتفع',
    materialThickness: t,
    contours: [{ id: 'panel-back-outer', points: backPoly, isHole: false, closed: true, layer: 'cut' }],
    bounds: { minX: 0, minY: 0, maxX: W, maxY: Hb, width: W, height: Hb },
    assemblyTransform: {
      position: [0, 0, -(D - t) / 2],
      rotation: [0, Math.PI, 0],
      normal: [0, 0, -1]
    }
  });

  // Left wall: local x runs front (0) → back (D); heights Hf at the front and
  // Hb at the back. Rotation [0, π/2, 0] maps local x → world −z.
  const leftOutline: Point2D[] = [[0, 0], [D, 0], [D, Hb], [0, Hf]];
  const leftPoly = buildWallPanel(D, Hb, t, c, false, ys, zsF, zsB, leftOutline);
  parts.push({
    id: 'panel-left',
    name: 'Left Wall (Sloped)',
    nameAr: 'الجدار الأيسر المائل',
    materialThickness: t,
    contours: [{ id: 'panel-left-outer', points: leftPoly, isHole: false, closed: true, layer: 'cut' }],
    bounds: { minX: 0, minY: 0, maxX: D, maxY: Hb, width: D, height: Hb },
    assemblyTransform: {
      position: [-(W - t) / 2, 0, 0],
      rotation: [0, Math.PI / 2, 0],
      normal: [-1, 0, 0]
    }
  });

  // Right wall mirrors the left one: local x=0 is the back end so that
  // rotation [0, −π/2, 0] maps local x → world +z.
  const rightOutline: Point2D[] = [[0, 0], [D, 0], [D, Hf], [0, Hb]];
  const rightPoly = buildWallPanel(D, Hb, t, c, false, ys, zsB, zsF, rightOutline);
  parts.push({
    id: 'panel-right',
    name: 'Right Wall (Sloped)',
    nameAr: 'الجدار الأيمن المائل',
    materialThickness: t,
    contours: [{ id: 'panel-right-outer', points: rightPoly, isHole: false, closed: true, layer: 'cut' }],
    bounds: { minX: 0, minY: 0, maxX: D, maxY: Hb, width: D, height: Hb },
    assemblyTransform: {
      position: [(W - t) / 2, 0, 0],
      rotation: [0, -Math.PI / 2, 0],
      normal: [1, 0, 0]
    }
  });

  if (hasLid) {
    // Flat sloped lid: its underside lies exactly on the slope plane through
    // both wall tops, so the assembled lid touches every wall top without
    // intersecting anything.
    const lidPoly = rectPoints(0, 0, W, slope);
    const cy = (Hf + Hb) / 2;
    const normal: [number, number, number] = [0, Math.cos(alpha), Math.sin(alpha)];
    parts.push({
      id: 'panel-top',
      name: 'Sloped Lid',
      nameAr: 'الغطاء المائل',
      materialThickness: t,
      contours: [{ id: 'panel-top-outer', points: lidPoly, isHole: false, closed: true, layer: 'cut' }],
      bounds: { minX: 0, minY: 0, maxX: W, maxY: slope, width: W, height: slope },
      assemblyTransform: {
        position: [0, cy + (t / 2) * Math.cos(alpha), (t / 2) * Math.sin(alpha)],
        rotation: [alpha - Math.PI / 2, 0, 0],
        normal,
        kinematics: {
          type: 'hinge',
          origin: [0, Hb + (t / 2) * Math.cos(alpha), (t / 2) * Math.sin(alpha) - D / 2],
          axis: [1, 0, 0],
          openAngle: Math.PI / 2 + alpha
        }
      }
    });
  }

  return parts;
}

/** Slope plane height at world z (exported for the verifier). */
export function slopePlaneYAt(z: number, D: number, Hf: number, Hb: number): number {
  return Hf + (D / 2 - z) * ((Hb - Hf) / D);
}
