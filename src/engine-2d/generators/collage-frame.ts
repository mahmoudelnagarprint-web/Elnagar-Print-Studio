/**
 * CollageFrame — Native Parametric Multi-Photo Collage & Wall Tableau Generator
 * ============================================================================
 * ONE authoritative parametric solver (`solveCollageFrame`) produces every
 * manufacturing artefact: the welded Front Face (Layer 1), the Backer / photo
 * pockets (Layer 2), the raised 3D overlay (Layer 3), keyhole hangers, the
 * interlocking easel stand, DXF/SVG export data, sheet nesting and the 3D
 * assembly transforms.
 *
 * STRICT 1:1 CAD MODE
 *   • millimetres, 1:1 scale, y-up (upright CAD orientation)
 *   • kerf = 0, clearance = 0 (no geometry is ever offset by the studio)
 *   • default material thickness 2.6 mm (2.6 / 3 / 4 supported)
 *
 * BOOLEAN WELDING (Clipper2, 1 µm integer grid)
 *   1. every frame outer solid + welded text/artwork + decor + shell ring are
 *      UNIONed into one positive set (NonZero fill rule);
 *   2. photo windows, shell inner openings, text counters and pocket cuts are
 *      SUBTRACTED — a photo window is first reduced by the welded lettering so
 *      an opening can never erase a welded letter that crosses its bay;
 *   3. the result is split into exact connected islands. Any island that is
 *      not part of the main body is bridged (default 4 mm bar, 2 mm bite into
 *      each side) and re-unioned until the Front Face is ONE continuous piece.
 *
 * Every contour is closed, CCW (outer) / CW (hole), with zero duplicate or
 * zero-length segments and zero self-intersections — audited by
 * `scripts/verify-geometry.mjs --collage-frame`.
 */

import {
  union,
  difference,
  intersect,
  FillRule,
  inflatePaths,
  inflatePathsD,
  JoinType,
  EndType,
} from 'clipper2-ts';
import type { Path64 } from 'clipper2-ts';
import type { Contour2D, JointRecord, Part2D, Point2D } from '../types';
import {
  GRID,
  boundsOf,
  canonicalOuter,
  cleanPolygon,
  signedArea,
  toPath,
  fromPath,
} from '../joint-solver';
import { circlePoints, roundedRectPoints } from '../variant-kit';
import { vectorizeText } from '../text-vectorizer';
import {
  attachJointRecords,
  buildHalfLapJoint,
  buildWorldMatingPair,
  resolveJoineryConfig,
} from '../joinery-engine';
import type { JoineryConfig } from '../joinery-engine';

/* ────────────────────────────────────────────────────────────────────────── */
/*  Types                                                                     */
/* ────────────────────────────────────────────────────────────────────────── */

export type CollagePresetId =
  | 'family_cross'
  | 'memories_grid'
  | 'love_checker'
  | 'love_rows'
  | 'home_vertical'
  | 'circle_ring'
  | 'heart_collage';

export type CollageFrameShape = 'rectangle' | 'rounded_rect' | 'circle' | 'heart';
export type CollageShellMode = 'auto_frames' | 'rectangle' | 'circle' | 'heart' | 'custom_shape';
export type CollageBackMode =
  | 'openwork_pockets'
  | 'openwork_front_only'
  | 'contrast_solid_backer'
  | 'photo_pockets'
  | 'solid_backer'
  | 'front_only';
export type CollageLayoutMode =
  | 'around_text_rows'
  | 'staggered_diamond'
  | 'clean_grid'
  | 'radial_circle'
  | 'packed_heart'
  | 'freeform';
export type CollageReliefStyle = 'flat_welded' | 'raised_text' | 'full_3d_relief';
export type CollageMountStyle = 'keyhole' | 'easel_stand' | 'none';
export type CollageAttachmentMode = 'welded' | 'raised_overlay' | 'welded_plus_overlay';
export type CollageTextMode = 'typed' | 'upload' | 'none';
export type CollageFontId = 'bold_classic' | 'arabic_naskh' | 'english_bold' | 'script';

export interface CollagePhotoFrame {
  id: string;
  /** Photo opening centre (mm, design space). */
  cx: number;
  cy: number;
  /** Photo opening width/height (mm) — the printed-photo window. */
  width: number;
  height: number;
  shape: CollageFrameShape;
  /** Rotation about the frame centre (degrees, CCW). */
  rotation?: number;
  flipH?: boolean;
  flipV?: boolean;
  /**
   * Frame rim width in FINAL millimetres. Set by the preset/cell builder (and
   * scaled with the layout) so `width + 2·border` is exactly the grid cell: an
   * adjacent frame then welds to its neighbour instead of leaving a gap.
   * Defaults to the resolved `frameBorder`.
   */
  border?: number;
}

/** A closed contour supplied by the browser vectorizer / SVG tracer. */
export interface TextContour {
  points: Point2D[];
  isHole?: boolean;
}

export interface CollageTextSpec {
  mode: CollageTextMode;
  text?: string;
  font?: CollageFontId;
  /** Cap height in mm. */
  sizeMm?: number;
  /** Extra tracking between glyphs (mm). */
  letterSpacing?: number;
  /** Outward stroke boldening (mm) so thin Arabic strokes never snap. */
  boldOffset?: number;
  cx?: number;
  cy?: number;
  scalePercent?: number;
  rotation?: number;
  /** Vectorised artwork (canvas tracer / uploaded SVG) — upright Y. */
  contours?: TextContour[] | null;
  attachmentMode?: CollageAttachmentMode;
  engraveOutline?: boolean;
}

export interface CollageFrameSpec {
  preset?: CollagePresetId | 'custom';
  /** Overall tableau width (mm). Geometry is scaled to it when enabled. */
  targetWidth?: number;
  /** Photo frame border (mm), 8..35. */
  frameBorder?: number;
  thickness?: number;
  outerShellMode?: CollageShellMode;
  rimWidth?: number;
  customShell?: Point2D[] | null;
  frames?: CollagePhotoFrame[];
  text?: CollageTextSpec;
  autoBridgeDetached?: boolean;
  bridgeWidth?: number;
  backLayerMode?: CollageBackMode;
  mountingStyle?: CollageMountStyle;
  pocketClearance?: number;
  photoLip?: number;
  /** false → keep absolute mm coordinates (used by the island verification). */
  scaleToWidth?: boolean;
  /** Smart auto-layout solver mode (`نمط التوزيع التلقائي`). */
  layoutMode?: CollageLayoutMode;
  /** Frames the auto-layout solver distributes (1…20). */
  frameCount?: number;
  /** Raised 3D relief (`مستوى التجسيم`). */
  reliefStyle?: CollageReliefStyle;
  /**
   * Live SmartJoineryEngine configuration (`محرك التعشيق الذكي`). Drives the
   * easel-stand half-lap interlock (slot width = leg material + fit clearance)
   * and the registered joint telemetry. Absent → the validated 1:1 geometry.
   */
  joinery?: Partial<JoineryConfig>;
}

export const COLLAGE_DEFAULT_WIDTH = 520;
export const COLLAGE_DEFAULT_THICKNESS = 2.6;
export const COLLAGE_DEFAULT_BORDER = 16;
export const COLLAGE_DEFAULT_RIM = 14;
export const COLLAGE_DEFAULT_BRIDGE = 4;
export const COLLAGE_DEFAULT_POCKET_CLEARANCE = 3.5;
export const COLLAGE_DEFAULT_PHOTO_LIP = 3;
export const COLLAGE_MIN_BORDER = 6;
export const COLLAGE_MAX_BORDER = 35;
export const COLLAGE_MAX_FRAMES = 20;

export interface CollageLayer {
  key: 'front' | 'back' | 'overlay';
  name: string;
  nameAr: string;
  material: 'mdf' | 'accent';
  thickness: number;
  z: number;
  outers: Point2D[][];
  holes: Point2D[][];
}

export interface CollagePhotoPrint {
  width: number;
  height: number;
  count: number;
}

export interface CollageIslandReport {
  components: number;
  areas: number[];
  bridges: number;
  /** True when auto-bridging produced one connected Front Face. */
  welded: boolean;
}

export interface CollageFrameMetrics {
  width: number;
  height: number;
  depth: number;
  frameCount: number;
  frontContours: number;
  frontVertices: number;
  islands: CollageIslandReport;
  photoPrints: CollagePhotoPrint[];
  keyholes: number;
  easel: { legs: number; slotWidth: number; slotDepth: number } | null;
  pieces: number;
  /** The measured open text bay in final mm (the auto-fit guarantee). */
  textBay: { width: number; height: number };
  /** Welded decor letters (L-O-V-E / H-O-M-E stacks). */
  decorLetters: number;
  /** Decorative (non-photo) accent hearts. */
  hearts: number;
}

export interface CollageFrameModel {
  spec: Required<Omit<CollageFrameSpec, 'preset' | 'customShell' | 'frames' | 'text'>> & {
    preset: CollagePresetId | 'custom';
    customShell: Point2D[] | null;
    frames: CollagePhotoFrame[];
    text: CollageTextSpec;
  };
  layers: {
    front: CollageLayer;
    back: CollageLayer | null;
    overlay: CollageLayer | null;
  };
  parts: Part2D[];
  metrics: CollageFrameMetrics;
  warnings: string[];
}

/* ────────────────────────────────────────────────────────────────────────── */
/*  Small geometry helpers                                                    */
/* ────────────────────────────────────────────────────────────────────────── */

const DEG = Math.PI / 180;
const EPS = 1e-7;

/**
 * Booleans emit points on a 1 µm grid; the DXF R12 writer (and every cutter)
 * treats a segment shorter than 0.01 mm as a zero-length line. Snap/merge
 * those micro-edges once, at the CAD tolerances of the studio.
 */
function cleanCutRing(points: readonly Point2D[], minEdge = 0.01): Point2D[] {
  const out: Point2D[] = [];
  for (const p of points) {
    if (!Number.isFinite(p[0]) || !Number.isFinite(p[1])) continue;
    const last = out[out.length - 1];
    if (!last || Math.hypot(p[0] - last[0], p[1] - last[1]) >= minEdge) out.push([p[0], p[1]]);
  }
  while (out.length > 2 && Math.hypot(out[0][0] - out[out.length - 1][0], out[0][1] - out[out.length - 1][1]) < minEdge) {
    out.pop();
  }
  return out;
}

/**
 * Ring winding contract for the Boolean pipeline.
 *
 * Every positive solid MUST reach a NonZero union with the SAME winding: a
 * clockwise ring cancels the material it overlaps instead of welding to it
 * (that is why `heartPoints`, which returns a clockwise loop, used to punch its
 * own quarters out of the welded frames). Outer loops are forced CCW, inner
 * loops (shell opening) CW.
 */
function toCcwRing(points: readonly Point2D[]): Point2D[] {
  const ring = points.map((p) => [p[0], p[1]] as Point2D);
  return signedArea(ring) < 0 ? ring.reverse() : ring;
}

function toCwRing(points: readonly Point2D[]): Point2D[] {
  const ring = points.map((p) => [p[0], p[1]] as Point2D);
  return signedArea(ring) > 0 ? ring.reverse() : ring;
}

function rotatePolygon(points: readonly Point2D[], deg: number, cx = 0, cy = 0): Point2D[] {
  if (!deg) return points.map((p) => [p[0], p[1]] as Point2D);
  const a = deg * DEG;
  const c = Math.cos(a);
  const s = Math.sin(a);
  return points.map(([x, y]) => {
    const dx = x - cx;
    const dy = y - cy;
    return [cx + dx * c - dy * s, cy + dx * s + dy * c] as Point2D;
  });
}

function translatePolygon(points: readonly Point2D[], dx: number, dy: number): Point2D[] {
  return points.map(([x, y]) => [x + dx, y + dy] as Point2D);
}

function scalePolygon(points: readonly Point2D[], sx: number, sy = sx): Point2D[] {
  return points.map(([x, y]) => [x * sx, y * sy] as Point2D);
}

function ellipsePoints(cx: number, cy: number, rx: number, ry: number, segments = 48): Point2D[] {
  const pts: Point2D[] = [];
  const n = Math.max(12, Math.round(segments));
  for (let i = 0; i < n; i++) {
    const a = (2 * Math.PI * i) / n;
    pts.push([cx + rx * Math.cos(a), cy + ry * Math.sin(a)]);
  }
  return pts;
}

/**
 * Remove near-duplicate and collinear points from a closed ring so boolean
 * operations never see sub-micron edges or a doubled cusp vertex.
 */
function dedupeRing(points: readonly Point2D[], minEdge = 0.2): Point2D[] {
  const out: Point2D[] = [];
  for (const p of points) {
    const last = out[out.length - 1];
    if (!last || Math.hypot(p[0] - last[0], p[1] - last[1]) >= minEdge) out.push([p[0], p[1]]);
  }
  if (out.length > 1) {
    const first = out[0];
    const last = out[out.length - 1];
    if (Math.hypot(first[0] - last[0], first[1] - last[1]) < minEdge) out.pop();
  }
  if (out.length < 3) return points.map((p) => [p[0], p[1]] as Point2D);
  const collinear: Point2D[] = [];
  for (let i = 0; i < out.length; i++) {
    const a = out[(i - 1 + out.length) % out.length];
    const b = out[i];
    const c = out[(i + 1) % out.length];
    const cross = (b[0] - a[0]) * (c[1] - b[1]) - (b[1] - a[1]) * (c[0] - b[0]);
    const len = Math.hypot(c[0] - a[0], c[1] - a[1]);
    if (Math.abs(cross) > 1e-4 * Math.max(1, len)) collinear.push(b);
  }
  return collinear.length >= 3 ? collinear : out;
}

/** Classic heart curve normalised into a w × h box centred at (cx, cy). */
export function heartPoints(cx: number, cy: number, w: number, h: number, samples = 72): Point2D[] {
  const raw: Point2D[] = [];
  const n = Math.max(24, samples);
  // Start half a step after the cusp (t = 0) so the doubled cusp vertex never
  // reaches the boolean engine.
  for (let i = 0; i < n; i++) {
    const t = (2 * Math.PI * (i + 0.5)) / n;
    const x = 16 * Math.pow(Math.sin(t), 3);
    const y =
      13 * Math.cos(t) - 5 * Math.cos(2 * t) - 2 * Math.cos(3 * t) - Math.cos(4 * t);
    raw.push([x, y]);
  }
  const b = boundsOf(raw);
  const sx = w / Math.max(1e-6, b.width);
  const sy = h / Math.max(1e-6, b.height);
  return dedupeRing(
    raw.map(
      ([x, y]) => [cx + (x - (b.minX + b.maxX) / 2) * sx, cy + (y - (b.minY + b.maxY) / 2) * sy] as Point2D
    ),
    0.35
  );
}

function rectPoints(cx: number, cy: number, w: number, h: number): Point2D[] {
  const x0 = cx - w / 2;
  const y0 = cy - h / 2;
  return [
    [x0, y0],
    [x0 + w, y0],
    [x0 + w, y0 + h],
    [x0, y0 + h],
  ];
}

function ringPolygon(shape: CollageFrameShape, cx: number, cy: number, w: number, h: number, border: number): Point2D[] {
  switch (shape) {
    case 'circle':
      return ellipsePoints(cx, cy, w / 2 + border, h / 2 + border, 56);
    case 'heart':
      return heartPoints(cx, cy, w + 2 * border, h + 2 * border, 64);
    case 'rounded_rect':
      return roundedRectPoints(
        cx - w / 2 - border,
        cy - h / 2 - border,
        w + 2 * border,
        h + 2 * border,
        Math.min(14, border * 0.8),
        10
      );
    default:
      return rectPoints(cx, cy, w + 2 * border, h + 2 * border);
  }
}

function openingPolygon(shape: CollageFrameShape, cx: number, cy: number, w: number, h: number): Point2D[] {
  switch (shape) {
    case 'circle':
      return ellipsePoints(cx, cy, w / 2, h / 2, 56);
    case 'heart':
      return heartPoints(cx, cy, w, h, 64);
    case 'rounded_rect':
      return roundedRectPoints(cx - w / 2, cy - h / 2, w, h, Math.min(8, Math.min(w, h) * 0.18), 8);
    default:
      return rectPoints(cx, cy, w, h);
  }
}

