/**
 * Elnagar Print Laser Studio — Dedicated 2D SVG Export & Sheet Nesting Engine
 * ==========================================================================
 * THE single authoritative SVG exporter for every native (TypeScript) part
 * generator. It replaces the historical naive 1D "ribbon" layout and fixes the
 * two production bugs that broke CorelDRAW 2024 / RDWorks imports:
 *
 *   1. UN-NORMALISED LOCAL ORIGINS — parts whose contours were centred on
 *      (0, 0) (serving-tray `st-plate` / `st-deck` / `st-lid-*`, centred drawer
 *      walls, …) were placed at (cursorX, cursorY) verbatim. Their negative
 *      `-w/2` / `-h/2` extents then escaped the sheet (clipped/open lines) and
 *      bled into the preceding part (overlaps). Every part is now translated
 *      so that its exact contour bounding box starts at (0, 0).
 *
 *   2. NAIVE 1D HORIZONTAL RIBBON — every part used to be dumped into one row
 *      (>3,000 mm wide). A deterministic 2D guillotine / shelf best-fit
 *      bin-packer now nests parts into real sheets, with 0°/90° rotation, a
 *      guaranteed physical `partGap`, a hard sheet margin, optional compact
 *      auto-sizing and strict MDF/Wood vs Acrylic material separation.
 *
 * Output contract (verified by `verifySvgExportResult`, run on every export):
 *   • Every part contour is sanitised: duplicate consecutive vertices and
 *     zero-length segments removed, outer rings forced CCW, holes forced CW.
 *   • Every placed vertex satisfies `margin <= x <= sheetW - margin` and
 *     `margin <= y <= sheetH - margin` (0 negative coordinates, 0 clipping).
 *   • No two placed parts overlap; every pair keeps `partGap - 0.01` mm.
 *   • Every emitted sub-path is a closed ring (`… Z`); no duplicate segments.
 *   • `<svg width="…mm" height="…mm" viewBox="0 0 … …">` is exact 1:1 mm.
 *   • Standard colour-coded laser layers:
 *       LAYER_CUT_MDF      red    #FF0000  (wood / MDF cut)
 *       LAYER_CUT_ACRYLIC  green  #00AA00  (acrylic cut)
 *       LAYER_ENGRAVE      blue   #0000FF  (engrave / raster-vector mark)
 *       LAYER_SHEET_FRAME  grey   #999999  (non-cut sheet reference)
 *     Outer boundaries and interior holes are emitted as ONE compound
 *     `<path d="M … Z M … Z" fill-rule="evenodd">` per part per layer so
 *     CorelDRAW and RDWorks always see true closed curves.
 *
 * The engine is pure math: no DOM, no workers, no globals. It is consumed by
 * the "تصدير SVG 1:1" button and the "رصّ اللوح والقطع" view, and exercised by
 * `scripts/verify-geometry.mjs --svg-export`.
 */

import { FillRule, unionD, type PathD } from 'clipper2-ts';
import type { Part2D, Point2D } from './types';

/**
 * THE shared cutability predicate — the one gate every 2D consumer uses.
 *
 * A part is CUTTABLE only when it is neither `renderOnly` (legacy visual-only
 * helper geometry) nor `meta.previewOnly` (the generator-agnostic, explicit
 * preview flag). Such parts exist for the 3D viewer alone: they must never be
 * nested, counted, drawn in a 2D flat view, or emitted to SVG / DXF.
 */
export function isCuttablePart(part: Part2D): boolean {
  return !part.renderOnly && part.meta?.previewOnly !== true;
}

/* ══════════════════════════════════════════════════════════════════════════ */
/*  0. Public contracts                                                        */
/* ══════════════════════════════════════════════════════════════════════════ */

export type SvgSheetPreset = '1200x800' | '900x600' | '600x400' | 'compact_auto';
export type SvgSheetMaterial = 'mdf' | 'acrylic';
export type SvgContourLayer = 'cut' | 'score' | 'engrave';

export interface SvgExportOptions {
  /** Sheet size used for nesting. Default: '1200x800'. */
  sheetPreset?: SvgSheetPreset;
  /** Physical spacing guaranteed between any two parts, millimetres. */
  partGap?: number;
  /** Hard inset from every sheet edge, millimetres. */
  sheetMargin?: number;
  /** Keep MDF/Wood and Acrylic on separate sheets. Default: true. */
  groupByMaterial?: boolean;
  /** Allow the packer to rotate a part by 0° / 90°. Default: true. */
  allowRotation?: boolean;
  /** Emit one downloadable SVG per material instead of one master file. */
  separateFiles?: boolean;
  /** Draw the non-cut sheet frame + labels. Default: true. */
  includeSheetFrame?: boolean;
  /** Base filename used by the produced export files. */
  fileBaseName?: string;
  /** Maximum sheet width for the compact preset (default 1000 mm). */
  compactMaxWidth?: number;
}

export interface ResolvedSvgExportOptions {
  sheetPreset: SvgSheetPreset;
  sheetWidth: number;
  sheetHeight: number;
  partGap: number;
  sheetMargin: number;
  groupByMaterial: boolean;
  allowRotation: boolean;
  separateFiles: boolean;
  includeSheetFrame: boolean;
  fileBaseName: string;
  compactMaxWidth: number;
}

export interface NormalizedContour {
  id: string;
  /** Sanitised closed ring; first vertex is NOT repeated at the end. */
  points: Point2D[];
  isHole: boolean;
  layer: SvgContourLayer;
}

export interface NormalizedPart {
  id: string;
  name: string;
  nameAr?: string;
  material: SvgSheetMaterial;
  /** Index of the source Part2D in the caller's array. */
  sourceIndex: number;
  contours: NormalizedContour[];
  /** Exact contour width after normalisation (mm). */
  width: number;
  /** Exact contour height after normalisation (mm). */
  height: number;
  outerCount: number;
  holeCount: number;
  engraveCount: number;
}

export interface SheetPlacement2D {
  /** Index into `NestingResult2D.parts`. */
  partIndex: number;
  partId: string;
  /** Stable `NormalizedPart.sourceIndex` (unique even for duplicate ids). */
  sourceIndex: number;
  material: SvgSheetMaterial;
  rotation: 0 | 90;
  /** Placed min-corner on the sheet in millimetres (already includes margin). */
  x: number;
  y: number;
  /** Placed footprint after rotation (mm). */
  w: number;
  h: number;
  /** Pre-rotation normalized part extent (mm). */
  partWidth: number;
  partHeight: number;
}

export interface SvgSheetLayout {
  index: number;
  material: SvgSheetMaterial | 'mixed';
  /** Physical sheet size (mm). */
  width: number;
  height: number;
  placements: SheetPlacement2D[];
  /** True when the preset was too small and the sheet grew to fit. */
  expanded: boolean;
}

export interface UnplacedPart2D {
  partId: string;
  partIndex: number;
  reason: string;
}

export interface NestingResult2D {
  parts: NormalizedPart[];
  sheets: SvgSheetLayout[];
  unplaced: UnplacedPart2D[];
  options: ResolvedSvgExportOptions;
}

export interface SvgExportFile {
  filename: string;
  svg: string;
  material?: SvgSheetMaterial | 'mixed';
}

export interface SvgExportAudit {
  pass: boolean;
  failures: string[];
  partCount: number;
  mdfParts: number;
  acrylicParts: number;
  sheetCount: number;
  canvases: number;
  layers: string[];
  widthMm: number;
  heightMm: number;
  viewBoxWidthMm: number;
  viewBoxHeightMm: number;
  sizeParity: boolean;
  overlaps: number;
  gapViolations: number;
  marginViolations: number;
  minGapMm: number;
  clippedVertices: number;
  openSubpaths: number;
  duplicateSegments: number;
  zeroLengthSegments: number;
  pathCount: number;
  subpathCount: number;
}

export interface SvgExportStats {
  totalParts: number;
  mdfParts: number;
  acrylicParts: number;
  sheetCount: number;
  expandedSheets: number;
  minGapMm: number;
  widthMm: number;
  heightMm: number;
  layers: string[];
}

