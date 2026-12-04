/**
 * Multi-SVG Decoration Importer — native, dependency-free SVG → Contour[] core.
 *
 * This module is the ONE importer used by the Ramadan Crescent decoration
 * studio. It supports the complete practical SVG geometry surface:
 *
 *   • path data: M / L / H / V / C / S / Q / T / A / Z (absolute + relative)
 *   • primitives: rect (incl. rx/ry), circle, ellipse, polygon, polyline
 *   • nested `<g transform="…">` and per-element transforms
 *     (matrix / translate / scale / rotate / skewX / skewY)
 *
 * Every emitted loop is a closed, finite contour in an upright (+Y up) frame,
 * centred on the artwork's own bounding box so the generator can fit it into a
 * host panel with an explicit keep-out. Raster files (and SVGs the native
 * parser cannot use) fall back to the existing `shape-tracer.ts` pipeline,
 * which already returns upright, normalised contours.
 *
 * Pure geometry: no DOM is required for text parsing, so the CLI verifier and
 * the browser share the exact same code path.
 */

import type { Point2D } from './types';
import { traceFileToContours } from './shape-tracer';

/* ────────────────────────────────────────────────────────────────────────── */
/*  Public types                                                             */
/* ────────────────────────────────────────────────────────────────────────── */

export type DecorSourceKind = 'svg' | 'raster';

export interface SvgParseOptions {
  /** Samples per cubic/quadratic curve segment (default 18). */
  curveSegments?: number;
  /** Samples per full circle (default 64). */
  circleSegments?: number;
  /** Flip the SVG Y axis so the artwork is upright in +Y (default true). */
  uprightY?: boolean;
  /** Centre the resulting contour set on (0, 0) (default true). */
  centre?: boolean;
  /** Reject loops whose bounding box is smaller than this (default 0.25). */
  minExtent?: number;
}

export interface ParsedDecor {
  contours: Point2D[][];
  source: DecorSourceKind;
  /** Width / height of the normalised artwork in source units. */
  width: number;
  height: number;
  /** The source asked for a raster trace (always true for images). */
  traced?: boolean;
}

export interface FitDecorOptions {
  /** Target centre in the host's local frame. */
  cx: number;
  cy: number;
  /** Hard maximum extents after fitting (keep-out already applied). */
  maxW: number;
  maxH: number;
  /** Uniform artwork scale multiplier (0.05 .. 4, default 1). */
  scale?: number;
  /** Rotation about the artwork centre in degrees. */
  rotationDeg?: number;
  /** Translation after fitting, millimetres. */
  offsetX?: number;
  offsetY?: number;
  /** Mirror around the artwork centre. */
  mirrorX?: boolean;
  mirrorY?: boolean;
}

export type Mat = readonly [number, number, number, number, number, number];

const IDENTITY: Mat = [1, 0, 0, 1, 0, 0];

/* ────────────────────────────────────────────────────────────────────────── */
/*  Matrix helpers                                                           */
/* ────────────────────────────────────────────────────────────────────────── */

function matMul(a: Mat, b: Mat): Mat {
  // a · b  (apply b first, then a)
  return [
    a[0] * b[0] + a[2] * b[1],
    a[1] * b[0] + a[3] * b[1],
    a[0] * b[2] + a[2] * b[3],
    a[1] * b[2] + a[3] * b[3],
    a[0] * b[4] + a[2] * b[5] + a[4],
    a[1] * b[4] + a[3] * b[5] + a[5],
  ];
}

function applyMat(m: Mat, p: Point2D): Point2D {
  return [m[0] * p[0] + m[2] * p[1] + m[4], m[1] * p[0] + m[3] * p[1] + m[5]];
}