/* ────────────────────────────────────────────────────────────────────────── */
/*  Clipper2 wrappers (1 µm grid)                                             */
/* ────────────────────────────────────────────────────────────────────────── */

function unionPaths(solids: readonly Point2D[][]): Path64[] {
  const paths = solids
    .filter((s) => s.length >= 3)
    .map((s) => toPath(s))
    .filter((p) => p.length >= 3);
  if (paths.length === 0) return [];
  try {
    return union(paths, FillRule.NonZero);
  } catch {
    return [];
  }
}

function subtractPaths(subject: readonly Path64[], cuts: readonly Point2D[][]): Path64[] {
  const clip = cuts.filter((c) => c.length >= 3).map((c) => toPath(c));
  if (clip.length === 0) return subject.map((p) => p.map((q) => ({ ...q })));
  try {
    return difference(subject as Path64[], clip, FillRule.NonZero);
  } catch {
    return subject.map((p) => p.map((q) => ({ ...q })));
  }
}

interface RingGroup {
  outers: Point2D[][];
  holes: Point2D[][];
}

function groupRings(paths: readonly Path64[]): RingGroup {
  const rings = paths
    .map((p) => cleanPolygon(fromPath(p)))
    .filter((r) => r.length >= 3);
  const areas = rings.map((r) => signedArea(r));
  let maxAbs = 0;
  let maxIdx = -1;
  for (let i = 0; i < areas.length; i++) {
    if (Math.abs(areas[i]) > maxAbs) {
      maxAbs = Math.abs(areas[i]);
      maxIdx = i;
    }
  }
  const flip = maxIdx >= 0 && areas[maxIdx] < 0;
  const outers: Point2D[][] = [];
  const holes: Point2D[][] = [];
  rings.forEach((ring, i) => {
    const area = flip ? -areas[i] : areas[i];
    const pts = flip ? [...ring].reverse() : ring;
    if (Math.abs(area) < 1e-6) return; // degenerate speck
    if (area > 0) {
      try {
        outers.push(canonicalOuter(pts));
      } catch {
        outers.push(pts);
      }
    } else {
      holes.push(pts);
    }
  });
  return { outers, holes };
}

interface Island {
  outer: Point2D[];
  holes: Point2D[][];
  area: number;
}

function splitIslands(paths: readonly Path64[]): Island[] {
  const group = groupRings(paths);
  const outerRings = group.outers
    .map((o) => ({ pts: o, area: Math.abs(signedArea(o)) }))
    .sort((a, b) => b.area - a.area);
  const islands: Island[] = outerRings.map((o) => ({ outer: o.pts, holes: [], area: o.area }));
  if (islands.length === 0) return islands;
  for (const hole of group.holes) {
    const probe = hole[0];
    let best: Island | null = null;
    for (const isl of islands) {
      if (!pointInPolygon(probe, isl.outer)) continue;
      if (!best || isl.area < best.area) best = isl;
    }
    if (best) best.holes.push(hole);
  }
  return islands;
}

/**
 * Drop unmanufacturable slivers (sub-2 mm² islands, sub-0.05 mm² holes) that
 * near-tangent boolean contacts can produce. Real Arabic dots and hearts are
 * far larger than these thresholds.
 */
function pruneSlivers(paths: readonly Path64[], minIsland = 2, minHole = 0.05): Path64[] {
  const islands = splitIslands(paths);
  const kept: Point2D[][] = [];
  for (const isl of islands) {
    if (isl.area < minIsland) continue;
    kept.push(isl.outer);
    for (const h of isl.holes) {
      if (Math.abs(signedArea(h)) >= minHole) kept.push(h);
    }
  }
  if (kept.length === 0) return paths.map((p) => p);
  return kept.map((p) => toPath(p));
}

function pointInPolygon(p: Point2D, poly: readonly Point2D[]): boolean {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, yi] = poly[i];
    const [xj, yj] = poly[j];
    const crosses = yi > p[1] !== yj > p[1] && p[0] < ((xj - xi) * (p[1] - yi)) / (yj - yi) + xi;
    if (crosses) inside = !inside;
  }
  return inside;
}

function inflateRing(points: readonly Point2D[], delta: number): Point2D[] {
  if (Math.abs(delta) < 1e-6 || points.length < 3) return points.map((p) => [p[0], p[1]] as Point2D);
  try {
    const res = inflatePathsD([toPath(points)], delta, JoinType.Miter, EndType.Polygon, 2, 4);
    if (!res || res.length === 0) return [];
    let best = res[0];
    for (const p of res) {
      let ab = 0;
      let ap = 0;
      for (let i = 0; i < p.length; i++) {
        const a = p[i];
        const b = p[(i + 1) % p.length];
        ap += a.x * b.y - b.x * a.y;
      }
      for (let i = 0; i < best.length; i++) {
        const a = best[i];
        const b = best[(i + 1) % best.length];
        ab += a.x * b.y - b.x * a.y;
      }
      if (Math.abs(ap) > Math.abs(ab)) best = p;
    }
    const pts = fromPath(best);
    return pts.length >= 3 ? cleanPolygon(pts) : [];
  } catch {
    return [];
  }
}

/**
 * WELD CLOSING (the fix for the detached front face).
 *
 * Every preset frame fills its grid cell EXACTLY (`width = cell.w - 2·border`
 * and `ringPolygon` adds the border back), so neighbouring cells share an exact
 * edge and diagonal neighbours share a single corner. A raw NonZero union of
 * such solids only makes them *touch*: Clipper keeps them as separate islands
 * with a pinch vertex, which shows up as a self-intersection and blocks the
 * "one welded front piece" contract.
 *
 * A morphological closing — dilate every solid by `eps`, union, erode the
 * union by `eps` — turns each exact contact into a real ε-wide weld bead while
 * leaving the outer silhouette (and therefore the visual design) unchanged.
 */
function weldClosing(solids: readonly Point2D[][], eps: number): Path64[] {
  if (!(eps > 0)) return unionPaths(solids);
  // `toPath` produces the 1 µm integer grid, and `inflatePathsD` takes its
  // delta in the SAME units as the coordinates it is given, so the offset is
  // converted to the grid here (the historical `inflateRing` helper passed a
  // millimetre delta straight into grid coordinates, which silently made it a
  // ~µm no-op; this pass cannot rely on that).
  const delta = eps * GRID;
  const grown: Path64[] = [];
  for (const solid of solids) {
    if (solid.length < 3) continue;
    try {
      const res = inflatePathsD([toPath(solid)], delta, JoinType.Miter, EndType.Polygon, 2, 4);
      for (const p of res) if (p.length >= 3) grown.push(p);
    } catch {
      /* fall back to the raw solid */
    }
  }
  if (grown.length === 0) return unionPaths(solids);
  let merged: Path64[] = [];
  try {
    merged = union(grown, FillRule.NonZero);
  } catch {
    return unionPaths(solids);
  }
  if (merged.length === 0) return unionPaths(solids);
  // Erode the dilated union back: outers shrink, any newly enclosed hole grows.
  const shrunk: Path64[] = [];
  for (const path of merged) {
    if (path.length < 3) continue;
    try {
      const res = inflatePathsD([path], -delta, JoinType.Miter, EndType.Polygon, 2, 4);
      for (const p of res) if (p.length >= 3) shrunk.push(p);
    } catch {
      /* keep the un-eroded ring */
    }
  }
  return shrunk.length > 0 ? shrunk : merged;
}

/**
 * Clipper's canonical normalisation pass.
 *
 * A single NonZero union of the whole path set splits every weakly-simple
 * (self-touching / pinched) ring into simple loops and re-emits outers CCW and
 * holes CW. Never call this per ring — a hole unioned on its own would be
 * re-classified as an outer solid.
 */
function normalisePaths(paths: readonly Path64[]): Path64[] {
  const input = paths.filter((p) => p.length >= 3).map((p) => p.map((q) => ({ ...q })));
  if (input.length === 0) return [];
  try {
    const res = union(input, FillRule.NonZero);
    if (res && res.length > 0) return res;
  } catch {
    /* fall through to the raw paths */
  }
  return input;
}

