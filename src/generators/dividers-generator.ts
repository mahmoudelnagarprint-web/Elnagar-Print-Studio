/**
 * Elnagar Print Laser Studio - Grid Compartments & Dividers Generator
 *
 * Builds on the verified Task 2 six-panel box. The outer panels are reused
 * exactly; optional internal wall slots receive the divider end tenons.
 *
 * Grid convention:
 *  - X-Dividers run along X (width) and split the DEPTH into `rows` bands.
 *    They are slotted from the TOP down to the mid-plane.
 *  - Y-Dividers run along Y (depth) and split the WIDTH into `cols` bands.
 *    They are slotted from the BOTTOM up to the mid-plane.
 *  - At every crossing the X-divider keeps the lower half and the Y-divider
 *    keeps the upper half, so the two plates interlock with zero overlap.
 */

import type { Part2D } from '../engine-2d/types';
import { FingerJointSolver } from '../engine-2d/joint-solver';
import type { GeneratorParams } from './index';

export function dividersGenerator(params: GeneratorParams): Part2D[] {
  const {
    width: W,
    depth: D,
    height: H,
    thickness: t,
    fingerWidth = Math.max(t * 2.5, 8),
    fingerCount,
    clearance = 0, // STRICT 1:1 CAD MODE — zero clearance
    hasLid = true,
    gridRows = 3,
    gridCols = 3
  } = params;

  if (!(W > 2 * t) || !(D > 2 * t) || !(H > 2 * t)) {
    throw new Error('Box dimensions must exceed twice the material thickness.');
  }

  const innerW = W - 2 * t;
  const innerD = D - 2 * t;
  const innerH = H - 2 * t;
  const rowCount = Math.max(1, Math.round(gridRows));
  const colCount = Math.max(1, Math.round(gridCols));

  // World-space planes of the dividers.
  const xPositions: number[] = []; // Y-dividers: split width into cols
  for (let j = 1; j < colCount; j++) {
    xPositions.push(-innerW / 2 + (j * innerW) / colCount);
  }
  const zPositions: number[] = []; // X-dividers: split depth into rows
  for (let i = 1; i < rowCount; i++) {
    zPositions.push(-innerD / 2 + (i * innerD) / rowCount);
  }

  const hasGrid = xPositions.length > 0 || zPositions.length > 0;
  const tabWidth = Math.min(Math.max(2 * t, fingerWidth), innerH);

  // 1. Verified Task 2 outer box, extended with internal tenon slots.
  const boxParts = FingerJointSolver.createInterlockingBox({
    width: W,
    depth: D,
    height: H,
    thickness: t,
    fingerWidth,
    fingerCount,
    clearance,
    hasLid,
    interiorSlots: hasGrid
      ? { frontBackX: xPositions, leftRightZ: zPositions, tabWidth }
      : undefined
  });

  const parts: Part2D[] = [...boxParts];

  // 2. X-Dividers: local X = world X, local Y = world Y, thickness = world Z.
  //    Top-down half-lap slots at the Y-divider planes.
  for (let i = 1; i <= zPositions.length; i++) {
    const divider = FingerJointSolver.createHalfLapDivider({
      length: innerW,
      height: innerH,
      materialThickness: t,
      slotPositions: xPositions.map((x) => x + innerW / 2),
      slotFromTop: true,
      clearanceMm: clearance,
      endTabWidth: tabWidth,
      endTabLength: t
    });

    parts.push({
      ...divider,
      id: `divider-x-${i}`,
      name: `X-Divider ${i}`,
      nameAr: `قاطع أفقي ${i}`,
      assemblyTransform: {
        position: [0, 0, zPositions[i - 1]],
        rotation: [0, 0, 0],
        normal: [0, 1, 0]
      }
    });
  }

  // 3. Y-Dividers: local X = world Z, local Y = world Y, thickness = world X.
  //    Bottom-up half-lap slots at the X-divider planes.
  for (let j = 1; j <= xPositions.length; j++) {
    const divider = FingerJointSolver.createHalfLapDivider({
      length: innerD,
      height: innerH,
      materialThickness: t,
      slotPositions: zPositions.map((z) => z + innerD / 2),
      slotFromTop: false,
      clearanceMm: clearance,
      endTabWidth: tabWidth,
      endTabLength: t
    });

    parts.push({
      ...divider,
      id: `divider-y-${j}`,
      name: `Y-Divider ${j}`,
      nameAr: `قاطع رأسي ${j}`,
      assemblyTransform: {
        position: [xPositions[j - 1], 0, 0],
        rotation: [0, -Math.PI / 2, 0],
        normal: [0, 1, 0]
      }
    });
  }

  return parts;
}
