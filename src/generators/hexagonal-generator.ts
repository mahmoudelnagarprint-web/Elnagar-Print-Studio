/**
 * Hexagonal Prism Box Generator (Task 4 variant 5).
 *
 * Exact six-sided assembly. With outer across-flats AF = D:
 *
 *   apothem (wall centre planes)  a_c = AF/2 − t/2
 *   side length                   s   = AF/√3
 *   corner partition extent       e   = t·√3/2
 *
 * Corner-band partition (the 120° generalisation of the verified Task 2
 * 90° rule, derived from the band-intersection rhombus): the rhombus where
 * two wall bands cross spans exactly ±e along each wall's tangent, so even
 * walls own both of their corners (width s + 2e, extending e past each
 * vertex) and odd walls retreat at both (width s − 2e). Every corner volume
 * therefore has exactly one owner and the walls interlock with the standard
 * A/B finger pattern (even = A fingers, odd = B slots) along all six seams.
 *
 * Bottom plate and lid are regular hexagons at the walls' inner faces
 * (apothem AF/2 − t) whose side tabs pass through the full wall bands; wall
 * bottom/top slots are cut at the very same side-frame spans, so tabs and
 * slots align by construction. The lid pivots about its back-top edge.
 */

import type { Part2D, Point2D } from '../engine-2d/types';
import type { GeneratorParams } from './index';
import {
  FingerJointSolver,
  rectPoints,
  unionPolygons,
  subtractPolygon,
  toPath,
  boundsOf,
  canonicalOuter
} from '../engine-2d/joint-solver';
import { subtractPolys } from '../engine-2d/variant-kit';
import { cleanPolygon } from '../engine-2d/variant-kit';
import { fingerWallCuts } from '../engine-2d/joint-export-core';
import { resolveJoineryConfig } from '../engine-2d/joinery-engine';

interface Spans {
  start: number;
  end: number;
}

/**
 * Regular hexagon (apothem `apothem`) with side tabs of depth `tabDepth`.
 * Local frame: (x, y_local) with y_local = −z_world; vertices at world
 * azimuth θ_k = 60k − 30°, side i's outward normal at azimuth 60i.
 */
function hexPlateWithTabs(apothem: number, tabs: Spans[], tabDepth: number): Point2D[] {
  const R = apothem / Math.cos(Math.PI / 6);
  const verts: Point2D[] = [];
  for (let k = 0; k < 6; k++) {
    const th = ((60 * k - 30) * Math.PI) / 180;
    verts.push([R * Math.sin(th), -R * Math.cos(th)]);
  }
  const rects: Point2D[][] = [cleanPolygon(verts)];
  for (let i = 0; i < 6; i++) {
    const phi = (60 * i * Math.PI) / 180;
    // Local outward normal / tangent (world z ↦ −y_local).
    const nx = Math.sin(phi);
    const ny = -Math.cos(phi);
    const tx = Math.cos(phi);
    const ty = Math.sin(phi);
    const v0 = verts[i];
    const p = (u: number, rad: number): Point2D => [
      v0[0] + u * tx + (rad - apothem) * nx,
      v0[1] + u * ty + (rad - apothem) * ny
    ];
    // Start the tab bodies a little inside the plate so the Clipper2 union
    // sees a real area overlap instead of a zero-width edge contact (which can
    // leave a disconnected sliver on the 1 µm grid).
    const baseRad = apothem - Math.max(tabDepth, 0.5);
    for (const sp of tabs) {
      rects.push(canonicalOuter([
        p(sp.start, baseRad),
        p(sp.end, baseRad),
        p(sp.end, apothem + tabDepth),
        p(sp.start, apothem + tabDepth)
      ]));
    }
  }
  return unionPolygons(rects.map(toPath));
}