function parseTransformList(value: string | undefined): Mat {
  if (!value) return IDENTITY;
  let m: Mat = IDENTITY;
  const re = /([a-zA-Z]+)\s*\(([^)]*)\)/g;
  let match: RegExpExecArray | null;
  while ((match = re.exec(value)) !== null) {
    const name = match[1].toLowerCase();
    const nums = match[2]
      .split(/[\s,]+/)
      .map((v) => Number(v))
      .filter((v) => Number.isFinite(v));
    let t: Mat = IDENTITY;
    if (name === 'matrix' && nums.length >= 6) {
      t = [nums[0], nums[1], nums[2], nums[3], nums[4], nums[5]];
    } else if (name === 'translate' && nums.length >= 1) {
      t = [1, 0, 0, 1, nums[0], nums.length > 1 ? nums[1] : 0];
    } else if (name === 'scale' && nums.length >= 1) {
      const sx = nums[0];
      const sy = nums.length > 1 ? nums[1] : nums[0];
      t = [sx, 0, 0, sy, 0, 0];
    } else if (name === 'rotate' && nums.length >= 1) {
      const a = (nums[0] * Math.PI) / 180;
      const c = Math.cos(a);
      const s = Math.sin(a);
      const r: Mat = [c, s, -s, c, 0, 0];
      if (nums.length >= 3) {
        const toOrigin: Mat = [1, 0, 0, 1, -nums[1], -nums[2]];
        const back: Mat = [1, 0, 0, 1, nums[1], nums[2]];
        t = matMul(back, matMul(r, toOrigin));
      } else {
        t = r;
      }
    } else if (name === 'skewx' && nums.length >= 1) {
      t = [1, 0, Math.tan((nums[0] * Math.PI) / 180), 1, 0, 0];
    } else if (name === 'skewy' && nums.length >= 1) {
      t = [1, Math.tan((nums[0] * Math.PI) / 180), 0, 1, 0, 0];
    }
    m = matMul(m, t);
  }
  return m;
}

/* ────────────────────────────────────────────────────────────────────────── */
/*  Sampling helpers                                                         */
/* ────────────────────────────────────────────────────────────────────────── */

function cubic(p0: Point2D, p1: Point2D, p2: Point2D, p3: Point2D, n: number): Point2D[] {
  const out: Point2D[] = [];
  for (let i = 1; i <= n; i++) {
    const t = i / n;
    const mt = 1 - t;
    const a = mt * mt * mt;
    const b = 3 * mt * mt * t;
    const c = 3 * mt * t * t;
    const d = t * t * t;
    out.push([
      a * p0[0] + b * p1[0] + c * p2[0] + d * p3[0],
      a * p0[1] + b * p1[1] + c * p2[1] + d * p3[1],
    ]);
  }
  return out;
}

function quadratic(p0: Point2D, p1: Point2D, p2: Point2D, n: number): Point2D[] {
  const out: Point2D[] = [];
  for (let i = 1; i <= n; i++) {
    const t = i / n;
    const mt = 1 - t;
    out.push([
      mt * mt * p0[0] + 2 * mt * t * p1[0] + t * t * p2[0],
      mt * mt * p0[1] + 2 * mt * t * p1[1] + t * t * p2[1],
    ]);
  }
  return out;
}