export interface SvgExportResult {
  /** Master stacked SVG (every sheet, every material). */
  svg: string;
  /** The files the UI should download (one per material, or one master). */
  files: SvgExportFile[];
  sheets: SvgSheetLayout[];
  parts: NormalizedPart[];
  /** Should always be empty — kept for the audit and future packers. */
  unplaced: UnplacedPart2D[];
  audit: SvgExportAudit;
  options: ResolvedSvgExportOptions;
  stats: SvgExportStats;
}

/* ══════════════════════════════════════════════════════════════════════════ */
/*  1. Constants                                                              */
/* ══════════════════════════════════════════════════════════════════════════ */

export const SVG_SHEET_PRESETS: Record<
  SvgSheetPreset,
  { width: number; height: number; label: string }
> = {
  '1200x800': { width: 1200, height: 800, label: '1200 x 800 mm' },
  '900x600': { width: 900, height: 600, label: '900 x 600 mm' },
  '600x400': { width: 600, height: 400, label: '600 x 400 mm' },
  compact_auto: { width: 1000, height: 0, label: 'compact auto (max 1000 mm)' },
};

export const SVG_LAYER_NAMES = {
  cutMdf: 'LAYER_CUT_MDF',
  cutAcrylic: 'LAYER_CUT_ACRYLIC',
  engrave: 'LAYER_ENGRAVE',
  sheetFrame: 'LAYER_SHEET_FRAME',
} as const;

export const SVG_LAYER_STYLES = {
  cutMdf: { stroke: '#FF0000', strokeWidth: 0.1, fill: 'none' },
  cutAcrylic: { stroke: '#00AA00', strokeWidth: 0.1, fill: 'none' },
  engrave: { stroke: '#0000FF', strokeWidth: 0.1, fill: 'none' },
  sheetFrame: { stroke: '#999999', strokeWidth: 0.1, fill: 'none', dasharray: '4 4' },
} as const;

/** Vertical band reserved for the document title above the first sheet. */
const TITLE_BAND_MM = 16;
/** Clear gap between stacked sheets (also hosts each sheet's label). */
const SHEET_STACK_GAP_MM = 14;
/** Padding below the last stacked sheet. */
const BOTTOM_PAD_MM = 5;
/** Coincident-vertex weld tolerance (0.1 µm — far below any real geometry). */
const WELD_EPS_MM = 1e-4;
/** Geometric equality tolerance for the audit. */
const AUDIT_EPS_MM = 1e-6;
/** Minimum separation tolerance allowed by the audit (mm). */
export const GAP_TOLERANCE_MM = 0.01;

const MATERIAL_LABEL: Record<SvgSheetMaterial | 'mixed', string> = {
  mdf: 'MDF / WOOD',
  acrylic: 'ACRYLIC',
  mixed: 'MIXED',
};

/* ══════════════════════════════════════════════════════════════════════════ */
/*  2. Numeric helpers                                                        */
/* ══════════════════════════════════════════════════════════════════════════ */

function clamp(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  return Math.min(max, Math.max(min, value));
}

/** Round to the 1 µm grid used by every emitted coordinate. */
function roundMm(value: number): number {
  const r = Math.round(value * 1000) / 1000;
  return Object.is(r, -0) ? 0 : r;
}

/** Format a millimetre value with exactly 3 decimals (the 1 µm grid). */
export function formatSvgMm(value: number): string {
  return roundMm(value).toFixed(3);
}

/** Round a size UP to the 1 µm grid so no vertex can ever escape the viewBox. */
function ceilMm(value: number): number {
  const r = Math.ceil(value * 1000 - 1e-9) / 1000;
  return Object.is(r, -0) ? 0 : r;
}

function dist2(a: Point2D, b: Point2D): number {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  return dx * dx + dy * dy;
}

function samePoint(a: Point2D, b: Point2D, eps = WELD_EPS_MM): boolean {
  return Math.abs(a[0] - b[0]) <= eps && Math.abs(a[1] - b[1]) <= eps;
}

/** Orientation-independent key for one segment on the 1 µm grid. */
function segmentKey(a: Point2D, b: Point2D): string {
  const ka = `${a[0].toFixed(6)},${a[1].toFixed(6)}`;
  const kb = `${b[0].toFixed(6)},${b[1].toFixed(6)}`;
  return ka < kb ? `${ka}|${kb}` : `${kb}|${ka}`;
}

/** Twice the signed area of a ring (positive = CCW in math space). */
export function ringSignedArea(points: readonly Point2D[]): number {
  let area = 0;
  for (let i = 0; i < points.length; i++) {
    const a = points[i];
    const b = points[(i + 1) % points.length];
    area += a[0] * b[1] - b[0] * a[1];
  }
  return area / 2;
}

function ensureRingWinding(points: Point2D[], wantCCW: boolean): Point2D[] {
  const area = ringSignedArea(points);
  if (Math.abs(area) < 1e-12) return points;
  const isCCW = area > 0;
  if (isCCW === wantCCW) return points;
  return [...points].reverse();
}

/** Remove a repeated closing vertex and any zero-length tail. */
function stripClosingDuplicates(points: Point2D[]): Point2D[] {
  const out = points.slice();
  while (out.length > 1 && samePoint(out[0], out[out.length - 1])) out.pop();
  return out;
}

/** Remove consecutive duplicate vertices and zero-length segments. */
function dedupeConsecutive(points: readonly Point2D[]): Point2D[] {
  const out: Point2D[] = [];
  for (const p of points) {
    if (!Number.isFinite(p[0]) || !Number.isFinite(p[1])) continue;
    const point: Point2D = [p[0], p[1]];
    const last = out[out.length - 1];
    if (last && samePoint(last, point)) continue;
    out.push(point);
  }
  return stripClosingDuplicates(out);
}

/** Drop exactly-collinear mid vertices (straight-line runs become one edge). */
function removeCollinear(points: Point2D[]): Point2D[] {
  if (points.length <= 3) return points;
  const out = points.slice();
  let changed = true;
  while (changed && out.length > 3) {
    changed = false;
    for (let i = 0; i < out.length; i++) {
      const a = out[(i - 1 + out.length) % out.length];
      const b = out[i];
      const c = out[(i + 1) % out.length];
      const abx = b[0] - a[0];
      const aby = b[1] - a[1];
      const bcx = c[0] - b[0];
      const bcy = c[1] - b[1];
      const cross = abx * bcy - aby * bcx;
      const dot = abx * bcx + aby * bcy;
      const scale = Math.hypot(abx, aby) + Math.hypot(bcx, bcy);
      if (scale > 0 && Math.abs(cross) <= 1e-9 * scale && dot > 0) {
        out.splice(i, 1);
        changed = true;
        break;
      }
    }
  }
  return out;
}

/** Full contour sanitisation: finite, duplicate-free, closed, non-collinear. */
export function sanitizeContourPoints(points: readonly Point2D[]): Point2D[] {
  const deduped = dedupeConsecutive(points);
  return removeCollinear(stripClosingDuplicates(deduped));
}

/* ══════════════════════════════════════════════════════════════════════════ */
/*  3. Option resolution                                                      */
/* ══════════════════════════════════════════════════════════════════════════ */

export function resolveSvgExportOptions(options: SvgExportOptions = {}): ResolvedSvgExportOptions {
  const requested = options.sheetPreset;
  const sheetPreset: SvgSheetPreset =
    requested && Object.prototype.hasOwnProperty.call(SVG_SHEET_PRESETS, requested)
      ? requested
      : '1200x800';
  const preset = SVG_SHEET_PRESETS[sheetPreset];
  const separateFiles = options.separateFiles === true;
  return {
    sheetPreset,
    sheetWidth: preset.width,
    sheetHeight: preset.height,
    partGap: clamp(options.partGap ?? 6, 2, 25),
    sheetMargin: clamp(options.sheetMargin ?? 5, 2, 20),
    // Separate files imply material grouping: you cannot split one mixed sheet
    // into a wood file and an acrylic file without grouping first.
    groupByMaterial: separateFiles ? true : options.groupByMaterial !== false,
    allowRotation: options.allowRotation !== false,
    separateFiles,
    includeSheetFrame: options.includeSheetFrame !== false,
    fileBaseName: sanitizeFileStem(options.fileBaseName) || 'elnagar-nesting',
    compactMaxWidth: clamp(options.compactMaxWidth ?? 1000, 200, 4000),
  };
}

