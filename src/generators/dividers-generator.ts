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
 *
 * SmartJoineryEngine integration: when `params.joinery` is supplied the whole
 * grid — box tab distribution, wall slot width, half-lap slot width (from
 * `config.clearance`) and divider end-tenon width — is resolved from that one
 * config, every half-lap is built by `buildHalfLapJoint`, and every real
 * structural joint gets a `JointRecord` (divider↔wall end tenons and
 * divider↔divider half-laps). Without `joinery` the legacy geometry below is
 * byte-identical to the previous implementation.
 */

import type { Part2D, JointRecord, Point2D } from '../engine-2d/types';
import { FingerJointSolver, rectPoints, boundsOf } from '../engine-2d/joint-solver';
import { subtractPolys } from '../engine-2d/variant-kit';
import {
  attachJointRecords,
  buildHalfLapJoint,
  buildWorldMatingPair,
  planEdgeIntervals,
  resolveJoineryConfig,
  type JoineryConfig,
} from '../engine-2d/joinery-engine';
import type { GeneratorParams } from './index';

/**
 * Engine-driven divider plate: `buildHalfLapJoint` emits the exact half-lap
 * notches (flush with the panel edge, slot floor on the mid-plane) plus the
 * two end tenons; the boolean stub is capped outside the panel so Clipper2
 * sees real area overlap while the slot floor stays exactly on the mid-plane.
 */
