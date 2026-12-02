/**
 * QuadLantern — native parametric Ramadan lantern (N-sided, 3 tapered tiers).
 *
 * `مولد الفانوس (رباعي / سداسي)` — a real manufacturing generator built on the
 * strict 1:1 zero-kerf CAD core: every contour is closed, outer contours are
 * CCW, holes are CW, and no kerf/clearance offset is applied here.
 *
 * ── Authoritative geometry model ────────────────────────────────────────────
 * Each tier is a regular N-gon frustum. All diameters are FLAT-TO-FLAT, so the
 * apothem (inradius) of a level is r = D / 2 and the polygon edge length at
 * apothem r is W(r) = 2 · r · tan(π/N). For N = 4 that is exactly W = D, so the
 * 4-sided lantern keeps the classic square widths 1:1.
 *
 *   slant height   L = √(H² + Δr²)          Δr = r_top − r_bottom
 *   slant angle    θ = atan2(Δr, H)
 *
 * Panels are cut at the TRUE slant length L (never the vertical rise) and
 * tilted by θ, so a horizontal plate of thickness t crossing the wall occupies
 *   t / cos θ  measured along the panel,
 * and a tab must project t / cos θ to pass fully through the tilted wall.
 *
 * ── Dual-interlock structural system ────────────────────────────────────────
 *   Bottom plate : N outward tabs → skirt lower mortise slots
 *   Skirt panels : lower mortise slot + protruding TOP TENON → waist plate
 *   Waist plate  : N inner mortises (skirt tenons) + N outward tabs → body
 *   Body panels  : lower + upper mortise slots, ogee crowned top edge
 *   Crown plate  : N outward tabs → body upper slots + N inner mortises
 *   Dome panels  : protruding BOTTOM TENON → crown plate + upper mortise slot
 *   Top cap      : N outward tabs → dome upper slots + 2 central prong slots
 *   Horseshoe ring: 2 bottom prongs → the cap's 2 central slots
 *
 * World up is Y. Azimuth of side k is φk = 2πk/N with outward (sin φk, 0, cos φk).
 */

import type { Contour2D, JointRecord, Part2D, Point2D } from '../types';
import {
  arcPoints,
  boundsOf,
  circleHole,
  cleanPolygon,
  makePart,
  unionRects,
} from '../variant-kit';
import {
  attachJointRecords,
  buildAngledAndSlopedJoints,
  buildPairedTabAndMortise,
  buildWorldMatingPair,
  planEdgeIntervals,
  resolveJoineryConfig,
  slotWidthFor,
} from '../joinery-engine';
import type { AngledJointResult, JoineryConfig, JointType } from '../joinery-engine';

export type QuadLanternCutoutStyle = 'classic_ramadan' | 'windows' | 'plain';
export type QuadLanternCrownStyle = 'ogee' | 'straight';
/** `inner` = decorative cutout inside the panel, `outer` = custom silhouette. */
export type QuadLanternOverrideMode = 'inner' | 'outer';

export interface QuadLanternCustomOverride {
  /** Already-parsed, closed contours in an arbitrary coordinate frame. */
  contours: Point2D[][];
  mode: QuadLanternOverrideMode;
  /** Optional source file name (UI badge only). */
  fileName?: string;
  /** Uniform scale around the artwork centre (0.2..1.2, default 1). */
  scale?: number;
  /** Horizontal shift in mm after fitting (default 0). */
  offsetX?: number;
  /** Vertical shift in mm after fitting (default 0). */
  offsetY?: number;
  /** Mirror horizontally around the artwork centre (default false). */
  flipX?: boolean;
  /** Mirror vertically around the artwork centre (default false). */
  flipY?: boolean;
}

export interface QuadLanternOptions {
  /** 4, 5 or 6 sides. */
  sideCount: number;
  /** Overall lantern body height in mm (floor → dome top, ratios sum to 1). */
  totalHeight: number;
  /** Flat-to-flat diameter at the bottom of the skirt. */
  baseBottomDiameter: number;
  /** Flat-to-flat diameter at the waist (body bottom). */
  waistDiameter: number;
  /** Flat-to-flat diameter at the crown (body top). */
  crownDiameter: number;
  /** Flat-to-flat diameter at the top of the dome. */
  domeTopDiameter: number;
  /** Tier height ratios — normalised to sum to 1. */
  skirtRatio?: number;
  bodyRatio?: number;
  domeRatio?: number;
  cutoutStyle: QuadLanternCutoutStyle;
  crownStyle?: QuadLanternCrownStyle;
  includeHangingRing?: boolean;
  includeTopCap?: boolean;
  includeLEDOpening?: boolean;
  customMainBody?: QuadLanternCustomOverride | null;
  customBaseSkirt?: QuadLanternCustomOverride | null;
  customBasePlate?: QuadLanternCustomOverride | null;
  /** Material thickness in mm (default 2.6). */
  thickness: number;
  /** Mortise/tab width along the panel (default 10 mm) — legacy target. */
  tabWidth?: number;
  /**
   * Live SmartJoineryEngine configuration (`محرك التعشيق الذكي`). When present
   * it is the AUTHORITATIVE source for the tenon width: `tabWidth` above is then
   * only forwarded as the engine's legacy `fingerWidth` adapter input.
   */
  joinery?: Partial<JoineryConfig>;
}

type V3 = [number, number, number];

const TAU = Math.PI * 2;

const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));

/** Signed area (positive = CCW). */
function signedArea2(pts: Point2D[]): number {
  let a = 0;
  for (let i = 0; i < pts.length; i++) {
    const p = pts[i];
    const q = pts[(i + 1) % pts.length];
    a += p[0] * q[1] - q[0] * p[1];
  }
  return a / 2;
}

/** Force a polygon to CCW. */
function toCcw(pts: Point2D[]): Point2D[] {
  return signedArea2(pts) < 0 ? [...pts].reverse() : [...pts];
}

/** Convert any closed point loop into a CW hole contour. */
function holeFromPolygon(id: string, points: Point2D[]): Contour2D {
  return {
    id,
    points: toCcw(points).reverse(),
    isHole: true,
    closed: true,
    layer: 'cut',
  };
}

/** Clockwise axis-aligned rectangular hole (rectHole in variant-kit is CCW). */
function slotHole(id: string, cx: number, cy: number, w: number, h: number): Contour2D {
  return {
    id,
    points: [
      [cx - w / 2, cy - h / 2],
      [cx - w / 2, cy + h / 2],
      [cx + w / 2, cy + h / 2],
      [cx + w / 2, cy - h / 2],
    ],
    isHole: true,
    closed: true,
    layer: 'cut',
  };
}

/** Five-point star (any winding — canonicalised later). */
function starPoints(cx: number, cy: number, rOuter: number, rotDeg = 90): Point2D[] {
  const rInner = rOuter * 0.42;
  const pts: Point2D[] = [];
  for (let i = 0; i < 10; i++) {
    const a = ((rotDeg + i * 36) * Math.PI) / 180;
    const r = i % 2 === 0 ? rOuter : rInner;
    pts.push([cx + r * Math.cos(a), cy + r * Math.sin(a)]);
  }
  return pts;
}

/**
 * Crescent = outer circle minus an offset inner circle; the boundary is the
 * outer arc between the two intersections plus the inner arc back.
 */
function crescentPoints(
  cx: number,
  cy: number,
  rOuter: number,
  rInner: number,
  offset: number,
  segments = 48
): Point2D[] {
  const R = rOuter;
  const r = rInner;
  const d = clamp(offset, Math.abs(R - r) + 1e-6, R + r - 1e-6);
  const a = (R * R - r * r + d * d) / (2 * d);
  const h = Math.sqrt(Math.max(0, R * R - a * a));
  const angOuter = Math.atan2(h, a);
  const angInner = Math.atan2(h, a - d);
  const outer: Point2D[] = [];
  const outerSweep = TAU - 2 * angOuter;
  const nOut = Math.max(8, Math.round((outerSweep / TAU) * segments));
  for (let i = 0; i <= nOut; i++) {
    const t = angOuter + (outerSweep * i) / nOut;
    outer.push([cx + R * Math.cos(t), cy + R * Math.sin(t)]);
  }
  const inner: Point2D[] = [];
  const innerSweep = 2 * angInner;
  const nIn = Math.max(8, Math.round((innerSweep / TAU) * segments));
  for (let i = 1; i < nIn; i++) {
    const t = -angInner + (innerSweep * i) / nIn;
    inner.push([cx + d + r * Math.cos(t), cy + r * Math.sin(t)]);
  }
  return cleanPolygon([...outer, ...inner]);
}

/** Vertical arched window (rectangular body + semicircular head). */
function archedWindowPoints(
  cx: number,
  cy: number,
  width: number,
  height: number,
  segments = 20
): Point2D[] {
  const w = Math.max(1, width);
  const h = Math.max(w * 0.55, height);
  const r = w / 2;
  const bodyH = Math.max(0, h - r);
  const x0 = cx - r;
  const x1 = cx + r;
  const y0 = cy - h / 2;
  const spring = y0 + bodyH;
  const pts: Point2D[] = [
    [x0, y0],
    [x1, y0],
    [x1, spring],
    ...arcPoints(cx, spring, r, 0, 180, segments).slice(1, -1),
    [x0, spring],
  ];
  return cleanPolygon(pts);
}

/**
 * Sample a decorative arch edge from x0 to x1 at baseY.
 * `upward` bulges above baseY (feet cut up into the panel), otherwise below.
 */