function sanitizeFileStem(raw: string | undefined): string {
  if (!raw) return '';
  return raw
    .trim()
    .replace(/[^A-Za-z0-9._-]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^[-.]+|[-.]+$/g, '')
    .slice(0, 120);
}

/* ══════════════════════════════════════════════════════════════════════════ */
/*  4. Contour & part normalisation (zero-clipping guarantee)                 */
/* ══════════════════════════════════════════════════════════════════════════ */

function resolveContourLayer(layer: string | undefined): SvgContourLayer {
  if (layer === 'engrave') return 'engrave';
  if (layer === 'score') return 'score';
  return 'cut';
}

function resolvePartMaterial(part: Part2D): SvgSheetMaterial {
  return part.material === 'acrylic' ? 'acrylic' : 'mdf';
}

interface PartBoundsMm {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
  width: number;
  height: number;
}

function computePartBounds(contours: readonly NormalizedContour[]): PartBoundsMm | null {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const contour of contours) {
    for (const [x, y] of contour.points) {
      if (x < minX) minX = x;
      if (y < minY) minY = y;
      if (x > maxX) maxX = x;
      if (y > maxY) maxY = y;
    }
  }
  if (!Number.isFinite(minX) || !Number.isFinite(minY)) return null;
  return { minX, minY, maxX, maxY, width: maxX - minX, height: maxY - minY };
}

/**
 * True when two rings of the same part share an identical edge (two adjacent
 * or coincident holes). Such a shared edge would be cut twice by the laser, so
 * it must be resolved into a single true boundary before export.
 */
function hasDuplicateCutSegments(contours: readonly NormalizedContour[]): boolean {
  const seen = new Set<string>();
  for (const contour of contours) {
    if (contour.layer === 'engrave') continue;
    const points = contour.points;
    for (let i = 0; i < points.length; i++) {
      const a = points[i];
      const b = points[(i + 1) % points.length];
      if (dist2(a, b) <= WELD_EPS_MM * WELD_EPS_MM) continue;
      const key = segmentKey(a, b);
      if (seen.has(key)) return true;
      seen.add(key);
    }
  }
  return false;
}

/**
 * Boolean-resolve a part's CUT rings when they share edges (e.g. the
 * desk-organizer's abutting holes). Clipper2's NonZero union recomputes the
 * true boundary: coincident/adjacent holes merge, duplicate edges disappear,
 * and every surviving ring is a single closed curve. Clean parts (the vast
 * majority) bypass this pass untouched so their nominal 1:1 coordinates do
 * not even touch the Clipper rounding grid.
 */
function resolveDuplicateCutSegments(contours: NormalizedContour[]): NormalizedContour[] {
  const cutLike = contours.filter((contour) => contour.layer !== 'engrave');
  if (!hasDuplicateCutSegments(cutLike)) return contours;
  const engrave = contours.filter((contour) => contour.layer === 'engrave');

  const subjects: PathD[] = cutLike.map((contour) =>
    contour.points.map(([x, y]) => ({ x, y }))
  );
  let merged: PathD[] = [];
  try {
    merged = unionD(subjects, [], FillRule.NonZero, 6);
  } catch {
    return contours;
  }
  if (merged.length === 0) return contours;

  const resolved: NormalizedContour[] = [];
  merged.forEach((path, index) => {
    if (path.length < 3) return;
    let ring = removeCollinear(path.map((point) => [point.x, point.y] as Point2D));
    if (ring.length < 3) return;
    const area = ringSignedArea(ring);
    const isHole = area < 0;
    ring = ensureRingWinding(ring, !isHole);
    resolved.push({
      id: `resolved-${index}`,
      points: ring,
      isHole,
      layer: 'cut',
    });
  });
  if (resolved.length === 0) return contours;
  return [...resolved, ...engrave];
}

/**
 * Normalise ONE part:
 *   1. sanitise every contour (dedupe, zero-length removal, winding),
 *   2. recompute the exact contour bounding box across outer + hole + engrave,
 *   3. translate every vertex by (−minX, −minY) so the part starts at (0, 0).
 */
export function normalizePart(part: Part2D, sourceIndex = 0): NormalizedPart | null {
  // renderOnly helpers AND meta.previewOnly parts are 3D-visual-only.
  if (!part || !isCuttablePart(part)) return null;

  const sanitized: NormalizedContour[] = [];
  for (const contour of part.contours ?? []) {
    const layer = resolveContourLayer(contour.layer);
    let ring = sanitizeContourPoints(contour.points ?? []);
    if (ring.length < 3) continue;
    if (layer !== 'engrave') ring = ensureRingWinding(ring, !contour.isHole);

    sanitized.push({
      id: contour.id ?? `contour-${sanitized.length}`,
      points: ring,
      isHole: Boolean(contour.isHole),
      layer,
    });
  }

  const clean = resolveDuplicateCutSegments(sanitized);
  const bounds = computePartBounds(clean);
  if (!bounds) return null;
  if (bounds.width <= AUDIT_EPS_MM || bounds.height <= AUDIT_EPS_MM) return null;

  const translated: NormalizedContour[] = clean.map((contour) => ({
    ...contour,
    points: contour.points.map(
      ([x, y]) => [x - bounds.minX, y - bounds.minY] as Point2D
    ),
  }));

  let outerCount = 0;
  let holeCount = 0;
  let engraveCount = 0;
  for (const c of translated) {
    if (c.layer === 'engrave') engraveCount++;
    else if (c.isHole) holeCount++;
    else outerCount++;
  }

  return {
    id: part.id || `part-${sourceIndex}`,
    name: part.name || part.id || `part-${sourceIndex}`,
    nameAr: part.nameAr,
    material: resolvePartMaterial(part),
    sourceIndex,
    contours: translated,
    width: bounds.width,
    height: bounds.height,
    outerCount,
    holeCount,
    engraveCount,
  };
}

/** Normalise every exportable part of a project (render-only helpers skipped). */
export function normalizeParts(parts: readonly Part2D[]): NormalizedPart[] {
  const out: NormalizedPart[] = [];
  parts.forEach((part, index) => {
    const normalized = normalizePart(part, index);
    if (normalized) out.push(normalized);
  });
  return out;
}

/* ══════════════════════════════════════════════════════════════════════════ */
/*  5. Deterministic 2D guillotine / shelf best-fit bin packer                */
/* ══════════════════════════════════════════════════════════════════════════ */

interface FreeRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

interface InternalSheet {
  material: SvgSheetMaterial | 'mixed';
  width: number;
  height: number;
  binW: number;
  binH: number;
  free: FreeRect[];
  placements: SheetPlacement2D[];
  expanded: boolean;
  /** compact_auto sheets are cropped to their used block when finalised. */
  compact: boolean;
}

interface PlacementCandidate {
  rectIndex: number;
  rotation: 0 | 90;
  w: number;
  h: number;
  score: number;
  area: number;
  rectX: number;
  rectY: number;
}

function createInternalSheet(
  material: SvgSheetMaterial | 'mixed',
  options: ResolvedSvgExportOptions,
  compactHeight: number
): InternalSheet {
  const margin = options.sheetMargin;
  if (options.sheetPreset === 'compact_auto') {
    const targetW = Math.max(options.compactMaxWidth, 2 * margin + 1);
    return {
      material,
      width: targetW,
      height: compactHeight,
      binW: targetW - 2 * margin,
      binH: Math.max(compactHeight - 2 * margin, 1),
      free: [{ x: 0, y: 0, w: Math.max(targetW - 2 * margin, 1), h: Math.max(compactHeight - 2 * margin, 1) }],
      placements: [],
      expanded: false,
      compact: true,
    };
  }
  return {
    material,
    width: options.sheetWidth,
    height: options.sheetHeight,
    binW: Math.max(options.sheetWidth - 2 * margin, 1),
    binH: Math.max(options.sheetHeight - 2 * margin, 1),
    free: [
      {
        x: 0,
        y: 0,
        w: Math.max(options.sheetWidth - 2 * margin, 1),
        h: Math.max(options.sheetHeight - 2 * margin, 1),
      },
    ],
    placements: [],
    expanded: false,
    compact: false,
  };
}