/** SVG endpoint-parameterised arc → centre parameterisation. */
function arcPointsSvg(
  x1: number,
  y1: number,
  rx: number,
  ry: number,
  phiDeg: number,
  largeArc: boolean,
  sweep: boolean,
  x2: number,
  y2: number,
  segments: number
): Point2D[] {
  if (rx === 0 || ry === 0 || (Math.abs(x1 - x2) < 1e-12 && Math.abs(y1 - y2) < 1e-12)) {
    return [[x2, y2]];
  }
  const phi = (phiDeg * Math.PI) / 180;
  const cosPhi = Math.cos(phi);
  const sinPhi = Math.sin(phi);
  const dx = (x1 - x2) / 2;
  const dy = (y1 - y2) / 2;
  const x1p = cosPhi * dx + sinPhi * dy;
  const y1p = -sinPhi * dx + cosPhi * dy;
  let rxs = Math.abs(rx);
  let rys = Math.abs(ry);
  const lambda = (x1p * x1p) / (rxs * rxs) + (y1p * y1p) / (rys * rys);
  if (lambda > 1) {
    const s = Math.sqrt(lambda);
    rxs *= s;
    rys *= s;
  }
  const sign = largeArc === sweep ? -1 : 1;
  const num = rxs * rxs * rys * rys - rxs * rxs * y1p * y1p - rys * rys * x1p * x1p;
  const den = rxs * rxs * y1p * y1p + rys * rys * x1p * x1p;
  const coef = sign * Math.sqrt(Math.max(0, num / Math.max(den, 1e-18)));
  const cxp = (coef * (rxs * y1p)) / rys;
  const cyp = (coef * -(rys * x1p)) / rxs;
  const cx = cosPhi * cxp - sinPhi * cyp + (x1 + x2) / 2;
  const cy = sinPhi * cxp + cosPhi * cyp + (y1 + y2) / 2;
  const angle = (ux: number, uy: number, vx: number, vy: number) => {
    const dot = ux * vx + uy * vy;
    const len = Math.hypot(ux, uy) * Math.hypot(vx, vy);
    let a = Math.acos(Math.max(-1, Math.min(1, dot / Math.max(len, 1e-18))));
    if (ux * vy - uy * vx < 0) a = -a;
    return a;
  };
  const theta1 = angle(1, 0, (x1p - cxp) / rxs, (y1p - cyp) / rys);
  let dTheta = angle(
    (x1p - cxp) / rxs,
    (y1p - cyp) / rys,
    (-x1p - cxp) / rxs,
    (-y1p - cyp) / rys
  );
  if (!sweep && dTheta > 0) dTheta -= Math.PI * 2;
  if (sweep && dTheta < 0) dTheta += Math.PI * 2;
  const n = Math.max(4, Math.ceil((Math.abs(dTheta) / (Math.PI * 2)) * segments));
  const out: Point2D[] = [];
  for (let i = 1; i <= n; i++) {
    const th = theta1 + (dTheta * i) / n;
    const ex = rxs * Math.cos(th);
    const ey = rys * Math.sin(th);
    out.push([cosPhi * ex - sinPhi * ey + cx, sinPhi * ex + cosPhi * ey + cy]);
  }
  return out;
}

/* ────────────────────────────────────────────────────────────────────────── */
/*  Path data parser                                                         */
/* ────────────────────────────────────────────────────────────────────────── */

const NUM_RE = /[+-]?(?:\d*\.\d+|\d+\.?)(?:[eE][+-]?\d+)?/g;

function numbersIn(chunk: string): number[] {
  const out: number[] = [];
  let m: RegExpExecArray | null;
  NUM_RE.lastIndex = 0;
  while ((m = NUM_RE.exec(chunk)) !== null) out.push(Number(m[0]));
  return out;
}

/**
 * Parse an SVG `d` attribute into closed loops. Open sub-paths with three or
 * more distinct points are closed implicitly (decorative cut/engrave artwork
 * must always be a region, never a stray line).
 */