function buildEngineDivider(
  id: string,
  name: string,
  nameAr: string,
  length: number,
  height: number,
  materialThickness: number,
  config: JoineryConfig,
  slotPositions: number[],
  slotFromTop: boolean,
  endTabWidth: number,
  endTabLength: number,
  assemblyTransform: NonNullable<Part2D['assemblyTransform']>
): Part2D {
  const lap = buildHalfLapJoint({
    length,
    height,
    config,
    partId: id,
    slotPositions,
    slotFromTop,
    endTabWidth,
    endTabLength,
  });
  const cuts: Point2D[][] = lap.cuts.map((rc) => rectPoints(rc.x, rc.y - (slotFromTop ? 0 : 1), rc.w, rc.h + 1));
  const points = subtractPolys(lap.outer, cuts);
  return {
    id,
    name,
    nameAr,
    materialThickness,
    contours: [{ id: `${id}-outer`, points, isHole: false, closed: true, layer: 'cut' }],
    bounds: boundsOf(points),
    assemblyTransform,
  };
}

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

  // ── SmartJoineryEngine configuration (authoritative when supplied) ────────
  const config: JoineryConfig | null = params.joinery
    ? resolveJoineryConfig({
        joinery: params.joinery,
        thickness: t,
        fingerWidth,
        fingerCount,
        clearance,
      })
    : null;

  // End-tenon width along the divider height edge. With an engine config the
  // edge planner decides it (same distribution rule the box walls use), so the
  // divider tenon and the receiving wall slot are always the same nominal width.
  const endPlan = config ? planEdgeIntervals(innerH, config, [], { preserveMargin: true }) : null;
  const tabWidth = config
    ? Math.min(
        endPlan && endPlan.tabWidth > 0
          ? endPlan.tabWidth
          : Math.max(config.minTabWidth, config.tabWidth),
        innerH
      )
    : Math.min(Math.max(2 * t, fingerWidth), innerH);

  // 1. Verified Task 2 outer box, extended with internal tenon slots.
  //    With `joinery` the engine plans every tab distribution and the slot
  //    clearance from the live config.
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
      : undefined,
    ...(params.joinery ? { joinery: params.joinery } : {}),
  });

  const parts: Part2D[] = [...boxParts];

  // ── Legacy path: no live config → historical geometry, unchanged ──────────
  if (!config) {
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

  // ── Engine path: same assembly transforms, engine-driven joint geometry ───
  // The half-lap slot must be the ACTUAL sheet thickness, so the resolved
  // config is pinned to the panel's own material thickness.
  const lapConfig: JoineryConfig = { ...config, thickness: t };
  const xSlotPositions = xPositions.map((x) => x + innerW / 2);
  const zSlotPositions = zPositions.map((z) => z + innerD / 2);

  // 2. X-Dividers (top-notch half-laps).
  for (let i = 1; i <= zPositions.length; i++) {
    parts.push(
      buildEngineDivider(
        `divider-x-${i}`,
        `X-Divider ${i}`,
        `قاطع أفقي ${i}`,
        innerW,
        innerH,
        t,
        lapConfig,
        xSlotPositions,
        true,
        tabWidth,
        t,
        { position: [0, 0, zPositions[i - 1]], rotation: [0, 0, 0], normal: [0, 1, 0] }
      )
    );
  }

  // 3. Y-Dividers (bottom-notch half-laps).
  for (let j = 1; j <= xPositions.length; j++) {
    parts.push(
      buildEngineDivider(
        `divider-y-${j}`,
        `Y-Divider ${j}`,
        `قاطع رأسي ${j}`,
        innerD,
        innerH,
        t,
        lapConfig,
        zSlotPositions,
        false,
        tabWidth,
        t,
        { position: [xPositions[j - 1], 0, 0], rotation: [0, -Math.PI / 2, 0], normal: [0, 1, 0] }
      )
    );
  }

  // ── Joint telemetry ──────────────────────────────────────────────────────
  // Parts already exist, so every centre below is inverse-transformed from ONE
  // shared 3D world mating point: both sides provably describe the same
  // physical interface (never fabricated).
  const records: JointRecord[] = [];
  const byId = new Map(parts.map((part) => [part.id, part]));

  // Divider end tenon → wall slot. The tenon body centre coincides with the
  // wall's mid-plane (endTabLength = t), which is exactly where `wallHoles`
  // centres the receiving slot.
  for (let j = 1; j <= xPositions.length; j++) {
    const divider = byId.get(`divider-y-${j}`);
    if (!divider) continue;
    for (const [wallId, sign] of [['panel-front', 1], ['panel-back', -1]] as const) {
      const wall = byId.get(wallId);
      if (!wall) continue;
      records.push(
        buildWorldMatingPair({
          id: `jd-y-${j}-${wallId}`,
          type: 'finger',
          worldMatingPoint: [xPositions[j - 1], 0, (sign * (D - t)) / 2],
          malePart: divider,
          femalePart: wall,
          config,
          nominalWidth: tabWidth,
          maleAxis: 'y',
          femaleAxis: 'y',
          maleDepth: t,
          femaleDepth: t,
        }).record
      );
    }
  }

  for (let i = 1; i <= zPositions.length; i++) {
    const divider = byId.get(`divider-x-${i}`);
    if (!divider) continue;
    for (const [wallId, sign] of [['panel-right', 1], ['panel-left', -1]] as const) {
      const wall = byId.get(wallId);
      if (!wall) continue;
      records.push(
        buildWorldMatingPair({
          id: `jd-x-${i}-${wallId}`,
          type: 'finger',
          worldMatingPoint: [(sign * (W - t)) / 2, 0, zPositions[i - 1]],
          malePart: divider,
          femalePart: wall,
          config,
          nominalWidth: tabWidth,
          maleAxis: 'y',
          femaleAxis: 'y',
          maleDepth: t,
          femaleDepth: t,
        }).record
      );
    }
  }

  // Divider ↔ divider half-laps: ONE record per crossing. The Y-divider keeps
  // the upper half (its material thickness band stays inside the X-divider's
  // top notch), so the Y-divider is the male side and the X-divider's notch —
  // widened by `config.clearance` only — is the female slot.
  const lapSlotWidth = t + Math.max(0, config.clearance);
  const lapSlotDepth = innerH / 2;
  const halfLapFits = (length: number, centre: number): boolean =>
    centre - lapSlotWidth / 2 > 0 && centre + lapSlotWidth / 2 < length;

  for (let i = 1; i <= zPositions.length; i++) {
    const female = byId.get(`divider-x-${i}`);
    if (!female) continue;
    for (let j = 1; j <= xPositions.length; j++) {
      const male = byId.get(`divider-y-${j}`);
      if (!male) continue;
      // `buildHalfLapJoint` only emits a notch when it fits inside the plate;
      // never register a joint the geometry does not contain.
      if (!halfLapFits(innerW, xSlotPositions[j - 1]) || !halfLapFits(innerD, zSlotPositions[i - 1])) continue;
      records.push(
        buildWorldMatingPair({
          id: `jd-lap-${i}-${j}`,
          type: 'half_lap',
          worldMatingPoint: [xPositions[j - 1], innerH / 4, zPositions[i - 1]],
          malePart: male,
          femalePart: female,
          config,
          nominalWidth: t,
          maleAxis: 'x',
          femaleAxis: 'x',
          maleDepth: lapSlotDepth,
          femaleDepth: lapSlotDepth,
        }).record
      );
    }
  }

  attachJointRecords(parts, records);

  return parts;
}