function bestPlacement(
  sheet: InternalSheet,
  part: NormalizedPart,
  allowRotation: boolean,
  gap: number
): PlacementCandidate | null {
  let best: PlacementCandidate | null = null;
  const orientations: { rotation: 0 | 90; w: number; h: number }[] = [
    { rotation: 0, w: part.width, h: part.height },
  ];
  if (allowRotation && Math.abs(part.width - part.height) > 1e-9) {
    orientations.push({ rotation: 90, w: part.height, h: part.width });
  }

  for (let rectIndex = 0; rectIndex < sheet.free.length; rectIndex++) {
    const rect = sheet.free[rectIndex];
    for (const orientation of orientations) {
      const rw = orientation.w + gap;
      const rh = orientation.h + gap;
      if (rw > rect.w + 1e-9 || rh > rect.h + 1e-9) continue;
      const leftoverW = rect.w - rw;
      const leftoverH = rect.h - rh;
      // Best-Short-Side-Fit: prefer the free rect that is left with the
      // smallest short side (then the smallest remaining area). Rotation 0°
      // wins ties, then the top-most / left-most rect — fully deterministic.
      const score = Math.min(leftoverW, leftoverH);
      const area = leftoverW * leftoverH;
      if (
        !best ||
        score < best.score - 1e-9 ||
        (Math.abs(score - best.score) <= 1e-9 &&
          (area < best.area - 1e-9 ||
            (Math.abs(area - best.area) <= 1e-9 &&
              (orientation.rotation < best.rotation ||
                (orientation.rotation === best.rotation &&
                  (rect.y < best.rectY - 1e-9 ||
                    (Math.abs(rect.y - best.rectY) <= 1e-9 && rect.x < best.rectX - 1e-9)))))))
      ) {
        best = {
          rectIndex,
          rotation: orientation.rotation,
          w: orientation.w,
          h: orientation.h,
          score,
          area,
          rectX: rect.x,
          rectY: rect.y,
        };
      }
    }
  }
  return best;
}

/**
 * Guillotine split of the chosen free rectangle after a placement.
 * The free rect is cut along its longer leftover dimension, which yields the
 * shelf-like behaviour that keeps multi-row nesting compact.
 */
function applyPlacement(
  sheet: InternalSheet,
  part: NormalizedPart,
  candidate: PlacementCandidate,
  gap: number,
  margin: number
): void {
  const rect =
    candidate.rectIndex >= 0
      ? sheet.free[candidate.rectIndex]
      : { x: 0, y: 0, w: sheet.binW, h: sheet.binH };
  if (candidate.rectIndex >= 0) sheet.free.splice(candidate.rectIndex, 1);

  const rw = candidate.w + gap;
  const rh = candidate.h + gap;
  const leftoverW = rect.w - rw;
  const leftoverH = rect.h - rh;

  if (sheet.compact) {
    // compact_auto packs into a tall virtual bin: a strict shelf split
    // (row band + full-width next row) produces a compact multi-row block
    // that is cropped to its true extent afterwards.
    if (leftoverW > 1e-9) {
      sheet.free.push({ x: rect.x + rw, y: rect.y, w: leftoverW, h: rh });
    }
    if (leftoverH > 1e-9) {
      sheet.free.push({ x: rect.x, y: rect.y + rh, w: rect.w, h: leftoverH });
    }
  } else if (leftoverH > leftoverW) {
    // Fixed physical sheet: guillotine split along the longer leftover
    // dimension keeps the free rectangles balanced for best utilisation.
    if (leftoverW > 1e-9) {
      sheet.free.push({ x: rect.x + rw, y: rect.y, w: leftoverW, h: rh });
    }
    if (leftoverH > 1e-9) {
      sheet.free.push({ x: rect.x, y: rect.y + rh, w: rect.w, h: leftoverH });
    }
  } else {
    if (leftoverW > 1e-9) {
      sheet.free.push({ x: rect.x + rw, y: rect.y, w: leftoverW, h: rect.h });
    }
    if (leftoverH > 1e-9) {
      sheet.free.push({ x: rect.x, y: rect.y + rh, w: rw, h: leftoverH });
    }
  }

  sheet.placements.push({
    partIndex: -1, // patched by the caller
    partId: part.id,
    sourceIndex: part.sourceIndex,
    material: part.material,
    rotation: candidate.rotation,
    x: margin + rect.x,
    y: margin + rect.y,
    w: candidate.w,
    h: candidate.h,
    partWidth: part.width,
    partHeight: part.height,
  });
}

function finalizeSheet(sheet: InternalSheet, margin: number): SvgSheetLayout {
  if (sheet.expanded) {
    return {
      index: 0,
      material: sheet.material,
      width: ceilMm(sheet.width),
      height: ceilMm(sheet.height),
      placements: sheet.placements,
      expanded: true,
    };
  }
  if (sheet.placements.length > 0) {
    let maxRight = 0;
    let maxBottom = 0;
    for (const placement of sheet.placements) {
      maxRight = Math.max(maxRight, placement.x + placement.w);
      maxBottom = Math.max(maxBottom, placement.y + placement.h);
    }
    if (sheet.compact) {
      // compact_auto: crop the tall virtual bin to the actually used block.
      sheet.width = ceilMm(maxRight + margin);
      sheet.height = ceilMm(maxBottom + margin);
    } else if (sheet.width <= 0 || sheet.height <= 0) {
      sheet.width = ceilMm(maxRight + margin);
      sheet.height = ceilMm(maxBottom + margin);
    }
  }
  return {
    index: 0,
    material: sheet.material,
    width: ceilMm(sheet.width),
    height: ceilMm(sheet.height),
    placements: sheet.placements,
    expanded: false,
  };
}

function partSortKey(a: NormalizedPart, b: NormalizedPart): number {
  const maxA = Math.max(a.width, a.height);
  const maxB = Math.max(b.width, b.height);
  if (Math.abs(maxB - maxA) > 1e-9) return maxB - maxA;
  const areaA = a.width * a.height;
  const areaB = b.width * b.height;
  if (Math.abs(areaB - areaA) > 1e-9) return areaB - areaA;
  return a.sourceIndex - b.sourceIndex;
}

function groupPartsByMaterial(
  parts: NormalizedPart[],
  groupByMaterial: boolean
): { material: SvgSheetMaterial | 'mixed'; parts: NormalizedPart[] }[] {
  if (!groupByMaterial) return [{ material: 'mixed', parts }];
  const mdf = parts.filter((p) => p.material === 'mdf');
  const acrylic = parts.filter((p) => p.material === 'acrylic');
  const groups: { material: SvgSheetMaterial | 'mixed'; parts: NormalizedPart[] }[] = [];
  if (mdf.length > 0) groups.push({ material: 'mdf', parts: mdf });
  if (acrylic.length > 0) groups.push({ material: 'acrylic', parts: acrylic });
  return groups;
}

function packMaterialGroup(
  group: { material: SvgSheetMaterial | 'mixed'; parts: NormalizedPart[] },
  options: ResolvedSvgExportOptions
): SvgSheetLayout[] {
  const margin = options.sheetMargin;
  const gap = options.partGap;
  const ordered = [...group.parts].sort(partSortKey);

  // Compact preset: the virtual bin is tall enough to hold every part in a
  // worst-case single column, so the packer can never "run out of height";
  // the used block is cropped to its true extent when the sheet is finalised.
  const compactHeight =
    options.sheetPreset === 'compact_auto'
      ? Math.max(
          200,
          ordered.reduce((sum, part) => sum + Math.max(part.width, part.height) + gap, gap * 2)
        )
      : 0;

  const sheets: InternalSheet[] = [];
  let current: InternalSheet | null = null;

  const openSheet = (): InternalSheet => {
    const sheet = createInternalSheet(group.material, options, compactHeight);
    sheets.push(sheet);
    return sheet;
  };

  for (const part of ordered) {
    if (!current) current = openSheet();

    let candidate = bestPlacement(current, part, options.allowRotation, gap);
    if (!candidate && current.placements.length > 0) {
      current = openSheet();
      candidate = bestPlacement(current, part, options.allowRotation, gap);
    }

    if (!candidate) {
      // The part does not fit the preset in either orientation. Grow a
      // dedicated sheet just enough to hold it — zero clipping always wins
      // over the preset size. (Only ~/`>preset` parts reach this branch.)
      const expandedW = Math.max(
        options.sheetPreset === 'compact_auto' ? 0 : options.sheetWidth,
        part.width + 2 * margin + gap
      );
      const expandedH = Math.max(
        options.sheetPreset === 'compact_auto' ? 0 : options.sheetHeight,
        part.height + 2 * margin + gap
      );
      const expanded: InternalSheet = {
        material: group.material,
        width: expandedW,
        height: expandedH,
        binW: Math.max(expandedW - 2 * margin, 1),
        binH: Math.max(expandedH - 2 * margin, 1),
        free: [{ x: 0, y: 0, w: Math.max(expandedW - 2 * margin, 1), h: Math.max(expandedH - 2 * margin, 1) }],
        placements: [],
        expanded: true,
        compact: false,
      };
      current = expanded;
      sheets.push(expanded);
      const expandedCandidate = bestPlacement(expanded, part, options.allowRotation, gap);
      if (!expandedCandidate) {
        // Defensive last resort: a dedicated axis-aligned rect of exact size.
        candidate = {
          rectIndex: -1,
          rotation: 0,
          w: part.width,
          h: part.height,
          score: 0,
          area: 0,
          rectX: 0,
          rectY: 0,
        };
      } else {
        candidate = expandedCandidate;
      }
    }

    applyPlacement(current, part, candidate, gap, margin);
  }

  const layouts = sheets.map((sheet) => finalizeSheet(sheet, margin));
  // Drop an empty sheet (only possible on the first iteration of an empty group).
  return layouts.filter((layout) => layout.placements.length > 0);
}

