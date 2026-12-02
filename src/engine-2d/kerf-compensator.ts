/**
 * Elnagar Print Laser Studio - Kerf Compensator (compatibility facade)
 *
 * The actual kerf math, winding canonicalisation and export pipeline live in
 * `joint-export-core.ts` — THE single source of truth shared by the native
 * generators, the solver, the CAD exporters and the verification scripts.
 * This class remains only so existing call sites (App pipeline, bench and
 * verify scripts) keep their import path; every method delegates.
 *
 * Mathematical principle (see joint-export-core.ts for the full contract):
 * - A laser beam cuts with a physical beam waist (kerf K); the toolpath burns
 *   r = K/2 of material on both sides.
 * - Outer perimeters: offset +r (outward). Inner holes: offset −r (inward).
 * - Result after laser vaporisation: 100% nominal dimensions.
 */

import type { Point2D, Part2D, KerfOptions } from './types';
import {
  applyKerfToParts,
  calculateFit,
  beamRadius
} from './joint-export-core';

export class KerfCompensator {
  /**
   * Compensates a single closed 2D contour for laser beam kerf.
   * Delegates to the joint-export-core offset engine (winding-canonical,
   * 1 µm Clipper2 grid, largest-path selection).
   */
  public static compensateContour(
    points: Point2D[],
    isHole: boolean,
    kerfMm: number,
    miterLimit: number = 3.0
  ): Point2D[] {
    // Reuse the per-part pipeline on a minimal synthetic part.
    const [compensated] = applyKerfToParts(
      [
        {
          id: 'contour',
          name: 'contour',
          nameAr: 'contour',
          materialThickness: 0,
          contours: [{ id: 'c', points, isHole, closed: true, layer: 'cut' }],
          bounds: { minX: 0, minY: 0, maxX: 0, maxY: 0, width: 0, height: 0 }
        }
      ],
      { kerfMm, miterLimit }
    );
    return compensated.contours[0].points;
  }

  /**
   * Applies kerf compensation to all outer boundaries and inner holes of a
   * Part2D. Delegates to `applyKerfToParts` — THE one compensation pass.
   */
  public static compensatePart(part: Part2D, options: KerfOptions): Part2D {
    return applyKerfToParts([part], options)[0];
  }

  /**
   * Calculate nominal fit clearance between a male tab and female slot.
   * Delegates to the core's fit classification.
   */
  public static calculateFit(
    nominalSlot: number,
    nominalTab: number,
    kerf: number,
    clearance: number
  ): {
    physicalTabWidth: number;
    physicalSlotWidth: number;
    effectiveClearance: number;
    fitType: 'press-fit' | 'friction-fit' | 'slip-fit';
  } {
    return calculateFit(nominalSlot, nominalTab, kerf, clearance);
  }

  /** Beam radius r = K/2 exposed for callers that need the raw constant. */
  public static beamRadius(kerfMm: number): number {
    return beamRadius(kerfMm);
  }
}