function archEdgePoints(
  x0: number,
  x1: number,
  baseY: number,
  depth: number,
  count: number,
  upward: boolean,
  segments = 12
): Point2D[] {
  const pts: Point2D[] = [[x0, baseY]];
  const span = x1 - x0;
  const n = Math.max(1, Math.round(count));
  const seg = span / n;
  const r = seg / 2;
  const sy = Math.max(0.05, depth) / Math.max(1e-6, r);
  for (let i = 0; i < n; i++) {
    const a = x0 + i * seg;
    const b = a + seg;
    const mid = (a + b) / 2;
    const arc = arcPoints(mid, baseY, r, 180, upward ? 0 : 360, segments);
    for (let k = 1; k < arc.length - 1; k++) {
      pts.push([arc[k][0], baseY + (arc[k][1] - baseY) * sy]);
    }
    pts.push([b, baseY]);
  }
  return pts;
}

/**
 * Circular arc from `a` to `b` bulging `sag` to the left (`side = 1`) or right
 * (`side = -1`) of the a → b direction.
 */
function bulgeArc(a: Point2D, b: Point2D, sag: number, side: 1 | -1, segments = 14): Point2D[] {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const len = Math.hypot(dx, dy);
  if (sag <= 1e-6 || len <= 1e-6) return [a, b];
  const R = (len * len) / 4 / (2 * sag) + sag / 2;
  const px = -dy / len;
  const py = dx / len;
  const mx = (a[0] + b[0]) / 2;
  const my = (a[1] + b[1]) / 2;
  const cx = mx - side * (R - sag) * px;
  const cy = my - side * (R - sag) * py;
  const a0 = Math.atan2(a[1] - cy, a[0] - cx);
  const a1 = Math.atan2(b[1] - cy, b[0] - cx);
  let sweep = a1 - a0;
  while (sweep > Math.PI) sweep -= TAU;
  while (sweep < -Math.PI) sweep += TAU;
  const n = Math.max(3, segments);
  const pts: Point2D[] = [];
  for (let i = 0; i <= n; i++) {
    const ang = a0 + (sweep * i) / n;
    pts.push([cx + R * Math.cos(ang), cy + R * Math.sin(ang)]);
  }
  return pts;
}

/**
 * Ogee crown top edge, sampled right → left (the CCW outline direction).
 * A pointed central crest with two sweeping concave wings down to the corners.
 */
function ogeeCrownEdge(
  halfWidth: number,
  baseY: number,
  crestHeight: number,
  crestHalf: number,
  dip: number,
  segments = 16
): Point2D[] {
  const pts: Point2D[] = [];
  // Right wing: concave (dips below baseY), bulges to the RIGHT of the
  // corner → crest direction, which is `side = -1` for a right → left walk.
  pts.push(...bulgeArc([halfWidth, baseY], [crestHalf, baseY], dip, -1, segments));
  // Right crest flank: convex bulge away from the centre line.
  pts.push(...bulgeArc([crestHalf, baseY], [0, baseY + crestHeight], crestHeight * 0.22, -1, segments));
  // Left crest flank (mirror).
  pts.push(...bulgeArc([0, baseY + crestHeight], [-crestHalf, baseY], crestHeight * 0.22, 1, segments));
  // Left wing.
  pts.push(...bulgeArc([-crestHalf, baseY], [-halfWidth, baseY], dip, 1, segments));
  return pts;
}

/**
 * Regular N-gon with rounded corners, apothem `r` (flat-to-flat = 2r).
 * Edge k's midpoint sits at 2D azimuth 2πk/N − π/2 so that plate edge k faces
 * panel k (world +Z for k = 0).
 */
function roundedNgonPoints(apothem: number, n: number, fillet: number, segments = 12): Point2D[] {
  const Rv = apothem / Math.cos(Math.PI / n);
  const betaInt = Math.PI - TAU / n;
  const rot = -Math.PI / 2 - Math.PI / n;
  const vertex = (j: number): Point2D => {
    const a = rot + (TAU * j) / n;
    return [Rv * Math.cos(a), Rv * Math.sin(a)];
  };
  const f = clamp(fillet, 0, apothem * 0.4);
  if (f <= 1e-9) {
    const pts: Point2D[] = [];
    for (let j = 0; j < n; j++) pts.push(vertex(j));
    return pts;
  }
  const tanLen = f / Math.tan(betaInt / 2);
  const centreDist = f / Math.sin(betaInt / 2);
  const pts: Point2D[] = [];
  for (let j = 0; j < n; j++) {
    const v = vertex(j);
    const prev = vertex((j - 1 + n) % n);
    const next = vertex((j + 1) % n);
    const dIn = Math.hypot(v[0] - prev[0], v[1] - prev[1]);
    const dOut = Math.hypot(next[0] - v[0], next[1] - v[1]);
    const tIn: Point2D = [
      v[0] + ((prev[0] - v[0]) / dIn) * tanLen,
      v[1] + ((prev[1] - v[1]) / dIn) * tanLen,
    ];
    const tOut: Point2D = [
      v[0] + ((next[0] - v[0]) / dOut) * tanLen,
      v[1] + ((next[1] - v[1]) / dOut) * tanLen,
    ];
    // Straight run along the incoming edge, then the corner arc.
    pts.push(tIn);
    const cx = v[0] * (1 - centreDist / Rv);
    const cy = v[1] * (1 - centreDist / Rv);
    const a0 = Math.atan2(tIn[1] - cy, tIn[0] - cx);
    const a1 = Math.atan2(tOut[1] - cy, tOut[0] - cx);
    let sweep = a1 - a0;
    while (sweep > Math.PI) sweep -= TAU;
    while (sweep < -Math.PI) sweep += TAU;
    for (let i = 1; i < segments; i++) {
      const ang = a0 + (sweep * i) / segments;
      pts.push([cx + f * Math.cos(ang), cy + f * Math.sin(ang)]);
    }
  }
  return cleanPolygon(pts);
}

/** Rectangle centred at `centre`, `alongLen` along `dir`, `across` wide. */
function rotatedRect(
  centre: Point2D,
  dir: Point2D,
  alongLen: number,
  across: number,
  backOffset = 0
): Point2D[] {
  const px = -dir[1];
  const py = dir[0];
  const hw = across / 2;
  const ax = centre[0] + dir[0] * (alongLen / 2 - backOffset);
  const ay = centre[1] + dir[1] * (alongLen / 2 - backOffset);
  const bx = centre[0] - dir[0] * (alongLen / 2 + backOffset);
  const by = centre[1] - dir[1] * (alongLen / 2 + backOffset);
  return [
    [ax + px * hw, ay + py * hw],
    [bx + px * hw, by + py * hw],
    [bx - px * hw, by - py * hw],
    [ax - px * hw, ay - py * hw],
  ];
}

/** Outward locking tab: from the plate edge (overlapped inward) out by `len`. */
function edgeTab(
  edgeCentre: Point2D,
  outward: Point2D,
  width: number,
  len: number,
  overlap: number
): Point2D[] {
  const px = -outward[1];
  const py = outward[0];
  const hw = width / 2;
  const sx = edgeCentre[0] - outward[0] * overlap;
  const sy = edgeCentre[1] - outward[1] * overlap;
  const ex = edgeCentre[0] + outward[0] * len;
  const ey = edgeCentre[1] + outward[1] * len;
  return [
    [sx + px * hw, sy + py * hw],
    [sx - px * hw, sy - py * hw],
    [ex - px * hw, ey - py * hw],
    [ex + px * hw, ey + py * hw],
  ];
}

// ─────────────────────────────────────────────────────────────────────────────
//  3D panel frame
// ─────────────────────────────────────────────────────────────────────────────

/** Outward horizontal unit vector for side k (azimuth 2πk/N). */
function sideOutward(k: number, n: number): V3 {
  const a = (TAU * k) / n;
  return [Math.sin(a), 0, Math.cos(a)];
}

/** Panel-local +x direction for side k. */
function sideTangent(k: number, n: number): V3 {
  const a = (TAU * k) / n;
  return [Math.cos(a), 0, -Math.sin(a)];
}

/** three.js Euler 'XYZ' extraction from a column basis [u v n]. */
function eulerFromBasis(u: V3, v: V3, n: V3): V3 {
  const y = Math.asin(clamp(n[0], -1, 1));
  if (Math.abs(n[0]) < 0.9999999) {
    return [Math.atan2(-n[1], n[2]), y, Math.atan2(-v[0], u[0])];
  }
  // Gimbal lock: fold the rotation into X and keep Z = 0.
  return [Math.atan2(v[2], v[1]), y, 0];
}

interface PanelFrame {
  u: V3;
  v: V3;
  n: V3;
  rotation: V3;
  bottomCentre: V3;
  cosTheta: number;
  sinTheta: number;
}

/**
 * Exact 3D frame of a sloped panel: the mid-surface plane through the bottom
 * edge centre, tilted by θ from vertical.
 */
function panelFrame(
  side: number,
  nSides: number,
  bottomY: number,
  bottomApothemMid: number,
  topApothemMid: number,
  verticalRise: number
): PanelFrame {
  const dx = topApothemMid - bottomApothemMid;
  const slant = Math.hypot(verticalRise, dx);
  const cosTheta = verticalRise / slant;
  const sinTheta = dx / slant;
  const outward = sideOutward(side, nSides);
  const u = sideTangent(side, nSides);
  const v: V3 = [sinTheta * outward[0], cosTheta, sinTheta * outward[2]];
  const n: V3 = [cosTheta * outward[0], -sinTheta, cosTheta * outward[2]];
  const bottomCentre: V3 = [outward[0] * bottomApothemMid, bottomY, outward[2] * bottomApothemMid];
  return { u, v, n, rotation: eulerFromBasis(u, v, n), bottomCentre, cosTheta, sinTheta };
}

