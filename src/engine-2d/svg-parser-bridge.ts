/**
 * SVG-to-Part2D Bridge
 * Parses raw SVG (path, polygon, polyline, rect, circle, ellipse, g, use) -> Part2D[].
 *
 * - Full path command support: M/L/H/V/C/S/Q/T/A/Z (absolute + relative),
 *   with curves/arcs flattened to polylines.
 * - Multiple subpaths per path are split and classified into outer contours
 *   and holes via signed area + point-in-polygon containment.
 * - Boxes.py convention: each top-level <g id="p-N"> is one physical part;
 *   its descendant shapes become that part's contours.
 * - Layer detection from stroke color (Boxes.py ColorMode):
 *   black/blue = cut, green/cyan = score (etching), red = engrave (annotations).
 */

import type { Part2D, Point2D, Contour2D, BoundingBox2D, LaserLayerType } from './types';

let uidCounter = 0;
function uid(prefix: string): string {
  uidCounter += 1;
  return `${prefix}-${uidCounter.toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
}

function signedArea(contour: Point2D[]): number {
  let area = 0;
  for (let i = 0; i < contour.length; i++) {
    const j = (i + 1) % contour.length;
    area += contour[i][0] * contour[j][1] - contour[j][0] * contour[i][1];
  }
  return area / 2;
}

function computeBounds(contours: Point2D[][]): BoundingBox2D {
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const contour of contours) {
    for (const [x, y] of contour) {
      if (x < minX) minX = x; if (y < minY) minY = y;
      if (x > maxX) maxX = x; if (y > maxY) maxY = y;
    }
  }
  if (!isFinite(minX)) { minX = 0; minY = 0; maxX = 0; maxY = 0; }
  return { minX, minY, maxX, maxY, width: maxX - minX, height: maxY - minY };
}

/** Ray-casting point-in-polygon test. */
function pointInPolygon(pt: Point2D, poly: Point2D[]): boolean {
  const [x, y] = pt;
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, yi] = poly[i];
    const [xj, yj] = poly[j];
    if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) {
      inside = !inside;
    }
  }
  return inside;
}

/** Remove consecutive duplicate points. */
function dedupe(pts: Point2D[]): Point2D[] {
  const out: Point2D[] = [];
  for (const p of pts) {
    const last = out[out.length - 1];
    if (!last || Math.abs(last[0] - p[0]) > 1e-9 || Math.abs(last[1] - p[1]) > 1e-9) {
      out.push(p);
    }
  }
  return out;
}

// ─── Path parsing ────────────────────────────────────────────────────────────

const NUM_RE = /-?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?/g;

/** Flatten a cubic Bézier into polyline points (excluding start point). */
function flattenCubic(p0: Point2D, p1: Point2D, p2: Point2D, p3: Point2D, steps = 8): Point2D[] {
  const pts: Point2D[] = [];
  for (let s = 1; s <= steps; s++) {
    const t = s / steps;
    const mt = 1 - t;
    pts.push([
      mt * mt * mt * p0[0] + 3 * mt * mt * t * p1[0] + 3 * mt * t * t * p2[0] + t * t * t * p3[0],
      mt * mt * mt * p0[1] + 3 * mt * mt * t * p1[1] + 3 * mt * t * t * p2[1] + t * t * t * p3[1],
    ]);
  }
  return pts;
}

/** Flatten a quadratic Bézier into polyline points (excluding start point). */
function flattenQuad(p0: Point2D, p1: Point2D, p2: Point2D, steps = 6): Point2D[] {
  const pts: Point2D[] = [];
  for (let s = 1; s <= steps; s++) {
    const t = s / steps;
    const mt = 1 - t;
    pts.push([
      mt * mt * p0[0] + 2 * mt * t * p1[0] + t * t * p2[0],
      mt * mt * p0[1] + 2 * mt * t * p1[1] + t * t * p2[1],
    ]);
  }
  return pts;
}

/** Flatten an elliptical arc (SVG endpoint parameterization) into points. */
function flattenArc(
  p0: Point2D, rx: number, ry: number, phiDeg: number,
  largeArc: boolean, sweep: boolean, p1: Point2D, steps = 16
): Point2D[] {
  if (rx === 0 || ry === 0) return [p1];
  rx = Math.abs(rx); ry = Math.abs(ry);
  const phi = (phiDeg * Math.PI) / 180;
  const cosPhi = Math.cos(phi), sinPhi = Math.sin(phi);
  const dx = (p0[0] - p1[0]) / 2, dy = (p0[1] - p1[1]) / 2;
  const x1p = cosPhi * dx + sinPhi * dy;
  const y1p = -sinPhi * dx + cosPhi * dy;
  // Correct out-of-range radii
  const lambda = (x1p * x1p) / (rx * rx) + (y1p * y1p) / (ry * ry);
  if (lambda > 1) { const s = Math.sqrt(lambda); rx *= s; ry *= s; }
  const sign = largeArc === sweep ? -1 : 1;
  const num = rx * rx * ry * ry - rx * rx * y1p * y1p - ry * ry * x1p * x1p;
  const den = rx * rx * y1p * y1p + ry * ry * x1p * x1p;
  const co = sign * Math.sqrt(Math.max(0, num / den));
  const cxp = co * (rx * y1p) / ry;
  const cyp = co * (-ry * x1p) / rx;
  const cx = cosPhi * cxp - sinPhi * cyp + (p0[0] + p1[0]) / 2;
  const cy = sinPhi * cxp + cosPhi * cyp + (p0[1] + p1[1]) / 2;
  const angle = (ux: number, uy: number, vx: number, vy: number) => {
    const dot = ux * vx + uy * vy;
    const len = Math.sqrt((ux * ux + uy * uy) * (vx * vx + vy * vy));
    let a = Math.acos(Math.min(1, Math.max(-1, dot / len)));
    if (ux * vy - uy * vx < 0) a = -a;
    return a;
  };
  const theta1 = angle(1, 0, (x1p - cxp) / rx, (y1p - cyp) / ry);
  let dTheta = angle((x1p - cxp) / rx, (y1p - cyp) / ry, (-x1p - cxp) / rx, (-y1p - cyp) / ry);
  if (!sweep && dTheta > 0) dTheta -= 2 * Math.PI;
  if (sweep && dTheta < 0) dTheta += 2 * Math.PI;
  const n = Math.max(4, Math.min(48, Math.ceil((Math.abs(dTheta) / (Math.PI * 2)) * steps * 2)));
  const pts: Point2D[] = [];
  for (let s = 1; s <= n; s++) {
    const th = theta1 + (dTheta * s) / n;
    const ex = rx * Math.cos(th), ey = ry * Math.sin(th);
    pts.push([cosPhi * ex - sinPhi * ey + cx, sinPhi * ex + cosPhi * ey + cy]);
  }
  return pts;
}

/**
 * Parse a path `d` attribute into closed subpath contours.
 * Each M/m starts a new subpath; Z/z closes it.
 */
function pathToSubpaths(d: string): Point2D[][] {
  const normalized = d.replace(/([MmLlHhVvCcSsQqTtAaZz])/g, '|$1').trim();
  const commands = normalized.split('|').filter(Boolean);
  const subpaths: Point2D[][] = [];
  let contour: Point2D[] = [];
  let curX = 0, curY = 0, startX = 0, startY = 0;
  let lastCmd = '';
  let lastCtrl: Point2D | null = null; // last cubic/quad control point (absolute)

  const flush = () => {
    const cleaned = dedupe(contour);
    if (cleaned.length >= 3) subpaths.push(cleaned);
    contour = [];
  };

  for (const cmd of commands) {
    const type = cmd[0];
    const nums = (cmd.slice(1).match(NUM_RE) || []).map(Number);
    const rel = type === type.toLowerCase();
    const T = type.toUpperCase();
    const ox = rel ? curX : 0;
    const oy = rel ? curY : 0;

    switch (T) {
      case 'M': {
        flush();
        curX = nums[0] + ox; curY = nums[1] + oy;
        startX = curX; startY = curY;
        contour.push([curX, curY]);
        // Subsequent coordinate pairs after M are implicit linetos
        for (let i = 2; i + 1 < nums.length; i += 2) {
          curX = nums[i] + (rel ? curX : 0);
          curY = nums[i + 1] + (rel ? curY : 0);
          contour.push([curX, curY]);
        }
        lastCtrl = null;
        break;
      }
      case 'L': {
        for (let i = 0; i + 1 < nums.length; i += 2) {
          curX = nums[i] + (rel ? curX : 0);
          curY = nums[i + 1] + (rel ? curY : 0);
          contour.push([curX, curY]);
        }
        lastCtrl = null;
        break;
      }
      case 'H': {
        for (const n of nums) { curX = n + (rel ? curX : 0); contour.push([curX, curY]); }
        lastCtrl = null;
        break;
      }
      case 'V': {
        for (const n of nums) { curY = n + (rel ? curY : 0); contour.push([curX, curY]); }
        lastCtrl = null;
        break;
      }
      case 'C': {
        for (let i = 0; i + 5 < nums.length; i += 6) {
          const c1: Point2D = [nums[i] + ox, nums[i + 1] + oy];
          const c2: Point2D = [nums[i + 2] + ox, nums[i + 3] + oy];
          const end: Point2D = [nums[i + 4] + ox, nums[i + 5] + oy];
          contour.push(...flattenCubic([curX, curY], c1, c2, end));
          lastCtrl = c2;
          curX = end[0]; curY = end[1];
        }
        break;
      }
      case 'S': {
        for (let i = 0; i + 3 < nums.length; i += 4) {
          const c1: Point2D = (lastCmd === 'C' || lastCmd === 'S') && lastCtrl
            ? [2 * curX - lastCtrl[0], 2 * curY - lastCtrl[1]]
            : [curX, curY];
          const c2: Point2D = [nums[i] + ox, nums[i + 1] + oy];
          const end: Point2D = [nums[i + 2] + ox, nums[i + 3] + oy];
          contour.push(...flattenCubic([curX, curY], c1, c2, end));
          lastCtrl = c2;
          curX = end[0]; curY = end[1];
        }
        break;
      }
      case 'Q': {
        for (let i = 0; i + 3 < nums.length; i += 4) {
          const c1: Point2D = [nums[i] + ox, nums[i + 1] + oy];
          const end: Point2D = [nums[i + 2] + ox, nums[i + 3] + oy];
          contour.push(...flattenQuad([curX, curY], c1, end));
          lastCtrl = c1;
          curX = end[0]; curY = end[1];
        }
        break;
      }
      case 'T': {
        for (let i = 0; i + 1 < nums.length; i += 2) {
          const c1: Point2D = (lastCmd === 'Q' || lastCmd === 'T') && lastCtrl
            ? [2 * curX - lastCtrl[0], 2 * curY - lastCtrl[1]]
            : [curX, curY];
          const end: Point2D = [nums[i] + ox, nums[i + 1] + oy];
          contour.push(...flattenQuad([curX, curY], c1, end));
          lastCtrl = c1;
          curX = end[0]; curY = end[1];
        }
        break;
      }
      case 'A': {
        for (let i = 0; i + 6 < nums.length; i += 7) {
          const end: Point2D = [nums[i + 5] + ox, nums[i + 6] + oy];
          contour.push(...flattenArc(
            [curX, curY], nums[i], nums[i + 1], nums[i + 2],
            nums[i + 3] !== 0, nums[i + 4] !== 0, end
          ));
          curX = end[0]; curY = end[1];
        }
        lastCtrl = null;
        break;
      }
      case 'Z': {
        if (contour.length > 0 && (curX !== startX || curY !== startY)) {
          contour.push([startX, startY]);
        }
        curX = startX; curY = startY;
        flush();
        lastCtrl = null;
        break;
      }
    }
    lastCmd = T;
  }
  flush();
  return subpaths;
}

// ─── Contour grouping (outers + holes) ───────────────────────────────────────

interface RawContour {
  points: Point2D[];
  area: number;
  layer: LaserLayerType;
}

/**
 * Group closed contours into parts: largest-area contour is an outer;
 * contours contained inside an outer become its holes. Uncontained
 * contours start new parts.
 */
function groupContours(raw: RawContour[], name: string, thickness: number): Part2D[] {
  const valid = raw.filter((c) => c.points.length >= 3 && Math.abs(c.area) > 1e-6);
  if (valid.length === 0) return [];
  // Largest absolute area first
  valid.sort((a, b) => Math.abs(b.area) - Math.abs(a.area));

  const parts: { outers: RawContour[]; holes: RawContour[] }[] = [];
  for (const c of valid) {
    let placed = false;
    for (const part of parts) {
      const outer = part.outers[0];
      if (pointInPolygon(c.points[0], outer.points)) {
        part.holes.push(c);
        placed = true;
        break;
      }
    }
    if (!placed) parts.push({ outers: [c], holes: [] });
  }

  return parts.map((part, idx) => {
    const all = [...part.outers, ...part.holes];
    const contours: Contour2D[] = all.map((c) => ({
      id: uid('svg-c'),
      points: c.points,
      isHole: part.holes.includes(c),
      closed: true,
      layer: c.layer,
    }));
    const suffix = parts.length > 1 ? ` ${idx + 1}` : '';
    return {
      id: uid('svg-part'),
      name: `${name}${suffix}`,
      materialThickness: thickness,
      contours,
      bounds: computeBounds(all.map((c) => c.points)),
    };
  });
}

// ─── Shape extraction ────────────────────────────────────────────────────────

/** Detect laser layer from stroke color (Boxes.py ColorMode + generic hex). */
function layerFromStroke(el: Element, fallback: LaserLayerType): LaserLayerType {
  const stroke = (el.getAttribute('stroke') || '').toLowerCase().replace(/\s+/g, '');
  if (!stroke || stroke === 'none') return fallback;
  // rgb(r,g,b) form
  const m = stroke.match(/rgb\((\d+),(\d+),(\d+)\)/);
  if (m) {
    const r = +m[1], g = +m[2], b = +m[3];
    if (r === 0 && g === 0 && b === 0) return 'cut';        // OUTER_CUT
    if (r === 0 && g === 0 && b === 255) return 'cut';      // INNER_CUT (holes)
    if (r === 0 && g === 255 && (b === 0 || b === 255)) return 'score'; // ETCHING / ETCHING_DEEP
    if (r === 255 && g === 0 && b === 0) return 'engrave';  // ANNOTATIONS
    return fallback;
  }
  // hex form
  if (stroke.startsWith('#')) {
    if (stroke === '#000' || stroke === '#000000' || stroke === '#00f' || stroke === '#0000ff') return 'cut';
    if (stroke === '#0f0' || stroke === '#00ff00' || stroke === '#0ff' || stroke === '#00ffff') return 'score';
    if (stroke === '#f00' || stroke === '#ff0000') return 'engrave';
  }
  return fallback;
}

function polygonPoints(pts: number[]): Point2D[] {
  const contour: Point2D[] = [];
  for (let i = 0; i + 1 < pts.length; i += 2) contour.push([pts[i], pts[i + 1]]);
  return dedupe(contour);
}

function circlePoints(cx: number, cy: number, rx: number, ry: number): Point2D[] {
  const pts: Point2D[] = [];
  for (let a = 0; a <= 64; a++) {
    const ang = (a / 64) * Math.PI * 2;
    pts.push([cx + rx * Math.cos(ang), cy + ry * Math.sin(ang)]);
  }
  return pts;
}

/** Collect raw closed contours from an element (recursing into <g>). */
function collectContours(el: Element, layer: LaserLayerType, out: RawContour[]): void {
  const tag = el.tagName.toLowerCase();
  const myLayer = layerFromStroke(el, layer);
  switch (tag) {
    case 'path': {
      const d = el.getAttribute('d') || '';
      for (const sub of pathToSubpaths(d)) {
        out.push({ points: sub, area: signedArea(sub), layer: myLayer });
      }
      break;
    }
    case 'polygon':
    case 'polyline': {
      const pts = (el.getAttribute('points') || '').trim().split(/[\s,]+/).map(Number);
      const contour = polygonPoints(pts);
      if (contour.length >= 3) out.push({ points: contour, area: signedArea(contour), layer: myLayer });
      break;
    }
    case 'rect': {
      const x = Number(el.getAttribute('x') || '0');
      const y = Number(el.getAttribute('y') || '0');
      const w = Number(el.getAttribute('width') || '0');
      const h = Number(el.getAttribute('height') || '0');
      if (w >= 0.1 && h >= 0.1) {
        const contour: Point2D[] = [[x, y], [x + w, y], [x + w, y + h], [x, y + h]];
        out.push({ points: contour, area: signedArea(contour), layer: myLayer });
      }
      break;
    }
    case 'circle': {
      const cx = Number(el.getAttribute('cx') || '0');
      const cy = Number(el.getAttribute('cy') || '0');
      const r = Number(el.getAttribute('r') || '0');
      if (r >= 0.1) {
        const pts = circlePoints(cx, cy, r, r);
        out.push({ points: pts, area: signedArea(pts), layer: myLayer });
      }
      break;
    }
    case 'ellipse': {
      const cx = Number(el.getAttribute('cx') || '0');
      const cy = Number(el.getAttribute('cy') || '0');
      const rx = Number(el.getAttribute('rx') || '0');
      const ry = Number(el.getAttribute('ry') || '0');
      if (rx >= 0.1 && ry >= 0.1) {
        const pts = circlePoints(cx, cy, rx, ry);
        out.push({ points: pts, area: signedArea(pts), layer: myLayer });
      }
      break;
    }
    case 'g':
    case 'svg': {
      for (const child of Array.from(el.children)) {
        collectContours(child, myLayer, out);
      }
      break;
    }
    case 'use': {
      const href = el.getAttribute('href') || el.getAttribute('xlink:href') || '';
      const targetId = href.replace('#', '');
      const svgEl = el.closest('svg');
      if (svgEl && targetId) {
        const targetEl = svgEl.querySelector(`#${CSS.escape(targetId)}`);
        if (targetEl) collectContours(targetEl, myLayer, out);
      }
      break;
    }
    default:
      break;
  }
}

