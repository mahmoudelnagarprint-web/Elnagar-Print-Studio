/**
 * Flex Living-Hinge Box Generator (Task 4 variant 4b).
 *
 * Four rigid walls are joined by four living-hinge corner strips that wrap
 * 90° around rounded corners. The bend follows the exact arc-length law
 *
 *      L = r · θ        (θ = π/2 per corner)
 *
 * and each strip carries the proven boxes.py FlexEdge lattice: alternating
 * vertical slit segments from the two long edges, spaced `dist` apart, with
 * `connection` webs between segments and `sections` per edge, so the strip
 * bends in K facets about a vertical axis through the corner centre.
 *
 * Corner centres sit at (±(W/2 − t/2 − r), ±(D/2 − t/2 − r)); the bottom
 * plate is a rounded rectangle whose corner arcs coincide exactly with the
 * strips' inner faces (radius r − t/2 around the same centres), and the lid's
 * corner arcs coincide with the strips' outer faces (radius r + t/2).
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
import { roundedRectPoints } from '../engine-2d/variant-kit';
import { fingerWallCuts, seamCuts } from '../engine-2d/joint-export-core';
import { resolveJoineryConfig } from '../engine-2d/joinery-engine';

interface Spans {
  start: number;
  end: number;
}

const SLIT_W = 0.5; // nominal slit width before kerf compensation

/**
 * FlexEdge lattice (boxes.py port): alternating vertical slit segments.
 * Returns the slit rectangles to subtract from the flat strip [0..L, 0..H].
 */
function flexSlitRects(L: number, H: number, t: number): Point2D[][] {
  const dist = 2 * t;
  const connection = 0.8 * t;
  const width = t;
  const lines = Math.floor(L / dist);
  if (lines < 2) return [];
  const leftover = L - lines * dist;
  const sections = Math.max(Math.floor((H - connection) / width), 1);
  const sheight = (H - connection) / sections - connection;
  const rects: Point2D[][] = [];
  for (let i = 1; i < lines; i++) {
    const pos = i * dist + leftover / 2;
    const x0 = pos - SLIT_W / 2;
    const fromBottom = i % 2 === 1;
    const segs: [number, number][] = [[0, connection + sheight]];
    for (let j = 0; j < (sections - 1) / 2; j++) {
      segs.push([(2 * j + 1) * (sheight + connection), (2 * j + 3) * (sheight + connection)]);
    }
    for (const [y1, y2] of segs) {
      const a = fromBottom ? y1 : H - y2;
      rects.push(rectPoints(x0, a, SLIT_W, y2 - y1));
    }
  }
  return rects;
}