export function parseSvgPathData(d: string, options: SvgParseOptions = {}): Point2D[][] {
  const curveN = Math.max(4, Math.round(options.curveSegments ?? 18));
  const arcSegments = Math.max(16, Math.round(options.circleSegments ?? 64));
  const loops: Point2D[][] = [];
  let current: Point2D[] = [];
  let x = 0;
  let y = 0;
  let startX = 0;
  let startY = 0;
  let prevCtrl: Point2D | null = null;
  let prevQCtrl: Point2D | null = null;
  let cmd: string = '';
  let i = 0;

  const push = () => {
    if (current.length >= 3) loops.push(current);
    current = [];
  };
  const close = () => {
    if (current.length >= 3) {
      const first = current[0];
      const last = current[current.length - 1];
      if (Math.hypot(first[0] - last[0], first[1] - last[1]) > 1e-9) current.push([first[0], first[1]]);
      push();
    } else {
      current = [];
    }
    x = startX;
    y = startY;
    prevCtrl = null;
    prevQCtrl = null;
  };

  // Split into (command letter, numeric payload) segments.
  const segments: { cmd: string; args: number[] }[] = [];
  const re = /([MmZzLlHhVvCcSsQqTtAa])/g;
  let match: RegExpExecArray | null;
  const letters: { idx: number; cmd: string }[] = [];
  while ((match = re.exec(d)) !== null) letters.push({ idx: match.index, cmd: match[1] });
  for (let k = 0; k < letters.length; k++) {
    const from = letters[k].idx + 1;
    const to = k + 1 < letters.length ? letters[k + 1].idx : d.length;
    segments.push({ cmd: letters[k].cmd, args: numbersIn(d.slice(from, to)) });
  }

  for (const seg of segments) {
    cmd = seg.cmd;
    const rel = cmd === cmd.toLowerCase();
    const upper = cmd.toUpperCase();
    let a = seg.args;
    let ai = 0;
    const has = (n: number) => ai + n <= a.length;
    const next = () => a[ai++];

    if (upper === 'Z') {
      close();
      continue;
    }

    // Repeated parameters after one command letter are allowed.
    do {
      if (upper === 'M') {
        if (!has(2)) break;
        const nx = next();
        const ny = next();
        x = rel ? x + nx : nx;
        y = rel ? y + ny : ny;
        startX = x;
        startY = y;
        if (current.length >= 3) push();
        current = [[x, y]];
        // Subsequent pairs are implicit L.
        if (has(2)) {
          while (has(2)) {
            const lx = next();
            const ly = next();
            x = rel ? x + lx : lx;
            y = rel ? y + ly : ly;
            current.push([x, y]);
          }
        }
        prevCtrl = null;
        prevQCtrl = null;
      } else if (upper === 'L') {
        if (!has(2)) break;
        while (has(2)) {
          const nx = next();
          const ny = next();
          x = rel ? x + nx : nx;
          y = rel ? y + ny : ny;
          current.push([x, y]);
          prevCtrl = null;
          prevQCtrl = null;
        }
      } else if (upper === 'H') {
        if (!has(1)) break;
        while (has(1)) {
          const nx = next();
          x = rel ? x + nx : nx;
          current.push([x, y]);
          prevCtrl = null;
          prevQCtrl = null;
        }
      } else if (upper === 'V') {
        if (!has(1)) break;
        while (has(1)) {
          const ny = next();
          y = rel ? y + ny : ny;
          current.push([x, y]);
          prevCtrl = null;
          prevQCtrl = null;
        }
      } else if (upper === 'C') {
        if (!has(6)) break;
        while (has(6)) {
          const c1x = rel ? x + next() : next();
          const c1y = rel ? y + next() : next();
          const c2x = rel ? x + next() : next();
          const c2y = rel ? y + next() : next();
          const ex = rel ? x + next() : next();
          const ey = rel ? y + next() : next();
          current.push(...cubic([x, y], [c1x, c1y], [c2x, c2y], [ex, ey], curveN));
          prevCtrl = [c2x, c2y];
          prevQCtrl = null;
          x = ex;
          y = ey;
        }
      } else if (upper === 'S') {
        if (!has(4)) break;
        while (has(4)) {
          const c2x = rel ? x + next() : next();
          const c2y = rel ? y + next() : next();
          const ex = rel ? x + next() : next();
          const ey = rel ? y + next() : next();
          const c1x = prevCtrl ? 2 * x - prevCtrl[0] : x;
          const c1y = prevCtrl ? 2 * y - prevCtrl[1] : y;
          current.push(...cubic([x, y], [c1x, c1y], [c2x, c2y], [ex, ey], curveN));
          prevCtrl = [c2x, c2y];
          prevQCtrl = null;
          x = ex;
          y = ey;
        }
      } else if (upper === 'Q') {
        if (!has(4)) break;
        while (has(4)) {
          const c1x = rel ? x + next() : next();
          const c1y = rel ? y + next() : next();
          const ex = rel ? x + next() : next();
          const ey = rel ? y + next() : next();
          current.push(...quadratic([x, y], [c1x, c1y], [ex, ey], curveN));
          prevQCtrl = [c1x, c1y];
          prevCtrl = null;
          x = ex;
          y = ey;
        }
      } else if (upper === 'T') {
        if (!has(2)) break;
        while (has(2)) {
          const ex = rel ? x + next() : next();
          const ey = rel ? y + next() : next();
          const c1x: number = prevQCtrl ? 2 * x - prevQCtrl[0] : x;
          const c1y: number = prevQCtrl ? 2 * y - prevQCtrl[1] : y;
          current.push(...quadratic([x, y], [c1x, c1y], [ex, ey], curveN));
          prevQCtrl = [c1x, c1y];
          prevCtrl = null;
          x = ex;
          y = ey;
        }
      } else if (upper === 'A') {
        if (!has(7)) break;
        while (has(7)) {
          const rx = next();
          const ry = next();
          const rot = next();
          const large = next() !== 0;
          const sweep = next() !== 0;
          const ex0 = next();
          const ey0 = next();
          const ex = rel ? x + ex0 : ex0;
          const ey = rel ? y + ey0 : ey0;
          current.push(...arcPointsSvg(x, y, rx, ry, rot, large, sweep, ex, ey, arcSegments));
          prevCtrl = null;
          prevQCtrl = null;
          x = ex;
          y = ey;
        }
      } else {
        break;
      }
      // After the first pass, repeated implicit commands only apply to
      // L/H/V/C/S/Q/T/A; M handled its own pairs.
      if (upper === 'M') break;
    } while (ai < a.length);
    i++;
    void i;
  }

  if (current.length >= 3) {
    // Auto-close a trailing open sub-path.
    const first = current[0];
    const last = current[current.length - 1];
    if (Math.hypot(first[0] - last[0], first[1] - last[1]) > 1e-9) current.push([first[0], first[1]]);
    loops.push(current);
  }
  return loops;
}

