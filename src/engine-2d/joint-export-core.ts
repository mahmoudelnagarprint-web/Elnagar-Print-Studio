/**
 * Elnagar Print Laser Studio — Joint & Export Core
 * ================================================================
 * THE single source of truth for finger-joint geometry, laser-kerf
 * offsetting and CAD export across BOTH engines (native TypeScript
 * generators and the Python boxes.py engine).
 *
 * ── STRICT 1:1 ZERO-KERF / ZERO-CLEARANCE CAD MODE (workshop default) ─
 * The workshop exports NOMINAL geometry only: every DXF/SVG coordinate is
 * the exact parametric dimension, so mating tabs and slots overlap with an
 * exact 0.000 mm difference in TraceDraw / CorelDRAW. The studio therefore
 * pins kerf = 0 and clearance = 0 everywhere (App.tsx STUDIO_KERF_MM /
 * STUDIO_CLEARANCE_MM), and old saved kerf/clearance values are ignored on
 * project load. With K = 0 the Clipper2 kerf-offset pass below is bypassed
 * completely — raw nominal coordinates flow through with ZERO rounding
 * drift.
 *
 * ── The general laser-cutting math (kept for reference / future use) ──
 * A laser beam of full kerf width K cuts material within r = K/2 of the
 * toolpath on every side. To end up with physical joint dimensions the
 * EXPORTED toolpath (what the DXF/SVG contain) must be offset:
 *
 *   nominal (pre-kerf) geometry:      exported toolpath:              physical after burn:
 *     male tab width   = T             = T + K  (grows outward)        = T
 *     female slot width= T + C         = T + C − K (shrinks)           = T + C
 *     tab/slot depth   = t             = t (tip and valley both +r)    = t
 *     outer span       = S             = S + K (every edge +r)         = S
 *
 * At the workshop's strict K = C = 0 this collapses to the 1:1 identity:
 * exported tab = slot = T, depth = t, span = S — all EXACT.
 *
 * Invariants enforced here (audited by scripts/verify-geometry.mjs
 * --audit-joints, tolerance ±0.001 mm in strict mode):
 *   1. Female slot DEPTH is EXACTLY the material thickness — the fit
 *      clearance C widens a slot, it NEVER deepens it (a deeper slot
 *      leaves the tab tip floating with an unsupported gap).
 *   2. Corner-seam cuts (A-panel complementary gaps and B-panel slots)
 *      are EXACTLY the wall band [0..t] deep — never t+1.
 *   3. Kerf offsetting (when a non-zero kerf is ever requested) is
 *      winding-safe: outer contours are canonicalised CCW (+r) and holes
 *      CW (−r) before the Clipper2 offset, so the direction can never
 *      silently invert.
 *   4. Python (boxes.py) parts are NEVER re-compensated here. boxes.py
 *      applies its own `burn` to the drawn SVG/DXF; the studio pins
 *      burn = 0 (STUDIO_KERF_TO_BURN(0) = 0, enforced again in
 *      electron/boxy-bridge.cjs and electron/boxy-worker.py) so Python
 *      exports are nominal 1:1 too, exported verbatim
 *      (PY_ENGINE_EXPORT_CONTRACT).
 *
 * Everything is pure typed-array/Clipper2 math on plain {x,y,w,h} rects:
 * no DOM, no workers, no extra hops — suitable for the 90 ms debounced
 * regeneration path and the LRU-cached engine pipeline.
 */

import { inflatePathsD, areaD, PointD, JoinType, EndType } from 'clipper2-ts';
import type { Part2D, Point2D, KerfOptions, ExportOptions } from './types';
import { CadExporter } from './dxf-exporter';
import {
  exportPartsToSvgSheet,
  type SvgSheetPreset,
} from './svg-export-engine';

/** Overcut stub (mm) that extends a cut PAST the panel boundary so boolean
 *  ops never rely on zero-width edge contact. Visible depth is trimmed at
 *  the boundary and therefore stays exact. */
export const JOINT_OVERCUT_MM = 1;