/** World position of the mesh origin (mid-surface bbox centre). */
function panelMeshPosition(frame: PanelFrame, localCx: number, localCy: number): V3 {
  const [ux, uy, uz] = frame.u;
  const [vx, vy, vz] = frame.v;
  return [
    frame.bottomCentre[0] + ux * localCx + vx * localCy,
    frame.bottomCentre[1] + uy * localCx + vy * localCy,
    frame.bottomCentre[2] + uz * localCx + vz * localCy,
  ];
}

// ─────────────────────────────────────────────────────────────────────────────
//  Custom SVG contour normalisation
// ─────────────────────────────────────────────────────────────────────────────

interface Box {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

function contoursBox(contours: Point2D[][]): Box {
  const b: Box = { minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity };
  for (const c of contours) {
    for (const [x, y] of c) {
      if (x < b.minX) b.minX = x;
      if (y < b.minY) b.minY = y;
      if (x > b.maxX) b.maxX = x;
      if (y > b.maxY) b.maxY = y;
    }
  }
  return b;
}

/**
 * Scale + centre a set of contours into a target box, preserving the aspect
 * ratio, then apply the optional per-slot user transform (uniform scale, X/Y
 * offsets, horizontal/vertical flips). Returns null when the source is
 * empty/degenerate.
 *
 * Orientation: uploaded images (canvas pixels) and SVGs live in screen space
 * where +Y points DOWN, while the lantern panels use +Y UP. So the Y axis is
 * inverted by default (`y → maxY - y`) so all traced artwork renders
 * right-side up in 2D/DXF and 3D. Winding normalisation runs AFTER the Y-flip
 * and any user flipX/flipY (below), so outer solids stay strictly CCW and
 * holes are re-reversed strictly CW by `holeFromPolygon`.
 *
 * Mechanical safety: the transformed set is clamped to a 1.0 mm inset of the
 * target (safe) box, so scaling up or shifting the artwork can never collide
 * with the outer borders, locking slots or the LED opening.
 */
function fitContours(
  contours: Point2D[][],
  target: { cx: number; cy: number; maxW: number; maxH: number },
  xform?: QuadLanternCustomOverride | null
): Point2D[][] | null {
  const SAFE_MARGIN = 1.0; // mm kept clear of borders / slots / LED
  const usable = contours.filter((c) => c.length >= 3);
  if (usable.length === 0) return null;
  const b = contoursBox(usable);
  const w = b.maxX - b.minX;
  const h = b.maxY - b.minY;
  if (!(w > 1e-6 && h > 1e-6)) return null;
  const s = Math.min(target.maxW / w, target.maxH / h);
  const srcCx = (b.minX + b.maxX) / 2;
  const srcCy = (b.minY + b.maxY) / 2;

  const scale = clamp(xform?.scale ?? 1, 0.2, 1.2);
  const offX = xform?.offsetX ?? 0;
  const offY = xform?.offsetY ?? 0;
  const flipX = !!xform?.flipX;
  const flipY = !!xform?.flipY;

  // Single mapping: centre into the box with the default Y-flip (upright art),
  // then apply user flips about the art centre, user scale, and offsets.
  const mapXY = (x: number, y: number): Point2D => {
    const x0 = (x - srcCx) * s + target.cx;
    const y0 = (srcCy - y) * s + target.cy; // Y-flip (screen +Y down → panel +Y up)
    let px = flipX ? 2 * target.cx - x0 : x0;
    let py = flipY ? 2 * target.cy - y0 : y0;
    px = target.cx + (px - target.cx) * scale;
    py = target.cy + (py - target.cy) * scale;
    px += offX;
    py += offY;
    return [px, py];
  };

  let mapped = usable.map((c) => c.map(([x, y]) => mapXY(x, y)));

  // Mechanical safety: keep every transformed contour ≥ 1 mm inside the safe
  // box. Shrink the whole set about the art centre if scale+offset overflow,
  // then clamp the shift so the set never crosses the inset border.
  const hw = target.maxW / 2 - SAFE_MARGIN;
  const hh = target.maxH / 2 - SAFE_MARGIN;
  if (hw > 1e-6 && hh > 1e-6 && mapped.length > 0) {
    const fb = contoursBox(mapped);
    const fw = fb.maxX - fb.minX;
    const fh = fb.maxY - fb.minY;
    if (fw > 1e-6 && fh > 1e-6) {
      const k = Math.min(1, (2 * hw) / fw, (2 * hh) / fh);
      if (k < 1) {
        mapped = mapped.map((c) =>
          c.map(([x, y]) => [target.cx + (x - target.cx) * k, target.cy + (y - target.cy) * k])
        );
      }
      const fb2 = contoursBox(mapped);
      let dx = 0;
      let dy = 0;
      if (fb2.minX < target.cx - hw) dx = target.cx - hw - fb2.minX;
      if (fb2.maxX > target.cx + hw) dx = target.cx + hw - fb2.maxX;
      if (fb2.minY < target.cy - hh) dy = target.cy - hh - fb2.minY;
      if (fb2.maxY > target.cy + hh) dy = target.cy + hh - fb2.maxY;
      if (dx !== 0 || dy !== 0) {
        mapped = mapped.map((c) => c.map(([x, y]) => [x + dx, y + dy]));
      }
    }
  }

  // Winding normalisation runs AFTER the Y-flip and any user flips, so outer
  // solids stay CCW for the NonZero union and holes are re-reversed by
  // `holeFromPolygon`.
  return mapped.map((c) => toCcw(c));
}

/** Largest contour by |area| (used as the custom outer silhouette). */
function largestContour(contours: Point2D[][]): Point2D[] | null {
  let best: Point2D[] | null = null;
  let bestA = 0;
  for (const c of contours) {
    if (c.length < 3) continue;
    const a = Math.abs(signedArea2(c));
    if (a > bestA) {
      bestA = a;
      best = c;
    }
  }
  return best;
}

// ─────────────────────────────────────────────────────────────────────────────
//  Solved model
// ─────────────────────────────────────────────────────────────────────────────

export interface QuadLanternTier {
  /** Vertical rise of the tier. */
  height: number;
  /** Outer apothem at the bottom / top of the tier. */
  rBottom: number;
  rTop: number;
  /** True slant length and angle. */
  slant: number;
  cosTheta: number;
  sinTheta: number;
  tanTheta: number;
  /** Mid-surface edge half-lengths. */
  hwBottom: number;
  hwTop: number;
}

export type QuadLanternTierName = 'skirt' | 'body' | 'dome';

/**
 * Engine-proven angled / sloped joinery math for one tapered tier.
 *
 * `buildAngledAndSlopedJoints` solves exactly the two closed forms this
 * generator has always used:
 *   dihedralInset  = (t/2) · cot(β/2)     → the corner (butt-seam) inset
 *   projectedDepth = t / cos θ            → the oblique through-wall projection
 * Both numbers are kept side by side so a probe (or the live inspector) can
 * prove the engine and the validated geometry agree; the default path always
 * emits the historical closed-form value so the cut files stay byte-identical.
 */
export interface QuadLanternTierAngled {
  /** Wall tilt from vertical (rad). 0 = plumb tier. */
  tilt: number;
  /** True dihedral angle between two neighbouring wall panels (rad). */
  dihedral: number;
  /** Raw `buildAngledAndSlopedJoints` result (thickness pinned to the tier's t). */
  engine: AngledJointResult;
  /** Engine `dihedralInset` = (t/2)·cot(β/2). */
  dihedralInset: number;
  /** Closed-form (t/2)·cot(β/2) — the byte-identical legacy value. */
  closedFormInset: number;
  /** |engine − closed form| in mm (bounded by the engine's 1e-6 rounding). */
  agreementMm: number;
  /** Engine `projectedDepth` = t / cos θ. */
  projectedDepth: number;
  /** Engine `miterInset` = t·tan(θ/2) + dihedralInset. */
  miterInset: number;
  /**
   * true → the engine values drive the emitted geometry. Requires a supplied
   * `joinery` block AND engine/closed-form agreement to 1 µm: for n ≥ 8 the
   * engine clamps the dihedral to 0.85π as a solver safety limit, and that
   * clamp is not a physical model change, so the validated closed form wins.
   */
  usesEngine: boolean;
}

export interface QuadLanternModel {
  n: number;
  t: number;
  tabWidth: number;
  /** Resolved studio-wide joinery configuration used for this lantern. */
  joinery: JoineryConfig;
  /** Female through-slot width = nominal tenon + fit clearance (mm). */
  slotWidth: number;
  /** true → the geometric safety clamp reduced the engine-planned tenon width. */
  tabWidthClamped: boolean;
  H: number;
  rBase: number;
  rWaist: number;
  rCrown: number;
  rDomeBase: number;
  rDomeTop: number;
  skirt: QuadLanternTier;
  body: QuadLanternTier;
  dome: QuadLanternTier;
  zBase: number;
  zWaistPlate: number;
  zCrownPlate: number;
  zCap: number;
  zDomeTop: number;
  zDomeBottom: number;
  rPlateBottom: number;
  rPlateWaist: number;
  rPlateCrown: number;
  rCap: number;
  skirtTenonLen: number;
  domeTenonLen: number;
  mortiseHalfSkirt: number;
  mortiseHalfDome: number;
  skirtMortiseApothem: number;
  domeMortiseApothem: number;
  cornerInset: (tier: QuadLanternTier) => number;
  /** Engine-proven angled/sloped math per tapered tier (see QuadLanternTierAngled). */
  angled: Record<QuadLanternTierName, QuadLanternTierAngled>;
  /**
   * Wall mid-surface apothem at a *world* height, following the tier's linear
   * taper (extrapolated past the panel edges — used to locate the exact 3D
   * mating point of every plate ↔ wall joint).
   */
  tierMidApothem: (tier: QuadLanternTierName, worldY: number) => number;
  ringOuterR: number;
  ringInnerR: number;
  ringStrap: number;
  ringProngLen: number;
  ringTopWorldY: number;
}

function makeTier(
  height: number,
  rBottom: number,
  rTop: number,
  t: number,
  n: number
): QuadLanternTier {
  const dR = rTop - rBottom;
  const slant = Math.hypot(height, dR);
  const cosTheta = height / slant;
  const sinTheta = dR / slant;
  const tanTheta = dR / height;
  const edge = Math.tan(Math.PI / n);
  return {
    height,
    rBottom,
    rTop,
    slant,
    cosTheta,
    sinTheta,
    tanTheta,
    hwBottom: (rBottom - t / (2 * cosTheta)) * edge,
    hwTop: (rTop - t / (2 * cosTheta)) * edge,
  };
}

/**
 * Solve every derived dimension of the lantern. Pure function of the options;
 * the generator and the metrics both read from here.
 */
export function solveQuadLantern(options: QuadLanternOptions): QuadLanternModel {
  const n = clamp(Math.round(Number(options.sideCount) || 4), 3, 12);
  const t = clamp(Number(options.thickness) || 2.6, 0.6, 12);
  const H = clamp(Number(options.totalHeight) || 240, 120, 550);
  const rBase = clamp(Number(options.baseBottomDiameter) || 105, 30, 600) / 2;
  const rWaist = clamp(Number(options.waistDiameter) || 82, 30, 600) / 2;
  const rCrown = clamp(Number(options.crownDiameter) || 126, 30, 600) / 2;
  const rDomeTop = clamp(Number(options.domeTopDiameter) || 54, 20, 600) / 2;
  const crownStyle = options.crownStyle ?? 'ogee';

  // ── ONE studio-wide joinery configuration ──────────────────────────────────
  // The legacy `tabWidth` option is only the engine's `fingerWidth` adapter
  // input; when `options.joinery` is present the engine config is authoritative.
  const config = resolveJoineryConfig({
    joinery: options.joinery,
    thickness: t,
    fingerWidth: Number(options.tabWidth) || 10,
  });

  // Tier height ratios (advanced section) — always normalised to 100 %.
  let sr = clamp(Number(options.skirtRatio ?? 0.22), 0.08, 0.5);
  let br = clamp(Number(options.bodyRatio ?? 0.52), 0.2, 0.7);
  let dr = clamp(Number(options.domeRatio ?? 0.26), 0.1, 0.5);
  const sum = sr + br + dr;
  sr /= sum;
  br /= sum;
  dr /= sum;

  const Hskirt = H * sr;
  const Hbody = H * br;
  const Hdome = H * dr;
  const zCrown = Hskirt + Hbody;

  // The dome's base sits cleanly inside the crown, aligned with the crown
  // plate's inner mortise ring.
  const rDomeBase = Math.max(rDomeTop + 2 * t + 4, rCrown * 0.72);

  const body = makeTier(Hbody, rWaist, rCrown, t, n);

  // Skirt top tucks inside the body's bottom inner surface.
  const gapSkirt = Math.max(1.2, 0.02 * rWaist);
  const rSkirtTop = Math.max(rBase * 0.4, rWaist - t / body.cosTheta - gapSkirt);
  const dRskirt = rBase - rSkirtTop;
  const skirtSlant = Math.hypot(Hskirt, dRskirt);
  const skirtCos = Hskirt / skirtSlant;
  const skirtTan = -dRskirt / Hskirt;
  const edgeN = Math.tan(Math.PI / n);
  const skirt: QuadLanternTier = {
    height: Hskirt,
    rBottom: rBase,
    rTop: rSkirtTop,
    slant: skirtSlant,
    cosTheta: skirtCos,
    sinTheta: -dRskirt / skirtSlant,
    tanTheta: skirtTan,
    hwBottom: (rBase - t / (2 * skirtCos)) * edgeN,
    hwTop: (rSkirtTop - t / (2 * skirtCos)) * edgeN,
  };

  const dome = makeTier(Hdome, rDomeBase, rDomeTop, t, n);

  // ── Engine-proven angled / sloped joinery math ─────────────────────────────
  // `buildAngledAndSlopedJoints` is the authority for the two formulas this
  // generator has always hand-rolled: the dihedral corner inset
  // `(t/2)·cot(β/2)` and the oblique through-wall projection `t / cos θ`.
  const dihedralOf = (tier: QuadLanternTier): number => {
    const dot = tier.cosTheta * tier.cosTheta * Math.cos(TAU / n) + tier.sinTheta * tier.sinTheta;
    return Math.acos(clamp(-dot, -1, 1));
  };
  const tierAngled = (tier: QuadLanternTier): QuadLanternTierAngled => {
    const dihedral = dihedralOf(tier);
    const tilt = Math.atan2(Math.abs(tier.sinTheta), tier.cosTheta);
    const span = Math.max(1e-6, 2 * Math.min(tier.hwBottom, tier.hwTop));
    const engine = buildAngledAndSlopedJoints(span, tilt, dihedral, {
      ...config,
      // The panel's own material thickness is authoritative for the mitre math.
      thickness: t,
    });
    const closedFormInset = (t / 2) * (Math.cos(dihedral / 2) / Math.sin(dihedral / 2));
    return {
      tilt,
      dihedral,
      engine,
      dihedralInset: engine.dihedralInset,
      closedFormInset,
      agreementMm: Math.abs(engine.dihedralInset - closedFormInset),
      projectedDepth: engine.projectedDepth,
      miterInset: engine.miterInset,
      usesEngine: !!options.joinery && Math.abs(engine.dihedralInset - closedFormInset) <= 1e-6,
    };
  };
  const angled: Record<QuadLanternTierName, QuadLanternTierAngled> = {
    skirt: tierAngled(skirt),
    body: tierAngled(body),
    dome: tierAngled(dome),
  };
  const angledOf = (tier: QuadLanternTier): QuadLanternTierAngled =>
    tier === skirt ? angled.skirt : tier === body ? angled.body : tier === dome ? angled.dome : tierAngled(tier);

  /**
   * Slant projection of a vertical distance for a tilted tier.
   * Engine path: `across · projectedDepth / t` == `across / cos θ`.
   * Legacy path: the exact historical `across / cosTheta` expression (the
   * engine value is rounded to 1 µm, so mixing it in would perturb the
   * byte-identical cut files).
   */
  const projectAlongPanel = (tier: QuadLanternTier, across: number): number => {
    const a = angledOf(tier);
    return a.usesEngine ? (across * a.projectedDepth) / t : across / tier.cosTheta;
  };

  // ── Vertical levels ────────────────────────────────────────────────────────
  // Bottom plate sits above the scalloped feet, inside the skirt's taper.
  const archDepth = clamp(0.07 * 2 * rBase, 3, 9);
  const zBase = Math.max(H * 0.06, archDepth + t / (2 * skirt.cosTheta) + 3);

  // Crown plate inset below the body's top edge (clears the ogee dip).
  const crownDip = crownStyle === 'ogee' ? clamp(0.04 * 2 * body.hwTop, 2, 8) : 0;
  const zCrownPlate = zCrown - (crownDip + t / (2 * body.cosTheta) + 2.5) * body.cosTheta;

  // Cap inset below the dome's top edge.
  const domeScallop = clamp(0.05 * 2 * dome.hwTop, 1.5, 5);
  const zCap = H - (domeScallop + t / (2 * dome.cosTheta) + 2.5) * dome.cosTheta;

  // Waist plate level: high enough above the skirt's top edge for the body's
  // lower slot, and high enough that the skirt tenon's mortise fits the plate.
  const slotInsetBody = t / 2 + 2.5 * body.cosTheta;
  // Radial half-length of the plate mortise: the through-wall projection of a
  // half thickness plus the mitre drift of the sloped wall over that half.
  const mortiseHalfSkirt = angled.skirt.usesEngine
    ? angled.skirt.projectedDepth / 2 + (t / 2) * Math.abs(skirt.tanTheta)
    : (t / 2) * (1 / skirt.cosTheta + Math.abs(skirt.tanTheta));
  const needW =
    (rSkirtTop +
      (t / 2) * Math.abs(skirt.tanTheta) -
      rWaist +
      t / body.cosTheta +
      1.5) /
    (Math.abs(skirt.tanTheta) + body.tanTheta);
  const zWaistPlate = Hskirt + Math.max(slotInsetBody, needW);

  // Dome bottom edge rests on the crown plate's top surface.
  const zDomeBottom = zCrownPlate + t / 2;

  // ── Plate apothems (edges at the enclosing wall's inner surface) ───────────
  const skirtOuterAt = (z: number) =>
    rBase + (rSkirtTop - rBase) * Math.min(1, Math.max(0, z / Hskirt));
  const bodyOuterAt = (z: number) => rWaist + (z - Hskirt) * body.tanTheta;
  // The dome panel is extended *below* the nominal tier start by a straight
  // collar (same slope) so it reaches the crown plate's top surface. That means
  // the outer apothem at the panel's actual bottom edge is larger than
  // `rDomeBase`, which is defined at the nominal taper start.
  const domeCollarRise = H - zDomeBottom - Hdome;
  const rDomeBottomOuter = rDomeBase + domeCollarRise * Math.abs(dome.tanTheta);
  const domeOuterAt = (z: number) =>
    rDomeBottomOuter + (zDomeBottom - z) * Math.abs(dome.tanTheta);

  const rPlateBottom = skirtOuterAt(zBase) - t / skirt.cosTheta;
  const rPlateWaist = bodyOuterAt(zWaistPlate) - t / body.cosTheta;
  const rPlateCrown = bodyOuterAt(zCrownPlate) - t / body.cosTheta;
  const rCap = domeOuterAt(zCap) - t / dome.cosTheta;

  // ── Effective tenon width from the ONE joinery engine ─────────────────────
  // The engine plans a symmetric tab layout on the TIGHTEST structural edge of
  // the lantern (the narrowest panel edge or plate edge a tenon/slot sits on),
  // and the historical geometric clamp stays as the manufacturing safety net.
  const maxProportion = Math.max(
    4,
    Math.min(26, 0.24 * Math.min(rBase, rWaist, rCrown, rDomeTop) * 2)
  );
  const edgeSpans = [
    2 * skirt.hwBottom,
    2 * skirt.hwTop,
    2 * body.hwBottom,
    2 * body.hwTop,
    2 * dome.hwBottom,
    2 * dome.hwTop,
    ...(edgeN > 0
      ? [rPlateBottom, rPlateWaist, rPlateCrown, rCap].map((apothem) => 2 * apothem * edgeN)
      : []),
  ].filter((span) => Number.isFinite(span) && span > 0);
  const tightestEdgeSpan = edgeSpans.length > 0 ? Math.min(...edgeSpans) : 0;
  const edgePlan = planEdgeIntervals(tightestEdgeSpan, config);
  const plannedTabWidth = edgePlan.tabWidth > 0 ? edgePlan.tabWidth : config.tabWidth;
  const engineTabWidth = clamp(plannedTabWidth, 3, maxProportion);
  const legacyTabWidth = clamp(Number(options.tabWidth) || 10, 3, maxProportion);
  // Byte-identical guarantee: with no `joinery` block the engine width is only
  // adopted when it agrees with the validated legacy clamp (it does for every
  // practical lantern; sub-3 mm edges are the only divergence).
  const tabWidth =
    options.joinery || Math.abs(engineTabWidth - legacyTabWidth) <= 1e-9
      ? engineTabWidth
      : legacyTabWidth;
  /** Female through-slot width: nominal tenon + engine fit clearance (mm). */
  const slotWidth = slotWidthFor(tabWidth, config);
  /** true → the geometric safety clamp reduced the engine-planned width. */
  const tabWidthClamped =
    !!options.joinery && Math.abs(tabWidth - plannedTabWidth) > 1e-9;

  // Radial position of each inner mortise ring (= tenon mid-surface apothem).
  const skirtMortiseApothem =
    skirtOuterAt(Math.min(zWaistPlate, Hskirt)) -
    (zWaistPlate > Hskirt ? (zWaistPlate - Hskirt) * Math.abs(skirt.tanTheta) : 0) -
    t / (2 * skirt.cosTheta);
  const domeMortiseApothem = domeOuterAt(zCrownPlate) - t / (2 * dome.cosTheta);
  const mortiseHalfDome = angled.dome.usesEngine
    ? angled.dome.projectedDepth / 2 + (t / 2) * Math.abs(dome.tanTheta)
    : (t / 2) * (1 / dome.cosTheta + Math.abs(dome.tanTheta));

  // Protruding tenons — true oblique projections of a vertical distance.
  const skirtTenonLen = projectAlongPanel(skirt, zWaistPlate + t / 2 + 1.5 - Hskirt);
  const domeTenonLen = projectAlongPanel(dome, t / 2 + 1.5 + t / 2);

  // Corner relief: each panel's side edges are inset so neighbouring walls
  // never collide at the lateral edges (butt seam, locked by the plates).
  // The inset IS the engine's `dihedralInset` — `buildAngledAndSlopedJoints`
  // solves the same (t/2)·cot(β/2); the closed form is emitted on the default
  // path so the cut files stay byte-identical.
  const cornerInset = (tier: QuadLanternTier): number => {
    const a = angledOf(tier);
    return a.usesEngine ? a.dihedralInset : a.closedFormInset;
  };

  // Horseshoe hanging ring.
  const capApothem = rCap;
  const ringOuterR = clamp(0.08 * H, 9, Math.max(9, capApothem - 3.5));
  const ringStrap = Math.max(3.2, 0.3 * ringOuterR);
  const ringInnerR = Math.max(3, ringOuterR - ringStrap);
  const ringProngLen = t + 3; // through the cap + 3 mm proud
  const ringTopWorldY = zCap - (t / 2 + 1.5) + ringProngLen + ringOuterR;

  return {
    n,
    t,
    tabWidth,
    H,
    rBase,
    rWaist,
    rCrown,
    rDomeBase,
    rDomeTop,
    skirt,
    body,
    dome,
    zBase,
    zWaistPlate,
    zCrownPlate,
    zCap,
    zDomeTop: H,
    zDomeBottom,
    rPlateBottom,
    rPlateWaist,
    rPlateCrown,
    rCap,
    skirtTenonLen,
    domeTenonLen,
    mortiseHalfSkirt,
    mortiseHalfDome,
    skirtMortiseApothem,
    domeMortiseApothem,
    cornerInset,
    joinery: config,
    slotWidth,
    tabWidthClamped,
    angled,
    tierMidApothem: (tier, worldY) => {
      if (tier === 'skirt') return skirtOuterAt(worldY) - t / (2 * skirt.cosTheta);
      if (tier === 'body') return bodyOuterAt(worldY) - t / (2 * body.cosTheta);
      return domeOuterAt(worldY) - t / (2 * dome.cosTheta);
    },
    ringOuterR,
    ringInnerR,
    ringStrap,
    ringProngLen,
    ringTopWorldY,
  };
}

// ─────────────────────────────────────────────────────────────────────────────
//  Generator
// ─────────────────────────────────────────────────────────────────────────────

export function quadLanternGenerator(options: QuadLanternOptions): Part2D[] {
  const m = solveQuadLantern(options);
  const { n, t, tabWidth } = m;
  /** Female through-slots open by the engine fit clearance (0 by default). */
  const slotWidth = m.slotWidth;
  const config = m.joinery;
  const style = options.cutoutStyle ?? 'classic_ramadan';
  const crownStyle = options.crownStyle ?? 'ogee';
  const includeRing = options.includeHangingRing !== false;
  const includeCap = options.includeTopCap !== false;
  const includeLed = options.includeLEDOpening !== false;
  const edgeN = Math.tan(Math.PI / n);
  const parts: Part2D[] = [];

  /** 2D plate frame: local x → world X, local y → world −Z, mid-plane at y. */
  const plateOutward2D = (k: number): Point2D => {
    const a = (TAU * k) / n;
    return [Math.sin(a), -Math.cos(a)];
  };

  const makeNgonPlate = (
    id: string,
    name: string,
    nameAr: string,
    apothem: number,
    level: number,
    tabLen: number,
    normal: V3,
    mortiseApothem: number,
    mortiseHalfLen: number,
    ledRadius: number | null,
    extraHoles: Contour2D[],
    custom?: QuadLanternCustomOverride | null
  ): Part2D => {
    const fillet = Math.min(6, apothem * 0.16);
    let outer = roundedNgonPoints(apothem, n, fillet, 14);
    const overlap = Math.min(1.2, Math.max(0.4, t * 0.4));
    const tabs: Point2D[][] = [];
    for (let k = 0; k < n; k++) {
      const dir = plateOutward2D(k);
      const centre: Point2D = [dir[0] * apothem, dir[1] * apothem];
      tabs.push(edgeTab(centre, dir, tabWidth, tabLen, overlap));
    }
    outer = unionRects([outer, ...tabs]);

    // Custom outer rim override: the mechanical N-gon + tabs always survive.
    if (custom && custom.mode === 'outer') {
      const big = largestContour(custom.contours);
      if (big && big.length >= 3) {
        const b = boundsOf(outer);
        const fitted = fitContours([big], {
          cx: 0,
          cy: 0,
          maxW: b.width * 1.06,
          maxH: b.height * 1.06,
        }, custom);
        if (fitted && fitted[0]) outer = unionRects([outer, fitted[0]]);
      }
    }

    const holes: Contour2D[] = [];
    const hasCustomInner = !!(custom && custom.mode === 'inner');
    if (!hasCustomInner && ledRadius && ledRadius > 2) {
      holes.push(circleHole(`${id}-led`, 0, 0, ledRadius, 48));
    }
    // Inner edge-parallel mortises (skirt tenons / dome tenons).
    if (mortiseApothem > 0 && mortiseHalfLen > 0) {
      for (let k = 0; k < n; k++) {
        const dir = plateOutward2D(k);
        const centre: Point2D = [dir[0] * mortiseApothem, dir[1] * mortiseApothem];
        holes.push(
          holeFromPolygon(
            `${id}-mortise-${k}`,
            rotatedRect(centre, dir, mortiseHalfLen * 2, slotWidth)
          )
        );
      }
    }
    // Custom central cutout override (replaces the LED opening).
    if (custom && custom.mode === 'inner') {
      const fitted = fitContours(custom.contours, {
        cx: 0,
        cy: 0,
        maxW: (ledRadius ?? apothem * 0.3) * 1.7,
        maxH: (ledRadius ?? apothem * 0.3) * 1.7,
      }, custom);
      if (fitted) {
        fitted.forEach((c, i) => holes.push(holeFromPolygon(`${id}-custom-${i}`, c)));
      }
    }
    holes.push(...extraHoles);

    // The mesh is centred on the 2D bounding box (see part2DToMesh), but the
    // lantern axis is the *polygon* centre. After the −90° X rotation local
    // (x, y) maps to world (x, −y), so the bbox centre has to be undone here;
    // odd N has an asymmetric bbox and would otherwise shift the plate off the
    // axis by several millimetres.
    const ob = boundsOf(outer);
    return makePart(id, name, nameAr, t, [outer], holes, {
      position: [(ob.minX + ob.maxX) / 2, level, -(ob.minY + ob.maxY) / 2],
      rotation: [-Math.PI / 2, 0, 0],
      normal,
    });
  };

  // ── Panels: shared outline builder ────────────────────────────────────────
  const buildPanel = (opts: {
    tier: QuadLanternTier;
    side: number;
    bottomY: number;
    /** Extra straight collar below the taper start (world mm, along slant). */
    bottomCollarSlant?: number;
    bottomCollarApothemMid?: number;
    bottomEdge: 'straight' | 'arches';
    archDepth?: number;
    archCount?: number;
    topEdge: 'straight' | 'ogee' | 'scallop';
    ogee?: { crestHeight: number; crestHalf: number; dip: number };
    scallopDepth?: number;
    topTenon?: number;
    bottomTenon?: number;
    holes: Contour2D[];
    id: string;
    name: string;
    nameAr: string;
    custom?: QuadLanternCustomOverride | null;
  }): Part2D => {
    const tier = opts.tier;
    const inset = m.cornerInset(tier);
    const slantDirLen = Math.hypot(tier.hwTop - tier.hwBottom, tier.slant);
    const edgeInset = (inset * slantDirLen) / Math.max(1e-6, tier.slant);
    const collar = opts.bottomCollarSlant ?? 0;
    const totalSlant = collar + tier.slant;

    const yTop = totalSlant;
    const xB = tier.hwBottom - edgeInset;
    const xT = tier.hwTop - edgeInset;

    const pts: Point2D[] = [];
    // ── Bottom edge (left → right) ──
    if (opts.bottomTenon) {
      const half = tabWidth / 2;
      pts.push([-xB, 0]);
      pts.push([-half, 0]);
      pts.push([-half, -opts.bottomTenon]);
      pts.push([half, -opts.bottomTenon]);
      pts.push([half, 0]);
      pts.push([xB, 0]);
    } else if (opts.bottomEdge === 'arches') {
      // Keep a short flat pad at each bottom corner: a full-width semicircle
      // would cross the tapered side edge near the corner (self-intersection).
      const pad = Math.min(4, Math.max(2, (opts.archDepth ?? 6) * 0.35));
      const run = Math.max(1, xB - pad);
      pts.push([-xB, 0]);
      pts.push(...archEdgePoints(-run, run, 0, opts.archDepth ?? 6, opts.archCount ?? 2, true));
      pts.push([xB, 0]);
    } else {
      pts.push([-xB, 0]);
      pts.push([xB, 0]);
    }
    // ── Right side ──
    pts.push([xT, yTop]);
    // ── Top edge (right → left) ──
    if (opts.topTenon) {
      const half = tabWidth / 2;
      pts.push([half, yTop]);
      pts.push([half, yTop + opts.topTenon]);
      pts.push([-half, yTop + opts.topTenon]);
      pts.push([-half, yTop]);
      pts.push([-xT, yTop]);
    } else if (opts.topEdge === 'ogee' && opts.ogee) {
      pts.push(
        ...ogeeCrownEdge(
          xT,
          yTop,
          opts.ogee.crestHeight,
          opts.ogee.crestHalf,
          opts.ogee.dip
        )
      );
    } else if (opts.topEdge === 'scallop') {
      pts.push(
        ...archEdgePoints(-xT, xT, yTop, opts.scallopDepth ?? 3, 3, false).reverse()
      );
    } else {
      pts.push([-xT, yTop]);
    }
    // ── Left side ──
    pts.push([-xB, 0]);

    let outline = cleanPolygon(pts);

    // Custom outer silhouette: the mechanical trapezoid always survives so the
    // slots and tenons keep their exact coordinates.
    if (opts.custom && opts.custom.mode === 'outer') {
      const big = largestContour(opts.custom.contours);
      if (big && big.length >= 3) {
        const b = boundsOf(outline);
        const fitted = fitContours([big], {
          cx: (b.minX + b.maxX) / 2,
          cy: (b.minY + b.maxY) / 2,
          maxW: b.width,
          maxH: b.height,
        }, opts.custom);
        if (fitted && fitted[0]) outline = unionRects([outline, fitted[0]]);
      }
    }

    const b = boundsOf(outline);
    const frame = panelFrame(
      opts.side,
      n,
      opts.bottomY,
      (opts.bottomCollarApothemMid ?? tier.rBottom) - t / (2 * tier.cosTheta),
      tier.rTop - t / (2 * tier.cosTheta),
      tier.height + (opts.bottomCollarSlant ?? 0) * tier.cosTheta
    );
    const pos = panelMeshPosition(frame, (b.minX + b.maxX) / 2, (b.minY + b.maxY) / 2);
    return makePart(opts.id, opts.name, opts.nameAr, t, [outline], opts.holes, {
      position: pos,
      rotation: frame.rotation,
      // Exploded view moves each wall panel strictly *radially outward* (the
      // spec), so the explosion vector is the horizontal side normal rather
      // than the tilted wall normal.
      normal: sideOutward(opts.side, n),
    });
  };

  // ── 1. N × Base Skirt Panels ──────────────────────────────────────────────
  const skirt = m.skirt;
  const skirtSlotY = m.zBase / skirt.cosTheta;
  const skirtSlotH = t / skirt.cosTheta;
  const archDepth = clamp(0.07 * 2 * m.rBase, 3, 9);
  const skirtCutLow = skirtSlotY + skirtSlotH / 2 + 2.5;
  const skirtCutHigh = skirt.slant - 3;
  const skirtCutMid = (skirtCutLow + skirtCutHigh) / 2;
  const skirtCutSpan = Math.max(1, skirtCutHigh - skirtCutLow);
  const skirtHwMid = (skirt.hwBottom + skirt.hwTop) / 2;

  for (let k = 0; k < n; k++) {
    const holes: Contour2D[] = [];
    holes.push(slotHole(`ql-skirt-${k + 1}-slot-base`, 0, skirtSlotY, slotWidth, skirtSlotH));

    const custom = options.customBaseSkirt ?? null;
    if (custom && custom.mode === 'inner') {
      const maxW = 2 * skirtHwMid - 8;
      const maxH = skirtCutSpan - 4;
      const fitted = fitContours(custom.contours, { cx: 0, cy: skirtCutMid, maxW, maxH }, custom);
      if (fitted) {
        fitted.forEach((c, i) => holes.push(holeFromPolygon(`ql-skirt-${k + 1}-custom-${i}`, c)));
      }
    } else if (style === 'classic_ramadan') {
      const R = Math.min(0.2 * 2 * skirtHwMid, 0.3 * skirtCutSpan);
      holes.push(holeFromPolygon(`ql-skirt-${k + 1}-star-main`, starPoints(0, skirtCutMid, R)));
      const rSmall = Math.min(0.07 * 2 * skirtHwMid, 0.11 * skirtCutSpan);
      holes.push(
        holeFromPolygon(
          `ql-skirt-${k + 1}-star-l`,
          starPoints(-0.5 * skirtHwMid, skirtCutMid - 0.1 * skirtCutSpan, rSmall)
        )
      );
      holes.push(
        holeFromPolygon(
          `ql-skirt-${k + 1}-star-r`,
          starPoints(0.5 * skirtHwMid, skirtCutMid - 0.1 * skirtCutSpan, rSmall)
        )
      );
    } else if (style === 'windows') {
      const winW = Math.min(0.3 * 2 * skirtHwMid, 0.5 * skirtCutSpan);
      const winH = Math.min(0.6 * skirtCutSpan, 0.5 * skirt.slant);
      holes.push(
        holeFromPolygon(
          `ql-skirt-${k + 1}-win`,
          archedWindowPoints(0, skirtCutMid, winW, winH)
        )
      );
    }

    parts.push(
      buildPanel({
        tier: skirt,
        side: k,
        bottomY: 0,
        bottomEdge: 'arches',
        archDepth,
        archCount: 2,
        topEdge: 'straight',
        topTenon: m.skirtTenonLen,
        holes,
        id: `ql-skirt-${k + 1}`,
        name: `Base Skirt Panel ${k + 1}`,
        nameAr: `لوح القاعدة السفلية ${k + 1}`,
        custom,
      })
    );
  }

  // ── 2. N × Main Body Panels ───────────────────────────────────────────────
  const body = m.body;
  const bodyBottomZ = m.H - body.height - m.dome.height; // = waist level
  const bodyLowY = (m.zWaistPlate - bodyBottomZ) / body.cosTheta;
  const bodyUpY = (m.zCrownPlate - bodyBottomZ) / body.cosTheta;
  const bodySlotH = t / body.cosTheta;
  const bodyHwMid = (body.hwBottom + body.hwTop) / 2;
  const bodyCutLow = bodyLowY + bodySlotH / 2 + 2.5;
  const bodyCutHigh = bodyUpY - bodySlotH / 2 - 2.5;
  const bodyCutMid = (bodyCutLow + bodyCutHigh) / 2;
  const bodyCutSpan = Math.max(1, bodyCutHigh - bodyCutLow);

  for (let k = 0; k < n; k++) {
    const holes: Contour2D[] = [];
    holes.push(slotHole(`ql-body-${k + 1}-slot-lower`, 0, bodyLowY, slotWidth, bodySlotH));
    holes.push(slotHole(`ql-body-${k + 1}-slot-upper`, 0, bodyUpY, slotWidth, bodySlotH));

    const custom = options.customMainBody ?? null;
    if (custom && custom.mode === 'inner') {
      const fitted = fitContours(custom.contours, {
        cx: 0,
        cy: bodyCutMid,
        maxW: 2 * bodyHwMid - 8,
        maxH: bodyCutSpan - 4,
      }, custom);
      if (fitted) {
        fitted.forEach((c, i) => holes.push(holeFromPolygon(`ql-body-${k + 1}-custom-${i}`, c)));
      }
    } else if (style === 'classic_ramadan') {
      const R = Math.min(0.2 * 2 * bodyHwMid, 0.22 * bodyCutSpan);
      const crescent = crescentPoints(
        0,
        bodyCutMid + 0.14 * bodyCutSpan,
        R,
        R * 0.78,
        R * 0.55,
        48
      );
      holes.push(holeFromPolygon(`ql-body-${k + 1}-crescent`, crescent));
      const rStar = Math.min(0.07 * 2 * bodyHwMid, 0.1 * bodyCutSpan);
      const sy = bodyCutMid - 0.26 * bodyCutSpan;
      holes.push(holeFromPolygon(`ql-body-${k + 1}-star-l`, starPoints(-0.44 * bodyHwMid, sy, rStar)));
      holes.push(holeFromPolygon(`ql-body-${k + 1}-star-r`, starPoints(0.44 * bodyHwMid, sy, rStar)));
    } else if (style === 'windows') {
      const winW = Math.min(0.26 * 2 * bodyHwMid, 0.36 * bodyCutSpan);
      const winH = Math.min(0.6 * bodyCutSpan, 0.5 * body.slant);
      const cx = 0.3 * bodyHwMid;
      holes.push(
        holeFromPolygon(`ql-body-${k + 1}-win-l`, archedWindowPoints(-cx, bodyCutMid, winW, winH))
      );
      holes.push(
        holeFromPolygon(`ql-body-${k + 1}-win-r`, archedWindowPoints(cx, bodyCutMid, winW, winH))
      );
    }

    parts.push(
      buildPanel({
        tier: body,
        side: k,
        bottomY: m.H - body.height - m.dome.height,
        bottomEdge: 'straight',
        topEdge: crownStyle === 'ogee' ? 'ogee' : 'straight',
        ogee: {
          crestHeight: clamp(0.07 * 2 * body.hwTop, 4, 14),
          crestHalf: 0.2 * 2 * body.hwTop * 0.5,
          dip: clamp(0.04 * 2 * body.hwTop, 2, 8),
        },
        holes,
        id: `ql-body-${k + 1}`,
        name: `Main Body Panel ${k + 1}`,
        nameAr: `لوح الجسم الرئيسي ${k + 1}`,
        custom,
      })
    );
  }

  // ── 3. N × Upper Dome Panels ──────────────────────────────────────────────
  const dome = m.dome;
  const domeCollar = (m.zDomeTop - dome.height - m.zDomeBottom) / dome.cosTheta;
  const domeSlotY = domeCollar + (m.zCap - (m.H - dome.height)) / dome.cosTheta;
  const domeSlotH = t / dome.cosTheta;
  const domeHwMid = (dome.hwBottom + dome.hwTop) / 2;
  const domeWinLow = 3;
  const domeWinHigh = domeSlotY - domeSlotH / 2 - 2.5;
  const domeWinMid = (domeWinLow + Math.max(domeWinLow + 1, domeWinHigh)) / 2;
  const domeWinSpan = Math.max(1, domeWinHigh - domeWinLow);

  for (let k = 0; k < n; k++) {
    const holes: Contour2D[] = [];
    holes.push(slotHole(`ql-dome-${k + 1}-slot-cap`, 0, domeSlotY, slotWidth, domeSlotH));

    if (style !== 'plain') {
      const winH = Math.min(0.5 * domeWinSpan, 0.42 * dome.slant);
      const hwAtWin = dome.hwBottom + (dome.hwTop - dome.hwBottom) * clamp(domeWinMid / (domeCollar + dome.slant), 0, 1);
      const gapW = Math.max(3, 0.1 * 2 * hwAtWin);
      const maxWinW = Math.max(2, (2 * hwAtWin - 6 - 2 * gapW) / 3);
      const winW = Math.min(0.2 * 2 * hwAtWin, maxWinW);
      const step = winW + gapW;
      for (let i = -1; i <= 1; i++) {
        holes.push(
          holeFromPolygon(
            `ql-dome-${k + 1}-win-${i + 2}`,
            archedWindowPoints(i * step, domeWinMid, winW, winH)
          )
        );
      }
    }

    parts.push(
      buildPanel({
        tier: dome,
        side: k,
        bottomY: m.zDomeBottom,
        bottomCollarSlant: domeCollar,
        bottomCollarApothemMid: dome.rBottom + domeCollar * dome.cosTheta * Math.abs(dome.tanTheta),
        bottomEdge: 'straight',
        bottomTenon: m.domeTenonLen,
        topEdge: 'scallop',
        scallopDepth: clamp(0.05 * 2 * dome.hwTop, 1.5, 5),
        holes,
        id: `ql-dome-${k + 1}`,
        name: `Upper Dome Panel ${k + 1}`,
        nameAr: `لوح القبة العلوية ${k + 1}`,
      })
    );
  }

  // ── 4. Bottom Plate ───────────────────────────────────────────────────────
  const ledR = includeLed ? 0.36 * m.rPlateBottom : null;
  parts.push(
    makeNgonPlate(
      'ql-plate-bottom',
      'Bottom Locking Plate',
      'اللوح السفلي',
      m.rPlateBottom,
      m.zBase,
      t / skirt.cosTheta,
      [0, -1, 0],
      0,
      0,
      ledR,
      [],
      options.customBasePlate ?? null
    )
  );

  // ── 5. Waist Plate ────────────────────────────────────────────────────────
  parts.push(
    makeNgonPlate(
      'ql-plate-waist',
      'Waist Locking Plate',
      'لوح الوسط',
      m.rPlateWaist,
      m.zWaistPlate,
      t / body.cosTheta,
      [0, 0, 0],
      m.skirtMortiseApothem,
      m.mortiseHalfSkirt,
      includeLed ? 0.36 * m.rPlateWaist : null,
      []
    )
  );

  // ── 6. Crown Plate ────────────────────────────────────────────────────────
  parts.push(
    makeNgonPlate(
      'ql-plate-crown',
      'Crown Locking Plate',
      'لوح التاج',
      m.rPlateCrown,
      m.zCrownPlate,
      t / body.cosTheta,
      [0, 1, 0],
      m.domeMortiseApothem,
      m.mortiseHalfDome,
      includeLed ? 0.36 * m.rPlateCrown : null,
      []
    )
  );

  // ── 7. Top Cap ────────────────────────────────────────────────────────────
  if (includeCap) {
    const capHoles: Contour2D[] = [];
    const strap = m.ringStrap;
    const halfSpan = (m.ringInnerR + m.ringOuterR) / 2;
    for (const s of [-1, 1]) {
      capHoles.push(
        slotHole(
          `ql-cap-prong-slot-${s < 0 ? 'a' : 'b'}`,
          s * halfSpan,
          0,
          slotWidthFor(strap, config),
          t
        )
      );
    }
    parts.push(
      makeNgonPlate(
        'ql-cap',
        'Top Cap',
        'غطاء القمة',
        m.rCap,
        m.zCap,
        t / dome.cosTheta,
        [0, 1, 0],
        0,
        0,
        null,
        capHoles
      )
    );

    // ── 8. Horseshoe Hanging Ring ─────────────────────────────────────────
    if (includeRing) {
      const R = m.ringOuterR;
      const Ri = m.ringInnerR;
      const prong = m.ringProngLen;
      const cy = prong + 2;
      const seg = 48;
      const ring: Point2D[] = [];
      // Outer arc over the top, from the right leg to the left leg.
      ring.push(...arcPoints(0, cy, R, 0, 180, seg));
      // Left leg down to the prong tip.
      ring.push([-R, 0]);
      ring.push([-Ri, 0]);
      // Inner arc back over the top.
      ring.push(...arcPoints(0, cy, Ri, 180, 0, seg));
      // Right leg down.
      ring.push([Ri, 0]);
      ring.push([R, 0]);
      const rBottomWorld = m.zCap - (t / 2 + 1.5);
      const rb = boundsOf(ring);
      parts.push(
        makePart(
          'ql-ring',
          'Horseshoe Hanging Ring',
          'حلقة التعليق (حدوة)',
          t,
          [ring],
          [],
          {
            position: [0, rBottomWorld + (rb.minY + rb.maxY) / 2, 0],
            rotation: [0, 0, 0],
            normal: [0, 1, 0],
          }
        )
      );
    }
  }

  // ── 9. SmartJoineryEngine telemetry ───────────────────────────────────────
  // Every pair registered below is a REAL physical interface of the assembly.
  // The shared 3D mid-surface seam is derived from this generator's OWN panel
  // frames (the `sideOutward` azimuth and `tierMidApothem` of the wall at the
  // plate's exact world level), and `buildWorldMatingPair` inverse-transforms
  // that ONE point into both part-local frames through the engine's exact
  // viewer transform, so a record can never describe two different physical
  // points. N-gon plates are rotated by the edge azimuth inside their own 2D
  // frame, so the keep-out rectangles are emitted through
  // `buildPairedTabAndMortise` carrying that rotation — the centres still come
  // from the single world point the engine resolved.
  const partById = new Map(parts.map((part) => [part.id, part]));
  const records: JointRecord[] = [];
  /** `angled` for a sloped tier (its slots are oblique), `finger` otherwise. */
  const jointTypeFor = (tier: QuadLanternTier): JointType =>
    Math.abs(tier.sinTheta) > 1e-9 ? 'angled' : 'finger';
  const jointStatus = m.tabWidthClamped ? ('clamped' as const) : ('ok' as const);
  const jointWarning = m.tabWidthClamped
    ? { warningReason: 'geometric safety clamp reduced the engine-planned tenon width' }
    : {};

  const registerJoint = (args: {
    id: string;
    type: JointType;
    maleId: string;
    femaleId: string;
    /** Rotation of the male keep-out rect inside its own panel (rad). */
    maleAngle: number;
    /** Rotation of the female keep-out rect inside its own panel (rad). */
    femaleAngle: number;
    /** Exact 3D seam where the tab mid-surface meets the slot mid-surface. */
    worldMatingPoint: V3;
    nominalWidth: number;
    /** Male protrusion length measured across the mating material (mm). */
    maleDepth: number;
    /** Female through-slot depth — the material it passes through (mm). */
    femaleDepth: number;
  }): void => {
    const malePart = partById.get(args.maleId);
    const femalePart = partById.get(args.femaleId);
    if (!malePart || !femalePart) return;
    // ONE engine call resolves the shared 3D seam into BOTH local frames.
    const world = buildWorldMatingPair({
      id: args.id,
      type: args.type,
      worldMatingPoint: args.worldMatingPoint,
      malePart,
      femalePart,
      config,
      nominalWidth: args.nominalWidth,
      maleAxis: 'x',
      femaleAxis: 'x',
      maleDepth: args.maleDepth,
      femaleDepth: args.femaleDepth,
      status: jointStatus,
      ...jointWarning,
    });
    // An N-gon plate is rotated by the edge azimuth inside its own 2D frame, so
    // a keep-out rectangle that must stay parallel to the real tab/slot needs
    // that rotation. The CENTRES stay exactly the ones the world seam produced.
    const rotatable = Math.abs(args.maleAngle) > 1e-9 || Math.abs(args.femaleAngle) > 1e-9;
    if (!rotatable) {
      records.push(world.record);
      return;
    }
    records.push(
      buildPairedTabAndMortise({
        id: args.id,
        type: args.type,
        config,
        malePartId: world.record.malePartId,
        femalePartId: world.record.femalePartId,
        maleCenter: world.record.maleLocalCenter,
        femaleCenter: world.record.femaleLocalCenter,
        maleAxis: 'x',
        femaleAxis: 'x',
        maleAngle: args.maleAngle,
        femaleAngle: args.femaleAngle,
        nominalWidth: args.nominalWidth,
        maleDepth: args.maleDepth,
        femaleDepth: args.femaleDepth,
        status: jointStatus,
        ...jointWarning,
      }).record
    );
  };

  // (a) Plate outward tabs → wall through-slots.
  //     bottom plate → skirt lower slot · waist plate → body lower slot
  //     crown plate → body upper slot · top cap → dome upper slot
  const plateTabJoints: {
    plateId: string;
    tier: QuadLanternTierName;
    tierModel: QuadLanternTier;
    level: number;
    panelPrefix: string;
  }[] = [
    { plateId: 'ql-plate-bottom', tier: 'skirt', tierModel: skirt, level: m.zBase, panelPrefix: 'ql-skirt' },
    { plateId: 'ql-plate-waist', tier: 'body', tierModel: body, level: m.zWaistPlate, panelPrefix: 'ql-body' },
    { plateId: 'ql-plate-crown', tier: 'body', tierModel: body, level: m.zCrownPlate, panelPrefix: 'ql-body' },
    { plateId: 'ql-cap', tier: 'dome', tierModel: dome, level: m.zCap, panelPrefix: 'ql-dome' },
  ];
  for (const j of plateTabJoints) {
    if (!partById.has(j.plateId)) continue;
    const type = jointTypeFor(j.tierModel);
    // The plate tab protrudes exactly t / cos θ so it clears the tilted wall.
    const maleDepth = t / j.tierModel.cosTheta;
    for (let k = 0; k < n; k++) {
      const az = (TAU * k) / n;
      const out = sideOutward(k, n);
      const rMid = m.tierMidApothem(j.tier, j.level);
      registerJoint({
        id: `ql-joint-${j.plateId.replace(/^ql-/, '')}-${k + 1}`,
        type,
        maleId: j.plateId,
        femaleId: `${j.panelPrefix}-${k + 1}`,
        maleAngle: az,
        femaleAngle: 0,
        worldMatingPoint: [out[0] * rMid, j.level, out[2] * rMid],
        nominalWidth: tabWidth,
        maleDepth,
        femaleDepth: t,
      });
    }
  }

  // (b) Wall tenons → plate inner mortises (skirt → waist, dome → crown).
  const tenonJoints = [
    {
      plateId: 'ql-plate-waist',
      panelPrefix: 'ql-skirt',
      tierModel: skirt,
      level: m.zWaistPlate,
      apothem: m.skirtMortiseApothem,
      tenonLen: m.skirtTenonLen,
    },
    {
      plateId: 'ql-plate-crown',
      panelPrefix: 'ql-dome',
      tierModel: dome,
      level: m.zCrownPlate,
      apothem: m.domeMortiseApothem,
      tenonLen: m.domeTenonLen,
    },
  ];
  for (const j of tenonJoints) {
    if (!partById.has(j.plateId)) continue;
    const type = jointTypeFor(j.tierModel);
    for (let k = 0; k < n; k++) {
      const az = (TAU * k) / n;
      const out = sideOutward(k, n);
      registerJoint({
        id: `ql-joint-${j.plateId.replace(/^ql-/, '')}-mortise-${k + 1}`,
        type,
        maleId: `${j.panelPrefix}-${k + 1}`,
        femaleId: j.plateId,
        maleAngle: 0,
        femaleAngle: az,
        worldMatingPoint: [out[0] * j.apothem, j.level, out[2] * j.apothem],
        nominalWidth: tabWidth,
        maleDepth: j.tenonLen,
        femaleDepth: t,
      });
    }
  }

  // (c) Top cap central prong slots ↔ the horseshoe ring's two legs. The ring
  //     stands in the world XY plane at z = 0 and its legs pass through the
  //     cap's through-slots; the seam is the cap mid-plane at each slot centre.
  if (includeCap && includeRing && partById.has('ql-cap') && partById.has('ql-ring')) {
    const halfSpan = (m.ringInnerR + m.ringOuterR) / 2;
    for (const s of [-1, 1] as const) {
      registerJoint({
        id: `ql-joint-cap-prong-${s < 0 ? 'a' : 'b'}`,
        type: 'finger',
        maleId: 'ql-ring',
        femaleId: 'ql-cap',
        maleAngle: 0,
        femaleAngle: 0,
        worldMatingPoint: [s * halfSpan, m.zCap, 0],
        nominalWidth: m.ringStrap,
        maleDepth: t,
        femaleDepth: t,
      });
    }
  }

  attachJointRecords(parts, records);
  return parts;
}

// ─────────────────────────────────────────────────────────────────────────────
//  Metrics (read back from the generated parts — can never drift)
// ─────────────────────────────────────────────────────────────────────────────

export interface QuadLanternMetrics {
  partCount: number;
  sideCount: number;
  thickness: number;
  tabWidth: number;
  skirtAngleDeg: number;
  bodyAngleDeg: number;
  domeAngleDeg: number;
  skirtSlantLength: number;
  bodySlantLength: number;
  domeSlantLength: number;
  zBase: number;
  zWaistPlate: number;
  zCrownPlate: number;
  zCap: number;
  zDomeTop: number;
  totalAssembledHeight: number;
  plateApothems: [number, number, number];
  capApothem: number;
}

export function quadLanternMetrics(options: QuadLanternOptions): QuadLanternMetrics {
  const parts = quadLanternGenerator(options);
  const byId = (id: string) => {
    const p = parts.find((q) => q.id === id);
    if (!p) throw new Error(`QuadLantern: missing part ${id}`);
    return p;
  };
  const transformOf = (id: string) => {
    const tr = byId(id).assemblyTransform;
    if (!tr) throw new Error(`QuadLantern: ${id} has no assembly transform`);
    return tr;
  };
  const angleOf = (id: string) => {
    const n = transformOf(id).normal ?? [0, 1, 0];
    return (Math.asin(clamp(Math.abs(n[1]), 0, 1)) * 180) / Math.PI;
  };
  const model = solveQuadLantern(options);
  const zBase = transformOf('ql-plate-bottom').position[1];
  const zWaistPlate = transformOf('ql-plate-waist').position[1];
  const zCrownPlate = transformOf('ql-plate-crown').position[1];
  const capId = 'ql-cap';
  const hasCap = parts.some((p) => p.id === capId);
  const zCap = hasCap ? transformOf(capId).position[1] : model.H;
  return {
    partCount: parts.length,
    sideCount: model.n,
    thickness: model.t,
    tabWidth: model.tabWidth,
    skirtAngleDeg: angleOf('ql-skirt-1'),
    bodyAngleDeg: angleOf('ql-body-1'),
    domeAngleDeg: angleOf('ql-dome-1'),
    skirtSlantLength: model.skirt.slant,
    bodySlantLength: model.body.slant,
    domeSlantLength: model.dome.slant,
    zBase,
    zWaistPlate,
    zCrownPlate,
    zCap,
    zDomeTop: model.H,
    totalAssembledHeight: hasCap && options.includeHangingRing !== false ? model.ringTopWorldY : model.H,
    plateApothems: [model.rPlateBottom, model.rPlateWaist, model.rPlateCrown],
    capApothem: model.rCap,
  };
}