/* ────────────────────────────────────────────────────────────────────────── */
/*  Primitive parsers                                                        */
/* ────────────────────────────────────────────────────────────────────────── */

function attr(tag: string, name: string): string | undefined {
  const re = new RegExp(`\\b${name}\\s*=\\s*("([^"]*)"|'([^']*)')`, 'i');
  const m = tag.match(re);
  return m ? (m[2] ?? m[3] ?? '') : undefined;
}

function numAttr(tag: string, name: string, fallback = 0): number {
  const v = attr(tag, name);
  if (v === undefined) return fallback;
  const n = Number.parseFloat(v);
  return Number.isFinite(n) ? n : fallback;
}

function rectLoops(tag: string, segs: number): Point2D[][] {
  const x = numAttr(tag, 'x');
  const y = numAttr(tag, 'y');
  const w = numAttr(tag, 'width');
  const h = numAttr(tag, 'height');
  if (w <= 0 || h <= 0) return [];
  const rxRaw = attr(tag, 'rx');
  const ryRaw = attr(tag, 'ry');
  let rx = rxRaw !== undefined ? numAttr(tag, 'rx') : ryRaw !== undefined ? numAttr(tag, 'ry') : 0;
  let ry = ryRaw !== undefined ? numAttr(tag, 'ry') : rx;
  rx = Math.min(Math.max(0, rx), w / 2);
  ry = Math.min(Math.max(0, ry), h / 2);
  if (rx <= 1e-9 || ry <= 1e-9) {
    return [[[x, y], [x + w, y], [x + w, y + h], [x, y + h]]];
  }
  const pts: Point2D[] = [];
  const arc = (cx: number, cy: number, from: number, to: number) => {
    const n = Math.max(3, Math.ceil((segs * Math.abs(to - from)) / 360));
    for (let i = 0; i <= n; i++) {
      const a = ((from + ((to - from) * i) / n) * Math.PI) / 180;
      pts.push([cx + rx * Math.cos(a), cy + ry * Math.sin(a)]);
    }
  };
  arc(x + w - rx, y + ry, -90, 0);
  arc(x + w - rx, y + h - ry, 0, 90);
  arc(x + rx, y + h - ry, 90, 180);
  arc(x + rx, y + ry, 180, 270);
  return [pts];
}