/* ────────────────────────────────────────────────────────────────────────── */
/*  1. Laser-cutting math (the contract)                                      */
/* ────────────────────────────────────────────────────────────────────────── */

/** Beam radius r = K/2 (what the laser removes per side of the toolpath). */
export function beamRadius(kerfMm: number): number {
  return Math.abs(kerfMm) / 2;
}

/** Exported male tab width for a nominal tab T: T + K. */
export function maleTabExportWidth(nominalTabMm: number, kerfMm: number): number {
  return nominalTabMm + Math.abs(kerfMm);
}

/** Nominal female slot width: T + C (fit clearance widens the slot only). */
export function femaleSlotNominalWidth(nominalTabMm: number, clearanceMm: number): number {
  return nominalTabMm + Math.max(0, clearanceMm);
}

/** Exported female slot width: T + C − K. */
export function femaleSlotExportWidth(nominalTabMm: number, clearanceMm: number, kerfMm: number): number {
  return femaleSlotNominalWidth(nominalTabMm, clearanceMm) - Math.abs(kerfMm);
}

/** Tab/slot depth — EXACTLY the material thickness, before and after kerf. */
export function jointDepth(thicknessMm: number): number {
  return thicknessMm;
}

/**
 * Map the studio's global kerf (full beam width K, mm) to the Python
 * engine's `burn` parameter. boxes.py documents burn as the material removed
 * PER SIDE of the toolpath — i.e. the beam radius — so burn = K/2.
 *
 * STRICT 1:1 CAD MODE: the studio pins K = 0, so this evaluates to burn = 0
 * for every Python generator call (enforced again in the bridge and worker),
 * overriding boxes.py's internal 0.1 default.
 */
export function studioKerfToBurn(kerfMm: number): number {
  return Math.abs(kerfMm) / 2;
}

/** Fit classification between an assembled male tab and female slot. */
export function calculateFit(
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
  // With the exported toolpath from this module the laser burn restores the
  // nominal widths exactly: tab (T + K) − K = T, slot (T + C − K) + K = T + C.
  const physicalTabWidth = nominalTab;
  const physicalSlotWidth = nominalSlot + clearance;
  const effectiveClearance = physicalSlotWidth - physicalTabWidth;

  let fitType: 'press-fit' | 'friction-fit' | 'slip-fit' = 'friction-fit';
  if (effectiveClearance <= 0.02) fitType = 'press-fit';
  else if (effectiveClearance <= 0.15) fitType = 'friction-fit';
  else fitType = 'slip-fit';

  return { physicalTabWidth, physicalSlotWidth, effectiveClearance, fitType };
}

/* ────────────────────────────────────────────────────────────────────────── */
/*  2. Joint cut primitives — the ONE definition of every wall joint          */
/* ────────────────────────────────────────────────────────────────────────── */