/**
 * Parse an SVG string or SVG element into Part2D[].
 *
 * Boxes.py emits one <g id="p-N"> per physical part — those groups are
 * kept intact (outer contour + inner-cut holes). For generic SVG without
 * part groups, each top-level shape becomes its own part.
 */
export function parseSvgToParts(svgInput: string | SVGSVGElement, thickness: number, name: string): Part2D[] {
  let svgEl: SVGSVGElement | null = null;

  if (typeof svgInput === 'string') {
    const parser = new DOMParser();
    const svgDoc = parser.parseFromString(svgInput, 'image/svg+xml');
    svgEl = svgDoc.querySelector('svg');
  } else {
    svgEl = svgInput;
  }

  if (!svgEl) return [];

  const parts: Part2D[] = [];

  // Boxes.py part groups: <g id="p-0">, <g id="p-1">, ...
  const partGroups = Array.from(svgEl.querySelectorAll('g[id]')).filter((g) =>
    /^p-?\d+/i.test(g.getAttribute('id') || '')
  );

  if (partGroups.length > 0) {
    partGroups.forEach((g, idx) => {
      const raw: RawContour[] = [];
      collectContours(g, 'cut', raw);
      const grouped = groupContours(raw, `${name} ${idx + 1}`, thickness);
      parts.push(...grouped);
    });
    if (parts.length > 0) return parts;
  }

  // Generic fallback: process top-level shapes individually
  for (const child of Array.from(svgEl.children)) {
    const tag = child.tagName.toLowerCase();
    if (tag === 'g') {
      const raw: RawContour[] = [];
      collectContours(child, 'cut', raw);
      parts.push(...groupContours(raw, name, thickness));
    } else if (['path', 'polygon', 'polyline', 'rect', 'circle', 'ellipse', 'use'].includes(tag)) {
      const raw: RawContour[] = [];
      collectContours(child, 'cut', raw);
      parts.push(...groupContours(raw, name, thickness));
    }
  }
  return parts;
}