/** Nest normalised parts with the deterministic 2D guillotine packer. */
export function nestNormalizedParts2D(
  parts: readonly NormalizedPart[],
  options: SvgExportOptions | ResolvedSvgExportOptions = {}
): NestingResult2D {
  const resolved = isResolvedOptions(options) ? options : resolveSvgExportOptions(options);
  const partList = [...parts];
  const groups = groupPartsByMaterial(partList, resolved.groupByMaterial);
  const sheets: SvgSheetLayout[] = [];
  const unplaced: UnplacedPart2D[] = [];

  for (const group of groups) {
    const groupSheets = packMaterialGroup(group, resolved);
    for (const sheet of groupSheets) sheets.push(sheet);
  }

  // Patch the global part index on every placement, and assign sheet indexes.
  const indexBySource = new Map<number, number>();
  partList.forEach((part, index) => indexBySource.set(part.sourceIndex, index));
  sheets.forEach((sheet, sheetIndex) => {
    sheet.index = sheetIndex;
    for (const placement of sheet.placements) {
      const normalizedIndex = indexBySource.get(placement.sourceIndex) ?? -1;
      placement.partIndex = normalizedIndex;
      if (normalizedIndex < 0) {
        unplaced.push({
          partId: placement.partId,
          partIndex: -1,
          reason: 'placement lost its part record',
        });
      }
    }
  });

  return { parts: partList, sheets, unplaced, options: resolved };
}

/** Normalise + nest a project's parts in one call. */
export function nestParts2D(
  parts: readonly Part2D[],
  options: SvgExportOptions | ResolvedSvgExportOptions = {}
): NestingResult2D {
  const normalized = normalizeParts(parts);
  return nestNormalizedParts2D(normalized, options);
}

function isResolvedOptions(value: SvgExportOptions | ResolvedSvgExportOptions): value is ResolvedSvgExportOptions {
  const candidate = value as ResolvedSvgExportOptions;
  return (
    typeof candidate.sheetWidth === 'number' &&
    typeof candidate.sheetHeight === 'number' &&
    typeof candidate.compactMaxWidth === 'number' &&
    typeof candidate.fileBaseName === 'string'
  );
}

/* ══════════════════════════════════════════════════════════════════════════ */
/*  6. SVG serialisation (CorelDRAW 2024 / RDWorks 1:1 compliant)            */
/* ══════════════════════════════════════════════════════════════════════════ */