/** Axis-aligned cut rectangle in panel-local millimetres. */
export interface RectCut {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** Minimal finger span (male material interval along an edge). */
export interface FingerSpanLike {
  start: number;
  end: number;
}

export interface PlateSlotOptions {
  /** Material thickness t — the slot depth, EXACTLY. */
  thickness: number;
  /** Fit clearance C — widens the slot, never deepens it. */
  clearance: number;
  /** Panel height (local y extent) — needed to anchor top-edge slots. */
  height: number;
  /** Which edge the slot opens to. */
  edge: 'bottom' | 'top';
  /** Optional local-x shift (plate frame offsets, e.g. hexagon panels). */
  xOffset?: number;
}

/**
 * Female slots for plate/lid tabs entering through a panel edge.
 * Width  = span + C (centred). Depth = EXACTLY t (never t + C).
 * The cut stubs JOINT_OVERCUT_MM past the boundary for clean booleans.
 */
export function plateSlotCuts(spans: readonly FingerSpanLike[], opts: PlateSlotOptions): RectCut[] {
  const { thickness, clearance, height, edge, xOffset = 0 } = opts;
  const c = Math.max(0, clearance);
  return spans.map((s) => ({
    x: s.start - c / 2 + xOffset,
    y: edge === 'bottom' ? -JOINT_OVERCUT_MM : height - thickness,
    w: s.end - s.start + c,
    h: thickness + JOINT_OVERCUT_MM,
  }));
}

export interface SeamOptions {
  /** Panel length along the seam edge (local x extent). */
  panelLength: number;
  /** Panel height (local y extent). */
  height: number;
  thickness: number;
  clearance: number;
  /** Which vertical edge the seam sits on. */
  edge: 'start' | 'end';
}

/**
 * Vertical corner-seam cuts for ONE edge.
 *  - role 'A': complementary gap bands between finger spans (the panel KEEPS
 *    its full-thickness band at the spans → male finger depth = exactly t).
 *  - role 'B': centred slots receiving the mating A-fingers
 *    (width = span + C, depth = exactly t).
 * The seam occupies the wall band [0..t] (start edge) or [length−t..length]
 * (end edge) — cuts stub JOINT_OVERCUT_MM past the boundary, never inward.
 */
export function seamCuts(
  role: 'A' | 'B',
  spans: readonly FingerSpanLike[],
  opts: SeamOptions
): RectCut[] {
  const { panelLength, height, thickness, clearance, edge } = opts;
  const c = Math.max(0, clearance);
  const x0 = edge === 'start' ? -JOINT_OVERCUT_MM : panelLength - thickness;
  const cutW = thickness + JOINT_OVERCUT_MM;

  if (role === 'B') {
    return spans.map((s) => ({
      x: x0,
      y: s.start - c / 2,
      w: cutW,
      h: s.end - s.start + c,
    }));
  }

  // Role A: remove the band at every height OUTSIDE the finger spans.
  const cuts: RectCut[] = [];
  let cursor = 0;
  for (const s of spans) {
    cuts.push({ x: x0, y: cursor, w: cutW, h: s.start - cursor });
    cursor = s.end;
  }
  cuts.push({ x: x0, y: cursor, w: cutW, h: height - cursor });
  return cuts;
}

export interface WallJointSpec {
  /** Panel length along the jointed edges (local x extent). */
  length: number;
  /** Panel height (local y extent). */
  height: number;
  thickness: number;
  clearance: number;
  /** Corner role at BOTH vertical seams. */
  seamRole: 'A' | 'B';
  /** Male spans of the tabs entering from the bottom edge (local x). */
  bottomSpans: readonly FingerSpanLike[];
  /** Spans of the tabs entering from the top edge (lid); null = no top joint. */
  topSpans?: readonly FingerSpanLike[] | null;
  /** Local-x shift applied to plate/lid slot positions (plate frame offsets). */
  slotXOffset?: number;
  /** Finger spans along the panel HEIGHT for both vertical seams. */
  seamSpans: readonly FingerSpanLike[];
  /** Distinct spans for the end seam (e.g. slanted trapezoid walls); default = seamSpans. */
  seamSpansEnd?: readonly FingerSpanLike[];
}

/**
 * ALL joint cut rectangles for a finger-jointed wall panel: bottom
 * plate-entry slots, optional top (lid) slots and both corner seams.
 * Depths are EXACTLY the material thickness (invariants 1 & 2 above).
 */
export function fingerWallCuts(spec: WallJointSpec): RectCut[] {
  const {
    length, height, thickness, clearance, seamRole,
    bottomSpans, topSpans, slotXOffset = 0, seamSpans, seamSpansEnd,
  } = spec;
  const plateOpts = { thickness, clearance, height };
  return [
    ...plateSlotCuts(bottomSpans, { ...plateOpts, edge: 'bottom', xOffset: slotXOffset }),
    ...(topSpans
      ? plateSlotCuts(topSpans, { ...plateOpts, edge: 'top', xOffset: slotXOffset })
      : []),
    ...seamCuts(seamRole, seamSpans, { panelLength: length, height, thickness, clearance, edge: 'start' }),
    ...seamCuts(seamRole, seamSpansEnd ?? seamSpans, { panelLength: length, height, thickness, clearance, edge: 'end' }),
  ];
}

/* ────────────────────────────────────────────────────────────────────────── */
/*  3. Kerf offsetting engine (native geometry, math space y-up)              */
/* ────────────────────────────────────────────────────────────────────────── */

export function signedArea(points: readonly Point2D[]): number {
  let area = 0;
  for (let i = 0; i < points.length; i++) {
    const a = points[i];
    const b = points[(i + 1) % points.length];
    area += a[0] * b[1] - b[0] * a[1];
  }
  return area / 2;
}

/** Force the canonical winding: outer CCW (area > 0), holes CW (area < 0). */
function canonicalWinding(points: readonly Point2D[], isHole: boolean): Point2D[] {
  const area = signedArea(points);
  if (points.length < 3 || Math.abs(area) < 1e-12) return [...points];
  const wrong = isHole ? area > 0 : area < 0;
  return wrong ? [...points].reverse() : [...points];
}

/**
 * Offset one closed canonical contour by Clipper2 (miter joins, polygon
 * end type). Multiple result paths (should not happen for a valid offset)
 * collapse to the largest-area one, matching the historical behaviour.
 */
function inflateClosed(
  points: readonly Point2D[],
  delta: number,
  miterLimit: number
): Point2D[] {
  const pathD: PointD[] = points.map(([x, y]) => ({ x, y }));
  // precision 6 keeps the toolpath on a 1 µm grid (Clipper2's default of 2
  // rounds a 0.055 mm beam radius to 0.05/0.06 mm, breaking exact kerf bounds).
  const offsetPaths = inflatePathsD([pathD], delta, JoinType.Miter, EndType.Polygon, miterLimit, 6);
  if (!offsetPaths || offsetPaths.length === 0 || offsetPaths[0].length < 3) {
    // Degenerate (e.g. a hole thinner than the kerf): keep the input rather
    // than emitting an empty contour — the caller's geometry stays valid.
    return [...points];
  }
  let best = offsetPaths[0];
  if (offsetPaths.length > 1) {
    for (let i = 1; i < offsetPaths.length; i++) {
      if (Math.abs(areaD(offsetPaths[i])) > Math.abs(areaD(best))) best = offsetPaths[i];
    }
  }
  return best.map((p) => [p.x, p.y] as Point2D);
}

/**
 * THE kerf pipeline for NATIVE-engine parts (math space, y-up).
 *
 * STRICT 1:1 ZERO-KERF MODE (workshop default): with kerf = 0 this returns
 * the INPUT ARRAY untouched — the Clipper2 offset pass is bypassed
 * completely, so raw nominal coordinates are preserved with zero rounding
 * drift and exported bounds equal the parametric dimensions exactly.
 *
 * Per part (only when a non-zero kerf is ever requested): canonicalise
 * windings (outer CCW / holes CW — invariant 3), then offset the outer
 * boundary by +r and every hole by −r with a single Clipper2 pass per
 * contour. Depth/width semantics then follow the contract table exactly.
 * Bounds are recomputed from the offset geometry.
 *
 * Python-engine parts must NOT pass through here (invariant 4) — they are
 * already burn-compensated inside boxes.py (burn = 0 in strict mode) and
 * are exported verbatim.
 */
export function applyKerfToParts(parts: Part2D[], options: KerfOptions): Part2D[] {
  const kerfMm = Math.abs(options.kerfMm);
  const miterLimit = options.miterLimit ?? 3.0;
  if (!Number.isFinite(kerfMm) || kerfMm < 1e-9) return parts;
  const r = beamRadius(kerfMm);

  return parts.map((part) => {
    const compensatedContours = part.contours.map((contour) => {
      if (contour.points.length < 3) return contour;
      const canonical = canonicalWinding(contour.points, contour.isHole);
      const offset = inflateClosed(canonical, contour.isHole ? -r : +r, miterLimit);
      return { ...contour, points: offset };
    });

    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (const c of compensatedContours) {
      for (const [x, y] of c.points) {
        if (x < minX) minX = x;
        if (y < minY) minY = y;
        if (x > maxX) maxX = x;
        if (y > maxY) maxY = y;
      }
    }
    return {
      ...part,
      contours: compensatedContours,
      bounds: {
        minX: isFinite(minX) ? minX : 0,
        minY: isFinite(minY) ? minY : 0,
        maxX: isFinite(maxX) ? maxX : 0,
        maxY: isFinite(maxY) ? maxY : 0,
        width: isFinite(maxX - minX) ? maxX - minX : 0,
        height: isFinite(maxY - minY) ? maxY - minY : 0,
      },
    };
  });
}

/* ────────────────────────────────────────────────────────────────────────── */
/*  4. CAD export pipeline                                                    */
/* ────────────────────────────────────────────────────────────────────────── */

/**
 * Python-engine export contract: boxes.py output is ALREADY burn-compensated
 * machine geometry. SVG → the engine's exact bytes; DXF/LBRN2 → generated by
 * the engine itself (`boxes --format dxf|lbrn2`). Never re-offset, never
 * re-serialise — a second compensation would double the burn on every edge.
 */
export const PY_ENGINE_EXPORT_CONTRACT =
  'Python-engine exports are the verbatim boxes.py bytes (strict CAD mode: burn=0 enforced by the bridge/worker, so edges are exact nominal 1:1).';

/**
 * Serialize NATIVE parts to DXF R12. The parts must already be kerf-offset
 * with `applyKerfToParts` (the app pipeline does this once, in
 * computeGeneratedParts) — this function never offsets on its own, so calling
 * it twice can never double-compensate.
 */
export function exportPartsToDxfR12(kerfCompensatedParts: Part2D[], options: ExportOptions = {}): string {
  return CadExporter.exportToDxfR12(kerfCompensatedParts, options);
}

/** Serialize NATIVE parts to a 1:1 mm SVG (same contract as the DXF path). */
export function exportPartsToSvg(kerfCompensatedParts: Part2D[], options: ExportOptions = {}): string {
  // THE single authoritative SVG path: normalisation + real 2D nesting +
  // MDF/Acrylic colour layers + the built-in geometric audit. The legacy
  // 1D-ribbon exporter in dxf-exporter.ts is no longer used by any UI code.
  const preset: SvgSheetPreset =
    options.bedWidth === 900 && options.bedHeight === 600
      ? '900x600'
      : options.bedWidth === 600 && options.bedHeight === 400
        ? '600x400'
        : '1200x800';
  return exportPartsToSvgSheet(kerfCompensatedParts, {
    sheetPreset: preset,
    partGap: 6,
    sheetMargin: 5,
    groupByMaterial: true,
    allowRotation: true,
    fileBaseName: 'elnagar-export',
  }).svg;
}

/* ────────────────────────────────────────────────────────────────────────── */
/*  5. Dedicated SVG export engine (re-exported on the shared CAD surface)    */
/* ────────────────────────────────────────────────────────────────────────── */

export {
  SvgExportEngine,
  exportPartsToSvgSheet,
  nestParts2D,
  verifySvgExportResult,
} from './svg-export-engine';
export type {
  SvgExportOptions,
  SvgExportResult,
  SvgExportAudit,
  SvgSheetPreset,
} from './svg-export-engine';

/* ────────────────────────────────────────────────────────────────────────── */
/*  5. SmartJoineryEngine — the studio-wide authoritative joinery core        */
/* ────────────────────────────────────────────────────────────────────────── */

/**
 * The unified parametric joinery brain. `joint-export-core` remains the single
 * import surface for CAD/export code: everything below (JoineryConfig, the
 * five universal solvers, the JointPair telemetry registry and the keep-out
 * zone API) lives in `joinery-engine.ts` and is re-exported here so the whole
 * studio shares ONE definition of a wood-to-wood joint.
 */
export * from './joinery-engine';
