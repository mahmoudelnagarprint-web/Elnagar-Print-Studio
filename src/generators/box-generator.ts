/**
 * Box Generator — standard 6-panel finger joint interlocking box.
 *
 * Geometry is produced by FingerJointSolver.createInterlockingBox, which ports
 * the proven finger-spacing and polygon-boolean conventions from
 * reference_tools/laser-joints.
 */

import type { Part2D } from '../engine-2d/types';
import type { GeneratorParams } from './index';
import { FingerJointSolver } from '../engine-2d/joint-solver';

export function boxGenerator(params: GeneratorParams): Part2D[] {
  return FingerJointSolver.createInterlockingBox({
    width: params.width,
    depth: params.depth,
    height: params.height,
    thickness: params.thickness,
    fingerWidth: params.fingerWidth,
    fingerCount: params.fingerCount,
    clearance: params.clearance,
    hasLid: params.hasLid,
    // Live SmartJoineryEngine configuration: when the studio supplies it, the
    // engine owns tab distribution (mode / width / count / margin / gap) and
    // the fit clearance; when absent the legacy params above stay authoritative.
    ...(params.joinery ? { joinery: params.joinery } : {}),
  });
}