function escapeXmlAttribute(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function escapeXmlText(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

interface CanvasGeometry {
  svg: string;
  width: number;
  height: number;
  layers: string[];
}

/** Map one normalized part vertex into sheet-world SVG coordinates. */
function transformVertex(
  u: number,
  v: number,
  placement: SheetPlacement2D,
  offsetX: number,
  offsetY: number
): Point2D {
  let localX: number;
  let localY: number;
  if (placement.rotation === 90) {
    // 90° rigid rotation: footprint becomes partHeight × partWidth.
    localX = placement.partHeight - v;
    localY = u;
  } else {
    // CAD space is Y-up, SVG is Y-down: flip Y so the part reads upright.
    localX = u;
    localY = placement.partHeight - v;
  }
  return [offsetX + placement.x + localX, offsetY + placement.y + localY];
}

function ringToPathData(
  ring: readonly Point2D[],
  placement: SheetPlacement2D,
  offsetX: number,
  offsetY: number
): string {
  let d = '';
  for (let i = 0; i < ring.length; i++) {
    const world = transformVertex(ring[i][0], ring[i][1], placement, offsetX, offsetY);
    d += `${i === 0 ? 'M' : 'L'} ${formatSvgMm(world[0])} ${formatSvgMm(world[1])} `;
  }
  return `${d}Z`;
}

function partToCompoundPathData(
  part: NormalizedPart,
  placement: SheetPlacement2D,
  offsetX: number,
  offsetY: number,
  filter: (contour: NormalizedContour) => boolean
): string {
  const rings = part.contours.filter(filter);
  if (rings.length === 0) return '';
  return rings
    .map((ring) => ringToPathData(ring.points, placement, offsetX, offsetY))
    .join(' ');
}

interface LayerPath {
  partId: string;
  sheetIndex: number;
  material: SvgSheetMaterial;
  d: string;
}

function collectLayerPaths(
  sheets: readonly SvgSheetLayout[],
  parts: readonly NormalizedPart[],
  offsets: readonly Point2D[],
  layer: 'cut' | 'engrave'
): LayerPath[] {
  const out: LayerPath[] = [];
  sheets.forEach((sheet, sheetIndex) => {
    const offset = offsets[sheetIndex] ?? [0, 0];
    for (const placement of sheet.placements) {
      const part = parts[placement.partIndex];
      if (!part) continue;
      const filter =
        layer === 'engrave'
          ? (contour: NormalizedContour) => contour.layer === 'engrave'
          : (contour: NormalizedContour) => contour.layer !== 'engrave';
      const d = partToCompoundPathData(part, placement, offset[0], offset[1], filter);
      if (d.length > 0) {
        out.push({
          partId: part.id,
          sheetIndex,
          material: part.material,
          d,
        });
      }
    }
  });
  return out;
}

function renderPaths(paths: readonly LayerPath[], groupId: string, style: { stroke: string; strokeWidth: number }): string[] {
  if (paths.length === 0) return [];
  const lines: string[] = [];
  lines.push(
    `  <g id="${groupId}" fill="none" stroke="${style.stroke}" stroke-width="${style.strokeWidth}" stroke-linecap="round" stroke-linejoin="round">`
  );
  for (const path of paths) {
    lines.push(
      `    <path data-part-id="${escapeXmlAttribute(path.partId)}" data-sheet="${path.sheetIndex}" data-material="${path.material}" fill-rule="evenodd" d="${path.d}" />`
    );
  }
  lines.push('  </g>');
  return lines;
}

/**
 * Build ONE stacked master SVG (or one per-material SVG) out of a sheet list.
 * Sheet frames and labels live in the non-cut `LAYER_SHEET_FRAME` group.
 */
function buildCanvasSvg(
  sheets: readonly SvgSheetLayout[],
  parts: readonly NormalizedPart[],
  options: ResolvedSvgExportOptions,
  title: string
): CanvasGeometry {
  const count = sheets.length;
  const offsets: Point2D[] = [];
  let cursorY = TITLE_BAND_MM;
  for (let i = 0; i < count; i++) {
    offsets.push([0, cursorY]);
    cursorY += sheets[i].height + SHEET_STACK_GAP_MM;
  }

  const maxSheetWidth = count > 0 ? Math.max(...sheets.map((sheet) => sheet.width)) : 0;
  const totalWidth = Math.max(ceilMm(maxSheetWidth), 20);
  const totalHeight =
    count > 0
      ? ceilMm(
          TITLE_BAND_MM +
            sheets.reduce((sum, sheet) => sum + sheet.height, 0) +
            SHEET_STACK_GAP_MM * Math.max(0, count - 1) +
            BOTTOM_PAD_MM
        )
      : 20;

  const widthStr = formatSvgMm(totalWidth);
  const heightStr = formatSvgMm(totalHeight);
  const layers: string[] = [];

  const lines: string[] = [];
  lines.push(`<?xml version="1.0" encoding="UTF-8" standalone="no"?>`);
  lines.push(`<!-- Elnagar Print Laser Studio - ${escapeXmlText(title)} -->`);
  lines.push(`<!-- Exact 1:1 millimetre geometry. Laser layers: MDF=#FF0000 Acrylic=#00AA00 Engrave=#0000FF. -->`);
  lines.push(
    `<svg xmlns="http://www.w3.org/2000/svg" version="1.1" width="${widthStr}mm" height="${heightStr}mm" viewBox="0 0 ${widthStr} ${heightStr}">`
  );

  // ── Non-cut sheet reference frame + labels ────────────────────────────────
  const frameLines: string[] = [];
  if (options.includeSheetFrame) {
    frameLines.push(
      `  <g id="${SVG_LAYER_NAMES.sheetFrame}" fill="none" stroke="${SVG_LAYER_STYLES.sheetFrame.stroke}" stroke-width="0.1" stroke-dasharray="${SVG_LAYER_STYLES.sheetFrame.dasharray}">`
    );
    for (let i = 0; i < count; i++) {
      const sheet = sheets[i];
      const offset = offsets[i];
      frameLines.push(
        `    <rect data-sheet="${i}" data-material="${sheet.material}" x="${formatSvgMm(offset[0])}" y="${formatSvgMm(offset[1])}" width="${formatSvgMm(sheet.width)}" height="${formatSvgMm(sheet.height)}" />`
      );
    }
    frameLines.push('  </g>');
    layers.push(SVG_LAYER_NAMES.sheetFrame);

    // Labels are TEXT (non-cut). They are intentionally kept in their own
    // group so RDWorks can ignore everything except the three cut layers.
    frameLines.push(
      '  <g id="LAYER_SHEET_LABELS" fill="#999999" stroke="none" font-family="monospace" font-size="4">'
    );
    frameLines.push(
      `    <text x="2" y="7">${escapeXmlText('Elnagar Print Laser Studio - ' + title + ' - 1:1 mm - ' + count + ' sheet(s)')}</text>`
    );
    for (let i = 0; i < count; i++) {
      const sheet = sheets[i];
      const offset = offsets[i];
      const label = `${MATERIAL_LABEL[sheet.material]} - ${formatSvgMm(sheet.width)} x ${formatSvgMm(
        sheet.height
      )} mm - ${sheet.placements.length} part(s)`;
      frameLines.push(
        `    <text x="${formatSvgMm(offset[0] + options.sheetMargin)}" y="${formatSvgMm(
          offset[1] - 3
        )}">${escapeXmlText(label)}</text>`
      );
    }
    frameLines.push('  </g>');
    layers.push('LAYER_SHEET_LABELS');
  } else {
    // No frame group at all: the document still exists so the header stays 1:1.
  }
  lines.push(...frameLines);

  // ── Cut layers (per material) + engrave layer ─────────────────────────────
  const cutPaths = collectLayerPaths(sheets, parts, offsets, 'cut');
  const mdfPaths = cutPaths.filter((path) => path.material === 'mdf');
  const acrylicPaths = cutPaths.filter((path) => path.material === 'acrylic');

  const mdfLines = renderPaths(mdfPaths, SVG_LAYER_NAMES.cutMdf, SVG_LAYER_STYLES.cutMdf);
  const acrylicLines = renderPaths(
    acrylicPaths,
    SVG_LAYER_NAMES.cutAcrylic,
    SVG_LAYER_STYLES.cutAcrylic
  );
  const engraveLines = renderPaths(
    collectLayerPaths(sheets, parts, offsets, 'engrave'),
    SVG_LAYER_NAMES.engrave,
    SVG_LAYER_STYLES.engrave
  );
  if (mdfLines.length > 0) layers.push(SVG_LAYER_NAMES.cutMdf);
  if (acrylicLines.length > 0) layers.push(SVG_LAYER_NAMES.cutAcrylic);
  if (engraveLines.length > 0) layers.push(SVG_LAYER_NAMES.engrave);
  lines.push(...mdfLines, ...acrylicLines, ...engraveLines);

  lines.push('</svg>');
  return { svg: lines.join('\n') + '\n', width: totalWidth, height: totalHeight, layers };
}

function buildMasterAndFiles(
  sheets: readonly SvgSheetLayout[],
  parts: readonly NormalizedPart[],
  options: ResolvedSvgExportOptions
): { master: CanvasGeometry; files: SvgExportFile[] } {
  const title =
    options.sheetPreset === 'compact_auto' ? 'compact 2D nest' : `${SVG_SHEET_PRESETS[options.sheetPreset].label} nest`;
  const master = buildCanvasSvg(sheets, parts, options, title);

  if (!options.separateFiles) {
    return {
      master,
      files: [
        {
          filename: `${options.fileBaseName}.svg`,
          svg: master.svg,
        },
      ],
    };
  }

  const files: SvgExportFile[] = [];
  const materials: (SvgSheetMaterial | 'mixed')[] = ['mdf', 'acrylic', 'mixed'];
  for (const material of materials) {
    const materialSheets = sheets.filter((sheet) => sheet.material === material);
    if (materialSheets.length === 0) continue;
    const canvas = buildCanvasSvg(
      materialSheets,
      parts,
      options,
      `${MATERIAL_LABEL[material].toLowerCase()} ${title}`
    );
    files.push({
      filename: `${options.fileBaseName}-${material}.svg`,
      svg: canvas.svg,
      material,
    });
  }
  if (files.length === 0) {
    files.push({ filename: `${options.fileBaseName}.svg`, svg: master.svg });
  }
  return { master, files };
}

/* ══════════════════════════════════════════════════════════════════════════ */
/*  7. Pre-export geometric audit                                             */
/* ══════════════════════════════════════════════════════════════════════════ */

interface ParsedSubpath {
  points: Point2D[];
  closed: boolean;
}

interface ParsedCanvas {
  widthMm: number;
  heightMm: number;
  viewBoxW: number;
  viewBoxH: number;
  sizeParity: boolean;
  layers: string[];
  pathCount: number;
  subpathCount: number;
  openSubpaths: number;
  duplicateSegments: number;
  zeroLengthSegments: number;
  clippedVertices: number;
}

/** Parse the absolute M/L/Z subset this engine emits. */
export function parseCompoundPathData(d: string): ParsedSubpath[] {
  const tokens = d
    .trim()
    .split(/[\s,]+/)
    .filter((token) => token.length > 0);
  const subpaths: ParsedSubpath[] = [];
  let current: ParsedSubpath | null = null;
  let i = 0;
  while (i < tokens.length) {
    const token = tokens[i++];
    if (token === 'M' || token === 'm') {
      const x = Number(tokens[i++]);
      const y = Number(tokens[i++]);
      if (!Number.isFinite(x) || !Number.isFinite(y)) {
        return subpaths;
      }
      current = { points: [[x, y]], closed: false };
      subpaths.push(current);
    } else if (token === 'L' || token === 'l') {
      if (!current) return subpaths;
      const x = Number(tokens[i++]);
      const y = Number(tokens[i++]);
      if (!Number.isFinite(x) || !Number.isFinite(y)) {
        return subpaths;
      }
      current.points.push([x, y]);
    } else if (token === 'Z' || token === 'z') {
      if (current) current.closed = true;
      current = null;
    } else {
      return subpaths;
    }
  }
  return subpaths;
}

function readSvgAttributes(svg: string): { width: string; height: string; viewBoxW: number; viewBoxH: number; widthMm: number; heightMm: number } | null {
  const svgTag = svg.match(/<svg\b[^>]*>/i)?.[0];
  if (!svgTag) return null;
  const widthMatch = svgTag.match(/\bwidth\s*=\s*"([^"]+)"/i);
  const heightMatch = svgTag.match(/\bheight\s*=\s*"([^"]+)"/i);
  const viewBoxMatch = svgTag.match(/\bviewBox\s*=\s*"([^"]+)"/i);
  if (!widthMatch || !heightMatch || !viewBoxMatch) return null;

  const widthToken = widthMatch[1].trim();
  const heightToken = heightMatch[1].trim();
  const widthMmMatch = widthToken.match(/^([0-9.]+)mm$/i);
  const heightMmMatch = heightToken.match(/^([0-9.]+)mm$/i);
  const viewBoxParts = viewBoxMatch[1].trim().split(/[\s,]+/).map(Number);
  if (!widthMmMatch || !heightMmMatch || viewBoxParts.length !== 4) return null;
  const widthMm = Number(widthMmMatch[1]);
  const heightMm = Number(heightMmMatch[1]);
  const viewBoxW = viewBoxParts[2];
  const viewBoxH = viewBoxParts[3];
  if (![widthMm, heightMm, viewBoxW, viewBoxH].every((n) => Number.isFinite(n))) return null;
  return { width: widthToken, height: heightToken, viewBoxW, viewBoxH, widthMm, heightMm };
}

