/**
 * Sliding Lid Box Generator (Task 4 variant 2).
 *
 * The lid rides in two full-width grooves cut into the top edges of the
 * front/back walls (through the wall thickness, like the classic laser-cut
 * sliding-lid groove) and is retained front-to-back by lipped channels in the
 * side walls. Kinematics slides the lid along +X until it fully clears the box.
 *
 *   groove depth (vertical)  g = t + 2·clearance   (front/back walls)
 *   channel                  same depth, but only across the lid passage —
 *                            side walls keep lips of width t/2 − clearance
 *   lid                      (W + 2·ext) × (D − t), ext = 2·t finger grip
 */

import type { Part2D, Point2D, Contour2D } from '../engine-2d/types';
import type { GeneratorParams } from './index';
import {
  FingerJointSolver,
  rectPoints,
  unionPolygons,
  toPath,
} from '../engine-2d/joint-solver';
import { subtractPolys } from '../engine-2d/variant-kit';
import { circleHole } from '../engine-2d/variant-kit';
import { fingerWallCuts } from '../engine-2d/joint-export-core';
import { resolveJoineryConfig } from '../engine-2d/joinery-engine';

interface Spans {
  start: number;
  end: number;
}

export function slidingLidGenerator(params: GeneratorParams): Part2D[] {
  const { width: W, depth: D, height: H, thickness: t, fingerWidth, fingerCount, clearance } = params;

  if (!(W > 4 * t) || !(D > 4 * t) || !(H > 4 * t)) {
    throw new Error('Sliding lid box dimensions must exceed four times the material thickness.');
  }

  // Live SmartJoineryEngine configuration: the resolved clearance drives every
  // slot/seam widening below; without `joinery` the legacy parameter is used
  // byte-identically.
  const config = params.joinery
    ? resolveJoineryConfig({ joinery: params.joinery, thickness: t, fingerWidth, fingerCount, clearance })
    : null;
  const c = config ? config.clearance : Math.max(0, clearance);
  const grooveDepth = t + 2 * c; // vertical depth of the lid channel
  const ext = 2 * t;             // lid grip overhang each side
  const lidL = W + 2 * ext;      // lid size along the slide direction
  const lidD = D - t;            // lid size across, edges centred in the grooves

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

  const buildPlate = (): Point2D[] => {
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
  };

  const buildWall = (
    length: number,
    roleA: boolean,
    bottom: Spans[],
    vertical: Spans[],
    topCuts: Point2D[][]
  ): Point2D[] => {
    const outer = rectPoints(0, 0, length, H);
    // Joint cuts from the joint-export-core: slot/seam depths are EXACTLY the
    // material thickness, clearance only widens slots. The lid groove is a
    // custom topCuts channel (not a plate-entry slot) and is appended below.
    const jointCuts = fingerWallCuts({
      length,
      height: H,
      thickness: t,
      clearance: c,
      seamRole: roleA ? 'A' : 'B',
      bottomSpans: bottom,
      topSpans: null,
      seamSpans: vertical,
    }).map((rc) => rectPoints(rc.x, rc.y, rc.w, rc.h));
    return subtractPolys(outer, [...jointCuts, ...topCuts]);
  };

  const parts: Part2D[] = [];

  parts.push({
    id: 'panel-bottom',
    name: 'Sliding Lid Bottom',
    nameAr: 'قاعدة الصندوق المنزلق',
    materialThickness: t,
    contours: [{ id: 'panel-bottom-outer', points: buildPlate(), isHole: false, closed: true, layer: 'cut' }],
    bounds: { minX: 0, minY: 0, maxX: W, maxY: D, width: W, height: D },
    assemblyTransform: { position: [0, -(H - t) / 2, 0], rotation: [-Math.PI / 2, 0, 0], normal: [0, -1, 0] }
  });

  // Front/back walls: full-width groove across the top edge (open upward).
  const grooveCut = [rectPoints(-1, H - grooveDepth, W + 2, grooveDepth + 1)];
  for (const [id, name, nameAr, rot, pos, norm] of [
    ['panel-front', 'Front Wall (Grooved)', 'الجدار الأمامي بأخدود', [0, 0, 0], [0, 0, (D - t) / 2], [0, 0, 1]],
    ['panel-back', 'Back Wall (Grooved)', 'الجدار الخلفي بأخدود', [0, Math.PI, 0], [0, 0, -(D - t) / 2], [0, 0, -1]]
  ] as const) {
    const poly = buildWall(W, true, xs, zs, grooveCut);
    parts.push({
      id, name, nameAr,
      materialThickness: t,
      contours: [{ id: `${id}-outer`, points: poly, isHole: false, closed: true, layer: 'cut' }],
      bounds: { minX: 0, minY: 0, maxX: W, maxY: H, width: W, height: H },
      assemblyTransform: {
        position: pos as [number, number, number],
        rotation: rot as [number, number, number],
        normal: norm as [number, number, number]
      }
    });
  }

  // Side walls: channel across the lid passage, lips at both ends.
  // Left wall local x: front(0) → back(D); right wall mirrored (same channel
  // because it is symmetric about the wall centre).
  const chanX0 = t / 2 - c;
  const chanW = D - t + 2 * c;
  const sideCuts = [rectPoints(chanX0, H - grooveDepth, chanW, grooveDepth + 1)];
  for (const [id, name, nameAr, rot, pos, norm] of [
    ['panel-left', 'Left Wall (Lipped)', 'الجدار الأيسر بشفة', [0, Math.PI / 2, 0], [-(W - t) / 2, 0, 0], [-1, 0, 0]],
    ['panel-right', 'Right Wall (Lipped)', 'الجدار الأيمن بشفة', [0, -Math.PI / 2, 0], [(W - t) / 2, 0, 0], [1, 0, 0]]
  ] as const) {
    const poly = buildWall(D, false, ys, zs, sideCuts);
    parts.push({
      id, name, nameAr,
      materialThickness: t,
      contours: [{ id: `${id}-outer`, points: poly, isHole: false, closed: true, layer: 'cut' }],
      bounds: { minX: 0, minY: 0, maxX: D, maxY: H, width: D, height: H },
      assemblyTransform: {
        position: pos as [number, number, number],
        rotation: rot as [number, number, number],
        normal: norm as [number, number, number]
      }
    });
  }

  // Sliding lid: flat plate with a thumb hole near the grip edge.
  const lidOuter = rectPoints(0, 0, lidL, lidD);
  const thumbR = 1.5 * t;
  const thumbCx = lidL - 2.5 * t;
  const thumbCy = lidD / 2;
  const thumbHole: Contour2D = {
    id: 'lid-thumb-hole',
    points: circleHole('lid-thumb-hole', thumbCx, thumbCy, thumbR).points,
    isHole: true,
    closed: true,
    layer: 'cut'
  };
  parts.push({
    id: 'lid-sliding',
    name: 'Sliding Lid',
    nameAr: 'الغطاء المنزلق',
    materialThickness: t,
    contours: [
      { id: 'lid-sliding-outer', points: lidOuter, isHole: false, closed: true, layer: 'cut' },
      thumbHole
    ],
    bounds: { minX: 0, minY: 0, maxX: lidL, maxY: lidD, width: lidL, height: lidD },
    assemblyTransform: {
      position: [0, H / 2 - t / 2 - c, 0],
      rotation: [-Math.PI / 2, 0, 0],
      normal: [0, 1, 0],
      kinematics: {
        type: 'slide',
        axis: [1, 0, 0],
        distance: lidL
      }
    }
  });

  return parts;
}