/** Drop an EXACTLY repeated vertex (the 1 µm grid can emit the same point twice). */
function dedupePath(path: readonly { x: number; y: number }[]): Path64 {
  const seen = new Set<string>();
  const out: Path64 = [];
  for (const p of path) {
    const key = `${p.x},${p.y}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ x: p.x, y: p.y });
  }
  return out;
}

function intersectAreaWith(paths: readonly Point2D[][], other: readonly Point2D[][], cap = 1e9): number {
  if (paths.length === 0 || other.length === 0) return 0;
  try {
    const res = intersect(
      paths.filter((p) => p.length >= 3).map((p) => toPath(p)),
      other.filter((p) => p.length >= 3).map((p) => toPath(p)),
      FillRule.NonZero
    );
    let total = 0;
    for (const p of res) total += Math.abs(signedArea(fromPath(p)));
    return Math.min(total, cap);
  } catch {
    return 0;
  }
}

/* ────────────────────────────────────────────────────────────────────────── */
/*  Deterministic block-glyph engine (Headless CLI + instant init)            */
/* ────────────────────────────────────────────────────────────────────────── */

interface GlyphStroke {
  /** Centre-line points in em units (y-up, cap height = 1 em). */
  pts: [number, number][];
  /** Stroke half-thickness in em units (default GLYPH_HALF_T). */
  t?: number;
}

interface GlyphDef {
  /** Advance width in em units (cap height is exactly 1 em). */
  w: number;
  strokes: GlyphStroke[];
}

/** Default stroke half-thickness: an 0.18 em wide solid stroke. */
const GLYPH_HALF_T = 0.09;

/** A CLOSED ellipse centre-line (sampled) in em units, last point == first. */
function ellipsePolyline(cx: number, cy: number, rx: number, ry: number, n = 32): [number, number][] {
  const pts: [number, number][] = [];
  for (let i = 0; i < n; i++) {
    const a = (2 * Math.PI * i) / n;
    pts.push([cx + rx * Math.cos(a), cy + ry * Math.sin(a)]);
  }
  pts.push([pts[0][0], pts[0][1]]);
  return pts;
}

/**
 * Solid quads of a stroked centre-line: one quad per segment plus a square
 * joint at every vertex, so a diagonal letter (V, W, X, K, A, M, N, Y, Z,
 * digits) never tears into separate islands — every glyph must cut as ONE
 * welded piece. All quads are emitted CCW so a NonZero union ADDS them.
 */
function strokePolyline(pts: readonly [number, number][], halfT: number): Point2D[][] {
  const quads: Point2D[][] = [];
  const n = pts.length;
  if (n === 0) return quads;
  if (n === 1) {
    quads.push(rectPoints(pts[0][0], pts[0][1], 2 * halfT, 2 * halfT));
    return quads;
  }
  for (let i = 0; i < n - 1; i++) {
    const a = pts[i];
    const b = pts[i + 1];
    const dx = b[0] - a[0];
    const dy = b[1] - a[1];
    const len = Math.hypot(dx, dy);
    if (len < 1e-9) continue;
    const nx = (-dy / len) * halfT;
    const ny = (dx / len) * halfT;
    quads.push([
      [a[0] + nx, a[1] + ny],
      [a[0] - nx, a[1] - ny],
      [b[0] - nx, b[1] - ny],
      [b[0] + nx, b[1] + ny],
    ]);
    quads.push(rectPoints(b[0], b[1], 2 * halfT, 2 * halfT));
  }
  quads.push(rectPoints(pts[0][0], pts[0][1], 2 * halfT, 2 * halfT));
  return quads;
}

/**
 * Deterministic capital-letter set. Every letter is a set of stroked
 * centre-lines (cap height exactly 1 em, y-up) whose joints overlap, so the
 * union is one clean solid with valid CCW outer winding and CW counters
 * (`groupRings` classifies them). Round letters are true rings.
 */
const GLYPHS: Record<string, GlyphDef> = {
  A: {
    w: 0.7,
    strokes: [
      { pts: [[0, 0], [0.35, 1]] },
      { pts: [[0.35, 1], [0.7, 0]] },
      { pts: [[0.09, 0.3], [0.61, 0.3]] },
    ],
  },
  B: {
    w: 0.64,
    strokes: [
      { pts: [[0, 0], [0, 1]] },
      { pts: [[0, 1], [0.4, 1], [0.55, 0.86], [0.4, 0.55], [0, 0.55]] },
      { pts: [[0, 0.55], [0.44, 0.55], [0.6, 0.38], [0.44, 0], [0, 0]] },
    ],
  },
  C: {
    w: 0.6,
    strokes: [
      { pts: [[0.55, 0.82], [0.36, 1], [0.12, 0.84], [0, 0.52], [0.12, 0.14], [0.36, 0], [0.55, 0.18]] },
    ],
  },
  D: {
    w: 0.64,
    strokes: [
      { pts: [[0, 0], [0, 1]] },
      { pts: [[0, 1], [0.38, 0.94], [0.58, 0.64], [0.58, 0.34], [0.38, 0.06], [0, 0]] },
    ],
  },
  E: {
    w: 0.58,
    strokes: [
      { pts: [[0, 0], [0, 1]] },
      { pts: [[0, 1], [0.58, 1]] },
      { pts: [[0, 0.5], [0.46, 0.5]] },
      { pts: [[0, 0], [0.58, 0]] },
    ],
  },
  F: {
    w: 0.56,
    strokes: [
      { pts: [[0, 0], [0, 1]] },
      { pts: [[0, 1], [0.56, 1]] },
      { pts: [[0, 0.5], [0.46, 0.5]] },
    ],
  },
  G: {
    w: 0.66,
    strokes: [
      { pts: [[0.56, 0.82], [0.36, 1], [0.12, 0.84], [0, 0.52], [0.12, 0.14], [0.36, 0], [0.56, 0.16]] },
      { pts: [[0.6, 0.44], [0.6, 0.16]] },
      { pts: [[0.6, 0.44], [0.34, 0.44]] },
    ],
  },
  H: {
    w: 0.64,
    strokes: [
      { pts: [[0, 0], [0, 1]] },
      { pts: [[0.64, 0], [0.64, 1]] },
      { pts: [[0, 0.5], [0.64, 0.5]] },
    ],
  },
  I: {
    w: 0.26,
    strokes: [
      { pts: [[0.13, 0], [0.13, 1]] },
      { pts: [[0, 1], [0.26, 1]] },
      { pts: [[0, 0], [0.26, 0]] },
    ],
  },
  J: {
    w: 0.48,
    strokes: [
      { pts: [[0.02, 0.9], [0.44, 0.9]] },
      { pts: [[0.34, 0.9], [0.34, 0.16], [0.24, 0], [0.1, 0], [0, 0.14]] },
    ],
  },
  K: {
    w: 0.66,
    strokes: [
      { pts: [[0, 0], [0, 1]] },
      { pts: [[0.04, 0.48], [0.56, 1]] },
      { pts: [[0.04, 0.52], [0.58, 0]] },
    ],
  },
  L: {
    w: 0.54,
    strokes: [
      { pts: [[0, 0], [0, 1]] },
      { pts: [[0, 0], [0.54, 0]] },
    ],
  },
  M: {
    w: 0.92,
    strokes: [
      { pts: [[0, 0], [0, 1]] },
      { pts: [[0, 1], [0.46, 0.36]] },
      { pts: [[0.46, 0.36], [0.92, 1]] },
      { pts: [[0.92, 1], [0.92, 0]] },
    ],
  },
  N: {
    w: 0.68,
    strokes: [
      { pts: [[0, 0], [0, 1]] },
      { pts: [[0, 1], [0.68, 0]] },
      { pts: [[0.68, 0], [0.68, 1]] },
    ],
  },
  O: {
    w: 0.72,
    strokes: [{ pts: ellipsePolyline(0.36, 0.5, 0.28, 0.42) }],
  },
  P: {
    w: 0.62,
    strokes: [
      { pts: [[0, 0], [0, 1]] },
      { pts: [[0, 1], [0.4, 1], [0.56, 0.84], [0.4, 0.58], [0, 0.58]] },
    ],
  },
  Q: {
    w: 0.72,
    strokes: [
      { pts: ellipsePolyline(0.36, 0.5, 0.28, 0.42) },
      { pts: [[0.4, 0.24], [0.7, -0.04]] },
    ],
  },
  R: {
    w: 0.64,
    strokes: [
      { pts: [[0, 0], [0, 1]] },
      { pts: [[0, 1], [0.4, 1], [0.56, 0.84], [0.4, 0.56], [0, 0.56]] },
      { pts: [[0.26, 0.56], [0.62, 0]] },
    ],
  },
  S: {
    w: 0.6,
    strokes: [
      { pts: [[0.54, 0.84], [0.34, 1], [0.1, 0.86], [0.1, 0.64], [0.34, 0.5], [0.5, 0.38], [0.5, 0.14], [0.32, 0], [0.08, 0.14]] },
    ],
  },
  T: {
    w: 0.62,
    strokes: [
      { pts: [[0, 1], [0.62, 1]] },
      { pts: [[0.31, 1], [0.31, 0]] },
    ],
  },
  U: {
    w: 0.66,
    strokes: [
      { pts: [[0, 0.92], [0, 0.2], [0.16, 0], [0.5, 0], [0.66, 0.2], [0.66, 0.92]] },
    ],
  },
  V: {
    w: 0.66,
    strokes: [
      { pts: [[0, 1], [0.33, 0]] },
      { pts: [[0.33, 0], [0.66, 1]] },
    ],
  },
  W: {
    w: 0.96,
    strokes: [
      { pts: [[0, 1], [0.24, 0.04]] },
      { pts: [[0.24, 0.04], [0.48, 0.62]] },
      { pts: [[0.48, 0.62], [0.72, 0.04]] },
      { pts: [[0.72, 0.04], [0.96, 1]] },
    ],
  },
  X: {
    w: 0.66,
    strokes: [
      { pts: [[0, 0], [0.66, 1]] },
      { pts: [[0.66, 0], [0, 1]] },
    ],
  },
  Y: {
    w: 0.66,
    strokes: [
      { pts: [[0, 1], [0.33, 0.48]] },
      { pts: [[0.66, 1], [0.33, 0.48]] },
      { pts: [[0.33, 0.48], [0.33, 0]] },
    ],
  },
  Z: {
    w: 0.62,
    strokes: [
      { pts: [[0, 1], [0.62, 1]] },
      { pts: [[0.62, 1], [0, 0]] },
      { pts: [[0, 0], [0.62, 0]] },
    ],
  },
  '0': {
    w: 0.7,
    strokes: [
      { pts: ellipsePolyline(0.35, 0.5, 0.26, 0.42) },
      { pts: [[0.14, 0.22], [0.56, 0.78]] },
    ],
  },
  '1': {
    w: 0.4,
    strokes: [
      { pts: [[0.1, 0.72], [0.26, 0.92], [0.26, 0]] },
      { pts: [[0.1, 0], [0.4, 0]] },
    ],
  },
  '2': {
    w: 0.62,
    strokes: [
      { pts: [[0.06, 0.8], [0.28, 1], [0.5, 0.86], [0.5, 0.62], [0.38, 0.4], [0.06, 0.06], [0.06, 0], [0.58, 0]] },
    ],
  },
  '3': {
    w: 0.6,
    strokes: [
      { pts: [[0.08, 0.86], [0.3, 1], [0.52, 0.86], [0.52, 0.62], [0.3, 0.52], [0.52, 0.42], [0.52, 0.14], [0.3, 0], [0.08, 0.14]] },
    ],
  },
  '4': {
    w: 0.64,
    strokes: [
      { pts: [[0.44, 0], [0.44, 1]] },
      { pts: [[0.44, 1], [0.04, 0.3]] },
      { pts: [[0.04, 0.3], [0.62, 0.3]] },
    ],
  },
  '5': {
    w: 0.6,
    strokes: [
      { pts: [[0.56, 1], [0.12, 1]] },
      { pts: [[0.12, 1], [0.12, 0.56]] },
      { pts: [[0.12, 0.56], [0.34, 0.62], [0.52, 0.5], [0.52, 0.16], [0.32, 0], [0.08, 0.14]] },
    ],
  },
  '6': {
    w: 0.62,
    strokes: [
      { pts: [[0.52, 0.98], [0.28, 0.66], [0.12, 0.36], [0.2, 0.1], [0.4, 0], [0.56, 0.18], [0.5, 0.44], [0.28, 0.5], [0.12, 0.34]] },
    ],
  },
  '7': {
    w: 0.6,
    strokes: [
      { pts: [[0, 1], [0.6, 1]] },
      { pts: [[0.6, 1], [0.24, 0]] },
    ],
  },
  '8': {
    w: 0.64,
    strokes: [
      { pts: ellipsePolyline(0.32, 0.74, 0.2, 0.24) },
      { pts: ellipsePolyline(0.32, 0.3, 0.26, 0.3) },
    ],
  },
  '9': {
    w: 0.62,
    strokes: [
      { pts: [[0.1, 0.02], [0.34, 0.34], [0.5, 0.64], [0.42, 0.9], [0.22, 1], [0.06, 0.82], [0.12, 0.56], [0.34, 0.5], [0.5, 0.66]] },
    ],
  },
  '&': {
    w: 0.72,
    strokes: [
      { pts: [[0.62, 0.02], [0.3, 0.34], [0.26, 0.58], [0.38, 0.8], [0.52, 0.86], [0.56, 0.7], [0.42, 0.52], [0.18, 0.4], [0.08, 0.22], [0.14, 0.04], [0.32, 0], [0.52, 0.12]] },
    ],
  },
  '-': { w: 0.4, strokes: [{ pts: [[0, 0.48], [0.4, 0.48]] }] },
  '.': { w: 0.26, strokes: [{ pts: [[0.13, 0.06], [0.13, 0.13]] }] },
  ',': { w: 0.26, strokes: [{ pts: [[0.14, 0.1], [0.1, -0.06]] }] },
  "'": { w: 0.24, strokes: [{ pts: [[0.12, 0.98], [0.12, 0.8]] }] },
  ' ': { w: 0.34, strokes: [] },
};

const FALLBACK_GLYPH: GlyphDef = {
  w: 0.6,
  strokes: [
    { pts: [[0, 0], [0, 1]] },
    { pts: [[0, 0], [0.6, 0]] },
    { pts: [[0, 1], [0.6, 1]] },
    { pts: [[0.6, 0], [0.6, 1]] },
  ],
};

function glyphFor(ch: string): GlyphDef {
  const key = ch.toUpperCase();
  return GLYPHS[key] ?? FALLBACK_GLYPH;
}

/** Advance width of a deterministic wordmark at `sizeMm` cap height. */
export function estimateWordWidth(text: string, sizeMm: number, letterSpacing = 0): number {
  const chars = [...(text ?? '')];
  if (chars.length === 0) return 0;
  const size = Math.max(4, sizeMm);
  // A 0.26 em letter gap keeps neighbouring serifs/strokes clear of each
  // other, so the baseline weld tab can never enclose a stray letter slot.
  const gapEm = 0.26 + Math.max(0, letterSpacing) / size;
  let w = 0;
  for (const ch of chars) w += glyphFor(ch).w + gapEm;
  return Math.max(0, (w - gapEm) * size);
}

/**
 * Deterministic block-letter contours for `text` (Arabic falls back to the
 * browser canvas vectorizer; unsupported Latin glyphs use a clean placeholder).
 * Returns upright (y-up) mm contours centred on the origin. Adjacent glyphs of
 * a word are welded by a thin baseline bar so the word is ONE cut piece.
 */
export function buildGlyphContours(
  text: string,
  sizeMm: number,
  letterSpacing = 0,
  connector = true
): TextContour[] {
  const chars = [...(text ?? '')];
  const size = Math.max(4, sizeMm);
  const gapEm = 0.26 + Math.max(0, letterSpacing) / size;
  const solids: Point2D[][] = [];
  const baseBand = GLYPH_HALF_T * size;
  let pen = 0;
  let prevBaseRight: number | null = null;
  for (const ch of chars) {
    const g = glyphFor(ch);
    if (g.strokes.length === 0) {
      // A space separates words; the solver's weld tabs join each word to the
      // tableau, so no long underline bar is cut under the gap.
      prevBaseRight = null;
      pen += g.w + gapEm;
      continue;
    }
    let baseMin = Infinity;
    let baseMax = -Infinity;
    for (const stroke of g.strokes) {
      const halfT = (stroke.t ?? GLYPH_HALF_T) * size;
      const scaled = stroke.pts.map(
        ([x, y]) => [(pen + x) * size, y * size] as [number, number]
      );
      for (const quad of strokePolyline(scaled, halfT)) solids.push(toCcwRing(quad));
      // The material extent INSIDE the baseline band: a welded baseline tab
      // must bite real stroke material on both sides, otherwise it only
      // touches (a butt joint) and the letters stay separate islands.
      for (let i = 0; i < scaled.length - 1; i++) {
        const a = scaled[i];
        const b = scaled[i + 1];
        // SAMPLE the segment where it actually crosses the baseline band — a
        // diagonal's whole bbox would wrongly claim the glyph reaches the
        // baseline at its top vertex (the V/A/M defect).
        for (let k = 0; k <= 12; k++) {
          const t = k / 12;
          const py = a[1] + (b[1] - a[1]) * t;
          if (py < -baseBand - halfT || py > baseBand + halfT) continue;
          const px = a[0] + (b[0] - a[0]) * t;
          if (px - halfT < baseMin) baseMin = px - halfT;
          if (px + halfT > baseMax) baseMax = px + halfT;
        }
      }
    }
    if (prevBaseRight !== null && connector && Number.isFinite(baseMin)) {
      // A thin baseline tab biting 1 mm into BOTH glyphs keeps the word ONE
      // cut piece without filling the open space between the letters.
      // A real bite (stroke half + 2 mm) into both glyphs: a 1 mm bite only
      // grazes the round letters and the union keeps them separate.
      const x0 = Math.min(prevBaseRight, baseMin) - (baseBand + 2);
      const x1 = Math.max(prevBaseRight, baseMin) + (baseBand + 2);
      // A thin baseline tab: it bites the round letters' lowest stroke (their
      // ring bottom reaches y ≈ 0) without filling the open letter spacing.
      solids.push(
        toCcwRing(rectPoints((x0 + x1) / 2, 0, Math.max(2, x1 - x0), Math.max(1.6, 0.06 * size)))
      );
    }
    prevBaseRight = Number.isFinite(baseMax) ? baseMax : null;
    pen += g.w + gapEm;
  }
  if (solids.length === 0) return [];
  const b = boundsOf(solids.flat());
  if (!Number.isFinite(b.minX) || !Number.isFinite(b.minY)) return [];
  const cx = (b.minX + b.maxX) / 2;
  const cy = (b.minY + b.maxY) / 2;
  const group = groupRings(unionPaths(solids));
  // A sub-mm Boolean speck is not a letter: drop it instead of cutting it.
  const outers = group.outers.filter((p) => Math.abs(signedArea(p)) >= 0.5);
  const holes = group.holes.filter((p) => Math.abs(signedArea(p)) >= 0.2);
  return [
    ...outers.map((p) => ({
      points: p.map(([x, y]) => [x - cx, y - cy] as Point2D),
      isHole: false,
    })),
    ...holes.map((p) => ({
      points: p.map(([x, y]) => [x - cx, y - cy] as Point2D),
      isHole: true,
    })),
  ];
}
/* ────────────────────────────────────────────────────────────────────────── */
/*  Presets                                                                   */
/* ────────────────────────────────────────────────────────────────────────── */

interface PresetCell {
  x: number;
  y: number;
  w: number;
  h: number;
  shape?: CollageFrameShape;
}

interface PresetDecorLetter {
  char: string;
  cx: number;
  cy: number;
  sizeMm: number;
}

interface PresetHeart {
  cx: number;
  cy: number;
  w: number;
  h: number;
}

interface PresetStrut {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  width: number;
}

interface PresetLayout {
  cells: PresetCell[];
  baseWidth: number;
  text: Partial<CollageTextSpec> & { cx: number; cy: number; sizeMm: number };
  decorLetters?: PresetDecorLetter[];
  hearts?: PresetHeart[];
  struts?: PresetStrut[];
  shell: CollageShellMode;
  rimWidth?: number;
  frameShape?: CollageFrameShape;
  backLayerMode?: CollageBackMode;
  mountingStyle?: CollageMountStyle;
  attachmentMode?: CollageAttachmentMode;
}

function familyCrossLayout(): PresetLayout {
  const cells: PresetCell[] = [];
  const topRow: [number, number][] = [
    [-240, -80],
    [-80, 80],
    [80, 240],
  ];
  for (const [x0, x1] of topRow) cells.push({ x: (x0 + x1) / 2, y: 170, w: x1 - x0, h: 120 });
  cells.push({ x: -180, y: 35, w: 120, h: 150 });
  cells.push({ x: 180, y: 35, w: 120, h: 150 });
  const bottomRow: [number, number][] = [
    [-240, -90],
    [-90, 90],
    [90, 240],
  ];
  for (const [x0, x1] of bottomRow) cells.push({ x: (x0 + x1) / 2, y: -100, w: x1 - x0, h: 120 });
  return {
    cells,
    baseWidth: 480,
    text: { text: 'FAMILY', cx: 0, cy: 35, sizeMm: 60, font: 'english_bold' },
    shell: 'auto_frames',
  };
}

function memoriesGridLayout(): PresetLayout {
  const colEdges = [-240, -120, 0, 120, 240];
  const rowEdges = [-195, -65, 65, 195];
  const cells: PresetCell[] = [];
  for (let r = 0; r < 3; r++) {
    for (let c = 0; c < 4; c++) {
      const isTextBay = r === 1 && (c === 1 || c === 2);
      if (isTextBay) continue;
      cells.push({
        x: (colEdges[c] + colEdges[c + 1]) / 2,
        y: (rowEdges[r] + rowEdges[r + 1]) / 2,
        w: colEdges[c + 1] - colEdges[c],
        h: rowEdges[r + 1] - rowEdges[r],
      });
    }
  }
  return {
    cells,
    baseWidth: 480,
    text: { text: 'MEMORIES', cx: 0, cy: 0, sizeMm: 40, font: 'english_bold' },
    shell: 'rectangle',
    rimWidth: 16,
    backLayerMode: 'openwork_pockets',
  };
}

function loveCheckerLayout(): PresetLayout {
  // TRUE 4 × 2 checkerboard (`شطرنج الحب`): 5 column edges ⇒ 4 columns and
  // 3 row edges ⇒ 2 rows, so valid row indices are 0 (bottom) and 1 (top).
  // Columns 1/3 hold photo frames on the top row while columns 0/2 hold them
  // on the bottom row; the four L-O-V-E letters fill the alternate cells.
  // (The previous index-by-3 pushed the row index to 2, i.e. rowEdges[3] ===
  // undefined → NaN cell height → NaN frames/windows → the front face could
  // never be welded and the photo panes threw.)
  const colEdges = [-260, -130, 0, 130, 260];
  const rowEdges = [-180, 0, 180];
  const cols = colEdges.length - 1;
  const rows = rowEdges.length - 1;
  const cellOf = (c: number, r: number): PresetCell => {
    // Clamp against a malformed index so a layout can never emit NaN geometry.
    const ci = Math.max(0, Math.min(cols - 1, Math.round(c)));
    const ri = Math.max(0, Math.min(rows - 1, Math.round(r)));
    return {
      x: (colEdges[ci] + colEdges[ci + 1]) / 2,
      y: (rowEdges[ri] + rowEdges[ri + 1]) / 2,
      w: colEdges[ci + 1] - colEdges[ci],
      h: rowEdges[ri + 1] - rowEdges[ri],
    };
  };
  const cells: PresetCell[] = [
    { ...cellOf(1, 1), shape: 'rectangle' },
    { ...cellOf(3, 1), shape: 'rectangle' },
    { ...cellOf(0, 0), shape: 'rectangle' },
    { ...cellOf(2, 0), shape: 'rectangle' },
  ];
  const letterCell = (c: number, r: number, ch: string): PresetDecorLetter => {
    const cell = cellOf(c, r);
    return { char: ch, cx: cell.x, cy: cell.y, sizeMm: Math.min(cell.h, cell.w) * 0.78 };
  };
  return {
    cells,
    baseWidth: 520,
    text: { text: '', cx: 0, cy: 0, sizeMm: 40 },
    decorLetters: [
      letterCell(0, 1, 'L'),
      letterCell(2, 1, 'O'),
      letterCell(1, 0, 'V'),
      letterCell(3, 0, 'E'),
    ],
    hearts: [
      { cx: 0, cy: 0, w: 74, h: 66 },
      { cx: -130, cy: 0, w: 48, h: 43 },
      { cx: 130, cy: 0, w: 48, h: 43 },
    ],
    shell: 'auto_frames',
    attachmentMode: 'welded_plus_overlay',
  };
}

function loveRowsLayout(): PresetLayout {
  const colEdges = [-210, -70, 70, 210];
  const cells: PresetCell[] = [];
  for (let c = 0; c < 3; c++) {
    const x = (colEdges[c] + colEdges[c + 1]) / 2;
    cells.push({ x, y: 120, w: colEdges[c + 1] - colEdges[c], h: 120 });
    cells.push({ x, y: -120, w: colEdges[c + 1] - colEdges[c], h: 120 });
  }
  return {
    cells,
    baseWidth: 420,
    text: { text: 'LOVE', cx: 0, cy: 0, sizeMm: 86, font: 'bold_classic' },
    hearts: [
      { cx: -158, cy: 0, w: 126, h: 150 },
      { cx: 158, cy: 0, w: 126, h: 150 },
    ],
    shell: 'auto_frames',
  };
}

function homeVerticalLayout(): PresetLayout {
  const cells: PresetCell[] = [
    { x: -150, y: 165, w: 150, h: 120 },
    { x: -150, y: -165, w: 150, h: 120 },
    { x: 150, y: 55, w: 150, h: 120 },
    { x: 150, y: -55, w: 150, h: 120 },
  ];
  return {
    cells,
    baseWidth: 450,
    text: { text: '', cx: 0, cy: 0, sizeMm: 40 },
    decorLetters: [
      { char: 'H', cx: 0, cy: 165, sizeMm: 90 },
      { char: 'O', cx: 0, cy: 55, sizeMm: 90 },
      { char: 'M', cx: 0, cy: -55, sizeMm: 90 },
      { char: 'E', cx: 0, cy: -165, sizeMm: 90 },
    ],
    struts: [
      { x1: -75, y1: 165, x2: -18, y2: 165, width: 14 },
      { x1: -75, y1: -165, x2: -18, y2: -165, width: 14 },
      { x1: 75, y1: 55, x2: 18, y2: 55, width: 14 },
      { x1: 75, y1: -55, x2: 18, y2: -55, width: 14 },
      { x1: 0, y1: 120, x2: 0, y2: 100, width: 16 },
      { x1: 0, y1: 10, x2: 0, y2: -10, width: 16 },
      { x1: 0, y1: -100, x2: 0, y2: -120, width: 16 },
    ],
    shell: 'auto_frames',
  };
}

function circleRingLayout(): PresetLayout {
  // Open circular ring (`outer − inner`, rim = 16 mm) enclosing SEVEN photo
  // frames in THREE horizontal tiers. Each tier fills its cells so neighbours
  // share an edge and weld, and four clean radial bars bite into the annulus
  // — never a solid wooden disc and never a frame floating inside the circle.
  const cells: PresetCell[] = [];
  const middle: [number, number][] = [
    [-210, -70],
    [-70, 70],
    [70, 210],
  ];
  for (const [x0, x1] of middle) cells.push({ x: (x0 + x1) / 2, y: 0, w: x1 - x0, h: 120 });
  const outer: [number, number][] = [
    [-140, 0],
    [0, 140],
  ];
  for (const [x0, x1] of outer) cells.push({ x: (x0 + x1) / 2, y: 115, w: x1 - x0, h: 110 });
  for (const [x0, x1] of outer) cells.push({ x: (x0 + x1) / 2, y: -115, w: x1 - x0, h: 110 });
  return {
    cells,
    baseWidth: 480,
    text: { text: '', cx: 0, cy: 0, sizeMm: 40 },
    struts: [
      { x1: 0, y1: 168, x2: 0, y2: 272, width: 10 },
      { x1: 0, y1: -168, x2: 0, y2: -272, width: 10 },
      { x1: 208, y1: 0, x2: 272, y2: 0, width: 10 },
      { x1: -208, y1: 0, x2: -272, y2: 0, width: 10 },
    ],
    shell: 'circle',
    rimWidth: 16,
  };
}

function heartCollageLayout(): PresetLayout {
  // Openwork heart lace: TEN heart photo frames on the heart curve around a
  // central open bay with script `Love`. Each frame welds to its neighbours
  // through a scalloped filler heart, and the decorative filler hearts weld
  // the chain into the outer heart ring — never a solid heart slab and never
  // a floating detached heart.
  const curve = heartPoints(0, 0, 540, 490, 72);
  const cells: PresetCell[] = [];
  const hearts: PresetHeart[] = [];
  const n = 10;
  const at = (i: number): Point2D => curve[Math.floor((i * curve.length) / n) % curve.length];
  for (let i = 0; i < n; i++) {
    const p = at(i);
    cells.push({ x: p[0], y: p[1], w: 122, h: 110, shape: 'heart' });
  }
  for (let i = 0; i < n; i++) {
    const a = at(i);
    const b = at(i + 1);
    hearts.push({ cx: (a[0] + b[0]) / 2, cy: (a[1] + b[1]) / 2, w: 68, h: 61 });
  }
  return {
    cells,
    baseWidth: 560,
    text: { text: 'Love', cx: 0, cy: 40, sizeMm: 46, font: 'script' },
    hearts,
    shell: 'heart',
    rimWidth: 18,
    attachmentMode: 'welded',
    backLayerMode: 'openwork_pockets',
  };
}

export const COLLAGE_FRAME_PRESETS: {
  id: CollagePresetId;
  nameAr: string;
  nameEn: string;
  hintAr: string;
}[] = [
  { id: 'family_cross', nameAr: 'عائلي متعرّج', nameEn: 'Family Cross', hintAr: '8 براويز حول كلمة FAMILY' },
  { id: 'memories_grid', nameAr: 'شبكة الذكريات', nameEn: 'Memories Grid', hintAr: '10 براويز + لافتة MEMORIES' },
  { id: 'love_checker', nameAr: 'شطرنج الحب', nameEn: 'Love Checker', hintAr: 'L-O-V-E كبيرة + 4 براويز + قلوب' },
  { id: 'love_rows', nameAr: 'صفوف الحب', nameEn: 'Love Rows', hintAr: '3 أعلى + شريط LOVE وقلوب + 3 أسفل' },
  { id: 'home_vertical', nameAr: 'HOME رأسي', nameEn: 'Home Vertical', hintAr: 'كلمة HOME رأسية وبراويز متعرّجة' },
  { id: 'circle_ring', nameAr: 'حلقة دائرية', nameEn: 'Circle Ring', hintAr: 'حلقة خارجية + جسور شعاعية' },
  { id: 'heart_collage', nameAr: 'تابلو قلب', nameEn: 'Heart Collage', hintAr: 'قلب خارجي + براويز قلوب + Love بارز' },
];

const PRESET_BUILDERS: Record<CollagePresetId, () => PresetLayout> = {
  family_cross: familyCrossLayout,
  memories_grid: memoriesGridLayout,
  love_checker: loveCheckerLayout,
  love_rows: loveRowsLayout,
  home_vertical: homeVerticalLayout,
  circle_ring: circleRingLayout,
  heart_collage: heartCollageLayout,
};

/* ────────────────────────────────────────────────────────────────────────── */
/*  Spec resolution                                                           */
/* ────────────────────────────────────────────────────────────────────────── */

function clamp(n: number, lo: number, hi: number, fallback: number): number {
  if (!Number.isFinite(n)) return fallback;
  return Math.min(hi, Math.max(lo, n));
}

function resolvePresetId(spec: CollageFrameSpec): CollagePresetId | 'custom' {
  if (spec.preset && spec.preset in PRESET_BUILDERS) return spec.preset as CollagePresetId;
  return 'custom';
}

/** Build the full design (frames, text, decor, shell) from a preset id. */
export function presetSpec(id: CollagePresetId, targetWidth = COLLAGE_DEFAULT_WIDTH, thickness = 2.6): CollageFrameSpec {
  const layout = PRESET_BUILDERS[id]();
  return {
    preset: id,
    targetWidth,
    thickness,
    frameBorder: COLLAGE_DEFAULT_BORDER,
    outerShellMode: layout.shell,
    rimWidth: layout.rimWidth ?? COLLAGE_DEFAULT_RIM,
    autoBridgeDetached: true,
    bridgeWidth: COLLAGE_DEFAULT_BRIDGE,
    backLayerMode: layout.backLayerMode ?? 'openwork_pockets',
    mountingStyle: 'keyhole',
    layoutMode: 'freeform',
    frameCount: layout.cells.length,
    reliefStyle: 'flat_welded',
    text: {
      mode: 'typed',
      text: layout.text.text ?? '',
      font: layout.text.font ?? 'bold_classic',
      sizeMm: layout.text.sizeMm,
      cx: layout.text.cx,
      cy: layout.text.cy,
      scalePercent: 100,
      rotation: 0,
      letterSpacing: 0,
      boldOffset: 0,
      attachmentMode: layout.attachmentMode ?? 'welded',
      engraveOutline: false,
    },
  };
}

interface ResolvedLayout {
  frames: CollagePhotoFrame[];
  text: CollageTextSpec;
  decorLetters: PresetDecorLetter[];
  hearts: PresetHeart[];
  struts: PresetStrut[];
  shell: CollageShellMode;
  rimWidth: number;
  presetFrameShape?: CollageFrameShape;
  backLayerMode: CollageBackMode;
  mountingStyle: CollageMountStyle;
  attachmentMode: CollageAttachmentMode;
  designWidth: number;
  /** Open text bay in FINAL mm (frames + rim already scaled). */
  textBay: TextBayRect;
}

interface TextBayRect {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
  valid: boolean;
}

/**
 * The TRUE open text bay: the largest frame-free span around the probe point.
 * It is measured on the exact frame rings (rim included), so a word placed in
 * the bay can never be clipped by a frame — and the auto-fit uses the real
 * available width/height.
 */
function freeTextBay(frames: readonly CollagePhotoFrame[], border: number, x: number, y: number): TextBayRect {
  if (frames.length === 0) {
    return { minX: x - 180, minY: y - 120, maxX: x + 180, maxY: y + 120, valid: true };
  }
  const rings = frames.map((f) => ringPolygon(f.shape, f.cx, f.cy, f.width, f.height, f.border ?? border));
  const inAny = (px: number, py: number): boolean => rings.some((r) => pointInPolygon([px, py], r));
  const limit = 1500;
  const step = 2;
  const runAt = (fixed: number, vertical: boolean): [number, number] | null => {
    const centre = vertical ? y : x;
    const covered = (t: number): boolean => (vertical ? inAny(fixed, t) : inAny(t, fixed));
    if (covered(centre)) return null;
    let lo = centre;
    let hi = centre;
    while (lo > -limit && !covered(lo - step)) lo -= step;
    while (hi < limit && !covered(hi + step)) hi += step;
    return [lo, hi];
  };
  const xs = runAt(y, false);
  const ys = runAt(x, true);
  if (!xs || !ys) {
    return { minX: x - 20, minY: y - 20, maxX: x + 20, maxY: y + 20, valid: false };
  }
  return {
    minX: xs[0],
    minY: ys[0],
    maxX: xs[1],
    maxY: ys[1],
    valid: xs[1] - xs[0] >= 60 && ys[1] - ys[0] >= 20,
  };
}

/**
 * Auto-fit typography (`ملاءمة الكلام تلقائياً`): the word is scaled down so
 * it always fits inside the text bay with >= 8 mm side padding (never fewer
 * than the required 6 mm) and at most a 1.5 mm bite into each top/bottom rail
 * so it welds instead of clipping. A neighbour letter is never cut off.
 */
function fitTextToBay(text: CollageTextSpec, bay: TextBayRect): CollageTextSpec {
  if ((text.mode ?? 'none') === 'none' || !bay.valid) return text;
  const size = Math.max(4, text.sizeMm ?? 40);
  const pad = 8;
  const availW = Math.max(24, bay.maxX - bay.minX - 2 * pad);
  const availH = Math.max(24, bay.maxY - bay.minY);
  let next = size;
  const supplied = !!(text.contours && text.contours.length > 0);
  if (!supplied && (text.text ?? '').length > 0) {
    const width = estimateWordWidth(text.text as string, size, text.letterSpacing ?? 0);
    if (width > availW) next = size * (availW / width);
  } else if (supplied) {
    const b = boundsOf(text.contours!.flatMap((c) => c.points));
    if (b.width > availW) next = size * (availW / b.width);
  }
  // The word may bite 1.5 mm into each rail — never more than the bay height.
  next = Math.min(next, availH + 3);
  next = Math.max(4, next);
  if (Math.abs(next - size) < 0.05) return text;
  const k = next / Math.max(1e-6, size);
  return {
    ...text,
    sizeMm: next,
    ...(supplied
      ? {
          contours: text.contours!.map((c) => ({
            ...c,
            points: c.points.map(([px, py]) => [px * k, py * k] as Point2D),
          })),
        }
      : {}),
  };
}

interface AutoArrangement {
  frames: CollagePhotoFrame[];
  /** Decorative filler hearts (they weld the frames, they are not photos). */
  hearts?: PresetHeart[];
  bay: TextBayRect;
  designWidth: number;
}

/** Each preset's own architecture expressed as an auto-layout mode. */
const PRESET_AUTO_MODES: Record<CollagePresetId, CollageLayoutMode> = {
  family_cross: 'around_text_rows',
  memories_grid: 'clean_grid',
  love_checker: 'clean_grid',
  love_rows: 'around_text_rows',
  home_vertical: 'around_text_rows',
  circle_ring: 'radial_circle',
  heart_collage: 'packed_heart',
};

/**
 * A frame whose RING fills `cellW × cellH` exactly: the photo window is the
 * cell minus 2·border, so a neighbouring cell of the same size shares an edge
 * and the two rings weld into one piece.
 */
function autoFrame(
  id: string,
  cx: number,
  cy: number,
  cellW: number,
  cellH: number,
  shape: CollageFrameShape,
  border: number,
  rotation = 0
): CollagePhotoFrame {
  return {
    id,
    cx,
    cy,
    width: Math.max(20, cellW - 2 * border),
    height: Math.max(20, cellH - 2 * border),
    shape,
    rotation,
    flipH: false,
    flipV: false,
    border,
  };
}

/**
 * SMART AUTO-LAYOUT SOLVER (`توزيع البراويز التلقائي`).
 * Distributes `count` frames around a central word bay for the chosen
 * architectural mode. Every returned frame has its ring exactly on its cell,
 * so rows/tiers weld, the word welds into the rails, and the Front Face stays
 * ONE cut piece.
 */
function autoArrangeFrames(
  mode: CollageLayoutMode,
  count: number,
  border: number,
  text: CollageTextSpec | undefined
): AutoArrangement {
  const n = Math.max(1, Math.min(COLLAGE_MAX_FRAMES, Math.round(count)));
  const word = (text?.mode ?? 'none') !== 'none' ? text : undefined;
  const wordSize = word ? Math.max(4, word.sizeMm ?? 40) : 0;
  const wordWidth =
    word && (word.text ?? '').length > 0
      ? estimateWordWidth(word.text as string, wordSize, word.letterSpacing ?? 0)
      : wordSize;
  const wordBayH = word ? Math.max(12, wordSize - 3) : 0;

  if (mode === 'staggered_diamond') {
    const frameH = 100;
    const frameW = Math.max(90, Math.min(140, (wordWidth + 240) / 2));
    const dx = wordWidth / 2 + frameW + 24;
    const dy = Math.max(140, wordBayH / 2 + frameH + 20);
    const corners: [number, number][] = [
      [0, dy],
      [dx, 0],
      [0, -dy],
      [-dx, 0],
    ];
    const sideLen = Math.hypot(dx, dy);
    const perSide = Math.max(1, Math.ceil(n / 4));
    const frames: CollagePhotoFrame[] = [];
    let placed = 0;
    for (let side = 0; side < 4 && placed < n; side++) {
      const a = corners[side];
      const b = corners[(side + 1) % 4];
      const inSide = Math.min(n - placed, perSide);
      const cellW = sideLen / inSide;
      for (let i = 0; i < inSide; i++) {
        const t = (i + 0.5) / inSide;
        frames.push(
          autoFrame(
            `cf-diamond-${placed + 1}`,
            a[0] + (b[0] - a[0]) * t,
            a[1] + (b[1] - a[1]) * t,
            cellW,
            frameH,
            'rounded_rect',
            border
          )
        );
        placed++;
      }
    }
    return {
      frames,
      bay: { minX: -wordWidth / 2, minY: -wordBayH / 2, maxX: wordWidth / 2, maxY: wordBayH / 2, valid: true },
      designWidth: dx * 2 + frameW,
    };
  }

  if (mode === 'clean_grid') {
    const cells = n + (word ? 1 : 0);
    const cols = Math.ceil(Math.sqrt(cells));
    const rows = Math.ceil(cells / cols);
    const cellW = Math.max(120, word ? wordWidth + 24 : 140);
    const cellH = Math.max(110, word ? Math.min(160, wordSize + 50) : 130);
    const bayIndex = word ? Math.floor(cells / 2) : -1;
    const bayCol = bayIndex >= 0 ? bayIndex % cols : -1;
    const bayRow = bayIndex >= 0 ? Math.floor(bayIndex / cols) : -1;
    const ox = bayCol >= 0 ? -(bayCol - (cols - 1) / 2) * cellW : 0;
    const oy = bayRow >= 0 ? -((rows - 1) / 2 - bayRow) * cellH : 0;
    const frames: CollagePhotoFrame[] = [];
    let idx = 0;
    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        if (idx >= cells) break;
        idx++;
        if (bayIndex === idx - 1) continue;
        frames.push(
          autoFrame(
            `cf-grid-${idx}`,
            (c - (cols - 1) / 2) * cellW + ox,
            ((rows - 1) / 2 - r) * cellH + oy,
            cellW,
            cellH,
            'rectangle',
            border
          )
        );
      }
    }
    return {
      frames,
      bay: { minX: -wordWidth / 2, minY: -wordBayH / 2, maxX: wordWidth / 2, maxY: wordBayH / 2, valid: true },
      designWidth: cols * cellW,
    };
  }

  if (mode === 'radial_circle') {
    const wordR = Math.hypot(wordWidth, wordBayH) / 2;
    const chord = (2 * Math.PI * (wordR + 170)) / n;
    // Frames sit just APART (0.9× chord) so a neighbour's photo window never
    // slices a welded rim (that left a detached fragment at the centre), and a
    // decorative filler heart in each gap welds the ring into ONE chain.
    // 0.6× chord keeps the rotated corners clear of the neighbours (two
    // rotated boxes overlap at 0.9× chord and a window then severs a rim),
    // while the 8 mm gap lets the word's weld tab bite the nearest rim.
    const frameW = Math.max(70, Math.min(260, chord * 0.6));
    const radius = wordR + frameW / 2 + 8;
    const frames: CollagePhotoFrame[] = [];
    for (let i = 0; i < n; i++) {
      const a = (2 * Math.PI * i) / n;
      frames.push(
        autoFrame(
          `cf-radial-${i + 1}`,
          radius * Math.cos(a),
          radius * Math.sin(a),
          frameW,
          frameW,
          'rounded_rect',
          border,
          (a * 180) / Math.PI + 90
        )
      );
    }
    return {
      frames,
      bay: { minX: -wordWidth / 2, minY: -wordBayH / 2, maxX: wordWidth / 2, maxY: wordBayH / 2, valid: true },
      designWidth: 2 * (radius + frameW / 2),
    };
  }

  if (mode === 'packed_heart') {
    const w = Math.max(wordWidth + 260, 460);
    const h = Math.max(w * 0.9, wordSize * 2.6, 380);
    const curve = heartPoints(0, 0, w, h, 72);
    const frames: CollagePhotoFrame[] = [];
    const frameSize = Math.max(80, Math.min(150, w / 4.2));
    const at = (i: number): Point2D => curve[Math.floor((i * curve.length) / n) % curve.length];
    for (let i = 0; i < n; i++) {
      const p = at(i);
      frames.push(
        autoFrame(`cf-heart-${i + 1}`, p[0], p[1], frameSize, frameSize * 0.92, 'heart', border)
      );
    }
    // Scalloped DECOR filler hearts weld each photo heart to its neighbours
    // (they are decorative, so they must not inflate the photo-frame count).
    const fillers: PresetHeart[] = [];
    for (let i = 0; i < n; i++) {
      const a = at(i);
      const b = at(i + 1);
      const size = frameSize * 0.66;
      fillers.push({
        cx: (a[0] + b[0]) / 2,
        cy: (a[1] + b[1]) / 2,
        w: size,
        h: size * 0.92,
      });
    }
    return {
      frames,
      hearts: fillers,
      bay: { minX: -wordWidth / 2, minY: -wordBayH / 2, maxX: wordWidth / 2, maxY: wordBayH / 2, valid: true },
      designWidth: w,
    };
  }

  // `around_text_rows` — balanced rows above and below the central word bay,
  // the word biting 1.5 mm into both rails so it welds to them.
  const top = Math.ceil(n / 2);
  const bottom = n - top;
  // Wider rows for many frames: a 360 mm row with 8 frames would shrink each
  // photo window below the rim, so the width follows the frame count.
  const rowW = Math.max(wordWidth + 120, top * 130, bottom * 130, 360);
  const rowH = 120;
  const frames: CollagePhotoFrame[] = [];
  const placeRow = (countInRow: number, y: number, tag: string): void => {
    for (let i = 0; i < countInRow; i++) {
      const cellW = rowW / countInRow;
      frames.push(
        autoFrame(`${tag}-${i + 1}`, -rowW / 2 + cellW * (i + 0.5), y, cellW, rowH, 'rectangle', border)
      );
    }
  };
  if (top > 0) placeRow(top, wordBayH / 2 + rowH / 2, 'cf-top');
  if (bottom > 0) placeRow(bottom, -(wordBayH / 2 + rowH / 2), 'cf-bottom');
  return {
    frames,
    bay: { minX: -rowW / 2, minY: -wordBayH / 2, maxX: rowW / 2, maxY: wordBayH / 2, valid: true },
    designWidth: rowW,
  };
}

function buildLayout(spec: CollageFrameSpec): ResolvedLayout {
  const presetId = resolvePresetId(spec);
  const layout = presetId === 'custom' ? null : PRESET_BUILDERS[presetId]();
  const border = clamp(spec.frameBorder ?? COLLAGE_DEFAULT_BORDER, COLLAGE_MIN_BORDER, COLLAGE_MAX_BORDER, COLLAGE_DEFAULT_BORDER);
  const explicit = Array.isArray(spec.frames) && spec.frames.length > 0;
  const requestedCount = clamp(
    spec.frameCount ??
      (explicit ? (spec.frames as CollagePhotoFrame[]).length : layout ? layout.cells.length : 8),
    1,
    COLLAGE_MAX_FRAMES,
    8
  );
  const mode: CollageLayoutMode = spec.layoutMode ?? 'freeform';
  const autoMode: CollageLayoutMode =
    mode === 'freeform'
      ? presetId === 'custom'
        ? 'around_text_rows'
        : PRESET_AUTO_MODES[presetId]
      : mode;

  let frames: CollagePhotoFrame[];
  let designWidth: number;
  let autoBay: TextBayRect | null = null;
  let autoHearts: PresetHeart[] = [];

  if (explicit) {
    frames = (spec.frames as CollagePhotoFrame[]).slice(0, COLLAGE_MAX_FRAMES).map((f, i) => ({
      id: f.id || `frame-${i + 1}`,
      cx: Number.isFinite(f.cx) ? f.cx : 0,
      cy: Number.isFinite(f.cy) ? f.cy : 0,
      width: clamp(f.width, 20, 400, 100),
      height: clamp(f.height, 20, 400, 100),
      shape: f.shape ?? 'rectangle',
      rotation: Number.isFinite(f.rotation) ? (f.rotation as number) : 0,
      flipH: !!f.flipH,
      flipV: !!f.flipV,
      border: Number.isFinite(f.border) ? (f.border as number) : border,
    }));
    const outs = frames.map((f) => ringPolygon(f.shape, f.cx, f.cy, f.width, f.height, f.border ?? border));
    const b = boundsOf(outs.flat());
    designWidth = Math.max(80, b.width);
  } else if (mode !== 'freeform' || (layout && requestedCount !== layout.cells.length)) {
    const arranged = autoArrangeFrames(autoMode, requestedCount, border, spec.text);
    frames = arranged.frames;
    designWidth = arranged.designWidth;
    autoBay = arranged.bay;
    autoHearts = arranged.hearts ?? [];
  } else if (layout) {
    frames = layout.cells.map((cell, i) => ({
      id: `preset-${presetId}-${i + 1}`,
      cx: cell.x,
      cy: cell.y,
      width: Math.max(20, cell.w - 2 * border),
      height: Math.max(20, cell.h - 2 * border),
      shape: cell.shape ?? layout.frameShape ?? 'rectangle',
      rotation: 0,
      flipH: false,
      flipV: false,
      // `width/height` is the PHOTO WINDOW; the rim is added back on top, so
      // the rim has to travel with the frame and scale with the layout.
      border,
    }));
    // Overall design extents: every frame cell, decor letter, accent heart,
    // strut endpoint and the wordmark itself — so the auto-scale to
    // `targetWidth` accounts for the FULL composition, not just the frames.
    const xs: number[] = [];
    const ys: number[] = [];
    for (const c of layout.cells) {
      xs.push(c.x - c.w / 2, c.x + c.w / 2);
      ys.push(c.y - c.h / 2, c.y + c.h / 2);
    }
    for (const d of layout.decorLetters ?? []) {
      const halfW = (glyphFor(d.char).w * d.sizeMm) / 2;
      xs.push(d.cx - halfW, d.cx + halfW);
      ys.push(d.cy - d.sizeMm / 2, d.cy + d.sizeMm / 2);
    }
    for (const h of layout.hearts ?? []) {
      xs.push(h.cx - h.w / 2, h.cx + h.w / 2);
      ys.push(h.cy - h.h / 2, h.cy + h.h / 2);
    }
    for (const st of layout.struts ?? []) {
      xs.push(st.x1, st.x2);
      ys.push(st.y1, st.y2);
    }
    if ((layout.text.text ?? '').length > 0 && (layout.text.sizeMm ?? 0) > 0) {
      const halfW = estimateWordWidth(layout.text.text as string, layout.text.sizeMm as number, 0) / 2;
      xs.push(layout.text.cx - halfW, layout.text.cx + halfW);
      ys.push(layout.text.cy - (layout.text.sizeMm as number) / 2, layout.text.cy + (layout.text.sizeMm as number) / 2);
    }
    const extW = Math.max(...xs) - Math.min(...xs);
    const extH = Math.max(...ys) - Math.min(...ys);
    const shellMode = spec.outerShellMode ?? layout.shell;
    const rim = clamp(spec.rimWidth ?? layout.rimWidth ?? COLLAGE_DEFAULT_RIM, 4, 80, COLLAGE_DEFAULT_RIM);
    // A framed/circular/heart tableau adds the rim outside the content bounds,
    // so the requested overall width stays honest after scaling.
    if (shellMode === 'circle') designWidth = Math.hypot(extW, extH) + 2 * rim;
    else if (shellMode === 'auto_frames' || shellMode === 'custom_shape') designWidth = extW;
    else designWidth = extW + 2 * rim;
  } else {
    throw new Error('CollageFrame: add at least one photo frame or choose a preset.');
  }

  // Auto-fit the word into its REAL text bay BEFORE the uniform auto-scale, so
  // the requested overall width and the breathing room both stay honest.
  const textIn: CollageTextSpec = spec.text ?? { mode: 'none' };
  const bay = autoBay ?? freeTextBay(frames, border, textIn.cx ?? 0, textIn.cy ?? 0);
  const fitted = fitTextToBay(textIn, bay);
  const textPlace: CollageTextSpec = autoBay ? { ...fitted, cx: 0, cy: 0 } : fitted;

  // Uniform auto-scale so the tableau matches the requested overall width.
  const targetWidth = clamp(spec.targetWidth ?? COLLAGE_DEFAULT_WIDTH, 160, 1600, COLLAGE_DEFAULT_WIDTH);
  const scaleOn = spec.scaleToWidth !== false;
  const s = scaleOn && designWidth > 0 ? targetWidth / designWidth : 1;

  if (s !== 1) {
    frames = frames.map((f) => ({
      ...f,
      cx: f.cx * s,
      cy: f.cy * s,
      width: f.width * s,
      height: f.height * s,
      // The rim scales with everything else, otherwise `width + 2·border`
      // stops matching the (scaled) grid cell and neighbouring frames leave a
      // gap instead of welding.
      border: (f.border ?? border) * s,
    }));
  }

  const text: CollageTextSpec = {
    ...textPlace,
    cx: (textPlace.cx ?? 0) * s,
    cy: (textPlace.cy ?? 0) * s,
    sizeMm: (textPlace.sizeMm ?? 40) * s,
    letterSpacing: (textPlace.letterSpacing ?? 0) * s,
    boldOffset: textPlace.boldOffset ?? 0,
    scalePercent: textPlace.scalePercent ?? 100,
    rotation: textPlace.rotation ?? 0,
  };
  if (text.contours && s !== 1) {
    text.contours = text.contours.map((c) => ({ ...c, points: scalePolygon(c.points, s) }));
  }

  const decorLetters = (layout?.decorLetters ?? []).map((d) => ({ ...d, cx: d.cx * s, cy: d.cy * s, sizeMm: d.sizeMm * s }));
  const hearts = [...(layout?.hearts ?? []), ...autoHearts].map((h) => ({
    ...h,
    cx: h.cx * s,
    cy: h.cy * s,
    w: h.w * s,
    h: h.h * s,
  }));
  const struts = (layout?.struts ?? []).map((st) => ({
    ...st,
    x1: st.x1 * s,
    y1: st.y1 * s,
    x2: st.x2 * s,
    y2: st.y2 * s,
    width: st.width,
  }));

  return {
    frames,
    text,
    decorLetters,
    hearts,
    struts,
    shell: spec.outerShellMode ?? layout?.shell ?? 'auto_frames',
    rimWidth: clamp(spec.rimWidth ?? layout?.rimWidth ?? COLLAGE_DEFAULT_RIM, 4, 80, COLLAGE_DEFAULT_RIM),
    presetFrameShape: layout?.frameShape,
    backLayerMode: spec.backLayerMode ?? layout?.backLayerMode ?? 'openwork_pockets',
    mountingStyle: spec.mountingStyle ?? layout?.mountingStyle ?? 'keyhole',
    attachmentMode: spec.text?.attachmentMode ?? layout?.attachmentMode ?? 'welded',
    designWidth: designWidth * s,
    textBay: {
      minX: bay.minX * s,
      minY: bay.minY * s,
      maxX: bay.maxX * s,
      maxY: bay.maxY * s,
      valid: bay.valid,
    },
  };
}


/* ────────────────────────────────────────────────────────────────────────── */
/*  Text pipeline                                                             */
/* ────────────────────────────────────────────────────────────────────────── */

function normalizeTextContours(
  contours: readonly TextContour[],
  targetHeight: number
): { outers: Point2D[][]; holes: Point2D[][] } {
  const usable = contours.filter((c) => c.points.length >= 3);
  if (usable.length === 0) return { outers: [], holes: [] };
  const all = usable.flatMap((c) => c.points);
  const b = boundsOf(all);
  if (!(b.height > EPS) || !(b.width > EPS)) return { outers: [], holes: [] };
  const scale = targetHeight / b.height;
  const cx = (b.minX + b.maxX) / 2;
  const cy = (b.minY + b.maxY) / 2;
  const outers: Point2D[][] = [];
  const holes: Point2D[][] = [];
  for (const c of usable) {
    const pts = c.points.map(
      ([x, y]) => [(x - cx) * scale, (y - cy) * scale] as Point2D
    );
    if (c.isHole) holes.push(pts);
    else outers.push(pts);
  }
  return { outers, holes };
}

function resolveTextGeometry(
  text: CollageTextSpec
): { outers: Point2D[][]; holes: Point2D[][]; visible: boolean } {
  const mode: CollageTextMode = text.mode ?? 'none';
  if (mode === 'none') return { outers: [], holes: [], visible: false };

  const sizeMm = Math.max(4, (text.sizeMm ?? 40) * ((text.scalePercent ?? 100) / 100));
  const supplied = text.contours && text.contours.length > 0 ? text.contours : null;
  let contours: TextContour[] = [];
  let glyphGenerated = false;
  if (supplied) {
    contours = supplied;
  } else if (mode === 'typed') {
    // Real platform-shaped text first: the canvas vectoriser renders Arabic
    // ligatures / RTL and any installed font exactly as it appears on screen.
    // The deterministic block glyphs stay as the Node / CLI fallback.
    const traced = vectorizeText({
      text: text.text ?? '',
      fontId: text.font ?? 'bold_classic',
      sizeMm,
      letterSpacingMm: text.letterSpacing ?? 0,
    });
    if (traced && traced.contours.length > 0) {
      contours = traced.contours;
    } else {
      contours = buildGlyphContours(text.text ?? '', sizeMm, text.letterSpacing ?? 0, true);
      glyphGenerated = true;
    }
  }
  if (contours.length === 0) return { outers: [], holes: [], visible: false };

  // Deterministic glyphs are already millimetres + centred; every traced or
  // uploaded contour (canvas vectorizer, SVG, raster) is normalised so its
  // visible height equals the requested text size (upright Y preserved).
  const normalized = glyphGenerated
    ? { outers: contours.filter((c) => !c.isHole).map((c) => c.points), holes: contours.filter((c) => c.isHole).map((c) => c.points) }
    : normalizeTextContours(contours, sizeMm);
  if (normalized.outers.length === 0) return { outers: [], holes: [], visible: false };

  // Stroke boldening: grow outers, shrink counters (never below 0).
  const bold = Math.max(0, text.boldOffset ?? 0) / 2;
  let outers = normalized.outers.map((o) => (bold > 0 ? inflateRing(o, bold) : o)).filter((o) => o.length >= 3);
  let holes = normalized.holes
    .filter((h) => h.length >= 3)
    .map((h) => (bold > 0 ? inflateRing(h, -bold) : h))
    .filter((h) => h.length >= 3);

  // Rotate + place.
  const cx = text.cx ?? 0;
  const cy = text.cy ?? 0;
  const rot = text.rotation ?? 0;
  outers = outers.map((o) => translatePolygon(rotatePolygon(o, rot), cx, cy));
  holes = holes.map((h) => translatePolygon(rotatePolygon(h, rot), cx, cy));
  return { outers, holes, visible: outers.length > 0 };
}

/* ────────────────────────────────────────────────────────────────────────── */
/*  Connectivity + auto-bridge                                                */
/* ────────────────────────────────────────────────────────────────────────── */

function strutPolygon(st: PresetStrut): Point2D[] {
  const dx = st.x2 - st.x1;
  const dy = st.y2 - st.y1;
  const len = Math.hypot(dx, dy) || 1;
  const ux = dx / len;
  const uy = dy / len;
  const nx = -uy * (st.width / 2);
  const ny = ux * (st.width / 2);
  return [
    [st.x1 + nx, st.y1 + ny],
    [st.x2 + nx, st.y2 + ny],
    [st.x2 - nx, st.y2 - ny],
    [st.x1 - nx, st.y1 - ny],
  ];
}

function bridgeRect(a: Point2D, b: Point2D, width: number, bite = 2): Point2D[] {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const len = Math.hypot(dx, dy) || 1;
  const ux = dx / len;
  const uy = dy / len;
  const nx = -uy * (width / 2);
  const ny = ux * (width / 2);
  const a2: Point2D = [a[0] - ux * bite, a[1] - uy * bite];
  const b2: Point2D = [b[0] + ux * bite, b[1] + uy * bite];
  // STRICTLY CCW: the Boolean engine fills with NonZero, so a clockwise bridge
  // would CANCEL the material it covers (subtracting a notch out of both
  // islands and leaving a detached sliver) instead of welding them together.
  return [
    [a2[0] + nx, a2[1] + ny],
    [a2[0] - nx, a2[1] - ny],
    [b2[0] - nx, b2[1] - ny],
    [b2[0] + nx, b2[1] + ny],
  ];
}

function sampleRing(points: readonly Point2D[], maxPoints = 140): Point2D[] {
  if (points.length <= maxPoints) return points.map((p) => [p[0], p[1]] as Point2D);
  const stride = points.length / maxPoints;
  const out: Point2D[] = [];
  for (let i = 0; i < maxPoints; i++) {
    const p = points[Math.floor(i * stride)];
    out.push([p[0], p[1]]);
  }
  return out;
}

/** Signed area of a clipper path (positive = CCW). */
function pathArea(path: readonly { x: number; y: number }[]): number {
  let a = 0;
  for (let i = 0; i < path.length; i++) {
    const p = path[i];
    const q = path[(i + 1) % path.length];
    a += p.x * q.y - q.x * p.y;
  }
  return a / 2;
}

/**
 * Morphological closing of a whole path SET (outers grow / holes shrink, union,
 * then the exact inverse). It removes every residual boundary PINCH — the place
 * where the shell opening tangentially touches a welded frame or where a bridge
 * meets a photo window edge — because a weakly-simple ring reads as a
 * self-intersection to the CAD gate and to the DXF round-trip.
 *
 * Only gaps narrower than 2·eps are affected (0.1 mm here), so photo windows,
 * letter counters and the design silhouette are untouched.
 */
function closePaths(paths: readonly Path64[], eps: number): Path64[] {
  const copy = paths.map((p) => p);
  if (!(eps > 0) || paths.length === 0) return copy;
  const usable = paths.filter((p) => p.length >= 3);
  if (usable.length === 0) return copy;
  const delta = eps * GRID;
  // The whole path SET goes through the offsetter in one call. Offsetting each
  // ring on its own and re-unioning was the defect: `inflatePathsD` re-emits a
  // ring with its own orientation convention, so an eroded PHOTO WINDOW came
  // back counter-clockwise and the following NonZero union immediately filled
  // it — the tableau lost most of its photo openings on the final pass. A
  // set-level offset keeps outers growing and holes shrinking (holes are CW in
  // the layer contract), so the closing only removes sub-2·eps pinches.
  try {
    const grown = inflatePaths(usable, delta, JoinType.Miter, EndType.Polygon, 2, 4);
    if (!grown || grown.length === 0) return copy;
    const back = inflatePaths(grown, -delta, JoinType.Miter, EndType.Polygon, 2, 4);
    if (!back || back.length === 0) return grown.filter((p) => p.length >= 3);
    return back.filter((p) => p.length >= 3);
  } catch {
    return copy;
  }
}

/** Bridge search samples: ring vertices + their edge midpoints. */
function bridgeSamples(points: readonly Point2D[], maxPoints = 90): Point2D[] {
  const verts = sampleRing(points, maxPoints);
  const out: Point2D[] = verts.map((p) => [p[0], p[1]] as Point2D);
  for (let i = 0; i < verts.length; i++) {
    const a = verts[i];
    const b = verts[(i + 1) % verts.length];
    out.push([(a[0] + b[0]) / 2, (a[1] + b[1]) / 2]);
  }
  return out;
}

function findBridge(
  islandRing: readonly Point2D[],
  mainRing: readonly Point2D[],
  avoid: readonly Point2D[][],
  width: number
): { rect: Point2D[]; dist: number } | null {
  const a = bridgeSamples(islandRing);
  const b = bridgeSamples(mainRing);
  const candidates: { pa: Point2D; pb: Point2D; dist: number }[] = [];
  for (const pa of a) {
    for (const pb of b) {
      const d = Math.hypot(pb[0] - pa[0], pb[1] - pa[1]);
      candidates.push({ pa, pb, dist: d });
    }
  }
  candidates.sort((x, y) => x.dist - y.dist);
  // A bridge always bites ~2.4 mm into BOTH islands, so an exact (or nearly
  // exact) contact pair is still a VALID weld — it must never abort the search
  // (the old `return null` here is why almost no island was ever bridged).
  const bite = Math.max(2, width * 0.6);
  let tested = 0;
  for (const c of candidates) {
    if (c.dist <= 1e-6) continue;
    const rect = bridgeRect(c.pa, c.pb, width, bite);
    if (intersectAreaWith([rect], avoid) > 0.02) {
      tested++;
      if (tested > 320) break;
      continue;
    }
    return { rect, dist: c.dist };
  }
  return null;
}

function weldIslands(
  paths: readonly Path64[],
  avoid: readonly Point2D[][],
  bridgeWidth: number,
  autoBridge: boolean
): { paths: Path64[]; bridges: number; components: number; areas: number[] } {
  let current = paths.map((p) => p);
  let bridges = 0;
  if (autoBridge) {
    const maxBridges = Math.max(24, paths.length * 3);
    for (let iter = 0; iter < maxBridges; iter++) {
      const islands = splitIslands(current);
      if (islands.length <= 1) break;
      // Ordered candidate list: first attach detached islands to the MAIN body
      // (largest area), then fall back to the closest detached PAIR so a chain
      // of islands that cannot reach the main piece still collapses.
      const candidates: { rect: Point2D[]; dist: number }[] = [];
      for (const island of islands.slice(1)) {
        const candidate = findBridge(island.outer, islands[0].outer, avoid, bridgeWidth);
        if (candidate) candidates.push(candidate);
      }
      if (candidates.length === 0) {
        for (let i = 1; i < islands.length; i++) {
          for (let j = 0; j < i; j++) {
            const candidate = findBridge(islands[i].outer, islands[j].outer, avoid, bridgeWidth);
            if (candidate) candidates.push(candidate);
          }
        }
      }
      if (candidates.length === 0) break;
      candidates.sort((a, b) => a.dist - b.dist);
      let merged = false;
      for (const candidate of candidates.slice(0, 6)) {
        let next: Path64[] = [];
        try {
          next = union([...current, toPath(candidate.rect)], FillRule.NonZero);
        } catch {
          continue;
        }
        if (!next || next.length === 0) continue;
        const nextIslands = splitIslands(next);
        // Only accept a bridge that actually reduced the island count.
        if (nextIslands.length < islands.length) {
          current = next;
          bridges++;
          merged = true;
          break;
        }
      }
      if (!merged) break;
    }
  }
  const islands = splitIslands(current);
  return {
    paths: current,
    bridges,
    components: islands.length,
    areas: islands.map((i) => i.area),
  };
}

/* ────────────────────────────────────────────────────────────────────────── */
/*  Back layer, keyholes, easel stand                                         */
/* ────────────────────────────────────────────────────────────────────────── */

function keyholePolygon(cx: number, cy: number, r = 4, slotWidth = 4, slotLength = 9): Point2D[] {
  const disc = ellipsePoints(cx, cy, r, r, 24);
  const slotTop = cy + slotLength;
  const slot = rectPoints(cx, (cy + slotTop) / 2, slotWidth, slotTop - cy + r * 0.2);
  const res = unionPaths([disc, slot]);
  const group = groupRings(res);
  return group.outers.sort((a, b) => Math.abs(signedArea(b)) - Math.abs(signedArea(a)))[0] ?? [];
}

function placeKeyholes(
  plate: { outers: Point2D[][]; holes: Point2D[][] },
  b: { minX: number; minY: number; maxX: number; maxY: number }
): Point2D[][] {
  const platePaths = [...plate.outers, ...plate.holes];
  const candidates: { poly: Point2D[]; x: number; y: number; score: number }[] = [];
  for (let y = b.maxY - 16; y > b.minY + 16; y -= 9) {
    for (let x = b.minX + 16; x <= b.maxX - 16; x += 11) {
      const poly = keyholePolygon(x, y);
      if (poly.length < 3) continue;
      const area = Math.abs(signedArea(poly));
      const inside = intersectAreaWith([poly], platePaths);
      if (inside < area * 0.995) continue;
      candidates.push({ poly, x, y, score: y * 2 + Math.abs(x) });
    }
  }
  if (candidates.length === 0) return [];
  candidates.sort((a, c) => c.score - a.score);
  const first = candidates[0];
  const mirrored = candidates.find(
    (c) => c !== first && Math.abs(c.x + first.x) < 12 && Math.abs(c.y - first.y) < 10
  );
  if (mirrored) return [first.poly, mirrored.poly];
  const second = candidates.find((c) => c !== first && Math.abs(c.x - first.x) > 30);
  return second ? [first.poly, second.poly] : [first.poly];
}

/**
 * Half-lap easel leg. `slotWidth` / `slotDepth` are the engine's
 * `buildHalfLapJoint` result (slotWidth = leg material + fit clearance,
 * slotDepth = height / 2), so the two legs interlock exactly.
 */
function easelLegPolygon(
  width: number,
  height: number,
  slotWidth: number,
  slotDepth: number,
  slotFromBottom: boolean
): Point2D[] {
  const cx = width / 2;
  const half = slotDepth;
  const sw = slotWidth;
  if (slotFromBottom) {
    return [
      [0, 0],
      [0, height],
      [width, height],
      [width, 0],
      [cx + sw / 2, 0],
      [cx + sw / 2, half],
      [cx - sw / 2, half],
      [cx - sw / 2, 0],
    ];
  }
  return [
    [0, 0],
    [0, height],
    [cx - sw / 2, height],
    [cx - sw / 2, half],
    [cx + sw / 2, half],
    [cx + sw / 2, height],
    [width, height],
    [width, 0],
  ];
}

/* ────────────────────────────────────────────────────────────────────────── */
/*  Part assembly                                                             */
/* ────────────────────────────────────────────────────────────────────────── */

function makeCollagePart(args: {
  id: string;
  name: string;
  nameAr: string;
  thickness: number;
  outers: readonly Point2D[][];
  holes: readonly Point2D[][];
  z: number;
  normal?: [number, number, number];
  rotation?: [number, number, number];
  engravings?: readonly Point2D[][];
  extrudeDepth?: number;
  renderOnly?: boolean;
  /** Full 3D placement; defaults to [0, 0, z] when omitted. */
  position?: [number, number, number];
}): Part2D {
  const contours: Contour2D[] = [];
  args.outers.forEach((outer, i) => {
    if (outer.length < 3) return;
    const ring = cleanCutRing(outer);
    // A boolean sliver can collapse below the CAD tolerance — never throw.
    if (ring.length < 3) return;
    contours.push({
      id: `${args.id}-outer${args.outers.length > 1 ? `-${i + 1}` : ''}`,
      points: canonicalOuter(ring),
      isHole: false,
      closed: true,
      layer: 'cut',
    });
  });
  args.holes.forEach((hole, i) => {
    if (hole.length < 4) return;
    const cleaned = cleanPolygon(cleanCutRing(hole));
    if (cleaned.length < 3) return;
    const area = signedArea(cleaned);
    // Interior holes must be strictly CLOCKWISE (signedArea < 0); outers are
    // CCW via canonicalOuter. Only reverse when the ring arrives CCW — a blind
    // reverse() would flip already-CW rings back out of contract.
    if (Math.abs(area) < EPS) return; // degenerate speck — never cut it
    const pts = area > 0 ? [...cleaned].reverse() : [...cleaned];
    contours.push({
      id: `${args.id}-hole-${i + 1}`,
      points: pts,
      isHole: true,
      closed: true,
      layer: 'cut',
    });
  });
  (args.engravings ?? []).forEach((mark, i) => {
    if (mark.length < 3) return;
    const ring = cleanCutRing(mark);
    if (ring.length < 3) return;
    contours.push({
      id: `${args.id}-engrave-${i + 1}`,
      points: canonicalOuter(ring),
      isHole: false,
      closed: true,
      layer: 'engrave',
    });
  });
  const all = contours.flatMap((c) => c.points);
  const bounds = boundsOf(all);
  const part: Part2D = {
    id: args.id,
    name: args.name,
    nameAr: args.nameAr,
    materialThickness: args.thickness,
    contours,
    bounds: Number.isFinite(bounds.minX)
      ? bounds
      : { minX: 0, minY: 0, maxX: 0, maxY: 0, width: 0, height: 0 },
    assemblyTransform: {
      position: args.position ?? [0, 0, args.z],
      rotation: args.rotation ?? [0, 0, 0],
      normal: args.normal ?? [0, 0, 1],
    },
    ...(args.extrudeDepth !== undefined ? { extrudeDepth: args.extrudeDepth } : {}),
    ...(args.renderOnly ? { renderOnly: true } : {}),
  };
  return part;
}

/* ────────────────────────────────────────────────────────────────────────── */
/*  Photo print summary                                                       */
/* ────────────────────────────────────────────────────────────────────────── */

/**
 * Thin welded tabs between the word and the nearest frame rim in each open
 * direction. A word sitting inside a text bay would otherwise be a floating
 * island; the probe walks outward through rim material only (never the photo
 * opening) and each tab bites 3 mm into the rim and 4 mm into the word, so the
 * final Boolean union is ONE piece and no window cut can sever a tab.
 */
function textWeldBars(
  textGeo: { outers: Point2D[][]; holes: Point2D[][] },
  inFrameMaterial: (p: Point2D) => boolean,
  width: number
): Point2D[][] {
  if (textGeo.outers.length === 0) return [];
  const tb = boundsOf(textGeo.outers.flat());
  if (!Number.isFinite(tb.minX) || !Number.isFinite(tb.minY)) return [];
  const bars: Point2D[][] = [];
  const reach = 60;
  const dirs: [number, number, number, number][] = [
    [tb.maxX, (tb.minY + tb.maxY) / 2, 1, 0],
    [tb.minX, (tb.minY + tb.maxY) / 2, -1, 0],
    [(tb.minX + tb.maxX) / 2, tb.maxY, 0, 1],
    [(tb.minX + tb.maxX) / 2, tb.minY, 0, -1],
  ];
  const inWord = (p: Point2D): boolean =>
    textGeo.outers.some((o) => pointInPolygon(p, o)) &&
    !textGeo.holes.some((h) => pointInPolygon(p, h));
  for (const [ex, ey, dx, dy] of dirs) {
    // The bbox edge at mid-height may be empty for a concave glyph (Y, F, M),
    // so the word end is found by probing INWARD for real word material, and
    // the frame end by probing OUTWARD for rim material (never a photo window).
    let wordHit: Point2D | null = null;
    for (let d = 0; d <= reach; d++) {
      const p: Point2D = [ex - dx * d, ey - dy * d];
      if (inWord(p)) {
        wordHit = p;
        break;
      }
    }
    if (!wordHit) continue;
    let frameHit: Point2D | null = null;
    for (let d = 1; d <= reach; d++) {
      const p: Point2D = [ex + dx * d, ey + dy * d];
      if (inFrameMaterial(p)) {
        frameHit = p;
        break;
      }
    }
    if (!frameHit) continue;
    bars.push(
      bridgeRect(
        [wordHit[0] - dx * 3, wordHit[1] - dy * 3],
        [frameHit[0] + dx * 3, frameHit[1] + dy * 3],
        width,
        0
      )
    );
  }
  return bars;
}

function photoPrintList(frames: readonly CollagePhotoFrame[], lip: number): CollagePhotoPrint[] {
  const map = new Map<string, CollagePhotoPrint>();
  for (const f of frames) {
    const w = Math.round((f.width + 2 * lip) * 10) / 10;
    const h = Math.round((f.height + 2 * lip) * 10) / 10;
    const key = `${w}x${h}`;
    const entry = map.get(key);
    if (entry) entry.count += 1;
    else map.set(key, { width: w, height: h, count: 1 });
  }
  return [...map.values()].sort((a, b) => b.count - a.count || b.width - a.width);
}

/* ────────────────────────────────────────────────────────────────────────── */
/*  THE AUTHORITATIVE SOLVER                                                  */
/* ────────────────────────────────────────────────────────────────────────── */

export function solveCollageFrame(spec: CollageFrameSpec = {}): CollageFrameModel {
  const warnings: string[] = [];
  const layout = buildLayout(spec);
  const thickness = clamp(spec.thickness ?? COLLAGE_DEFAULT_THICKNESS, 1, 12, COLLAGE_DEFAULT_THICKNESS);
  // ONE studio-wide joinery configuration (`محرك التعشيق الذكي`). The half-lap
  // slot must be exactly the easel-leg material + fit clearance, so the engine
  // thickness is pinned to THIS generator's material thickness.
  const resolvedJoinery = resolveJoineryConfig({ joinery: spec.joinery, thickness });
  const joineryConfig: JoineryConfig =
    resolvedJoinery.thickness === thickness ? resolvedJoinery : { ...resolvedJoinery, thickness };
  const border = clamp(spec.frameBorder ?? COLLAGE_DEFAULT_BORDER, COLLAGE_MIN_BORDER, COLLAGE_MAX_BORDER, COLLAGE_DEFAULT_BORDER);
  const bridgeWidth = clamp(spec.bridgeWidth ?? COLLAGE_DEFAULT_BRIDGE, 1.5, 12, COLLAGE_DEFAULT_BRIDGE);
  const autoBridge = spec.autoBridgeDetached !== false;
  const pocketClearance = clamp(spec.pocketClearance ?? COLLAGE_DEFAULT_POCKET_CLEARANCE, 0, 10, COLLAGE_DEFAULT_POCKET_CLEARANCE);
  const photoLip = clamp(spec.photoLip ?? COLLAGE_DEFAULT_PHOTO_LIP, 0, 12, COLLAGE_DEFAULT_PHOTO_LIP);
  const rimWidth = layout.rimWidth;

  const frames = layout.frames;
  const frameOuters = frames.map((f) => {
    const pts = ringPolygon(f.shape, f.cx, f.cy, f.width, f.height, f.border ?? border);
    return f.rotation ? rotatePolygon(pts, f.rotation, f.cx, f.cy) : pts;
  });
  const openings = frames.map((f) => {
    const pts = openingPolygon(f.shape, f.cx, f.cy, f.width, f.height);
    return f.rotation ? rotatePolygon(pts, f.rotation, f.cx, f.cy) : pts;
  });
  if (frames.some((f) => f.width < border * 2 + 12 || f.height < border * 2 + 12)) {
    warnings.push('بعض البراويز أصغر من أن تستوعب سمك البرواز — كبّر المقاس أو قلّل سمك الإطار.');
  }

  // Text / artwork geometry.
  const textGeo = resolveTextGeometry(layout.text);
  // 3D relief (`مستوى التجسيم`): a raised word is cut as a SEPARATE overlay
  // part, `full_3d_relief` also adds raised frame bezels, and only
  // `flat_welded` welds the word into the Front Face.
  const relief: CollageReliefStyle = spec.reliefStyle ?? 'flat_welded';
  const wantsOverlay =
    layout.attachmentMode === 'raised_overlay' ||
    layout.attachmentMode === 'welded_plus_overlay' ||
    relief !== 'flat_welded';
  const wantsWelded =
    (layout.attachmentMode === 'welded' || layout.attachmentMode === 'welded_plus_overlay') &&
    relief === 'flat_welded';
  const weldedText = wantsWelded && textGeo.outers.length > 0;
  // Only warn when a WORDMARK was actually requested and produced nothing:
  // presets that carry their message as welded decor letters / hearts (and the
  // strut-only circle ring) are complete compositions, not failures.
  if (layout.text.mode !== 'none' && (layout.text.text ?? '').length > 0 && !textGeo.visible) {
    warnings.push('لم يتم إنتاج أي شكل من الكلام/الصورة — تحقق من النص أو جرّب إعادة رفع الملف.');
  }

  // Decor (preset letters + accent hearts).
  const decorOuters: Point2D[][] = [];
  const decorHoles: Point2D[][] = [];
  for (const d of layout.decorLetters) {
    const contours = buildGlyphContours(d.char, d.sizeMm, 0, false);
    for (const c of contours) {
      const placed = translatePolygon(c.points, d.cx, d.cy);
      if (c.isHole) decorHoles.push(placed);
      else decorOuters.push(placed);
    }
  }
  const heartOuters = layout.hearts.map((h) => heartPoints(h.cx, h.cy, h.w, h.h, 56));

  /* ── Layer 1: union every positive solid ─────────────────────────────── */
  const solids: Point2D[][] = [...frameOuters, ...decorOuters, ...heartOuters].map(toCcwRing);
  if (weldedText) solids.push(...textGeo.outers.map(toCcwRing));
  for (const st of layout.struts) solids.push(toCcwRing(strutPolygon(st)));

  // Shell sizing uses the CONTENT (frames, welded text, decor, hearts) — never
  // the radial struts, which deliberately reach OUT into the frame ring.
  const contentSource = [...frameOuters, ...decorOuters, ...heartOuters, ...(weldedText ? textGeo.outers : [])];
  const contentBounds = boundsOf(contentSource.length > 0 ? contentSource.flat() : solids.flat());
  const content: { minX: number; minY: number; maxX: number; maxY: number } = Number.isFinite(contentBounds.minX)
    ? contentBounds
    : { minX: -100, minY: -100, maxX: 100, maxY: 100 };
  const contentW = Math.max(20, content.maxX - content.minX);
  const contentH = Math.max(20, content.maxY - content.minY);
  const contentCx = (content.minX + content.maxX) / 2;
  const contentCy = (content.minY + content.maxY) / 2;

  // Weld the word to the tableau (`لحام الكلمة بالبراويز`): thin tabs to the
  // nearest frame RIM in each open direction. Without them a word inside a
  // text bay would be a floating island; the probe walks only through rim
  // material (never a photo opening), so a later window cut never severs a tab.
  const inFrameMaterial = (p: Point2D): boolean =>
    frameOuters.some((r) => pointInPolygon(p, r)) && !openings.some((o) => pointInPolygon(p, o));
  if (weldedText) {
    const bars = textWeldBars(textGeo, inFrameMaterial, clamp(border * 0.35, 3, 8, 4));
    for (const b of bars) solids.push(toCcwRing(b));
  }

  // Outer shell ring (a true ring: outer path + reversed inner path).
  let shellOuter: Point2D[] | null = null;
  let shellInner: Point2D[] | null = null;
  const shellMode = layout.shell;
  if (shellMode === 'rectangle') {
    shellOuter = rectPoints(contentCx, contentCy, contentW + 2 * rimWidth, contentH + 2 * rimWidth);
    shellInner = rectPoints(contentCx, contentCy, contentW, contentH);
  } else if (shellMode === 'circle') {
    const r = Math.hypot(contentW, contentH) / 2;
    shellOuter = ellipsePoints(contentCx, contentCy, r + rimWidth, r + rimWidth, 84);
    shellInner = ellipsePoints(contentCx, contentCy, r, r, 84);
  } else if (shellMode === 'heart') {
    shellOuter = heartPoints(contentCx, contentCy, contentW + 2 * rimWidth, contentH + 2 * rimWidth, 72);
    shellInner = heartPoints(contentCx, contentCy, contentW, contentH, 72);
  } else if (shellMode === 'custom_shape') {
    const raw = spec.customShell;
    if (raw && raw.length >= 3) {
      const cb = boundsOf(raw);
      if (cb.width > EPS && cb.height > EPS) {
        const sx = (contentW + 2 * rimWidth) / cb.width;
        const sy = (contentH + 2 * rimWidth) / cb.height;
        shellOuter = raw.map(
          ([x, y]) =>
            [
              contentCx + (x - (cb.minX + cb.maxX) / 2) * sx,
              contentCy + (y - (cb.minY + cb.maxY) / 2) * sy,
            ] as Point2D
        );
        const inner = inflateRing(shellOuter, -rimWidth);
        if (inner.length >= 3) shellInner = inner;
        else {
          shellInner = scalePolygon(shellOuter, 0.94, 0.94);
          warnings.push('الشكل الخارجي المخصص رقيق جداً — تم استخدام إطار داخلي بديل.');
        }
      } else {
        warnings.push('الشكل الخارجي المخصص غير صالح — استخدم أداة الرفع مرة أخرى.');
      }
    } else {
      warnings.push('لم يتم رفع شكل خارجي مخصص بعد — تم الرجوع إلى حدود البراويز.');
    }
  }

  // Frames fill their grid cells EXACTLY, so a raw NonZero union only makes
  // neighbouring cells *touch* (a pinch vertex: a figure-eight that reads as a
  // self-intersection and keeps every cell a separate island). `weldClosing`
  // turns each exact contact into a real ε-wide weld bead and leaves the outer
  // silhouette untouched.
  const weldEps = clamp(thickness * 0.02, 0.02, 0.08, 0.05);
  let bodyPaths = weldClosing(solids, weldEps);
  if (decorHoles.length > 0) bodyPaths = subtractPaths(bodyPaths, decorHoles);
  // The shell is a true RING (outer path + reversed inner path), so it welds
  // to every frame it touches while keeping the tableau interior open.
  if (shellOuter && shellInner) {
    try {
      bodyPaths = union(
        [...bodyPaths, toPath(toCcwRing(shellOuter)), toPath(toCwRing(shellInner))],
        FillRule.NonZero
      );
    } catch {
      warnings.push('تعذّر لحام الإطار الخارجي — تحقق من الشكل المخصص.');
    }
  }

  // Photo windows: reduce each window by the welded lettering so an opening
  // can never erase a welded letter crossing its bay.
  let windowCuts: Path64[] = openings.map((o) => toPath(o));
  if (weldedText && textGeo.outers.length > 0) {
    try {
      windowCuts = difference(
        windowCuts,
        textGeo.outers.map((o) => toPath(o)),
        FillRule.NonZero
      );
    } catch {
      /* keep the plain windows */
    }
  }
  const holeCuts: Point2D[][] = [];
  if (weldedText) holeCuts.push(...textGeo.holes);
  holeCuts.push(...decorHoles);

  const cutPaths: Path64[] = [
    ...windowCuts,
    ...holeCuts.map((h) => toPath(h)),
  ];
  if (cutPaths.length > 0) {
    try {
      bodyPaths = difference(bodyPaths, cutPaths, FillRule.NonZero);
    } catch {
      warnings.push('تعذّر قص فتحات الصور — تحقق من تداخل البراويز.');
    }
  }

  // The photo windows are cut BEFORE welding, so a bridge strut can never cover
  // a photo and a later cut can never sever a bridge. Boolean debris (< the
  // bridge width in mm²) and every pinch vertex are removed first.
  const sliverMin = autoBridge ? Math.max(2, Math.min(8, bridgeWidth)) : 2;
  bodyPaths = normalisePaths(pruneSlivers(bodyPaths, sliverMin, 0.05));

  // Connectivity + automatic welding (bridges route around the openings).
  const weldedResult = weldIslands(bodyPaths, openings, bridgeWidth, autoBridge);
  // Final CAD-closing pass: removes every residual pinch between the shell
  // opening, the welded frames, the bridge struts and the photo windows, so the
  // emitted rings are strictly simple (zero self-intersections).
  let frontPaths = normalisePaths(
    pruneSlivers(closePaths(normalisePaths(weldedResult.paths), weldEps), sliverMin, 0.05).map(
      dedupePath
    )
    // A NonZero union of weakly-simple rings can re-emit a vertex twice, so
    // the emitted cut rings are de-duplicated again after the final union.
  ).map(dedupePath);
  if (weldedResult.components > 1 && !autoBridge) {
    warnings.push(
      `يوجد ${weldedResult.components} قطعة غير متصلة — فعّل «لحام الجزر السائبة تلقائياً» لدمجها في قطعة واحدة.`
    );
  }

  // Centre the whole design on the origin.
  const frontGroup = groupRings(frontPaths);
  const frontAll = [...frontGroup.outers, ...frontGroup.holes].flat();
  const fb = boundsOf(frontAll);
  const ox = Number.isFinite(fb.minX) ? -(fb.minX + fb.maxX) / 2 : 0;
  const oy = Number.isFinite(fb.minY) ? -(fb.minY + fb.maxY) / 2 : 0;
  const shift = (pts: Point2D[]) => translatePolygon(pts, ox, oy);
  // Layer hygiene: a weakly-simple ring can carry the same vertex twice
  // (the cutter then sees a zero-length edge), so every emitted ring is
  // de-duplicated before it reaches a layer, the DXF or the 3D viewer.
  const dedupeRing = (pts: Point2D[]): Point2D[] => {
    const seen = new Set<string>();
    const out: Point2D[] = [];
    for (const p of pts) {
      const key = `${p[0].toFixed(6)},${p[1].toFixed(6)}`;
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(p);
    }
    return out;
  };
  const shiftAll = (rings: Point2D[][]) =>
    rings.map((r) => dedupeRing(shift(r))).filter((r) => r.length >= 3);
  const shiftedOpenings = shiftAll(openings);

  const frontOuters = shiftAll(frontGroup.outers);
  const frontHoles = shiftAll(frontGroup.holes);
  const textBayFinal = {
    minX: layout.textBay.minX + ox,
    minY: layout.textBay.minY + oy,
    maxX: layout.textBay.maxX + ox,
    maxY: layout.textBay.maxY + oy,
    valid: layout.textBay.valid,
  };
  const finalIslands = splitIslands(frontPaths);

  const plateauW = Number.isFinite(fb.width) ? fb.width : contentW;
  const plateauH = Number.isFinite(fb.height) ? fb.height : contentH;

  /* ── Layer 3: raised overlay (text + decor, accent material) ─────────── */
  const overlayOuters: Point2D[][] = [];
  const overlayHoles: Point2D[][] = [];
  if (wantsOverlay) {
    if (textGeo.visible) {
      overlayOuters.push(...textGeo.outers.map(shift));
      overlayHoles.push(...textGeo.holes.map(shift));
    }
    overlayOuters.push(...decorOuters.map(shift));
    overlayHoles.push(...decorHoles.map(shift));
    overlayOuters.push(...heartOuters.map(shift));
    // `full_3d_relief`: raised outer frame bezels around every photo opening
    // (a separate accent layer on top of the rim) for genuine multi-level depth.
    if (relief === 'full_3d_relief') {
      const bezel = Math.max(2.5, Math.min(6, border * 0.5));
      for (const f of frames) {
        const outer = ringPolygon(f.shape, f.cx, f.cy, f.width, f.height, bezel);
        const inner = openingPolygon(f.shape, f.cx, f.cy, f.width, f.height);
        overlayOuters.push(toCcwRing(shift(outer)));
        overlayHoles.push(toCwRing(shift(inner)));
      }
    }
  }

  /* ── Layer 2: backer / photo pockets + keyholes ──────────────────────── */
  const silhouetteOuters = frontOuters;
  let backOuters: Point2D[][] = [];
  let backHoles: Point2D[][] = [];
  let keyholeCount = 0;
  const backMode: CollageBackMode = layout.backLayerMode;
  // `openwork_pockets` (default) keeps the word bay and every decorative
  // cutout 100% see-through and only recesses an open photo-pocket ring
  // behind each photo; `openwork_front_only` exports the welded front alone;
  // `contrast_solid_backer` adds a full charcoal backing silhouette.
  const physicalBack: 'photo_pockets' | 'solid_backer' | 'front_only' =
    backMode === 'openwork_front_only' || backMode === 'front_only'
      ? 'front_only'
      : backMode === 'contrast_solid_backer' || backMode === 'solid_backer'
        ? 'solid_backer'
        : 'photo_pockets';

  if (physicalBack !== 'front_only' && silhouetteOuters.length > 0) {
    const pocketHoles: Point2D[][] = [];
    if (physicalBack === 'photo_pockets' && pocketClearance > 0) {
      for (const opening of shiftedOpenings) {
        const pocket = inflateRing(opening, pocketClearance);
        if (pocket.length >= 3) pocketHoles.push(pocket);
      }
    }
    let backPaths = unionPaths(silhouetteOuters);
    if (pocketHoles.length > 0) backPaths = subtractPaths(backPaths, pocketHoles);
    const backGroup = groupRings(backPaths);
    backOuters = backGroup.outers;
    backHoles = backGroup.holes;

    if (layout.mountingStyle === 'keyhole') {
      const plateBounds = boundsOf([...backOuters, ...backHoles].flat());
      if (Number.isFinite(plateBounds.minX)) {
        const keyholes = placeKeyholes({ outers: backOuters, holes: backHoles }, plateBounds);
        if (keyholes.length > 0) {
          // `backPaths` already carries its outers + CW holes; subtracting the
          // keyhole shapes keeps every existing pocket/hole intact.
          backPaths = subtractPaths(backPaths, keyholes);
          const reg = groupRings(backPaths);
          backOuters = reg.outers;
          backHoles = reg.holes;
          keyholeCount = keyholes.length;
        } else {
          warnings.push('لم يتم العثور على مكان آمن لفتحات التعليق — جرّب ظهراً مصمتاً.');
        }
      }
    }
  }

  /* ── Parts ───────────────────────────────────────────────────────────── */
  const parts: Part2D[] = [];
  const frontZ = 0;
  const backZ = -thickness;
  const overlayZ = thickness + 0.02;

  parts.push(
    makeCollagePart({
      id: 'cf-front',
      name: 'Welded Front Tableau',
      nameAr: 'الوش الأمامي الملحوم (MDF)',
      thickness,
      outers: frontOuters,
      holes: frontHoles,
      z: frontZ,
      engravings:
        wantsOverlay && layout.text.engraveOutline && textGeo.visible
          ? textGeo.outers.map(shift)
          : [],
    })
  );

  if (backOuters.length > 0) {
    parts.push(
      makeCollagePart({
        id: 'cf-back',
        name: backMode === 'photo_pockets' ? 'Backer with Photo Pockets' : 'Solid Backer',
        nameAr: backMode === 'photo_pockets' ? 'الظهر وجيوب الصور' : 'ظهر كامل مصمت',
        thickness,
        outers: backOuters,
        holes: backHoles,
        z: backZ,
        normal: [0, 0, -1],
      })
    );
  }

  if (overlayOuters.length > 0) {
    parts.push(
      makeCollagePart({
        id: 'cf-overlay',
        name: 'Raised 3D Overlay',
        nameAr: 'طبقة البروز 3D (أكريليك / خامة ثانية)',
        thickness,
        outers: overlayOuters,
        holes: overlayHoles,
        z: overlayZ,
        normal: [0, 0, 1],
      })
    );
  }

  // Easel stand: two exactly interlocking legs. The interlock is a TRUE cross
  // half-lap solved by the studio engine (`buildHalfLapJoint`): slot width =
  // leg material + fit clearance, slot depth = half the leg height, so leg A's
  // solid half passes through leg B's slot and vice versa.
  const legH = Math.max(110, Math.min(220, plateauH * 0.42));
  const legW = Math.max(110, Math.min(240, plateauW * 0.34));
  let easelMetrics: CollageFrameMetrics['easel'] = null;
  if (layout.mountingStyle === 'easel_stand') {
    // Both legs are solved by the engine on the SAME edge (the full height),
    // one notching up from the bottom, the other down from the top.
    const halfLapA = buildHalfLapJoint({
      length: legW,
      height: legH,
      config: joineryConfig,
      slotPositions: [legW / 2],
      slotFromTop: false,
      partId: 'cf-stand-leg-1',
    });
    const halfLapB = buildHalfLapJoint({
      length: legW,
      height: legH,
      config: joineryConfig,
      slotPositions: [legW / 2],
      slotFromTop: true,
      partId: 'cf-stand-leg-2',
    });
    // The engine returns the exact notch rectangle for each leg; both must be
    // the same half-lap (A cut up from the bottom, B down from the top).
    const notchA = halfLapA.cuts[0];
    const notchB = halfLapB.cuts[0];
    const notchW = notchA?.w ?? halfLapA.slotWidth;
    const notchD = notchA?.h ?? halfLapA.slotDepth;
    // Byte-identical default: slot = exactly the material thickness and H/2
    // (the engine's 1 µm rounding is only adopted with an explicit config).
    const slotW = spec.joinery ? notchW : thickness;
    const slotD = spec.joinery ? notchD : legH / 2;
    if (notchB && Math.abs(notchB.w - notchW) > 1e-6) {
      warnings.push('تعذّر حل تعشيق الحامل بالتساوي — تم استخدام عرض فتحة الرجل A.');
    }
    const legA = easelLegPolygon(legW, legH, slotW, slotD, true);
    const legB = easelLegPolygon(legW, legH, slotW, slotD, false);
    const legsZ = backZ - thickness * 1.6;
    const legPartA = makeCollagePart({
      id: 'cf-stand-leg-1',
      name: 'Easel Stand Leg A (bottom slot)',
      nameAr: 'حامل مكتب متعشق — رجل A',
      thickness,
      outers: [translatePolygon(legA, -legW / 2, -legH / 2)],
      holes: [],
      z: legsZ,
      normal: [0, 0, -1],
    });
    const legPartB = makeCollagePart({
      id: 'cf-stand-leg-2',
      name: 'Easel Stand Leg B (top slot)',
      nameAr: 'حامل مكتب متعشق — رجل B',
      thickness,
      outers: [translatePolygon(legB, -legW / 2, -legH / 2)],
      holes: [],
      z: legsZ,
      normal: [0, 0, -1],
      rotation: [0, Math.PI / 2, 0],
    });
    parts.push(legPartA, legPartB);

    // ── Telemetry: the two real cross-lap interfaces ────────────────────────
    // Leg A stands in the XY plane at z = legsZ, leg B in the x = 0 plane, so
    // both seams lie exactly on the intersection line of the two mid-planes.
    // Leg A's solid upper half (y > 0) passes through leg B's top slot and leg
    // B's solid lower half (y < 0) passes through leg A's bottom slot.
    const records: JointRecord[] = [
      buildWorldMatingPair({
        id: 'cf-joint-easel-a',
        type: 'half_lap',
        worldMatingPoint: [0, legH / 4, legsZ],
        malePart: legPartA,
        femalePart: legPartB,
        config: joineryConfig,
        nominalWidth: thickness,
        maleAxis: 'x',
        femaleAxis: 'x',
        maleDepth: slotD,
        femaleDepth: slotD,
      }).record,
      buildWorldMatingPair({
        id: 'cf-joint-easel-b',
        type: 'half_lap',
        worldMatingPoint: [0, -legH / 4, legsZ],
        malePart: legPartB,
        femalePart: legPartA,
        config: joineryConfig,
        nominalWidth: thickness,
        maleAxis: 'x',
        femaleAxis: 'x',
        maleDepth: slotD,
        femaleDepth: slotD,
      }).record,
    ];
    attachJointRecords(parts, records);
    easelMetrics = { legs: 2, slotWidth: slotW, slotDepth: slotD };
  }

  // 3D-only photo placeholders (never exported / never nested). Each pane is
  // positioned at its OWN frame centre (x, y) with the local contour re-centred
  // on (0, 0) — the viewer re-centres meshes on their bounds, so this keeps
  // world placement exact AND guarantees no two panes share position+rotation.
  if (backMode !== 'front_only') {
    frames.forEach((f, i) => {
      const opening = shiftedOpenings[i];
      if (!opening || opening.length < 3) return;
      const ob = boundsOf(opening);
      if (!Number.isFinite(ob.minX)) return;
      const px = (ob.minX + ob.maxX) / 2;
      const py = (ob.minY + ob.maxY) / 2;
      const local = opening.map(([x, y]) => [x - px, y - py] as Point2D);
      parts.push(
        makeCollagePart({
          id: `cf-pane-${i + 1}`,
          name: `Photo placeholder ${i + 1}`,
          nameAr: `صورة تجريبية ${i + 1}`,
          thickness: 0.4,
          outers: [local],
          holes: [],
          z: -thickness / 2,
          position: [px, py, -thickness / 2],
          normal: [0, 0, -1],
          extrudeDepth: 0.4,
          renderOnly: true,
        })
      );
    });
  }

  /* ── Layers + metrics ────────────────────────────────────────────────── */
  const layers = {
    front: {
      key: 'front' as const,
      name: 'Welded Front Tableau',
      nameAr: 'الوش الأمامي MDF',
      material: 'mdf' as const,
      thickness,
      z: frontZ,
      outers: frontOuters,
      holes: frontHoles,
    },
    back:
      backOuters.length > 0
        ? {
            key: 'back' as const,
            name: 'Backer / Photo Pockets',
            nameAr: 'الظهر وجيوب الصور',
            material: 'mdf' as const,
            thickness,
            z: backZ,
            outers: backOuters,
            holes: backHoles,
          }
        : null,
    overlay:
      overlayOuters.length > 0
        ? {
            key: 'overlay' as const,
            name: 'Raised 3D Overlay',
            nameAr: 'طبقة البروز 3D',
            material: 'accent' as const,
            thickness,
            z: overlayZ,
            outers: overlayOuters,
            holes: overlayHoles,
          }
        : null,
  };

  const frontVertices = [...frontOuters, ...frontHoles].reduce((s, r) => s + r.length, 0);
  const partCount = parts.filter((p) => !p.renderOnly).length;

  const metrics: CollageFrameMetrics = {
    width: Number.isFinite(fb.width) ? fb.width : contentW,
    height: Number.isFinite(fb.height) ? fb.height : contentH,
    depth: thickness * (1 + (backOuters.length ? 1 : 0) + (overlayOuters.length ? 1 : 0)),
    frameCount: frames.length,
    frontContours: frontOuters.length + frontHoles.length,
    frontVertices,
    islands: {
      components: finalIslands.length,
      areas: finalIslands.map((i) => i.area),
      bridges: weldedResult.bridges,
      welded: finalIslands.length === 1,
    },
    photoPrints: photoPrintList(frames, photoLip),
    keyholes: keyholeCount,
    easel: easelMetrics,
    pieces: partCount,
    textBay: {
      width: Math.max(0, textBayFinal.maxX - textBayFinal.minX),
      height: Math.max(0, textBayFinal.maxY - textBayFinal.minY),
    },
    decorLetters: layout.decorLetters.length,
    hearts: layout.hearts.length,
  };

  const resolvedSpec = {
    preset: resolvePresetId(spec),
    targetWidth: spec.targetWidth ?? COLLAGE_DEFAULT_WIDTH,
    frameBorder: border,
    thickness,
    outerShellMode: layout.shell,
    rimWidth,
    customShell: spec.customShell ?? null,
    frames,
    text: layout.text,
    autoBridgeDetached: autoBridge,
    bridgeWidth,
    backLayerMode: backMode,
    mountingStyle: layout.mountingStyle,
    pocketClearance,
    photoLip,
    scaleToWidth: spec.scaleToWidth !== false,
    joinery: joineryConfig,
    layoutMode: spec.layoutMode ?? 'freeform',
    frameCount: frames.length,
    reliefStyle: relief,
  };

  return { spec: resolvedSpec, layers, parts, metrics, warnings };
}

/** Generator registry entry — same solver, Part2D roster. */
export function collageFrameGenerator(spec: CollageFrameSpec = {}): Part2D[] {
  return solveCollageFrame(spec).parts;
}

/** Convenience: a fully-resolved preset spec for the UI. */
export function collageFramePresetSpec(id: CollagePresetId): Required<
  Pick<CollageFrameSpec, 'preset' | 'targetWidth' | 'frameBorder' | 'thickness' | 'outerShellMode' | 'rimWidth' | 'autoBridgeDetached' | 'bridgeWidth' | 'backLayerMode' | 'mountingStyle' | 'layoutMode' | 'frameCount' | 'reliefStyle' | 'text'>
> {
  const spec = presetSpec(id);
  return {
    preset: id,
    targetWidth: spec.targetWidth as number,
    frameBorder: spec.frameBorder as number,
    thickness: spec.thickness as number,
    outerShellMode: spec.outerShellMode as CollageShellMode,
    rimWidth: spec.rimWidth as number,
    autoBridgeDetached: true,
    bridgeWidth: COLLAGE_DEFAULT_BRIDGE,
    backLayerMode: spec.backLayerMode as CollageBackMode,
    mountingStyle: spec.mountingStyle as CollageMountStyle,
    layoutMode: spec.layoutMode as CollageLayoutMode,
    frameCount: spec.frameCount as number,
    reliefStyle: spec.reliefStyle as CollageReliefStyle,
    text: spec.text as CollageTextSpec,
  };
}

/* ────────────────────────────────────────────────────────────────────────── */
/*  Built-in vector glyph set (deterministic, no browser needed)              */
/* ────────────────────────────────────────────────────────────────────────── */

/** The five commercial wordmarks shipped as deterministic vector glyphs. */
export const COLLAGE_BUILTIN_WORDS = ['FAMILY', 'LOVE', 'HOME', 'MEMORIES'] as const;

/** Convenience re-exports used by panels / verifiers. */
export const COLLAGE_STANDARD_PRINT_SIZES: { label: string; width: number; height: number }[] = [
  { label: '10×15 سم', width: 100, height: 150 },
  { label: '10×10 سم', width: 100, height: 100 },
  { label: '13×18 سم', width: 130, height: 180 },
  { label: '9×13 سم', width: 90, height: 130 },
  { label: '7×10 سم', width: 70, height: 100 },
];

export { EPS as COLLAGE_EPS };