function ellipseLoop(cx: number, cy: number, rx: number, ry: number, segs: number): Point2D[][] {
  if (rx <= 0 || ry <= 0) return [];
  const n = Math.max(12, Math.ceil(segs));
  const pts: Point2D[] = [];
  for (let i = 0; i < n; i++) {
    const a = (i / n) * Math.PI * 2;
    pts.push([cx + rx * Math.cos(a), cy + ry * Math.sin(a)]);
  }
  return [pts];
}

function pointsList(raw: string | undefined): Point2D[][] {
  if (!raw) return [];
  const nums = numbersIn(raw);
  const pts: Point2D[] = [];
  for (let i = 0; i + 1 < nums.length; i += 2) pts.push([nums[i], nums[i + 1]]);
  return pts.length >= 3 ? [pts] : [];
}

/* ────────────────────────────────────────────────────────────────────────── */
/*  SVG document scanner                                                     */
/* ────────────────────────────────────────────────────────────────────────── */

const SHAPE_TAGS = new Set(['path', 'rect', 'circle', 'ellipse', 'polygon', 'polyline']);
const SKIP_TAGS = new Set(['defs', 'clippath', 'mask', 'symbol', 'pattern', 'marker']);

/**
 * Parse an SVG document/string. Nested groups inherit transforms; shapes inside
 * `<defs>`, `<clipPath>`, `<mask>`, `<symbol>` and `<pattern>` are ignored.
 */
export function parseSvgText(svgText: string, options: SvgParseOptions = {}): Point2D[][] {
  const circleSegments = Math.max(16, Math.round(options.circleSegments ?? 64));
  const loops: Point2D[][] = [];
  const stack: { mat: Mat; skip: boolean }[] = [{ mat: IDENTITY, skip: false }];
  const tagRe = /<\s*(\/?)\s*([a-zA-Z][\w:-]*)([^>]*?)(\/?)\s*>/g;
  let m: RegExpExecArray | null;
  while ((m = tagRe.exec(svgText)) !== null) {
    const closing = m[1] === '/';
    const name = m[2].toLowerCase();
    const full = m[0];
    const selfClosing = m[4] === '/' || /\/\s*>$/.test(full);
    const top = stack[stack.length - 1];
    if (closing) {
      if (stack.length > 1) stack.pop();
      continue;
    }
    const tagTransform = parseTransformList(attr(full, 'transform'));
    const mat = matMul(top.mat, tagTransform);
    if (name === 'g' || name === 'svg' || name === 'a' || name === 'switch') {
      if (!selfClosing) stack.push({ mat, skip: top.skip || SKIP_TAGS.has(name) });
      continue;
    }
    if (SKIP_TAGS.has(name)) {
      if (!selfClosing) stack.push({ mat, skip: true });
      continue;
    }
    if (top.skip || !SHAPE_TAGS.has(name)) continue;

    let local: Point2D[][] = [];
    if (name === 'path') {
      local = parseSvgPathData(attr(full, 'd') ?? '', options);
    } else if (name === 'rect') {
      local = rectLoops(full, circleSegments);
    } else if (name === 'circle') {
      local = ellipseLoop(numAttr(full, 'cx'), numAttr(full, 'cy'), numAttr(full, 'r'), numAttr(full, 'r'), circleSegments);
    } else if (name === 'ellipse') {
      local = ellipseLoop(numAttr(full, 'cx'), numAttr(full, 'cy'), numAttr(full, 'rx'), numAttr(full, 'ry'), circleSegments);
    } else if (name === 'polygon') {
      local = pointsList(attr(full, 'points'));
    } else if (name === 'polyline') {
      local = pointsList(attr(full, 'points'));
    }
    for (const loop of local) {
      const transformed = loop.map((p) => applyMat(mat, p));
      if (transformed.length >= 3) loops.push(transformed);
    }
  }
  return loops;
}