function parseCanvas(svg: string): ParsedCanvas | null {
  const attributes = readSvgAttributes(svg);
  if (!attributes) return null;

  const parsed: ParsedCanvas = {
    widthMm: attributes.widthMm,
    heightMm: attributes.heightMm,
    viewBoxW: attributes.viewBoxW,
    viewBoxH: attributes.viewBoxH,
    sizeParity:
      Math.abs(attributes.widthMm - attributes.viewBoxW) <= AUDIT_EPS_MM &&
      Math.abs(attributes.heightMm - attributes.viewBoxH) <= AUDIT_EPS_MM,
    layers: [],
    pathCount: 0,
    subpathCount: 0,
    openSubpaths: 0,
    duplicateSegments: 0,
    zeroLengthSegments: 0,
    clippedVertices: 0,
  };

  const groupRe = /<g\b[^>]*\bid="(LAYER_[A-Z_]+)"[^>]*>([\s\S]*?)<\/g>/g;
  const segmentCounts = new Map<string, number>();
  let groupMatch: RegExpExecArray | null;
  while ((groupMatch = groupRe.exec(svg)) !== null) {
    const groupId = groupMatch[1];
    const groupBody = groupMatch[2];
    parsed.layers.push(groupId);
    const pathRe = /<path\b[^>]*\bd="([^"]*)"[^>]*\/?>/g;
    let pathMatch: RegExpExecArray | null;
    while ((pathMatch = pathRe.exec(groupBody)) !== null) {
      parsed.pathCount++;
      const d = pathMatch[1];
      const subpaths = parseCompoundPathData(d);
      if (subpaths.length === 0) {
        parsed.openSubpaths++;
        continue;
      }
      for (const subpath of subpaths) {
        parsed.subpathCount++;
        if (!subpath.closed) parsed.openSubpaths++;
        if (subpath.points.length < 3) parsed.openSubpaths++;
        for (let i = 0; i < subpath.points.length; i++) {
          const point = subpath.points[i];
          if (point[0] < -AUDIT_EPS_MM || point[0] > parsed.widthMm + AUDIT_EPS_MM) {
            parsed.clippedVertices++;
          }
          if (point[1] < -AUDIT_EPS_MM || point[1] > parsed.heightMm + AUDIT_EPS_MM) {
            parsed.clippedVertices++;
          }
          const next = subpath.points[(i + 1) % subpath.points.length];
          if (dist2(point, next) <= WELD_EPS_MM * WELD_EPS_MM) {
            parsed.zeroLengthSegments++;
            continue;
          }
          const key = segmentKey(point, next);
          const count = (segmentCounts.get(key) ?? 0) + 1;
          segmentCounts.set(key, count);
        }
      }
    }
  }
  for (const count of segmentCounts.values()) {
    if (count > 1) parsed.duplicateSegments += count - 1;
  }
  return parsed;
}

function worldRingsForPlacement(
  part: NormalizedPart,
  placement: SheetPlacement2D
): Point2D[][] {
  return part.contours.map((contour) =>
    contour.points.map(([u, v]) => transformVertex(u, v, placement, 0, 0))
  );
}