export function hexagonalGenerator(params: GeneratorParams): Part2D[] {
  const { depth: AF, height: H, thickness: t, fingerWidth, fingerCount, clearance, hasLid } = params;

  if (!(AF > 6 * t) || !(H > 4 * t)) {
    throw new Error('Hexagonal box dimensions must exceed six times the material thickness.');
  }

  // Live SmartJoineryEngine configuration: the resolved clearance drives every
  // slot/seam widening below; without `joinery` the legacy parameter is used
  // byte-identically.
  const config = params.joinery
    ? resolveJoineryConfig({ joinery: params.joinery, thickness: t, fingerWidth, fingerCount, clearance })
    : null;
  const c = config ? config.clearance : Math.max(0, clearance);
  const aC = AF / 2 - t / 2;    // wall centre-plane apothem
  const aP = AF / 2 - t;        // plate apothem (walls' inner faces)
  const s = AF / Math.sqrt(3);  // side length (= circumradius)
  const e = (t * Math.sqrt(3)) / 2;

  const vs = FingerJointSolver.calculateFingerSpans({
    edgeLength: H, materialThickness: t, targetFingerWidth: fingerWidth, fingerCount, maleStarts: true,
    joinery: params.joinery
  });
  const f = t / (2 * Math.sqrt(3));            // plate side shrink per end
  const hs = FingerJointSolver.calculateFingerSpans({
    edgeLength: s - 2 * f, materialThickness: t, targetFingerWidth: fingerWidth, fingerCount, maleStarts: true,
    joinery: params.joinery
  });

  const parts: Part2D[] = [];

  // Six walls.
  for (let i = 0; i < 6; i++) {
    const phi = (i * 60 * Math.PI) / 180;
    const even = i % 2 === 0;
    const w = even ? s + 2 * e : s - 2 * e;
    // Local x is measured from the panel start: even panels start at
    // V_i − e·τ̂ (startX = −e), odd panels at V_i + e·τ̂ (startX = +e), so
    // x_local = τ_rel − startX with τ_rel measured from vertex V_i.
    const startX = even ? -e : e;

    const outer = rectPoints(0, 0, w, H);

    // All joint cuts from the joint-export-core: slot/seam depths are EXACTLY
    // the material thickness; clearance only widens slots. Slot positions use
    // the plate's side frame (x shifted by f − startX).
    const cuts = fingerWallCuts({
      length: w,
      height: H,
      thickness: t,
      clearance: c,
      seamRole: even ? 'A' : 'B',
      bottomSpans: hs,
      topSpans: hasLid ? hs : null,
      slotXOffset: f - startX,
      seamSpans: vs,
    }).map((rc) => rectPoints(rc.x, rc.y, rc.w, rc.h));

    const poly = subtractPolys(outer, cuts);
    parts.push({
      id: `wall-${i}`,
      name: `Hex Wall ${i + 1}`,
      nameAr: `جدار سداسي ${i + 1}`,
      materialThickness: t,
      contours: [{ id: `wall-${i}-outer`, points: poly, isHole: false, closed: true, layer: 'cut' }],
      bounds: { minX: 0, minY: 0, maxX: w, maxY: H, width: w, height: H },
      assemblyTransform: {
        position: [aC * Math.sin(phi), 0, aC * Math.cos(phi)],
        rotation: [0, phi, 0],
        normal: [Math.sin(phi), 0, Math.cos(phi)]
      }
    });
  }

  // Bottom plate + lid (identical outline; the lid carries hinge kinematics).
  const buildPlate = (
    id: string,
    name: string,
    nameAr: string,
    position: [number, number, number],
    normal: [number, number, number],
    kinematics?: NonNullable<Part2D['assemblyTransform']>['kinematics']
  ) => {
    // Every side carries the same finger spans (hs); map to Spans for the helper.
    const spans: Spans[] = hs.map((s) => ({ start: s.start, end: s.end }));
    // Every side carries the same finger spans (hs); the helper loops all six.
    const contour = hexPlateWithTabs(aP, spans, t);
    parts.push({
      id, name, nameAr,
      materialThickness: t,
      contours: [{ id: `${id}-outer`, points: contour, isHole: false, closed: true, layer: 'cut' }],
      bounds: boundsOf(contour),
      assemblyTransform: {
        position,
        rotation: [-Math.PI / 2, 0, 0],
        normal,
        ...(kinematics ? { kinematics } : {})
      }
    });
  };

  buildPlate('panel-bottom', 'Hexagonal Base', 'القاعدة السداسية',
    [0, -(H - t) / 2, 0], [0, -1, 0]);
  if (hasLid) {
    buildPlate('panel-top', 'Hexagonal Lid', 'الغطاء السداسي',
      [0, (H - t) / 2, 0], [0, 1, 0],
      { type: 'hinge', origin: [0, H / 2, -aP] as [number, number, number], axis: [1, 0, 0] as [number, number, number], openAngle: Math.PI / 2 });
  }

  return parts;
}