/* ────────────────────────────────────────────────────────────────────────── */
/*  Normalisation / fitting                                                  */
/* ────────────────────────────────────────────────────────────────────────── */

export function contourBounds(contours: Point2D[][]): { minX: number; minY: number; maxX: number; maxY: number; width: number; height: number } {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const loop of contours) {
    for (const p of loop) {
      if (!Number.isFinite(p[0]) || !Number.isFinite(p[1])) continue;
      if (p[0] < minX) minX = p[0];
      if (p[1] < minY) minY = p[1];
      if (p[0] > maxX) maxX = p[0];
      if (p[1] > maxY) maxY = p[1];
    }
  }
  if (!Number.isFinite(minX)) return { minX: 0, minY: 0, maxX: 0, maxY: 0, width: 0, height: 0 };
  return { minX, minY, maxX, maxY, width: maxX - minX, height: maxY - minY };
}

function dedupeLoop(loop: Point2D[]): Point2D[] {
  const out: Point2D[] = [];
  for (const p of loop) {
    if (!Number.isFinite(p[0]) || !Number.isFinite(p[1])) continue;
    const last = out[out.length - 1];
    if (!last || Math.hypot(p[0] - last[0], p[1] - last[1]) > 1e-9) out.push([p[0], p[1]]);
  }
  if (out.length > 2) {
    const first = out[0];
    const last = out[out.length - 1];
    if (Math.hypot(first[0] - last[0], first[1] - last[1]) <= 1e-9) out.pop();
  }
  return out;
}

/** Normalise loops → finite, deduped, upright (+Y), centred at (0,0). */
export function normaliseContours(
  contours: Point2D[][],
  options: SvgParseOptions = {}
): Point2D[][] {
  const upright = options.uprightY !== false;
  const centre = options.centre !== false;
  const minExtent = Math.max(0, options.minExtent ?? 0.25);
  let loops = contours.map(dedupeLoop).filter((l) => l.length >= 3);
  if (loops.length === 0) return [];
  const b0 = contourBounds(loops);
  if (b0.width < minExtent && b0.height < minExtent) return [];
  loops = loops.map((loop) =>
    loop.map(([x, y]) => {
      const ux = x - (b0.minX + b0.maxX) / 2;
      const uy = y - (b0.minY + b0.maxY) / 2;
      return [ux, upright ? -uy : uy] as Point2D;
    })
  );
  const b = contourBounds(loops);
  const ox = centre ? -(b.minX + b.maxX) / 2 : 0;
  const oy = centre ? -(b.minY + b.maxY) / 2 : 0;
  return loops
    .map((loop) => loop.map(([x, y]) => [x + ox, y + oy] as Point2D))
    .filter((loop) => loop.length >= 3);
}

/* ────────────────────────────────────────────────────────────────────────── */
/*  Public parse API                                                         */
/* ────────────────────────────────────────────────────────────────────────── */

/** Native SVG text → upright, normalised contours. */
export function parseSvgContours(svgText: string, options: SvgParseOptions = {}): Point2D[][] {
  return normaliseContours(parseSvgText(svgText, options), options);
}

export function emptyParsedDecor(): ParsedDecor {
  return { contours: [], source: 'svg', width: 0, height: 0 };
}

/**
 * Parse any uploaded decoration file:
 *   • `.svg` / `image/svg+xml` → native parser first, shape tracer fallback.
 *   • any raster image → existing `traceFileToContours` (upright +Y).
 */