export function flexBoxGenerator(params: GeneratorParams): Part2D[] {
  const { width: W, depth: D, height: H, thickness: t, fingerWidth, fingerCount, clearance, hasLid } = params;

  if (!(W > 8 * t) || !(D > 8 * t) || !(H > 4 * t)) {
    throw new Error('Flex box dimensions must exceed eight times the material thickness.');
  }

  // Live SmartJoineryEngine configuration: the resolved clearance drives every
  // slot/seam widening below; without `joinery` the legacy parameter is used
  // byte-identically.
  const config = params.joinery
    ? resolveJoineryConfig({ joinery: params.joinery, thickness: t, fingerWidth, fingerCount, clearance })
    : null;
  const c = config ? config.clearance : Math.max(0, clearance);
  const r = 6 * t;                    // corner radius (strip centre plane)
  const wallW = W - t - 2 * r;        // front/back wall width
  const wallD = D - t - 2 * r;        // left/right wall width
  if (wallW <= 4 * t || wallD <= 4 * t) {
    throw new Error('Flex box is too small for its living-hinge corners.');
  }
  const L = (r * Math.PI) / 2;        // strip length: exactly r·θ with θ = π/2

  const ws = FingerJointSolver.calculateFingerSpans({
    edgeLength: wallW, materialThickness: t, targetFingerWidth: fingerWidth, fingerCount, maleStarts: true,
    joinery: params.joinery
  });
  const ds = FingerJointSolver.calculateFingerSpans({
    edgeLength: wallD, materialThickness: t, targetFingerWidth: fingerWidth, fingerCount, maleStarts: true,
    joinery: params.joinery
  });
  const vs = FingerJointSolver.calculateFingerSpans({
    edgeLength: H, materialThickness: t, targetFingerWidth: fingerWidth, fingerCount, maleStarts: true,
    joinery: params.joinery
  });

  const parts: Part2D[] = [];
  const pushPart = (
    id: string, name: string, nameAr: string,
    contours: Point2D[][],
    holes: { id: string; points: Point2D[] }[],
    w: number, h: number,
    position: [number, number, number],
    rotation: [number, number, number],
    normal: [number, number, number],
    bend?: { cx: number; cz: number; y: number; radius: number; startDeg: number; sweepDeg: number; facets: number }
  ) => {
    parts.push({
      id, name, nameAr,
      materialThickness: t,
      contours: [
        ...contours.map((pts, i): Contour2D => ({ id: `${id}-outer${i > 0 ? `-${i}` : ''}`, points: pts, isHole: false, closed: true, layer: 'cut' })),
        ...holes.map((h) => ({ ...h, isHole: true, closed: true, layer: 'cut' as const }))
      ],
      bounds: { minX: 0, minY: 0, maxX: w, maxY: h, width: w, height: h },
      assemblyTransform: { position, rotation, normal, ...(bend ? { bend } : {}) }
    });
  };

  // Bottom plate: rounded rectangle + tabs through the wall bands. The lid
  // mirrors the *outer* face of the corner strips (radius r + t/2) so it fully
  // covers the wall tops; using the bottom's inner radius leaves the corner
  // finger slots exposed through the lid.
  const plateArc = r - t / 2;
  const buildPlate = (withTabs: boolean, arcRadius = plateArc): Point2D[] => {
    const rects: Point2D[][] = [roundedRectPoints(t, t, W - 2 * t, D - 2 * t, arcRadius)];
    if (withTabs) {
      for (const s of ws) {
        const w = s.end - s.start;
        const off = (W - 2 * t - 2 * arcRadius - wallW) / 2; // plate edge ↔ wall alignment
        rects.push(rectPoints(t + arcRadius + off + (s.start - 0), 0, w, t + 1));
        rects.push(rectPoints(t + arcRadius + off + s.start, D - t - 1, w, t + 1));
      }
      for (const s of ds) {
        const w = s.end - s.start;
        const off = (D - 2 * t - 2 * arcRadius - wallD) / 2;
        rects.push(rectPoints(0, t + arcRadius + off + s.start, t + 1, w));
        rects.push(rectPoints(W - t - 1, t + arcRadius + off + s.start, t + 1, w));
      }
    }
    return unionPolygons(rects.map(toPath));
  };

  pushPart('panel-bottom', 'Flex Box Bottom', 'قاعدة الصندوق المرن',
    [buildPlate(true)], [], W, D,
    [0, -(H - t) / 2, 0], [-Math.PI / 2, 0, 0], [0, -1, 0]);

  // Rigid walls: A-roles keep fingers at the vertical seam spans. All joint
  // cuts come from the joint-export-core: slot/seam depths are EXACTLY the
  // material thickness, clearance only widens slots.
  const buildWall = (
    length: number,
    bottom: Spans[],
    withTop: boolean
  ): Point2D[] => {
    const outer = rectPoints(0, 0, length, H);
    const cuts = fingerWallCuts({
      length,
      height: H,
      thickness: t,
      clearance: c,
      seamRole: 'A',
      bottomSpans: bottom,
      topSpans: withTop ? bottom : null,
      seamSpans: vs,
    }).map((rc) => rectPoints(rc.x, rc.y, rc.w, rc.h));
    return subtractPolys(outer, cuts);
  };

  pushPart('panel-front', 'Flex Box Front Wall', 'الجدار الأمامي المرن',
    [buildWall(wallW, ws, hasLid)], [], wallW, H,
    [0, 0, (D - t) / 2], [0, 0, 0], [0, 0, 1]);
  pushPart('panel-back', 'Flex Box Back Wall', 'الجدار الخلفي المرن',
    [buildWall(wallW, ws, hasLid)], [], wallW, H,
    [0, 0, -(D - t) / 2], [0, Math.PI, 0], [0, 0, -1]);
  pushPart('panel-left', 'Flex Box Left Wall', 'الجدار الأيسر المرن',
    [buildWall(wallD, ds, hasLid)], [], wallD, H,
    [-(W - t) / 2, 0, 0], [0, Math.PI / 2, 0], [-1, 0, 0]);
  pushPart('panel-right', 'Flex Box Right Wall', 'الجدار الأيمن المرن',
    [buildWall(wallD, ds, hasLid)], [], wallD, H,
    [(W - t) / 2, 0, 0], [0, -Math.PI / 2, 0], [1, 0, 0]);

  // Four living-hinge corner strips: B-roles cut slots for the wall fingers.
  const buildStrip = (): Point2D[] => {
    const outer = rectPoints(0, 0, L, H);
    const cuts: Point2D[][] = [...flexSlitRects(L, H, t)];
    for (const edge of ['start', 'end'] as const) {
      for (const rc of seamCuts('B', vs, {
        panelLength: L,
        height: H,
        thickness: t,
        clearance: c,
        edge,
      })) {
        cuts.push(rectPoints(rc.x, rc.y, rc.w, rc.h));
      }
    }
    return subtractPolys(outer, cuts);
  };
  const stripPoly = buildStrip();
  const cx = W / 2 - t / 2 - r;
  const cz = D / 2 - t / 2 - r;
  const FACETS = 6;
  const corners: { id: string; name: string; nameAr: string; cx: number; cz: number; startDeg: number; normal: [number, number, number] }[] = [
    { id: 'strip-fr', name: 'Flex Corner (Front-Right)', nameAr: 'زاوية مرنة (أمامية يمنى)', cx, cz, startDeg: 0, normal: [1, 0, 1] },
    { id: 'strip-rb', name: 'Flex Corner (Right-Back)', nameAr: 'زاوية مرنة (يمنى خلفية)', cx, cz: -cz, startDeg: 180, normal: [1, 0, -1] },
    { id: 'strip-bl', name: 'Flex Corner (Back-Left)', nameAr: 'زاوية مرنة (خلفية يسرى)', cx: -cx, cz: -cz, startDeg: 180, normal: [-1, 0, -1] },
    { id: 'strip-lf', name: 'Flex Corner (Left-Front)', nameAr: 'زاوية مرنة (يسرى أمامية)', cx: -cx, cz, startDeg: 0, normal: [-1, 0, 1] }
  ];
  for (const corner of corners) {
    pushPart(
      corner.id, corner.name, corner.nameAr,
      [stripPoly], [], L, H,
      [corner.cx, 0, corner.cz], [0, 0, 0], corner.normal,
      { cx: corner.cx, cz: corner.cz, y: 0, radius: r, startDeg: corner.startDeg, sweepDeg: 90, facets: FACETS }
    );
  }

  if (hasLid) {
    // The lid traces the corner strips' OUTER faces (radius r + t/2) plus tabs
    // reaching the boundary, dropping into the walls' top slots.
    pushPart('panel-top', 'Flex Box Lid', 'غطاء الصندوق المرن',
      [buildPlate(true, r + t / 2)], [], W, D,
      [0, (H - t) / 2, 0], [-Math.PI / 2, 0, 0], [0, 1, 0]);
  }

  return parts;
}
