/**
 * Rounded Corner Box Generator (Task 4 variant 4a).
 *
 * The verified Task 2 six-panel core with genuinely rounded wall-top corners
 * (radius r = 2t, exact flattened arcs on the 1 µm grid) and a matching
 * rounded lid. All finger joints, corner-band partitioning and transforms are
 * byte-identical to the standard box — only the wall top outlines change.
 */

import type { Part2D, Point2D } from '../engine-2d/types';
import type { GeneratorParams } from './index';
import {
  FingerJointSolver,
  rectPoints,
  unionPolygons,
  toPath,
} from '../engine-2d/joint-solver';
import { subtractPolys } from '../engine-2d/variant-kit';
import { arcPoints, roundedRectPoints, cleanPolygon } from '../engine-2d/variant-kit';
import { fingerWallCuts } from '../engine-2d/joint-export-core';
import { resolveJoineryConfig } from '../engine-2d/joinery-engine';

interface Spans {
  start: number;
  end: number;
}

/** Rectangle with the two TOP corners rounded (radius r), CCW. */
function wallWithRoundedTop(length: number, height: number, r: number): Point2D[] {
  const rr = Math.min(r, length / 2 - 1e-6, height / 2 - 1e-6);
  if (rr <= 1e-9) return rectPoints(0, 0, length, height);
  return cleanPolygon([
    ...arcPoints(length - rr, rr, rr, -90, 0, 16),        // bottom-right (square corner)
    [length, height - rr],
    ...arcPoints(length - rr, height - rr, rr, 0, 90, 16),   // top-right arc
    [rr, height],
    ...arcPoints(rr, height - rr, rr, 90, 180, 16),          // top-left arc
    [0, rr]
  ]);
}

export function roundedGenerator(params: GeneratorParams): Part2D[] {
  const { width: W, depth: D, height: H, thickness: t, fingerWidth, fingerCount, clearance, hasLid } = params;

  if (!(W > 4 * t) || !(D > 4 * t) || !(H > 4 * t)) {
    throw new Error('Rounded box dimensions must exceed four times the material thickness.');
  }

  // Live SmartJoineryEngine configuration: the resolved clearance drives every
  // slot/seam widening below; without `joinery` the legacy parameter is used
  // byte-identically.
  const config = params.joinery
    ? resolveJoineryConfig({ joinery: params.joinery, thickness: t, fingerWidth, fingerCount, clearance })
    : null;
  const c = config ? config.clearance : Math.max(0, clearance);
  const r = 2 * t;

  const xs = FingerJointSolver.calculateFingerSpans({
    edgeLength: W, materialThickness: t, targetFingerWidth: fingerWidth, fingerCount, maleStarts: true,
    joinery: params.joinery
  });
  const ys = FingerJointSolver.calculateFingerSpans({
    edgeLength: D, materialThickness: t, targetFingerWidth: fingerWidth, fingerCount, maleStarts: true,
    joinery: params.joinery
  });
  const zs = FingerJointSolver.calculateFingerSpans({
    edgeLength: H, materialThickness: t, targetFingerWidth: fingerWidth, fingerCount, maleStarts: true,
    joinery: params.joinery
  });

  const buildPlate = (withTabs: boolean): Point2D[] => {
    const rects: Point2D[][] = [roundedRectPoints(t, t, W - 2 * t, D - 2 * t, r)];
    if (withTabs) {
      // Tabs overlap the plate by 1 mm so the union never relies on a point
      // contact where a tab meets a rounded arc endpoint.
      for (const s of xs) {
        const w = s.end - s.start;
        rects.push(rectPoints(s.start, 0, w, t + 1));
        rects.push(rectPoints(s.start, D - t - 1, w, t + 1));
      }
      for (const s of ys) {
        const w = s.end - s.start;
        rects.push(rectPoints(0, s.start, t + 1, w));
        rects.push(rectPoints(W - t - 1, s.start, t + 1, w));
      }
    }
    return unionPolygons(rects.map(toPath));
  };

  const buildWall = (
    length: number,
    roleA: boolean,
    bottom: Spans[],
    withTop: boolean
  ): Point2D[] => {
    const outer = wallWithRoundedTop(length, H, r);
    // Joint cuts from the joint-export-core: depths exactly t, clearance
    // only widens slots.
    const cuts = fingerWallCuts({
      length,
      height: H,
      thickness: t,
      clearance: c,
      seamRole: roleA ? 'A' : 'B',
      bottomSpans: bottom,
      topSpans: withTop ? bottom : null,
      seamSpans: zs,
    }).map((rc) => rectPoints(rc.x, rc.y, rc.w, rc.h));
    return subtractPolys(outer, cuts);
  };

  const parts: Part2D[] = [];
  const pushPanel = (
    id: string,
    name: string,
    nameAr: string,
    poly: Point2D[],
    w: number,
    h: number,
    position: [number, number, number],
    rotation: [number, number, number],
    normal: [number, number, number]
  ) => {
    parts.push({
      id, name, nameAr,
      materialThickness: t,
      contours: [{ id: `${id}-outer`, points: poly, isHole: false, closed: true, layer: 'cut' }],
      bounds: { minX: 0, minY: 0, maxX: w, maxY: h, width: w, height: h },
      assemblyTransform: { position, rotation, normal }
    });
  };

  pushPanel('panel-bottom', 'Rounded Bottom', 'القاعدة المدورة', buildPlate(true), W, D,
    [0, -(H - t) / 2, 0], [-Math.PI / 2, 0, 0], [0, -1, 0]);
  pushPanel('panel-front', 'Front Wall (Rounded)', 'الجدار الأمامي المدور', buildWall(W, true, xs, hasLid), W, H,
    [0, 0, (D - t) / 2], [0, 0, 0], [0, 0, 1]);
  pushPanel('panel-back', 'Back Wall (Rounded)', 'الجدار الخلفي المدور', buildWall(W, true, xs, hasLid), W, H,
    [0, 0, -(D - t) / 2], [0, Math.PI, 0], [0, 0, -1]);
  pushPanel('panel-left', 'Left Wall (Rounded)', 'الجدار الأيسر المدور', buildWall(D, false, ys, hasLid), D, H,
    [-(W - t) / 2, 0, 0], [0, Math.PI / 2, 0], [-1, 0, 0]);
  pushPanel('panel-right', 'Right Wall (Rounded)', 'الجدار الأيمن المدور', buildWall(D, false, ys, hasLid), D, H,
    [(W - t) / 2, 0, 0], [0, -Math.PI / 2, 0], [1, 0, 0]);

  if (hasLid) {
    pushPanel('panel-top', 'Rounded Lid', 'الغطاء المدور', buildPlate(true), W, D,
      [0, (H - t) / 2, 0], [-Math.PI / 2, 0, 0], [0, 1, 0]);
  }

  return parts;
}