export async function parseDecorFile(
  file: File,
  options: SvgParseOptions & { targetWidthMm?: number; threshold?: number; simplification?: number } = {}
): Promise<ParsedDecor> {
  const name = (file.name ?? '').toLowerCase();
  const isSvg = file.type.includes('svg') || name.endsWith('.svg') || name.endsWith('.svgz');
  if (isSvg) {
    try {
      const text = await file.text();
      const contours = parseSvgContours(text, options);
      if (contours.length > 0) {
        const b = contourBounds(contours);
        return { contours, source: 'svg', width: b.width, height: b.height };
      }
    } catch {
      /* fall through to the shared tracer */
    }
  }
  const traced = await traceFileToContours(file, {
    targetWidthMm: options.targetWidthMm ?? 200,
    threshold: options.threshold,
    simplification: options.simplification ?? 0.35,
  });
  const contours = normaliseContours(traced.contours, { ...options, uprightY: true });
  const b = contourBounds(contours);
  return {
    contours,
    source: traced.source === 'svg' ? 'svg' : 'raster',
    width: b.width,
    height: b.height,
    traced: true,
  };
}

/* ────────────────────────────────────────────────────────────────────────── */
/*  Fitting                                                                  */
/* ────────────────────────────────────────────────────────────────────────── */

function rotatePoint(p: Point2D, deg: number): Point2D {
  if (!deg) return [p[0], p[1]];
  const a = (deg * Math.PI) / 180;
  const c = Math.cos(a);
  const s = Math.sin(a);
  return [p[0] * c - p[1] * s, p[0] * s + p[1] * c];
}

/**
 * Fit an artwork contour set into an exact local box:
 *   1. centre the source,
 *   2. mirror / rotate / scale about its centre,
 *   3. uniformly fit inside `maxW × maxH` (never overflow),
 *   4. translate to (cx, cy) + offset.
 */
export function fitDecorContours(contours: Point2D[][], options: FitDecorOptions): Point2D[][] {
  const clean = contours.map(dedupeLoop).filter((l) => l.length >= 3);
  if (clean.length === 0) return [];
  const b0 = contourBounds(clean);
  if (b0.width <= 1e-9 && b0.height <= 1e-9) return [];
  const cx0 = (b0.minX + b0.maxX) / 2;
  const cy0 = (b0.minY + b0.maxY) / 2;
  const userScale = Math.max(0.05, Math.min(4, options.scale ?? 1));
  const mirrorX = options.mirrorX ? -1 : 1;
  const mirrorY = options.mirrorY ? -1 : 1;

  const local = clean.map((loop) =>
    loop.map(([x, y]) => {
      let px = (x - cx0) * mirrorX;
      let py = (y - cy0) * mirrorY;
      const r = rotatePoint([px, py], options.rotationDeg ?? 0);
      px = r[0] * userScale;
      py = r[1] * userScale;
      return [px, py] as Point2D;
    })
  );
  const b = contourBounds(local);
  const fitScale = Math.min(
    1,
    b.width > 1e-9 ? options.maxW / b.width : 1,
    b.height > 1e-9 ? options.maxH / b.height : 1
  );
  const tx = options.cx + (options.offsetX ?? 0);
  const ty = options.cy + (options.offsetY ?? 0);
  return local.map((loop) => loop.map(([x, y]) => [tx + x * fitScale, ty + y * fitScale] as Point2D));
}

/** True when every point of every loop is inside the axis-aligned box. */
export function contoursInsideBox(
  contours: Point2D[][],
  box: { minX: number; minY: number; maxX: number; maxY: number }
): boolean {
  for (const loop of contours) {
    for (const p of loop) {
      if (p[0] < box.minX - 1e-6 || p[0] > box.maxX + 1e-6) return false;
      if (p[1] < box.minY - 1e-6 || p[1] > box.maxY + 1e-6) return false;
    }
  }
  return true;
}

/** Bounds overlap test used by the decoration keep-out auditor. */
export function boundsOverlap(
  a: { minX: number; minY: number; maxX: number; maxY: number },
  b: { minX: number; minY: number; maxX: number; maxY: number },
  pad = 0
): boolean {
  return !(
    a.maxX + pad <= b.minX ||
    b.maxX + pad <= a.minX ||
    a.maxY + pad <= b.minY ||
    b.maxY + pad <= a.minY
  );
}
