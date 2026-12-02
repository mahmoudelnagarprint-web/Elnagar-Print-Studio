/**
 * Hinge-Box Core (Task 4 variant 3) — shared by the Eye-Hinge and the
 * Integrated Finger-Hinge generators.
 *
 * Geometry contract (every relation below was derived, not guessed):
 *
 *  Hinge axis  A = (y, z) = (H/2 + t, −D/2) — the lid's back-top edge.
 *  The closed lid rests ON TOP of the walls (y ∈ [H/2, H/2+t]). Rotating the
 *  lid by −φ about A maps a lid point (Δy, Δz) to
 *      (Δy cos φ + Δz sin φ, −Δy sin φ + Δz cos φ),
 *  so every lid point with Δz ≥ 0 keeps Δy' ≥ Δy ≥ −t. The back wall is
 *  notched below y = H/2 − 0.25t − c/2 (Δy' ≤ −1.25t − c/2), hence the lid
 *  sweeps strictly above the wall for all φ ∈ (0°, 90°] — the pivot is
 *  collision-free by construction, no relief chamfers needed.
 *
 *  Axle/pin    static octagonal rod along X through A. Its bearings are the
 *              ONLY panels perpendicular to X: the side walls. Each side wall
 *              carries a raised pad at its back-top corner with a circular
 *              bore (r = rPin + c/2). The back wall is notched under the pin
 *              and under the clevis tabs.
 *
 *  Clevis tabs two separate plates (one per hinge side, t thick along X),
 *              each a knuckle disc/square around the pin with a downward
 *              tenon that seats in a mortise cut through the lid. Eye style =
 *              round knuckle, finger style = square knuckle. Tabs carry the
 *              same hinge kinematics as the lid, so they rotate with it.
 *
 *  Clearances  every rotating radius stays ≥ c away from notched material:
 *              tab outer radius R_t, wall notch radius R_t + c, lid reliefs
 *              R_t + 2c (tabs) / rPin + c (pin) / 3t + c (side pads).
 */

import type { Part2D, Point2D, Contour2D } from '../engine-2d/types';
import type { GeneratorParams } from './index';
import {
  FingerJointSolver,
  rectPoints,
  unionPolygons,
  subtractPolygon,
  toPath,
} from '../engine-2d/joint-solver';
import { subtractPolys } from '../engine-2d/variant-kit';
import { circleHole, circlePoints, makePart } from '../engine-2d/variant-kit';
import { fingerWallCuts } from '../engine-2d/joint-export-core';
import { resolveJoineryConfig } from '../engine-2d/joinery-engine';

export type HingeStyle = 'eye' | 'finger';

interface Spans {
  start: number;
  end: number;
}