function orient(a: Point2D, b: Point2D, c: Point2D): number {
  return (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
}

function segmentsProperlyIntersect(a: Point2D, b: Point2D, c: Point2D, d: Point2D): boolean {
  const o1 = orient(a, b, c);
  const o2 = orient(a, b, d);
  const o3 = orient(c, d, a);
  const o4 = orient(c, d, b);
  return (o1 > 0) !== (o2 > 0) && (o3 > 0) !== (o4 > 0);
}

function polygonsIntersect(ringsA: Point2D[][], ringsB: Point2D[][]): boolean {
  for (const ringA of ringsA) {
    for (let i = 0; i < ringA.length; i++) {
      const a = ringA[i];
      const b = ringA[(i + 1) % ringA.length];
      for (const ringB of ringsB) {
        for (let j = 0; j < ringB.length; j++) {
          const c = ringB[j];
          const d = ringB[(j + 1) % ringB.length];
          if (segmentsProperlyIntersect(a, b, c, d)) return true;
        }
      }
    }
  }
  return false;
}

/**
 * THE built-in pre-export audit. Runs on every export and in the CLI suite.
 *
 * Asserts:
 *   1. 0 bounding-box / polygon overlaps between any two placed parts and
 *      `minGap >= partGap - 0.01 mm`.
 *   2. 0 vertices outside `[0, totalWidth] × [0, totalHeight]` (0 clipping).
 *   3. 0 open sub-paths (every sub-path ends with Z) and 0 duplicate / zero
 *      length segments.
 *   4. Exact 1:1 `width` / `height` / `viewBox` millimetre parity.
 */
export function verifySvgExportResult(result: SvgExportResult): SvgExportAudit {
  const failures: string[] = [];
  const canvases = new Set<string>();
  canvases.add(result.svg);
  for (const file of result.files) canvases.add(file.svg);

  let widthMm = 0;
  let heightMm = 0;
  let viewBoxWidthMm = 0;
  let viewBoxHeightMm = 0;
  let sizeParity = true;
  let clippedVertices = 0;
  let openSubpaths = 0;
  let duplicateSegments = 0;
  let zeroLengthSegments = 0;
  let pathCount = 0;
  let subpathCount = 0;
  const layers = new Set<string>();

  const master = parseCanvas(result.svg);
  if (!master) {
    failures.push('master SVG header is missing or not 1:1 millimetre');
  } else {
    widthMm = master.widthMm;
    heightMm = master.heightMm;
    viewBoxWidthMm = master.viewBoxW;
    viewBoxHeightMm = master.viewBoxH;
  }

  for (const svg of canvases) {
    const canvas = parseCanvas(svg);
    if (!canvas) {
      failures.push('one exported SVG header is missing or not 1:1 millimetre');
      continue;
    }
    sizeParity = sizeParity && canvas.sizeParity;
    clippedVertices += canvas.clippedVertices;
    openSubpaths += canvas.openSubpaths;
    duplicateSegments += canvas.duplicateSegments;
    zeroLengthSegments += canvas.zeroLengthSegments;
    pathCount += canvas.pathCount;
    subpathCount += canvas.subpathCount;
    for (const layer of canvas.layers) layers.add(layer);
    if (!canvas.sizeParity) {
      failures.push(
        `size parity broken: width=${canvas.widthMm} viewBoxW=${canvas.viewBoxW} height=${canvas.heightMm} viewBoxH=${canvas.viewBoxH}`
      );
    }
  }

  if (clippedVertices > 0) failures.push(`${clippedVertices} vertex/vertices outside the viewBox`);
  if (openSubpaths > 0) failures.push(`${openSubpaths} open sub-path(s)`);
  if (duplicateSegments > 0) failures.push(`${duplicateSegments} duplicate segment(s)`);
  if (zeroLengthSegments > 0) failures.push(`${zeroLengthSegments} zero-length segment(s)`);

  // ── Overlap + hard gap audit on the authoritative placement list ─────────
  let overlaps = 0;
  let gapViolations = 0;
  let marginViolations = 0;
  let minGapMm = Infinity;
  let comparedPairs = 0;
  const requiredGap = result.options.partGap;
  const requiredMargin = result.options.sheetMargin;
  let totalParts = 0;
  let mdfParts = 0;
  let acrylicParts = 0;

  for (const sheet of result.sheets) {
    for (const placement of sheet.placements) {
      totalParts++;
      if (placement.material === 'acrylic') acrylicParts++;
      else mdfParts++;
      // Hard margin guarantee: every placed part stays strictly inside the
      // safe area of its own sheet (margin <= x/y and x+w/y+h <= sheet-margin).
      if (
        placement.x < requiredMargin - AUDIT_EPS_MM ||
        placement.y < requiredMargin - AUDIT_EPS_MM ||
        placement.x + placement.w > sheet.width - requiredMargin + AUDIT_EPS_MM ||
        placement.y + placement.h > sheet.height - requiredMargin + AUDIT_EPS_MM
      ) {
        marginViolations++;
        failures.push(
          `margin violation on sheet ${sheet.index}: ${placement.partId} at (${placement.x.toFixed(3)}, ${placement.y.toFixed(3)}) size ${placement.w.toFixed(3)}x${placement.h.toFixed(3)} exceeds ${sheet.width.toFixed(3)}x${sheet.height.toFixed(3)} with margin ${requiredMargin}`
        );
      }
      if (result.options.groupByMaterial && sheet.material !== 'mixed') {
        if (placement.material !== sheet.material) {
          failures.push(
            `material separation broken on sheet ${sheet.index}: ${placement.material} part in a ${sheet.material} sheet`
          );
        }
      }
    }
    for (let i = 0; i < sheet.placements.length; i++) {
      const a = sheet.placements[i];
      for (let j = i + 1; j < sheet.placements.length; j++) {
        const b = sheet.placements[j];
        const gapX = Math.max(a.x - (b.x + b.w), b.x - (a.x + a.w));
        const gapY = Math.max(a.y - (b.y + b.h), b.y - (a.y + a.h));
        const separation = Math.max(gapX, gapY);
        if (Number.isFinite(separation)) {
          minGapMm = Math.min(minGapMm, separation);
          comparedPairs++;
        }
        if (gapX < -AUDIT_EPS_MM && gapY < -AUDIT_EPS_MM) {
          overlaps++;
          const partA = result.parts[a.partIndex];
          const partB = result.parts[b.partIndex];
          if (partA && partB && polygonsIntersect(worldRingsForPlacement(partA, a), worldRingsForPlacement(partB, b))) {
            failures.push(`polygon overlap: ${a.partId} vs ${b.partId} on sheet ${sheet.index}`);
          }
        } else if (separation < requiredGap - GAP_TOLERANCE_MM) {
          gapViolations++;
          failures.push(
            `gap ${separation.toFixed(3)} mm < ${requiredGap} mm: ${a.partId} vs ${b.partId} on sheet ${sheet.index}`
          );
        }
      }
    }
  }

  if (overlaps > 0) failures.push(`${overlaps} overlapping placement pair(s)`);
  if (gapViolations > 0) failures.push(`${gapViolations} gap violation(s)`);
  if (marginViolations > 0) failures.push(`${marginViolations} margin violation(s)`);
  // With one part per sheet there are no pairs to compare: report the required
  // gap (the contract is vacuously satisfied) instead of a misleading 0.
  if (comparedPairs === 0) minGapMm = requiredGap;

  if (totalParts !== result.parts.length) {
    failures.push(`placement count ${totalParts} != normalized part count ${result.parts.length}`);
  }
  if (result.unplaced.length > 0) {
    failures.push(`${result.unplaced.length} unplaced part(s)`);
  }

  // Required layer presence must match the exported materials.
  if (mdfParts > 0 && !layers.has(SVG_LAYER_NAMES.cutMdf)) {
    failures.push(`${SVG_LAYER_NAMES.cutMdf} layer missing for ${mdfParts} MDF part(s)`);
  }
  if (acrylicParts > 0 && !layers.has(SVG_LAYER_NAMES.cutAcrylic)) {
    failures.push(`${SVG_LAYER_NAMES.cutAcrylic} layer missing for ${acrylicParts} acrylic part(s)`);
  }
  const engraveContours = result.parts.reduce((sum, part) => sum + part.engraveCount, 0);
  if (engraveContours > 0 && !layers.has(SVG_LAYER_NAMES.engrave)) {
    failures.push(`${SVG_LAYER_NAMES.engrave} layer missing for ${engraveContours} engrave contour(s)`);
  }

  const pass = failures.length === 0;
  return {
    pass,
    failures,
    partCount: totalParts,
    mdfParts,
    acrylicParts,
    sheetCount: result.sheets.length,
    canvases: canvases.size,
    layers: [...layers],
    widthMm,
    heightMm,
    viewBoxWidthMm,
    viewBoxHeightMm,
    sizeParity,
    overlaps,
    gapViolations,
    marginViolations,
    minGapMm,
    clippedVertices,
    openSubpaths,
    duplicateSegments,
    zeroLengthSegments,
    pathCount,
    subpathCount,
  };
}

/* ══════════════════════════════════════════════════════════════════════════ */
/*  8. The public engine                                                      */
/* ══════════════════════════════════════════════════════════════════════════ */

/**
 * Export a project's parts as a nested, layer-separated, exact 1:1 mm SVG.
 * The returned `audit` is computed automatically on every call.
 */
export function exportPartsToSvgSheet(
  parts: readonly Part2D[],
  options: SvgExportOptions = {}
): SvgExportResult {
  const resolved = resolveSvgExportOptions(options);
  const nesting = nestParts2D(parts, resolved);

  // Ensure every placement references the right normalized part index. The
  // packer already patched by id; rebuild defensively for duplicate ids.
  const orderedParts = nesting.parts;
  for (const sheet of nesting.sheets) {
    for (const placement of sheet.placements) {
      if (placement.partIndex >= 0 && orderedParts[placement.partIndex]?.id === placement.partId) {
        continue;
      }
      const fallback = orderedParts.findIndex((part) => part.id === placement.partId);
      placement.partIndex = fallback;
    }
  }

  const { master, files } = buildMasterAndFiles(nesting.sheets, orderedParts, resolved);

  const result: SvgExportResult = {
    svg: master.svg,
    files,
    sheets: nesting.sheets,
    parts: orderedParts,
    unplaced: nesting.unplaced,
    options: resolved,
    audit: undefined as unknown as SvgExportAudit,
    stats: undefined as unknown as SvgExportStats,
  };

  const audit = verifySvgExportResult(result);
  result.audit = audit;
  result.stats = {
    totalParts: audit.partCount,
    mdfParts: audit.mdfParts,
    acrylicParts: audit.acrylicParts,
    sheetCount: audit.sheetCount,
    expandedSheets: nesting.sheets.filter((sheet) => sheet.expanded).length,
    minGapMm: audit.minGapMm,
    widthMm: master.width,
    heightMm: master.height,
    layers: master.layers,
  };
  return result;
}

/**
 * The standalone engine façade. Every consumer (export button, sheet-nesting
 * view, CLI verifier) goes through this class.
 */
export class SvgExportEngine {
  static readonly presets = SVG_SHEET_PRESETS;
  static readonly layers = SVG_LAYER_NAMES;
  static readonly styles = SVG_LAYER_STYLES;

  static normalizePart(part: Part2D, sourceIndex = 0): NormalizedPart | null {
    return normalizePart(part, sourceIndex);
  }

  static normalizeParts(parts: readonly Part2D[]): NormalizedPart[] {
    return normalizeParts(parts);
  }

  static nest(parts: readonly Part2D[], options: SvgExportOptions = {}): NestingResult2D {
    return nestParts2D(parts, options);
  }

  static nestNormalized(
    parts: readonly NormalizedPart[],
    options: SvgExportOptions = {}
  ): NestingResult2D {
    return nestNormalizedParts2D(parts, options);
  }

  static resolveOptions(options: SvgExportOptions = {}): ResolvedSvgExportOptions {
    return resolveSvgExportOptions(options);
  }

  static exportSvg(parts: readonly Part2D[], options: SvgExportOptions = {}): SvgExportResult {
    return exportPartsToSvgSheet(parts, options);
  }

  static verify(result: SvgExportResult): SvgExportAudit {
    return verifySvgExportResult(result);
  }
}