export function buildHingeBox(params: GeneratorParams, style: HingeStyle): Part2D[] {
  const { width: W, depth: D, height: H, thickness: t, fingerWidth, fingerCount, clearance, hasLid = true } = params;

  if (!(W > 10 * t) || !(D > 4 * t) || !(H > 6 * t)) {
    throw new Error(`Hinge box dimensions must be large enough for a ${t} mm hinge.`);
  }

  // Live SmartJoineryEngine configuration: the resolved clearance drives every
  // slot/seam widening below; without `joinery` the legacy parameter is used
  // byte-identically.
  const config = params.joinery
    ? resolveJoineryConfig({ joinery: params.joinery, thickness: t, fingerWidth, fingerCount, clearance })
    : null;
  const c = config ? config.clearance : Math.max(0, clearance);
  const axle = 2.5 * t;
  const rPin = axle / 2 - c / 2;      // pin radius
  const rBore = axle / 2 + c / 2;     // 1.25t: clevis + bearing bores
  const rTab = rBore + 0.5 * t;       // 1.75t: clevis outer radius
  const rTabSq = rTab * Math.SQRT2;   // finger style: square half-diagonal
  const rTabOut = style === 'eye' ? rTab : rTabSq;
  const axisY = H / 2 + t;
  const axisZ = -D / 2;
  const tabXs = [-W / 4, W / 4];
  // Clevis tenon: a horizontal bar in the lid's slab (Δy ∈ [−t, 0]) reaching
  // from the knuckle ring forward into a mortise cut t deep through the lid.
  // In tab-local coords x_l = −Δz, so the bar runs to negative x_l.
  const tenonStart = rBore;                 // stays clear of the bore
  const tenonEnd = rTab + 2 * c + t;        // t deep into the lid material
  const mortiseHalfW = t / 2 + c / 2;       // tab is t thick along X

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
    // Joint cuts from the joint-export-core (depths exactly t). The hinge lid
    // has no top plate-entry slots — its custom topCuts are appended below.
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
    name: 'Hinge Box Bottom',
    nameAr: 'قاعدة الصندوق المفصلي',
    materialThickness: t,
    contours: [{ id: 'panel-bottom-outer', points: buildPlate(), isHole: false, closed: true, layer: 'cut' }],
    bounds: { minX: 0, minY: 0, maxX: W, maxY: D, width: W, height: D },
    assemblyTransform: { position: [0, -(H - t) / 2, 0], rotation: [-Math.PI / 2, 0, 0], normal: [0, -1, 0] }
  });

  const frontPoly = buildWall(W, true, xs, zs, []);
  parts.push({
    id: 'panel-front',
    name: 'Front Wall',
    nameAr: 'الجدار الأمامي',
    materialThickness: t,
    contours: [{ id: 'panel-front-outer', points: frontPoly, isHole: false, closed: true, layer: 'cut' }],
    bounds: { minX: 0, minY: 0, maxX: W, maxY: H, width: W, height: H },
    assemblyTransform: { position: [0, 0, (D - t) / 2], rotation: [0, 0, 0], normal: [0, 0, 1] }
  });

  // Side walls with bearing pads at the back-top corner. Local x runs
  // front(0) → back(D) on the left wall (rotation [0, π/2, 0]) and is mirrored
  // on the right wall (rotation [0, −π/2, 0]); the pad is symmetric in z.
  // Without a lid the pads (and their axle bores) are omitted so the wall tops
  // stay perfectly flat.
  const padW = 2 * (rBore + 0.75 * t); // 4t total pad size around the bore
  for (const [id, name, nameAr, pos, rot, norm] of [
    ['panel-left', 'Left Wall (Bearing)', 'الجدار الأيسر (محور)', [-(W - t) / 2, 0, 0], [0, Math.PI / 2, 0], [-1, 0, 0]],
    ['panel-right', 'Right Wall (Bearing)', 'الجدار الأيمن (محور)', [(W - t) / 2, 0, 0], [0, -Math.PI / 2, 0], [1, 0, 0]]
  ] as const) {
    const contours: Part2D['contours'] = [];
    let maxX = D;
    let maxY = H;
    if (hasLid) {
      // Pad: square 4t × 4t centred on (D, H + t) local, unioned with the wall.
      const padCx = D;
      const padCy = H + t;
      const rects: Point2D[][] = [
        rectPoints(0, 0, D, H),
        rectPoints(padCx - padW / 2, padCy - padW / 2, padW, padW)
      ];
      const outer = unionPolygons(rects.map(toPath));
      contours.push({ id: `${id}-outer`, points: outer, isHole: false, closed: true, layer: 'cut' });
      contours.push(circleHole(`${id}-axle-bore`, padCx, padCy, rBore, 40));
      maxX = padCx + padW / 2;
      maxY = padCy + padW / 2;
    } else {
      contours.push({ id: `${id}-outer`, points: rectPoints(0, 0, D, H), isHole: false, closed: true, layer: 'cut' });
    }
    parts.push({
      id, name, nameAr,
      materialThickness: t,
      contours,
      bounds: {
        minX: 0, minY: 0,
        maxX, maxY,
        width: maxX, height: maxY
      },
      assemblyTransform: {
        position: pos as [number, number, number],
        rotation: rot as [number, number, number],
        normal: norm as [number, number, number]
      }
    });
  }

  // Back wall: verified A-panel + pin channel + clevis clearance notches.
  // Local x mirrors world x (rotation [0, π, 0]).
  const wl = (wx: number) => W / 2 - wx;
  const notchGeneral = 0.25 * t + c / 2;            // under the pin
  const notchTab = rTabOut + c;                      // under the clevis sweep
  const notchPad = t + c;                            // under the side-wall pads
  const backCuts: Point2D[][] = [];
  if (hasLid) {
    // Full-width pin channel, open to the top edge.
    backCuts.push(rectPoints(-1, H - notchGeneral, W + 2, notchGeneral + 1));
    for (const xt of tabXs) {
      backCuts.push(rectPoints(wl(xt) - rTabOut - c, H - notchTab, 2 * (rTabOut + c), notchTab + 1));
    }
    for (const wx of [-W / 2 + t / 2, W / 2 - t / 2]) {
      backCuts.push(rectPoints(wl(wx) - t, H - notchPad, 2 * t, notchPad + 1));
    }
  }
  const backPoly = buildWall(W, true, xs, zs, backCuts);
  parts.push({
    id: 'panel-back',
    name: 'Back Wall (Hinge)',
    nameAr: 'الجدار الخلفي (المفصلة)',
    materialThickness: t,
    contours: [{ id: 'panel-back-outer', points: backPoly, isHole: false, closed: true, layer: 'cut' }],
    bounds: { minX: 0, minY: 0, maxX: W, maxY: H, width: W, height: H },
    assemblyTransform: { position: [0, 0, -(D - t) / 2], rotation: [0, Math.PI, 0], normal: [0, 0, -1] }
  });

  if (hasLid) {
    // Hinged lid: stepped back reliefs + clevis mortises.
    const lidCuts: Point2D[][] = [
      // Pin relief across the full width (rPin + c deep from the back edge).
      rectPoints(-1, D - (rPin + c), W + 2, rPin + c + 1)
    ];
    for (const xt of tabXs) {
      // Clevis relief (rTab + 2c deep) — the tab rotates inside this void.
      lidCuts.push(rectPoints(xt + W / 2 - rTab - 2 * c, D - (rTab + 2 * c), 2 * (rTab + 2 * c), rTab + 2 * c + 1));
      // Mortise for the clevis tenon (t deep, tenon width + clearance).
      lidCuts.push(rectPoints(
        xt + W / 2 - mortiseHalfW,
        D - (rTab + 2 * c) - t - c,
        2 * mortiseHalfW,
        t + c + 1
      ));
    }
    for (const wx of [-W / 2 + t / 2, W / 2 - t / 2]) {
      // Side-pad relief (3t + c deep) so the closed lid clears the pads.
      lidCuts.push(rectPoints(wx + W / 2 - t, D - (3 * t + c), 2 * t, 3 * t + c + 1));
    }
    const lidPoly = subtractPolys(rectPoints(0, 0, W, D), lidCuts);
    parts.push({
      id: 'lid-hinged',
      name: style === 'eye' ? 'Eye Hinge Lid' : 'Finger Hinge Lid',
      nameAr: style === 'eye' ? 'غطاء بمفصلة عين' : 'غطاء بمفصلة أصابع',
      materialThickness: t,
      contours: [{ id: 'lid-hinged-outer', points: lidPoly, isHole: false, closed: true, layer: 'cut' }],
      bounds: { minX: 0, minY: 0, maxX: W, maxY: D, width: W, height: D },
      assemblyTransform: {
        position: [0, (H + t) / 2, 0],
        rotation: [-Math.PI / 2, 0, 0],
        normal: [0, 1, 0],
        kinematics: { type: 'hinge', origin: [0, axisY, axisZ], axis: [1, 0, 0], openAngle: Math.PI / 2 }
      }
    });

    // Clevis tabs: knuckle disc/square around the pin + forward tenon bar.
    // Tab local frame: (x_l, y_l) → world (z, y) via rotation [0, π/2, 0]:
    // world z = axisZ − x_l, world y = axisY + y_l. The tenon bar sits in the
    // lid's slab (y_l ∈ [−t, 0]) and runs forward (−x_l) into the mortise.
    for (let i = 0; i < tabXs.length; i++) {
      const xt = tabXs[i];
      const side = i === 0 ? 'l' : 'r';
      const knuckle: Point2D[] = style === 'eye'
        ? circlePoints(0, 0, rTab, 40)
        : rectPoints(-rTab, -rTab, 2 * rTab, 2 * rTab);
      const tenonBar = rectPoints(-(tenonEnd), -t, tenonEnd - tenonStart, t);
      const tabOuter = unionPolygons([knuckle, tenonBar].map((pts) => toPath(pts)));
      const tab = makePart(
        `clevis-${side}`,
        style === 'eye' ? `Eye Clevis ${side.toUpperCase()}` : `Finger Clevis ${side.toUpperCase()}`,
        style === 'eye' ? `رابط عين ${side === 'l' ? 'أيسر' : 'أيمن'}` : `رابط أصبع ${side === 'l' ? 'أيسر' : 'أيمن'}`,
        t,
        [tabOuter],
        [circleHole(`clevis-${side}-bore`, 0, 0, rBore, 40)],
        {
          position: [xt, axisY, axisZ],
          rotation: [0, Math.PI / 2, 0],
          normal: [0, 1, 0],
          kinematics: { type: 'hinge', origin: [0, axisY, axisZ], axis: [1, 0, 0], openAngle: Math.PI / 2 }
        }
      );
      parts.push(tab);
    }

    // Static axle pin: octagonal rod along X, wall to wall.
    const oct: Point2D[] = [];
    for (let i = 0; i < 8; i++) {
      const a = Math.PI / 8 + (i * Math.PI) / 4;
      oct.push([rPin * Math.cos(a), rPin * Math.sin(a)]);
    }
    parts.push({
      id: 'hinge-pin',
      name: 'Hinge Axle',
      nameAr: 'محور المفصلة',
      materialThickness: t,
      contours: [{ id: 'hinge-pin-outer', points: oct, isHole: false, closed: true, layer: 'cut' }],
      bounds: { minX: -rPin, minY: -rPin, maxX: rPin, maxY: rPin, width: 2 * rPin, height: 2 * rPin },
      extrudeDepth: W,
      assemblyTransform: { position: [0, axisY, axisZ], rotation: [0, Math.PI / 2, 0], normal: [0, 1, 0] }
    });
  }

  return parts;
}
