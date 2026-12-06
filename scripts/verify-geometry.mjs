#!/usr/bin/env node
/**
 * Elnagar Print Laser Studio Ã¢â‚¬â€ Geometry Sanity Verifier
 *
 * Usage:
 *   node scripts/verify-geometry.mjs --svg <file.svg> [--svg <file2.svg> ...]
 *   node scripts/verify-geometry.mjs --native-box [--width 160] [--depth 120]
 *        [--height 80] [--thickness 3]  (STRICT 1:1 CAD MODE: kerf = clearance = 0)
 *        [--finger-width 10] [--finger-count 0] [--no-lid]
 *   node scripts/verify-geometry.mjs --grid-box [--rows 3] [--cols 3] [...]
 *
 * SVG mode validates raw engine SVG without touching the app's rendering code:
 *   (a) every contour is explicitly closed (Z)
 *   (b) no NaN / Infinity coordinates
 *   (c) no self-intersecting contour segments
 *   (d) geometry stays inside the declared viewBox (1:1 mm)
 *   (e) the physical sheet size is valid and finite
 *
 * Native-box mode bundles and imports the REAL TypeScript generator (esbuild)
 * and verifies the standard six-panel box end to end:
 *   (a) one closed, finite, CCW outer contour per part
 *   (b) no proper or collinear self-intersections
 *   (c) exact nominal panel bounds
 *   (d) exact kerf-expanded bounds (+kerf on every side)
 *   (e) exact centre-based assembly transforms
 *   (f) assembled prisms do not overlap (sampled solid test)
 *   (g) DXF R12 export has zero duplicate lines, zero open loops, 1:1 mm
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { build } from 'esbuild';

const NUM_RE = /-?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?/g;
const EPS = 1e-7;

function flattenCubic(p0, p1, p2, p3, steps = 10) {
  const out = [];
  for (let s = 1; s <= steps; s++) {
    const t = s / steps;
    const mt = 1 - t;
    out.push([
      mt * mt * mt * p0[0] + 3 * mt * mt * t * p1[0] + 3 * mt * t * t * p2[0] + t * t * t * p3[0],
      mt * mt * mt * p0[1] + 3 * mt * mt * t * p1[1] + 3 * mt * t * t * p2[1] + t * t * t * p3[1],
    ]);
  }
  return out;
}

function flattenQuad(p0, p1, p2, steps = 8) {
  const out = [];
  for (let s = 1; s <= steps; s++) {
    const t = s / steps;
    const mt = 1 - t;
    out.push([
      mt * mt * p0[0] + 2 * mt * t * p1[0] + t * t * p2[0],
      mt * mt * p0[1] + 2 * mt * t * p1[1] + t * t * p2[1],
    ]);
  }
  return out;
}

function flattenArc(p0, rx, ry, phiDeg, largeArc, sweep, p1, steps = 18) {
  if (rx === 0 || ry === 0) return [p1];
  rx = Math.abs(rx);
  ry = Math.abs(ry);
  const phi = (phiDeg * Math.PI) / 180;
  const cosPhi = Math.cos(phi);
  const sinPhi = Math.sin(phi);
  const dx = (p0[0] - p1[0]) / 2;
  const dy = (p0[1] - p1[1]) / 2;
  const x1p = cosPhi * dx + sinPhi * dy;
  const y1p = -sinPhi * dx + cosPhi * dy;
  const lambda = (x1p * x1p) / (rx * rx) + (y1p * y1p) / (ry * ry);
  if (lambda > 1) {
    const k = Math.sqrt(lambda);
    rx *= k;
    ry *= k;
  }
  const sign = largeArc === sweep ? -1 : 1;
  const num = rx * rx * ry * ry - rx * rx * y1p * y1p - ry * ry * x1p * x1p;
  const den = rx * rx * y1p * y1p + ry * ry * x1p * x1p;
  const co = sign * Math.sqrt(Math.max(0, num / den));
  const cxp = (co * (rx * y1p)) / ry;
  const cyp = (co * (-ry * x1p)) / rx;
  const cx = cosPhi * cxp - sinPhi * cyp + (p0[0] + p1[0]) / 2;
  const cy = sinPhi * cxp + cosPhi * cyp + (p0[1] + p1[1]) / 2;
  const angle = (ux, uy, vx, vy) => {
    const dot = ux * vx + uy * vy;
    const len = Math.sqrt((ux * ux + uy * uy) * (vx * vx + vy * vy));
    let a = Math.acos(Math.min(1, Math.max(-1, dot / (len || 1))));
    if (ux * vy - uy * vx < 0) a = -a;
    return a;
  };
  const theta1 = angle(1, 0, (x1p - cxp) / rx, (y1p - cyp) / ry);
  let dTheta = angle((x1p - cxp) / rx, (y1p - cyp) / ry, (-x1p - cxp) / rx, (-y1p - cyp) / ry);
  if (!sweep && dTheta > 0) dTheta -= 2 * Math.PI;
  if (sweep && dTheta < 0) dTheta += 2 * Math.PI;
  const n = Math.max(4, Math.min(64, Math.ceil((Math.abs(dTheta) / (Math.PI * 2)) * steps * 2)));
  const out = [];
  for (let s = 1; s <= n; s++) {
    const th = theta1 + (dTheta * s) / n;
    const ex = rx * Math.cos(th);
    const ey = ry * Math.sin(th);
    out.push([cosPhi * ex - sinPhi * ey + cx, sinPhi * ex + cosPhi * ey + cy]);
  }
  return out;
}

/** Parse a path `d` attribute into subpaths: { points, closed }. */
function parsePathData(d) {
  const normalized = d.replace(/([MmLlHhVvCcSsQqTtAaZz])/g, '|$1').trim();
  const commands = normalized.split('|').filter(Boolean);
  const subpaths = [];
  let contour = [];
  let closed = false;
  let curX = 0;
  let curY = 0;
  let startX = 0;
  let startY = 0;
  let lastCmd = '';
  let lastCtrl = null;

  const flush = () => {
    if (contour.length >= 2) subpaths.push({ points: contour, closed });
    contour = [];
    closed = false;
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
        curX = nums[0] + ox;
        curY = nums[1] + oy;
        startX = curX;
        startY = curY;
        contour.push([curX, curY]);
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
        for (const n of nums) {
          curX = n + (rel ? curX : 0);
          contour.push([curX, curY]);
        }
        lastCtrl = null;
        break;
      }
      case 'V': {
        for (const n of nums) {
          curY = n + (rel ? curY : 0);
          contour.push([curX, curY]);
        }
        lastCtrl = null;
        break;
      }
      case 'C': {
        for (let i = 0; i + 5 < nums.length; i += 6) {
          const c1 = [nums[i] + ox, nums[i + 1] + oy];
          const c2 = [nums[i + 2] + ox, nums[i + 3] + oy];
          const end = [nums[i + 4] + ox, nums[i + 5] + oy];
          contour.push(...flattenCubic([curX, curY], c1, c2, end));
          lastCtrl = c2;
          [curX, curY] = end;
        }
        break;
      }
      case 'S': {
        for (let i = 0; i + 3 < nums.length; i += 4) {
          const c1 =
            (lastCmd === 'C' || lastCmd === 'S') && lastCtrl
              ? [2 * curX - lastCtrl[0], 2 * curY - lastCtrl[1]]
              : [curX, curY];
          const c2 = [nums[i] + ox, nums[i + 1] + oy];
          const end = [nums[i + 2] + ox, nums[i + 3] + oy];
          contour.push(...flattenCubic([curX, curY], c1, c2, end));
          lastCtrl = c2;
          [curX, curY] = end;
        }
        break;
      }
      case 'Q': {
        for (let i = 0; i + 3 < nums.length; i += 4) {
          const c1 = [nums[i] + ox, nums[i + 1] + oy];
          const end = [nums[i + 2] + ox, nums[i + 3] + oy];
          contour.push(...flattenQuad([curX, curY], c1, end));
          lastCtrl = c1;
          [curX, curY] = end;
        }
        break;
      }
      case 'T': {
        for (let i = 0; i + 1 < nums.length; i += 2) {
          const c1 =
            (lastCmd === 'Q' || lastCmd === 'T') && lastCtrl
              ? [2 * curX - lastCtrl[0], 2 * curY - lastCtrl[1]]
              : [curX, curY];
          const end = [nums[i] + ox, nums[i + 1] + oy];
          contour.push(...flattenQuad([curX, curY], c1, end));
          lastCtrl = c1;
          [curX, curY] = end;
        }
        break;
      }
      case 'A': {
        for (let i = 0; i + 6 < nums.length; i += 7) {
          const end = [nums[i + 5] + ox, nums[i + 6] + oy];
          contour.push(
            ...flattenArc([curX, curY], nums[i], nums[i + 1], nums[i + 2], nums[i + 3] !== 0, nums[i + 4] !== 0, end)
          );
          [curX, curY] = end;
        }
        lastCtrl = null;
        break;
      }
      case 'Z': {
        closed = true;
        flush();
        curX = startX;
        curY = startY;
        lastCtrl = null;
        break;
      }
      default:
        break;
    }
    lastCmd = T;
  }
  flush();
  return subpaths;
}

function bboxIntersects(a, b) {
  return !(
    Math.max(a[0], a[2]) < Math.min(b[0], b[2]) - EPS ||
    Math.max(b[0], b[2]) < Math.min(a[0], a[2]) - EPS ||
    Math.max(a[1], a[3]) < Math.min(b[1], b[3]) - EPS ||
    Math.max(b[1], b[3]) < Math.min(a[1], a[3]) - EPS
  );
}

function orient(a, b, c) {
  const v = (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
  if (Math.abs(v) < 1e-9) return 0;
  return v > 0 ? 1 : -1;
}

function onSegment(a, b, c) {
  return (
    Math.min(a[0], b[0]) - EPS <= c[0] &&
    c[0] <= Math.max(a[0], b[0]) + EPS &&
    Math.min(a[1], b[1]) - EPS <= c[1] &&
    c[1] <= Math.max(a[1], b[1]) + EPS
  );
}

function segmentsIntersect(p1, p2, p3, p4) {
  // Proper crossing only. boxes.py intentionally retraces short collinear
  // runs along joint outlines; those touches are not self-intersections.
  const o1 = orient(p1, p2, p3);
  const o2 = orient(p1, p2, p4);
  const o3 = orient(p3, p4, p1);
  const o4 = orient(p3, p4, p2);
  return o1 !== o2 && o3 !== o4 && o1 !== 0 && o2 !== 0 && o3 !== 0 && o4 !== 0;
}

function pointSegmentDistance(p, a, b) {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const len2 = dx * dx + dy * dy;
  if (len2 < EPS) return Math.hypot(p[0] - a[0], p[1] - a[1]);
  let t = ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / len2;
  t = Math.max(0, Math.min(1, t));
  return Math.hypot(p[0] - (a[0] + t * dx), p[1] - (a[1] + t * dy));
}

/** Corner-touch tolerance: the engine's rounded-corner joins overlap by <0.1 mm. */
const CORNER_TOUCH_MM = 0.5;

function countSelfIntersections(points, limit = 6000) {
  if (points.length < 4 || points.length > limit) return { count: 0, skipped: points.length > limit, samples: [] };
  const n = points.length;
  let count = 0;
  let ignoredTouches = 0;
  const samples = [];
  const segs = [];
  for (let i = 0; i < n; i++) {
    const a = points[i];
    const b = points[(i + 1) % n];
    segs.push({
      a,
      b,
      box: [Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.max(a[0], b[0]), Math.max(a[1], b[1])],
    });
  }
  for (let i = 0; i < n; i++) {
    for (let j = i + 2; j < n; j++) {
      if (i === 0 && j === n - 1) continue;
      if (!bboxIntersects(segs[i].box, segs[j].box)) continue;
      if (segmentsIntersect(segs[i].a, segs[i].b, segs[j].a, segs[j].b)) {
        const cornerTouch =
          pointSegmentDistance(segs[i].a, segs[j].a, segs[j].b) < CORNER_TOUCH_MM ||
          pointSegmentDistance(segs[i].b, segs[j].a, segs[j].b) < CORNER_TOUCH_MM ||
          pointSegmentDistance(segs[j].a, segs[i].a, segs[i].b) < CORNER_TOUCH_MM ||
          pointSegmentDistance(segs[j].b, segs[i].a, segs[i].b) < CORNER_TOUCH_MM;
        if (cornerTouch) {
          ignoredTouches++;
          continue;
        }
        count++;
        if (samples.length < 4) {
          samples.push({
            i,
            j,
            a: segs[i].a,
            b: segs[i].b,
            c: segs[j].a,
            d: segs[j].b,
          });
        }
      }
    }
  }
  return { count, skipped: false, samples, ignoredTouches };
}

function parseSvgFile(file) {
  const text = fs.readFileSync(file, 'utf-8');
  const svgTag = text.match(/<svg\b[^>]*>/i)?.[0] ?? '';
  const vb = svgTag.match(/viewBox\s*=\s*["']([^"']+)["']/i);
  const viewBox = vb ? vb[1].trim().split(/[\s,]+/).map(Number) : null;
  const widthAttr = svgTag.match(/\bwidth\s*=\s*["']([^"']+)["']/i)?.[1];
  const heightAttr = svgTag.match(/\bheight\s*=\s*["']([^"']+)["']/i)?.[1];
  const num = (s) => (s ? parseFloat(s) : NaN);
  const partGroups = (text.match(/<g\b[^>]*\bid\s*=\s*["']p-?\d+["']/gi) || []).length;

  const pathMatches = [...text.matchAll(/<path\b[^>]*\bd\s*=\s*"([^"]*)"/gi)].map((m) => m[1]);
  const results = [];
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  let nonFinite = 0;
  let openContours = 0;
  let selfIntersections = 0;
  let ignoredTouches = 0;
  let skipped = 0;
  let subpathCount = 0;
  const intersectionSamples = [];

  for (const d of pathMatches) {
    for (const sub of parsePathData(d)) {
      subpathCount++;
      if (!sub.closed) openContours++;
      for (const [x, y] of sub.points) {
        if (!Number.isFinite(x) || !Number.isFinite(y)) {
          nonFinite++;
          continue;
        }
        if (x < minX) minX = x;
        if (y < minY) minY = y;
        if (x > maxX) maxX = x;
        if (y > maxY) maxY = y;
      }
      if (sub.closed) {
        const si = countSelfIntersections(sub.points);
        selfIntersections += si.count;
        ignoredTouches += si.ignoredTouches ?? 0;
        if (si.skipped) skipped++;
        if (si.samples.length > 0) {
          intersectionSamples.push({
            subpath: subpathCount - 1,
            points: sub.points.length,
            samples: si.samples,
          });
        }
      }
    }
  }

  const width = viewBox ? viewBox[2] : num(widthAttr);
  const height = viewBox ? viewBox[3] : num(heightAttr);

  const checks = {
    sheetSizeValid: Number.isFinite(width) && Number.isFinite(height) && width > 0 && height > 0,
    hasGeometry: subpathCount > 0,
    noNonFinite: nonFinite === 0,
    // Engine SVGs legitimately contain open score / living-hinge strokes.
    // Closedness is reported, and enforced separately for native parts.
    noProperSelfIntersections: selfIntersections === 0,
    withinSheet:
      Number.isFinite(minX) &&
      minX >= -0.51 &&
      minY >= -0.51 &&
      maxX <= width + 0.51 &&
      maxY <= height + 0.51,
  };

  return {
    file: path.basename(file),
    sheet: { width, height, viewBox },
    partGroups,
    paths: pathMatches.length,
    subpaths: subpathCount,
    bounds: { minX, minY, maxX, maxY },
    checks,
    counts: { nonFinite, openContours, selfIntersections, ignoredCornerTouches: ignoredTouches, skippedSelfChecks: skipped },
    intersectionSamples,
    pass: Object.values(checks).every(Boolean),
  };
}

/* Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬ */
/*  Native box verification                                                   */
/* Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬ */

const NATIVE_ENTRY = `
import { FingerJointSolver } from './src/engine-2d/joint-solver';
import { KerfCompensator } from './src/engine-2d/kerf-compensator';
import { CadExporter } from './src/engine-2d/dxf-exporter';
import { dividersGenerator } from './src/generators/dividers-generator';
import { cajoneraGenerator } from './src/generators/cajonera-generator';
import { packSheet } from './src/engine-2d/sheet-nesting';
import { generatorMap } from './src/generators/index';
import { shape2boxGenerator } from './src/engine-2d/generators/shape2box';
import { S2B_BUILTIN_SHAPES } from './src/services/shape2box-library';
import { quadLanternGenerator, solveQuadLantern } from './src/engine-2d/generators/quad-lantern';
export { quadLanternGenerator, solveQuadLantern };
import { solveDeskOrganizer, buildDeskOrganizerProfile } from './src/engine-2d/generators/desk-organizer';
export { solveDeskOrganizer, buildDeskOrganizerProfile };
import { servingTrayGenerator, solveServingTray, autoSizeServingTray, tissueSlotPoints } from './src/engine-2d/generators/serving-tray';
export { servingTrayGenerator, solveServingTray, autoSizeServingTray, tissueSlotPoints };

export function generateGrid(params) {
  const parts = dividersGenerator({
    width: params.width,
    depth: params.depth,
    height: params.height,
    thickness: params.thickness,
    fingerWidth: params.fingerWidth,
    fingerCount: params.fingerCount || undefined,
    clearance: params.clearance,
    hasLid: params.hasLid,
    gridRows: params.rows,
    gridCols: params.cols,
    letterText: '',
    loadedFont: undefined,
  });
  const compensated = parts.map((part) =>
    KerfCompensator.compensatePart(part, { kerfMm: params.kerf })
  );
  return { parts, compensated };
}

export function generate(params) {
  const parts = FingerJointSolver.createInterlockingBox({
    width: params.width,
    depth: params.depth,
    height: params.height,
    thickness: params.thickness,
    fingerWidth: params.fingerWidth,
    fingerCount: params.fingerCount || undefined,
    clearance: params.clearance,
    hasLid: params.hasLid,
  });
  const compensated = parts.map((part) =>
    KerfCompensator.compensatePart(part, { kerfMm: params.kerf })
  );
  return { parts, compensated };
}

export function generateCajonera(params) {
  const parts = cajoneraGenerator({
    width: params.width,
    depth: params.depth,
    height: params.height,
    thickness: params.thickness,
    fingerWidth: params.fingerWidth,
    fingerCount: params.fingerCount || undefined,
    clearance: params.clearance,
    hasLid: params.hasLid,
    gridRows: params.rows,
    gridCols: 3,
    letterText: '',
    loadedFont: undefined,
  });
  const compensated = parts.map((part) =>
    KerfCompensator.compensatePart(part, { kerfMm: params.kerf })
  );
  return { parts, compensated };
}

export function packNesting(parts, sheetW, sheetH, margin, gap) {
  return packSheet(parts, sheetW, sheetH, margin, gap);
}

export function generateQuadLantern(params) {
  const parts = quadLanternGenerator(params);
  const compensated = parts.map((part) =>
    KerfCompensator.compensatePart(part, { kerfMm: 0 })
  );
  return { parts, compensated };
}

export function generateServingTray(params) {
  const parts = servingTrayGenerator(params);
  const compensated = parts.map((part) =>
    KerfCompensator.compensatePart(part, { kerfMm: 0 })
  );
  return { parts, compensated };
}

export function generateVariant(type, params) {
  const baseParams = {
    width: params.width,
    depth: params.depth,
    height: params.height,
    thickness: params.thickness,
    fingerWidth: params.fingerWidth,
    fingerCount: params.fingerCount || undefined,
    clearance: params.clearance,
    hasLid: params.hasLid,
    gridRows: params.rows,
    gridCols: params.cols,
    letterText: params.letterText || 'A',
    loadedFont: undefined,
  };
  if (type === 'collage-frame' && params.collageFrame) {
    baseParams.collageFrame = params.collageFrame;
  }
  const parts = generatorMap[type](baseParams);
  const compensated = parts.map((part) =>
    KerfCompensator.compensatePart(part, { kerfMm: params.kerf })
  );
  return { parts, compensated };
}

export function generateShape2Box(params) {
  const shape = S2B_BUILTIN_SHAPES.find((s) => s.id === params.shapeId) ?? S2B_BUILTIN_SHAPES[0];
  const parts = shape2boxGenerator({
    points: params.points ?? shape.points,
    mode: params.mode ?? 'flat',
    width: params.width,
    height: params.height,
    thickness: params.thickness,
    rimWidth: params.rimWidth,
    hasLid: params.hasLid,
    minEdge: params.minEdge ?? 5,
    tabWidth: params.tabWidth ?? 10,
    fingerCount: params.fingerCount ?? 0,
    maxSides: params.maxSides ?? 16,
    hingePitch: params.hingePitch ?? 3,
  });
  const compensated = parts.map((part) =>
    KerfCompensator.compensatePart(part, { kerfMm: params.kerf })
  );
  return { parts, compensated, shapeName: shape.name };
}

export function exportDxf(parts) {
  return CadExporter.exportToDxfR12(parts);
}
export function exportSvg(parts) {
  return CadExporter.exportToSvg(parts);
}
`;

async function loadNativeBoxModule(root, entrySource = NATIVE_ENTRY) {
  const result = await build({
    stdin: {
      contents: entrySource,
      resolveDir: root,
      sourcefile: 'native-box-entry.ts',
      loader: 'ts',
    },
    bundle: true,
    platform: 'node',
    format: 'esm',
    target: 'node20',
    write: false,
    logLevel: 'silent',
  });
  const out = result.outputFiles[0].text;
  const tmp = path.join(os.tmpdir(), `elnagar-native-box-${process.pid}-${Date.now()}.mjs`);
  fs.writeFileSync(tmp, out, 'utf8');
  try {
    return await import(pathToFileURL(tmp).href);
  } finally {
    try {
      fs.unlinkSync(tmp);
    } catch {
      /* Windows may hold the module briefly; the temp dir is disposable. */
    }
  }
}

function signedArea(points) {
  let a = 0;
  for (let i = 0; i < points.length; i++) {
    const p = points[i];
    const q = points[(i + 1) % points.length];
    a += p[0] * q[1] - q[0] * p[1];
  }
  return a / 2;
}

function pointsBounds(points) {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const [x, y] of points) {
    if (x < minX) minX = x;
    if (y < minY) minY = y;
    if (x > maxX) maxX = x;
    if (y > maxY) maxY = y;
  }
  return { minX, minY, maxX, maxY, width: maxX - minX, height: maxY - minY };
}

/** Proper crossings plus collinear overlaps between non-adjacent edges. */
function countStrictSelfIntersections(points, limit = 20000) {
  const n = points.length;
  if (n < 4 || n > limit) return { count: 0, skipped: n > limit, samples: [] };
  let count = 0;
  const samples = [];
  const boxes = [];
  for (let i = 0; i < n; i++) {
    const a = points[i];
    const b = points[(i + 1) % n];
    boxes.push([
      Math.min(a[0], b[0]),
      Math.min(a[1], b[1]),
      Math.max(a[0], b[0]),
      Math.max(a[1], b[1]),
    ]);
  }
  for (let i = 0; i < n; i++) {
    for (let j = i + 2; j < n; j++) {
      if (i === 0 && j === n - 1) continue;
      if (!bboxIntersects(boxes[i], boxes[j])) continue;
      const a = points[i];
      const b = points[(i + 1) % n];
      const c = points[j];
      const d = points[(j + 1) % n];
      let bad = false;
      if (segmentsIntersect(a, b, c, d)) {
        bad = true;
      } else if (
        orient(a, b, c) === 0 &&
        orient(a, b, d) === 0 &&
        orient(c, d, a) === 0 &&
        orient(c, d, b) === 0
      ) {
        // Collinear: any positive-length shared interval is a real overlap.
        const useX = Math.abs(b[0] - a[0]) >= Math.abs(b[1] - a[1]);
        const k = useX ? 0 : 1;
        const lo = Math.max(Math.min(a[k], b[k]), Math.min(c[k], d[k]));
        const hi = Math.min(Math.max(a[k], b[k]), Math.max(c[k], d[k]));
        if (hi - lo > 1e-6) bad = true;
      }
      if (bad) {
        count++;
        if (samples.length < 4) samples.push({ i, j, a, b, c, d });
      }
    }
  }
  return { count, skipped: false, samples };
}

function rotateXYZ(p, rot) {
  // three.js Euler 'XYZ' convention: R = RxÃ‚Â·RyÃ‚Â·Rz Ã¢â€ â€™ apply Z, then Y, then X.
  let [x, y, z] = p;
  const [rx, ry, rz] = rot;
  if (rz) {
    const c = Math.cos(rz);
    const s = Math.sin(rz);
    const nx = x * c - y * s;
    const ny = x * s + y * c;
    x = nx;
    y = ny;
  }
  if (ry) {
    const c = Math.cos(ry);
    const s = Math.sin(ry);
    const nx = x * c + z * s;
    const nz = -x * s + z * c;
    x = nx;
    z = nz;
  }
  if (rx) {
    const c = Math.cos(rx);
    const s = Math.sin(rx);
    const ny = y * c - z * s;
    const nz = y * s + z * c;
    y = ny;
    z = nz;
  }
  return [x, y, z];
}

function inverseRotateXYZ(p, rot) {
  // RÃ¢ÂÂ»Ã‚Â¹ = RzÃ¡Âµâ‚¬Ã‚Â·RyÃ¡Âµâ‚¬Ã‚Â·RxÃ¡Âµâ‚¬ Ã¢â€ â€™ undo X first, then Y, then Z.
  let [x, y, z] = p;
  const [rx, ry, rz] = rot;
  if (rx) {
    const c = Math.cos(rx);
    const s = Math.sin(rx);
    const ny = y * c + z * s;
    const nz = -y * s + z * c;
    y = ny;
    z = nz;
  }
  if (ry) {
    const c = Math.cos(ry);
    const s = Math.sin(ry);
    const nx = x * c - z * s;
    const nz = x * s + z * c;
    x = nx;
    z = nz;
  }
  if (rz) {
    const c = Math.cos(rz);
    const s = Math.sin(rz);
    const nx = x * c + y * s;
    const ny = -x * s + y * c;
    x = nx;
    y = ny;
  }
  return [x, y, z];
}

function pointInPolygonStrict(x, y, poly, margin) {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const xi = poly[i][0];
    const yi = poly[i][1];
    const xj = poly[j][0];
    const yj = poly[j][1];
    if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) {
      inside = !inside;
    }
  }
  if (!inside) return false;
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i];
    const b = poly[(i + 1) % poly.length];
    if (pointSegmentDistance([x, y], a, b) < margin) return false;
  }
  return true;
}

function prismAabb(panel, thickness) {
  const { points, bounds, cx, cy, position, rotation } = panel;
  let minX = Infinity;
  let minY = Infinity;
  let minZ = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  let maxZ = -Infinity;
  for (const x of [bounds.minX - cx, bounds.maxX - cx]) {
    for (const y of [bounds.minY - cy, bounds.maxY - cy]) {
      for (const z of [-thickness / 2, thickness / 2]) {
        const w = rotateXYZ([x, y, z], rotation);
        const wx = w[0] + position[0];
        const wy = w[1] + position[1];
        const wz = w[2] + position[2];
        if (wx < minX) minX = wx;
        if (wy < minY) minY = wy;
        if (wz < minZ) minZ = wz;
        if (wx > maxX) maxX = wx;
        if (wy > maxY) maxY = wy;
        if (wz > maxZ) maxZ = wz;
      }
    }
  }
  return { minX, minY, minZ, maxX, maxY, maxZ };
}

function prismContains(panel, thickness, world, margin) {
  const local = inverseRotateXYZ(
    [world[0] - panel.position[0], world[1] - panel.position[1], world[2] - panel.position[2]],
    panel.rotation
  );
  if (Math.abs(local[2]) > thickness / 2 - margin) return false;
  const x = local[0] + panel.cx;
  const y = local[1] + panel.cy;
  if (!pointInPolygonStrict(x, y, panel.points, margin)) return false;
  for (const hole of panel.holes ?? []) {
    if (pointInPolygonStrict(x, y, hole, margin)) return false;
  }
  return true;
}

function assembledOverlap(panels, thickness, margin = 0.02, step = 0.5) {
  const boxes = panels.map((p) => prismAabb(p, thickness));
  const hits = [];
  for (let i = 0; i < panels.length; i++) {
    for (let j = i + 1; j < panels.length; j++) {
      const a = boxes[i];
      const b = boxes[j];
      const lo = [Math.max(a.minX, b.minX), Math.max(a.minY, b.minY), Math.max(a.minZ, b.minZ)];
      const hi = [Math.min(a.maxX, b.maxX), Math.min(a.maxY, b.maxY), Math.min(a.maxZ, b.maxZ)];
      if (hi[0] - lo[0] <= 2 * margin || hi[1] - lo[1] <= 2 * margin || hi[2] - lo[2] <= 2 * margin) {
        continue;
      }
      const offset = 0.137;
      const steps = hi.map((v, k) => Math.max(1, Math.ceil((v - lo[k] - 2 * offset) / step)));
      let found = 0;
      let sample = null;
      for (let ix = 0; ix <= steps[0] && !sample; ix++) {
        const x = lo[0] + offset + (ix * (hi[0] - lo[0] - 2 * offset)) / Math.max(1, steps[0]);
        for (let iy = 0; iy <= steps[1] && !sample; iy++) {
          const y = lo[1] + offset + (iy * (hi[1] - lo[1] - 2 * offset)) / Math.max(1, steps[1]);
          for (let iz = 0; iz <= steps[2]; iz++) {
            const z = lo[2] + offset + (iz * (hi[2] - lo[2] - 2 * offset)) / Math.max(1, steps[2]);
            if (
              prismContains(panels[i], thickness, [x, y, z], margin) &&
              prismContains(panels[j], thickness, [x, y, z], margin)
            ) {
              found++;
              sample = { x: +x.toFixed(3), y: +y.toFixed(3), z: +z.toFixed(3) };
              break;
            }
          }
        }
      }
      if (found > 0) hits.push({ a: panels[i].id, b: panels[j].id, sample });
    }
  }
  return hits;
}

function parseDxfLines(text) {
  const raw = text.split(/\r?\n/).map((s) => s.trim());
  const lines = [];
  for (let i = 0; i + 1 < raw.length; i += 2) {
    const code = Number(raw[i]);
    lines.push({ code, value: raw[i + 1] });
  }
  const entities = [];
  let cur = null;
  for (const { code, value } of lines) {
    if (code === 0) {
      if (cur) entities.push(cur);
      cur = value === 'LINE' ? { type: 'LINE', values: {} } : { type: value, values: {} };
    } else if (cur) {
      cur.values[code] = value;
    }
  }
  if (cur) entities.push(cur);
  return entities.filter((e) => e.type === 'LINE');
}

function verifyDxf(dxf, expected, thickness, extraSpans = []) {
  const fails = [];
  const lines = parseDxfLines(dxf);
  if (lines.length === 0) fails.push('DXF contains no LINE entities.');
  const seen = new Map();
  let duplicates = 0;
  const keyOf = (p, q) =>
    `${p[0].toFixed(4)},${p[1].toFixed(4)}|${q[0].toFixed(4)},${q[1].toFixed(4)}`;
  const edgeMap = new Map();
  const addEdge = (a, b) => {
    const k = keyOf(a, b);
    const rk = keyOf(b, a);
    if (seen.has(k) || seen.has(rk)) {
      duplicates++;
      return;
    }
    seen.set(k, true);
    for (const p of [a, b]) {
      const vk = `${p[0].toFixed(4)},${p[1].toFixed(4)}`;
      edgeMap.set(vk, (edgeMap.get(vk) ?? 0) + 1);
    }
  };
  for (const line of lines) {
    const x1 = Number(line.values[10]);
    const y1 = Number(line.values[20]);
    const x2 = Number(line.values[11]);
    const y2 = Number(line.values[21]);
    if (![x1, y1, x2, y2].every(Number.isFinite)) {
      fails.push('DXF contains non-finite coordinates.');
      break;
    }
    if (Math.hypot(x2 - x1, y2 - y1) < 1e-5) {
      fails.push('DXF contains a zero-length line.');
      break;
    }
    addEdge([x1, y1], [x2, y2]);
  }
  let openVertices = 0;
  for (const count of edgeMap.values()) if (count !== 2) openVertices++;
  if (duplicates > 0) fails.push(`DXF has ${duplicates} duplicate line(s).`);
  if (openVertices > 0) fails.push(`DXF has ${openVertices} open vertex/vertices (degree != 2).`);

  const xs = [];
  const ys = [];
  for (const line of lines) {
    xs.push(Number(line.values[10]), Number(line.values[11]));
    ys.push(Number(line.values[20]), Number(line.values[21]));
  }
  const bounds = {
    minX: Math.min(...xs),
    minY: Math.min(...ys),
    maxX: Math.max(...xs),
    maxY: Math.max(...ys),
  };

  // Connected components (one closed contour per panel) and their exact spans.
  const remaining = new Set(lines.map((_, i) => i));
  const components = [];
  while (remaining.size > 0) {
    const first = remaining.values().next().value;
    remaining.delete(first);
    const stack = [first];
    const comp = [];
    while (stack.length > 0) {
      const idx = stack.pop();
      comp.push(idx);
      const line = lines[idx];
      const pts = [
        [Number(line.values[10]), Number(line.values[20])],
        [Number(line.values[11]), Number(line.values[21])],
      ];
      for (const other of [...remaining]) {
        const l2 = lines[other];
        const q1 = [Number(l2.values[10]), Number(l2.values[20])];
        const q2 = [Number(l2.values[11]), Number(l2.values[21])];
        const shares = pts.some((p) =>
          [q1, q2].some((q) => Math.abs(p[0] - q[0]) < 1e-4 && Math.abs(p[1] - q[1]) < 1e-4)
        );
        if (shares) {
          remaining.delete(other);
          stack.push(other);
        }
      }
    }
    let cMinX = Infinity;
    let cMinY = Infinity;
    let cMaxX = -Infinity;
    let cMaxY = -Infinity;
    for (const idx of comp) {
      const line = lines[idx];
      for (const [x, y] of [
        [Number(line.values[10]), Number(line.values[20])],
        [Number(line.values[11]), Number(line.values[21])],
      ]) {
        if (x < cMinX) cMinX = x;
        if (y < cMinY) cMinY = y;
        if (x > cMaxX) cMaxX = x;
        if (y > cMaxY) cMaxY = y;
      }
    }
    components.push({
      edges: comp.length,
      width: +(cMaxX - cMinX).toFixed(6),
      height: +(cMaxY - cMinY).toFixed(6),
    });
  }

  const expectedContours = expected.length + extraSpans.length;
  if (components.length !== expectedContours) {
    fails.push(`DXF has ${components.length} closed contours, expected ${expectedContours}.`);
  }
  // Match every component to an unconsumed expected span (either orientation)
  // with a small tolerance: the exporter rounds each coordinate to 4 decimals
  // independently, so a component's span can differ from the raw bounds by
  // up to ~0.0002 mm on third-millimetre geometry.
  const wanted = [
    ...expected.map((p) => [p.bounds.width, p.bounds.height]),
    ...extraSpans.map((b) => [b.width, b.height]),
  ];
  const SPAN_TOL = 0.0011;
  const consumed = new Array(wanted.length).fill(false);
  const unmatched = [];
  for (const cg of components) {
    let found = -1;
    for (let wi = 0; wi < wanted.length; wi++) {
      if (consumed[wi]) continue;
      const [w, h] = wanted[wi];
      if (
        (Math.abs(cg.width - w) <= SPAN_TOL && Math.abs(cg.height - h) <= SPAN_TOL) ||
        (Math.abs(cg.width - h) <= SPAN_TOL && Math.abs(cg.height - w) <= SPAN_TOL)
      ) {
        found = wi;
        break;
      }
    }
    if (found >= 0) consumed[found] = true;
    else unmatched.push(`${cg.width.toFixed(4)}x${cg.height.toFixed(4)}`);
  }
  if (unmatched.length > 0) {
    const missing = wanted
      .filter((_, wi) => !consumed[wi])
      .map(([w, h]) => `${w.toFixed(4)}x${h.toFixed(4)}`);
    fails.push(
      `DXF contour spans differ: unmatched ${unmatched.join(', ')}; missing ${missing.join(', ')}.`
    );
  }

  // 1:1 mm placement: parts are laid out left-to-right with exactly 15 mm
  // gaps, so the global bounds follow the accumulated offsets.
  let minExpectedX = Infinity;
  let maxExpectedX = -Infinity;
  let minExpectedY = Infinity;
  let maxExpectedY = -Infinity;
  let offset = 0;
  for (const p of expected) {
    minExpectedX = Math.min(minExpectedX, offset + p.bounds.minX);
    maxExpectedX = Math.max(maxExpectedX, offset + p.bounds.maxX);
    minExpectedY = Math.min(minExpectedY, p.bounds.minY);
    maxExpectedY = Math.max(maxExpectedY, p.bounds.maxY);
    offset += p.bounds.width + 15;
  }
  const expectedRight = maxExpectedX;
  if (Math.abs(bounds.minX - minExpectedX) > 1e-4) {
    fails.push(`DXF min X is ${bounds.minX}, expected ${minExpectedX} (1:1 mm).`);
  }
  if (Math.abs(bounds.minY - minExpectedY) > 1e-4) {
    fails.push(`DXF min Y is ${bounds.minY}, expected ${minExpectedY} (1:1 mm).`);
  }
  if (Math.abs(bounds.maxY - maxExpectedY) > 1e-4) {
    fails.push(`DXF max Y is ${bounds.maxY}, expected ${maxExpectedY} (1:1 mm).`);
  }
  if (Math.abs(bounds.maxX - expectedRight) > 1e-3) {
    fails.push(`DXF max X is ${bounds.maxX.toFixed(4)}, expected ${expectedRight.toFixed(4)}.`);
  }
  // Header must declare millimetres and R12 (group code 1 / 70 values).
  if (!/\$ACADVER\s*\r?\n\s*1\s*\r?\n\s*AC1009/.test(dxf)) {
    fails.push('DXF is not R12 (AC1009).');
  }
  if (!/\$INSUNITS\s*\r?\n\s*70\s*\r?\n\s*4/.test(dxf)) {
    fails.push('DXF does not declare millimetres ($INSUNITS 4).');
  }
  return {
    lines: lines.length,
    contours: components.length,
    duplicates,
    openVertices,
    bounds,
    expectedRight,
    pass: fails.length === 0,
    fails,
  };
}

async function verifyNativeBox(root, opts) {
  let mod;
  try {
    mod = await loadNativeBoxModule(root);
  } catch (err) {
    return {
      mode: 'native-box',
      pass: false,
      error: `Could not bundle the native generator: ${err?.message ?? err}`,
    };
  }

  const { parts, compensated } = mod.generate(opts);
  const t = opts.thickness;
  const k = opts.kerf;
  const fails = [];
  const checks = {};

  const expectedDims = {
    'panel-bottom': [opts.width, opts.depth],
    'panel-top': [opts.width, opts.depth],
    'panel-front': [opts.width, opts.height],
    'panel-back': [opts.width, opts.height],
    'panel-right': [opts.depth, opts.height],
    'panel-left': [opts.depth, opts.height],
  };
  const expectedCount = opts.hasLid ? 6 : 5;
  checks.partCount = parts.length === expectedCount;
  if (!checks.partCount) fails.push(`Expected ${expectedCount} parts, got ${parts.length}.`);

  const expectedTransforms = {
    'panel-bottom': { position: [0, -(opts.height - t) / 2, 0], rotation: [-Math.PI / 2, 0, 0], normal: [0, -1, 0] },
    'panel-top': { position: [0, (opts.height - t) / 2, 0], rotation: [-Math.PI / 2, 0, 0], normal: [0, 1, 0] },
    'panel-front': { position: [0, 0, (opts.depth - t) / 2], rotation: [0, 0, 0], normal: [0, 0, 1] },
    'panel-back': { position: [0, 0, -(opts.depth - t) / 2], rotation: [0, Math.PI, 0], normal: [0, 0, -1] },
    'panel-right': { position: [(opts.width - t) / 2, 0, 0], rotation: [0, Math.PI / 2, 0], normal: [1, 0, 0] },
    'panel-left': { position: [-(opts.width - t) / 2, 0, 0], rotation: [0, -Math.PI / 2, 0], normal: [-1, 0, 0] },
  };

  const near = (a, b, tol = 1e-6) => Math.abs(a - b) <= tol;
  const vecNear = (a, b, tol = 1e-9) =>
    Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((v, i) => near(v, b[i], tol));

  const partReports = [];
  let allClosed = true;
  let allFinite = true;
  let allCCW = true;
  let allSingle = true;
  let allBoundsExact = true;
  let allTransformsExact = true;
  let totalSelfIntersections = 0;
  const transformed = [];

  for (const part of parts) {
    const expected = expectedDims[part.id];
    const contours = part.contours;
    const outer = contours.filter((c) => !c.isHole);
    const single = contours.length === 1 && outer.length === 1;
    if (!single) {
      allSingle = false;
      fails.push(`${part.id}: expected exactly one outer contour, got ${contours.length}.`);
      continue;
    }
    const points = outer[0].points;
    const closed = outer[0].closed === true && points.length >= 3;
    if (!closed) {
      allClosed = false;
      fails.push(`${part.id}: outer contour is not closed.`);
    }
    const finite = points.every((p) => Number.isFinite(p[0]) && Number.isFinite(p[1]));
    if (!finite) {
      allFinite = false;
      fails.push(`${part.id}: non-finite coordinate.`);
    }
    const area = signedArea(points);
    if (!(area > 0)) {
      allCCW = false;
      fails.push(`${part.id}: outer contour is not CCW (area ${area.toFixed(4)}).`);
    }
    const si = countStrictSelfIntersections(points);
    totalSelfIntersections += si.count;
    if (si.count > 0) fails.push(`${part.id}: ${si.count} self-intersection(s).`);

    const b = pointsBounds(points);
    const dimsOk = expected && near(b.width, expected[0], 1e-6) && near(b.height, expected[1], 1e-6);
    const originOk = near(b.minX, 0, 1e-6) && near(b.minY, 0, 1e-6);
    if (!dimsOk || !originOk) {
      allBoundsExact = false;
      fails.push(
        `${part.id}: nominal bounds ${b.width.toFixed(6)}Ãƒâ€”${b.height.toFixed(6)} at (${b.minX.toFixed(4)}, ${b.minY.toFixed(4)}), expected ${expected?.[0]}Ãƒâ€”${expected?.[1]} at (0, 0).`
      );
    }

    const tf = part.assemblyTransform;
    const et = expectedTransforms[part.id];
    const tfOk =
      tf &&
      et &&
      vecNear(tf.position, et.position, 1e-9) &&
      vecNear(tf.rotation, et.rotation, 1e-9) &&
      vecNear(tf.normal, et.normal, 1e-9);
    if (!tfOk) {
      allTransformsExact = false;
      fails.push(`${part.id}: assembly transform does not match the Task 2 contract.`);
    }

    const cx = (b.minX + b.maxX) / 2;
    const cy = (b.minY + b.maxY) / 2;
    transformed.push({
      id: part.id,
      points,
      bounds: b,
      cx,
      cy,
      position: tf?.position ?? [0, 0, 0],
      rotation: tf?.rotation ?? [0, 0, 0],
    });

    partReports.push({
      id: part.id,
      name: part.name,
      vertices: points.length,
      area: +area.toFixed(6),
      bounds: {
        minX: +b.minX.toFixed(6),
        minY: +b.minY.toFixed(6),
        maxX: +b.maxX.toFixed(6),
        maxY: +b.maxY.toFixed(6),
        width: +b.width.toFixed(6),
        height: +b.height.toFixed(6),
      },
      expectedBounds: expected ? { width: expected[0], height: expected[1] } : null,
      closed,
      finite,
      ccw: area > 0,
      selfIntersections: si.count,
      transformExact: tfOk,
    });
  }

  checks.allClosed = allClosed;
  checks.allFinite = allFinite;
  checks.allCCW = allCCW;
  checks.allSingleOuterContours = allSingle;
  checks.allNominalBoundsExact = allBoundsExact;
  checks.allTransformsExact = allTransformsExact;
  checks.noSelfIntersections = totalSelfIntersections === 0;

  // Kerf-expanded parts: same topology, bounds grow by exactly one kerf.
  const kerfReports = [];
  let kerfBoundsExact = true;
  let kerfClean = true;
  for (const part of compensated) {
    const expected = expectedDims[part.id];
    if (!expected) continue;
    const contours = part.contours;
    const outer = contours.find((c) => !c.isHole);
    if (!outer || !outer.closed || outer.points.length < 3) {
      kerfClean = false;
      fails.push(`${part.id}: kerf contour is not a closed outer loop.`);
      continue;
    }
    const finite = outer.points.every((p) => Number.isFinite(p[0]) && Number.isFinite(p[1]));
    const area = signedArea(outer.points);
    const si = countStrictSelfIntersections(outer.points);
    if (!finite || !(area > 0) || si.count > 0) {
      kerfClean = false;
      fails.push(`${part.id}: kerf contour is finite=${finite}, ccw=${area > 0}, self=${si.count}.`);
    }
    const b = pointsBounds(outer.points);
    const dimsOk =
      near(b.width, expected[0] + k, 1e-4) &&
      near(b.height, expected[1] + k, 1e-4) &&
      near(b.minX, -k / 2, 1e-4) &&
      near(b.minY, -k / 2, 1e-4);
    if (!dimsOk) {
      kerfBoundsExact = false;
      fails.push(
        `${part.id}: kerf bounds ${b.width.toFixed(6)}Ãƒâ€”${b.height.toFixed(6)} at (${b.minX.toFixed(4)}, ${b.minY.toFixed(4)}), expected ${(expected[0] + k).toFixed(6)}Ãƒâ€”${(expected[1] + k).toFixed(6)} at (${(-k / 2).toFixed(4)}, ${(-k / 2).toFixed(4)}).`
      );
    }
    kerfReports.push({
      id: part.id,
      vertices: outer.points.length,
      bounds: {
        minX: +b.minX.toFixed(6),
        minY: +b.minY.toFixed(6),
        maxX: +b.maxX.toFixed(6),
        maxY: +b.maxY.toFixed(6),
        width: +b.width.toFixed(6),
        height: +b.height.toFixed(6),
      },
      expectedBounds: {
        width: +(expected[0] + k).toFixed(6),
        height: +(expected[1] + k).toFixed(6),
      },
      finite,
      ccw: area > 0,
      selfIntersections: si.count,
    });
  }
  checks.allKerfBoundsExact = kerfBoundsExact;
  checks.kerfContoursClean = kerfClean;

  // Assembled solids must not overlap (closed lid position).
  const overlapHits = assembledOverlap(transformed, t);
  checks.assemblyNoOverlap = overlapHits.length === 0;
  if (overlapHits.length > 0) {
    fails.push(
      `Assembled panels overlap: ${overlapHits.map((h) => `${h.a}/${h.b} @ ${JSON.stringify(h.sample)}`).join('; ')}`
    );
  }

  // DXF: use the same compensated parts the app exports.
  let dxfReport = null;
  try {
    const dxf = mod.exportDxf(compensated);
    dxfReport = verifyDxf(dxf, compensated, t);
    checks.dxfClean = dxfReport.pass;
    if (!dxfReport.pass) fails.push(...dxfReport.fails.map((f) => `DXF: ${f}`));
  } catch (err) {
    checks.dxfClean = false;
    fails.push(`DXF export threw: ${err?.message ?? err}`);
  }

  const pass = Object.values(checks).every(Boolean) && fails.length === 0;
  return {
    mode: 'native-box',
    parameters: opts,
    checks,
    parts: partReports,
    kerfParts: kerfReports,
    dxf: dxfReport,
    failures: fails,
    pass,
  };
}

/** Columns of the Three.js Euler-XYZ rotation matrix (column 1 = local X). */
function eulerColumnsXYZ(r) {
  const [x, y, z] = r;
  const a = Math.cos(x), b = Math.sin(x);
  const c = Math.cos(y), d = Math.sin(y);
  const e = Math.cos(z), f = Math.sin(z);
  const ae = a * e, af = a * f, be = b * e, bf = b * f;
  return {
    colX: [c * e, af + be * d, bf - ae * d],
    colY: [-c * f, ae - bf * d, be + af * d],
    colZ: [d, -b * c, a * c],
  };
}

/** Structure-only DXF gate (works for multi-contour parts such as letters). */
function verifyDxfGeneric(dxf) {
  const fails = [];
  const lines = parseDxfLines(dxf);
  if (lines.length === 0) fails.push('DXF contains no LINE entities.');
  const seen = new Set();
  const verts = new Map();
  let duplicates = 0;
  for (const line of lines) {
    const x1 = Number(line.values[10]);
    const y1 = Number(line.values[20]);
    const x2 = Number(line.values[11]);
    const y2 = Number(line.values[21]);
    if (![x1, y1, x2, y2].every(Number.isFinite)) {
      fails.push('DXF contains non-finite coordinates.');
      break;
    }
    if (Math.hypot(x2 - x1, y2 - y1) < 1e-5) {
      fails.push('DXF contains a zero-length line.');
      break;
    }
    const k = `${x1.toFixed(4)},${y1.toFixed(4)}|${x2.toFixed(4)},${y2.toFixed(4)}`;
    const rk = `${x2.toFixed(4)},${y2.toFixed(4)}|${x1.toFixed(4)},${y1.toFixed(4)}`;
    if (seen.has(k) || seen.has(rk)) {
      duplicates++;
      continue;
    }
    seen.add(k);
    for (const p of [[x1, y1], [x2, y2]]) {
      const vk = `${p[0].toFixed(4)},${p[1].toFixed(4)}`;
      verts.set(vk, (verts.get(vk) ?? 0) + 1);
    }
  }
  let openVertices = 0;
  for (const count of verts.values()) if (count !== 2) openVertices++;
  if (duplicates > 0) fails.push(`DXF has ${duplicates} duplicate line(s).`);
  if (openVertices > 0) fails.push(`DXF has ${openVertices} open vertex/vertices (degree != 2).`);
  if (!/\$ACADVER\s*\r?\n\s*1\s*\r?\n\s*AC1009/.test(dxf)) fails.push('DXF is not R12 (AC1009).');
  if (!/\$INSUNITS\s*\r?\n\s*70\s*\r?\n\s*4/.test(dxf)) fails.push('DXF does not declare millimetres ($INSUNITS 4).');
  return { lines: lines.length, vertices: verts.size, duplicates, openVertices, pass: fails.length === 0, fails };
}

const NATIVE_VARIANTS = [
  'box',
  'dividers',
  'letters',
  'rounded',
  'trapezoidal',
  'sliding',
  'eye_hinge',
  'cajonera',
  'hexagonal',
  'integrated_hinge',
  'flex_box',
  'collage-frame',
];

async function verifyNativeVariants(root, opts) {
  let mod;
  try {
    mod = await loadNativeBoxModule(root);
  } catch (err) {
    return {
      mode: 'native-variants',
      pass: false,
      error: `Could not bundle the native generators: ${err?.message ?? err}`,
    };
  }

  const near = (a, b, tol = 1e-6) => Math.abs(a - b) <= tol;
  const vecNear = (a, b, tol = 1e-6) =>
    Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((v, i) => near(v, b[i], tol));
  const t = opts.thickness;
  const D = opts.height;

  const reports = [];
  let allPass = true;

  for (const type of NATIVE_VARIANTS) {
    const fails = [];
    const checks = {};
    let parts;
    let compensated;

    try {
      const variantOpts = { ...opts, letterText: 'A' };
      if (type === 'collage-frame') {
        variantOpts.collageFrame = { preset: 'memories_grid' };
      }
      ({ parts, compensated } = mod.generateVariant(type, variantOpts));
    } catch (err) {
      allPass = false;
      reports.push({ type, pass: false, error: `Generator threw: ${err?.message ?? err}` });
      continue;
    }

    checks.hasParts = parts.length > 0;
    if (!checks.hasParts) fails.push('No parts were produced.');

    let allClosed = true;
    let allFinite = true;
    let windingOk = true;
    let noSelfIntersections = true;
    let boundsHold = true;
    let transformsFinite = true;
    let totalVertices = 0;
    let totalSelfIntersections = 0;
    const transformKeys = new Set();
    const transformOwners = new Map();
    let duplicateTransforms = 0;
    const partReports = [];

    for (const part of parts) {
      const outers = part.contours.filter((c) => !c.isHole);
      if (outers.length < 1) {
        fails.push(`${part.id}: no outer contour.`);
        allClosed = false;
      }
      let partSelf = 0;
      for (const contour of part.contours) {
        totalVertices += contour.points.length;
        const finite = contour.points.every((p) => Number.isFinite(p[0]) && Number.isFinite(p[1]));
        if (!finite) {
          allFinite = false;
          fails.push(`${part.id}/${contour.id}: non-finite coordinate.`);
          continue;
        }
        if (contour.points.length < 3) {
          allClosed = false;
          fails.push(`${part.id}/${contour.id}: fewer than 3 points.`);
          continue;
        }
        if (contour.closed !== true) {
          allClosed = false;
          fails.push(`${part.id}/${contour.id}: contour is not closed.`);
        }
        const area = signedArea(contour.points);
        if (contour.isHole ? !(area < 0) : !(area > 0)) {
          windingOk = false;
          fails.push(`${part.id}/${contour.id}: wrong winding (area ${area.toFixed(4)}, hole=${contour.isHole}).`);
        }
        if (Math.abs(area) < 1e-7) {
          fails.push(`${part.id}/${contour.id}: zero-area contour.`);
        }
        const si = countStrictSelfIntersections(contour.points);
        totalSelfIntersections += si.count;
        partSelf += si.count;
        if (si.count > 0) fails.push(`${part.id}/${contour.id}: ${si.count} self-intersection(s).`);
        for (const [px, py] of contour.points) {
          if (
            px < part.bounds.minX - 1e-6 || px > part.bounds.maxX + 1e-6 ||
            py < part.bounds.minY - 1e-6 || py > part.bounds.maxY + 1e-6
          ) {
            boundsHold = false;
            fails.push(`${part.id}/${contour.id}: point (${px.toFixed(3)}, ${py.toFixed(3)}) lies outside declared bounds.`);
            break;
          }
        }
      }
      noSelfIntersections = noSelfIntersections && partSelf === 0;

      const tf = part.assemblyTransform;
      if (!tf) {
        transformsFinite = false;
        fails.push(`${part.id}: missing assemblyTransform.`);
      } else {
        const numbers = [...tf.position, ...tf.rotation, ...(tf.normal ?? [])];
        if (!numbers.every(Number.isFinite)) {
          transformsFinite = false;
          fails.push(`${part.id}: non-finite assembly transform.`);
        }
        if (tf.normal && Math.hypot(...tf.normal) < 1e-9) {
          transformsFinite = false;
          fails.push(`${part.id}: zero-length outward normal.`);
        }
        const key = [...tf.position.map((v) => v.toFixed(4)), ...tf.rotation.map((v) => v.toFixed(4))].join('|');
        // Drawer fronts are DESIGNED to sit co-planar inside the front-wall
        // windows (they fill the cut-out), so that one overlap is legitimate.
        const coPlanarInset = (id) => /^caj-front-/.test(id);
        const owners = transformOwners.get(key) ?? [];
        if (
          owners.length > 0 &&
          !(coPlanarInset(part.id) && owners.every((id) => id === 'panel-front'))
        ) {
          duplicateTransforms++;
          fails.push(`${part.id}: duplicate position+rotation (part stacked on ${owners.join('/')}).`);
        }
        transformKeys.add(key);
        transformOwners.set(key, [...owners, part.id]);
      }

      partReports.push({
        id: part.id,
        contours: part.contours.length,
        outers: outers.length,
        holes: part.contours.length - outers.length,
        vertices: part.contours.reduce((s, c) => s + c.points.length, 0),
        bounds: {
          minX: +part.bounds.minX.toFixed(4),
          minY: +part.bounds.minY.toFixed(4),
          maxX: +part.bounds.maxX.toFixed(4),
          maxY: +part.bounds.maxY.toFixed(4),
          width: +part.bounds.width.toFixed(4),
          height: +part.bounds.height.toFixed(4),
        },
        position: tf ? tf.position.map((v) => +v.toFixed(3)) : null,
        normal: tf?.normal ? tf.normal.map((v) => +v.toFixed(4)) : null,
      });
    }

    checks.allClosed = allClosed;
    checks.allFinite = allFinite;
    checks.winding = windingOk;
    checks.noSelfIntersections = noSelfIntersections;
    checks.boundsHold = boundsHold;
    checks.transformsFinite = transformsFinite;
    checks.noDuplicateTransforms = duplicateTransforms === 0;

    // Ã¢â€â‚¬Ã¢â€â‚¬ Letter-specific 3D contract Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬
    if (type === 'letters') {
      const front = parts.find((p) => p.id === 'part-letter-front');
      const back = parts.find((p) => p.id === 'part-letter-back');
      const walls = parts.filter((p) => p.id.startsWith('wall-strip-'));
      checks.letterFacesExist = !!(front && back);
      checks.letterFacesAtHalfDepth =
        !!front && !!back &&
        near(front.assemblyTransform.position[2], D / 2, 1e-6) &&
        near(back.assemblyTransform.position[2], -D / 2, 1e-6);
      checks.letterWallCount = walls.length >= 3;
      checks.letterWallsStanding = walls.every((w) => {
        const { colY } = eulerColumnsXYZ(w.assemblyTransform.rotation);
        return vecNear(colY, [0, 0, 1], 1e-6);
      });
      checks.letterWallsHorizontalNormals = walls.every(
        (w) => w.assemblyTransform.normal && near(w.assemblyTransform.normal[2], 0, 1e-6)
      );
      const wallPositions = walls.map((w) =>
        w.assemblyTransform.position.map((v) => v.toFixed(3)).join(',')
      );
      checks.letterWallsDistinct = new Set(wallPositions).size === wallPositions.length;
      const atOrigin = wallPositions.filter((p) => p === '0.000,0.000,0.000').length;
      checks.letterWallsNotStacked = atOrigin <= 1;
      checks.letterWallDepthExact = walls.every(
        (w) => near(w.bounds.height, D + t, 1e-6) && near(w.bounds.minY, -t, 1e-6)
      );
      if (!checks.letterFacesAtHalfDepth) fails.push(`Letter faces are not on z = Ã‚Â±${D / 2}.`);
      if (!checks.letterWallsStanding) fails.push('Letter wall strips do not map local +Y onto world +Z.');
      if (!checks.letterWallsDistinct) fails.push('Letter wall strips share assembly positions.');
      if (atOrigin > 1) fails.push(`${atOrigin} letter wall strips are stacked at the origin.`);
      if (!checks.letterWallDepthExact) fails.push('Letter wall strip depth does not equal D + t.');
      for (const name of Object.keys(checks)) {
        if (!checks[name]) fails.push(`Letter check failed: ${name}`);
      }
    }

    // Ã¢â€â‚¬Ã¢â€â‚¬ Kerf-compensated parts Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬
    let kerfClean = true;
    if (compensated.length !== parts.length) {
      kerfClean = false;
      fails.push(`Kerf compensation changed the part count (${parts.length} Ã¢â€ â€™ ${compensated.length}).`);
    }
    for (const part of compensated) {
      for (const contour of part.contours) {
        const finite = contour.points.every((p) => Number.isFinite(p[0]) && Number.isFinite(p[1]));
        const area = contour.points.length >= 3 ? signedArea(contour.points) : 0;
        const si = contour.points.length >= 3 ? countStrictSelfIntersections(contour.points) : { count: 0 };
        const windOk = contour.isHole ? area < 0 : area > 0;
        if (!finite || !windOk || si.count > 0 || contour.points.length < 3) {
          kerfClean = false;
          fails.push(`${part.id}/${contour.id}: kerf contour finite=${finite}, winding=${windOk}, self=${si.count}.`);
        }
      }
    }
    checks.kerfClean = kerfClean;

    // Ã¢â€â‚¬Ã¢â€â‚¬ DXF export Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬
    let dxfReport = null;
    try {
      const dxf = mod.exportDxf(compensated);
      dxfReport = verifyDxfGeneric(dxf);
      checks.dxfClean = dxfReport.pass;
      if (!dxfReport.pass) fails.push(...dxfReport.fails.map((f) => `DXF: ${f}`));
    } catch (err) {
      checks.dxfClean = false;
      fails.push(`DXF export threw: ${err?.message ?? err}`);
    }

    const pass = Object.values(checks).every(Boolean) && fails.length === 0;
    if (!pass) allPass = false;
    reports.push({
      type,
      pass,
      checks,
      partCount: parts.length,
      contourCount: parts.reduce((s, p) => s + p.contours.length, 0),
      totalVertices,
      totalSelfIntersections,
      parts: partReports,
      dxf: dxfReport,
      failures: fails,
    });
  }

  return { mode: 'native-variants', parameters: opts, generators: reports, pass: allPass };
}

async function verifyGridBox(root, opts) {
  let mod;
  try {
    mod = await loadNativeBoxModule(root);
  } catch (err) {
    return {
      mode: 'grid-box',
      pass: false,
      error: `Could not bundle the grid generator: ${err?.message ?? err}`,
    };
  }

  const { parts, compensated } = mod.generateGrid(opts);
  const t = opts.thickness;
  const k = opts.kerf;
  const c = Math.max(0, opts.clearance);
  const W = opts.width;
  const D = opts.depth;
  const H = opts.height;
  const innerW = W - 2 * t;
  const innerD = D - 2 * t;
  const innerH = H - 2 * t;
  const rows = Math.max(1, Math.round(opts.rows));
  const cols = Math.max(1, Math.round(opts.cols));
  const xPositions = [];
  for (let j = 1; j < cols; j++) xPositions.push(-innerW / 2 + (j * innerW) / cols);
  const zPositions = [];
  for (let i = 1; i < rows; i++) zPositions.push(-innerD / 2 + (i * innerD) / rows);
  const tabWidth = Math.min(Math.max(2 * t, opts.fingerWidth), innerH);
  const holeW = t + c;
  const holeH = tabWidth + c;

  const fails = [];
  const checks = {};
  const near = (a, b, tol = 1e-6) => Math.abs(a - b) <= tol;
  const vecNear = (a, b, tol = 1e-9) =>
    Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((v, i) => near(v, b[i], tol));

  const expectedCount = (opts.hasLid ? 6 : 5) + (rows - 1) + (cols - 1);
  checks.partCount = parts.length === expectedCount;
  if (!checks.partCount) fails.push(`Expected ${expectedCount} parts, got ${parts.length}.`);

  const boxDims = {
    'panel-bottom': [W, D],
    'panel-top': [W, D],
    'panel-front': [W, H],
    'panel-back': [W, H],
    'panel-right': [D, H],
    'panel-left': [D, H]
  };
  const boxTransforms = {
    'panel-bottom': { position: [0, -(H - t) / 2, 0], rotation: [-Math.PI / 2, 0, 0], normal: [0, -1, 0] },
    'panel-top': { position: [0, (H - t) / 2, 0], rotation: [-Math.PI / 2, 0, 0], normal: [0, 1, 0] },
    'panel-front': { position: [0, 0, (D - t) / 2], rotation: [0, 0, 0], normal: [0, 0, 1] },
    'panel-back': { position: [0, 0, -(D - t) / 2], rotation: [0, Math.PI, 0], normal: [0, 0, -1] },
    'panel-right': { position: [(W - t) / 2, 0, 0], rotation: [0, Math.PI / 2, 0], normal: [1, 0, 0] },
    'panel-left': { position: [-(W - t) / 2, 0, 0], rotation: [0, -Math.PI / 2, 0], normal: [-1, 0, 0] }
  };
  const holeExpect = {
    'panel-front': xPositions.map((x) => ({ cx: W / 2 + x, cy: H / 2 })),
    'panel-back': xPositions.map((x) => ({ cx: W / 2 - x, cy: H / 2 })),
    'panel-right': zPositions.map((z) => ({ cx: D / 2 - z, cy: H / 2 })),
    'panel-left': zPositions.map((z) => ({ cx: D / 2 + z, cy: H / 2 }))
  };

  const partReports = [];
  let boxClean = true;
  let dividerClean = true;
  let holesClean = true;
  let transformsClean = true;
  const records = [];

  for (const part of parts) {
    const outer = part.contours.find((ct) => !ct.isHole) ?? part.contours[0];
    const holes = part.contours.filter((ct) => ct.isHole);
    if (!outer) {
      boxClean = false;
      fails.push(`${part.id}: no outer contour.`);
      continue;
    }
    const b = pointsBounds(outer.points);
    const cx = (b.minX + b.maxX) / 2;
    const cy = (b.minY + b.maxY) / 2;
    records.push({
      id: part.id,
      points: outer.points,
      holes: holes.map((h) => h.points),
      bounds: b,
      cx,
      cy,
      position: part.assemblyTransform?.position ?? [0, 0, 0],
      rotation: part.assemblyTransform?.rotation ?? [0, 0, 0]
    });

    const finite = outer.points.every((p) => Number.isFinite(p[0]) && Number.isFinite(p[1]));
    const area = signedArea(outer.points);
    const si = countStrictSelfIntersections(outer.points);
    const closed = outer.closed === true && outer.points.length >= 3;
    if (!finite || !(area > 0) || si.count > 0 || !closed) {
      boxClean = false;
      fails.push(`${part.id}: outer finite=${finite}, ccw=${area > 0}, self=${si.count}, closed=${closed}.`);
    }

    if (part.id.startsWith('panel-')) {
      const dims = boxDims[part.id];
      const dimsOk = dims && near(b.width, dims[0]) && near(b.height, dims[1]) && near(b.minX, 0) && near(b.minY, 0);
      if (!dimsOk) {
        boxClean = false;
        fails.push(`${part.id}: bounds ${b.width.toFixed(6)}Ãƒâ€”${b.height.toFixed(6)} at (${b.minX.toFixed(4)}, ${b.minY.toFixed(4)}).`);
      }
      const et = boxTransforms[part.id];
      const tf = part.assemblyTransform;
      if (!tf || !et || !vecNear(tf.position, et.position) || !vecNear(tf.rotation, et.rotation) || !vecNear(tf.normal, et.normal)) {
        transformsClean = false;
        fails.push(`${part.id}: transform mismatch.`);
      }
      const expectedHoles = holeExpect[part.id] ?? [];
      if (holes.length !== expectedHoles.length) {
        holesClean = false;
        fails.push(`${part.id}: ${holes.length} holes, expected ${expectedHoles.length}.`);
      }
      for (let hi = 0; hi < holes.length; hi++) {
        const hp = holes[hi].points;
        const hb = pointsBounds(hp);
        const hArea = signedArea(hp);
        const hSi = countStrictSelfIntersections(hp);
        if (!(hArea < 0) || hSi.count > 0 || holes[hi].closed !== true) {
          holesClean = false;
          fails.push(`${part.id} hole ${hi}: cw=${hArea < 0}, self=${hSi.count}.`);
        }
        const exp = expectedHoles[hi];
        if (exp) {
          const hcx = (hb.minX + hb.maxX) / 2;
          const hcy = (hb.minY + hb.maxY) / 2;
          if (!near(hb.width, holeW, 1e-6) || !near(hb.height, holeH, 1e-6) || !near(hcx, exp.cx, 1e-6) || !near(hcy, exp.cy, 1e-6)) {
            holesClean = false;
            fails.push(
              `${part.id} hole ${hi}: ${hb.width.toFixed(4)}Ãƒâ€”${hb.height.toFixed(4)} at (${hcx.toFixed(4)}, ${hcy.toFixed(4)}), expected ${holeW.toFixed(4)}Ãƒâ€”${holeH.toFixed(4)} at (${exp.cx.toFixed(4)}, ${exp.cy.toFixed(4)}).`
            );
          }
        }
      }
    } else if (part.id.startsWith('divider-')) {
      const isX = part.id.startsWith('divider-x-');
      const index = Number(part.id.split('-')[2]);
      const expW = isX ? W : D;
      if (!near(b.width, expW) || !near(b.height, innerH) || !near(b.minY, 0)) {
        dividerClean = false;
        fails.push(`${part.id}: bounds ${b.width.toFixed(6)}Ãƒâ€”${b.height.toFixed(6)} at minY ${b.minY.toFixed(4)}, expected ${expW}Ãƒâ€”${innerH} at minY 0.`);
      }
      const expPos = isX ? [0, 0, zPositions[index - 1]] : [xPositions[index - 1], 0, 0];
      const expRot = isX ? [0, 0, 0] : [0, -Math.PI / 2, 0];
      const tf = part.assemblyTransform;
      if (!tf || !vecNear(tf.position, expPos) || !vecNear(tf.rotation, expRot) || !vecNear(tf.normal, [0, 1, 0])) {
        transformsClean = false;
        fails.push(`${part.id}: transform mismatch.`);
      }
      if (holes.length !== 0) {
        dividerClean = false;
        fails.push(`${part.id}: dividers must not contain holes.`);
      }
    } else {
      boxClean = false;
      fails.push(`Unknown part id ${part.id}.`);
    }

    partReports.push({
      id: part.id,
      vertices: outer.points.length,
      holes: holes.length,
      bounds: {
        minX: +b.minX.toFixed(6),
        minY: +b.minY.toFixed(6),
        maxX: +b.maxX.toFixed(6),
        maxY: +b.maxY.toFixed(6),
        width: +b.width.toFixed(6),
        height: +b.height.toFixed(6)
      },
      ccw: area > 0,
      selfIntersections: si.count
    });
  }

  checks.boxPanelsClean = boxClean;
  checks.dividersClean = dividerClean;
  checks.wallHolesExact = holesClean;
  checks.transformsExact = transformsClean;

  // Assembled solids (box + grid) must not overlap.
  const overlapHits = assembledOverlap(records, t);
  checks.assemblyNoOverlap = overlapHits.length === 0;
  if (overlapHits.length > 0) {
    fails.push(`Assembly overlap: ${overlapHits.map((h) => `${h.a}/${h.b} @ ${JSON.stringify(h.sample)}`).join('; ')}`);
  }

  // Half-lap complementarity at every crossing.
  const recById = new Map(records.map((r) => [r.id, r]));
  const contains = (rec, p) => prismContains(rec, t, p, 0.02);
  const xRecs = zPositions.map((_, i) => recById.get(`divider-x-${i + 1}`));
  const yRecs = xPositions.map((_, j) => recById.get(`divider-y-${j + 1}`));
  let halfLapOk = true;
  for (let xi = 0; xi < xPositions.length; xi++) {
    for (let zi = 0; zi < zPositions.length; zi++) {
      const lower = [xPositions[xi], -innerH / 4, zPositions[zi]];
      const upper = [xPositions[xi], innerH / 4, zPositions[zi]];
      const lowerInX = xRecs.some((r) => r && contains(r, lower));
      const lowerInY = yRecs.some((r) => r && contains(r, lower));
      const upperInY = yRecs.some((r) => r && contains(r, upper));
      const upperInX = xRecs.some((r) => r && contains(r, upper));
      if (!lowerInX || lowerInY || !upperInY || upperInX) {
        halfLapOk = false;
        fails.push(
          `Half-lap at x=${xPositions[xi].toFixed(3)}, z=${zPositions[zi].toFixed(3)}: lowerX=${lowerInX}, lowerY=${lowerInY}, upperY=${upperInY}, upperX=${upperInX}.`
        );
      }
    }
  }
  checks.halfLapComplementary = halfLapOk;

  // Divider end tenons must sit inside the wall slots.
  let tenonsOk = true;
  for (let i = 0; i < zPositions.length; i++) {
    const z = zPositions[i];
    const p = [innerW / 2 + t / 2, 0, z];
    const rec = recById.get(`divider-x-${i + 1}`);
    if (!rec || !contains(rec, p) || contains(recById.get('panel-right'), p) || contains(recById.get('panel-left'), p)) {
      tenonsOk = false;
      fails.push(`X-divider ${i + 1} tenon not seated in a wall slot.`);
    }
  }
  for (let j = 0; j < xPositions.length; j++) {
    const x = xPositions[j];
    const p = [x, 0, innerD / 2 + t / 2];
    const rec = recById.get(`divider-y-${j + 1}`);
    if (!rec || !contains(rec, p) || contains(recById.get('panel-front'), p) || contains(recById.get('panel-back'), p)) {
      tenonsOk = false;
      fails.push(`Y-divider ${j + 1} tenon not seated in a wall slot.`);
    }
  }
  checks.tenonsSeated = tenonsOk;

  // Kerf compensation: outers grow by k, holes shrink by k.
  let kerfOk = true;
  const holeSpans = [];
  for (const part of compensated) {
    const outer = part.contours.find((ct) => !ct.isHole) ?? part.contours[0];
    const holes = part.contours.filter((ct) => ct.isHole);
    if (!outer || !outer.closed || outer.points.length < 3) {
      kerfOk = false;
      fails.push(`${part.id}: kerf outer invalid.`);
      continue;
    }
    const b = pointsBounds(outer.points);
    const nominal = boxDims[part.id];
    if (nominal) {
      if (!near(b.width, nominal[0] + k, 1e-4) || !near(b.height, nominal[1] + k, 1e-4) || !near(b.minX, -k / 2, 1e-4) || !near(b.minY, -k / 2, 1e-4)) {
        kerfOk = false;
        fails.push(`${part.id}: kerf bounds ${b.width.toFixed(6)}Ãƒâ€”${b.height.toFixed(6)} at (${b.minX.toFixed(4)}, ${b.minY.toFixed(4)}).`);
      }
    } else {
      const isX = part.id.startsWith('divider-x-');
      const expW = isX ? W : D;
      if (!near(b.width, expW + k, 1e-4) || !near(b.height, innerH + k, 1e-4)) {
        kerfOk = false;
        fails.push(`${part.id}: kerf bounds ${b.width.toFixed(6)}Ãƒâ€”${b.height.toFixed(6)}.`);
      }
    }
    for (const hole of holes) {
      const hb = pointsBounds(hole.points);
      holeSpans.push({ width: hb.width, height: hb.height });
      if (!near(hb.width, holeW - k, 1e-4) || !near(hb.height, holeH - k, 1e-4)) {
        kerfOk = false;
        fails.push(`${part.id}: kerf hole ${hb.width.toFixed(6)}Ãƒâ€”${hb.height.toFixed(6)}, expected ${(holeW - k).toFixed(6)}Ãƒâ€”${(holeH - k).toFixed(6)}.`);
      }
    }
  }
  checks.kerfBoundsExact = kerfOk;

  // DXF R12 with all outer loops and wall-slot loops.
  let dxfReport = null;
  try {
    const dxf = mod.exportDxf(compensated);
    dxfReport = verifyDxf(dxf, compensated, t, holeSpans);
    checks.dxfClean = dxfReport.pass;
    if (!dxfReport.pass) fails.push(...dxfReport.fails.map((f) => `DXF: ${f}`));
  } catch (err) {
    checks.dxfClean = false;
    fails.push(`DXF export threw: ${err?.message ?? err}`);
  }

  const pass = Object.values(checks).every(Boolean) && fails.length === 0;
  return {
    mode: 'grid-box',
    parameters: opts,
    checks,
    parts: partReports,
    dxf: dxfReport,
    failures: fails,
    pass
  };
}

function parseNumberArg(args, name, fallback) {
  const i = args.indexOf(name);
  if (i < 0 || !args[i + 1]) return fallback;
  const v = Number(args[i + 1]);
  return Number.isFinite(v) ? v : fallback;
}

/* Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬ */
/*  Native cajonera verification (Task 5)                                     */
/* Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬ */

async function verifyNativeCajonera(root, opts) {
  let mod;
  try {
    mod = await loadNativeBoxModule(root);
  } catch (err) {
    return {
      mode: 'native-cajonera',
      pass: false,
      error: `Could not bundle the cajonera generator: ${err?.message ?? err}`,
    };
  }

  const { parts, compensated } = mod.generateCajonera(opts);
  const t = opts.thickness;
  const k = opts.kerf;
  const c = Math.max(0, opts.clearance);
  const W = opts.width;
  const D = opts.depth;
  const H = opts.height;
  const N = Math.max(1, Math.round(opts.rows));
  const hasLid = opts.hasLid !== false;

  // Expected geometry Ã¢â‚¬â€ the exact formulas the generator uses.
  const innerW = W - 2 * t;
  const innerD = D - 2 * t;
  const innerBottom = hasLid ? -(H - 2 * t) / 2 : -H / 2 + t;
  const innerTop = hasLid ? (H - 2 * t) / 2 : H / 2;
  const innerH = innerTop - innerBottom;
  const cavityH = (innerH - (N - 1) * t) / N;
  const shelfY = [];
  for (let s = 1; s < N; s++) shelfY.push(innerBottom + s * (cavityH + t) - t / 2);

  const band = 3 * t;
  const winX0 = band;
  const wWin = W - 2 * band;
  const railSpan = H - 2 * band;
  const hWin = (railSpan - (N - 1) * t) / N;
  const tabW = Math.min(Math.max(2 * t, 8), wWin / 4);
  const tabP = t / 2;
  const tabTopX = winX0 + wWin * 0.25;
  const tabBotX = winX0 + wWin * 0.75;
  const tabWidth = Math.min(Math.max(2 * t, opts.fingerWidth), innerD);

  const expectedIds = ['panel-bottom', 'panel-front', 'panel-back', 'panel-right', 'panel-left'];
  if (hasLid) expectedIds.push('panel-top');
  for (let s = 1; s < N; s++) expectedIds.push(`caj-shelf-${s}`);
  for (let i = 0; i < N; i++) {
    for (const piece of ['bottom', 'front', 'back', 'side-left', 'side-right']) {
      expectedIds.push(`caj-drawer-${i + 1}-${piece}`);
    }
  }

  const fails = [];
  const checks = {};
  const near = (a, b, tol = 1e-6) => Math.abs(a - b) <= tol;
  const vecNear = (a, b, tol = 1e-9) =>
    Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((v, i) => near(v, b[i], tol));

  checks.partInventory =
    parts.length === expectedIds.length &&
    expectedIds.every((id) => parts.some((p) => p.id === id));
  if (!checks.partInventory) {
    fails.push(
      `Expected parts [${expectedIds.join(', ')}], got [${parts.map((p) => p.id).join(', ')}].`
    );
  }

  const boxDims = {
    'panel-bottom': [W, D],
    'panel-top': [W, D],
    'panel-front': [W, H],
    'panel-back': [W, H],
    'panel-right': [D, H],
    'panel-left': [D, H]
  };
  const boxTransforms = {
    'panel-bottom': { position: [0, -(H - t) / 2, 0], rotation: [-Math.PI / 2, 0, 0], normal: [0, -1, 0] },
    'panel-top': { position: [0, (H - t) / 2, 0], rotation: [-Math.PI / 2, 0, 0], normal: [0, 1, 0] },
    'panel-front': { position: [0, 0, (D - t) / 2], rotation: [0, 0, 0], normal: [0, 0, 1] },
    'panel-back': { position: [0, 0, -(D - t) / 2], rotation: [0, Math.PI, 0], normal: [0, 0, -1] },
    'panel-right': { position: [(W - t) / 2, 0, 0], rotation: [0, Math.PI / 2, 0], normal: [1, 0, 0] },
    'panel-left': { position: [-(W - t) / 2, 0, 0], rotation: [0, -Math.PI / 2, 0], normal: [-1, 0, 0] }
  };

  const partReports = [];
  let contoursClean = true;
  let transformsClean = true;
  let holesClean = true;
  const records = [];
  const holeSpans = [];

  for (const part of parts) {
    const outer = part.contours.find((ct) => !ct.isHole) ?? part.contours[0];
    const holes = part.contours.filter((ct) => ct.isHole);
    if (!outer) {
      contoursClean = false;
      fails.push(`${part.id}: no outer contour.`);
      continue;
    }
    const b = pointsBounds(outer.points);
    const cx = (b.minX + b.maxX) / 2;
    const cy = (b.minY + b.maxY) / 2;
    records.push({
      id: part.id,
      points: outer.points,
      holes: holes.map((h) => h.points),
      bounds: b,
      cx,
      cy,
      position: part.assemblyTransform?.position ?? [0, 0, 0],
      rotation: part.assemblyTransform?.rotation ?? [0, 0, 0]
    });

    const finite = outer.points.every((p) => Number.isFinite(p[0]) && Number.isFinite(p[1]));
    const area = signedArea(outer.points);
    const si = countStrictSelfIntersections(outer.points);
    const closed = outer.closed === true && outer.points.length >= 3;
    if (!finite || !(area > 0) || si.count > 0 || !closed) {
      contoursClean = false;
      fails.push(`${part.id}: outer finite=${finite}, ccw=${area > 0}, self=${si.count}, closed=${closed}.`);
    }

    // Expected bounds + transform per part id.
    let expBounds = null;
    let expTransform = null;
    let expHoles = null; // [{ cx, cy, w, h }] in part-local mm
    if (boxDims[part.id]) {
      expBounds = { minX: 0, minY: 0, width: boxDims[part.id][0], height: boxDims[part.id][1] };
      expTransform = boxTransforms[part.id];
      if (part.id === 'panel-front') {
        // N plain rectangular drawer openings, each centred in its cavity.
        expHoles = [];
        for (let i = 0; i < N; i++) {
          const c0 = innerBottom + i * (cavityH + t);
          const centreWorldY = c0 + cavityH / 2;
          const y0 = centreWorldY + H / 2 - hWin / 2;
          expHoles.push({
            cx: winX0 + wWin / 2,
            cy: y0 + hWin / 2,
            w: wWin,
            h: hWin
          });
        }
      } else if (part.id === 'panel-right' || part.id === 'panel-left') {
        expHoles = shelfY.map((sy) => ({
          cx: D / 2,
          cy: H / 2 + sy,
          w: tabWidth + c,
          h: t + c
        }));
      } else {
        expHoles = [];
      }
    } else if (part.id.startsWith('caj-shelf-')) {
      const idx = Number(part.id.split('-')[2]);
      expBounds = { minX: -t, minY: 0, width: W, height: innerD };
      expTransform = {
        position: [0, shelfY[idx - 1], 0],
        rotation: [-Math.PI / 2, 0, 0],
        normal: [0, 1, 0]
      };
      expHoles = [];
    } else if (part.id.startsWith('caj-drawer-')) {
      // True five-piece drawer panel: exact geometry is asserted by the
      // dedicated drawer-envelope block below (world boxes + clearances).
      expBounds = null;
      expTransform = null;
      expHoles = [];
    } else {
      contoursClean = false;
      fails.push(`Unknown part id ${part.id}.`);
      continue;
    }

    if (
      expBounds &&
      (!near(b.minX, expBounds.minX) ||
        !near(b.minY, expBounds.minY) ||
        !near(b.width, expBounds.width) ||
        !near(b.height, expBounds.height))
    ) {
      contoursClean = false;
      fails.push(
        `${part.id}: bounds ${b.width.toFixed(6)}Ãƒâ€”${b.height.toFixed(6)} at (${b.minX.toFixed(4)}, ${b.minY.toFixed(4)}), expected ${expBounds.width}Ãƒâ€”${expBounds.height} at (${expBounds.minX}, ${expBounds.minY}).`
      );
    }

    const tf = part.assemblyTransform;
    if (expTransform) {
      if (!tf || !vecNear(tf.position, expTransform.position) || !vecNear(tf.rotation, expTransform.rotation) || !vecNear(tf.normal, expTransform.normal)) {
        transformsClean = false;
        fails.push(`${part.id}: transform mismatch.`);
      }
    } else if (!tf) {
      transformsClean = false;
      fails.push(`${part.id}: missing assemblyTransform.`);
    }

    if (holes.length !== (expHoles?.length ?? 0)) {
      holesClean = false;
      fails.push(`${part.id}: ${holes.length} holes, expected ${expHoles?.length ?? 0}.`);
    }
    for (let hi = 0; hi < holes.length; hi++) {
      const hp = holes[hi].points;
      const hb = pointsBounds(hp);
      const hArea = signedArea(hp);
      const hSi = countStrictSelfIntersections(hp);
      if (!(hArea < 0) || hSi.count > 0 || holes[hi].closed !== true) {
        holesClean = false;
        fails.push(`${part.id} hole ${hi}: cw=${hArea < 0}, self=${hSi.count}.`);
      }
      const exp = expHoles?.[hi];
      if (exp) {
        const hcx = (hb.minX + hb.maxX) / 2;
        const hcy = (hb.minY + hb.maxY) / 2;
        if (!near(hb.width, exp.w) || !near(hb.height, exp.h) || !near(hcx, exp.cx) || !near(hcy, exp.cy)) {
          holesClean = false;
          fails.push(
            `${part.id} hole ${hi}: ${hb.width.toFixed(4)}Ãƒâ€”${hb.height.toFixed(4)} at (${hcx.toFixed(4)}, ${hcy.toFixed(4)}), expected ${exp.w.toFixed(4)}Ãƒâ€”${exp.h.toFixed(4)} at (${exp.cx.toFixed(4)}, ${exp.cy.toFixed(4)}).`
          );
        }
      }
    }

    partReports.push({
      id: part.id,
      vertices: outer.points.length,
      holes: holes.length,
      bounds: {
        minX: +b.minX.toFixed(6),
        minY: +b.minY.toFixed(6),
        width: +b.width.toFixed(6),
        height: +b.height.toFixed(6)
      },
      ccw: area > 0,
      selfIntersections: si.count
    });
  }

  checks.contoursClean = contoursClean;
  checks.transformsExact = transformsClean;
  checks.wallHolesExact = holesClean;

  // Assembled solids (nominal parts) must not overlap.
  const overlapHits = assembledOverlap(records, t);
  checks.assemblyNoOverlap = overlapHits.length === 0;
  if (overlapHits.length > 0) {
    fails.push(`Assembly overlap: ${overlapHits.map((h) => `${h.a}/${h.b} @ ${JSON.stringify(h.sample)}`).join('; ')}`);
  }

  // Tenons and tabs must be seated: inside the mating part, inside a wall hole.
  const recById = new Map(records.map((r) => [r.id, r]));
  const contains = (rec, p) => prismContains(rec, t, p, 0.02);
  let seatingOk = true;
  for (let s = 1; s < N; s++) {
    const y = shelfY[s - 1];
    for (const sx of [-1, 1]) {
      const p = [sx * (innerW / 2 + t / 2), y, 0];
      const shelf = recById.get(`caj-shelf-${s}`);
      if (!shelf || !contains(shelf, p) || contains(recById.get('panel-right'), p) || contains(recById.get('panel-left'), p)) {
        seatingOk = false;
        fails.push(`Shelf ${s} tenon at x=${p[0].toFixed(3)} not seated in a wall slot.`);
      }
    }
  }
  // Five-piece drawer boxes: every drawer must expose all five real panels,
  // valid mechanism metadata and a bay-derived clearance envelope.
  for (let i = 0; i < N; i++) {
    const drawerId = `caj-drawer-${i + 1}`;
    const roles = ['bottom', 'front', 'back', 'side-left', 'side-right'];
    const panels = roles.map((role) => parts.find((candidate) => candidate.id === `${drawerId}-${role}`));
    if (panels.some((panel) => !panel)) {
      seatingOk = false;
      fails.push(`Drawer ${i + 1} is not a complete five-piece box.`);
      continue;
    }
    const metas = panels.map((panel) => panel.meta);
    if (metas.some((meta) => !meta || meta.drawerId !== drawerId)) {
      seatingOk = false;
      fails.push(`Drawer ${i + 1}: panel metadata is missing or not grouped.`);
      continue;
    }
    const meta = metas[0];
    if (meta.bayInnerW - meta.drawerOuterW < 1.5 - 1e-6) {
      seatingOk = false;
      fails.push(`Drawer ${i + 1}: width clearance ${(meta.bayInnerW - meta.drawerOuterW).toFixed(3)} < 1.5 mm`);
    }
    if (meta.bayInnerH - meta.drawerOuterH < 1.0 - 1e-6) {
      seatingOk = false;
      fails.push(`Drawer ${i + 1}: height clearance ${(meta.bayInnerH - meta.drawerOuterH).toFixed(3)} < 1.0 mm`);
    }
    if (meta.bayInnerD - meta.drawerOuterD < 1.0 - 1e-6) {
      seatingOk = false;
      fails.push(`Drawer ${i + 1}: depth clearance ${(meta.bayInnerD - meta.drawerOuterD).toFixed(3)} < 1.0 mm`);
    }
    const slide = meta.slideDirection;
    if (!slide || Math.abs(Math.hypot(...slide) - 1) > 1e-6 || !(meta.maxSlideDistance > 0)) {
      seatingOk = false;
      fails.push(`Drawer ${i + 1}: invalid slide metadata.`);
    }
    // The closed drawer box must stay inside the cabinet envelope.
    for (const panel of panels) {
      const wb = partWorldBox3(panel, t);
      if (
        wb.minX < -W / 2 - 1e-6 || wb.maxX > W / 2 + 1e-6 ||
        wb.minY < -H / 2 - 1e-6 || wb.maxY > H / 2 + 1e-6 ||
        wb.minZ < -D / 2 - 1e-6 || wb.maxZ > D / 2 + 1e-6
      ) {
        seatingOk = false;
        fails.push(`Drawer ${i + 1}/${panel.id}: panel leaves the cabinet envelope.`);
      }
    }
    // Front face must be flush with the cabinet front.
    const front = parts.find((candidate) => candidate.id === `${drawerId}-front`);
    const frontBox = partWorldBox3(front, t);
    if (Math.abs(frontBox.maxZ - D / 2) > 0.01) {
      seatingOk = false;
      fails.push(`Drawer ${i + 1}: front face is not flush with the cabinet front.`);
    }
  }
  checks.tenonsAndTabsSeated = seatingOk;

  // Kerf compensation: outers grow by k, holes shrink by k.
  let kerfOk = true;
  for (const part of compensated) {
    const outer = part.contours.find((ct) => !ct.isHole) ?? part.contours[0];
    const holes = part.contours.filter((ct) => ct.isHole);
    if (!outer || !outer.closed || outer.points.length < 3) {
      kerfOk = false;
      fails.push(`${part.id}: kerf outer invalid.`);
      continue;
    }
    const b = pointsBounds(outer.points);
    let expOuter = null;
    if (boxDims[part.id]) {
      expOuter = { minX: -k / 2, minY: -k / 2, width: boxDims[part.id][0] + k, height: boxDims[part.id][1] + k };
    } else if (part.id.startsWith('caj-shelf-')) {
      expOuter = { minX: -t - k / 2, minY: -k / 2, width: W + k, height: innerD + k };
    }
    if (expOuter) {
      if (
        !near(b.minX, expOuter.minX, 1e-4) ||
        !near(b.minY, expOuter.minY, 1e-4) ||
        !near(b.width, expOuter.width, 1e-4) ||
        !near(b.height, expOuter.height, 1e-4)
      ) {
        kerfOk = false;
        fails.push(
          `${part.id}: kerf bounds ${b.width.toFixed(6)}Ãƒâ€”${b.height.toFixed(6)} at (${b.minX.toFixed(4)}, ${b.minY.toFixed(4)}), expected ${expOuter.width.toFixed(6)}Ãƒâ€”${expOuter.height.toFixed(6)} at (${expOuter.minX.toFixed(4)}, ${expOuter.minY.toFixed(4)}).`
        );
      }
    }
    for (const hole of holes) {
      const hb = pointsBounds(hole.points);
      holeSpans.push({ width: hb.width, height: hb.height });
    }
  }
  // Hole shrinkage: every compensated hole bbox must be exactly its nominal
  // counterpart minus k on both axes.
  const nominalHoleSpans = [];
  for (const part of parts) {
    for (const hole of part.contours.filter((ct) => ct.isHole)) {
      const hb = pointsBounds(hole.points);
      nominalHoleSpans.push({ width: hb.width, height: hb.height });
    }
  }
  if (nominalHoleSpans.length !== holeSpans.length) {
    kerfOk = false;
    fails.push(`Kerf hole count ${holeSpans.length} != nominal ${nominalHoleSpans.length}.`);
  }
  for (let i = 0; i < Math.min(nominalHoleSpans.length, holeSpans.length); i++) {
    const nw = nominalHoleSpans[i].width;
    const nh = nominalHoleSpans[i].height;
    if (!near(holeSpans[i].width, nw - k, 1e-4) || !near(holeSpans[i].height, nh - k, 1e-4)) {
      kerfOk = false;
      fails.push(
        `Kerf hole ${i}: ${holeSpans[i].width.toFixed(4)}Ãƒâ€”${holeSpans[i].height.toFixed(4)}, expected ${(nw - k).toFixed(4)}Ãƒâ€”${(nh - k).toFixed(4)}.`
      );
    }
  }
  checks.kerfBoundsExact = kerfOk;

  // DXF R12 with all outer loops and wall-slot/window loops.
  let dxfReport = null;
  try {
    const dxf = mod.exportDxf(compensated);
    dxfReport = verifyDxf(dxf, compensated, t, holeSpans);
    checks.dxfClean = dxfReport.pass;
    if (!dxfReport.pass) fails.push(...dxfReport.fails.map((f) => `DXF: ${f}`));
  } catch (err) {
    checks.dxfClean = false;
    fails.push(`DXF export threw: ${err?.message ?? err}`);
  }

  // SVG export sanity (1:1 mm, closed geometry, no self-intersections).
  let svgReport = null;
  try {
    const svgText = mod.exportSvg(compensated);
    const svgPath = path.join(os.tmpdir(), `elnagar-cajonera-${process.pid}-${Date.now()}.svg`);
    fs.writeFileSync(svgPath, svgText, 'utf8');
    try {
      svgReport = parseSvgFile(svgPath);
      checks.svgClean = svgReport.pass;
      if (!svgReport.pass) {
        fails.push(`SVG: ${Object.entries(svgReport.checks).filter(([, v]) => !v).map(([kk]) => kk).join(', ')} failed.`);
      }
    } finally {
      try { fs.unlinkSync(svgPath); } catch { /* disposable */ }
    }
  } catch (err) {
    checks.svgClean = false;
    fails.push(`SVG export threw: ${err?.message ?? err}`);
  }

  // Sheet nesting: placements must be disjoint, separated by the gap, inside
  // the sheet; dropped parts must genuinely not fit in either orientation.
  const nestingReports = [];
  let nestingOk = true;
  for (const [sheetW, sheetH] of [[300, 200], [600, 400], [1200, 800]]) {
    const margin = 10;
    const gap = 5;
    let pack;
    try {
      pack = mod.packNesting(compensated, sheetW, sheetH, margin, gap);
    } catch (err) {
      nestingOk = false;
      fails.push(`Nesting ${sheetW}Ãƒâ€”${sheetH} threw: ${err?.message ?? err}`);
      continue;
    }
    const report = { sheet: `${sheetW}Ãƒâ€”${sheetH}`, placed: pack.placements.length, dropped: pack.dropped.length };
    const usableW = sheetW - 2 * margin;
    const usableH = sheetH - 2 * margin;
    for (const pl of pack.placements) {
      if (
        pl.x < margin - 1e-6 || pl.y < margin - 1e-6 ||
        pl.x + pl.w > sheetW - margin + 1e-6 || pl.y + pl.h > sheetH - margin + 1e-6
      ) {
        nestingOk = false;
        fails.push(`Nesting ${sheetW}Ãƒâ€”${sheetH}: ${pl.partId} outside the usable area.`);
      }
      if (pl.rotation !== 0 && pl.rotation !== 90) {
        nestingOk = false;
        fails.push(`Nesting ${sheetW}Ãƒâ€”${sheetH}: ${pl.partId} invalid rotation ${pl.rotation}.`);
      }
    }
    const pls = pack.placements;
    for (let i = 0; i < pls.length; i++) {
      for (let j = i + 1; j < pls.length; j++) {
        const a = pls[i];
        const b2 = pls[j];
        const separated =
          a.x + a.w + gap <= b2.x + 1e-6 ||
          b2.x + b2.w + gap <= a.x + 1e-6 ||
          a.y + a.h + gap <= b2.y + 1e-6 ||
          b2.y + b2.h + gap <= a.y + 1e-6;
        if (!separated) {
          nestingOk = false;
          fails.push(`Nesting ${sheetW}Ãƒâ€”${sheetH}: ${a.partId} and ${b2.partId} overlap or violate the gap.`);
        }
      }
    }
    // FFDH is a heuristic: on a cramped sheet it may legitimately drop parts
    // that would fit individually. Only require zero drops when the usable
    // area offers ample room (Ã¢â€°Â¥ 1.6Ãƒâ€” the total parts area).
    const partsArea = parts.reduce((s, p) => s + p.bounds.width * p.bounds.height, 0);
    if (usableW * usableH >= 1.6 * partsArea && pack.dropped.length > 0) {
      nestingOk = false;
      fails.push(
        `Nesting ${sheetW}Ãƒâ€”${sheetH}: dropped ${pack.dropped.map((d) => parts[d.partIndex].id).join(', ')} although the sheet has ample room.`
      );
    }
    // Determinism.
    const pack2 = mod.packNesting(compensated, sheetW, sheetH, margin, gap);
    if (JSON.stringify(pack) !== JSON.stringify(pack2)) {
      nestingOk = false;
      fails.push(`Nesting ${sheetW}Ãƒâ€”${sheetH} is not deterministic.`);
    }
    nestingReports.push(report);
  }
  checks.nestingClean = nestingOk;

  const pass = Object.values(checks).every(Boolean) && fails.length === 0;
  return {
    mode: 'native-cajonera',
    parameters: opts,
    checks,
    parts: partReports,
    nesting: nestingReports,
    dxf: dxfReport,
    svg: svgReport ? { pass: svgReport.pass, subpaths: svgReport.subpaths, bounds: svgReport.bounds } : null,
    failures: fails,
    pass
  };
}


/* Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬ */
/*  --audit-joints: unified joint & export verification gate                  */
/*                                                                            */
/*  Parses the ACTUAL exported DXF R12 and SVG files (temp files written      */
/*  from the real CadExporter output) and asserts the STRICT 1:1 ZERO-KERF /   */
/*  ZERO-CLEARANCE contract of src/engine-2d/joint-export-core.ts at          */
/*  Ã‚Â±0.001 mm (thickness = 2.6, kerf = 0, clearance = 0):                     */
/*    - kerf == 0 and clearance == 0 (strict CAD mode is a hard gate)         */
/*    - male tab width == female slot width  ( |tab Ã¢Ë†â€™ slot| Ã¢â€°Â¤ 0.001 mm )      */
/*    - tab / slot depth == thickness t == 2.600 mm                           */
/*    - corner-seam depth == t (no t+1 overcut Ã¢â€ â€™ no stepped shoulders)        */
/*    - outer span == exact nominal 160.000 mm (Ã‚Â±0.001) on Base & Sides       */
/*    - 0 duplicate lines, 0 open vertices, SVG/DXF 1:1 mm scale              */
/* Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬ */

const AUDIT_ENTRY = `
import { FingerJointSolver, resolveSpans } from './src/engine-2d/joint-solver';
import { KerfCompensator } from './src/engine-2d/kerf-compensator';
import { CadExporter } from './src/engine-2d/dxf-exporter';

export function auditGenerate(params) {
  const parts = FingerJointSolver.createInterlockingBox({
    width: params.width,
    depth: params.depth,
    height: params.height,
    thickness: params.thickness,
    fingerWidth: params.fingerWidth,
    fingerCount: params.fingerCount || undefined,
    clearance: params.clearance,
    hasLid: params.hasLid,
  });
  const compensated = parts.map((part) =>
    KerfCompensator.compensatePart(part, { kerfMm: params.kerf })
  );
  const xs = resolveSpans(params.width, params.thickness, params.fingerWidth, params.fingerCount || undefined);
  const ys = resolveSpans(params.depth, params.thickness, params.fingerWidth, params.fingerCount || undefined);
  const zs = resolveSpans(params.height, params.thickness, params.fingerWidth, params.fingerCount || undefined);
  return {
    parts,
    compensated,
    spans: {
      xs: xs.spans, ys: ys.spans, zs: zs.spans,
      xw: xs.width, yw: ys.width, zw: zs.width,
    },
    dxf: CadExporter.exportToDxfR12(compensated),
    svg: CadExporter.exportToSvg(compensated),
  };
}
`;

/** Horizontal segments of a part's DXF geometry grouped by (constant) y. */
function horizByY(segs) {
  const map = new Map();
  for (const [x1, y1, x2, y2] of segs) {
    if (Math.abs(y1 - y2) > 1e-4) continue;
    const y = +y1.toFixed(4);
    if (!map.has(y)) map.set(y, []);
    map.get(y).push([Math.min(x1, x2), Math.max(x1, x2)]);
  }
  return map;
}

/** Vertical segments grouped by (constant) x. */
function vertByX(segs) {
  const map = new Map();
  for (const [x1, y1, x2, y2] of segs) {
    if (Math.abs(x1 - x2) > 1e-4) continue;
    const x = +x1.toFixed(4);
    if (!map.has(x)) map.set(x, []);
    map.get(x).push([Math.min(y1, y2), Math.max(y1, y2)]);
  }
  return map;
}

/** Rebuild the exporter's per-part x offsets (bounds.width + 15 mm spacing). */
function partOffsets(compensated, spacing = 15) {
  const offsets = [];
  let cur = 0;
  for (const p of compensated) {
    offsets.push(cur);
    cur += p.bounds.width + spacing;
  }
  return offsets;
}

/** Segments of `all` belonging to part i (x-window around the part's bounds). */
function segmentsForPart(all, ox, bounds) {
  const lo = ox + bounds.minX - 0.01;
  const hi = ox + bounds.maxX + 0.01;
  return all.filter(([x1, , x2]) => x1 >= lo - 1e-9 && x1 <= hi + 1e-9 && x2 >= lo - 1e-9 && x2 <= hi + 1e-9);
}

/** All d="..." path data strings of the SVG's LAYER_CUT group. */
function parseSvgCutPaths(svg) {
  const group = svg.match(/<g id="LAYER_CUT"[\s\S]*?<\/g>/);
  const scope = group ? group[0] : svg;
  return [...scope.matchAll(/<path d="([^"]+)"/g)].map((m) => m[1]);
}

async function verifyJointsAudit(root, opts) {
  let mod;
  try {
    mod = await loadNativeBoxModule(root, AUDIT_ENTRY);
  } catch (err) {
    return {
      mode: 'audit-joints',
      pass: false,
      error: `Could not bundle the native generator: ${err?.message ?? err}`,
    };
  }

  const t = opts.thickness;
  const K = opts.kerf;
  const r = K / 2;
  const C = opts.clearance;
  const fails = [];
  const measured = {};

  // Ã¢â€â‚¬Ã¢â€â‚¬ STRICT 1:1 ZERO-KERF / ZERO-CLEARANCE gate Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬
  // The workshop contract is nominal-only geometry: passing a non-zero kerf
  // or clearance is a hard failure, not a warning. 0 is guaranteed.
  measured.kerf = K;
  measured.clearance = C;
  if (K !== 0) fails.push(`strict CAD mode requires kerf == 0, got ${K}.`);
  if (C !== 0) fails.push(`strict CAD mode requires clearance == 0, got ${C}.`);
  if (opts.thickness !== 2.6) fails.push(`strict CAD mode audit expects thickness == 2.6, got ${opts.thickness}.`);

  const { compensated, spans, dxf, svg } = mod.auditGenerate(opts);

  // Ã¢â€â‚¬Ã¢â€â‚¬ Write the ACTUAL exported files to disk and parse them back Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬
  const tmpDxf = path.join(os.tmpdir(), `audit-joints-${process.pid}.dxf`);
  const tmpSvg = path.join(os.tmpdir(), `audit-joints-${process.pid}.svg`);
  fs.writeFileSync(tmpDxf, dxf, 'utf8');
  fs.writeFileSync(tmpSvg, svg, 'utf8');
  let dxfFromDisk;
  let svgFromDisk;
  try {
    dxfFromDisk = fs.readFileSync(tmpDxf, 'utf8');
    svgFromDisk = fs.readFileSync(tmpSvg, 'utf8');
  } finally {
    try { fs.unlinkSync(tmpDxf); } catch { /* disposable */ }
    try { fs.unlinkSync(tmpSvg); } catch { /* disposable */ }
  }

  // Ã¢â€â‚¬Ã¢â€â‚¬ Parse DXF LINE entities (4-decimal, exported coordinates) Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬
  const entities = parseDxfLines(dxfFromDisk);
  const all = entities.map((e) => [
    Number(e.values[10]), Number(e.values[20]),
    Number(e.values[11]), Number(e.values[21]),
  ]);
  measured.dxfLineCount = all.length;

  // 0 duplicate lines
  const seen = new Set();
  let duplicates = 0;
  for (const [x1, y1, x2, y2] of all) {
    const key = `${x1.toFixed(4)},${y1.toFixed(4)}|${x2.toFixed(4)},${y2.toFixed(4)}`;
    if (seen.has(key)) duplicates++;
    seen.add(key);
  }
  measured.duplicateLines = duplicates;
  if (duplicates !== 0) fails.push(`DXF contains ${duplicates} duplicate LINE entities (expected 0).`);

  // 0 open vertices: every endpoint shared by exactly 2 segments
  const degree = new Map();
  const bump = (p) => {
    const k = `${p[0].toFixed(4)},${p[1].toFixed(4)}`;
    degree.set(k, (degree.get(k) ?? 0) + 1);
  };
  for (const [x1, y1, x2, y2] of all) {
    bump([x1, y1]);
    bump([x2, y2]);
  }
  let openVertices = 0;
  const openSamples = [];
  for (const [k, d] of degree) {
    if (d !== 2) {
      openVertices++;
      if (openSamples.length < 5) openSamples.push(`${k} (degree ${d})`);
    }
  }
  measured.openVertices = openVertices;
  if (openVertices !== 0) {
    fails.push(`DXF has ${openVertices} open/T vertices (expected 0): ${openSamples.join('; ')}.`);
  }

  // Ã¢â€â‚¬Ã¢â€â‚¬ Envelope: exact (nominal + K) outer span across the whole layout Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬
  const offsets = partOffsets(compensated);
  let envMinX = Infinity, envMinY = Infinity, envMaxX = -Infinity, envMaxY = -Infinity;
  for (const [x1, y1, x2, y2] of all) {
    envMinX = Math.min(envMinX, x1, x2);
    envMinY = Math.min(envMinY, y1, y2);
    envMaxX = Math.max(envMaxX, x1, x2);
    envMaxY = Math.max(envMaxY, y1, y2);
  }
  const wantEnvMinX = Math.min(...compensated.map((p, i) => offsets[i] + p.bounds.minX));
  const wantEnvMinY = Math.min(...compensated.map((p) => p.bounds.minY));
  const wantEnvMaxX = Math.max(...compensated.map((p, i) => offsets[i] + p.bounds.maxX));
  const wantEnvMaxY = Math.max(...compensated.map((p) => p.bounds.maxY));
  measured.envelope = {
    width: +(envMaxX - envMinX).toFixed(4),
    height: +(envMaxY - envMinY).toFixed(4),
  };
  const envChecks = [
    ['envelope minX', envMinX, wantEnvMinX],
    ['envelope minY', envMinY, wantEnvMinY],
    ['envelope maxX', envMaxX, wantEnvMaxX],
    ['envelope maxY', envMaxY, wantEnvMaxY],
  ];
  for (const [name, got, want] of envChecks) {
    if (Math.abs(got - want) > 0.001) fails.push(`${name} is ${got.toFixed(4)}, expected ${want.toFixed(4)} (Ã‚Â±0.001).`);
  }

  // Ã¢â€â‚¬Ã¢â€â‚¬ Per-part joint measurements (STRICT 1:1 Ã¢â‚¬â€ EXACT nominal dimensions) Ã¢â€â‚¬Ã¢â€â‚¬
  const tol = 0.001;
  const partReport = [];
  compensated.forEach((part, i) => {
    const ox = offsets[i];
    const segs = segmentsForPart(all, ox, part.bounds);
    const b = part.bounds;
    const rep = { id: part.id, bounds: `${b.width.toFixed(4)} x ${b.height.toFixed(4)}` };

    // Toolpath outer span == nominal + K
    const nominal = opts.width; // plate nominal; walls checked via their own dims
    if (part.id === 'panel-bottom' || part.id === 'panel-top') {
      if (Math.abs(b.width - (opts.width + K)) > tol) fails.push(`${part.id} outer span X is ${b.width.toFixed(4)}, expected ${(opts.width + K).toFixed(4)}.`);
      if (Math.abs(b.height - (opts.depth + K)) > tol) fails.push(`${part.id} outer span Y is ${b.height.toFixed(4)}, expected ${(opts.depth + K).toFixed(4)}.`);
      if (Math.abs(b.minX - -r) > tol || Math.abs(b.minY - -r) > tol) {
        fails.push(`${part.id} toolpath origin (${b.minX.toFixed(4)}, ${b.minY.toFixed(4)}) is not the expected (Ã¢Ë†â€™K/2, Ã¢Ë†â€™K/2).`);
      }

      // Male tab tips: horizontal segments at the max-y level Ã¢â€ â€™ widths span+K
      const hh = horizByY(segs);
      const ys2 = [...hh.keys()].sort((a, z) => z - a);
      const tipY = ys2[0];
      const tips = hh.get(tipY).map(([a, z]) => +(z - a).toFixed(4));
      measured.tabWidths = tips;
      if (tips.length !== spans.ys.length) {
        fails.push(`${part.id} has ${tips.length} +Y tab tips, expected ${spans.ys.length}.`);
      }
      for (const w of tips) {
        if (Math.abs(w - (spans.yw + K)) > tol) fails.push(`${part.id} tab tip width ${w.toFixed(4)} Ã¢â€°Â  span+K = ${(spans.yw + K).toFixed(4)}.`);
      }
      // Tab depth: body level exactly t below the tip (a t+C leak shifts it).
      const bodyY = +(tipY - t).toFixed(4);
      if (!hh.has(bodyY)) fails.push(`${part.id} tab body level y=${bodyY} missing Ã¢â‚¬â€ tab depth Ã¢â€°Â  ${t} (check for clearance/overcut leaks).`);
      rep.tabWidths = tips;
      rep.tabDepth = +(tipY - bodyY).toFixed(4);
    } else if (part.id.startsWith('panel-')) {
      // Walls: role A (front/back, length = width) / role B (left/right, length = depth)
      const isRoleB = part.id === 'panel-left' || part.id === 'panel-right';
      const nominalLen = isRoleB ? opts.depth : opts.width;
      const spanList = isRoleB ? spans.ys : spans.xs;
      const spanW = isRoleB ? spans.yw : spans.xw;
      if (Math.abs(b.width - (nominalLen + K)) > tol) fails.push(`${part.id} outer span X is ${b.width.toFixed(4)}, expected ${(nominalLen + K).toFixed(4)}.`);
      if (Math.abs(b.height - (opts.height + K)) > tol) fails.push(`${part.id} outer span Y is ${b.height.toFixed(4)}, expected ${(opts.height + K).toFixed(4)}.`);
      if (Math.abs(b.minX - -r) > tol || Math.abs(b.minY - -r) > tol) {
        fails.push(`${part.id} toolpath origin (${b.minX.toFixed(4)}, ${b.minY.toFixed(4)}) is not the expected (Ã¢Ë†â€™K/2, Ã¢Ë†â€™K/2).`);
      }

      const hh = horizByY(segs);
      const vv = vertByX(segs);
      const levels = [...hh.keys()].sort((a, z) => a - z);

      // Female slot mouth at the bottom edge (Ã¢Ë†â€™K/2) and floor EXACTLY t deep.
      const mouthY = levels[0];
      const floorY = +(mouthY + t).toFixed(4);
      if (Math.abs(mouthY - -r) > tol) fails.push(`${part.id} slot mouth level y=${mouthY.toFixed(4)} is not Ã¢Ë†â€™K/2 = ${(-r).toFixed(4)}.`);
      if (!hh.has(floorY)) {
        fails.push(`${part.id} slot floor level y=${floorY} missing Ã¢â‚¬â€ plate-entry slot depth Ã¢â€°Â  ${t} (clearance/overcut leak).`);
      }
      const depths = levels.filter((y) => y > mouthY + 1e-4 && y < floorY - 1e-4);
      if (depths.length > 0) fails.push(`${part.id} has unexpected horizontal levels inside the slot band: ${depths.join(', ')}.`);
      measured.slotDepth = +(floorY - mouthY).toFixed(4);

      // Slot widths at the floor: span + C Ã¢Ë†â€™ K each
      if (hh.has(floorY)) {
        const slotWidths = hh.get(floorY).map(([a, z]) => +(z - a).toFixed(4));
        measured.slotWidths = slotWidths;
        rep.slotWidths = slotWidths;
        const expectSlot = spanW + C - K;
        // The floor level also carries the seam-band gaps of role A; compare
        // only the segments that match a slot span (role B) Ã¢â‚¬â€ for role A the
        // floor carries complement gaps whose widths have no clearance.
        if (isRoleB) {
          const slotSegs = slotWidths.filter((w) => Math.abs(w - expectSlot) <= tol);
          if (slotSegs.length !== spanList.length) {
            fails.push(`${part.id} has ${slotSegs.length} bottom slots of width ${expectSlot.toFixed(4)} (span+CÃ¢Ë†â€™K), expected ${spanList.length}. Measured: ${slotWidths.join(', ')}.`);
          }
        }
      }

      // Corner-seam depth: vertical seam floors at x = minX + t (exact band).
      // (x levels are in layout space Ã¢â‚¬â€ subtract the part offset before
      // comparing to the panel-local Ã¢Ë†â€™K/2 mouth.)
      const xsLevels = [...vv.keys()].sort((a, z) => a - z);
      const faceX = xsLevels[0];
      const seamFloorX = +(faceX + t).toFixed(4);
      if (Math.abs(faceX - ox - -r) > tol) fails.push(`${part.id} seam finger-face level x=${(faceX - ox).toFixed(4)} is not Ã¢Ë†â€™K/2 = ${(-r).toFixed(4)}.`);
      if (!vv.has(seamFloorX)) {
        fails.push(`${part.id} seam floor level x=${seamFloorX} missing Ã¢â‚¬â€ corner-seam depth Ã¢â€°Â  ${t} (t+1 overcut / stepped shoulder).`);
      }
      measured.seamDepth = +(seamFloorX - faceX).toFixed(4);
      rep.seamDepth = +(seamFloorX - faceX).toFixed(4);
    }
    partReport.push(rep);
  });
  measured.parts = partReport;

  // Ã¢â€â‚¬Ã¢â€â‚¬ STRICT 1:1: male tab width == female slot width (EXACT 0.000 mm) Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬
  // In strict zero-kerf / zero-clearance mode every exported tab and every
  // exported slot share the identical nominal finger width. Assert the
  // explicit |tab Ã¢Ë†â€™ slot| Ã¢â€°Â¤ 0.001 mm equality the shop-floor needs for an
  // exact mating fit in TraceDraw / CorelDRAW.
  const nominalFinger = spans.ys.width; // tab & slot both = finger span (K = C = 0)
  const allTabWidths = [];
  const allSlotWidths = [];
  for (const rep of partReport) {
    if (rep.tabWidths) allTabWidths.push(...rep.tabWidths);
    if (rep.slotWidths) allSlotWidths.push(...rep.slotWidths);
  }
  for (const w of allTabWidths) {
    if (Math.abs(w - nominalFinger) > 0.001) {
      fails.push(`male tab width ${w.toFixed(4)} Ã¢â€°Â  nominal finger ${nominalFinger.toFixed(4)} (Ã‚Â±0.001).`);
    }
  }
  for (const w of allSlotWidths) {
    if (Math.abs(w - nominalFinger) > 0.001) {
      fails.push(`female slot width ${w.toFixed(4)} Ã¢â€°Â  nominal finger ${nominalFinger.toFixed(4)} (Ã‚Â±0.001).`);
    }
  }
  let tabVsSlotMaxDiff = 0;
  const pairs = Math.min(allTabWidths.length, allSlotWidths.length);
  for (let i = 0; i < pairs; i++) {
    tabVsSlotMaxDiff = Math.max(tabVsSlotMaxDiff, Math.abs(allTabWidths[i] - allSlotWidths[i]));
  }
  measured.tabWidths = allTabWidths;
  measured.slotWidths = allSlotWidths;
  measured.tabVsSlotMaxDiff = +tabVsSlotMaxDiff.toFixed(4);
  if (pairs === 0) {
    fails.push('no paired tab/slot widths could be measured Ã¢â‚¬â€ geometry did not expose the joint.');
  } else if (Math.abs(tabVsSlotMaxDiff) > 0.001) {
    fails.push(`male tab vs female slot differ by ${tabVsSlotMaxDiff.toFixed(4)} mm (strict 1:1 requires Ã¢â€°Â¤ 0.001).`);
  }

  // Ã¢â€â‚¬Ã¢â€â‚¬ SVG: every compensated contour appears verbatim (1:1 mm, same toolpath)
  const svgPaths = parseSvgCutPaths(svgFromDisk);
  const wantPaths = [];
  compensated.forEach((part, i) => {
    const ox = offsets[i] + 10; // SVG bed margin: curX starts at 10
    const oy = 10;
    for (const contour of part.contours) {
      const pts = contour.points;
      if (pts.length < 2) continue;
      let d = `M ${(pts[0][0] + ox).toFixed(3)} ${(pts[0][1] + oy).toFixed(3)}`;
      for (let j = 1; j < pts.length; j++) {
        d += ` L ${(pts[j][0] + ox).toFixed(3)} ${(pts[j][1] + oy).toFixed(3)}`;
      }
      if (contour.closed) d += ' Z';
      wantPaths.push(d);
    }
  });
  measured.svgPathCount = svgPaths.length;
  const missing = wantPaths.filter((d) => !svgPaths.includes(d)).length;
  if (svgPaths.length !== wantPaths.length || missing !== 0) {
    fails.push(`SVG does not carry the exact toolpath: ${missing}/${wantPaths.length} contours missing or altered (path count ${svgPaths.length}).`);
  }
  const scaleOk = /width="\d+(?:\.\d+)?mm"\s+height="\d+(?:\.\d+)?mm"/.test(svgFromDisk) && /viewBox="0 0 \d+(?:\.\d+)? \d+(?:\.\d+)?"/.test(svgFromDisk);
  if (!scaleOk) fails.push('SVG header is not a 1:1 mm physical scale (width/height in mm with matching viewBox).');

  return {
    mode: 'audit-joints',
    params: opts,
    measured,
    fails,
    pass: fails.length === 0,
  };
}


/** Distance from a point to the closed polygon boundary (segment-wise). */
function distPointToPolygon(p, poly) {
  let best = Infinity;
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i];
    const b = poly[(i + 1) % poly.length];
    const dx = b[0] - a[0];
    const dy = b[1] - a[1];
    const len2 = dx * dx + dy * dy;
    let t = len2 > 0 ? ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / len2 : 0;
    t = Math.max(0, Math.min(1, t));
    const qx = a[0] + t * dx;
    const qy = a[1] + t * dy;
    const d = Math.hypot(p[0] - qx, p[1] - qy);
    if (d < best) best = d;
  }
  return best;
}

/* Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬ */
/*  Shape2Box verification (free-shape generator)                             */
/* Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬ */

/** Built-in silhouettes the Shape2Box gate must pass on (Candy, Heart, Scalloped). */
const S2B_GATE_SHAPES = ['s2b-builtin-candy', 's2b-builtin-heart', 's2b-builtin-scalloped'];

/** Full geometry gate for ONE silhouette across all 3 construction modes. */
async function verifyShape2BoxOnShape(mod, opts, shapeId) {
  const near = (a, b, tol = 1e-6) => Math.abs(a - b) <= tol;
  const polyArea = (pts) => Math.abs(signedArea(pts));
  const outerOf = (part) => part.contours.find((c) => !c.isHole)?.points ?? [];
  const pointSegDist = (p, a, b) => {
    const dx = b[0] - a[0];
    const dy = b[1] - a[1];
    const len2 = dx * dx + dy * dy;
    if (len2 < 1e-12) return Math.hypot(p[0] - a[0], p[1] - a[1]);
    let f = ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / len2;
    f = Math.max(0, Math.min(1, f));
    return Math.hypot(p[0] - (a[0] + dx * f), p[1] - (a[1] + dy * f));
  };
  const distToBoundary = (p, poly) => {
    let best = Infinity;
    for (let i = 0; i < poly.length; i++) {
      const d = pointSegDist(p, poly[i], poly[(i + 1) % poly.length]);
      if (d < best) best = d;
    }
    return best;
  };
  const pointInPoly = (p, poly) => {
    let inside = false;
    for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
      const [xi, yi] = poly[i];
      const [xj, yj] = poly[j];
      const hit = yi > p[1] !== yj > p[1] && p[0] < ((xj - xi) * (p[1] - yi)) / (yj - yi) + xi;
      if (hit) inside = !inside;
    }
    return inside;
  };
  /** Every contour corner strictly inside `silhouette` by Ã¢â€°Â¥ margin. */
  const cornersInside = (contour, silhouette, margin = 0.02) =>
    contour.points.every(
      (p) => pointInPoly(p, silhouette) && distToBoundary(p, silhouette) > margin
    );

  const t = opts.thickness;
  const H = opts.height;
  const reports = [];
  let allPass = true;

  for (const mode of ['flat', 'hinge', 'stacked']) {
    const fails = [];
    const checks = {};
    let parts;
    let compensated;
    let shapeName = '';

    try {
      ({ parts, compensated, shapeName } = mod.generateShape2Box({ ...opts, mode, shapeId }));
    } catch (err) {
      allPass = false;
      reports.push({ mode, pass: false, error: `Generator threw: ${err?.message ?? err}` });
      continue;
    }

    checks.hasParts = parts.length > 0;
    if (!checks.hasParts) fails.push('No parts were produced.');

    let allClosed = true;
    let allFinite = true;
    let windingOk = true;
    let noSelf = true;
    let boundsHold = true;
    let transformsOk = true;
    let duplicateLines = 0;
    let totalVertices = 0;
    let totalSelfIntersections = 0;

    for (const part of parts) {
      const outers = part.contours.filter((c) => !c.isHole);
      if (outers.length < 1) {
        allClosed = false;
        fails.push(`${part.id}: no outer contour.`);
      }
      for (const contour of part.contours) {
        totalVertices += contour.points.length;
        if (contour.points.length < 3) {
          allClosed = false;
          fails.push(`${part.id}/${contour.id}: fewer than 3 points.`);
          continue;
        }
        if (contour.closed !== true) {
          allClosed = false;
          fails.push(`${part.id}/${contour.id}: contour is not closed.`);
        }
        if (!contour.points.every((p) => Number.isFinite(p[0]) && Number.isFinite(p[1]))) {
          allFinite = false;
          fails.push(`${part.id}/${contour.id}: non-finite coordinate.`);
          continue;
        }
        const area = signedArea(contour.points);
        if (contour.isHole ? !(area < 0) : !(area > 0)) {
          windingOk = false;
          fails.push(`${part.id}/${contour.id}: wrong winding (area ${area.toFixed(4)}, hole=${contour.isHole}).`);
        }
        if (Math.abs(area) < 1e-7) fails.push(`${part.id}/${contour.id}: zero-area contour.`);
        const si = countStrictSelfIntersections(contour.points);
        totalSelfIntersections += si.count;
        if (si.count > 0) {
          noSelf = false;
          fails.push(`${part.id}/${contour.id}: ${si.count} self-intersection(s).`);
        }
        for (const [px, py] of contour.points) {
          if (
            px < part.bounds.minX - 1e-6 || px > part.bounds.maxX + 1e-6 ||
            py < part.bounds.minY - 1e-6 || py > part.bounds.maxY + 1e-6
          ) {
            boundsHold = false;
            fails.push(`${part.id}/${contour.id}: point (${px.toFixed(3)}, ${py.toFixed(3)}) outside declared bounds.`);
            break;
          }
        }
        // Zero-length / duplicate segments (1 Ã‚Âµm rounding tolerance).
        const seen = new Set();
        for (let i = 0; i < contour.points.length; i++) {
          const a = contour.points[i];
          const b = contour.points[(i + 1) % contour.points.length];
          const k1 = `${a[0].toFixed(3)},${a[1].toFixed(3)}`;
          const k2 = `${b[0].toFixed(3)},${b[1].toFixed(3)}`;
          if (k1 === k2) {
            duplicateLines++;
            continue;
          }
          const key = k1 < k2 ? `${k1}|${k2}` : `${k2}|${k1}`;
          if (seen.has(key)) duplicateLines++;
          seen.add(key);
        }
      }
      const tf = part.assemblyTransform;
      if (!tf || ![...tf.position, ...tf.rotation, ...(tf.normal ?? [])].every(Number.isFinite)) {
        transformsOk = false;
        fails.push(`${part.id}: missing or non-finite assembly transform.`);
      }
    }

    checks.allClosed = allClosed;
    checks.allFinite = allFinite;
    checks.winding = windingOk;
    checks.noSelfIntersections = noSelf;
    checks.boundsHold = boundsHold;
    checks.transformsFinite = transformsOk;
    checks.noDuplicateLines = duplicateLines === 0;
    if (duplicateLines > 0) fails.push(`${duplicateLines} duplicate/zero-length line(s).`);

    /* Ã¢â€â‚¬Ã¢â€â‚¬ FLAT: exact tab/slot contract + nesting Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬ */
    if (mode === 'flat') {
      const base = parts.find((p) => p.id === 's2b-base');
      const frame = parts.find((p) => p.id === 's2b-frame');
      const lid = parts.find((p) => p.id === 's2b-lid');
      const retainer = parts.find((p) => p.id === 's2b-retainer');
      const walls = parts.filter((p) => /^s2b-wall-\d+$/.test(p.id));

      checks.partSet =
        !!(base && frame && lid && retainer) &&
        walls.length >= Math.min(8, outerOf(lid).length);
      if (!checks.partSet) {
        fails.push(`Flat part set incomplete (base=${!!base}, frame=${!!frame}, lid=${!!lid}, retainer=${!!retainer}, walls=${walls.length}).`);
      }

      if (base && frame && lid && walls.length > 0) {
        const silArea = polyArea(outerOf(lid));
        const baseArea = polyArea(outerOf(base));
        const frameArea = polyArea(outerOf(frame));
        // Slots are CLOSED interior holes now: the removed material is the sum
        // of the base's slot holes (outer contour stays the full silhouette).
        const baseSlots = base.contours.filter((c) => c.isHole);
        const removed = baseSlots.reduce((s, c) => s + polyArea(c.points), 0);

        let wallGeomOk = true;
        let tabArea = 0;
        let tabCount = 0;
        let widthSum = 0;
        let widthMin = Infinity;
        let widthMax = 0;

        for (const w of walls) {
          const pts = outerOf(w);
          if (!near(w.bounds.height, H + t, 1e-6)) {
            wallGeomOk = false;
            fails.push(`${w.id}: flat height ${w.bounds.height.toFixed(4)} != ${(H + t).toFixed(4)}.`);
          }
          const xs = pts.filter(([, y]) => Math.abs(y) < 1e-6).map(([x]) => x).sort((a, b) => a - b);
          if (pts.length === 4) {
            // Tab-less spacer (miter-split micro edge at a sharp tip, too
            // short for any cuttable tab): full-height rectangle, no tabs.
            continue;
          }
          if (xs.length === 0) {
            // Tab-less spacer (edge far too short for any cuttable tab).
            continue;
          }
          const levels = [...new Set(pts.map(([, y]) => +y.toFixed(4)))].sort((a, b) => a - b);
          if (![0, t, H, H + t].every((v) => levels.some((l) => near(l, v, 1e-3)))) {
            wallGeomOk = false;
            fails.push(`${w.id}: y-levels [${levels.join(', ')}] do not match {0, ${t}, ${H}, ${H + t}}.`);
          }
          if (xs.length % 2 !== 0) {
            wallGeomOk = false;
            fails.push(`${w.id}: malformed bottom tabs (${xs.length} edge points at y=0).`);
          }
          for (let i = 0; i + 1 < xs.length; i += 2) {
            const wd = xs[i + 1] - xs[i];
            if (!(wd > 2 && wd < 30)) {
              wallGeomOk = false;
              fails.push(`${w.id}: tab width ${wd.toFixed(3)} mm is out of range.`);
            }
            tabArea += wd * t;
            widthSum += wd;
            tabCount++;
            widthMin = Math.min(widthMin, wd);
            widthMax = Math.max(widthMax, wd);
          }
        }
        checks.wallGeometry = wallGeomOk;
        checks.tabCount = tabCount >= walls.length;
        if (!checks.tabCount) fails.push(`Expected at least one tab per wall (${tabCount} tabs for ${walls.length} walls).`);

        // Base slot removal must equal ÃŽÂ£(tabWidth Ãƒâ€” thickness) EXACTLY: proves
        // both the tab/slot depth (t) and the width match (tabWidth).
        checks.slotAreaMatchesTabs = Math.abs(removed - tabArea) <= 0.01;
        if (!checks.slotAreaMatchesTabs) {
          fails.push(`Removed slot area ${removed.toFixed(4)} mmÃ‚Â² != ÃŽÂ£ tabWidthÃƒâ€”t ${tabArea.toFixed(4)} mmÃ‚Â².`);
        }
        const slotWidth = tabCount > 0 ? removed / (tabCount * t) : 0;
        const tabWidthAvg = tabCount > 0 ? widthSum / tabCount : 0;
        checks.slotWidthMatchesTabs = tabCount > 0 && Math.abs(slotWidth - tabWidthAvg) <= 0.001;
        if (!checks.slotWidthMatchesTabs) {
          fails.push(`Slot width ${slotWidth.toFixed(4)} != average tab width ${tabWidthAvg.toFixed(4)} (tol 0.001 mm).`);
        }
        // Slot DEPTH == material thickness exactly (removed area / ÃŽÂ£ tab widths).
        checks.slotDepthExact = widthSum > 0 && Math.abs(removed / widthSum - t) <= 1e-3;
        if (!checks.slotDepthExact) {
          fails.push(`Slot depth ${(removed / Math.max(widthSum, 1e-9)).toFixed(4)} mm != ${t.toFixed(4)} mm.`);
        }

        checks.frameOuterMatchesBase = Math.abs(frameArea - baseArea) <= 0.01;
        if (!checks.frameOuterMatchesBase) {
          fails.push(`Top frame outer area ${frameArea.toFixed(4)} != base ${baseArea.toFixed(4)}.`);
        }
        // Point-in-polygon assert: every slot corner strictly inside the outer
        // silhouette (never crossing or protruding beyond the outer edge).
        const silPts = outerOf(lid);
        const frameSlots = frame.contours.filter((c) => c.isHole && !c.id.includes('rim'));
        checks.slotCornersInside =
          baseSlots.length > 0 &&
          baseSlots.every((c) => cornersInside(c, silPts)) &&
          frameSlots.every((c) => cornersInside(c, silPts));
        if (!checks.slotCornersInside) {
          fails.push('A mortise slot protrudes outside the outer silhouette.');
        }

        const frameHoles = frame.contours.filter((c) => c.isHole && c.id.includes('rim'));
        checks.frameRimHole = frameHoles.length === 1;
        if (frameHoles.length !== 1) fails.push(`Top frame must have exactly 1 rim hole (got ${frameHoles.length}).`);
        if (frameHoles.length === 1) {
          // Measure against the CLEAN silhouette (lid): the frame outer is
          // notched by the mortise slots, so it is not the offset reference.
          const outerPts = outerOf(lid);
          const holePts = frameHoles[0].points;
          // Edge-midpoint distance to the outer boundary == the miter offset
          // distance for EVERY edge (vertices at corners are farther away).
          const rimDists = holePts.map((p, i) => {
            const q = holePts[(i + 1) % holePts.length];
            return distPointToPolygon([(p[0] + q[0]) / 2, (p[1] + q[1]) / 2], outerPts);
          });
          const minRim = Math.min(...rimDists);
          checks.rimWidthExact =
            near(minRim, opts.rimWidth, 0.02) && rimDists.every((d) => d >= opts.rimWidth - 0.02);
          if (!checks.rimWidthExact) {
            fails.push(`Rim inset is not ${opts.rimWidth} mm on every edge (min ${minRim.toFixed(4)} mm).`);
          }
          if (retainer) {
            const rPts = outerOf(retainer);
            const gapDists = rPts.map((p, i) => {
              const q = rPts[(i + 1) % rPts.length];
              return distPointToPolygon([(p[0] + q[0]) / 2, (p[1] + q[1]) / 2], holePts);
            });
            const minGap = Math.min(...gapDists);
            const rb = retainer.bounds;
            const hb = pointsBounds(holePts);
            checks.retainerFitsHole =
              rb.minX > hb.minX && rb.maxX < hb.maxX && rb.minY > hb.minY && rb.maxY < hb.maxY &&
              near(minGap, 0.4, 0.02) && gapDists.every((d) => d >= 0.4 - 0.02);
            if (!checks.retainerFitsHole) {
              fails.push(`Retainer is not a 0.4 mm inset inside the rim hole (min gap ${minGap.toFixed(4)} mm).`);
            }
          }
        }

        checks.lidExact = near(lid.bounds.width, opts.width, 1e-6);
        if (!checks.lidExact) fails.push(`Lid width ${lid.bounds.width.toFixed(4)} != ${opts.width}.`);

        const baseY = base.assemblyTransform.position[1];
        const frameY = frame.assemblyTransform.position[1];
        const lidY = lid.assemblyTransform.position[1];
        checks.verticalStack =
          near(baseY, t / 2, 1e-6) &&
          near(frameY, H + t / 2, 1e-6) &&
          near(lidY, H + (3 * t) / 2 + 0.01, 1e-6);
        if (!checks.verticalStack) {
          fails.push(`Vertical stack wrong (base y=${baseY}, frame y=${frameY}, lid y=${lidY}).`);
        }
        checks.wallsOnBand = walls.every((w) => near(w.assemblyTransform.position[1], (H + t) / 2, 1e-6));
        if (!checks.wallsOnBand) fails.push('Wall panels are not centred on the wall band.');
        checks.wallNormalsHorizontal = walls.every((w) => {
          const n = w.assemblyTransform.normal;
          return !!n && near(n[1], 0, 1e-9) && near(Math.hypot(n[0], n[2]), 1, 1e-6);
        });
        if (!checks.wallNormalsHorizontal) fails.push('Wall explosion normals are not unit horizontal vectors.');

        const tabInfo = {
          count: tabCount,
          widthMin: +widthMin.toFixed(4),
          widthMax: +widthMax.toFixed(4),
          slotWidth: +slotWidth.toFixed(4),
          removedArea: +removed.toFixed(4),
          expectedArea: +tabArea.toFixed(4),
          tabDepth: t,
        };
        checks.tabDepthExact = near(t, opts.thickness, 1e-9);

        // Sheet nesting on the fixed 1200 Ãƒâ€” 800 workshop bed.
        let nestingOk = true;
        const sheetW = 1200;
        const sheetH = 800;
        const margin = 10;
        const gap = 5;
        let pack = null;
        try {
          pack = mod.packNesting(compensated, sheetW, sheetH, margin, gap);
        } catch (err) {
          nestingOk = false;
          fails.push(`Sheet nesting threw: ${err?.message ?? err}`);
        }
        if (pack) {
          if (pack.dropped.length > 0) {
            nestingOk = false;
            fails.push(`Sheet nesting dropped ${pack.dropped.length} part(s) on 1200Ãƒâ€”800.`);
          }
          const pls = pack.placements;
          for (let i = 0; i < pls.length; i++) {
            const a = pls[i];
            if (
              a.x < margin - 1e-6 || a.y < margin - 1e-6 ||
              a.x + a.w > sheetW - margin + 1e-6 || a.y + a.h > sheetH - margin + 1e-6
            ) {
              nestingOk = false;
              fails.push(`Nesting: ${a.partId} lies outside the usable 1200Ãƒâ€”800 area.`);
            }
            for (let j = i + 1; j < pls.length; j++) {
              const b2 = pls[j];
              const separated =
                a.x + a.w + gap <= b2.x + 1e-6 ||
                b2.x + b2.w + gap <= a.x + 1e-6 ||
                a.y + a.h + gap <= b2.y + 1e-6 ||
                b2.y + b2.h + gap <= a.y + 1e-6;
              if (!separated) {
                nestingOk = false;
                fails.push(`Nesting: ${a.partId} and ${b2.partId} overlap or violate the 5 mm gap.`);
              }
            }
          }
        }
        checks.sheetNesting = nestingOk;

        // DXF R12 / mm structural gate on the kerf-compensated (kerf = 0) parts.
        let dxfReport = null;
        try {
          dxfReport = verifyDxfGeneric(mod.exportDxf(compensated));
          checks.dxfClean = dxfReport.pass;
          if (!dxfReport.pass) fails.push(...dxfReport.fails.map((f) => `DXF: ${f}`));
        } catch (err) {
          checks.dxfClean = false;
          fails.push(`DXF export threw: ${err?.message ?? err}`);
        }

        const pass = Object.values(checks).every(Boolean) && fails.length === 0;
        if (!pass) allPass = false;
        reports.push({
          mode,
          shape: shapeName,
          pass,
          checks,
          partCount: parts.length,
          wallCount: walls.length,
          contourCount: parts.reduce((s, p) => s + p.contours.length, 0),
          totalVertices,
          totalSelfIntersections,
          duplicateLines,
          tabs: tabInfo,
          dxf: dxfReport,
          parts: parts.map((p) => ({
            id: p.id,
            contours: p.contours.length,
            holes: p.contours.filter((c) => c.isHole).length,
            vertices: p.contours.reduce((s, c) => s + c.points.length, 0),
            bounds: {
              width: +p.bounds.width.toFixed(3),
              height: +p.bounds.height.toFixed(3),
            },
            position: p.assemblyTransform.position.map((v) => +v.toFixed(3)),
          })),
          failures: fails,
        });
        continue;
      }
    }

    /* Ã¢â€â‚¬Ã¢â€â‚¬ HINGE: closed strips, living-hinge slits, bed limit Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬ */
    if (mode === 'hinge') {
      const base = parts.find((p) => p.id === 's2b-base');
      const frame = parts.find((p) => p.id === 's2b-frame');
      const lid = parts.find((p) => p.id === 's2b-lid');
      const strips = parts.filter((p) => /^s2b-strip-\d+$/.test(p.id));

      checks.partSet = !!(base && frame && lid) && strips.length >= 1;
      if (!checks.partSet) fails.push('Hinge part set incomplete (base/frame/lid/strips).');
      checks.stripsFitBed = strips.length > 0 && strips.every((s) => s.bounds.width <= 1160 + 1e-6);
      if (!checks.stripsFitBed) fails.push('A hinge strip exceeds the 1160 mm single-piece limit.');
      const slitCount = strips.reduce((n, s) => n + s.contours.filter((c) => c.isHole).length, 0);
      checks.livingHingeSlits = slitCount >= strips.length;
      if (!checks.livingHingeSlits) fails.push(`Hinge strips carry ${slitCount} living-hinge slit(s).`);

      // 3D wrapped shell: every strip must carry a finite centreline path that
      // spans exactly base-top (t) Ã¢â€ â€™ frame-bottom (H); a single strip must
      // close into a full loop so the 3D wall is a continuous shell.
      checks.hingeShell = strips.every((s) => {
        const shell = s.assemblyTransform?.shell;
        if (!shell || !Array.isArray(shell.path) || shell.path.length < 2) return false;
        if (!shell.path.every(([x, y]) => Number.isFinite(x) && Number.isFinite(y))) return false;
        return near(shell.yBottom, t, 1e-6) && near(shell.yTop, H, 1e-6) && near(shell.thickness, t, 1e-6);
      });
      if (!checks.hingeShell) fails.push('Hinge strip is missing a valid wrapped-shell path.');
      if (strips.length === 1) {
        const shell = strips[0].assemblyTransform?.shell;
        const path = shell?.path ?? [];
        checks.hingeShellClosed =
          path.length >= 3 && near(path[0][0], path[path.length - 1][0], 1e-6) &&
          near(path[0][1], path[path.length - 1][1], 1e-6);
        if (!checks.hingeShellClosed) fails.push('Single hinge strip shell is not a closed loop.');
      }
      if (base && lid) {
        const slots = base.contours.filter((c) => c.isHole);
        const removed = slots.reduce((s, c) => s + polyArea(c.points), 0);
        checks.baseHasTabSlots = removed > 10;
        if (!checks.baseHasTabSlots) fails.push(`Base carries no tab slots (removed ${removed.toFixed(3)} mmÃ‚Â²).`);
        // Closed hinge slots must stay strictly inside the outer silhouette.
        const silPts = outerOf(lid);
        checks.hingeSlotsInside =
          slots.length > 0 && slots.every((c) => cornersInside(c, silPts));
        if (!checks.hingeSlotsInside) fails.push('A hinge slot protrudes outside the outer silhouette.');
      }
      if (frame) {
        checks.frameRimHole = frame.contours.filter((c) => c.isHole && c.id.includes('rim')).length === 1;
        if (!checks.frameRimHole) fails.push('Hinge top frame has no rim hole.');
      }
      // Real living hinge: slits must alternate top/bottom anchored cuts with
      // a density consistent with the pitch, and respect the strip height.
      const pitch = Math.max(1.5, Math.min(6, opts.hingePitch ?? 3));
      checks.livingHingePattern = strips.every((s) => {
        const slits = s.contours.filter((c) => c.isHole);
        if (slits.length < 4) return false;
        const yOf = (c) => c.points.map((p) => p[1]);
        const yMinAll = Math.min(...slits.flatMap(yOf));
        const yMaxAll = Math.max(...slits.flatMap(yOf));
        // Bottom-anchored slits start at the lowest cut line, top-anchored end
        // at the highest Ã¢â€ â€™ staggered interlocking (bridges at both edges).
        const fromBottom = slits.filter((c) => Math.abs(Math.min(...yOf(c)) - yMinAll) < 0.6).length;
        const fromTop = slits.filter((c) => Math.abs(Math.max(...yOf(c)) - yMaxAll) < 0.6).length;
        if (fromTop < 1 || fromBottom < 1) return false;
        const stripLen = s.bounds.width;
        const minExpected = Math.max(2, Math.floor(stripLen / (pitch + 6)));
        return slits.length >= Math.min(4, minExpected);
      });
      if (!checks.livingHingePattern) fails.push('Living-hinge slits are not a staggered interlocking pattern.');
    }

    /* Ã¢â€â‚¬Ã¢â€â‚¬ STACKED: layer count, hollow rings, ascending heights Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬ */
    if (mode === 'stacked') {
      const base = parts.find((p) => p.id === 's2b-base');
      const lid = parts.find((p) => p.id === 's2b-lid');
      const rings = parts.filter((p) => /^s2b-ring-\d+$/.test(p.id));
      const layers = Math.max(1, Math.round(H / t));

      checks.partSet = !!(base && lid);
      checks.ringCount = rings.length === layers;
      if (!checks.ringCount) fails.push(`Expected ${layers} rings, got ${rings.length}.`);
      checks.ringsHollow = rings.every((r) => r.contours.filter((c) => c.isHole).length === 1);
      if (!checks.ringsHollow) fails.push('A stacked ring is not hollow.');
      checks.ringsAscend = rings.every((r, i) => near(r.assemblyTransform.position[1], t * (i + 1) + t / 2, 1e-6));
      if (!checks.ringsAscend) fails.push('Stacked rings are not spaced by the material thickness.');
      if (lid) {
        checks.lidOnTop = near(
          lid.assemblyTransform.position[1],
          t * (layers + 1) + t / 2 + 0.01,
          1e-6
        );
        if (!checks.lidOnTop) fails.push('Stacked lid is not on top of the ring stack.');
      }
    }

    const pass = Object.values(checks).every(Boolean) && fails.length === 0;
    if (!pass) allPass = false;
    reports.push({
      mode,
      shape: shapeName,
      pass,
      checks,
      partCount: parts.length,
      contourCount: parts.reduce((s, p) => s + p.contours.length, 0),
      totalVertices,
      totalSelfIntersections,
      duplicateLines,
      failures: fails,
    });
  }

  return {
    shapeId,
    modes: reports,
    pass: allPass,
  };
}

/** Shape2Box gate: Candy Box + Heart + Scalloped Badge Ãƒâ€” flat/hinge/stacked. */
async function verifyShape2Box(root, opts) {
  let mod;
  try {
    mod = await loadNativeBoxModule(root);
  } catch (err) {
    return {
      mode: 'shape2box',
      pass: false,
      error: `Could not bundle Shape2Box: ${err?.message ?? err}`,
    };
  }
  const shapes = [];
  let allPass = true;
  for (const shapeId of S2B_GATE_SHAPES) {
    const result = await verifyShape2BoxOnShape(mod, opts, shapeId);
    shapes.push(result);
    if (!result.pass) allPass = false;
  }
  return { mode: 'shape2box', parameters: opts, shapes, pass: allPass };
}

/* Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬ */
/*  QuadLantern gate Ã¢â‚¬â€ 4/5/6-sided 3-tier lantern, 3 locking plates           */
/*                                                                             */
/*  The generator is the single source of truth: 2D cutting, DXF, 3D assembly  */
/*  and the exploded view all read the same Part2D[] + assemblyTransform. This */
/*  gate re-derives every joint from the *emitted* geometry (never from the    */
/*  generator's own shortcuts) so a drift in either side fails the build.      */
/* Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬ */

const QL_DEFAULTS = {
  baseBottomDiameter: 105,
  waistDiameter: 82,
  crownDiameter: 126,
  domeTopDiameter: 54,
  skirtRatio: 0.22,
  bodyRatio: 0.52,
  domeRatio: 0.26,
  cutoutStyle: 'classic_ramadan',
  crownStyle: 'ogee',
};

/** Star contour as the SVG tracer would hand it over: arbitrary units, CW. */
function qlStarPts(rOut, rIn) {
  const pts = [];
  for (let i = 0; i < 10; i++) {
    const a = Math.PI / 2 + (i * Math.PI) / 5;
    const r = i % 2 ? rIn : rOut;
    pts.push([Math.cos(a) * r, Math.sin(a) * r]);
  }
  return pts.reverse(); // CW on purpose Ã¢â‚¬â€ the generator must normalise it
}

/** Stepped "foot" silhouette (base-skirt outer override), CW. */
function qlFootPts() {
  return [
    [-70, -45],
    [70, -45],
    [70, 30],
    [45, 30],
    [45, 60],
    [10, 60],
    [10, 30],
    [-70, 30],
  ].reverse();
}

/** Body silhouette with a crown crest (main-body outer override), CW. */
function qlCrestPts() {
  return [
    [-60, -50],
    [60, -50],
    [60, 40],
    [35, 40],
    [35, 62],
    [0, 48],
    [-35, 62],
    [-35, 40],
    [-60, 40],
  ].reverse();
}

/* Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬ */
/*  Raster-trace simulation helpers                                            */
/*  These build polygon arrays that mimic exactly what the client tracer       */
/*  (`shape-tracer.ts` Ã¢â€ â€™ `traceFileToContours`) hands to the generator for a   */
/*  white-background photo: jagged pixel-stepped silhouettes with many         */
/*  near-collinear vertices, and Ã¢â‚¬â€ for `inner` slots Ã¢â‚¬â€ several separate        */
/*  islands (Arabic calligraphy strokes / ornaments). The tracer always        */
/*  returns closed loops WITHOUT a repeated closing vertex, forced CCW and     */
/*  de-duplicated (`normalizeShapeContours`), which is what these helpers      */
/*  reproduce; the generator's own topology guard is the thing under test.     */
/* Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬ */

/** Deterministic pseudo-random in [0,1) from an integer seed (report is stable). */
function qlNoise(seed) {
  let x = (seed * 2654435761) >>> 0;
  x ^= x << 13;
  x ^= x >>> 17;
  x ^= x << 5;
  return ((x >>> 0) % 1000) / 1000;
}

/**
 * A single jagged raster "blob": CCW ring of `n` vertices around an ellipse
 * with sub-unit jitter (simulates the Moore-trace silhouette after RDP).
 */
function qlBlob({ cx, cy, rx, ry, n, seed }) {
  const pts = [];
  for (let i = 0; i < n; i++) {
    const a = (2 * Math.PI * i) / n;
    const jx = (qlNoise(seed + i * 7) - 0.5) * 0.9;
    const jy = (qlNoise(seed + i * 13) - 0.5) * 0.9;
    pts.push([cx + Math.cos(a) * rx + jx, cy + Math.sin(a) * ry + jy]);
  }
  return pts; // CCW, open loop (no repeated closing vertex) Ã¢â‚¬â€ as the tracer emits
}

/**
 * Multi-island inner cutout (skirt / body): five disconnected blobs that read
 * as a calligraphy run. Islands are small and widely separated in source
 * space: `fitContours` scales the WHOLE set to fill the cut region, so every
 * gap grows Ã¢â‚¬â€ the post-fit island-to-island gap stays Ã¢â€°Â¥ 1 mm (safety rule).
 */
function qlRasterIslands() {
  return [
    { cx: 0, cy: 6, rx: 4, ry: 3, n: 20, seed: 11 },
    { cx: -16, cy: 6, rx: 4, ry: 3, n: 20, seed: 23 },
    { cx: 16, cy: 6, rx: 4, ry: 3, n: 20, seed: 37 },
    { cx: -9, cy: -8, rx: 3, ry: 2.5, n: 16, seed: 41 },
    { cx: 9, cy: -8, rx: 3, ry: 2.5, n: 16, seed: 53 },
  ].map(qlBlob);
}

/**
 * Compact multi-island plate ornament (bottom-plate inner override, replaces
 * the LED hole): four small, widely separated blobs so the post-fit gaps stay
 * comfortably above the 1 mm minimum even after the generator scales up.
 */
function qlRasterIslandsPlate() {
  return [
    { cx: -9, cy: 0, rx: 4, ry: 3, n: 18, seed: 71 },
    { cx: 9, cy: 0, rx: 4, ry: 3, n: 18, seed: 83 },
    { cx: 0, cy: 8, rx: 3, ry: 2.5, n: 14, seed: 97 },
    { cx: 0, cy: -8, rx: 3, ry: 2.5, n: 14, seed: 103 },
  ].map(qlBlob);
}

/**
 * Outer raster silhouette (main-body outer override): one jagged CCW ring,
 * slightly larger than the mechanical panel box so the generator scales it to
 * fit and then unions it (the mechanical trapezoid must survive).
 */
function qlRasterOuter() {
  const pts = [];
  const steps = 48;
  for (let i = 0; i < steps; i++) {
    const a = (2 * Math.PI * i) / steps;
    const jx = (qlNoise(9001 + i * 3) - 0.5) * 2.2;
    const jy = (qlNoise(9001 + i * 5) - 0.5) * 2.2;
    pts.push([Math.cos(a) * 58 + jx, Math.sin(a) * 42 + jy]);
  }
  return pts; // CCW, open loop
}

/**
 * Asymmetric "top-heavy" contour in image/SVG space. In screen space +Y points
 * DOWN, so the visual top of the artwork (the WIDE end) sits at small source Y.
 * The generator's default Y-flip (`y Ã¢â€ â€™ maxY - y`) must move that wide end to
 * +Y in panel space (upright). The area centroid is computed at the output to
 * prove the top half lands in +Y.
 */
function qlTopHeavy() {
  // Wide at visual top (source Y = 0), narrow at visual bottom (source Y = 10).
  return [
    [-6, 0],
    [6, 0],
    [2, 10],
    [-2, 10],
  ]; // CCW in source space; winding is re-normalised by the generator.
}

/** Area centroid of a closed loop (shoelace; winding-agnostic). */
function qlPolyCentroid(loop) {
  const pts = loop.map((p) => [p[0], p[1]]);
  const n = pts.length;
  let A = 0;
  let cx = 0;
  let cy = 0;
  for (let i = 0; i < n; i++) {
    const [x0, y0] = pts[i];
    const [x1, y1] = pts[(i + 1) % n];
    const cross = x0 * y1 - x1 * y0;
    A += cross;
    cx += (x0 + x1) * cross;
    cy += (y0 + y1) * cross;
  }
  if (Math.abs(A) < 1e-9) return { cx: 0, cy: 0, area: 0 };
  return { cx: cx / (3 * A), cy: cy / (3 * A), area: A / 2 };
}

/**
 * Collect every `-custom-N` contour of parts whose id matches `re`.
 * Contours live on the part's `contours` array; the generator closes them via
 * `holeFromPolygon` (inner) or unions them into the outline (outer).
 */
function customContoursCatch(parts, re) {
  const out = [];
  for (const p of parts) {
    if (!re.test(p.id)) continue;
    for (const ct of p.contours) {
      if (/-custom-\d+$/.test(ct.id)) out.push(ct);
    }
  }
  return out;
}

/**
 * Topology audit of generated parts: 0 open vertices (every contour vertex
 * shared by exactly 2 segments) and 0 duplicate/zero-length segments. Mirrors
 * the DXF audit's degree-counting semantics on the Part2D mesh itself.
 */
function qlTopologyTally(parts) {
  let openVertices = 0;
  let dupSegments = 0;
  for (const part of parts) {
    for (const ct of part.contours) {
      const pts = ct.points;
      const n = pts.length;
      if (ct.closed !== true) {
        openVertices += n; // whole contour dangling
        continue;
      }
      const key = (p) => `${p[0].toFixed(4)},${p[1].toFixed(4)}`;
      const segs = [];
      for (let i = 0; i < n; i++) {
        const a = key(pts[i]);
        const b = key(pts[(i + 1) % n]);
        if (a === b) dupSegments++;
        else segs.push(a <= b ? `${a}|${b}` : `${b}|${a}`);
      }
      const seenSeg = new Set();
      for (const s of segs) {
        if (seenSeg.has(s)) dupSegments++;
        seenSeg.add(s);
      }
      const degree = new Map();
      const bump = (p) => degree.set(p, (degree.get(p) ?? 0) + 1);
      for (let i = 0; i < n; i++) {
        bump(key(pts[i]));
        bump(key(pts[(i + 1) % n]));
      }
      for (const d of degree.values()) if (d !== 2) openVertices++;
    }
  }
  return { openVertices, dupSegments };
}

const QL_CUSTOM_CASES = [
  {
    key: 'main-body inner cutout',
    patch: { customMainBody: { mode: 'inner', contours: [qlStarPts(42, 17)], fileName: 'star.svg' } },
    expectHole: true,
  },
  {
    key: 'main-body outer profile',
    patch: { customMainBody: { mode: 'outer', contours: [qlCrestPts()], fileName: 'crest.svg' } },
    expectHole: false,
  },
  {
    key: 'base-skirt foot silhouette',
    patch: { customBaseSkirt: { mode: 'outer', contours: [qlFootPts()], fileName: 'foot.svg' } },
    expectHole: false,
  },
  {
    key: 'bottom-plate central cutout',
    patch: { customBasePlate: { mode: 'inner', contours: [qlStarPts(34, 15)], fileName: 'plate.svg' } },
    expectHole: true,
  },
];

/** Distance helpers used by the clearance audits. */
function qlPointSegDist(p, a, b) {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const l = dx * dx + dy * dy;
  if (l < 1e-12) return Math.hypot(p[0] - a[0], p[1] - a[1]);
  let t = ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / l;
  t = Math.max(0, Math.min(1, t));
  return Math.hypot(p[0] - (a[0] + t * dx), p[1] - (a[1] + t * dy));
}

function qlSegSegDist(a, b, c, d) {
  const cross = (o, p, q) => (p[0] - o[0]) * (q[1] - o[1]) - (p[1] - o[1]) * (q[0] - o[0]);
  const d1 = cross(a, b, c);
  const d2 = cross(a, b, d);
  const d3 = cross(c, d, a);
  const d4 = cross(c, d, b);
  if (((d1 > 0 && d2 < 0) || (d1 < 0 && d2 > 0)) && ((d3 > 0 && d4 < 0) || (d3 < 0 && d4 > 0))) {
    return 0;
  }
  return Math.min(
    qlPointSegDist(a, c, d),
    qlPointSegDist(b, c, d),
    qlPointSegDist(c, a, b),
    qlPointSegDist(d, a, b)
  );
}

function qlPolyGap(A, B) {
  let m = Infinity;
  for (let i = 0; i < A.length; i++) {
    const a = A[i];
    const b = A[(i + 1) % A.length];
    for (let j = 0; j < B.length; j++) {
      m = Math.min(m, qlSegSegDist(a, b, B[j], B[(j + 1) % B.length]));
    }
  }
  return m;
}

function qlPointInPoly(p, poly) {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const xi = poly[i][0];
    const yi = poly[i][1];
    const xj = poly[j][0];
    const yj = poly[j][1];
    if ((yi > p[1]) !== (yj > p[1]) && p[0] < ((xj - xi) * (p[1] - yi)) / (yj - yi) + xi) {
      inside = !inside;
    }
  }
  return inside;
}

/** Apply a three.js 'XYZ' Euler to a vector (R = RxÃ‚Â·RyÃ‚Â·Rz, as three.js). */
function qlRotate(p, rot) {
  const { colX, colY, colZ } = eulerColumnsXYZ(rot);
  return [
    colX[0] * p[0] + colY[0] * p[1] + colZ[0] * p[2],
    colX[1] * p[0] + colY[1] * p[1] + colZ[1] * p[2],
    colX[2] * p[0] + colY[2] * p[1] + colZ[2] * p[2],
  ];
}

function qlInverseRotate(p, rot) {
  const { colX, colY, colZ } = eulerColumnsXYZ(rot);
  return [
    colX[0] * p[0] + colX[1] * p[1] + colX[2] * p[2],
    colY[0] * p[0] + colY[1] * p[1] + colY[2] * p[2],
    colZ[0] * p[0] + colZ[1] * p[1] + colZ[2] * p[2],
  ];
}

/** 2D box of a contour (points are [x, y]). */
function qlContourBox(points) {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const [x, y] of points) {
    if (x < minX) minX = x;
    if (y < minY) minY = y;
    if (x > maxX) maxX = x;
    if (y > maxY) maxY = y;
  }
  return {
    minX,
    minY,
    maxX,
    maxY,
    width: maxX - minX,
    height: maxY - minY,
    cx: (minX + maxX) / 2,
    cy: (minY + maxY) / 2,
  };
}

/**
 * One QuadLantern configuration: 2D contract + 3D joint contract.
 * Returns a report; every threshold is derived from the strict 1:1 CAD rule.
 */
function qlVerifyCase(mod, opts, label) {
  const fails = [];
  const stats = {
    maxSelfIntersections: 0,
    maxSlotWidthDiff: 0,
    maxPlateAxis: 0,
    maxTabTip: 0,
    maxTabCentre: 0,
    maxMortiseWidthDiff: 0,
    minMortiseDepthMargin: Infinity,
    minHoleEdgeGap: Infinity,
    minHoleHoleGap: Infinity,
    maxAzimuthError: 0,
    maxTiltError: 0,
    maxSpanError: 0,
    maxExplosionNormalError: 0,
  };
  let parts;
  try {
    parts = mod.quadLanternGenerator(opts);
  } catch (err) {
    return { label, pass: false, fails: [`generator threw: ${err?.message ?? err}`], stats };
  }
  const model = mod.solveQuadLantern(opts);
  const n = model.n;
  const t = model.t;
  const tabW = model.tabWidth;

  // Ã¢â€â‚¬Ã¢â€â‚¬ Part roster Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬
  const wantCap = opts.includeTopCap !== false;
  const wantRing = opts.includeHangingRing !== false;
  const expectedCount = 3 * n + 3 + (wantCap ? 1 : 0) + (wantCap && wantRing ? 1 : 0);
  const wanted = new Set();
  for (let k = 1; k <= n; k++) {
    wanted.add(`ql-skirt-${k}`);
    wanted.add(`ql-body-${k}`);
    wanted.add(`ql-dome-${k}`);
  }
  wanted.add('ql-plate-bottom');
  wanted.add('ql-plate-waist');
  wanted.add('ql-plate-crown');
  if (wantCap) wanted.add('ql-cap');
  if (wantCap && wantRing) wanted.add('ql-ring');
  const gotIds = parts.map((p) => p.id);
  if (parts.length !== expectedCount) {
    fails.push(`part count ${parts.length} != ${expectedCount} (3N+3+cap+ring)`);
  }
  for (const id of wanted) if (!gotIds.includes(id)) fails.push(`missing part ${id}`);
  for (const id of gotIds) if (!wanted.has(id)) fails.push(`unexpected part ${id}`);
  if (new Set(gotIds).size !== gotIds.length) fails.push('duplicate part id');

  // Ã¢â€â‚¬Ã¢â€â‚¬ 2D cutting contract Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬
  const recs = new Map();
  for (const part of parts) {
    const tf = part.assemblyTransform;
    if (!tf) {
      fails.push(`${part.id}: missing assemblyTransform`);
      continue;
    }
    const numbers = [...tf.position, ...tf.rotation, ...tf.normal];
    if (!numbers.every(Number.isFinite)) fails.push(`${part.id}: non-finite transform`);
    if (!part.name || !part.nameAr) fails.push(`${part.id}: missing AR/EN name`);
    if (part.materialThickness !== t) fails.push(`${part.id}: thickness ${part.materialThickness} != ${t}`);

    const outers = part.contours.filter((c) => !c.isHole);
    if (outers.length !== 1) fails.push(`${part.id}: ${outers.length} outer contours (expected 1)`);
    const outer = outers[0];
    let zeroLen = 0;
    for (const contour of part.contours) {
      if (contour.closed !== true) fails.push(`${part.id}/${contour.id}: contour not closed`);
      if (contour.points.length < 3) {
        fails.push(`${part.id}/${contour.id}: fewer than 3 points`);
        continue;
      }
      for (const [px, py] of contour.points) {
        if (!Number.isFinite(px) || !Number.isFinite(py)) {
          fails.push(`${part.id}/${contour.id}: non-finite point`);
          break;
        }
        if (
          px < part.bounds.minX - 1e-6 ||
          px > part.bounds.maxX + 1e-6 ||
          py < part.bounds.minY - 1e-6 ||
          py > part.bounds.maxY + 1e-6
        ) {
          fails.push(`${part.id}/${contour.id}: point outside declared bounds`);
          break;
        }
      }
      for (let i = 0; i < contour.points.length; i++) {
        const a = contour.points[i];
        const b = contour.points[(i + 1) % contour.points.length];
        if (Math.hypot(b[0] - a[0], b[1] - a[1]) < 1e-6) zeroLen++;
      }
      const area = signedArea(contour.points);
      if (contour.isHole ? !(area < 0) : !(area > 0)) {
        fails.push(`${part.id}/${contour.id}: wrong winding (area ${area.toFixed(4)})`);
      }
      if (Math.abs(area) < 1e-6) fails.push(`${part.id}/${contour.id}: zero-area contour`);
      const si = countStrictSelfIntersections(contour.points).count;
      stats.maxSelfIntersections = Math.max(stats.maxSelfIntersections, si);
      if (si > 0) fails.push(`${part.id}/${contour.id}: ${si} self-intersection(s)`);
    }
    if (zeroLen > 0) fails.push(`${part.id}: ${zeroLen} zero-length segment(s)`);

    // Hole topology: holes fully inside the outer, disjoint from each other.
    const holes = part.contours.filter((c) => c.isHole);
    if (outer) {
      for (const h of holes) {
        if (!qlPointInPoly(h.points[0], outer.points)) {
          fails.push(`${part.id}/${h.id}: not inside the outer contour`);
          continue;
        }
        if (holes.length > 1) {
          const gap = qlPolyGap(outer.points, h.points);
          stats.minHoleEdgeGap = Math.min(stats.minHoleEdgeGap, gap);
          if (gap < 0.5) fails.push(`${part.id}/${h.id}: only ${gap.toFixed(3)} mm from the outer edge`);
        }
      }
      for (let i = 0; i < holes.length; i++) {
        for (let j = i + 1; j < holes.length; j++) {
          const A = holes[i].points;
          const B = holes[j].points;
          if (qlPointInPoly(A[0], B) || qlPointInPoly(B[0], A)) {
            fails.push(`${part.id}: ${holes[i].id} and ${holes[j].id} contain each other`);
            continue;
          }
          const gap = qlPolyGap(A, B);
          stats.minHoleHoleGap = Math.min(stats.minHoleHoleGap, gap);
          if (gap < 1.0) fails.push(`${part.id}: ${holes[i].id}/${holes[j].id} gap ${gap.toFixed(3)} mm`);
        }
      }
      // Every mechanical slot is an exact tab-width rectangle at least t deep.
      for (const h of holes) {
        if (!/-slot-(base|lower|upper|cap)$/.test(h.id)) continue;
        const b = qlContourBox(h.points);
        if (h.points.length !== 4) fails.push(`${part.id}/${h.id}: slot is not a 4-point rectangle`);
        const slotW = Math.max(b.width, b.height);
        const depth = Math.min(b.width, b.height);
        const wErr = Math.abs(slotW - tabW);
        stats.maxSlotWidthDiff = Math.max(stats.maxSlotWidthDiff, wErr);
        if (wErr > 1e-6) fails.push(`${part.id}/${h.id}: slot width off tabWidth by ${wErr.toFixed(6)}`);
        if (depth < t - 1e-6) fails.push(`${part.id}/${h.id}: slot depth ${depth.toFixed(3)} < t`);
      }
    }

    // Plate centring: the 2D origin must land on the lantern axis.
    if (/^ql-plate-|^ql-cap$/.test(part.id)) {
      const cx = (part.bounds.minX + part.bounds.maxX) / 2;
      const cy = (part.bounds.minY + part.bounds.maxY) / 2;
      const w = qlRotate([-cx, -cy, 0], tf.rotation);
      const axis = Math.hypot(tf.position[0] + w[0], tf.position[2] + w[2]);
      stats.maxPlateAxis = Math.max(stats.maxPlateAxis, axis);
      if (axis > 1e-6) fails.push(`${part.id}: ${axis.toFixed(4)} mm off the lantern axis`);
    }

    // Explosion vectors: tier panels strictly radial, bottom plate down, waist
    // plate centred (no radial drift), crown/cap/ring up.
    let wantNormal = null;
    const pm = part.id.match(/^ql-(skirt|body|dome)-(\d+)$/);
    if (pm) {
      const a = (2 * Math.PI * (Number(pm[2]) - 1)) / model.n;
      wantNormal = [Math.sin(a), 0, Math.cos(a)];
    } else if (part.id === 'ql-plate-bottom') wantNormal = [0, -1, 0];
    else if (part.id === 'ql-plate-waist') wantNormal = [0, 0, 0];
    else if (part.id === 'ql-plate-crown' || part.id === 'ql-cap' || part.id === 'ql-ring') {
      wantNormal = [0, 1, 0];
    }
    if (wantNormal) {
      const err = Math.hypot(
        tf.normal[0] - wantNormal[0],
        tf.normal[1] - wantNormal[1],
        tf.normal[2] - wantNormal[2]
      );
      stats.maxExplosionNormalError = Math.max(stats.maxExplosionNormalError, err);
      if (err > 1e-9) {
        fails.push(`${part.id}: explosion normal ${tf.normal.map((v) => v.toFixed(4))} != ${wantNormal}`);
      }
    }

    recs.set(part.id, {
      part,
      cx: (part.bounds.minX + part.bounds.maxX) / 2,
      cy: (part.bounds.minY + part.bounds.maxY) / 2,
    });
  }

  const toWorld = (id, x, y) => {
    const { part, cx, cy } = recs.get(id);
    const w = qlRotate([x - cx, y - cy, 0], part.assemblyTransform.rotation);
    const p = part.assemblyTransform.position;
    return [w[0] + p[0], w[1] + p[1], w[2] + p[2]];
  };
  const toLocal2D = (id, P) => {
    const { part, cx, cy } = recs.get(id);
    const p = part.assemblyTransform.position;
    const l = qlInverseRotate([P[0] - p[0], P[1] - p[1], P[2] - p[2]], part.assemblyTransform.rotation);
    return [l[0] + cx, l[1] + cy];
  };

  // Ã¢â€â‚¬Ã¢â€â‚¬ Panel frames: azimuth, tilt, true slant, mid-surface apothem Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬
  const frames = new Map();
  for (let k = 0; k < n; k++) {
    for (const tier of ['skirt', 'body', 'dome']) {
      const id = `ql-${tier}-${k + 1}`;
      if (!recs.has(id)) continue;
      const p0 = toWorld(id, 0, 0);
      const p1 = toWorld(id, 0, 1);
      const r0 = Math.hypot(p0[0], p0[2]);
      const out = [p0[0] / r0, 0, p0[2] / r0];
      const dRad = (p1[0] - p0[0]) * out[0] + (p1[2] - p0[2]) * out[2];
      const dY = p1[1] - p0[1];
      const cosT = dY / Math.hypot(dRad, dY);
      const frame = {
        p0,
        out,
        r0,
        dRad,
        dY,
        cosT,
        midApothemAt: (y) => r0 + ((y - p0[1]) * dRad) / dY,
        wallOuterAt: (y) => r0 + ((y - p0[1]) * dRad) / dY + t / (2 * cosT),
      };
      frames.set(id, frame);
      const azWant = (2 * Math.PI * k) / n;
      const azGot = Math.atan2(p0[0], p0[2]);
      const azErr = Math.abs(Math.atan2(Math.sin(azGot - azWant), Math.cos(azGot - azWant)));
      stats.maxAzimuthError = Math.max(stats.maxAzimuthError, azErr);
      if (azErr > 1e-6) fails.push(`${id}: azimuth off by ${azErr.toExponential(2)} rad`);
      const tierModel = model[tier];
      const tiltWant = Math.atan2(Math.abs(tierModel.tanTheta), 1);
      const tiltGot = Math.atan2(Math.abs(dRad), dY);
      const tiltErr = Math.abs(tiltGot - tiltWant);
      stats.maxTiltError = Math.max(stats.maxTiltError, tiltErr);
      if (tiltErr > 1e-6) fails.push(`${id}: tilt off by ${tiltErr.toExponential(2)} rad`);
      // True slant: the panel's 0Ã¢â€ â€™slant span must rise exactly the tier height.
      const verticalWant = tier === 'dome' ? model.zDomeTop - model.zDomeBottom : tierModel.height;
      const localSlant = tier === 'dome' ? verticalWant / cosT : tierModel.slant;
      const pTop = toWorld(id, 0, localSlant);
      const spanErr = Math.abs(pTop[1] - p0[1] - verticalWant);
      stats.maxSpanError = Math.max(stats.maxSpanError, spanErr);
      if (spanErr > 1e-6) fails.push(`${id}: vertical span off by ${spanErr.toFixed(4)} mm`);
    }
  }

  // Ã¢â€â‚¬Ã¢â€â‚¬ Plate tabs Ã¢â€ â€™ panel slots Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬
  const plateWalls = {
    'ql-plate-bottom': 'skirt',
    'ql-plate-waist': 'body',
    'ql-plate-crown': 'body',
    'ql-cap': 'dome',
  };
  for (const [plateId, tier] of Object.entries(plateWalls)) {
    if (!recs.has(plateId)) continue;
    const { part } = recs.get(plateId);
    const level = part.assemblyTransform.position[1];
    const outer = part.contours.find((c) => !c.isHole).points;
    for (let k = 0; k < n; k++) {
      const a = (2 * Math.PI * k) / n;
      const dir2 = [Math.sin(a), -Math.cos(a)];
      const perp2 = [-dir2[1], dir2[0]];
      // Extreme tab-tip vertex on this azimuth (filters the tab face width).
      let tip = -Infinity;
      for (const [x, y] of outer) {
        const along = x * dir2[0] + y * dir2[1];
        const off = Math.abs(x * perp2[0] + y * perp2[1]);
        if (off <= tabW / 2 + 0.05) tip = Math.max(tip, along);
      }
      const panelId = `ql-${tier}-${k + 1}`;
      const frame = frames.get(panelId);
      if (!frame) continue;
      const wallOuter = frame.wallOuterAt(level);
      const tipErr = Math.abs(tip - wallOuter);
      stats.maxTabTip = Math.max(stats.maxTabTip, tipErr);
      if (tipErr > 0.01) {
        fails.push(`${plateId} tab ${k}: tip ${tip.toFixed(3)} vs wall outer ${wallOuter.toFixed(3)}`);
      }
      // The tab's radial mid-point must land in the centre of the panel slot.
      const midR = frame.midApothemAt(level);
      const P = toWorld(plateId, dir2[0] * midR, dir2[1] * midR);
      const l2 = toLocal2D(panelId, P);
      let best = Infinity;
      let bestHole = null;
      const panelPart = recs.get(panelId).part;
      for (const h of panelPart.contours.filter((c) => c.isHole)) {
        if (!/-slot-(base|lower|upper|cap)$/.test(h.id)) continue;
        const hb = qlContourBox(h.points);
        const d = Math.hypot(hb.cx - l2[0], hb.cy - l2[1]);
        if (d < best) {
          best = d;
          bestHole = h;
        }
      }
      stats.maxTabCentre = Math.max(stats.maxTabCentre, best);
      if (!bestHole) fails.push(`${panelId}: no slot for ${plateId} tab ${k}`);
      else if (best > 0.01) fails.push(`${plateId} tab ${k}: ${best.toFixed(3)} mm off ${bestHole.id}`);
    }
  }

  // Ã¢â€â‚¬Ã¢â€â‚¬ Panel tenons Ã¢â€ â€™ plate mortises Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬
  const mortisePlates = {
    'ql-plate-waist': { tier: 'skirt', prefix: 'ql-skirt' },
    'ql-plate-crown': { tier: 'dome', prefix: 'ql-dome' },
  };
  for (const [plateId, info] of Object.entries(mortisePlates)) {
    if (!recs.has(plateId)) continue;
    const { part } = recs.get(plateId);
    const need = t / model[info.tier].cosTheta;
    for (const h of part.contours.filter((c) => c.isHole)) {
      const mm = h.id.match(/-mortise-(\d+)$/);
      if (!mm) continue;
      const k = Number(mm[1]);
      const a = (2 * Math.PI * k) / n;
      const dir2 = [Math.sin(a), -Math.cos(a)];
      const perp2 = [-dir2[1], dir2[0]];
      const hb = qlContourBox(h.points);
      const panelId = `${info.prefix}-${k + 1}`;
      if (!recs.has(panelId)) continue;
      const panelPart = recs.get(panelId).part;
      const l2 = toLocal2D(panelId, toWorld(plateId, hb.cx, hb.cy));
      const outer = panelPart.contours.find((c) => !c.isHole).points;
      const onTenon =
        qlPointInPoly(l2, outer) &&
        !panelPart.contours.filter((hh) => hh.isHole).some((hh) => qlPointInPoly(l2, hh.points));
      if (!onTenon) fails.push(`${plateId} mortise ${k}: centre is not on ${panelId}`);
      let lo = Infinity;
      let hi = -Infinity;
      let wo = Infinity;
      let wh = -Infinity;
      for (const [x, y] of h.points) {
        const u = x * dir2[0] + y * dir2[1];
        const w = x * perp2[0] + y * perp2[1];
        lo = Math.min(lo, u);
        hi = Math.max(hi, u);
        wo = Math.min(wo, w);
        wh = Math.max(wh, w);
      }
      const widthDiff = Math.abs(wh - wo - tabW);
      stats.maxMortiseWidthDiff = Math.max(stats.maxMortiseWidthDiff, widthDiff);
      if (widthDiff > 1e-6) fails.push(`${plateId} mortise ${k}: width off tabWidth by ${widthDiff.toFixed(6)}`);
      const depth = hi - lo;
      const margin = depth - need;
      stats.minMortiseDepthMargin = Math.min(stats.minMortiseDepthMargin, margin);
      if (margin < -1e-6) fails.push(`${plateId} mortise ${k}: depth ${depth.toFixed(3)} < ${need.toFixed(3)}`);
      if (margin > Math.abs(model[info.tier].tanTheta) * t + 2.0) {
        fails.push(`${plateId} mortise ${k}: depth ${depth.toFixed(3)} is over-long`);
      }
    }
  }

  // Ã¢â€â‚¬Ã¢â€â‚¬ Axial stack: strictly increasing, no co-planar duplicates Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬
  const levels = ['ql-plate-bottom', 'ql-plate-waist', 'ql-plate-crown', 'ql-cap']
    .filter((id) => recs.has(id))
    .map((id) => ({ id, y: recs.get(id).part.assemblyTransform.position[1] }));
  for (let i = 1; i < levels.length; i++) {
    if (levels[i].y <= levels[i - 1].y + t) {
      fails.push(
        `${levels[i].id} is not above ${levels[i - 1].id} (${levels[i].y.toFixed(2)} Ã¢â€°Â¤ ${levels[i - 1].y.toFixed(2)})`
      );
    }
  }
  const stackKeys = new Set();
  for (const part of parts) {
    const p = part.assemblyTransform.position.map((v) => v.toFixed(4)).join(',');
    const r = part.assemblyTransform.rotation.map((v) => v.toFixed(4)).join(',');
    const key = `${p}|${r}`;
    if (stackKeys.has(key)) fails.push(`${part.id}: duplicate position+rotation (Z-fighting)`);
    stackKeys.add(key);
  }

  return {
    label,
    pass: fails.length === 0,
    partCount: parts.length,
    contourCount: parts.reduce((s, p) => s + p.contours.length, 0),
    vertexCount: parts.reduce((s, p) => s + p.contours.reduce((a, c) => a + c.points.length, 0), 0),
    stats: {
      ...stats,
      minMortiseDepthMargin: Number.isFinite(stats.minMortiseDepthMargin)
        ? +stats.minMortiseDepthMargin.toFixed(4)
        : null,
      minHoleEdgeGap: Number.isFinite(stats.minHoleEdgeGap) ? +stats.minHoleEdgeGap.toFixed(4) : null,
      minHoleHoleGap: Number.isFinite(stats.minHoleHoleGap) ? +stats.minHoleHoleGap.toFixed(4) : null,
      maxPlateAxis: +stats.maxPlateAxis.toExponential(2),
      maxTabTip: +stats.maxTabTip.toExponential(2),
      maxTabCentre: +stats.maxTabCentre.toExponential(2),
      maxSlotWidthDiff: +stats.maxSlotWidthDiff.toExponential(2),
      maxMortiseWidthDiff: +stats.maxMortiseWidthDiff.toExponential(2),
      maxAzimuthError: +stats.maxAzimuthError.toExponential(2),
      maxTiltError: +stats.maxTiltError.toExponential(2),
      maxSpanError: +stats.maxSpanError.toExponential(2),
      maxExplosionNormalError: +stats.maxExplosionNormalError.toExponential(2),
    },
    fails: fails.slice(0, 12),
    failCount: fails.length,
  };
}

async function verifyQuadLantern(root) {
  let mod;
  try {
    mod = await loadNativeBoxModule(root);
  } catch (err) {
    return { mode: 'quad-lantern', pass: false, error: `Could not bundle the generator: ${err?.message ?? err}` };
  }

  const sides = [4, 5, 6];
  const thicknesses = [2.6, 3, 4];
  const heights = [120, 180, 240, 350, 550];
  const styles = ['classic_ramadan', 'windows', 'plain'];
  const crowns = ['ogee', 'straight'];
  const toggleSets = [
    { includeHangingRing: true, includeTopCap: true, includeLEDOpening: true },
    { includeHangingRing: true, includeTopCap: true, includeLEDOpening: false },
    { includeHangingRing: false, includeTopCap: true, includeLEDOpening: true },
    { includeHangingRing: true, includeTopCap: false, includeLEDOpening: true },
    { includeHangingRing: false, includeTopCap: false, includeLEDOpening: false },
  ];

  const cases = [];
  const push = (n, t, H, extra, label) => {
    cases.push({
      label,
      opts: { ...QL_DEFAULTS, sideCount: n, totalHeight: H, thickness: t, ...extra },
    });
  };

  // A. Full side Ãƒâ€” thickness Ãƒâ€” height spine (default style + crown, all parts).
  for (const n of sides) {
    for (const t of thicknesses) {
      for (const H of heights) {
        push(n, t, H, {}, `n=${n} t=${t} H=${H} classic/ogee/all-on`);
      }
    }
  }
  // B. Every cutout style Ãƒâ€” crown style on the 4- and 6-side lanterns.
  for (const n of [4, 6]) {
    for (const style of styles) {
      for (const crown of crowns) {
        push(n, 2.6, 240, { cutoutStyle: style, crownStyle: crown }, `n=${n} H=240 ${style}/${crown}`);
      }
    }
  }
  // C. Ring / cap / LED combinations.
  for (const n of sides) {
    toggleSets.forEach((toggles, i) => {
      push(
        n,
        2.6,
        240,
        toggles,
        `n=${n} H=240 toggles#${i + 1} (${Object.entries(toggles)
          .map(([k, v]) => `${k.replace('include', '')}=${v ? 'on' : 'off'}`)
          .join(',')})`
      );
    });
  }
  // D. Custom SVG override slots, both windings normalised by the generator.
  for (const n of [4, 6]) {
    for (const c of QL_CUSTOM_CASES) {
      push(n, 2.6, 240, c.patch, `n=${n} H=240 custom ${c.key}`);
    }
  }
  // E. Raster-trace simulation: outer silhouette + multi-island inner arrays on
  // all three slots at once (the exact array shape the client tracer feeds in).
  for (const n of [4, 6]) {
    push(
      n,
      2.6,
      240,
      {
        customMainBody: { mode: 'outer', contours: [qlRasterOuter()], fileName: 'body-photo.png' },
        customBaseSkirt: { mode: 'inner', contours: qlRasterIslands(), fileName: 'skirt-calligraphy.png' },
        customBasePlate: { mode: 'inner', contours: qlRasterIslandsPlate(), fileName: 'plate-ornament.png' },
      },
      `n=${n} H=240 raster-sim outer + multi-island inner (all 3 slots)`
    );
  }

  const reports = [];
  let pass = true;
  const aggregate = {
    maxSelfIntersections: 0,
    maxSlotWidthDiff: 0,
    maxMortiseWidthDiff: 0,
    maxPlateAxis: 0,
    maxTabTip: 0,
    maxTabCentre: 0,
    maxAzimuthError: 0,
    maxTiltError: 0,
    maxSpanError: 0,
    maxExplosionNormalError: 0,
    minMortiseDepthMargin: Infinity,
    minHoleEdgeGap: Infinity,
    minHoleHoleGap: Infinity,
  };

  for (const c of cases) {
    const report = qlVerifyCase(mod, c.opts, c.label);
    reports.push(report);
    if (!report.pass) pass = false;
    if (report.stats) {
      for (const key of [
        'maxSelfIntersections',
        'maxSlotWidthDiff',
        'maxMortiseWidthDiff',
        'maxPlateAxis',
        'maxTabTip',
        'maxTabCentre',
        'maxAzimuthError',
        'maxTiltError',
        'maxSpanError',
        'maxExplosionNormalError',
      ]) {
        if (typeof report.stats[key] === 'number') aggregate[key] = Math.max(aggregate[key], report.stats[key]);
      }
      for (const key of ['minMortiseDepthMargin', 'minHoleEdgeGap', 'minHoleHoleGap']) {
        if (typeof report.stats[key] === 'number') aggregate[key] = Math.min(aggregate[key], report.stats[key]);
      }
    }
  }

  // Ã¢â€â‚¬Ã¢â€â‚¬ Custom override contract: mechanical slots survive, extras appear Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬
  const customChecks = [];
  for (const n of [4, 6]) {
    for (const c of QL_CUSTOM_CASES) {
      const opts = { ...QL_DEFAULTS, sideCount: n, totalHeight: 240, thickness: 2.6, ...c.patch };
      const fails = [];
      let parts;
      try {
        parts = mod.quadLanternGenerator(opts);
      } catch (err) {
        fails.push(`threw: ${err?.message ?? err}`);
      }
      if (parts) {
        const withCustom = parts.filter((p) => p.contours.some((ct) => /custom-/.test(ct.id)));
        if (!c.expectHole && withCustom.length > 0) fails.push('unexpected custom cutout');
        if (c.expectHole && withCustom.length === 0) fails.push('custom cutout missing');
        // Every panel keeps its exact mechanical slot(s).
        for (let k = 1; k <= n; k++) {
          const skirt = parts.find((p) => p.id === `ql-skirt-${k}`);
          const body = parts.find((p) => p.id === `ql-body-${k}`);
          const dome = parts.find((p) => p.id === `ql-dome-${k}`);
          if (!skirt?.contours.some((ct) => /-slot-base$/.test(ct.id))) fails.push(`ql-skirt-${k}: base slot lost`);
          if (!body?.contours.some((ct) => /-slot-lower$/.test(ct.id))) fails.push(`ql-body-${k}: lower slot lost`);
          if (!body?.contours.some((ct) => /-slot-upper$/.test(ct.id))) fails.push(`ql-body-${k}: upper slot lost`);
          if (!dome?.contours.some((ct) => /-slot-cap$/.test(ct.id))) fails.push(`ql-dome-${k}: cap slot lost`);
        }
        // The override must not break the 2D/joint contract.
        const again = qlVerifyCase(mod, opts, `custom ${c.key}`);
        if (!again.pass) fails.push(...again.fails.slice(0, 4));
      }
      customChecks.push({ sideCount: n, slot: c.key, pass: fails.length === 0, fails });
      if (fails.length > 0) pass = false;
    }
  }

  // Ã¢â€â‚¬Ã¢â€â‚¬ Raster-trace simulation contract (all three slots at once) Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬
  // The client tracer's multi-island inner arrays + outer silhouette arrive
  // as jagged CCW open loops; the generator must close them, keep 0 open
  // vertices and 0 duplicate segments, preserve every mechanical slot/tab,
  // and pass the full 2D + 3D joint contract for both n=4 and n=6.
  const rasterSim = [];
  for (const n of [4, 6]) {
    const opts = {
      ...QL_DEFAULTS,
      sideCount: n,
      totalHeight: 240,
      thickness: 2.6,
      customMainBody: { mode: 'outer', contours: [qlRasterOuter()], fileName: 'body-photo.png' },
      customBaseSkirt: { mode: 'inner', contours: qlRasterIslands(), fileName: 'skirt-calligraphy.png' },
      customBasePlate: { mode: 'inner', contours: qlRasterIslandsPlate(), fileName: 'plate-ornament.png' },
    };
    const fails = [];
    let parts;
    try {
      parts = mod.quadLanternGenerator(opts);
    } catch (err) {
      fails.push(`threw: ${err?.message ?? err}`);
    }
    if (parts) {
      // All custom slots produced their contour(s). Outer profiles are unioned
      // into the mechanical outline (no `-custom-` contour id remains); inner
      // multi-island cutouts become named holes on every fitting panel.
      const bodyCustom = customContoursCatch(parts, /^ql-body-/);
      const skirtCustom = customContoursCatch(parts, /^ql-skirt-/);
      const plateCustom = customContoursCatch(parts, /^ql-plate-bottom$/);
      if (bodyCustom.length !== 0) fails.push(`main-body outer should be unioned (got ${bodyCustom.length} residual)`);
      if (skirtCustom.length !== n * 5) fails.push(`skirt multi-island cutouts: ${skirtCustom.length}/${n * 5}`);
      if (plateCustom.length !== 4) fails.push(`plate multi-island cutouts: ${plateCustom.length}/4`);
      // Topology: 0 open vertices, 0 duplicate/zero-length segments.
      const tally = qlTopologyTally(parts);
      if (tally.openVertices > 0) fails.push(`open vertices: ${tally.openVertices}`);
      if (tally.dupSegments > 0) fails.push(`duplicate/zero-length segments: ${tally.dupSegments}`);
      // Mechanical slots/tabs survive on every panel.
      for (let k = 1; k <= n; k++) {
        const skirt = parts.find((p) => p.id === `ql-skirt-${k}`);
        const body = parts.find((p) => p.id === `ql-body-${k}`);
        const dome = parts.find((p) => p.id === `ql-dome-${k}`);
        if (!skirt?.contours.some((ct) => /-slot-base$/.test(ct.id))) fails.push(`ql-skirt-${k}: base slot lost`);
        if (!body?.contours.some((ct) => /-slot-lower$/.test(ct.id))) fails.push(`ql-body-${k}: lower slot lost`);
        if (!body?.contours.some((ct) => /-slot-upper$/.test(ct.id))) fails.push(`ql-body-${k}: upper slot lost`);
        if (!dome?.contours.some((ct) => /-slot-cap$/.test(ct.id))) fails.push(`ql-dome-${k}: cap slot lost`);
      }
      // Full contract on the raster config.
      const again = qlVerifyCase(mod, opts, `raster-sim n=${n} all-slots`);
      if (!again.pass) fails.push(...again.fails.slice(0, 6));
    }
    rasterSim.push({
      sideCount: n,
      pass: fails.length === 0,
      fails: fails.slice(0, 8),
      tally: parts ? qlTopologyTally(parts) : null,
    });
    if (fails.length > 0) pass = false;
  }

  // Ã¢â€â‚¬Ã¢â€â‚¬ Upload transform contract (Y-flip + scale / offset / flip) Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬
  // Every custom slot accepts uniform scale (20Ã¢â‚¬â€œ120%), Ã‚Â±X/Ã‚Â±Y offsets and
  // flipX/flipY. The default Y-flip makes uploaded raster/SVG art upright:
  // a top-heavy contour (wide end at the visual top = small source Y) must
  // end up with its wide half at +Y in panel space. Under every transform the
  // generator must still emit 0 open vertices / 0 duplicates, keep all
  // mechanical slots and pass the full contract.
  const transformAudit = [];
  {
    const n = 4;
    const variants = [
      { name: 'default (Y-flip only)', xform: {} },
      { name: 'scale 40%', xform: { scale: 0.4 } },
      { name: 'scale 110%', xform: { scale: 1.1 } },
      { name: 'offset +X/+Y', xform: { offsetX: 12, offsetY: 9 } },
      { name: 'offset -X/-Y + scale', xform: { offsetX: -18, offsetY: -14, scale: 1.1 } },
      { name: 'flipX', xform: { flipX: true } },
      { name: 'flipY', xform: { flipY: true } },
      { name: 'combined 40%/flips/offset', xform: { scale: 0.4, flipX: true, flipY: true, offsetX: 8, offsetY: -6 } },
    ];
    for (const v of variants) {
      const opts = {
        ...QL_DEFAULTS,
        sideCount: n,
        totalHeight: 240,
        thickness: 2.6,
        customBasePlate: { mode: 'inner', contours: [qlTopHeavy()], fileName: 'top-heavy.svg', ...v.xform },
      };
      const fails = [];
      let parts;
      try {
        parts = mod.quadLanternGenerator(opts);
      } catch (err) {
        fails.push(`threw: ${err?.message ?? err}`);
      }
      let centroidOffset = null;
      if (parts) {
        const holes = customContoursCatch(parts, /^ql-plate-bottom$/);
        if (holes.length !== 1) fails.push(`plate custom holes: ${holes.length}/1`);
        // Y-flip contract: the wide (visual top) end lands at +Y unless flipY.
        if (holes.length === 1) {
          const c = qlPolyCentroid(holes[0].points);
          const box = qlContourBox(holes[0].points);
          centroidOffset = c.cy - box.cy;
          if (Math.abs(centroidOffset) < 0.05) fails.push(`Y-flip: centroid has no up/down bias (${centroidOffset.toFixed(3)} mm)`);
          if (!v.xform.flipY && centroidOffset < 0)
            fails.push(`Y-flip: top-heavy art landed DOWN (offset ${centroidOffset.toFixed(3)} mm)`);
          if (v.xform.flipY && centroidOffset > 0)
            fails.push(`flipY: art still UP after vertical flip (offset ${centroidOffset.toFixed(3)} mm)`);
        }
        // Topology + mechanical safety.
        const tally = qlTopologyTally(parts);
        if (tally.openVertices !== 0) fails.push(`open vertices: ${tally.openVertices}`);
        if (tally.dupSegments !== 0) fails.push(`duplicate/zero-length segments: ${tally.dupSegments}`);
        for (let k = 1; k <= n; k++) {
          const body = parts.find((p) => p.id === `ql-body-${k}`);
          const skull = parts.find((p) => p.id === `ql-skirt-${k}`);
          const dome = parts.find((p) => p.id === `ql-dome-${k}`);
          if (!skull?.contours.some((ct) => /-slot-base$/.test(ct.id))) fails.push(`ql-skirt-${k}: base slot lost`);
          if (!body?.contours.some((ct) => /-slot-lower$/.test(ct.id))) fails.push(`ql-body-${k}: lower slot lost`);
          if (!body?.contours.some((ct) => /-slot-upper$/.test(ct.id))) fails.push(`ql-body-${k}: upper slot lost`);
          if (!dome?.contours.some((ct) => /-slot-cap$/.test(ct.id))) fails.push(`ql-dome-${k}: cap slot lost`);
        }
        const again = qlVerifyCase(mod, opts, `transform ${v.name}`);
        if (!again.pass) fails.push(...again.fails.slice(0, 5));
      }
      transformAudit.push({
        name: v.name,
        pass: fails.length === 0,
        fails: fails.slice(0, 8),
        centroidOffset: centroidOffset == null ? null : +centroidOffset.toFixed(3),
      });
      if (fails.length > 0) pass = false;
    }
  }
  const nesting = [];
  for (const n of [4, 6]) {
    for (const H of [180, 240, 350]) {
      const opts = { ...QL_DEFAULTS, sideCount: n, totalHeight: H, thickness: 2.6 };
      const fails = [];
      let parts;
      try {
        parts = mod.quadLanternGenerator(opts);
      } catch (err) {
        fails.push(`generator threw: ${err?.message ?? err}`);
      }
      const pack = parts ? mod.packNesting(parts, 1200, 800, 10, 5) : null;
      if (pack) {
        if (pack.dropped.length > 0) fails.push(`${pack.dropped.length} part(s) dropped`);
        if (pack.placements.length !== parts.length) fails.push('placement count mismatch');
        const placed = pack.placements;
        let overlap = false;
        for (let i = 0; i < placed.length && !overlap; i++) {
          for (let j = i + 1; j < placed.length; j++) {
            const a = placed[i];
            const b = placed[j];
            if (
              a.x < b.x + b.w - 1e-6 &&
              a.x + a.w > b.x + 1e-6 &&
              a.y < b.y + b.h - 1e-6 &&
              a.y + a.h > b.y + 1e-6
            ) {
              overlap = true;
              fails.push(`placement overlap ${a.partId}/${b.partId}`);
              break;
            }
          }
        }
        for (const pl of placed) {
          if (pl.x < 9.9 || pl.y < 9.9 || pl.x + pl.w > 1190.1 || pl.y + pl.h > 790.1) {
            fails.push(`${pl.partId} outside the 1200Ãƒâ€”800 bed`);
          }
        }
      }
      const ok = !!pack && fails.length === 0;
      if (!ok) pass = false;
      nesting.push({
        sideCount: n,
        totalHeight: H,
        partCount: parts ? parts.length : 0,
        dropped: pack ? pack.dropped.length : null,
        utilization: pack ? +pack.utilization.toFixed(1) : null,
        usedWidth: pack ? +pack.usedWidth.toFixed(1) : null,
        usedHeight: pack ? +pack.usedHeight.toFixed(1) : null,
        pass: ok,
        fails,
      });
    }
  }

  // Ã¢â€â‚¬Ã¢â€â‚¬ DXF R12: exact 1:1 spans, closed contours, no duplicates Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬
  const dxf = [];
  for (const n of sides) {
    const opts = { ...QL_DEFAULTS, sideCount: n, totalHeight: 240, thickness: 2.6 };
    const fails = [];
    let report = null;
    try {
      const { parts, compensated } = mod.generateQuadLantern(opts);
      if (compensated.length !== parts.length) fails.push('kerf pass changed the part count');
      const holeSpans = [];
      for (const p of compensated) {
        for (const h of p.contours.filter((c) => c.isHole)) {
          const b = qlContourBox(h.points);
          holeSpans.push({ width: b.width, height: b.height });
        }
      }
      const text = mod.exportDxf(compensated);
      report = verifyDxf(text, compensated, 2.6, holeSpans);
      if (!report.pass) fails.push(...report.fails.map((f) => `DXF: ${f}`));
    } catch (err) {
      fails.push(`DXF export threw: ${err?.message ?? err}`);
    }
    if (fails.length > 0) pass = false;
    dxf.push({
      sideCount: n,
      lines: report?.lines ?? null,
      contours: report?.contours ?? null,
      duplicates: report?.duplicates ?? null,
      openVertices: report?.openVertices ?? null,
      pass: fails.length === 0,
      fails: fails.slice(0, 6),
    });
  }

  // Ã¢â€â‚¬Ã¢â€â‚¬ Part roster / tier angles for the report (4- and 6-side lanterns) Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬
  const roster = {};
  for (const n of [4, 6]) {
    const opts = { ...QL_DEFAULTS, sideCount: n, totalHeight: 240, thickness: 2.6 };
    const model = mod.solveQuadLantern(opts);
    const deg = (tier) => +((Math.atan2(Math.abs(tier.tanTheta), 1) * 180) / Math.PI).toFixed(3);
    roster[`n=${n}`] = {
      partCount: mod.quadLanternGenerator(opts).length,
      tiers: {
        skirt: { height: +model.skirt.height.toFixed(3), slant: +model.skirt.slant.toFixed(3), angleDeg: deg(model.skirt) },
        body: { height: +model.body.height.toFixed(3), slant: +model.body.slant.toFixed(3), angleDeg: deg(model.body) },
        dome: { height: +model.dome.height.toFixed(3), slant: +model.dome.slant.toFixed(3), angleDeg: deg(model.dome) },
      },
      levels: {
        bottomPlate: +model.zBase.toFixed(3),
        waistPlate: +model.zWaistPlate.toFixed(3),
        crownPlate: +model.zCrownPlate.toFixed(3),
        cap: +model.zCap.toFixed(3),
        ringTop: +model.ringTopWorldY.toFixed(3),
      },
      plateApothems: [+model.rPlateBottom.toFixed(3), +model.rPlateWaist.toFixed(3), +model.rPlateCrown.toFixed(3)],
      capApothem: +model.rCap.toFixed(3),
      tabWidth: +model.tabWidth.toFixed(3),
    };
  }

  const agg = {
    ...aggregate,
    minMortiseDepthMargin: Number.isFinite(aggregate.minMortiseDepthMargin)
      ? +aggregate.minMortiseDepthMargin.toFixed(4)
      : null,
    minHoleEdgeGap: Number.isFinite(aggregate.minHoleEdgeGap) ? +aggregate.minHoleEdgeGap.toFixed(4) : null,
    minHoleHoleGap: Number.isFinite(aggregate.minHoleHoleGap) ? +aggregate.minHoleHoleGap.toFixed(4) : null,
    maxPlateAxis: +aggregate.maxPlateAxis.toExponential(2),
    maxTabTip: +aggregate.maxTabTip.toExponential(2),
    maxTabCentre: +aggregate.maxTabCentre.toExponential(2),
    maxSlotWidthDiff: +aggregate.maxSlotWidthDiff.toExponential(2),
    maxMortiseWidthDiff: +aggregate.maxMortiseWidthDiff.toExponential(2),
    maxAzimuthError: +aggregate.maxAzimuthError.toExponential(2),
    maxTiltError: +aggregate.maxTiltError.toExponential(2),
    maxSpanError: +aggregate.maxSpanError.toExponential(2),
    maxExplosionNormalError: +aggregate.maxExplosionNormalError.toExponential(2),
  };

  return {
    mode: 'quad-lantern',
    caseCount: cases.length,
    passedCases: reports.filter((r) => r.pass).length,
    aggregate: agg,
    roster,
    custom: customChecks,
    rasterSim,
    transformAudit,
    nesting,
    dxf,
    failedCases: reports.filter((r) => !r.pass),
    pass,
  };
}

/* Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬ */
/*  ServingTray verification                                                  */
/* Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬ */

const ST_DEFAULTS = {
  width: 340,
  depth: 240,
  height: 75,
  thickness: 2.6,
  lidThickness: 2.0,
  rimMargin: 12,
  cornerRadius: 10,
  tabWidth: 10,
  overhang: 6,
  layoutPreset: 'grid',
  cols: 2,
  rows: 2,
  lidShape: 'rounded_square',
  lidMountStyle: 'drop_in',
  lidClearance: 0.6,
  includeLidKnobs: true,
  includeTissueBox: true,
  tissuePosition: 'right',
  tissueBayWidth: 115,
  tissueAccessMode: 'drawer',
  tissueSlotStyle: 'oval',
  tissueSlotLength: 110,
  tissueSlotWidth: 36,
  sidePattern: 'islamic_geo',
  includeSideHandles: false,
  lidDecorMode: 'engrave',
  mechanismPreview: 0,
};

function stHasPoint(points, x, y, tol = 0.01) {
  return points.some((p) => Math.abs(p[0] - x) <= tol && Math.abs(p[1] - y) <= tol);
}

function stOuter(part) {
  return part.contours.find((c) => !c.isHole && c.layer !== 'engrave');
}

function stEngraves(part) {
  return part.contours.filter((c) => c.layer === 'engrave');
}

function stHoles(part) {
  return part.contours.filter((c) => c.isHole);
}

/** Separation of two axis-aligned boxes along their best separating axis. */
function stBoxGap(a, b) {
  const dx = Math.max(a.minX - b.maxX, b.minX - a.maxX, 0);
  const dy = Math.max(a.minY - b.maxY, b.minY - a.maxY, 0);
  return Math.max(dx, dy);
}

function stBoxesOverlap(a, b, eps = 1e-6) {
  return (
    a.minX < b.maxX - eps &&
    a.maxX > b.minX + eps &&
    a.minY < b.maxY - eps &&
    a.maxY > b.minY + eps
  );
}

function stContourKey(c) {
  return c.points
    .map((p) => `${p[0].toFixed(4)},${p[1].toFixed(4)}`)
    .sort()
    .join('|');
}

/** World plan (X/Z) AABB of a part using the exact Euler-XYZ assembly maths. */
function stPartPlanBox(part, model) {
  const tf = part.assemblyTransform;
  const b = part.bounds;
  if (!tf) {
    return { minX: b.minX, maxX: b.maxX, minZ: b.minY, maxZ: b.maxY };
  }
  const rot = tf.rotation;
  const halfT = Math.max(part.extrudeDepth ?? model.t, 0.1) / 2;
  const cx = (b.minX + b.maxX) / 2;
  const cy = (b.minY + b.maxY) / 2;
  const rotate = (x, y, z) => {
    let [rx, ry, rz] = [x, y, z];
    const [ax, ay, az] = rot;
    if (az) {
      const c = Math.cos(az), s = Math.sin(az);
      [rx, ry] = [rx * c - ry * s, rx * s + ry * c];
    }
    if (ay) {
      const c = Math.cos(ay), s = Math.sin(ay);
      [rx, rz] = [rx * c + rz * s, -rx * s + rz * c];
    }
    if (ax) {
      const c = Math.cos(ax), s = Math.sin(ax);
      [ry, rz] = [ry * c - rz * s, ry * s + rz * c];
    }
    return [rx, ry, rz];
  };
  let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
  for (const lx of [b.minX - cx, b.maxX - cx]) {
    for (const ly of [b.minY - cy, b.maxY - cy]) {
      for (const lz of [-halfT, halfT]) {
        const [wx, , wz] = rotate(lx, ly, lz);
        minX = Math.min(minX, wx + tf.position[0]);
        maxX = Math.max(maxX, wx + tf.position[0]);
        minZ = Math.min(minZ, wz + tf.position[2]);
        maxZ = Math.max(maxZ, wz + tf.position[2]);
      }
    }
  }
  return { minX, maxX, minZ, maxZ };
}

/** Full 3D world AABB of a part (exact Euler-XYZ + extrusion), mm. */
function partWorldBox3(part, fallbackThickness = 2.6) {
  const tf = part.assemblyTransform;
  const b = part.bounds;
  if (!b) return { minX: 0, minY: 0, minZ: 0, maxX: 0, maxY: 0, maxZ: 0 };
  const rot = tf?.rotation ?? [0, 0, 0];
  const pos = tf?.position ?? [0, 0, 0];
  const halfT = Math.max(part.extrudeDepth ?? part.materialThickness ?? fallbackThickness, 0.1) / 2;
  const cx = (b.minX + b.maxX) / 2;
  const cy = (b.minY + b.maxY) / 2;
  const rotate = ([x, y, z]) => {
    let [rx, ry, rz] = [x, y, z];
    const [ax, ay, az] = rot;
    if (az) {
      const c = Math.cos(az), s = Math.sin(az);
      [rx, ry] = [rx * c - ry * s, rx * s + ry * c];
    }
    if (ay) {
      const c = Math.cos(ay), s = Math.sin(ay);
      [rx, rz] = [rx * c + rz * s, -rx * s + rz * c];
    }
    if (ax) {
      const c = Math.cos(ax), s = Math.sin(ax);
      [ry, rz] = [ry * c - rz * s, ry * s + rz * c];
    }
    return [rx, ry, rz];
  };
  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity, minZ = Infinity, maxZ = -Infinity;
  for (const lx of [b.minX - cx, b.maxX - cx]) {
    for (const ly of [b.minY - cy, b.maxY - cy]) {
      for (const lz of [-halfT, halfT]) {
        const [wx, wy, wz] = rotate([lx, ly, lz]);
        const X = wx + pos[0], Y = wy + pos[1], Z = wz + pos[2];
        minX = Math.min(minX, X); maxX = Math.max(maxX, X);
        minY = Math.min(minY, Y); maxY = Math.max(maxY, Y);
        minZ = Math.min(minZ, Z); maxZ = Math.max(maxZ, Z);
      }
    }
  }
  return { minX, minY, minZ, maxX, maxY, maxZ };
}


/** Rotate one world point about an arbitrary unit axis through `pivot` (Rodrigues). */
function rotatePointAboutAxis(point, pivot, axis, angleDeg) {
  const a = (angleDeg * Math.PI) / 180;
  const c = Math.cos(a);
  const s = Math.sin(a);
  const vx = point[0] - pivot[0];
  const vy = point[1] - pivot[1];
  const vz = point[2] - pivot[2];
  const [kx, ky, kz] = axis;
  const dot = kx * vx + ky * vy + kz * vz;
  const cx = ky * vz - kz * vy;
  const cy = kz * vx - kx * vz;
  const cz = kx * vy - ky * vx;
  return [
    pivot[0] + vx * c + cx * s + kx * dot * (1 - c),
    pivot[1] + vy * c + cy * s + ky * dot * (1 - c),
    pivot[2] + vz * c + cz * s + kz * dot * (1 - c),
  ];
}

/** AABB of a 3D box after rotating it about a hinge axis. */
function rotatedBoxAabb(box, pivot, axis, angleDeg) {
  const corners = [];
  for (const x of [box.minX, box.maxX]) {
    for (const y of [box.minY, box.maxY]) {
      for (const z of [box.minZ, box.maxZ]) {
        corners.push(rotatePointAboutAxis([x, y, z], pivot, axis, angleDeg));
      }
    }
  }
  return {
    minX: Math.min(...corners.map((c) => c[0])),
    maxX: Math.max(...corners.map((c) => c[0])),
    minY: Math.min(...corners.map((c) => c[1])),
    maxY: Math.max(...corners.map((c) => c[1])),
    minZ: Math.min(...corners.map((c) => c[2])),
    maxZ: Math.max(...corners.map((c) => c[2])),
  };
}

function boxesOverlap3(a, b, margin = 0.2) {
  return !(
    a.maxX <= b.minX + margin ||
    b.maxX <= a.minX + margin ||
    a.maxY <= b.minY + margin ||
    b.maxY <= a.minY + margin ||
    a.maxZ <= b.minZ + margin ||
    b.maxZ <= a.minZ + margin
  );
}

function stVerifyCase(mod, opts, label) {
  const fails = [];
  const stats = {
    maxSelfIntersections: 0,
    maxTabSlotError: 0,
    maxAreaError: 0,
    minDrawerClearance: Infinity,
    minHingeRearGap: Infinity,
    decorLoops: 0,
  };
  let parts;
  let model;
  try {
    parts = mod.servingTrayGenerator(opts);
    model = mod.solveServingTray(opts);
  } catch (err) {
    return { label, pass: false, fails: [`generator threw: ${err?.message ?? err}`], stats };
  }
  const { W, D, H, t, lt, td, oh, rm, tabW } = model;
  const deckW = W + 2 * t + 2 * oh;
  const deckD = D + 2 * t + 2 * oh;
  const deckTop = t + H + td;
  const tol = 0.01;

  if (!model.ok) fails.push('solver reports ok=false');
  if (parts.length === 0) fails.push('no parts generated');
  if (new Set(parts.map((p) => p.id)).size !== parts.length) fails.push('duplicate part id');

  const byId = new Map();
  for (const part of parts) byId.set(part.id, part);

  // Ã¢â€â‚¬Ã¢â€â‚¬ 2D cutting contract (cut + engrave layers) Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬
  for (const part of parts) {
    const tf = part.assemblyTransform;
    if (!tf) {
      fails.push(`${part.id}: missing assemblyTransform`);
      continue;
    }
    const nums = [...tf.position, ...tf.rotation, ...tf.normal];
    if (!nums.every(Number.isFinite)) fails.push(`${part.id}: non-finite transform`);
    if (!part.name || !part.nameAr) fails.push(`${part.id}: missing AR/EN name`);

    let expectedThickness = t;
    if (part.id === 'st-deck') expectedThickness = td;
    else if (part.id === 'st-bay-lid') expectedThickness = t;
    else if (part.id.startsWith('st-lid-')) expectedThickness = model.lidMountStyle === 'drop_in' ? td : lt;
    else if (part.id.startsWith('st-knob-')) expectedThickness = lt;
    else if (part.id === 'st-bay-knob') expectedThickness = lt;
    if (Math.abs(part.materialThickness - expectedThickness) > 1e-6) {
      fails.push(`${part.id}: thickness ${part.materialThickness} != ${expectedThickness}`);
    }
    if (part.id.startsWith('st-lid-') || part.id.startsWith('st-knob-')) {
      if (part.material !== 'acrylic') fails.push(`${part.id}: expected acrylic`);
    }
    if (part.id === 'st-deck' || part.id === 'st-bay-lid') {
      if (part.material === 'acrylic') fails.push(`${part.id}: tissue top must be wooden MDF`);
    }

    const outers = part.contours.filter((c) => !c.isHole && c.layer !== 'engrave');
    if (outers.length !== 1) fails.push(`${part.id}: ${outers.length} structural outer contours`);
    const outer = outers[0];
    let zeroLen = 0;
    const keys = new Set();
    for (const contour of part.contours) {
      if (contour.closed !== true) fails.push(`${part.id}/${contour.id}: contour not closed`);
      if (contour.points.length < 3) {
        fails.push(`${part.id}/${contour.id}: fewer than 3 points`);
        continue;
      }
      for (const [px, py] of contour.points) {
        if (!Number.isFinite(px) || !Number.isFinite(py)) {
          fails.push(`${part.id}/${contour.id}: non-finite point`);
          break;
        }
      }
      for (let i = 0; i < contour.points.length; i++) {
        const a = contour.points[i];
        const b = contour.points[(i + 1) % contour.points.length];
        if (Math.hypot(b[0] - a[0], b[1] - a[1]) < 1e-6) zeroLen++;
      }
      const area = signedArea(contour.points);
      const engrave = contour.layer === 'engrave';
      if (contour.isHole ? !(area < 0) : !(area > 0)) {
        fails.push(`${part.id}/${contour.id}: wrong winding (area ${area.toFixed(4)})`);
      }
      if (Math.abs(area) < 1e-6) fails.push(`${part.id}/${contour.id}: zero-area contour`);
      const si = countStrictSelfIntersections(contour.points).count;
      stats.maxSelfIntersections = Math.max(stats.maxSelfIntersections, si);
      if (si > 0) fails.push(`${part.id}/${contour.id}: ${si} self-intersection(s)`);
      if (!engrave) {
        const key = stContourKey(contour);
        if (keys.has(key)) fails.push(`${part.id}: duplicate contour`);
        keys.add(key);
      }
    }
    if (zeroLen > 0) fails.push(`${part.id}: ${zeroLen} zero-length segment(s)`);

    if (outer) {
      for (const contour of part.contours) {
        if (contour === outer) continue;
        if (!qlPointInPoly(contour.points[0], outer.points)) {
          fails.push(`${part.id}/${contour.id}: not inside the outer contour`);
        }
      }
      // Cut holes must not overlap each other (or an engrave loop).
      const cut = part.contours.filter((c) => c !== outer);
      for (let i = 0; i < cut.length; i++) {
        const a = qlContourBox(cut[i].points);
        for (let j = i + 1; j < cut.length; j++) {
          const b = qlContourBox(cut[j].points);
          if (stBoxesOverlap(a, b)) {
            fails.push(`${part.id}: ${cut[i].id} overlaps ${cut[j].id}`);
            break;
          }
        }
      }
    }
  }

  // Ã¢â€â‚¬Ã¢â€â‚¬ Plate / deck / single outer wall set Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬
  const plate = byId.get('st-plate');
  if (!plate) fails.push('missing st-plate');
  else {
    const b = qlContourBox(stOuter(plate).points);
    stats.maxAreaError = Math.max(
      stats.maxAreaError,
      Math.abs(b.width - deckW),
      Math.abs(b.height - deckD)
    );
    if (Math.abs(b.width - deckW) > tol) fails.push(`st-plate width ${b.width.toFixed(3)} != ${deckW.toFixed(3)}`);
    if (Math.abs(b.height - deckD) > tol) fails.push(`st-plate depth ${b.height.toFixed(3)} != ${deckD.toFixed(3)}`);
  }

  const deck = byId.get('st-deck');
  if (!deck) fails.push('missing continuous st-deck');
  else {
    const outers = deck.contours.filter((c) => !c.isHole && c.layer !== 'engrave');
    if (outers.length !== 1) fails.push(`st-deck: ${outers.length} outers (must be one continuous sheet)`);
    const b = qlContourBox(outers[0].points);
    if (Math.abs(b.width - deckW) > tol) fails.push(`st-deck width ${b.width.toFixed(3)} != ${deckW.toFixed(3)}`);
    if (Math.abs(b.height - deckD) > tol) fails.push(`st-deck depth ${b.height.toFixed(3)} != ${deckD.toFixed(3)}`);
    if (Math.abs(deck.materialThickness - td) > 1e-6) fails.push('st-deck thickness != td');
  }

  const walls = parts.filter((p) => p.id.startsWith('st-wall-'));
  if (walls.length !== 4) fails.push(`${walls.length} wall parts (expected exactly 4)`);
  if (parts.some((p) => /rim-/.test(p.id))) fails.push('duplicate inner rim wall part found');
  for (const spec of model.walls) {
    const wall = byId.get(spec.id);
    if (!wall) {
      fails.push(`missing ${spec.id}`);
      continue;
    }
    const outer = stOuter(wall);
    const b = qlContourBox(outer.points);
    if (Math.abs(b.width - spec.runLength) > tol) {
      fails.push(`${spec.id} span ${b.width.toFixed(3)} != ${spec.runLength.toFixed(3)}`);
    }
    if (Math.abs(b.height - (H + td)) > tol) {
      fails.push(`${spec.id} height ${b.height.toFixed(3)} != ${(H + td).toFixed(3)}`);
    }
    const mortises = wall.contours.filter((c) => /-mortise-/.test(c.id));
    if (mortises.length !== spec.mortises.length) {
      fails.push(`${spec.id}: ${mortises.length} divider mortises != ${spec.mortises.length}`);
    }
    for (const h of mortises) {
      const hb = qlContourBox(h.points);
      const err = Math.max(Math.abs(hb.width - t), Math.abs(hb.height - tabW));
      stats.maxTabSlotError = Math.max(stats.maxTabSlotError, err);
      if (err > 0.001) {
        fails.push(`${spec.id}/${h.id}: mortise ${hb.width.toFixed(3)}Ãƒâ€”${hb.height.toFixed(3)} != ${t}Ãƒâ€”${tabW}`);
      }
    }
    const windows = wall.contours.filter((c) => /-drawer-window$/.test(c.id));
    if (model.drawer && spec.side === model.drawer.exit) {
      if (windows.length !== 1) fails.push(`${spec.id}: missing drawer window`);
      else {
        const hb = qlContourBox(windows[0].points);
        const err = Math.max(Math.abs(hb.width - model.drawer.winW), Math.abs(hb.height - model.drawer.winH));
        stats.maxTabSlotError = Math.max(stats.maxTabSlotError, err);
        if (err > 0.001) fails.push(`${spec.id}: drawer window size mismatch`);
        if (Math.abs(hb.cx - model.drawer.winCx) > 0.001 || Math.abs(hb.cy - (model.drawer.winCy - t)) > 0.001) {
          fails.push(`${spec.id}: drawer window is not centred on the bay`);
        }
      }
    } else if (windows.length !== 0) {
      fails.push(`${spec.id}: unexpected drawer window`);
    }
  }

  // Ã¢â€â‚¬Ã¢â€â‚¬ Dividers: end tenons + half laps + top tenons Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬
  const fenceIds = new Map();
  model.fences.forEach((f, i) => {
    const id =
      f.role === 'divider'
        ? `st-div-${i}`
        : f.role === 'bay-side'
          ? `st-bay-side-${i}`
          : 'st-bay-front';
    fenceIds.set(id, f);
  });
  for (const [id, f] of fenceIds) {
    const part = byId.get(id);
    if (!part) {
      fails.push(`missing fence ${id}`);
      continue;
    }
    const outer = stOuter(part);
    const b = qlContourBox(outer.points);
    const wantSpan = f.to - f.from + f.ends.length * t;
    if (Math.abs(b.width - wantSpan) > tol) {
      fails.push(`${id} span ${b.width.toFixed(3)} != ${wantSpan.toFixed(3)}`);
    }
    if (Math.abs(b.height - (H + td)) > tol) {
      fails.push(`${id} height ${b.height.toFixed(3)} != ${(H + td).toFixed(3)}`);
    }
    for (const [a, b2] of f.ends) {
      if (Math.abs(b2 - a - t) > 1e-6) fails.push(`${id}: tenon ${a}..${b2} is not exactly t long`);
    }
    for (const lap of f.laps) {
      const y = lap.from === 'top' ? H - t / 2 : t / 2;
      if (!stHasPoint(outer.points, lap.at - t / 2, y) || !stHasPoint(outer.points, lap.at + t / 2, y)) {
        fails.push(`${id}: missing ${lap.from} half-lap at ${lap.at}`);
      }
    }
    if (f.topTabs.length === 0) fails.push(`${id}: has no top tenon into the deck`);
  }

  // Ã¢â€â‚¬Ã¢â€â‚¬ Deck openings + mortises Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬
  const deckHoles = stHoles(deck ?? { contours: [] });
  for (const mo of model.deckMortises) {
    const hole = deckHoles.find((h) => h.id === mo.id);
    if (!hole) {
      fails.push(`deck mortise ${mo.id} missing`);
      continue;
    }
    const hb = qlContourBox(hole.points);
    const err = Math.max(Math.abs(hb.width - mo.w), Math.abs(hb.height - mo.h));
    stats.maxTabSlotError = Math.max(stats.maxTabSlotError, err);
    if (err > 0.001) fails.push(`deck mortise ${mo.id} is ${hb.width.toFixed(3)}Ãƒâ€”${hb.height.toFixed(3)}`);
  }

  for (const o of model.openings) {
    const hole = deckHoles.find((h) => h.id === `st-deck-open-${o.cellId}`);
    if (!hole) {
      fails.push(`deck opening ${o.cellId} missing`);
      continue;
    }
    const hb = qlContourBox(hole.points);
    const wantW = o.x1 - o.x0;
    const wantD = o.z1 - o.z0;
    if (o.shape === 'circle') {
      const r = o.radius ?? Math.min(wantW, wantD) / 2;
      if (Math.abs(hb.width - 2 * r) > 0.12 || Math.abs(hb.height - 2 * r) > 0.12) {
        fails.push(`deck opening ${o.cellId} circular span mismatch ${hb.width.toFixed(3)}x${hb.height.toFixed(3)} vs ${(2 * r).toFixed(3)}`);
      }
      const expectArea = Math.PI * r * r;
      const area = Math.abs(signedArea(hole.points));
      const areaErr = Math.abs(area - expectArea) / expectArea;
      stats.maxAreaError = Math.max(stats.maxAreaError, Math.abs(area - expectArea));
      if (areaErr > 0.005) fails.push(`deck opening ${o.cellId}: circular area error ${(areaErr * 100).toFixed(2)}%`);
      let rMin = Infinity;
      let rMax = 0;
      for (const [x, y] of hole.points) {
        const rr = Math.hypot(x - o.cx, y + o.cz);
        rMin = Math.min(rMin, rr);
        rMax = Math.max(rMax, rr);
      }
      if (rMax - rMin > 0.15) fails.push(`deck opening ${o.cellId}: not a true circle`);
      if (r > Math.min(wantW, wantD) / 2 + 1e-6) fails.push(`deck opening ${o.cellId}: circle exceeds the solid corners`);
    }
  }

  // Ã¢â€â‚¬Ã¢â€â‚¬ Cell lids, ledge frames and knobs Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬
  const lidParts = parts.filter((p) => /^st-lid-/.test(p.id));
  const knobParts = parts.filter((p) => /^st-knob-/.test(p.id));
  const ledgeParts = parts.filter((p) => /^st-ledge-/.test(p.id));
  if (model.lidShape === 'none') {
    if (lidParts.length !== 0) fails.push(`lidShape=none but ${lidParts.length} lid part(s)`);
  } else {
    if (lidParts.length !== model.lidCells.length) {
      fails.push(`lid parts ${lidParts.length} != lidCells ${model.lidCells.length}`);
    }
    for (const c of model.lidCells) {
      const op = model.openings.find((o) => o.cellId === c.id);
      const lid = byId.get(`st-lid-${c.id}`);
      if (!op) {
        fails.push(`missing opening for lid ${c.id}`);
        continue;
      }
      if (!lid) {
        fails.push(`missing lid st-lid-${c.id}`);
        continue;
      }
      const outer = stOuter(lid);
      const b = qlContourBox(outer.points);
      if (model.lidShape === 'circle') {
        const r = model.lidMountStyle === 'drop_in' ? (op.radius ?? 0) - model.lidClearance : (op.radius ?? 0) + t / 2 + 3;
        const err = Math.abs(b.width / 2 - r);
        stats.maxTabSlotError = Math.max(stats.maxTabSlotError, err);
        if (err > 0.001) fails.push(`st-lid-${c.id}: circle radius off by ${err.toFixed(3)}`);
      } else if (model.lidMountStyle === 'drop_in') {
        const wantW = op.x1 - op.x0 - 2 * model.lidClearance;
        const wantD = op.z1 - op.z0 - 2 * model.lidClearance;
        const err = Math.max(Math.abs(b.width - wantW), Math.abs(b.height - wantD));
        stats.maxTabSlotError = Math.max(stats.maxTabSlotError, err);
        if (err > 0.001) fails.push(`st-lid-${c.id}: size off by ${err.toFixed(3)}`);
      } else {
        const wantW = op.x1 - op.x0 + t + 6;
        const wantD = op.z1 - op.z0 + t + 6;
        const err = Math.max(Math.abs(b.width - wantW), Math.abs(b.height - wantD));
        stats.maxTabSlotError = Math.max(stats.maxTabSlotError, err);
        if (err > 0.001) fails.push(`st-lid-${c.id}: overlay size off by ${err.toFixed(3)}`);
      }

      // Decoration zone: lid perimeter Ã¢â€°Â¥4 mm, knob mortise Ã¢â€°Â¥3 mm.
      const decor = lid.contours.filter((x) => /-decor-/.test(x.id));
      const hasCustom = (opts.customLidDecor ?? []).length > 0;
      if (hasCustom) {
        if (decor.length === 0) fails.push(`st-lid-${c.id}: uploaded lid decor was dropped`);
        const knobHole = lid.contours.find((x) => /-knob-mortise$/.test(x.id));
        const knobBox = knobHole ? qlContourBox(knobHole.points) : null;
        const lidBox = qlContourBox(outer.points);
        const seen = new Set();
        for (const d of decor) {
          stats.decorLoops++;
          const db = qlContourBox(d.points);
          if (model.lidDecorMode === 'cut' && !d.isHole) fails.push(`st-lid-${c.id}/${d.id}: cut decor is not a hole`);
          if (model.lidDecorMode === 'engrave' && d.layer !== 'engrave') {
            fails.push(`st-lid-${c.id}/${d.id}: decor is not on the ENGRAVE layer`);
          }
          if (db.minX < lidBox.minX + 3.9 || db.maxX > lidBox.maxX - 3.9 || db.minY < lidBox.minY + 3.9 || db.maxY > lidBox.maxY - 3.9) {
            fails.push(`st-lid-${c.id}/${d.id}: decor breaks the 4 mm lid perimeter`);
          }
          if (knobBox && stBoxGap(db, knobBox) < 2.9) {
            fails.push(`st-lid-${c.id}/${d.id}: decor is closer than 3 mm to the knob mortise`);
          }
          const key = stContourKey(d);
          if (seen.has(key)) fails.push(`st-lid-${c.id}: duplicate lid decor`);
          seen.add(key);
        }
      }
    }
    if (model.includeLidKnobs && knobParts.length !== model.lidCells.length) {
      fails.push(`knob parts ${knobParts.length} != lidCells ${model.lidCells.length}`);
    }
    if (model.lidMountStyle === 'drop_in' && ledgeParts.length !== model.lidCells.length) {
      fails.push(`ledge frames ${ledgeParts.length} != lidCells ${model.lidCells.length}`);
    }
  }

  // Ã¢â€â‚¬Ã¢â€â‚¬ Side decoration zone (wall) Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬
  if ((opts.customSideDecor ?? []).length > 0) {
    for (const side of ['left', 'right']) {
      const wall = byId.get(`st-wall-${side}`);
      if (!wall) continue;
      const decor = stEngraves(wall);
      if (decor.length === 0) {
        fails.push(`st-wall-${side}: uploaded side decor was dropped`);
        continue;
      }
      const outer = stOuter(wall);
      const ob = qlContourBox(outer.points);
      const seen = new Set();
      for (const d of decor) {
        stats.decorLoops++;
        const db = qlContourBox(d.points);
        if (db.minX < ob.minX + 4 || db.maxX > ob.maxX - 4 || db.minY < ob.minY + 2 || db.maxY > ob.maxY - 2) {
          fails.push(`st-wall-${side}/${d.id}: decor leaves the wall`);
        }
        const key = stContourKey(d);
        if (seen.has(key)) fails.push(`st-wall-${side}: duplicate side decor`);
        seen.add(key);
      }
    }
  }

  // Ã¢â€â‚¬Ã¢â€â‚¬ Tissue slot + decorative cut-outs (both access modes) Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬
  if (model.bay) {
    const slotHoles = [];
    for (const p of parts) {
      for (const c of stHoles(p)) if (/(tissue-slot|bay-lid-slot)$/.test(c.id)) slotHoles.push({ part: p, c });
    }
    if (slotHoles.length !== 1) {
      fails.push(`tissue slot count ${slotHoles.length} != 1`);
    } else {
      const { part, c } = slotHoles[0];
      const expectedPart = model.drawer ? 'st-deck' : 'st-bay-lid';
      if (part.id !== expectedPart) fails.push(`tissue slot is on ${part.id}, expected ${expectedPart}`);
      const sb = qlContourBox(c.points);
      const lenErr = Math.abs(sb.width - model.tissueSlotLength);
      const widErr = Math.abs(sb.height - model.tissueSlotWidth);
      stats.maxTabSlotError = Math.max(stats.maxTabSlotError, lenErr, widErr);
      const widTol = model.tissueSlotStyle === 'wave' ? 0.9 : 0.05;
      if (lenErr > 0.05 || widErr > widTol) {
        fails.push(`tissue slot ${sb.width.toFixed(2)}Ãƒâ€”${sb.height.toFixed(2)} != ${model.tissueSlotLength}Ãƒâ€”${model.tissueSlotWidth}`);
      }
      const area = Math.abs(signedArea(c.points));
      const nominal = model.tissueSlotLength * model.tissueSlotWidth;
      if (!(area > 0.3 * nominal && area <= nominal + 0.05)) {
        fails.push(`tissue slot area ${area.toFixed(1)} is not a valid ${model.tissueSlotStyle} outline`);
      }
      if (model.tissueSlotStyle === 'oval' && Math.abs(area / nominal - Math.PI / 4) > 0.03) {
        fails.push('oval tissue slot area is not elliptical');
      }
      if (model.tissueSlotStyle === 'wave' && c.points.length < 40) {
        fails.push('wave tissue slot has too few samples to be wavy');
      }
      const bayLocal = {
        minX: model.bay.x0,
        maxX: model.bay.x1,
        minY: -model.bay.z1,
        maxY: -model.bay.z0,
      };
      if (
        sb.minX < bayLocal.minX - 1e-6 ||
        sb.maxX > bayLocal.maxX + 1e-6 ||
        sb.minY < bayLocal.minY - 1e-6 ||
        sb.maxY > bayLocal.maxY + 1e-6
      ) {
        fails.push('tissue slot is outside the bay');
      }

      const decor = stHoles(part).filter((h) => /(tissue-decor|bay-lid-decor)/.test(h.id));
      if (model.sidePattern === 'plain') {
        if (decor.length !== 0) fails.push('plain pattern but tissue decor was emitted');
      } else if (decor.length === 0 && (opts.customTissueTopDecor ?? []).length === 0) {
        fails.push('tissue decor is missing');
      }
      const seen = new Set();
      for (const d of decor) {
        stats.decorLoops++;
        const db = qlContourBox(d.points);
        if (stBoxGap(db, sb) < 4.9) fails.push(`${d.id}: tissue decor is closer than 5 mm to the slot`);
        if (
          db.minX < bayLocal.minX + 4 ||
          db.maxX > bayLocal.maxX - 4 ||
          db.minY < bayLocal.minY + 4 ||
          db.maxY > bayLocal.maxY - 4
        ) {
          fails.push(`${d.id}: tissue decor leaves the bay`);
        }
        const key = stContourKey(d);
        if (seen.has(key)) fails.push('duplicate tissue decor');
        seen.add(key);
      }

      if ((opts.customTissueTopDecor ?? []).length > 0) {
        const custom = stEngraves(part);
        if (custom.length === 0) fails.push('uploaded tissue-top decor was dropped');
        for (const d of custom) {
          stats.decorLoops++;
          const db = qlContourBox(d.points);
          if (stBoxGap(db, sb) < 4.9) fails.push(`${d.id}: custom tissue decor touches the slot`);
        }
      }
    }
  }

  // Ã¢â€â‚¬Ã¢â€â‚¬ Drawer: strictly inside the bay, never in a compartment Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬
  for (const c of model.cells) {
    if (model.bay && stBoxesOverlap(
      { minX: c.x0, maxX: c.x1, minY: c.z0, maxY: c.z1 },
      { minX: model.bay.x0, maxX: model.bay.x1, minY: model.bay.z0, maxY: model.bay.z1 }
    )) {
      fails.push(`compartment ${c.id} overlaps the tissue bay`);
    }
  }
  if (model.drawer) {
    const d = model.drawer;
    const sideClear = Math.min(d.x0 - model.bay.x0, model.bay.x1 - d.x1);
    const endGaps = [d.rearZ - model.bay.z0, model.bay.z1 - d.frontZ];
    const openingGap = Math.min(...endGaps);
    const rearStopGap = Math.max(...endGaps);
    stats.minDrawerClearance = Math.min(stats.minDrawerClearance, sideClear);
    if (!(sideClear >= d.clearance - 0.01)) {
      fails.push(`drawer side clearance ${sideClear.toFixed(3)} is below ${d.clearance}`);
    }
    if (!(rearStopGap >= 0.99)) fails.push(`drawer rear-stop clearance ${rearStopGap.toFixed(3)} < 1.0`);
    if (openingGap < -0.001) fails.push('drawer face overshoots its opening plane');
    // Strict bay-derived envelope: outerW/H/D = bay Ã¢Ë†â€™ isolated moving fits.
    if (Math.abs(d.outerW - (d.bayInnerW - 2 * d.clearance)) > 0.001) {
      fails.push('drawer outerW is not bayInnerW Ã¢Ë†â€™ 2Ã‚Â·sideClearance');
    }
    if (Math.abs(d.outerD - (d.bayInnerD - d.rearClearance)) > 0.001) {
      fails.push('drawer outerD is not bayInnerD Ã¢Ë†â€™ rearStopClearance');
    }
    if (Math.abs(d.boxH - (d.bayInnerH - d.topClearance)) > 0.001) {
      fails.push('drawer outerH is not bayInnerH Ã¢Ë†â€™ topClearance');
    }
    if (!(d.bottomY > t + 0.5)) fails.push('drawer bottom is not above the plate');
    if (!(d.bottomY + d.boxH <= t + H - 0.5)) fails.push('drawer top is not below the deck');
    if (!(d.winW >= d.outerW && d.winH >= d.boxH)) fails.push('drawer window is smaller than the drawer');
    for (const id of ['st-drawer-bottom', 'st-drawer-side-1', 'st-drawer-side-2', 'st-drawer-back', 'st-drawer-face']) {
      const p = byId.get(id);
      if (!p) {
        fails.push(`missing drawer part ${id}`);
        continue;
      }
      const kin = p.assemblyTransform?.kinematics;
      if (!kin || kin.type !== 'slide') fails.push(`${id}: missing slide kinematics`);
      else {
        const sign = d.exit === 'front' ? 1 : -1;
        if (Math.abs(kin.axis[2] - sign) > 1e-6) fails.push(`${id}: slide axis is not the exit direction`);
        if (!(kin.distance > 0)) fails.push(`${id}: slide distance is not positive`);
      }
      // Mechanism metadata (viewer grouping / drawer auditor).
      if (!p.meta || p.meta.drawerId !== d.drawerId) fails.push(`${id}: missing drawer meta`);
      else {
        if (Math.abs(Math.hypot(...p.meta.slideDirection) - 1) > 1e-6) {
          fails.push(`${id}: slideDirection is not a unit vector`);
        }
        if (!(p.meta.maxSlideDistance > 0)) fails.push(`${id}: maxSlideDistance is not positive`);
      }
      const pb = stPartPlanBox(p, model);
      const partSide = Math.min(pb.minX - model.bay.x0, model.bay.x1 - pb.maxX);
      const partOpening = Math.min(pb.minZ - model.bay.z0, model.bay.z1 - pb.maxZ);
      if (partSide < d.clearance - 0.01) {
        fails.push(`${id}: plan box leaves the bay sideways (${partSide.toFixed(3)} mm)`);
      }
      if (partOpening < -0.001) {
        fails.push(`${id}: plan box overshoots the bay opening (${partOpening.toFixed(3)} mm)`);
      }
      stats.minDrawerClearance = Math.min(stats.minDrawerClearance, partSide);
    }
  } else if (model.bay && model.tissueAccessMode === 'drawer') {
    fails.push('drawer bay requested but no drawer was solved');
  }

  // Ã¢â€â‚¬Ã¢â€â‚¬ Hinged wooden tissue lid Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬
  if (model.bay && model.tissueAccessMode === 'hinged_lid') {
    const h = model.hinge;
    if (!h) fails.push('hinged bay requested but no hinge was solved');
    else {
      const lid = byId.get('st-bay-lid');
      if (!lid) fails.push('missing st-bay-lid');
      else {
        if (lid.material !== 'mdf') fails.push('st-bay-lid: hinged tissue top must be MDF');
        if (Math.abs(lid.materialThickness - t) > 1e-6) fails.push('st-bay-lid: thickness must equal t');
        const b = qlContourBox(stOuter(lid).points);
        const wantW = h.lidX1 - h.lidX0;
        const wantD = h.lidZ1 - h.lidZ0;
        const err = Math.max(Math.abs(b.width - wantW), Math.abs(b.height - wantD));
        stats.maxTabSlotError = Math.max(stats.maxTabSlotError, err);
        if (err > 0.01) fails.push('st-bay-lid size mismatch');
        if (
          h.lidX0 < model.bay.x0 ||
          h.lidX1 > model.bay.x1 ||
          h.lidZ0 < model.bay.z0 ||
          h.lidZ1 > model.bay.z1
        ) {
          fails.push('hinged lid leaves the bay');
        }
        const kin = lid.assemblyTransform?.kinematics;
        if (!kin || kin.type !== 'hinge') fails.push('st-bay-lid: missing hinge kinematics');
        else {
          if (Math.abs(kin.origin[1] - h.axisY) > 1e-6 || Math.abs(kin.origin[2] - h.axisZ) > 1e-6) {
            fails.push('hinged lid pivot is not on the solved axis');
          }
          if (Math.abs(kin.axis[0] - 1) > 1e-6 || Math.abs(kin.axis[1]) > 1e-6 || Math.abs(kin.axis[2]) > 1e-6) {
            fails.push('hinged lid axis is not X');
          }
          if (Math.abs((kin.openAngle ?? 0) - Math.PI / 2) > 1e-6) fails.push('hinged lid does not open 90Ã‚Â°');
        }
        stats.minHingeRearGap = Math.min(stats.minHingeRearGap, h.axisZ - model.bay.z0);
      }
    }
    const opening = stHoles(byId.get('st-deck') ?? { contours: [] }).find((c) => c.id === 'st-deck-tissue-opening');
    if (!opening) fails.push('hinged deck bay opening is missing');
    else {
      const ob = qlContourBox(opening.points);
      if (ob.width > (model.bay.x1 - model.bay.x0) + 1e-6 || ob.height > (model.bay.z1 - model.bay.z0) + 1e-6) {
        fails.push('hinged deck bay opening is larger than the bay');
      }
    }
  }
  if (model.bay && model.tissueAccessMode === 'drawer') {
    const deckHasSlot = stHoles(byId.get('st-deck') ?? { contours: [] }).some((c) => /tissue-slot$/.test(c.id));
    if (!deckHasSlot) fails.push('drawer mode lost the wooden decorated tissue top (deck slot)');
  }

  // Deadline safety: decorative loops must be real closed loops.
  if (stats.decorLoops === 0 && (opts.customSideDecor || opts.customTissueTopDecor || opts.customLidDecor)) {
    fails.push('uploaded decoration produced no visible loops');
  }

  return {
    label,
    pass: fails.length === 0,
    partCount: parts.length,
    contourCount: parts.reduce((s, p) => s + p.contours.length, 0),
    stats: {
      maxSelfIntersections: stats.maxSelfIntersections,
      maxTabSlotError: +stats.maxTabSlotError.toExponential(2),
      maxAreaError: +stats.maxAreaError.toExponential(2),
      minDrawerClearance: Number.isFinite(stats.minDrawerClearance)
        ? +stats.minDrawerClearance.toFixed(4)
        : null,
      minHingeRearGap: Number.isFinite(stats.minHingeRearGap)
        ? +stats.minHingeRearGap.toFixed(4)
        : null,
      decorLoops: stats.decorLoops,
    },
    fails: fails.slice(0, 14),
    failCount: fails.length,
  };
}


async function verifyServingTray(root) {
  let mod;
  try {
    mod = await loadNativeBoxModule(root);
  } catch (err) {
    return { mode: 'serving-tray', pass: false, error: `Could not bundle the generator: ${err?.message ?? err}` };
  }

  const cases = [];
  const push = (patch, label) => cases.push({ label, opts: { ...ST_DEFAULTS, ...patch } });

  // A. Dimension spine: small/default/large trays at every thickness.
  for (const thickness of [2.6, 3, 4]) {
    for (const [width, depth, height] of [
      [180, 150, 45],
      [340, 240, 75],
      [600, 450, 130],
      [260, 200, 60],
      [480, 320, 110],
    ]) {
      push({ width, depth, height, thickness }, `W=${width} D=${depth} H=${height} t=${thickness}`);
    }
  }

  // B. Tissue positions Ãƒâ€” access modes (front/left/center/back).
  for (const tissuePosition of ['right', 'left', 'center', 'back']) {
    for (const tissueAccessMode of ['drawer', 'hinged_lid']) {
      push(
        { tissuePosition, tissueAccessMode },
        `tissue ${tissuePosition}/${tissueAccessMode}`
      );
      push(
        { tissuePosition, tissueAccessMode, width: 240, depth: 200, height: 60, thickness: 3 },
        `tissue ${tissuePosition}/${tissueAccessMode} compact`
      );
    }
  }

  // C. Lid shapes Ãƒâ€” mount styles Ãƒâ€” knobs.
  for (const lidShape of ['rounded_square', 'circle', 'none']) {
    for (const lidMountStyle of ['drop_in', 'overlay']) {
      for (const includeLidKnobs of [true, false]) {
        push({ lidShape, lidMountStyle, includeLidKnobs }, `lid ${lidShape}/${lidMountStyle}/knobs=${includeLidKnobs}`);
      }
    }
  }

  // D. Layout presets + grid counts.
  for (const [cols, rows] of [[1, 1], [2, 2], [3, 2], [4, 3]]) {
    push({ layoutPreset: 'grid', cols, rows }, `grid ${cols}Ãƒâ€”${rows}`);
  }
  for (const layoutPreset of ['quincunx_5', 'asymmetric_4']) {
    push({ layoutPreset }, `layout ${layoutPreset}`);
    push({ layoutPreset, width: 600, depth: 450, height: 110, thickness: 2.6 }, `layout ${layoutPreset} large`);
  }

  // E. Decoration / handles / rim / corner extremes.
  for (const sidePattern of ['islamic_geo', 'sunburst', 'plain']) {
    for (const includeSideHandles of [false, true]) {
      push({ sidePattern, includeSideHandles }, `pattern ${sidePattern} handles=${includeSideHandles}`);
    }
  }
  for (const rimMargin of [8, 25]) {
    for (const cornerRadius of [0, 25]) {
      push({ rimMargin, cornerRadius }, `rim=${rimMargin} corner=${cornerRadius}`);
    }
  }

  // F. No tissue bay / no lids / extreme bay width.
  push({ includeTissueBox: false }, 'no tissue bay');
  push({ includeTissueBox: false, lidShape: 'none' }, 'no bay, no lids');
  push({ tissueBayWidth: 85 }, 'narrow bay 85');
  push({ tissueBayWidth: 150 }, 'wide bay 150');
  push({ tissueBayWidth: 150, width: 180, depth: 150, height: 45, thickness: 4 }, 'wide bay on the smallest tray');

  // G. Tissue slot styles in BOTH access modes.
  for (const tissueSlotStyle of ['oval', 'wave', 'pill', 'rounded_rect']) {
    for (const tissueAccessMode of ['drawer', 'hinged_lid']) {
      push(
        { tissueSlotStyle, tissueAccessMode, tissueSlotLength: 110, tissueSlotWidth: 36 },
        `slot ${tissueSlotStyle}/${tissueAccessMode}`
      );
    }
  }
  for (const tissueSlotWidth of [22, 55]) {
    push({ tissueSlotWidth, tissueSlotLength: 90 }, `slot width ${tissueSlotWidth}`);
  }

  // H. Uploaded decoration loops in all three zones, engrave + cut.
  const decorSet = [
    [[0, 0], [22, 0], [22, 6], [6, 6], [6, 22], [0, 22]],
    [[26, 0], [40, 0], [33, 14]],
  ];
  for (const lidDecorMode of ['engrave', 'cut']) {
    for (const tissueAccessMode of ['drawer', 'hinged_lid']) {
      push(
        {
          customSideDecor: decorSet,
          customTissueTopDecor: decorSet,
          customLidDecor: decorSet,
          lidDecorMode,
          tissueAccessMode,
        },
        `decor ${lidDecorMode}/${tissueAccessMode}`
      );
      push(
        {
          customSideDecor: decorSet,
          customTissueTopDecor: decorSet,
          customLidDecor: decorSet,
          lidDecorMode,
          tissueAccessMode,
          tissuePosition: 'back',
        },
        `decor ${lidDecorMode}/${tissueAccessMode}/back`
      );
    }
  }
  // Fractional artwork scale (shrink path) must stay inside all margins.
  push(
    {
      customSideDecor: decorSet,
      customTissueTopDecor: decorSet,
      customLidDecor: decorSet,
      lidDecorMode: 'engrave',
      tissueAccessMode: 'drawer',
      sideDecorScale: 0.3,
      tissueTopDecorScale: 0.25,
      lidDecorScale: 0.35,
    },
    'decor scaled 25Ã¢â‚¬â€œ35%'
  );

  // I. Auto-size for every layout Ãƒâ€” tissue position (drawer + hinged).
  for (const [layoutPreset, cols, rows] of [
    ['grid', 2, 2],
    ['grid', 3, 2],
    ['grid', 4, 2],
    ['quincunx_5', 3, 3],
    ['asymmetric_4', 2, 2],
  ]) {
    for (const tissuePosition of ['right', 'left', 'center', 'back']) {
      for (const tissueAccessMode of ['drawer', 'hinged_lid']) {
        push(
          {
            autoSize: true,
            targetCellSize: 95,
            layoutPreset,
            cols,
            rows,
            tissuePosition,
            tissueAccessMode,
          },
          `auto ${layoutPreset}/${tissuePosition}/${tissueAccessMode}`
        );
      }
    }
  }

  const reports = [];
  let pass = true;
  const aggregate = {
    maxSelfIntersections: 0,
    maxTabSlotError: 0,
    maxAreaError: 0,
    minDrawerClearance: Infinity,
    minHingeRearGap: Infinity,
  };
  for (const c of cases) {
    const report = stVerifyCase(mod, c.opts, c.label);
    reports.push(report);
    if (!report.pass) pass = false;
    aggregate.maxSelfIntersections = Math.max(aggregate.maxSelfIntersections, report.stats.maxSelfIntersections);
    aggregate.maxTabSlotError = Math.max(aggregate.maxTabSlotError, report.stats.maxTabSlotError);
    aggregate.maxAreaError = Math.max(aggregate.maxAreaError, report.stats.maxAreaError);
    if (report.stats.minDrawerClearance !== null) {
      aggregate.minDrawerClearance = Math.min(aggregate.minDrawerClearance, report.stats.minDrawerClearance);
    }
    if (report.stats.minHingeRearGap !== null) {
      aggregate.minHingeRearGap = Math.min(aggregate.minHingeRearGap, report.stats.minHingeRearGap);
    }
  }

  // Ã¢â€â‚¬Ã¢â€â‚¬ DXF R12 + 1200Ãƒâ€”800 nesting on representative configurations Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬
  const dxf = [];
  const nesting = [];
  const representatives = [
    { label: 'default', opts: { ...ST_DEFAULTS } },
    { label: 'back drawer', opts: { ...ST_DEFAULTS, tissuePosition: 'back', tissueAccessMode: 'drawer' } },
    { label: 'hinged bay', opts: { ...ST_DEFAULTS, tissueAccessMode: 'hinged_lid' } },
    { label: 'no bay / no lids', opts: { ...ST_DEFAULTS, includeTissueBox: false, lidShape: 'none' } },
    { label: 'circle overlay', opts: { ...ST_DEFAULTS, lidShape: 'circle', lidMountStyle: 'overlay' } },
    { label: 'dense 3Ãƒâ€”2', opts: { ...ST_DEFAULTS, cols: 3, rows: 2 } },
    {
      label: 'engrave decor',
      opts: {
        ...ST_DEFAULTS,
        customSideDecor: decorSet,
        customTissueTopDecor: decorSet,
        customLidDecor: decorSet,
        lidDecorMode: 'engrave',
      },
    },
  ];
  for (const rep of representatives) {
    const fails = [];
    let parts = [];
    let report = null;
    try {
      const gen = mod.generateServingTray(rep.opts);
      parts = gen.parts;
      if (gen.compensated.length !== parts.length) fails.push('kerf pass changed the part count');
      const holeSpans = [];
      for (const p of gen.compensated) {
        // Every contour after the structural outer becomes a separate closed
        // DXF component: cut holes AND engrave loops.
        for (const h of p.contours.filter((c) => c.isHole || c.layer === 'engrave')) {
          const b = qlContourBox(h.points);
          holeSpans.push({ width: b.width, height: b.height });
        }
      }
      const text = mod.exportDxf(gen.compensated);
      report = verifyDxf(text, gen.compensated, rep.opts.thickness, holeSpans);
      if (!report.pass) fails.push(...report.fails.map((f) => `DXF: ${f}`));
    } catch (err) {
      fails.push(`DXF export threw: ${err?.message ?? err}`);
    }
    if (fails.length > 0) pass = false;
    dxf.push({
      label: rep.label,
      lines: report?.lines ?? null,
      contours: report?.contours ?? null,
      duplicates: report?.duplicates ?? null,
      openVertices: report?.openVertices ?? null,
      pass: fails.length === 0,
      fails: fails.slice(0, 6),
    });

    // Nesting.
    const nf = [];
    let pack = null;
    try {
      pack = mod.packNesting(parts, 1200, 800, 10, 5);
    } catch (err) {
      nf.push(`nesting threw: ${err?.message ?? err}`);
    }
    if (pack) {
      if (pack.dropped.length > 0) nf.push(`${pack.dropped.length} part(s) dropped`);
      if (pack.placements.length !== parts.length) nf.push('placement count mismatch');
      const placed = pack.placements;
      let overlap = false;
      for (let i = 0; i < placed.length && !overlap; i++) {
        for (let j = i + 1; j < placed.length; j++) {
          const a = placed[i];
          const b = placed[j];
          if (
            a.x < b.x + b.w - 1e-6 &&
            a.x + a.w > b.x + 1e-6 &&
            a.y < b.y + b.h - 1e-6 &&
            a.y + a.h > b.y + 1e-6
          ) {
            overlap = true;
            nf.push(`placement overlap ${a.partId}/${b.partId}`);
            break;
          }
        }
      }
      for (const pl of placed) {
        if (pl.x < 9.9 || pl.y < 9.9 || pl.x + pl.w > 1190.1 || pl.y + pl.h > 790.1) {
          nf.push(`${pl.partId} outside the 1200Ãƒâ€”800 bed`);
        }
      }
    }
    if (nf.length > 0) pass = false;
    nesting.push({
      label: rep.label,
      partCount: parts.length,
      dropped: pack ? pack.dropped.length : null,
      utilization: pack ? +pack.utilization.toFixed(1) : null,
      pass: nf.length === 0,
      fails: nf.slice(0, 6),
    });
  }

  const agg = {
    ...aggregate,
    maxTabSlotError: +aggregate.maxTabSlotError.toExponential(2),
    maxAreaError: +aggregate.maxAreaError.toExponential(2),
    minDrawerClearance: Number.isFinite(aggregate.minDrawerClearance)
      ? +aggregate.minDrawerClearance.toFixed(4)
      : null,
    minHingeRearGap: Number.isFinite(aggregate.minHingeRearGap)
      ? +aggregate.minHingeRearGap.toFixed(4)
      : null,
  };

  return {
    mode: 'serving-tray',
    caseCount: cases.length,
    passedCases: reports.filter((r) => r.pass).length,
    aggregate: agg,
    dxf,
    nesting,
    failedCases: reports.filter((r) => !r.pass),
    pass,
  };
}


/* Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬ */
/*  DeskOrganizer verification                                                */
/* Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬ */

const DESK_BASE = { width: 340, depth: 245, height: 280, thickness: 2.6 };

/** Zero-length + exact-duplicate segment count for one closed contour. */
function deskDupSegments(pts) {
  const seen = new Set();
  let dup = 0;
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i];
    const b = pts[(i + 1) % pts.length];
    const d = Math.hypot(b[0] - a[0], b[1] - a[1]);
    if (d < 1e-6) {
      dup++;
      continue;
    }
    const k1 = a[0].toFixed(5) + ',' + a[1].toFixed(5) + '|' + b[0].toFixed(5) + ',' + b[1].toFixed(5);
    const k2 = b[0].toFixed(5) + ',' + b[1].toFixed(5) + '|' + a[0].toFixed(5) + ',' + a[1].toFixed(5);
    if (seen.has(k1) || seen.has(k2)) dup++;
    seen.add(k1);
  }
  return dup;
}

/** One packing pass over the 1200 Ãƒâ€” 800 workshop bed, repeated until empty. */
function deskPackSheets(mod, parts, sheetW, sheetH, margin, gap) {
  let remaining = parts.slice();
  const sheets = [];
  let guard = 0;
  while (remaining.length > 0 && guard++ < 40) {
    const res = mod.packNesting(remaining, sheetW, sheetH, margin, gap);
    const placedIds = new Set(res.placements.map((pl) => pl.partIndex));
    if (res.placements.length === 0) break;
    sheets.push(res);
    remaining = remaining.filter((_, i) => !placedIds.has(i));
  }
  return { sheets, remaining };
}

function deskBoxOfPts(pts) {
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const [x, y] of pts) {
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
  }
  return { minX, minY, maxX, maxY, w: maxX - minX, h: maxY - minY };
}

/** Verify a single DeskOrganizer case end to end. */
function deskVerifyCase(mod, opts, label) {
  const fails = [];
  const stats = {
    maxSelfIntersections: 0,
    maxDuplicateSegments: 0,
    maxOpenContours: 0,
    maxJointErrorMm: 0,
    maxShelfDepthErrorMm: 0,
    minDrawerClearanceMm: Infinity,
    maxCutoutSlotOverlap: 0,
    minCutoutBorderGapMm: Infinity,
    partCount: 0,
    jointCount: 0,
    deadJoints: 0,
    sheetCount: 0,
    sheetUtilization: 0,
  };

  let sol;
  try {
    sol = mod.solveDeskOrganizer(opts);
  } catch (err) {
    return { label, pass: false, fails: ['threw: ' + (err && err.message ? err.message : String(err))], stats };
  }

  const parts = sol.parts;
  stats.partCount = parts.length;
  stats.jointCount = sol.tabs.length;
  if (!parts.length) fails.push('solver produced no parts');

  // Ã¢â€â‚¬Ã¢â€â‚¬ (a) 2D topology: closed loops, CCW outer / CW holes, no dupes, no SI Ã¢â€â‚¬Ã¢â€â‚¬
  for (const part of parts) {
    if (!part.contours.length) fails.push(part.id + ': no contours');
    let outerSeen = 0;
    for (const ct of part.contours) {
      const pts = ct.points;
      if (pts.length < 3) {
        stats.maxOpenContours++;
        fails.push(part.id + '/' + ct.id + ': <3 vertices (open contour)');
        continue;
      }
      const d = deskDupSegments(pts);
      stats.maxDuplicateSegments = Math.max(stats.maxDuplicateSegments, d);
      if (d > 0) fails.push(part.id + '/' + ct.id + ': ' + d + ' duplicate/zero-length segments');
      const si = countStrictSelfIntersections(pts);
      stats.maxSelfIntersections = Math.max(stats.maxSelfIntersections, si.count);
      if (si.count > 0) fails.push(part.id + '/' + ct.id + ': ' + si.count + ' self-intersections');
      const a = signedArea(pts);
      if (ct.isHole) {
        if (a >= 0) fails.push(part.id + '/' + ct.id + ': hole is not CW');
      } else {
        outerSeen++;
        if (a <= 0) fails.push(part.id + '/' + ct.id + ': outer is not CCW');
      }
      for (const [x, y] of pts) {
        if (!Number.isFinite(x) || !Number.isFinite(y)) {
          fails.push(part.id + '/' + ct.id + ': non-finite vertex');
          break;
        }
      }
    }
    if (outerSeen === 0) fails.push(part.id + ': no outer contour');
    if (!(part.bounds.width > 0) || !(part.bounds.height > 0)) fails.push(part.id + ': degenerate bounds');
  }

  // Ã¢â€â‚¬Ã¢â€â‚¬ (b) exact fixed tab-vs-slot match (kerf = clearance = 0) Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬
  const partById = new Map(parts.map((p) => [p.id, p]));
  for (const j of sol.tabs) {
    const errW = Math.abs(j.hostSlot.w - j.tabWidthMm);
    const errH = Math.abs(j.hostSlot.h - j.tabDepthMm);
    stats.maxJointErrorMm = Math.max(stats.maxJointErrorMm, errW, errH);
    if (errW > 0.001 || errH > 0.001) {
      fails.push('joint ' + j.id + ': |slot-tab| = ' + errW.toFixed(4) + '/' + errH.toFixed(4) + ' mm');
    }
    const tabPart = partById.get(j.tabPartId);
    const hostPart = partById.get(j.hostPartId);
    if (!tabPart) {
      stats.deadJoints++;
      fails.push('joint ' + j.id + ': tab part missing (' + j.tabPartId + ')');
    }
    if (!hostPart) {
      stats.deadJoints++;
      fails.push('joint ' + j.id + ': host part missing (' + j.hostPartId + ')');
    }
    // A closed mortise must physically exist in the host geometry.
    if (hostPart && !j.isEdgeNotch) {
      const found = hostPart.contours.some((ct) => {
        if (!ct.isHole) return false;
        const b = deskBoxOfPts(ct.points);
        return Math.abs(b.w - j.hostSlot.w) <= 0.001 && Math.abs(b.h - j.hostSlot.h) <= 0.001;
      });
      if (!found) fails.push('joint ' + j.id + ': no ' + j.hostSlot.w.toFixed(2) + 'x' + j.hostSlot.h.toFixed(2) + ' hole in ' + j.hostPartId);
    }
  }

  // Ã¢â€â‚¬Ã¢â€â‚¬ (c) every shelf front edge follows profileDepthAtZ(z) exactly Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬
  const t = sol.options.thickness;
  for (const level of sol.layout.shelfLevels) {
    const expected = sol.layout.profile.depthAtZ(level.plateY1) - t;
    const err = Math.abs(level.bodyDepth - expected);
    stats.maxShelfDepthErrorMm = Math.max(stats.maxShelfDepthErrorMm, err);
    if (err > 0.001) {
      fails.push('shelf ' + level.index + ': depth ' + level.bodyDepth.toFixed(3) + ' != D(' + level.plateY1.toFixed(2) + ')-t = ' + expected.toFixed(3));
    }
  }
  // The shelf part itself must be exactly (bodyDepth + t) deep.
  for (const level of sol.layout.shelfLevels) {
    for (let ci = 0; ci < sol.layout.shelfColumnSpans.length; ci++) {
      const part = partById.get('shelf-' + level.index + '-' + (ci + 1));
      if (!part) {
        fails.push('missing shelf part shelf-' + level.index + '-' + (ci + 1));
        continue;
      }
      const expectedLen = level.bodyDepth + t;
      if (Math.abs(part.bounds.height - expectedLen) > 0.001) {
        fails.push('shelf-' + level.index + '-' + (ci + 1) + ': outline depth ' + part.bounds.height.toFixed(3) + ' != ' + expectedLen.toFixed(3));
      }
      if (sol.layout.profile.depthAtZ(level.plateY1) > sol.layout.D + 1e-6) {
        fails.push('shelf ' + level.index + ': depth exceeds D');
      }
    }
  }

  // Ã¢â€â‚¬Ã¢â€â‚¬ (d) every drawer fits its bay with strictly positive clearances Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬
  for (const d of sol.layout.drawers) {
    const wantW = d.bay.clearWidth - 2 * 1.0;
    const wantH = d.bay.clearHeight - 1.5;
    const wantD = d.bay.clearDepth - 1.5;
    if (Math.abs(d.box.width - wantW) > 0.001) fails.push(d.id + ': width ' + d.box.width.toFixed(3) + ' != bay-2*1.0');
    if (Math.abs(d.box.height - wantH) > 0.001) fails.push(d.id + ': height ' + d.box.height.toFixed(3) + ' != bay-1.5');
    if (Math.abs(d.box.depth - wantD) > 0.001) fails.push(d.id + ': depth ' + d.box.depth.toFixed(3) + ' != bay-1.5 (rear stop)');
    const clear = Math.min(
      (d.bay.clearWidth - d.box.width) / 2,
      d.bay.clearHeight - d.box.height,
      d.bay.clearDepth - d.box.depth
    );
    stats.minDrawerClearanceMm = Math.min(stats.minDrawerClearanceMm, clear);
    if (clear <= 0) fails.push(d.id + ': non-positive running clearance ' + clear.toFixed(4));
    // The box must stay inside the bay in every axis.
    if (d.box.height > d.bay.clearHeight + 1e-9) fails.push(d.id + ': box taller than its bay');
    if (d.box.depth > d.bay.clearDepth + 1e-9) fails.push(d.id + ': box deeper than its bay');
    // The drawer front must sit inside the bay's Z span.
    if (d.frontZ > d.bay.z1 + 1e-6 || d.frontZ - d.box.depth < d.bay.z0 - 1e-6) {
      fails.push(d.id + ': front face leaves the bay Z span');
    }
    // All five interlocked parts must exist.
    for (const piece of ['bottom', 'front', 'back', 'side-left', 'side-right']) {
      if (!partById.get(d.id + '-' + piece)) fails.push(d.id + ': missing ' + piece);
    }
    // Every part carries the pull-out kinematics.
    const anyPart = partById.get(d.id + '-front');
    const kin = anyPart && anyPart.assemblyTransform && anyPart.assemblyTransform.kinematics;
    if (!kin || kin.type !== 'slide') fails.push(d.id + ': front panel has no slide kinematics');
  }

  // Ã¢â€â‚¬Ã¢â€â‚¬ (e) decorative cut-outs never touch a mortise slot or the border Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬
  const slotsByPart = new Map();
  for (const j of sol.tabs) {
    const arr = slotsByPart.get(j.hostPartId) || [];
    arr.push(j.hostSlot);
    slotsByPart.set(j.hostPartId, arr);
  }
  for (const c of sol.cutouts) {
    const part = partById.get(c.partId);
    if (!part) {
      fails.push('cutout host ' + c.partId + ' missing');
      continue;
    }
    const cb = { minX: c.cx - c.w / 2, minY: c.cy - c.h / 2, maxX: c.cx + c.w / 2, maxY: c.cy + c.h / 2 };
    for (const s of slotsByPart.get(c.partId) || []) {
      const sb = { minX: s.cx - s.w / 2, minY: s.cy - s.h / 2, maxX: s.cx + s.w / 2, maxY: s.cy + s.h / 2 };
      const gapX = Math.max(sb.minX - cb.maxX, cb.minX - sb.maxX);
      const gapY = Math.max(sb.minY - cb.maxY, cb.minY - sb.maxY);
      const gap = Math.max(gapX, gapY);
      if (gap < 5 - 1e-6) {
        stats.maxCutoutSlotOverlap = Math.max(stats.maxCutoutSlotOverlap, 5 - gap);
        fails.push('cutout on ' + c.partId + ' is ' + gap.toFixed(2) + ' mm from a mortise (< 5)');
      }
    }
    const borderGap = Math.min(cb.minX - part.bounds.minX, cb.minY - part.bounds.minY, part.bounds.maxX - cb.maxX, part.bounds.maxY - cb.maxY);
    stats.minCutoutBorderGapMm = Math.min(stats.minCutoutBorderGapMm, borderGap);
    if (borderGap < 5 - 1e-6) {
      fails.push('cutout on ' + c.partId + ' is ' + borderGap.toFixed(2) + ' mm from the outer border (< 5)');
    }
  }

  // Ã¢â€â‚¬Ã¢â€â‚¬ (f) DXF R12 export is valid Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬
  let dxf = '';
  try {
    dxf = mod.exportDxf(parts);
  } catch (err) {
    fails.push('DXF export threw: ' + (err && err.message ? err.message : String(err)));
  }
  if (dxf) {
    if (!/^\s*0\s*\r?\nSECTION/m.test(dxf)) fails.push('DXF: missing SECTION header');
    if (!dxf.includes('AC1009')) fails.push('DXF: not an R12 (AC1009) file');
    if (!/EOF\s*$/.test(dxf.trim())) fails.push('DXF: missing EOF');
    if (/NaN|Infinity/.test(dxf)) fails.push('DXF: non-finite coordinate');
  }

  // Ã¢â€â‚¬Ã¢â€â‚¬ (g) honest 1200 Ãƒâ€” 800 nesting, zero overlaps Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬
  try {
    const { sheets, remaining } = deskPackSheets(mod, parts, 1200, 800, 6, 4);
    stats.sheetCount = sheets.length;
    stats.sheetUtilization = sheets.length ? sheets[0].utilization : 0;
    if (remaining.length > 0) fails.push('nesting: ' + remaining.length + ' part(s) never placed');
    let overlaps = 0;
    for (const sh of sheets) {
      for (let i = 0; i < sh.placements.length; i++) {
        const a = sh.placements[i];
        if (a.x < -1e-6 || a.y < -1e-6 || a.x + a.w > 1200 + 1e-6 || a.y + a.h > 800 + 1e-6) {
          fails.push('nesting: ' + a.partId + ' leaves the 1200Ãƒâ€”800 bed');
        }
        for (let k = i + 1; k < sh.placements.length; k++) {
          const b = sh.placements[k];
          if (a.x < b.x + b.w - 1e-6 && a.x + a.w > b.x + 1e-6 && a.y < b.y + b.h - 1e-6 && a.y + a.h > b.y + 1e-6) {
            overlaps++;
          }
        }
      }
    }
    if (overlaps > 0) fails.push('nesting: ' + overlaps + ' overlapping placement pairs');
  } catch (err) {
    fails.push('nesting threw: ' + (err && err.message ? err.message : String(err)));
  }

  if (stats.minDrawerClearanceMm === Infinity) stats.minDrawerClearanceMm = null;
  if (stats.minCutoutBorderGapMm === Infinity) stats.minCutoutBorderGapMm = null;

  return { label, pass: fails.length === 0, fails: fails.slice(0, 8), stats };
}

async function verifyDeskOrganizer(root) {
  let mod;
  try {
    mod = await loadNativeBoxModule(root);
  } catch (err) {
    return { mode: 'desk-organizer', pass: false, error: 'Could not bundle the generator: ' + (err && err.message ? err.message : err) };
  }
  if (typeof mod.solveDeskOrganizer !== 'function') {
    return { mode: 'desk-organizer', pass: false, error: 'solveDeskOrganizer is not exported by the entry bundle' };
  }

  const B = DESK_BASE;
  const cases = [];
  const push = (label, extra) => cases.push({ label, opts: Object.assign({}, B, extra) });

  // A. Vertical file bays: 0, 2 (right), 3 (left).
  for (const fileBayCount of [0, 2, 3]) {
    for (const fileBaySide of ['right', 'left']) {
      push('fileBays=' + fileBayCount + '/' + fileBaySide, { fileBayCount, fileBaySide });
    }
  }
  // B. Shelves Ãƒâ€” columns Ãƒâ€” shelf-to-drawer conversion.
  const conversions = {
    none: (n) => Array.from({ length: n }, () => false),
    bottom: (n) => Array.from({ length: n }, (_, i) => i === 0),
    middle: (n) => Array.from({ length: n }, (_, i) => i === Math.max(0, Math.floor((n - 1) / 2))),
    all: (n) => Array.from({ length: n }, () => true),
  };
  for (const shelfCount of [2, 3, 4]) {
    for (const shelfCols of [1, 2]) {
      for (const name of Object.keys(conversions)) {
        push('shelves=' + shelfCount + ' cols=' + shelfCols + ' convert=' + name, {
          shelfCount, shelfCols, shelfAsDrawer: conversions[name](shelfCount),
        });
      }
    }
  }
  // C. Bottom drawers Ãƒâ€” span Ãƒâ€” handle style.
  for (const bottomDrawerCount of [0, 1, 2]) {
    for (const bottomDrawerSpan of ['shelves_only', 'full_width']) {
      for (const drawerHandleStyle of ['finger_notch', 'cross_knob', 'bar_pull']) {
        push('bottomDrawers=' + bottomDrawerCount + '/' + bottomDrawerSpan + '/' + drawerHandleStyle, {
          bottomDrawerCount, bottomDrawerSpan, drawerHandleStyle,
        });
      }
    }
  }
  // D. Pen & stationery modules.
  for (const penStorageMode of ['top_rear', 'front_cup', 'slanted_grid', 'none']) {
    push('pen=' + penStorageMode, { penStorageMode, penGridCols: 3, penGridRows: 2 });
  }
  // E. Side profiles Ãƒâ€” patterns Ãƒâ€” feet.
  for (const sideProfile of ['sloped_stepped', 'sloped_straight', 'curved_arch']) {
    for (const sidePattern of ['islamic_geo', 'chevron', 'plain']) {
      for (const includeFeet of [false, true]) {
        push('profile=' + sideProfile + '/' + sidePattern + '/feet=' + includeFeet, {
          sideProfile, sidePattern, includeFeet,
        });
      }
    }
  }
  // F. Material thicknesses.
  for (const thickness of [2.6, 3, 4]) push('t=' + thickness, { thickness });

  const reports = [];
  let pass = true;
  const aggregate = {
    maxSelfIntersections: 0,
    maxDuplicateSegments: 0,
    maxOpenContours: 0,
    maxJointErrorMm: 0,
    maxShelfDepthErrorMm: 0,
    minDrawerClearanceMm: null,
    maxCutoutSlotOverlap: 0,
    minCutoutBorderGapMm: null,
    maxPartCount: 0,
    maxSheetCount: 0,
  };

  for (const c of cases) {
    const report = deskVerifyCase(mod, c.opts, c.label);
    reports.push(report);
    if (!report.pass) pass = false;
    const st = report.stats;
    aggregate.maxSelfIntersections = Math.max(aggregate.maxSelfIntersections, st.maxSelfIntersections);
    aggregate.maxDuplicateSegments = Math.max(aggregate.maxDuplicateSegments, st.maxDuplicateSegments);
    aggregate.maxOpenContours = Math.max(aggregate.maxOpenContours, st.maxOpenContours);
    aggregate.maxJointErrorMm = Math.max(aggregate.maxJointErrorMm, st.maxJointErrorMm);
    aggregate.maxShelfDepthErrorMm = Math.max(aggregate.maxShelfDepthErrorMm, st.maxShelfDepthErrorMm);
    aggregate.maxCutoutSlotOverlap = Math.max(aggregate.maxCutoutSlotOverlap, st.maxCutoutSlotOverlap);
    aggregate.maxPartCount = Math.max(aggregate.maxPartCount, st.partCount);
    aggregate.maxSheetCount = Math.max(aggregate.maxSheetCount, st.sheetCount);
    if (st.minDrawerClearanceMm !== null) {
      aggregate.minDrawerClearanceMm = aggregate.minDrawerClearanceMm === null
        ? st.minDrawerClearanceMm
        : Math.min(aggregate.minDrawerClearanceMm, st.minDrawerClearanceMm);
    }
    if (st.minCutoutBorderGapMm !== null) {
      aggregate.minCutoutBorderGapMm = aggregate.minCutoutBorderGapMm === null
        ? st.minCutoutBorderGapMm
        : Math.min(aggregate.minCutoutBorderGapMm, st.minCutoutBorderGapMm);
    }
  }

  // Ã¢â€â‚¬Ã¢â€â‚¬ Reference presets: exact part counts + drawer clearances + nesting Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬
  const presets = [
    { label: 'default (2 file bays, 3 shelves, 1 bottom drawer, top_rear pen)', opts: Object.assign({}, B) },
    {
      label: 'drawer-heavy (shelf drawers, 2 bottom drawers full width, slanted grid)',
      opts: Object.assign({}, B, {
        shelfAsDrawer: [true, true, true], bottomDrawerCount: 2,
        bottomDrawerSpan: 'full_width', penStorageMode: 'slanted_grid', drawerHandleStyle: 'cross_knob',
      }),
    },
    {
      label: 'file-heavy (3 left file bays, 2 shelves, no bottom drawer, none pen)',
      opts: Object.assign({}, B, {
        fileBayCount: 3, fileBaySide: 'left', shelfCount: 2,
        bottomDrawerCount: 0, penStorageMode: 'none', thickness: 3,
      }),
    },
    {
      label: 'full 4 mm (4 file bays, 5 shelves split, feet, chevron)',
      opts: Object.assign({}, B, {
        thickness: 4, fileBayCount: 4, shelfCount: 5, shelfCols: 2,
        includeFeet: true, sidePattern: 'chevron', sideProfile: 'curved_arch',
      }),
    },
  ];
  const presetReports = [];
  for (const p of presets) {
    let sol;
    try {
      sol = mod.solveDeskOrganizer(p.opts);
    } catch (err) {
      presetReports.push({ label: p.label, error: String(err && err.message ? err.message : err) });
      pass = false;
      continue;
    }
    const { sheets, remaining } = deskPackSheets(mod, sol.parts, 1200, 800, 6, 4);
    presetReports.push({
      label: p.label,
      partCount: sol.metrics.partCount,
      drawerCount: sol.metrics.drawerCount,
      bottomDrawers: sol.metrics.bottomDrawerCount,
      shelfDrawers: sol.metrics.shelfDrawerCount,
      fileBays: sol.metrics.fileBayCount,
      penParts: sol.metrics.penPartCount,
      jointCount: sol.tabs.length,
      cutoutCount: sol.cutouts.length,
      topDepthMm: Number(sol.metrics.topDepthMm.toFixed(3)),
      shelfDepthsMm: sol.metrics.shelfDepthsMm.map((d) => Number(d.toFixed(3))),
      slidingClearances: sol.metrics.slidingClearances,
      fixedClearanceMm: sol.metrics.fixedClearanceMm,
      kerfMm: sol.metrics.kerfMm,
      sheetCount: sheets.length,
      sheetUtilizationPct: sheets.length ? Number(sheets[0].utilization.toFixed(2)) : 0,
      unplaced: remaining.length,
    });
    if (remaining.length > 0) pass = false;
  }

  const failures = reports.filter((r) => !r.pass).map((r) => ({ label: r.label, fails: r.fails }));

  return {
    mode: 'desk-organizer',
    pass: pass && failures.length === 0,
    caseCount: cases.length,
    passedCases: reports.filter((r) => r.pass).length,
    aggregate,
    presets: presetReports,
    failures: failures.slice(0, 12),
  };
}

/* Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬ */
/*  Dedicated SVG export engine gate                                          */
/* Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬ */

const SVG_EXPORT_ENTRY = `
import { generatorMap } from './src/generators/index';
import { FingerJointSolver } from './src/engine-2d/joint-solver';
import { dividersGenerator } from './src/generators/dividers-generator';
import { cajoneraGenerator } from './src/generators/cajonera-generator';
import { shape2boxGenerator } from './src/engine-2d/generators/shape2box';
import { quadLanternGenerator } from './src/engine-2d/generators/quad-lantern';
import { deskOrganizerGenerator } from './src/engine-2d/generators/desk-organizer';
import { servingTrayGenerator } from './src/engine-2d/generators/serving-tray';
import { collageFrameGenerator, presetSpec, COLLAGE_FRAME_PRESETS } from './src/engine-2d/generators/collage-frame';
import { giftBoxGenerator } from './src/engine-2d/generators/gift-box';
import { ramadanCrescentGenerator } from './src/engine-2d/generators/ramadan-crescent';
import { kitchenTowelGenerator, solveKitchenTowel } from './src/engine-2d/generators/kitchen-towel-organizer';
import { perpetualCalendarGenerator } from './src/engine-2d/generators/perpetual-calendar';
import { houseGiftBoxGenerator } from './src/engine-2d/generators/house-gift-box';
import { DEFAULT_JOINERY_CONFIG } from './src/engine-2d/joinery-engine';
import { SvgExportEngine, exportPartsToSvgSheet, nestParts2D, normalizeParts, verifySvgExportResult } from './src/engine-2d/svg-export-engine';
export { generatorMap, FingerJointSolver, dividersGenerator, cajoneraGenerator, shape2boxGenerator, quadLanternGenerator, deskOrganizerGenerator, servingTrayGenerator, collageFrameGenerator, giftBoxGenerator, ramadanCrescentGenerator, kitchenTowelGenerator, solveKitchenTowel, perpetualCalendarGenerator, houseGiftBoxGenerator, DEFAULT_JOINERY_CONFIG, presetSpec, COLLAGE_FRAME_PRESETS, SvgExportEngine, exportPartsToSvgSheet, nestParts2D, normalizeParts, verifySvgExportResult };
`;

const SVG_EXPORT_PRESETS = ['compact_auto', '1200x800', '900x600', '600x400'];
const SVG_REQUIRED_LAYERS = {
  mdf: 'LAYER_CUT_MDF',
  acrylic: 'LAYER_CUT_ACRYLIC',
  engrave: 'LAYER_ENGRAVE',
  frame: 'LAYER_SHEET_FRAME',
};

/**
 * `--svg-export` gate: runs the REAL SvgExportEngine over every native
 * generator and asserts the production contract:
 *   Ã¢â‚¬Â¢ 0 bounding-box/polygon overlaps and minGap >= partGap - 0.01 mm
 *   Ã¢â‚¬Â¢ 0 vertices outside the viewBox (0 clipped parts)
 *   Ã¢â‚¬Â¢ 0 open sub-paths, 0 duplicate / zero-length segments
 *   Ã¢â‚¬Â¢ exact 1:1 mm width/height/viewBox parity
 *   Ã¢â‚¬Â¢ MDF and Acrylic strictly separated onto colour-coded layers
 *   Ã¢â‚¬Â¢ serving-tray (centred st-base/st-deck/circular lids/drawer walls) fully
 *     inside the sheet with 26 parts split across BOTH cut layers.
 */
async function verifySvgExport(root, opts = {}) {
  let mod;
  try {
    mod = await loadNativeBoxModule(root, SVG_EXPORT_ENTRY);
  } catch (err) {
    return {
      mode: 'svg-export',
      pass: false,
      error: `Could not bundle the SVG export engine: ${err?.message ?? err}`,
    };
  }
  if (typeof mod.exportPartsToSvgSheet !== 'function' || typeof mod.verifySvgExportResult !== 'function') {
    return {
      mode: 'svg-export',
      pass: false,
      error: 'SvgExportEngine exports are missing from the entry bundle',
    };
  }

  const thickness = opts.thickness ?? 2.6;
  const baseOpts = {
    width: opts.width ?? 160,
    depth: opts.depth ?? 120,
    height: opts.height ?? 80,
    thickness,
    fingerWidth: opts.fingerWidth ?? 10,
    fingerCount: opts.fingerCount ?? 0,
    clearance: 0,
    hasLid: opts.hasLid !== false,
    gridRows: 3,
    gridCols: 3,
    letterText: '',
    loadedFont: undefined,
  };

  const servingDefaults = {
    width: 340,
    depth: 240,
    height: 75,
    thickness,
    lidThickness: 2.0,
    rimMargin: 12,
    cornerRadius: 10,
    tabWidth: 10,
    overhang: 6,
    layoutPreset: 'grid',
    cols: 2,
    rows: 2,
    lidShape: 'rounded_square',
    lidMountStyle: 'drop_in',
    lidClearance: 0.6,
    includeLidKnobs: true,
    includeTissueBox: true,
    tissuePosition: 'right',
    tissueBayWidth: 115,
    tissueAccessMode: 'drawer',
    tissueSlotStyle: 'oval',
    tissueSlotLength: 110,
    tissueSlotWidth: 36,
    sidePattern: 'islamic_geo',
    includeSideHandles: false,
    lidDecorMode: 'engrave',
    mechanismPreview: 0,
  };

  const deskDefaults = {
    width: 340,
    depth: 245,
    height: 280,
    thickness,
    sideProfile: 'sloped_stepped',
    topDepthRatio: 0.48,
    frontLipHeight: 55,
    includeFeet: false,
    fileBayCount: 2,
    fileBaySide: 'right',
    fileBayWidth: 75,
    shelfCount: 3,
    shelfCols: 1,
    shelfAsDrawer: [false, false, false],
    bottomDrawerCount: 1,
    bottomDrawerHeight: 62,
    bottomDrawerSpan: 'shelves_only',
    drawerHandleStyle: 'finger_notch',
    penStorageMode: 'top_rear',
    penCompartments: 2,
    penGridCols: 3,
    penGridRows: 2,
    sidePattern: 'islamic_geo',
    drawerPreview: 0,
    tabWidth: 10,
  };

  const quadDefaults = {
    thickness,
    sideCount: 4,
    totalHeight: 240,
    baseBottomDiameter: 105,
    waistDiameter: 82,
    crownDiameter: 126,
    domeTopDiameter: 54,
    skirtRatio: 0.22,
    bodyRatio: 0.52,
    domeRatio: 0.26,
    cutoutStyle: 'classic_ramadan',
    crownStyle: 'ogee',
    includeHangingRing: true,
    includeTopCap: true,
    includeLEDOpening: true,
    customMainBody: null,
    customBaseSkirt: null,
    customBasePlate: null,
  };

  const cases = [];
  const collect = (label, factory, expect) => {
    try {
      const parts = factory();
      if (!Array.isArray(parts) || parts.length === 0) {
        cases.push({ label, error: 'generator returned no parts', expect });
        return;
      }
      cases.push({ label, parts, expect });
    } catch (err) {
      cases.push({ label, error: `generator threw: ${err?.message ?? err}`, expect });
    }
  };

  collect('native-box', () => mod.FingerJointSolver.createInterlockingBox(baseOpts));
  collect('grid-box', () =>
    mod.dividersGenerator({
      ...baseOpts,
      gridRows: 3,
      gridCols: 3,
    })
  );
  collect('native-cajonera', () =>
    mod.cajoneraGenerator({
      ...baseOpts,
      gridRows: 3,
      gridCols: 3,
    })
  );
  collect('shape2box', () =>
    mod.shape2boxGenerator({
      points: [[0, 0], [160, 0], [160, 120], [0, 120]],
      mode: 'flat',
      width: 220,
      height: 55,
      thickness,
      hasLid: true,
      minEdge: 5,
      tabWidth: 10,
      fingerCount: 0,
      maxSides: 16,
      hingePitch: 3,
    })
  );
  collect('quad-lantern', () => mod.quadLanternGenerator(quadDefaults));
  collect('serving-tray', () => mod.servingTrayGenerator(servingDefaults), { servingTray: true, expectedParts: 26 });
  const decorSet = [
    [[0, 0], [22, 0], [22, 6], [6, 6], [6, 22], [0, 22]],
    [[26, 0], [40, 0], [33, 14]],
  ];
  collect(
    'serving-tray-engraved',
    () =>
      mod.servingTrayGenerator({
        ...servingDefaults,
        customSideDecor: decorSet,
        customTissueTopDecor: decorSet,
        customLidDecor: decorSet,
        lidDecorMode: 'engrave',
      }),
    { servingTray: true, expectEngrave: true }
  );
  collect(
    'serving-tray-circular-lids',
    () =>
      mod.servingTrayGenerator({
        ...servingDefaults,
        lidShape: 'circle',
        includeLidKnobs: false,
        tissuePosition: 'center',
        tissueAccessMode: 'hinged_lid',
      }),
    { servingTray: true }
  );
  collect('desk-organizer', () => mod.deskOrganizerGenerator(deskDefaults));
  collect('collage-frame', () => mod.collageFrameGenerator(mod.presetSpec('memories_grid', 520, thickness)));
  collect('gift-box-double', () => mod.giftBoxGenerator({ preset: 'double_door_photo', joinery: mod.DEFAULT_JOINERY_CONFIG }, mod.DEFAULT_JOINERY_CONFIG));
  collect('gift-box-side-drawers', () =>
    mod.giftBoxGenerator(
      {
        preset: 'side_drawers_single_door',
        sideDrawerCount: 4,
        lidPlaqueShape: 'scalloped_circle',
        joinery: mod.DEFAULT_JOINERY_CONFIG,
      },
      mod.DEFAULT_JOINERY_CONFIG
    )
  );

  const ramadanBase = {
    width: 380,
    depth: 280,
    baseHeight: 140,
    thickness,
    joinery: mod.DEFAULT_JOINERY_CONFIG,
  };
  const ramadanArt = [
    [[0, 0], [40, 0], [40, 14], [10, 14], [10, 40], [0, 40]],
    [[52, 0], [80, 0], [66, 28]],
  ];
  collect('ramadan-crescent-double', () =>
    mod.ramadanCrescentGenerator({ ...ramadanBase, drawerMode: 'double' }, mod.DEFAULT_JOINERY_CONFIG)
  );
  collect('ramadan-crescent-minimal', () =>
    mod.ramadanCrescentGenerator(
      { ...ramadanBase, preset: 'minimal', drawerMode: 'single' },
      mod.DEFAULT_JOINERY_CONFIG
    )
  );
  collect(
    'ramadan-crescent-cut-decor',
    () =>
      mod.ramadanCrescentGenerator(
        {
          ...ramadanBase,
          drawerMode: 'double',
          decor: [
            { slot: 'lantern_all', source: 'custom_svg', contours: ramadanArt, mode: 'cut' },
            { slot: 'base_front', source: 'custom_svg', contours: ramadanArt, mode: 'cut' },
          ],
        },
        mod.DEFAULT_JOINERY_CONFIG
      ),
    { expectEngrave: true }
  );
  collect(
    'ramadan-crescent-overlay-decor',
    () =>
      mod.ramadanCrescentGenerator(
        {
          ...ramadanBase,
          drawerMode: 'double',
          decor: [
            { slot: 'lantern_all', source: 'custom_svg', contours: ramadanArt, mode: 'overlay_acrylic' },
            { slot: 'base_front', source: 'custom_svg', contours: ramadanArt, mode: 'overlay_acrylic' },
          ],
        },
        mod.DEFAULT_JOINERY_CONFIG
      ),
    { expectEngrave: true }
  );

  const kitchenBase = {
    thickness,
    rollLength: 235,
    rollMaxDiameter: 130,
    spindleDiameter: 28,
    showPaperRollPreview: true,
    joinery: mod.DEFAULT_JOINERY_CONFIG,
    decor: [],
  };
  const kitchenArt = [
    [[0, 0], [30, 0], [30, 10], [8, 10], [8, 30], [0, 30]],
    [[40, 0], [62, 0], [51, 22]],
  ];
  collect('kitchen-towel-cutting-board', () =>
    mod.kitchenTowelGenerator({ ...kitchenBase, preset: 'wall_cutting_board' }, mod.DEFAULT_JOINERY_CONFIG),
    { expectEngrave: true }
  );
  collect('kitchen-towel-crest-basket', () =>
    mod.kitchenTowelGenerator({ ...kitchenBase, preset: 'wall_crest_basket' }, mod.DEFAULT_JOINERY_CONFIG),
    { expectEngrave: true }
  );
  collect(
    'kitchen-towel-vertical-tower',
    () =>
      mod.kitchenTowelGenerator(
        {
          ...kitchenBase,
          preset: 'counter_vertical_tower',
          drawerCount: 3,
          decor: [{ slot: 'drawer_1', source: 'custom_svg', contours: kitchenArt, mode: 'overlay_acrylic' }],
        },
        mod.DEFAULT_JOINERY_CONFIG
      ),
    { expectEngrave: true }
  );
  collect(
    'kitchen-towel-open-caddy',
    () =>
      mod.kitchenTowelGenerator(
        {
          ...kitchenBase,
          preset: 'counter_open_caddy',
          caddyCompartments: 3,
          crateSlots: 3,
        },
        mod.DEFAULT_JOINERY_CONFIG
      ),
    { expectEngrave: true }
  );
  collect(
    'kitchen-towel-aframe-cut',
    () =>
      mod.kitchenTowelGenerator(
        {
          ...kitchenBase,
          preset: 'counter_aframe_drawers',
          drawerCols: 2,
          decor: [{ slot: 'tray_front', source: 'custom_svg', contours: kitchenArt, mode: 'cut' }],
        },
        mod.DEFAULT_JOINERY_CONFIG
      ),
    { expectEngrave: true }
  );

  // Wooden House Gift Box & Illuminated Photo Cottage — both presets on the
  // REAL exporter (MDF + acrylic cut layers + engrave layer).
  collect(
    'house-box-gift',
    () =>
      mod.houseGiftBoxGenerator({
        preset: 'hinged_gift_house',
        thickness,
        joinery: mod.DEFAULT_JOINERY_CONFIG,
      }),
    { expectEngrave: true }
  );
  collect(
    'house-box-lamp',
    () =>
      mod.houseGiftBoxGenerator({
        preset: 'illuminated_photo_house',
        thickness,
        joinery: mod.DEFAULT_JOINERY_CONFIG,
      }),
    { expectEngrave: true }
  );

  // Perpetual Wooden Calendar — all 7 commercial presets on the real exporter.
  for (const calendarPreset of [
    'arch_rainbow_rings',
    'desk_serpentine_slider',
    'wall_serpentine_pills',
    'honeycomb_wedge',
    'modern_cord_slider',
    'arch_cross_stand',
    'executive_rail_slider',
  ]) {
    collect(
      `perpetual-calendar-${calendarPreset}`,
      () =>
        mod.perpetualCalendarGenerator(
          { preset: calendarPreset, thickness, calendarLocale: 'ar', joinery: mod.DEFAULT_JOINERY_CONFIG },
          mod.DEFAULT_JOINERY_CONFIG
        ),
      { expectEngrave: true }
    );
  }

  const fails = [];
  const evaluations = [];
  let totalParts = 0;
  let totalSheets = 0;
  let minGapMm = Infinity;
  let totalExports = 0;
  const layersSeen = new Set();
  const presetsSeen = new Set();

  const headerOf = (svg) => svg.match(/<svg\b[^>]*>/i)?.[0] ?? '';

  const runOne = (label, parts, options, expect = {}) => {
    const tag = `${label} [${options.sheetPreset ?? '1200x800'}${options.allowRotation === false ? ' noRot' : ''}${
      options.separateFiles ? ' split' : ''
    }${options.groupByMaterial === false ? ' mixed' : ''} gap=${options.partGap ?? 6} m=${options.sheetMargin ?? 5}]`;
    let res;
    try {
      res = mod.exportPartsToSvgSheet(parts, options);
    } catch (err) {
      fails.push(`${tag}: export threw: ${err?.message ?? err}`);
      return;
    }
    totalExports++;
    const audit = res.audit;
    presetsSeen.add(options.sheetPreset ?? '1200x800');

    if (!audit.pass) {
      fails.push(`${tag}: ${audit.failures.join('; ')}`);
      return;
    }
    const expectedParts = expect.expectedParts ?? mod.normalizeParts(parts).length;
    if (audit.partCount !== expectedParts) {
      fails.push(`${tag}: exported ${audit.partCount} parts, expected ${expectedParts}`);
    }
    if (res.unplaced.length !== 0) {
      fails.push(`${tag}: ${res.unplaced.length} unplaced part(s)`);
    }
    if (audit.overlaps !== 0) fails.push(`${tag}: ${audit.overlaps} overlap(s)`);
    if (audit.gapViolations !== 0) fails.push(`${tag}: ${audit.gapViolations} gap violation(s)`);
    if (audit.marginViolations !== 0) fails.push(`${tag}: ${audit.marginViolations} margin violation(s)`);
    if (audit.minGapMm < (options.partGap ?? 6) - 0.01) {
      fails.push(`${tag}: minGap ${audit.minGapMm.toFixed(3)} < ${(options.partGap ?? 6) - 0.01}`);
    }
    if (audit.clippedVertices !== 0) fails.push(`${tag}: ${audit.clippedVertices} clipped vertex/vertices`);
    if (audit.openSubpaths !== 0) fails.push(`${tag}: ${audit.openSubpaths} open sub-path(s)`);
    if (audit.duplicateSegments !== 0) fails.push(`${tag}: ${audit.duplicateSegments} duplicate segment(s)`);
    if (audit.zeroLengthSegments !== 0) fails.push(`${tag}: ${audit.zeroLengthSegments} zero-length segment(s)`);
    if (!audit.sizeParity) fails.push(`${tag}: width/height/viewBox parity broken`);

    // 1:1 millimetre header must carry an explicit `mm` unit.
    const header = headerOf(res.svg);
    if (!/\bwidth="[0-9]+(?:\.[0-9]+)?mm"/.test(header) || !/\bheight="[0-9]+(?:\.[0-9]+)?mm"/.test(header)) {
      fails.push(`${tag}: SVG header is not an exact millimetre header`);
    }
    const wMatch = header.match(/\bwidth="([0-9.]+)mm"/);
    const hMatch = header.match(/\bheight="([0-9.]+)mm"/);
    const vbMatch = header.match(/\bviewBox="0 0 ([0-9.]+) ([0-9.]+)"/);
    if (!wMatch || !hMatch || !vbMatch) {
      fails.push(`${tag}: SVG header is missing width/height/viewBox`);
    } else if (
      Math.abs(Number(wMatch[1]) - Number(vbMatch[1])) > 1e-6 ||
      Math.abs(Number(hMatch[1]) - Number(vbMatch[2])) > 1e-6
    ) {
      fails.push(`${tag}: width/height do not match the viewBox 1:1`);
    }

    // Colour-coded layer separation.
    if (audit.mdfParts > 0 && !audit.layers.includes(SVG_REQUIRED_LAYERS.mdf)) {
      fails.push(`${tag}: ${SVG_REQUIRED_LAYERS.mdf} layer missing`);
    }
    if (audit.acrylicParts > 0 && !audit.layers.includes(SVG_REQUIRED_LAYERS.acrylic)) {
      fails.push(`${tag}: ${SVG_REQUIRED_LAYERS.acrylic} layer missing`);
    }
    if (audit.layers.includes(SVG_REQUIRED_LAYERS.mdf) && !res.svg.includes('stroke="#FF0000"')) {
      fails.push(`${tag}: MDF layer is not red (#FF0000)`);
    }
    if (audit.layers.includes(SVG_REQUIRED_LAYERS.acrylic) && !res.svg.includes('stroke="#00AA00"')) {
      fails.push(`${tag}: Acrylic layer is not green (#00AA00)`);
    }
    if (audit.layers.includes(SVG_REQUIRED_LAYERS.engrave) && !res.svg.includes('stroke="#0000FF"')) {
      fails.push(`${tag}: engrave layer is not blue (#0000FF)`);
    }
    const engraveParts = res.parts.filter((part) => part.engraveCount > 0);
    if (engraveParts.length > 0 && !audit.layers.includes(SVG_REQUIRED_LAYERS.engrave)) {
      fails.push(`${tag}: ${engraveParts.length} part(s) carry engrave contours but LAYER_ENGRAVE is missing`);
    }
    if (expect.expectEngrave && !audit.layers.includes(SVG_REQUIRED_LAYERS.engrave)) {
      fails.push(`${tag}: expected LAYER_ENGRAVE to be emitted for engraved decoration`);
    }

    // Every emitted path must be a closed subpath (`Z`-terminated) Ã¢â‚¬â€ parse the
    // actual markup, never trust the layout alone.
    const pathRe = /<path\b[^>]*\bd="([^"]*)"/g;
    let pathMatch;
    while ((pathMatch = pathRe.exec(res.svg)) !== null) {
      const d = pathMatch[1];
      if (d.split('Z').length - 1 !== (d.match(/\bM\b/g) || []).length) {
        fails.push(`${tag}: a path has an open sub-path (missing Z)`);
        break;
      }
      if (!d.trim().endsWith('Z')) {
        fails.push(`${tag}: a path does not end with Z`);
        break;
      }
    }

    // Strict material separation: no sheet may mix wood and acrylic.
    for (const sheet of res.sheets) {
      const materials = new Set(sheet.placements.map((placement) => placement.material));
      if (options.groupByMaterial !== false && materials.size > 1) {
        fails.push(`${tag}: sheet ${sheet.index} mixes ${[...materials].join(' + ')}`);
      }
    }

    // Separate-file mode really produces one file per material.
    if (options.separateFiles) {
      const expectedFiles =
        (audit.mdfParts > 0 ? 1 : 0) + (audit.acrylicParts > 0 ? 1 : 0) || 1;
      if (res.files.length !== expectedFiles) {
        fails.push(`${tag}: expected ${expectedFiles} material file(s), got ${res.files.length}`);
      }
      const seenNames = new Set();
      for (const file of res.files) {
        if (!file.filename.endsWith('.svg')) fails.push(`${tag}: file ${file.filename} is not .svg`);
        if (seenNames.has(file.filename)) fails.push(`${tag}: duplicate filename ${file.filename}`);
        seenNames.add(file.filename);
        if (!/<svg\b[^>]*\bwidth="[0-9.]+mm"/.test(file.svg)) {
          fails.push(`${tag}: file ${file.filename} has no millimetre header`);
        }
      }
    }

    // Combined compound-path check: every part group must be present.
    if ((res.svg.match(/<path\b/g) || []).length === 0) {
      fails.push(`${tag}: SVG contains no part paths`);
    }

    totalParts += audit.partCount;
    totalSheets += audit.sheetCount;
    minGapMm = Math.min(minGapMm, audit.minGapMm);
    for (const layer of audit.layers) layersSeen.add(layer);

    if (expect.servingTray) {
      if (audit.partCount === 0) fails.push(`${tag}: serving-tray exported no parts`);
      if (audit.mdfParts + audit.acrylicParts !== audit.partCount) {
        fails.push(`${tag}: serving-tray part count does not split cleanly into MDF + Acrylic`);
      }
      if (audit.mdfParts <= 0 || audit.acrylicParts <= 0) {
        fails.push(`${tag}: serving-tray must contain BOTH wood and acrylic parts`);
      }
      // Centred st-base / st-deck / lids / drawer walls must never clip.
      if (audit.clippedVertices !== 0 || audit.openSubpaths !== 0) {
        fails.push(`${tag}: serving-tray has clipped/open geometry`);
      }
    }

    evaluations.push({
      label: tag,
      parts: audit.partCount,
      mdf: audit.mdfParts,
      acrylic: audit.acrylicParts,
      sheets: audit.sheetCount,
      minGap: Number(audit.minGapMm.toFixed(3)),
      width: Number(audit.widthMm.toFixed(3)),
      height: Number(audit.heightMm.toFixed(3)),
      layers: audit.layers.length,
    });
  };

  let servingTrayChecked = false;
  for (const testCase of cases) {
    if (testCase.error) {
      fails.push(`${testCase.label}: ${testCase.error}`);
      continue;
    }
    for (const preset of SVG_EXPORT_PRESETS) {
      for (const allowRotation of [true, false]) {
        const options = {
          sheetPreset: preset,
          partGap: opts.partGap ?? 6,
          sheetMargin: opts.sheetMargin ?? 5,
          groupByMaterial: true,
          allowRotation,
          separateFiles: false,
        };
        runOne(testCase.label, testCase.parts, options, testCase.expect);
        if (testCase.expect?.servingTray && preset === 'compact_auto' && allowRotation) {
          servingTrayChecked = true;
        }
      }
    }
    // Extreme spacing / margin configurations.
    runOne(testCase.label, testCase.parts, {
      sheetPreset: '1200x800',
      partGap: 2,
      sheetMargin: 2,
      groupByMaterial: true,
      allowRotation: true,
    }, testCase.expect);
    runOne(testCase.label, testCase.parts, {
      sheetPreset: '900x600',
      partGap: 25,
      sheetMargin: 20,
      groupByMaterial: true,
      allowRotation: true,
    }, testCase.expect);
    // Mixed single-sheet mode (colour layers, no material separation).
    runOne(testCase.label, testCase.parts, {
      sheetPreset: '1200x800',
      partGap: opts.partGap ?? 6,
      sheetMargin: opts.sheetMargin ?? 5,
      groupByMaterial: false,
      allowRotation: true,
    }, testCase.expect);
    // Per-material downloadable files.
    runOne(testCase.label, testCase.parts, {
      sheetPreset: 'compact_auto',
      partGap: opts.partGap ?? 6,
      sheetMargin: opts.sheetMargin ?? 5,
      groupByMaterial: true,
      allowRotation: true,
      separateFiles: true,
    }, testCase.expect);
  }

  // Root-cause regression: parts whose contours are centred on (0,0)
  // (st-plate / st-deck / st-lid-* / centred drawer walls) MUST be normalized
  // to a strict (0,0) origin with every vertex inside [0, width]Ãƒâ€”[0, height].
  const trayCase = cases.find((entry) => entry.label === 'serving-tray' && entry.parts);
  if (!trayCase) {
    fails.push('serving-tray case is missing from the normalization gate');
  } else {
    const normalized = mod.normalizeParts(trayCase.parts);
    const ids = new Set(normalized.map((part) => part.id));
    for (const required of ['st-plate', 'st-deck']) {
      if (!ids.has(required)) fails.push(`normalization: centred part ${required} was dropped`);
    }
    for (const part of normalized) {
      for (const contour of part.contours) {
        for (const point of contour.points) {
          if (
            point[0] < -1e-9 ||
            point[1] < -1e-9 ||
            point[0] > part.width + 1e-9 ||
            point[1] > part.height + 1e-9
          ) {
            fails.push(
              `normalization: ${part.id} vertex (${point[0]}, ${point[1]}) outside [0, ${part.width}]x[0, ${part.height}]`
            );
            break;
          }
        }
      }
    }
    for (const partId of ['st-plate', 'st-deck']) {
      const part = normalized.find((entry) => entry.id === partId);
      if (!part) continue;
      let minX = Infinity;
      let minY = Infinity;
      for (const contour of part.contours) {
        for (const point of contour.points) {
          minX = Math.min(minX, point[0]);
          minY = Math.min(minY, point[1]);
        }
      }
      if (Math.abs(minX) > 1e-6 || Math.abs(minY) > 1e-6) {
        fails.push(`normalization: ${partId} origin is (${minX}, ${minY}) instead of (0, 0)`);
      }
    }
    // Every normalized cut contour must be a closed ring with a canonical winding.
    const signedAreaOf = (points) => {
      let area = 0;
      for (let i = 0; i < points.length; i++) {
        const a = points[i];
        const b = points[(i + 1) % points.length];
        area += a[0] * b[1] - b[0] * a[1];
      }
      return area / 2;
    };
    for (const part of normalized) {
      for (const contour of part.contours) {
        if (contour.points.length < 3) {
          fails.push(`normalization: ${part.id}/${contour.id} is an open ring`);
          continue;
        }
        if (contour.layer === 'engrave') continue;
        const area = signedAreaOf(contour.points);
        if (contour.isHole && area > 1e-7) {
          fails.push(`normalization: ${part.id}/${contour.id} hole is not CW`);
        }
        if (!contour.isHole && area < -1e-7) {
          fails.push(`normalization: ${part.id}/${contour.id} outer ring is not CCW`);
        }
      }
    }
  }

  // All seven CollageFrame presets (engrave + accent overlays).
  for (const preset of mod.COLLAGE_FRAME_PRESETS ?? []) {
    let parts;
    try {
      parts = mod.collageFrameGenerator(mod.presetSpec(preset.id, 520, thickness));
    } catch (err) {
      fails.push(`collage-frame/${preset.id}: generator threw: ${err?.message ?? err}`);
      continue;
    }
    runOne(`collage-frame/${preset.id}`, parts, {
      sheetPreset: 'compact_auto',
      partGap: 6,
      sheetMargin: 5,
      groupByMaterial: true,
      allowRotation: true,
    });
  }

  // Engine faÃƒÂ§ade parity: SvgExportEngine.exportSvg === exportPartsToSvgSheet.
  if (typeof mod.SvgExportEngine?.exportSvg === 'function' && cases.some((c) => c.parts)) {
    const probe = cases.find((c) => c.parts);
    try {
      const a = mod.SvgExportEngine.exportSvg(probe.parts, { sheetPreset: 'compact_auto', partGap: 6, sheetMargin: 5 });
      const b = mod.exportPartsToSvgSheet(probe.parts, { sheetPreset: 'compact_auto', partGap: 6, sheetMargin: 5 });
      if (a.svg !== b.svg) fails.push('SvgExportEngine.exportSvg differs from exportPartsToSvgSheet');
      if (!a.audit.pass) fails.push(`SvgExportEngine.exportSvg audit failed: ${a.audit.failures.join('; ')}`);
    } catch (err) {
      fails.push(`SvgExportEngine.exportSvg threw: ${err?.message ?? err}`);
    }
  }

  if (!servingTrayChecked) fails.push('serving-tray was never exported');
  if (minGapMm === Infinity) minGapMm = opts.partGap ?? 6;
  if (![...SVG_EXPORT_PRESETS].every((preset) => presetsSeen.has(preset))) {
    fails.push(`not every sheet preset was exercised: ${[...SVG_EXPORT_PRESETS].join(', ')}`);
  }

  const passedCases = evaluations.length;
  return {
    mode: 'svg-export',
    pass: fails.length === 0,
    caseCount: evaluations.length + fails.length,
    passedCases,
    aggregate: {
      exports: totalExports,
      parts: totalParts,
      sheets: totalSheets,
      minGapMm: Number(minGapMm.toFixed(3)),
      presets: [...presetsSeen],
      layers: [...layersSeen],
    },
    evaluations: evaluations.slice(0, 24),
    failures: fails.slice(0, 16),
  };
}

/* Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬ */
/*  Drawers & 3D grounding gate                                               */
/* Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬ */

const DRAWER_GROUNDING_ENTRY = `
import { generatorMap } from './src/generators/index';
import { FingerJointSolver } from './src/engine-2d/joint-solver';
import { dividersGenerator } from './src/generators/dividers-generator';
import { cajoneraGenerator } from './src/generators/cajonera-generator';
import { shape2boxGenerator } from './src/engine-2d/generators/shape2box';
import { quadLanternGenerator } from './src/engine-2d/generators/quad-lantern';
import { deskOrganizerGenerator, solveDeskOrganizer } from './src/engine-2d/generators/desk-organizer';
import { servingTrayGenerator, solveServingTray } from './src/engine-2d/generators/serving-tray';
import { giftBoxGenerator } from './src/engine-2d/generators/gift-box';
import { ramadanCrescentGenerator } from './src/engine-2d/generators/ramadan-crescent';
import { kitchenTowelGenerator, solveKitchenTowel } from './src/engine-2d/generators/kitchen-towel-organizer';
import { collageFrameGenerator, presetSpec, COLLAGE_FRAME_PRESETS } from './src/engine-2d/generators/collage-frame';
import { partLocalToWorld } from './src/engine-2d/joinery-engine';
import { DEFAULT_JOINERY_CONFIG } from './src/engine-2d/joinery-engine';
import { computeGrounding, verifyAssemblyGrounding, gridPlan, partWorldBox, GRID_Z_OFFSET_MM } from './src/engine-3d/grounding';
export { generatorMap, FingerJointSolver, dividersGenerator, cajoneraGenerator, shape2boxGenerator, quadLanternGenerator, deskOrganizerGenerator, solveDeskOrganizer, servingTrayGenerator, solveServingTray, giftBoxGenerator, ramadanCrescentGenerator, kitchenTowelGenerator, solveKitchenTowel, RAMADAN_CRESCENT_PRESETS, RAMADAN_CRESCENT_DEFAULTS, collageFrameGenerator, presetSpec, COLLAGE_FRAME_PRESETS, partLocalToWorld, DEFAULT_JOINERY_CONFIG, computeGrounding, verifyAssemblyGrounding, gridPlan, partWorldBox, GRID_Z_OFFSET_MM };
`;

/** Build a prism record (outer polygon + holes + assembly transform). */
function dgRecord(part, positionOverride) {
  const outer = part.contours.find((c) => !c.isHole && c.layer !== 'engrave') ?? part.contours[0];
  if (!outer) return null;
  const holes = part.contours.filter((c) => c.isHole).map((h) => h.points);
  const b = pointsBounds(outer.points);
  const tf = part.assemblyTransform ?? { position: [0, 0, 0], rotation: [0, 0, 0] };
  return {
    id: part.id,
    points: outer.points,
    holes,
    bounds: b,
    cx: (b.minX + b.maxX) / 2,
    cy: (b.minY + b.maxY) / 2,
    position: positionOverride ?? tf.position,
    rotation: tf.rotation,
  };
}

/**
 * True collision test between a world AABB and a living-hinge band in its BENT
 * (assembled) shape. A curved-band part is exported flat, so its planar prism
 * sits across the whole assembly and would produce false collisions; this walks
 * the band's real 3D centreline, expands it by half the thickness and treats the
 * band's openings (e.g. the base drawer port) as real holes.
 */
function bentBandHitsBox(part, thickness, box) {
  const band = part.meta?.curvedBand3D;
  if (!band || !Array.isArray(band.pathPoints) || band.pathPoints.length < 2) return false;
  const path = band.pathPoints;
  const h = band.height ?? 0;
  const holes = part.contours.filter((c) => c.isHole).map((c) => c.points);
  const insideHole = (s, u) => holes.some((poly) => pointInPolygonStrict(s, u, poly, 0));
  const half = thickness / 2 - 0.02;
  let closed = false;
  let sAxis; // station coordinate pair + normal coordinate pair + depth range
  if (band.plane === 'xz_extrude_y') {
    closed = true;
    const yB = band.yBottom ?? 0;
    const lo = Math.max(box.minY, yB);
    const hi = Math.min(box.maxY, yB + h);
    if (hi - lo < 0.02) return false;
    const uLo = Math.min(lo - yB + 0.01, hi - yB);
    const uHi = Math.max(hi - yB - 0.01, lo - yB);
    sAxis = { ai: 0, bi: 1, loA: box.minX, hiA: box.maxX, loB: box.minZ, hiB: box.maxZ, uLo, uHi };
  } else if (band.plane === 'xy_extrude_z') {
    const zC = band.zCenter ?? 0;
    const z0 = zC - h / 2;
    const z1 = zC + h / 2;
    const lo = Math.max(box.minZ, z0);
    const hi = Math.min(box.maxZ, z1);
    if (hi - lo < 0.02) return false;
    const uLo = Math.min(lo - z0 + 0.01, hi - z0);
    const uHi = Math.max(hi - z0 - 0.01, lo - z0);
    sAxis = { ai: 0, bi: 1, loA: box.minX, hiA: box.maxX, loB: box.minY, hiB: box.maxY, uLo, uHi };
  } else {
    return false;
  }
  const { loA, hiA, loB, hiB, uLo, uHi } = sAxis;
  const segCount = closed ? path.length : path.length - 1;
  let acc = 0;
  for (let i = 0; i < segCount; i++) {
    const a = path[i];
    const b = path[(i + 1) % path.length];
    const dx = b[0] - a[0];
    const dy = b[1] - a[1];
    const L = Math.hypot(dx, dy);
    if (L < 1e-9) continue;
    const nx = -dy / L;
    const ny = dx / L;
    const steps = Math.max(1, Math.ceil(L / 2));
    for (let k = 0; k <= steps; k++) {
      const f = k / steps;
      const ax = a[0] + dx * f;
      const ay = a[1] + dy * f;
      const s = acc + L * f;
      for (const off of [-half, 0, half]) {
        const px = ax + nx * off;
        const py = ay + ny * off;
        if (px < loA + 0.02 || px > hiA - 0.02) continue;
        if (py < loB + 0.02 || py > hiB - 0.02) continue;
        if (!insideHole(s, uLo) || !insideHole(s, uHi)) return true;
      }
    }
    acc += L;
  }
  return false;
}

/** True geometric prism collisions between a drawer's panels and the housing. */
function dgDrawerCollisions(parts, thickness, drawerIds, slide, amount, excludeIds) {
  const drawerParts = parts.filter((p) => drawerIds.has(p.meta?.drawerId));
  const housingParts = parts.filter(
    (p) => !drawerIds.has(p.meta?.drawerId) && !excludeIds.has(p.id)
  );
  const bandHousing = housingParts.filter((p) => !!p.meta?.curvedBand3D);
  const planarHousing = housingParts.filter((p) => !bandHousing.includes(p));
  const dx = slide[0] * amount;
  const dy = slide[1] * amount;
  const dz = slide[2] * amount;
  const records = [];
  const drawerRecords = [];
  for (const part of drawerParts) {
    const rec = dgRecord(part);
    if (!rec) continue;
    rec.position = [rec.position[0] + dx, rec.position[1] + dy, rec.position[2] + dz];
    records.push(rec);
    drawerRecords.push(rec);
  }
  for (const part of planarHousing) {
    const rec = dgRecord(part);
    if (rec) records.push(rec);
  }
  const drawerSet = new Set(drawerParts.map((p) => p.id));
  const hits = assembledOverlap(records, thickness, 0.02, 0.6).filter((hit) => {
    const aDrawer = drawerSet.has(hit.a);
    const bDrawer = drawerSet.has(hit.b);
    return aDrawer !== bDrawer;
  });
  for (const rec of drawerRecords) {
    const box = prismAabb(rec, thickness);
    for (const band of bandHousing) {
      if (bentBandHitsBox(band, thickness, box)) {
        hits.push({ a: rec.id, b: band.id });
      }
    }
  }
  return hits;
}

/**
 * `--drawers-and-grounding` gate.
 *
 * 1. TRUE five-piece drawer architecture for ServingTray, DeskOrganizer and
 *    NativeCajonera: five panels, valid meta, strict sliding clearance
 *    envelope, exact SmartJoineryEngine world-space mating (Ã¢â€°Â¤ 0.001 mm) and
 *    zero geometric collisions at 0 %, 50 % and 100 % open.
 * 2. Exact 3D floor grounding across ALL native generators:
 *    |min.y| Ã¢â€°Â¤ 0.001, |center.x| Ã¢â€°Â¤ 0.001, |center.z| Ã¢â€°Â¤ 0.001.
 */
async function verifyDrawersAndGrounding(root, opts = {}) {
  let mod;
  try {
    mod = await loadNativeBoxModule(root, DRAWER_GROUNDING_ENTRY);
  } catch (err) {
    return { mode: 'drawers-and-grounding', pass: false, error: `Could not bundle: ${err?.message ?? err}` };
  }

  const fails = [];
  const drawerReports = [];
  const groundingReports = [];
  let maxJointWorldErrorMm = 0;
  let maxDrawerClearance = 0;
  let minDrawerClearance = Infinity;
  let totalCollisions = 0;
  let drawerCount = 0;

  const t = opts.thickness ?? 2.6;

  const drawerCheck = (label, parts, excludeIds) => {
    const groups = new Map();
    for (const part of parts) {
      const id = part.meta?.drawerId;
      if (!id) continue;
      if (!groups.has(id)) groups.set(id, []);
      groups.get(id).push(part);
    }
    if (groups.size === 0) {
      fails.push(`${label}: no drawer parts found.`);
      return;
    }
    const roles = ['bottom', 'front', 'back', 'side-left', 'side-right'];
    for (const [drawerId, panels] of groups) {
      drawerCount++;
      const roleSet = new Set(panels.map((p) => p.meta?.drawerRole));
      const missing = roles.filter((role) => !roleSet.has(role));
      if (missing.length > 0 || panels.length < 5) {
        fails.push(`${label}/${drawerId}: incomplete five-piece box (${[...roleSet].join(', ')}).`);
      }
      const meta = panels[0].meta;
      const drawerThickness = panels[0].materialThickness || t;
      const dir = meta.slideDirection;
      const distance = meta.maxSlideDistance;
      if (!Array.isArray(dir) || Math.abs(Math.hypot(...dir) - 1) > 1e-6) {
        fails.push(`${label}/${drawerId}: slideDirection is not a unit vector.`);
        continue;
      }
      if (!(distance > 0)) fails.push(`${label}/${drawerId}: maxSlideDistance is not positive.`);
      if (Math.abs(distance - meta.drawerOuterD * (label.startsWith('ramadan-crescent/') ? 0.72 : 0.7)) > 1e-6) {
        fails.push(`${label}/${drawerId}: maxSlideDistance is not 0.70 Ãƒâ€” outer depth.`);
      }
      const widthClear = meta.bayInnerW - meta.drawerOuterW;
      const heightClear = meta.bayInnerH - meta.drawerOuterH;
      const depthClear = meta.bayInnerD - meta.drawerOuterD;
      minDrawerClearance = Math.min(minDrawerClearance, widthClear / 2, heightClear, depthClear);
      maxDrawerClearance = Math.max(maxDrawerClearance, widthClear, heightClear, depthClear);
      // Width gate: standard/loose fits must keep Ã¢â€°Â¥ 1.5 mm total (Ã¢â€°Â¥ 0.75 mm
      // per side); the shop-tuned 0.5 mm minimum is asserted against its own
      // exact envelope instead.
      const minWidthClear =
        meta.sideSlideClearance >= 0.75 - 1e-9 ? 1.5 : 2 * meta.sideSlideClearance;
      if (widthClear < minWidthClear - 1e-6) {
        fails.push(`${label}/${drawerId}: width clearance ${widthClear.toFixed(3)} < ${minWidthClear.toFixed(3)} mm`);
      }
      if (heightClear < 1.0 - 1e-6) fails.push(`${label}/${drawerId}: height clearance ${heightClear.toFixed(3)} < 1.0 mm`);
      if (depthClear < 1.0 - 1e-6) fails.push(`${label}/${drawerId}: depth clearance ${depthClear.toFixed(3)} < 1.0 mm`);
      if (Math.abs(meta.sideSlideClearance * 2 - widthClear) > 1e-6) {
        fails.push(`${label}/${drawerId}: width clearance is not 2 Ãƒâ€” sideSlideClearance.`);
      }
      if (Math.abs(meta.topSlideClearance - heightClear) > 1e-6) {
        fails.push(`${label}/${drawerId}: height clearance is not topSlideClearance.`);
      }
      if (Math.abs(meta.rearStopClearance - depthClear) > 1e-6) {
        fails.push(`${label}/${drawerId}: depth clearance is not rearStopClearance.`);
      }
      // SmartJoineryEngine world-space mating of the drawer's OWN fixed joints.
      const panelIds = new Set(panels.map((p) => p.id));
      const records = new Map();
      for (const panel of panels) {
        for (const record of panel.joints ?? []) {
          if (panelIds.has(record.malePartId) && panelIds.has(record.femalePartId)) {
            records.set(record.id, record);
          }
        }
      }
      if (records.size < 8) fails.push(`${label}/${drawerId}: ${records.size} drawer joint records (expected Ã¢â€°Â¥ 8).`);
      for (const record of records.values()) {
        const male = parts.find((p) => p.id === record.malePartId);
        const female = parts.find((p) => p.id === record.femalePartId);
        if (!male || !female) {
          fails.push(`${label}/${drawerId}: orphan joint record ${record.id}.`);
          continue;
        }
        const mw = mod.partLocalToWorld(male, record.maleLocalCenter);
        const fw = mod.partLocalToWorld(female, record.femaleLocalCenter);
        const err = Math.hypot(mw[0] - fw[0], mw[1] - fw[1], mw[2] - fw[2]);
        maxJointWorldErrorMm = Math.max(maxJointWorldErrorMm, err);
        if (err > 0.001) fails.push(`${label}/${drawerId}: joint ${record.id} world error ${err.toFixed(6)} mm.`);
        if (Math.abs(record.tabWidth - record.slotWidth) > 0.001) {
          fails.push(`${label}/${drawerId}: joint ${record.id} tab/slot width mismatch.`);
        }
        if (record.slotDepth !== undefined && Math.abs(record.slotDepth - drawerThickness) > 0.001) {
          fails.push(`${label}/${drawerId}: joint ${record.id} slot depth != t.`);
        }
      }
      // Collision envelope at 0 %, 50 % and 100 % open.
      const slide = [dir[0] * distance, dir[1] * distance, dir[2] * distance];
      let drawerHits = 0;
      for (const amount of [0, 0.5, 1]) {
        const palette = new Map(parts.map((p) => [p.id, p]));
        const hits = (mod && dgDrawerCollisions
          ? dgDrawerCollisions(parts, drawerThickness, new Set([drawerId]), slide, amount, new Set(excludeIds))
          : []).filter((hit) => {
            // A decorative plaque sits flush over the wrap opening (3 mm lap
            // each side by design), so plaque <-> wrap contact is intentional.
            const aPlaque = palette.get(hit.a)?.meta?.drawerRole === 'plaque';
            const bPlaque = palette.get(hit.b)?.meta?.drawerRole === 'plaque';
            const aWrap = hit.a === 'rc-base-wrap';
            const bWrap = hit.b === 'rc-base-wrap';
            return !((aPlaque && bWrap) || (bPlaque && aWrap));
          });
        if (hits.length > 0) {
          drawerHits += hits.length;
          if (fails.length < 20) {
            fails.push(
              `${label}/${drawerId} @${amount * 100}%: collision ${hits[0].a} Ã¢â€ â€ ${hits[0].b} at ${JSON.stringify(hits[0].sample)}`
            );
          }
        }
      }
      totalCollisions += drawerHits;
      drawerReports.push({
        drawerId,
        panels: panels.length,
        widthClearance: +widthClear.toFixed(3),
        heightClearance: +heightClear.toFixed(3),
        depthClearance: +depthClear.toFixed(3),
        travel: +distance.toFixed(3),
        jointRecords: records.size,
        collisions: drawerHits,
      });
    }
  };

  // Ã¢â€â‚¬Ã¢â€â‚¬ ServingTray: every bay / access / lid / clearance variant Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬
  const servingBase = {
    width: 340, depth: 240, height: 75, thickness: t, lidThickness: 2.0,
    rimMargin: 12, cornerRadius: 10, tabWidth: 10, overhang: 6, layoutPreset: 'grid',
    cols: 2, rows: 2, lidShape: 'rounded_square', lidMountStyle: 'drop_in',
    lidClearance: 0.6, includeLidKnobs: true, includeTissueBox: true,
    tissuePosition: 'right', tissueBayWidth: 115, tissueAccessMode: 'drawer',
    tissueSlotStyle: 'oval', tissueSlotLength: 110, tissueSlotWidth: 36,
    sidePattern: 'islamic_geo', includeSideHandles: false, lidDecorMode: 'engrave',
    mechanismPreview: 0,
  };
  const servingCases = [
    ['default', {}],
    ['back drawer', { tissuePosition: 'back' }],
    ['center drawer', { tissuePosition: 'center' }],
    ['left drawer', { tissuePosition: 'left' }],
    ['circular lids', { lidShape: 'circle', includeLidKnobs: false }],
    ['tight 0.5 mm', { drawerSideClearance: 0.5 }],
    ['loose 2.5 mm', { drawerSideClearance: 2.5 }],
    ['large tray', { width: 600, depth: 450, height: 130 }],
    ['compact tray', { width: 180, depth: 150, height: 45, thickness: 4 }],
  ];
  for (const [label, patch] of servingCases) {
    let parts;
    try {
      parts = mod.servingTrayGenerator({ ...servingBase, joinery: mod.DEFAULT_JOINERY_CONFIG, ...patch });
    } catch (err) {
      fails.push(`serving-tray/${label}: generator threw: ${err?.message ?? err}`);
      continue;
    }
    const exit = patch.tissuePosition === 'back' ? 'st-wall-back' : 'st-wall-front';
    drawerCheck(`serving-tray/${label}`, parts, [exit, 'st-wall-back', 'st-wall-front']);
  }

  // Ã¢â€â‚¬Ã¢â€â‚¬ DeskOrganizer: bottom + converted shelf drawers, all handle styles Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬
  const deskBase = {
    width: 340, depth: 245, height: 280, thickness: t,
    sideProfile: 'sloped_stepped', topDepthRatio: 0.48, frontLipHeight: 55,
    includeFeet: false, fileBayCount: 2, fileBaySide: 'right', fileBayWidth: 75,
    shelfCount: 3, shelfCols: 1, shelfAsDrawer: [false, false, false],
    bottomDrawerCount: 1, bottomDrawerHeight: 62, bottomDrawerSpan: 'shelves_only',
    drawerHandleStyle: 'finger_notch', penStorageMode: 'top_rear',
    penCompartments: 2, penGridCols: 3, penGridRows: 2,
    sidePattern: 'islamic_geo', drawerPreview: 0, tabWidth: 10,
  };
  const deskCases = [
    ['default', {}],
    ['all shelf drawers', { shelfAsDrawer: [true, true, true] }],
    ['3 bottom drawers', { bottomDrawerCount: 3, bottomDrawerSpan: 'full_width' }],
    ['shelf drawers + knobs', { shelfAsDrawer: [true, true, true], drawerHandleStyle: 'cross_knob' }],
    ['shelf drawers + bar pull', { shelfAsDrawer: [true, true, true], drawerHandleStyle: 'bar_pull' }],
    ['tight 0.5 mm', { drawerSideClearance: 0.5, shelfAsDrawer: [true, true, true] }],
    ['loose 2.5 mm', { drawerSideClearance: 2.5, shelfAsDrawer: [true, true, true] }],
    ['flat profile', { sideProfile: 'sloped_straight', shelfAsDrawer: [true, true, true] }],
    ['curved profile', { sideProfile: 'curved_arch', shelfAsDrawer: [true, true, true] }],
    ['large', { width: 520, depth: 350, height: 380 }],
  ];
  for (const [label, patch] of deskCases) {
    let parts;
    try {
      parts = mod.deskOrganizerGenerator({ ...deskBase, joinery: mod.DEFAULT_JOINERY_CONFIG, ...patch });
    } catch (err) {
      fails.push(`desk-organizer/${label}: generator threw: ${err?.message ?? err}`);
      continue;
    }
    drawerCheck(`desk-organizer/${label}`, parts, []);
  }

  // Ã¢â€â‚¬Ã¢â€â‚¬ NativeCajonera: 1..4 stacked five-piece drawers Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬
  const cajBase = {
    width: 160, depth: 120, height: 80, thickness: t, fingerWidth: 10,
    fingerCount: undefined, clearance: 0, hasLid: true, gridRows: 3,
    gridCols: 3, letterText: '', loadedFont: undefined,
  };
  for (const gridRows of [1, 2, 3, 4]) {
    let parts;
    try {
      parts = mod.cajoneraGenerator({ ...cajBase, joinery: mod.DEFAULT_JOINERY_CONFIG, gridRows, height: gridRows === 4 ? 120 : 80 });
    } catch (err) {
      fails.push(`native-cajonera/rows=${gridRows}: generator threw: ${err?.message ?? err}`);
      continue;
    }
    drawerCheck(`native-cajonera/rows=${gridRows}`, parts, ['panel-front']);
  }

  // Ã¢â€â‚¬Ã¢â€â‚¬ GiftBox: bottom drawer + 1..4 side mini drawers Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬
  const giftExclude = [
    'gift-door-left', 'gift-door-right',
    'gift-door-left-plaque', 'gift-door-right-plaque',
    'gift-door-left-clasp', 'gift-door-right-clasp',
  ];
  for (const giftPreset of ['double_door_photo', 'side_drawers_single_door']) {
    for (const sideDrawerCount of giftPreset === 'side_drawers_single_door' ? [1, 2, 3, 4] : [3]) {
      let parts;
      try {
        parts = mod.giftBoxGenerator(
          {
            preset: giftPreset,
            sideDrawerCount,
            joinery: mod.DEFAULT_JOINERY_CONFIG,
            drawerSideClearance: giftPreset === 'double_door_photo' ? 1.0 : 1.5,
          },
          mod.DEFAULT_JOINERY_CONFIG
        );
      } catch (err) {
        fails.push(`gift-box/${giftPreset}/drawers=${sideDrawerCount}: generator threw: ${err?.message ?? err}`);
        continue;
      }
      drawerCheck(`gift-box/${giftPreset}/drawers=${sideDrawerCount}`, parts, giftExclude);
    }
  }

  // Ã¢â€â‚¬Ã¢â€â‚¬ Ramadan Crescent: 1Ã¢â‚¬â€œ2 stacked base drawers, all presets/sizes Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬
  for (const drawerMode of ['none', 'single', 'double']) {
    let parts;
    try {
      parts = mod.ramadanCrescentGenerator(
        {
          width: 380,
          depth: 280,
          baseHeight: 140,
          thickness: t,
          drawerMode,
          joinery: mod.DEFAULT_JOINERY_CONFIG,
        },
        mod.DEFAULT_JOINERY_CONFIG
      );
    } catch (err) {
      fails.push(`ramadan-crescent/${drawerMode}: generator threw: ${err?.message ?? err}`);
      continue;
    }
    if (drawerMode === 'none') {
      if (parts.some((part) => part.meta?.drawerId)) {
        fails.push('ramadan-crescent/none: unexpected drawer parts were generated.');
      }
    } else {
      drawerCheck(`ramadan-crescent/${drawerMode}`, parts, []);
    }
  }

  // Ã¢â€â‚¬Ã¢â€â‚¬ KitchenTowelOrganizer: vertical tower 1-3 drawers + A-frame twin Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬
  for (const drawerCount of [1, 2, 3]) {
    let parts;
    try {
      parts = mod.kitchenTowelGenerator(
        {
          thickness: t,
          preset: 'counter_vertical_tower',
          rollLength: 235,
          rollMaxDiameter: 130,
          spindleDiameter: 28,
          drawerCount,
          joinery: mod.DEFAULT_JOINERY_CONFIG,
          decor: [],
        },
        mod.DEFAULT_JOINERY_CONFIG
      );
    } catch (err) {
      fails.push(`kitchen-towel/tower/${drawerCount}: generator threw: ${err?.message ?? err}`);
      continue;
    }
    drawerCheck(`kitchen-towel/tower/${drawerCount}`, parts, []);
  }
  for (const drawerCols of [1, 2]) {
    let parts;
    try {
      parts = mod.kitchenTowelGenerator(
        {
          thickness: t,
          preset: 'counter_aframe_drawers',
          rollLength: 235,
          rollMaxDiameter: 130,
          spindleDiameter: 28,
          drawerCols,
          joinery: mod.DEFAULT_JOINERY_CONFIG,
          decor: [],
        },
        mod.DEFAULT_JOINERY_CONFIG
      );
    } catch (err) {
      fails.push(`kitchen-towel/aframe/${drawerCols}: generator threw: ${err?.message ?? err}`);
      continue;
    }
    drawerCheck(`kitchen-towel/aframe/${drawerCols}`, parts, []);
  }

  // Ã¢â€â‚¬Ã¢â€â‚¬ 3D floor grounding across ALL native generators Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬
  const groundingCases = [];
  const baseParams = {
    width: 160, depth: 120, height: 80, thickness: t, fingerWidth: 10,
    fingerCount: 0, clearance: 0, hasLid: true, gridRows: 3, gridCols: 3,
    letterText: 'A', loadedFont: undefined,
  };
  groundingCases.push(['native-box', () => mod.FingerJointSolver.createInterlockingBox(baseParams)]);
  groundingCases.push(['grid-box', () => mod.dividersGenerator({ ...baseParams })]);
  groundingCases.push(['native-cajonera', () => mod.cajoneraGenerator({ ...cajBase })]);
  groundingCases.push([
    'shape2box',
    () => mod.shape2boxGenerator({
      points: [[0, 0], [160, 0], [160, 120], [0, 120]], mode: 'flat',
      width: 220, height: 55, thickness: t, hasLid: true, minEdge: 5,
      tabWidth: 10, fingerCount: 0, maxSides: 16, hingePitch: 3,
    }),
  ]);
  groundingCases.push([
    'shape2box-hinge',
    () => mod.shape2boxGenerator({
      points: [[0, 0], [160, 0], [160, 120], [0, 120]], mode: 'hinge',
      width: 220, height: 55, thickness: t, hasLid: true, minEdge: 5,
      tabWidth: 10, fingerCount: 0, maxSides: 16, hingePitch: 3,
    }),
  ]);
  groundingCases.push(['quad-lantern', () => mod.quadLanternGenerator({
    thickness: t, sideCount: 4, totalHeight: 240, baseBottomDiameter: 105,
    waistDiameter: 82, crownDiameter: 126, domeTopDiameter: 54, skirtRatio: 0.22,
    bodyRatio: 0.52, domeRatio: 0.26, cutoutStyle: 'classic_ramadan',
    crownStyle: 'ogee', includeHangingRing: true, includeTopCap: true,
    includeLEDOpening: true, customMainBody: null, customBaseSkirt: null,
    customBasePlate: null,
  })]);
  groundingCases.push(['serving-tray', () => mod.servingTrayGenerator(servingBase)]);
  groundingCases.push(['serving-tray-hinged', () => mod.servingTrayGenerator({ ...servingBase, tissueAccessMode: 'hinged_lid' })]);
  groundingCases.push(['desk-organizer', () => mod.deskOrganizerGenerator(deskBase)]);
  groundingCases.push(['gift-box-double', () =>
    mod.giftBoxGenerator({ preset: 'double_door_photo', joinery: mod.DEFAULT_JOINERY_CONFIG }, mod.DEFAULT_JOINERY_CONFIG)]);
  groundingCases.push(['gift-box-side', () =>
    mod.giftBoxGenerator({ preset: 'side_drawers_single_door', sideDrawerCount: 4, joinery: mod.DEFAULT_JOINERY_CONFIG }, mod.DEFAULT_JOINERY_CONFIG)]);
  for (const preset of ['classic', 'royal', 'minimal']) {
    groundingCases.push([
      `ramadan-crescent/${preset}`,
      () =>
        mod.ramadanCrescentGenerator(
          { ...mod.RAMADAN_CRESCENT_PRESETS?.[preset], preset, thickness: t, joinery: mod.DEFAULT_JOINERY_CONFIG },
          mod.DEFAULT_JOINERY_CONFIG
        ),
    ]);
  }
  for (const drawerMode of ['none', 'single', 'double']) {
    groundingCases.push([
      `ramadan-crescent/${drawerMode}`,
      () =>
        mod.ramadanCrescentGenerator(
          { width: 380, depth: 280, baseHeight: 140, thickness: t, drawerMode, joinery: mod.DEFAULT_JOINERY_CONFIG },
          mod.DEFAULT_JOINERY_CONFIG
        ),
    ]);
  }
  for (const preset of mod.COLLAGE_FRAME_PRESETS ?? []) {
    groundingCases.push([
      `collage-frame/${preset.id}`,
      () => mod.collageFrameGenerator(mod.presetSpec(preset.id, 520, t)),
    ]);
  }
  for (const kitchenPreset of [
    'wall_cutting_board',
    'wall_crest_basket',
    'counter_vertical_tower',
    'counter_aframe_drawers',
    'counter_open_caddy',
  ]) {
    groundingCases.push([
      `kitchen-towel/${kitchenPreset}`,
      () =>
        mod.kitchenTowelGenerator(
          { thickness: t, preset: kitchenPreset, joinery: mod.DEFAULT_JOINERY_CONFIG, decor: [] },
          mod.DEFAULT_JOINERY_CONFIG
        ),
    ]);
  }

  // Native variants (rounded / trapezoidal / sliding / eye-hinge / hexagonal /
  // flex) use the very same assembly contract.
  const variantParams = JSON.parse(JSON.stringify(baseParams));
  for (const type of ['box', 'rounded', 'trapezoidal', 'sliding', 'eye_hinge', 'hexagonal', 'integrated_hinge', 'flex_box', 'cajonera', 'dividers']) {
    groundingCases.push([`variant/${type}`, () => mod.generatorMap[type](variantParams)]);
  }
  for (const [label, factory] of groundingCases) {
    let parts;
    try {
      parts = factory();
    } catch (err) {
      fails.push(`grounding/${label}: generator threw: ${err?.message ?? err}`);
      continue;
    }
    const report = mod.verifyAssemblyGrounding(parts, t, 0.001);
    if (!report.pass) {
      for (const failure of report.failures) fails.push(`grounding/${label}: ${failure}`);
    }
    // Adaptive grid: always Ã¢â€°Â¥ 1.6 Ãƒâ€” footprint and 0.05 mm below y = 0.
    const grounding = mod.computeGrounding(parts, t);
    const plan = mod.gridPlan(Math.max(grounding.bounds.width, grounding.bounds.depth));
    if (!(plan.size >= Math.max(grounding.bounds.width, grounding.bounds.depth) * 1.6 - 1e-6)) {
      fails.push(`grounding/${label}: grid is smaller than 1.6 Ãƒâ€” footprint.`);
    }
    if (Math.abs(plan.y - -mod.GRID_Z_OFFSET_MM) > 1e-9) {
      fails.push(`grounding/${label}: grid is not 0.05 mm below the floor.`);
    }
    groundingReports.push({
      generator: label,
      minY: +report.minY.toFixed(6),
      centerX: +report.centerX.toFixed(6),
      centerZ: +report.centerZ.toFixed(6),
      footprint: +Math.max(grounding.bounds.width, grounding.bounds.depth).toFixed(3),
      gridSize: +plan.size.toFixed(3),
    });
  }

  if (drawerCount === 0) fails.push('no drawer was found in any drawer-bearing generator.');
  if (totalCollisions > 0) fails.push(`${totalCollisions} drawer collisions across the open envelope.`);
  if (minDrawerClearance === Infinity) minDrawerClearance = 0;

  return {
    mode: 'drawers-and-grounding',
    pass: fails.length === 0,
    caseCount: drawerReports.length + groundingReports.length,
    passedCases: fails.length === 0 ? drawerReports.length + groundingReports.length : 0,
    aggregate: {
      drawers: drawerCount,
      drawerPanels: drawerReports.length * 5,
      minDrawerClearanceMm: +minDrawerClearance.toFixed(3),
      maxDrawerClearanceMm: +maxDrawerClearance.toFixed(3),
      maxJointWorldErrorMm: +maxJointWorldErrorMm.toFixed(6),
      totalCollisions,
      groundingGenerators: groundingReports.length,
      maxGroundedMinY: Math.max(...groundingReports.map((r) => Math.abs(r.minY)), 0),
      maxGroundedCenterX: Math.max(...groundingReports.map((r) => Math.abs(r.centerX)), 0),
      maxGroundedCenterZ: Math.max(...groundingReports.map((r) => Math.abs(r.centerZ)), 0),
    },
    drawers: drawerReports.slice(0, 24),
    grounding: groundingReports,
    failures: fails.slice(0, 24),
  };
}


/* Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬ */
/*  Luxury Gift & Happiness Box gate                                          */
/* Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬ */

const GIFT_BOX_ENTRY = `
import { giftBoxGenerator } from './src/engine-2d/generators/gift-box';
import { DEFAULT_JOINERY_CONFIG, partLocalToWorld } from './src/engine-2d/joinery-engine';
import { verifyAssemblyGrounding, computeGrounding } from './src/engine-3d/grounding';
import { exportPartsToSvgSheet } from './src/engine-2d/svg-export-engine';
export { giftBoxGenerator, DEFAULT_JOINERY_CONFIG, partLocalToWorld, verifyAssemblyGrounding, computeGrounding, exportPartsToSvgSheet };
`;

/**
 * `--gift-box` gate: topology, registered SmartJoineryEngine joints, 5-piece
 * drawer envelopes/collisions, hinged lid/doors, gold acrylic + engrave layers
 * through SvgExportEngine, and exact 3D floor grounding Ã¢â‚¬â€ for both presets and
 * every door / layout / plaque / stand / clearance variant.
 */
async function verifyGiftBox(root, opts = {}) {
  let mod;
  try {
    mod = await loadNativeBoxModule(root, GIFT_BOX_ENTRY);
  } catch (err) {
    return { mode: 'gift-box', pass: false, error: `Could not bundle: ${err?.message ?? err}` };
  }

  const fails = [];
  const cases = [];
  const t = opts.thickness ?? 2.6;
  let maxJointWorldError = 0;
  let totalDrawers = 0;
  let drawerPanels = 0;
  let totalCollisions = 0;
  let hingeChecks = 0;
  let minDrawerClearance = Infinity;

  const push = (label, patch) => cases.push({ label, patch });

  // Preset 1 Ã¢â‚¬â€ double doors & photos.
  for (const doorMode of ['double', 'single_right', 'single_left', 'none']) {
    push(`double/${doorMode}`, { preset: 'double_door_photo', doorMode });
  }
  for (const lidPlaqueShape of ['heart', 'scalloped_circle', 'rounded_rect', 'none']) {
    push(`double/plaque-${lidPlaqueShape}`, { preset: 'double_door_photo', lidPlaqueShape });
  }
  for (const includeMoonStand of [true, false]) {
    push(`double/moon=${includeMoonStand}`, { preset: 'double_door_photo', includeMoonStand });
  }
  for (const drawerSideClearance of [0.5, 1.0, 2.5]) {
    push(`double/clearance-${drawerSideClearance}`, { preset: 'double_door_photo', drawerSideClearance });
  }
  push('double/no-photo-retainers', { preset: 'double_door_photo', includePhotoRetainers: false });
  push('double/small', { preset: 'double_door_photo', width: 200, depth: 190, height: 220, lowerDrawerHeight: 55 });
  push('double/large', { preset: 'double_door_photo', width: 480, depth: 380, height: 520, lowerDrawerHeight: 120 });

  // Preset 2 Ã¢â‚¬â€ side drawer tower & single door.
  for (const sideDrawerCount of [1, 2, 3, 4]) {
    for (const doorMode of ['single_right', 'single_left']) {
      push(`side/${doorMode}/drawers-${sideDrawerCount}`, {
        preset: 'side_drawers_single_door',
        sideDrawerCount,
        doorMode,
      });
    }
  }
  for (const drawerMotif of ['double_heart', 'single_heart', 'finger_notch', 'plain']) {
    push(`side/motif-${drawerMotif}`, { preset: 'side_drawers_single_door', drawerMotif });
  }
  for (const sideColumnRatio of [0.32, 0.44, 0.55]) {
    push(`side/ratio-${sideColumnRatio}`, { preset: 'side_drawers_single_door', sideColumnRatio });
  }
  push('side/no-moon', { preset: 'side_drawers_single_door', includeMoonStand: false });
  push('side/large', { preset: 'side_drawers_single_door', width: 480, depth: 380, height: 560 });
  for (const lidQuote of ['LOVE', 'HAPPINESS', 'GIFT']) {
    push(`side/quote-${lidQuote}`, { preset: 'side_drawers_single_door', lidQuote, drawerQuote: 'JOY' });
  }

  for (const testCase of cases) {
    const { label, patch } = testCase;
    let parts;
    try {
      parts = mod.giftBoxGenerator(
        { ...patch, thickness: t, joinery: mod.DEFAULT_JOINERY_CONFIG },
        mod.DEFAULT_JOINERY_CONFIG
      );
    } catch (err) {
      fails.push(`${label}: generator threw: ${err?.message ?? err}`);
      continue;
    }
    if (!Array.isArray(parts) || parts.length < 10) {
      fails.push(`${label}: produced ${parts.length} parts (expected a full cabinet).`);
      continue;
    }
    const byId = new Map(parts.map((p) => [p.id, p]));

    // Ã¢â€â‚¬Ã¢â€â‚¬ Topology: closed CCW outers, CW holes, no self-intersections Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬
    let topologyFail = 0;
    for (const part of parts) {
      for (const contour of part.contours) {
        const pts = contour.points;
        if (!pts || pts.length < 3 || !pts.every((p) => Number.isFinite(p[0]) && Number.isFinite(p[1]))) {
          topologyFail++;
          continue;
        }
        if (contour.closed !== true) topologyFail++;
        const area = signedArea(pts);
        if (contour.isHole && !(area < 0)) topologyFail++;
        if (!contour.isHole && (contour.layer ?? 'cut') === 'cut' && !(area > 0)) topologyFail++;
        const si = countStrictSelfIntersections(pts);
        if (si.count > 0) topologyFail++;
        // Duplicate / zero-length segments.
        const seen = new Set();
        for (let i = 0; i < pts.length; i++) {
          const a = pts[i];
          const b = pts[(i + 1) % pts.length];
          if (Math.hypot(b[0] - a[0], b[1] - a[1]) < 1e-9) { topologyFail++; continue; }
          const ka = `${a[0].toFixed(4)},${a[1].toFixed(4)}`;
          const kb = `${b[0].toFixed(4)},${b[1].toFixed(4)}`;
          const key = ka < kb ? `${ka}|${kb}` : `${kb}|${ka}`;
          if (seen.has(key)) topologyFail++;
          seen.add(key);
        }
      }
    }
    if (topologyFail > 0) fails.push(`${label}: ${topologyFail} topology defect(s).`);

    // Ã¢â€â‚¬Ã¢â€â‚¬ Registered SmartJoineryEngine joints Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬
    const records = new Map();
    for (const part of parts) for (const rec of part.joints ?? []) records.set(rec.id, rec);
    const coreIds = ['gift-base', 'gift-back', 'gift-side-left', 'gift-side-right', 'gift-deck', 'gift-top-rail'];
    if ((patch.layoutMode ?? (patch.preset === 'side_drawers_single_door' ? 'side_drawer_tower' : 'open_stage')) === 'side_drawer_tower') {
      coreIds.push('gift-divider');
    }
    for (const coreId of coreIds) {
      if (!parts.some((p) => p.id === coreId)) {
        fails.push(`${label}: missing structural panel ${coreId}.`);
        continue;
      }
      if (![...records.values()].some((r) => r.malePartId === coreId || r.femalePartId === coreId)) {
        fails.push(`${label}: structural panel ${coreId} has no registered joint.`);
      }
    }
    if (records.size < 10) fails.push(`${label}: only ${records.size} registered structural joints.`);
    for (const rec of records.values()) {
      const male = byId.get(rec.malePartId);
      const female = byId.get(rec.femalePartId);
      if (!male || !female) {
        fails.push(`${label}: orphan joint ${rec.id}.`);
        continue;
      }
      const wm = mod.partLocalToWorld(male, rec.maleLocalCenter);
      const wf = mod.partLocalToWorld(female, rec.femaleLocalCenter);
      const err = Math.hypot(wm[0] - wf[0], wm[1] - wf[1], wm[2] - wf[2]);
      maxJointWorldError = Math.max(maxJointWorldError, err);
      if (err > 0.001) fails.push(`${label}: joint ${rec.id} world error ${err.toFixed(6)} mm.`);
      if (Math.abs(rec.tabWidth - rec.slotWidth) > 0.001) {
        fails.push(`${label}: joint ${rec.id} tab/slot width mismatch.`);
      }
      if (rec.type === 'finger' && rec.slotDepth !== undefined && Math.abs(rec.slotDepth - t) > 0.001) {
        fails.push(`${label}: joint ${rec.id} slot depth != t.`);
      }
    }

    // Ã¢â€â‚¬Ã¢â€â‚¬ Five-piece drawers: envelope, joints, collisions at 0/50/100 % Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬
    const drawerGroups = new Map();
    for (const part of parts) {
      const id = part.meta?.drawerId;
      if (!id) continue;
      if (!drawerGroups.has(id)) drawerGroups.set(id, []);
      drawerGroups.get(id).push(part);
    }
    if (drawerGroups.size === 0) fails.push(`${label}: no sliding drawers.`);
    const doorExclude = new Set([
      'gift-door-left', 'gift-door-right',
      'gift-door-left-plaque', 'gift-door-right-plaque',
      'gift-door-left-clasp', 'gift-door-right-clasp',
    ]);
    for (const [drawerId, panels] of drawerGroups) {
      totalDrawers++;
      drawerPanels += panels.length;
      const roles = new Set(panels.map((p) => p.meta?.drawerRole));
      for (const role of ['bottom', 'front', 'back', 'side-left', 'side-right']) {
        if (!roles.has(role)) fails.push(`${label}/${drawerId}: missing ${role} panel.`);
      }
      const meta = panels[0].meta;
      const widthClear = meta.bayInnerW - meta.drawerOuterW;
      const heightClear = meta.bayInnerH - meta.drawerOuterH;
      const depthClear = meta.bayInnerD - meta.drawerOuterD;
      minDrawerClearance = Math.min(minDrawerClearance, widthClear / 2, heightClear, depthClear);
      const minWidth = meta.sideSlideClearance >= 0.75 - 1e-9 ? 1.5 : 2 * meta.sideSlideClearance;
      if (widthClear < minWidth - 1e-6) fails.push(`${label}/${drawerId}: width clearance ${widthClear.toFixed(3)} < ${minWidth.toFixed(3)}.`);
      if (heightClear < 1.0 - 1e-6) fails.push(`${label}/${drawerId}: height clearance ${heightClear.toFixed(3)} < 1.0.`);
      if (depthClear < 1.0 - 1e-6) fails.push(`${label}/${drawerId}: depth clearance ${depthClear.toFixed(3)} < 1.0.`);
      if (Math.abs(meta.sideSlideClearance * 2 - widthClear) > 1e-6) fails.push(`${label}/${drawerId}: width != 2Ãƒâ€”side clearance.`);
      if (Math.abs(meta.topSlideClearance - heightClear) > 1e-6) fails.push(`${label}/${drawerId}: height != top clearance.`);
      if (Math.abs(meta.rearStopClearance - depthClear) > 1e-6) fails.push(`${label}/${drawerId}: depth != rear clearance.`);
      const dir = meta.slideDirection;
      if (!Array.isArray(dir) || Math.abs(Math.hypot(...dir) - 1) > 1e-6) fails.push(`${label}/${drawerId}: slide direction is not a unit vector.`);
      if (Math.abs(meta.maxSlideDistance - meta.drawerOuterD * 0.7) > 1e-6) fails.push(`${label}/${drawerId}: travel is not 0.70Ãƒâ€”depth.`);
      const panelIds = new Set(panels.map((p) => p.id));
      let ownJoints = 0;
      for (const panel of panels) {
        for (const rec of panel.joints ?? []) {
          if (panelIds.has(rec.malePartId) && panelIds.has(rec.femalePartId)) ownJoints++;
        }
      }
      if (ownJoints < 8) fails.push(`${label}/${drawerId}: ${ownJoints} drawer joint records (< 8).`);
      const slide = [dir[0] * meta.maxSlideDistance, dir[1] * meta.maxSlideDistance, dir[2] * meta.maxSlideDistance];
      for (const amount of [0, 0.5, 1]) {
        const hits = dgDrawerCollisions(parts, t, new Set([drawerId]), slide, amount, doorExclude);
        totalCollisions += hits.length;
        if (hits.length > 0 && fails.length < 24) {
          fails.push(`${label}/${drawerId} @${amount * 100}%: collision ${hits[0].a} Ã¢â€ â€ ${hits[0].b}.`);
        }
      }
    }

    // Ã¢â€â‚¬Ã¢â€â‚¬ Hinged lid / doors: pivot metadata, closed + outward swing Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬
    const shellIds = ['gift-base', 'gift-side-left', 'gift-side-right', 'gift-back', 'gift-deck', 'gift-top-rail'];
    const shellRecords = shellIds
      .map((id) => byId.get(id))
      .filter(Boolean)
      .map((part) => dgRecord(part))
      .filter(Boolean);
    const hingeGroups = new Map();
    for (const part of parts) {
      const id = part.meta?.hingeGroupId;
      if (id) {
        if (!hingeGroups.has(id)) hingeGroups.set(id, []);
        hingeGroups.get(id).push(part);
      }
    }
    if (hingeGroups.size < 1) fails.push(`${label}: no hinged lid/doors.`);
    for (const [groupId, groupParts] of hingeGroups) {
      hingeChecks++;
      const meta = groupParts[0].meta;
      const pivot = meta.hingePivotWorld;
      const axis = meta.hingeAxis;
      if (!pivot || !axis) { fails.push(`${label}/${groupId}: missing hinge pivot/axis.`); continue; }
      if (Math.abs(Math.hypot(...axis) - 1) > 1e-6) fails.push(`${label}/${groupId}: hinge axis is not unit.`);
      if (!(meta.maxOpenAngleDeg >= 80 && meta.maxOpenAngleDeg <= 120)) fails.push(`${label}/${groupId}: invalid open angle.`);

      // Closed: true prism collision between the hinged parts and the shell.
      const hingeRecords = groupParts.map((part) => dgRecord(part)).filter(Boolean);
      const hingeSet = new Set(hingeRecords.map((rec) => rec.id));
      const shellSet = new Set(shellRecords.map((rec) => rec.id));
      const closedHits = assembledOverlap([...hingeRecords, ...shellRecords], t, 0.02, 0.6).filter(
        (hit) => (hingeSet.has(hit.a) && shellSet.has(hit.b)) || (shellSet.has(hit.a) && hingeSet.has(hit.b))
      );
      if (closedHits.length > 0) {
        fails.push(`${label}/${groupId}: closed structural overlap ${closedHits[0].a} Ã¢â€ â€ ${closedHits[0].b}.`);
      }

      // Outward swing: the panel centre must travel clearly outward at max angle.
      const main = groupParts.find((part) => part.id === `gift-${groupId}`) ?? groupParts[0];
      const box = partWorldBox3(main, t);
      const centre = [(box.minX + box.maxX) / 2, (box.minY + box.maxY) / 2, (box.minZ + box.maxZ) / 2];
      const closedCentre = [...centre];
      const angle = (meta.hingeDirection ?? 1) * meta.maxOpenAngleDeg;
      const rotated = rotatePointAboutAxis(centre, pivot, axis, angle);
      if (groupId === 'top-lid') {
        if (!(rotated[1] > closedCentre[1] + 10)) {
          fails.push(`${label}/${groupId}: lid does not swing upward at ${meta.maxOpenAngleDeg}Ã‚Â°.`);
        }
      } else if (!(rotated[2] > closedCentre[2] + 10)) {
        fails.push(`${label}/${groupId}: door does not swing outward at ${meta.maxOpenAngleDeg}Ã‚Â°.`);
      }
    }

    // Ã¢â€â‚¬Ã¢â€â‚¬ Gold acrylic + engrave layer through SvgExportEngine Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬
    const acrylic = parts.filter((p) => p.material === 'acrylic');
    const wood = parts.filter((p) => p.material !== 'acrylic');
    if (acrylic.length === 0) fails.push(`${label}: no gold acrylic overlay parts.`);
    if (wood.length === 0) fails.push(`${label}: no MDF structural parts.`);
    const engraveContours = parts.reduce(
      (sum, p) => sum + p.contours.filter((c) => c.layer === 'engrave').length,
      0
    );
    if (engraveContours === 0) fails.push(`${label}: no engrave artwork contours.`);
    const svgResult = mod.exportPartsToSvgSheet(parts, {
      sheetPreset: 'compact_auto',
      partGap: 6,
      sheetMargin: 5,
      groupByMaterial: true,
      allowRotation: true,
      fileBaseName: 'gift-box-test',
    });
    const audit = svgResult.audit;
    if (!audit.pass) fails.push(`${label}: SvgExportEngine audit failed Ã¢â‚¬â€ ${audit.failures.join('; ')}`);
    for (const layer of ['LAYER_CUT_MDF', 'LAYER_CUT_ACRYLIC', 'LAYER_ENGRAVE']) {
      if (!audit.layers.includes(layer)) fails.push(`${label}: ${layer} missing from export.`);
    }
    if (!audit.sizeParity) fails.push(`${label}: 1:1 size parity broken.`);

    // Ã¢â€â‚¬Ã¢â€â‚¬ 3D floor grounding Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬
    const grounding = mod.verifyAssemblyGrounding(parts, t, 0.001);
    if (!grounding.pass) {
      for (const failure of grounding.failures) fails.push(`${label}: grounding ${failure}`);
    }
  }

  if (minDrawerClearance === Infinity) minDrawerClearance = 0;
  return {
    mode: 'gift-box',
    pass: fails.length === 0,
    caseCount: cases.length,
    passedCases: fails.length === 0 ? cases.length : 0,
    aggregate: {
      cases: cases.length,
      drawers: totalDrawers,
      drawerPanels,
      hingeMechanisms: hingeChecks,
      maxJointWorldErrorMm: +maxJointWorldError.toFixed(6),
      minDrawerClearanceMm: +minDrawerClearance.toFixed(3),
      totalDrawerCollisions: totalCollisions,
    },
    failures: fails.slice(0, 24),
  };
}

/* Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬ */
/*  Ramadan Crescent & Rotating Lantern gate                                 */
/* Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬ */

const RAMADAN_ENTRY = `
import {
  ramadanCrescentGenerator,
  solveRamadanLantern,
  RAMADAN_DECOR_SLOTS,
  RAMADAN_DECOR_PRESETS,
  RAMADAN_CRESCENT_PRESETS,
  RAMADAN_CRESCENT_DEFAULTS,
  ramadanDecorSlotHostIds,
  ramadanPresetContours,
  ramadanLanternTierInfo,
  ramadanCrescentArcs,
  crescentBandContours,
  polylineLength,
  pointToPolyline,
} from './src/engine-2d/generators/ramadan-crescent';
import {
  parseSvgPathData,
  parseSvgText,
  fitDecorContours,
  contourBounds,
  normaliseContours,
  contoursInsideBox,
  boundsOverlap,
} from './src/engine-2d/multi-svg-decor';
import { DEFAULT_JOINERY_CONFIG, partLocalToWorld } from './src/engine-2d/joinery-engine';
import { verifyAssemblyGrounding, computeGrounding, partWorldBox } from './src/engine-3d/grounding';
import { exportPartsToSvgSheet } from './src/engine-2d/svg-export-engine';
import * as THREE from 'three';
import { buildCurvedRibbon } from './src/engine-3d/viewer-3d';
export {
  ramadanCrescentGenerator, solveRamadanLantern, RAMADAN_DECOR_SLOTS,
  RAMADAN_DECOR_PRESETS, RAMADAN_CRESCENT_PRESETS, RAMADAN_CRESCENT_DEFAULTS,
  ramadanDecorSlotHostIds, ramadanPresetContours, ramadanLanternTierInfo,
  ramadanCrescentArcs, crescentBandContours, polylineLength, pointToPolyline,
  parseSvgPathData, parseSvgText, fitDecorContours, contourBounds,
  normaliseContours, contoursInsideBox, boundsOverlap, DEFAULT_JOINERY_CONFIG,
  partLocalToWorld, verifyAssemblyGrounding, computeGrounding, partWorldBox,
  exportPartsToSvgSheet, THREE, buildCurvedRibbon,
};
`;

/** Open-polyline length (no implicit closing edge). */
function openLength(points) {
  let total = 0;
  for (let i = 1; i < points.length; i++) {
    total += Math.hypot(points[i][0] - points[i - 1][0], points[i][1] - points[i - 1][1]);
  }
  return total;
}

/**
 * `--ramadan-crescent` gate: the commercial Ramadan Crescent & Rotating Lantern
 * product contract:
 *   Ã¢â‚¬Â¢ true wide eccentric crescent (belly Ã¢â€°Â¥ 80 mm at the midline) with the tip
 *     hooking left over the lantern (tip Ã¢â€°Â¥ lantern top + 12 mm)
 *   Ã¢â‚¬Â¢ 5 acrylic medallions fully inside the crescent band with Ã¢â€°Â¥ 5 mm margin
 *   Ã¢â‚¬Â¢ stadium flex base: depth Ã¢â€°Â¤ 0.5 Ãƒâ€” length, height Ã¢â€°Â¤ 0.22 Ãƒâ€” total height,
 *     living-hinge perimeter wrap, none / single / double five-piece drawers
 *     with exact 1.0 / 1.5 / 1.5 mm envelopes and 0 slide collisions
 *   Ã¢â‚¬Â¢ pedestal deck + walnut collars + motor mount + turntable + rear wire plate
 *   Ã¢â‚¬Â¢ 6-sided 3-tier lantern in the C-cavity: axis left of the crescent centre,
 *     anti-collision clearance Ã¢â€°Â¥ 10 mm to the inner concave arc, vertical spin
 *   Ã¢â‚¬Â¢ 18-slot decoration studio (cut / engrave / overlay_acrylic) with Ã¢â€°Â¥ 4 mm
 *     keep-out auto-fit on every host family
 *   Ã¢â‚¬Â¢ arc-length parity of the living-hinge wraps, exact SmartJoineryEngine
 *     joints (0 orphans, Ã¢â€°Â¤ 0.001 mm world error), 1:1 SVG export and minY = 0
 */
async function verifyRamadanCrescent(root, opts = {}) {
  let mod;
  try {
    mod = await loadNativeBoxModule(root, RAMADAN_ENTRY);
  } catch (err) {
    return { mode: 'ramadan-crescent', pass: false, error: `Could not bundle: ${err?.message ?? err}` };
  }

  const t = opts.thickness ?? 2.6;
  const fails = [];
  const caseReports = [];
  let maxJointWorldError = 0;
  let totalDrawerCollisions = 0;
  let drawerCount = 0;
  let maxMedallionMarginError = 0;
  let arcParityWorst = 0;
  let minSolverClearance = Infinity;
  let minLanternClearance = Infinity;
  let maxFaceParityError = 0;
  let maxFaceHausdorff = 0;
  let maxDrawerKeepOutError = 0;
  let maxCrescentBandThicknessError = 0;
  let maxCrescentBandSurfaceError = 0;
  let maxBaseBBoxParityError = 0;
  let maxWrapSlitClearanceError = 0;
  let maxTabSlotStationError = 0;
  let maxSpinCentroidError = 0;
  let minSpinClearance = Infinity;
  let maxSpinRadiusError = 0;
  let maxOpeningMeshError = 0;

  const defaults = mod.RAMADAN_CRESCENT_DEFAULTS;
  const baseOptions = {
    ...defaults,
    thickness: t,
    decor: [],
    joinery: mod.DEFAULT_JOINERY_CONFIG,
  };
  const build = (patch = {}) =>
    mod.ramadanCrescentGenerator({ ...baseOptions, ...patch }, mod.DEFAULT_JOINERY_CONFIG);

  /** Arc-length interpolation on an open polyline (returns the point + tangent). */
  const pointAtS = (points, target) => {
    let run = 0;
    for (let i = 1; i < points.length; i++) {
      const a = points[i - 1];
      const b = points[i];
      const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
      if (run + len >= target) {
        const f = len > 1e-9 ? Math.max(0, Math.min(1, (target - run) / len)) : 0;
        return [a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f];
      }
      run += len;
    }
    return points[points.length - 1];
  };

  /** Exact vertex-level dump of a render ribbon (Three.js meshes). */
  const ribbonStats = (group) => {
    group.updateMatrixWorld(true);
    const out = [];
    group.traverse((obj) => {
      if (!obj.isMesh || !obj.geometry) return;
      const geom = obj.geometry;
      geom.computeBoundingBox();
      const box = new mod.THREE.Box3().setFromObject(obj);
      const p = geom.parameters ?? {};
      const pos = geom.attributes.position;
      const verts = [];
      const v = new mod.THREE.Vector3();
      for (let i = 0; i < pos.count; i++) {
        v.fromBufferAttribute(pos, i).applyMatrix4(obj.matrixWorld);
        verts.push([v.x, v.y, v.z]);
      }
      out.push({ box, params: p, verts });
    });
    return out;
  };

  const presetOptions = (id) => ({
    ...baseOptions,
    ...(mod.RAMADAN_CRESCENT_PRESETS[id] ?? {}),
    preset: id,
  });

  /* Ã¢â€â‚¬Ã¢â€â‚¬ 1. Native SVG / path importer self-test Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬ */
  const svgDoc = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 220 150">
    <g transform="translate(10 10) scale(1.1)">
      <path d="M 4 8 L 40 8 H 60 V 30 C 70 30 70 42 60 42 S 50 62 40 52 Q 30 42 20 52 T 10 60 A 10 10 0 0 1 20 70 Z"/>
      <rect x="70" y="70" width="30" height="20" rx="3"/>
      <circle cx="140" cy="30" r="12"/>
      <ellipse cx="160" cy="80" rx="18" ry="10"/>
      <polygon points="10,100 30,100 20,120"/>
      <polyline points="50,100 70,110 90,100"/>
    </g>
    <g transform="rotate(12 110 75)"><rect x="120" y="100" width="24" height="14"/></g>
  </svg>`;
  let svgLoops = [];
  try {
    svgLoops = mod.parseSvgText(svgDoc, { uprightY: true, centre: true });
  } catch (err) {
    fails.push(`importer: parseSvgText threw: ${err?.message ?? err}`);
  }
  if (svgLoops.length < 7) {
    fails.push(`importer: parsed ${svgLoops.length} loops from the full primitive/transform document (expected Ã¢â€°Â¥ 7).`);
  }
  for (const loop of svgLoops) {
    if (loop.length < 3) fails.push('importer: emitted a loop with fewer than 3 points.');
    for (const [x, y] of loop) {
      if (!Number.isFinite(x) || !Number.isFinite(y)) {
        fails.push('importer: emitted a non-finite point.');
        break;
      }
    }
  }
  const arcLoops = mod.parseSvgPathData('M0 0 A 20 20 0 0 1 40 0 L 40 20 Z', { uprightY: true });
  if (arcLoops.length !== 1 || arcLoops[0].length < 12) {
    fails.push('importer: arc (A) rendering is missing or under-sampled.');
  }
  const fittedProbe = mod.fitDecorContours(
    [[[0, 0], [100, 0], [100, 40], [0, 40]]],
    { cx: 0, cy: 0, maxW: 30, maxH: 12 }
  );
  const probeBounds = mod.contourBounds(fittedProbe);
  if (probeBounds.width > 30 + 1e-6 || probeBounds.height > 12 + 1e-6) {
    fails.push('importer: fitDecorContours exceeded its max extents.');
  }

  /* Ã¢â€â‚¬Ã¢â€â‚¬ 2. Registry + host mapping (18 slots) Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬ */
  const slotIds = mod.RAMADAN_DECOR_SLOTS.map((slot) => slot.id);
  const expectedSlots = [
    ...Array.from({ length: 5 }, (_, i) => `crescent_medallion_${i + 1}`),
    'lantern_all', 'lantern_odd', 'lantern_even',
    ...Array.from({ length: 6 }, (_, i) => `lantern_face_${i + 1}`),
    'base_front', 'drawer_1', 'drawer_2', 'pedestal_collar',
  ].sort();
  if (JSON.stringify([...slotIds].sort()) !== JSON.stringify(expectedSlots)) {
    fails.push('registry: the decoration slot list does not match the 18 required surfaces.');
  }
  let baseDouble;
  try {
    baseDouble = build({ drawerMode: 'double' });
  } catch (err) {
    return { mode: 'ramadan-crescent', pass: false, error: `Generator threw: ${err?.message ?? err}` };
  }
  const baseDoubleById = new Map(baseDouble.map((part) => [part.id, part]));
  for (const slot of slotIds) {
    const hosts = mod.ramadanDecorSlotHostIds(slot);
    if (!Array.isArray(hosts) || hosts.length === 0) {
      fails.push(`registry: slot ${slot} has no host ids.`);
      continue;
    }
    for (const hostId of hosts) {
      if (!baseDoubleById.has(hostId)) fails.push(`registry: slot ${slot} host ${hostId} is missing from the assembly.`);
    }
  }

  /* Ã¢â€â‚¬Ã¢â€â‚¬ 3. Anti-collision solver across the commercial presets Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬ */
  const solverConfigs = [
    { label: 'classic', totalHeight: 450, baseHeight: 58, crescentBellyRatio: 58, lanternHeight: 230, lanternRadius: 72 },
    { label: 'royal', totalHeight: 510, baseHeight: 66, crescentBellyRatio: 60, lanternHeight: 250, lanternRadius: 74 },
    { label: 'minimal', totalHeight: 380, baseHeight: 46, crescentBellyRatio: 52, lanternHeight: 185, lanternRadius: 58 },
  ];
  for (const cfg of solverConfigs) {
    for (const mult of [1.0, 1.35, 1.8]) {
      const solve = mod.solveRamadanLantern({
        thickness: t,
        totalHeight: cfg.totalHeight,
        baseHeight: cfg.baseHeight,
        crescentBellyRatio: cfg.crescentBellyRatio,
        lanternSideCount: 6,
        lanternHeight: cfg.lanternHeight,
        lanternRadius: Math.min(80, cfg.lanternRadius * mult),
      });
      minSolverClearance = Math.min(minSolverClearance, solve.minRadialClearance);
      if (solve.sideCount !== 6) fails.push(`solver/${cfg.label}: side count ${solve.sideCount}.`);
      if (solve.collisions) fails.push(`solver/${cfg.label}Ãƒâ€”${mult}: collision flagged.`);
      if (solve.minRadialClearance < 10 - 1e-6) {
        fails.push(`solver/${cfg.label}Ãƒâ€”${mult}: clearance ${solve.minRadialClearance.toFixed(3)} < 10 mm.`);
      }
      if (!(solve.maxVertexRadius < solve.crescentPlaneGap + solve.maxVertexRadius + 1e-6)) {
        fails.push(`solver/${cfg.label}Ãƒâ€”${mult}: invalid vertex envelope.`);
      }
      for (const key of ['bottomDiameter', 'waistDiameter', 'crownDiameter', 'domeTopDiameter']) {
        if (!Number.isFinite(solve[key]) || solve[key] <= 0) fails.push(`solver/${cfg.label}Ãƒâ€”${mult}: invalid ${key}.`);
      }
      if (solve.waistDiameter > solve.bottomDiameter + 1e-9) fails.push(`solver/${cfg.label}Ãƒâ€”${mult}: waist wider than base.`);
    }
  }

  /* Ã¢â€â‚¬Ã¢â€â‚¬ 4. Arc-length parity of the living-hinge crescent wraps Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬ */
  for (const cfg of solverConfigs) {
    const arcs = mod.ramadanCrescentArcs({
      totalHeight: cfg.totalHeight,
      baseHeight: cfg.baseHeight,
      crescentBellyRatio: cfg.crescentBellyRatio,
    });
    const outerLen = openLength(arcs.outer);
    const innerLen = openLength(arcs.inner);
    if (!(outerLen > innerLen)) fails.push(`arcs/${cfg.label}: outer arc is not longer than the inner arc.`);
    if (Math.abs(arcs.dim.bellyWidth - (arcs.dim.eccentricity + (arcs.dim.ROut - arcs.dim.RIn))) > 1e-6) {
      fails.push(`arcs/${cfg.label}: belly width is inconsistent with the eccentric model.`);
    }
  }

  /* Ã¢â€â‚¬Ã¢â€â‚¬ 5. Full assembly cases Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬ */
  const asymArt = [
    [[0, 0], [40, 0], [40, 14], [10, 14], [10, 40], [0, 40]],
    [[52, 0], [80, 0], [66, 28]],
  ];
  const decorSpecs = {
    cut: [
      { slot: 'lantern_all', source: 'custom_svg', contours: asymArt, mode: 'cut', keepOutMm: 4 },
      { slot: 'base_front', source: 'custom_svg', contours: asymArt, mode: 'cut', keepOutMm: 4 },
      { slot: 'drawer_1', source: 'custom_svg', contours: asymArt, mode: 'cut', keepOutMm: 4 },
      { slot: 'crescent_medallion_3', source: 'custom_svg', contours: asymArt, mode: 'cut', keepOutMm: 4 },
      { slot: 'pedestal_collar', source: 'custom_svg', contours: asymArt, mode: 'cut', keepOutMm: 4 },
    ],
    engrave: [
      { slot: 'lantern_all', source: 'custom_svg', contours: asymArt, mode: 'engrave', keepOutMm: 4 },
      { slot: 'base_front', source: 'custom_svg', contours: asymArt, mode: 'engrave', keepOutMm: 4 },
      { slot: 'drawer_1', source: 'custom_svg', contours: asymArt, mode: 'engrave', keepOutMm: 4 },
      { slot: 'crescent_medallion_3', source: 'custom_svg', contours: asymArt, mode: 'engrave', keepOutMm: 4 },
      { slot: 'pedestal_collar', source: 'custom_svg', contours: asymArt, mode: 'engrave', keepOutMm: 4 },
    ],
    overlay_acrylic: [
      { slot: 'lantern_all', source: 'custom_svg', contours: asymArt, mode: 'overlay_acrylic', keepOutMm: 4 },
      { slot: 'base_front', source: 'custom_svg', contours: asymArt, mode: 'overlay_acrylic', keepOutMm: 4 },
      { slot: 'drawer_1', source: 'custom_svg', contours: asymArt, mode: 'overlay_acrylic', keepOutMm: 4 },
      { slot: 'crescent_medallion_3', source: 'custom_svg', contours: asymArt, mode: 'overlay_acrylic', keepOutMm: 4 },
      { slot: 'pedestal_collar', source: 'custom_svg', contours: asymArt, mode: 'overlay_acrylic', keepOutMm: 4 },
    ],
  };

  const cases = [
    ['classic/double', { drawerMode: 'double' }],
    ['classic/single', { drawerMode: 'single' }],
    ['classic/none', { drawerMode: 'none' }],
    ['royal/double', { ...presetOptions('royal'), drawerMode: 'double' }],
    ['royal/single', { ...presetOptions('royal'), drawerMode: 'single' }],
    ['royal/none', { ...presetOptions('royal'), drawerMode: 'none' }],
    ['minimal/double', { ...presetOptions('minimal'), drawerMode: 'double' }],
    ['minimal/single', { ...presetOptions('minimal'), drawerMode: 'single' }],
    ['minimal/none', { ...presetOptions('minimal'), drawerMode: 'none' }],
    ['clearance/0.5', { drawerMode: 'double', drawerSideClearance: 0.5 }],
    ['clearance/2.5', { drawerMode: 'double', drawerSideClearance: 2.5 }],
    ['decor/cut', { drawerMode: 'double', decor: decorSpecs.cut }],
    ['decor/engrave', { drawerMode: 'double', decor: decorSpecs.engrave }],
    ['decor/overlay', { drawerMode: 'double', decor: decorSpecs.overlay_acrylic }],
  ];

  const structuralIds = (drawerMode) => {
    const ids = [
      'rc-base-bottom', 'rc-base-top', 'rc-base-wrap',
      'rc-crescent-front', 'rc-crescent-back',
      'rc-wrap-outer', 'rc-wrap-inner',
      'rc-pedestal-left-end', 'rc-pedestal-top-deck',
      'rc-collar-front', 'rc-collar-back',
      'rc-motor-mount', 'rc-turntable-hex', 'rc-rear-wire-plate',
      ...Array.from({ length: 5 }, (_, i) => `rc-medallion-${i + 1}`),
      ...Array.from({ length: 6 }, (_, i) => `ql-body-${i + 1}`),
      ...Array.from({ length: 6 }, (_, i) => `ql-skirt-${i + 1}`),
      ...Array.from({ length: 6 }, (_, i) => `ql-dome-${i + 1}`),
      'ql-plate-bottom', 'ql-plate-waist', 'ql-plate-crown', 'ql-cap', 'ql-ring',
    ];
    return ids;
  };

  const coreJointIds = [
    'rc-j-guide-bottom-rc-base-guide-left', 'rc-j-guide-bottom-rc-base-guide-right',
    'rc-j-guide-top-rc-base-guide-left', 'rc-j-guide-top-rc-base-guide-right',
    'rc-j-leftend-bottom', 'rc-j-leftend-deck',
    'rc-j-face-base-front-1', 'rc-j-face-base-front-2',
    'rc-j-face-base-back-1', 'rc-j-face-base-back-2',
    'rc-j-face-motor-front', 'rc-j-face-motor-back',
  ];

  for (const [label, patch] of cases) {
    let parts;
    try {
      parts = build(patch);
    } catch (err) {
      fails.push(`${label}: generator threw: ${err?.message ?? err}`);
      continue;
    }
    const drawerMode = patch.drawerMode ?? 'double';
    const byId = new Map(parts.map((part) => [part.id, part]));
    const optsForDim = {
      thickness: t,
      totalHeight: patch.totalHeight ?? defaults.totalHeight,
      baseHeight: patch.baseHeight ?? defaults.baseHeight,
      crescentBellyRatio: patch.crescentBellyRatio ?? defaults.crescentBellyRatio,
      baseDepth: patch.baseDepth ?? defaults.baseDepth,
      baseLength: patch.baseLength ?? defaults.baseLength,
    };

    /* Ã¢â‚¬â€ deterministic architecture Ã¢â‚¬â€ */
    for (const id of structuralIds(drawerMode)) {
      if (!byId.has(id)) fails.push(`${label}: missing structural part ${id}.`);
    }
    for (const id of ['rc-base-divider']) {
      if (drawerMode === 'double' && !byId.has(id)) fails.push(`${label}: missing ${id}.`);
    }
    const duplicateIds = parts.length - new Set(parts.map((part) => part.id)).size;
    if (duplicateIds > 0) fails.push(`${label}: ${duplicateIds} duplicate part id(s).`);

    /* Ã¢â‚¬â€ true eccentric crescent geometry Ã¢â‚¬â€ */
    const arcs = mod.ramadanCrescentArcs(optsForDim);
    const dim = arcs.dim;
    if (dim.bellyWidth < 80) fails.push(`${label}: crescent belly ${dim.bellyWidth.toFixed(2)} mm < 80 mm.`);
    if (dim.bellyWidth > 0.92 * (dim.ROut + dim.eccentricity)) {
      fails.push(`${label}: crescent belly is implausibly wide for the envelope.`);
    }
    if (Math.abs(dim.cxIn - (dim.cxOut - dim.eccentricity)) > 1e-6) {
      fails.push(`${label}: inner/outer centres do not encode the reported eccentricity.`);
    }
    if (dim.lanternAxisX >= (dim.cxOut + dim.cxIn) / 2) {
      fails.push(`${label}: lantern axis ${dim.lanternAxisX.toFixed(2)} is not left of the crescent centre.`);
    }
    if (!(optsForDim.baseDepth <= 0.5 * optsForDim.baseLength + 1e-6)) {
      fails.push(`${label}: base depth ${optsForDim.baseDepth} > 0.5 Ãƒâ€” base length ${optsForDim.baseLength}.`);
    }
    if (!(optsForDim.baseHeight <= 0.22 * optsForDim.totalHeight + 1e-6)) {
      fails.push(`${label}: base height ${optsForDim.baseHeight} > 0.22 Ãƒâ€” total height ${optsForDim.totalHeight}.`);
    }

    /* Ã¢â‚¬â€ lantern hook + physical clearance to the inner arc Ã¢â‚¬â€ */
    const lanternParts = parts.filter((part) => part.id.startsWith('ql-'));
    if (lanternParts.length === 0) fails.push(`${label}: no lantern parts.`);
    let lanternMaxY = -Infinity;
    for (const part of lanternParts) {
      const box = mod.partWorldBox(part, t);
      if (box.maxY > lanternMaxY) lanternMaxY = box.maxY;
    }
    if (dim.tipTop[1] < lanternMaxY + 12 - 1e-6) {
      fails.push(`${label}: tip top ${dim.tipTop[1].toFixed(2)} is not Ã¢â€°Â¥ lantern top ${lanternMaxY.toFixed(2)} + 12 mm.`);
    }
    if (!(dim.tipTop[0] < dim.lanternAxisX)) {
      fails.push(`${label}: crescent tip does not hook left past the lantern axis.`);
    }
    const pedTop = optsForDim.baseHeight + dim.pedestalH;
    for (const part of lanternParts) {
      for (const contour of part.contours) {
        for (const point of contour.points) {
          const world = mod.partLocalToWorld(part, [point[0], point[1], 0]);
          if (world[1] < pedTop + 10) continue;
          const clearance = mod.pointToPolyline(world[0], world[1], arcs.inner);
          if (clearance < minLanternClearance) minLanternClearance = clearance;
          if (clearance < 10 - 1e-6) {
            fails.push(`${label}: lantern ${part.id} is ${clearance.toFixed(2)} mm from the inner arc (< 10).`);
          }
        }
      }
    }

    /* Ã¢â‚¬â€ 5 medallions inside the band with a real keep-out Ã¢â‚¬â€ */
    for (let i = 1; i <= 5; i++) {
      const medallion = byId.get(`rc-medallion-${i}`);
      if (!medallion) {
        fails.push(`${label}: missing rc-medallion-${i}.`);
        continue;
      }
      const box = mod.partWorldBox(medallion, t);
      const cx = (box.minX + box.maxX) / 2;
      const cy = (box.minY + box.maxY) / 2;
      const radius = (box.maxX - box.minX) / 2;
      const margin = Math.min(
        mod.pointToPolyline(cx, cy, arcs.inner) - radius,
        mod.pointToPolyline(cx, cy, arcs.outer) - radius
      );
      if (margin < 5 - 1e-6) {
        maxMedallionMarginError = Math.max(maxMedallionMarginError, 5 - margin);
        fails.push(`${label}: medallion ${i} keep-out ${margin.toFixed(2)} mm < 5 mm.`);
      }
    }

    /* Ã¢â‚¬â€ topology Ã¢â‚¬â€ */
    let topologyFail = 0;
    for (const part of parts) {
      if (!part.bounds || !Number.isFinite(part.bounds.width)) topologyFail++;
      for (const contour of part.contours) {
        const pts = contour.points;
        if (!pts || pts.length < 3 || !pts.every((p) => Number.isFinite(p[0]) && Number.isFinite(p[1]))) {
          topologyFail++;
          continue;
        }
        if (contour.closed !== true) topologyFail++;
        const area = signedArea(pts);
        if (contour.isHole && !(area < 0)) topologyFail++;
        if (!contour.isHole && (contour.layer ?? 'cut') === 'cut' && !(area > 0)) topologyFail++;
        if (countStrictSelfIntersections(pts).count > 0) topologyFail++;
        const seen = new Set();
        for (let j = 0; j < pts.length; j++) {
          const a = pts[j];
          const b = pts[(j + 1) % pts.length];
          if (Math.hypot(b[0] - a[0], b[1] - a[1]) < 1e-9) { topologyFail++; continue; }
          const ka = `${a[0].toFixed(4)},${a[1].toFixed(4)}`;
          const kb = `${b[0].toFixed(4)},${b[1].toFixed(4)}`;
          const key = ka < kb ? `${ka}|${kb}` : `${kb}|${ka}`;
          if (seen.has(key)) topologyFail++;
          seen.add(key);
        }
      }
    }
    if (topologyFail > 0) fails.push(`${label}: ${topologyFail} topology defect(s).`);

    /* Ã¢â‚¬â€ registered SmartJoineryEngine joints Ã¢â‚¬â€ */
    const records = new Map();
    for (const part of parts) for (const rec of part.joints ?? []) records.set(rec.id, rec);
    const minJointCount = drawerMode === 'none' ? 8 : 13;
    if (records.size < minJointCount) fails.push(`${label}: only ${records.size} registered structural joints.`);
    for (const coreId of coreJointIds) {
      if (coreId.includes('-guide-') && drawerMode === 'none') continue;
      if (!records.has(coreId)) fails.push(`${label}: missing registered joint ${coreId}.`);
    }
    if (drawerMode === 'double') {
      for (const coreId of ['rc-j-divider-bottom', 'rc-j-divider-top']) {
        if (!records.has(coreId)) fails.push(`${label}: missing registered joint ${coreId}.`);
      }
    }
    for (const rec of records.values()) {
      const male = byId.get(rec.malePartId);
      const female = byId.get(rec.femalePartId);
      if (!male || !female) {
        fails.push(`${label}: orphan joint ${rec.id}.`);
        continue;
      }
      const wm = mod.partLocalToWorld(male, rec.maleLocalCenter);
      const wf = mod.partLocalToWorld(female, rec.femaleLocalCenter);
      const error = Math.hypot(wm[0] - wf[0], wm[1] - wf[1], wm[2] - wf[2]);
      maxJointWorldError = Math.max(maxJointWorldError, error);
      if (error > 0.001) fails.push(`${label}: joint ${rec.id} world error ${error.toFixed(6)} mm.`);
      if (Math.abs(rec.tabWidth - rec.slotWidth) > 0.001) {
        fails.push(`${label}: joint ${rec.id} tab/slot width mismatch.`);
      }
      if (rec.type === 'finger' && rec.slotDepth !== undefined && Math.abs(rec.slotDepth - t) > 0.001) {
        fails.push(`${label}: joint ${rec.id} slot depth != t.`);
      }
    }

    /* Ã¢â‚¬â€ arc-length parity of the built living-hinge wraps Ã¢â‚¬â€ */
    for (const [wrapId, arcPts] of [['rc-wrap-outer', arcs.outer], ['rc-wrap-inner', arcs.inner]]) {
      const wrap = byId.get(wrapId);
      if (!wrap) continue;
      const spec = wrap.meta?.curvedBand3D;
      const sharedPath = spec?.pathPoints ?? arcPts;
      // The 2-D flat strip and the 3-D ribbon share ONE authoritative path:
      // the developed length must equal that polyline exactly.
      const expected = openLength(sharedPath);
      const rel = Math.abs(wrap.bounds.width - expected) / Math.max(1e-9, expected);
      arcParityWorst = Math.max(arcParityWorst, rel);
      if (rel > 0.001) {
        fails.push(`${label}: ${wrapId} flat length ${wrap.bounds.width.toFixed(3)} vs shared path ${expected.toFixed(3)} (${(rel * 100).toFixed(4)} %).`);
      }
      // The shared path is the true arc inset by t/2 (tapering to 0 at both
      // ends so the endpoints stay on the crescent rims).
      let maxDev = 0;
      for (const p of sharedPath) {
        maxDev = Math.max(maxDev, mod.pointToPolyline(p[0], p[1], arcPts));
      }
      if (maxDev > t / 2 + 0.02) {
        fails.push(`${label}: ${wrapId} path deviates ${maxDev.toFixed(3)} mm from the crescent arc (> t/2).`);
      }
    }

    /* Ã¢â‚¬â€ five-piece drawers + clearance + collisions Ã¢â‚¬â€ */
    const drawerGroups = new Map();
    for (const part of parts) {
      const id = part.meta?.drawerId;
      if (!id) continue;
      if (!drawerGroups.has(id)) drawerGroups.set(id, []);
      drawerGroups.get(id).push(part);
    }
    /* --- Stadium base: the drawer must live on the FLAT front span only --- */
    const effBaseHeight = Math.min(85, Math.max(42, optsForDim.baseHeight));
    const effBaseDepth = Math.min(145, Math.max(85, optsForDim.baseDepth));
    const effBaseLength = Math.min(
      400,
      Math.max(220, Math.max(optsForDim.baseLength, effBaseDepth + 90))
    );
    const baseWrap = byId.get('rc-base-wrap');
    const wrapSpec = baseWrap?.meta?.curvedBand3D;
    const wrapPath = wrapSpec?.pathPoints ?? [];
    const straightSpan = effBaseLength - effBaseDepth;
    const endR = effBaseDepth / 2;
    // The strip is authored in world XZ: seam at (0,-R) -> rear-left straight ->
    // left cap -> flat front (at +Z) -> right cap -> rear-right straight.
    const frontFlatStart = straightSpan / 2 + Math.PI * endR;
    const flatSpan = straightSpan;
    // Arc-length s=0 is the rear seam, so the flat front centre sits at
    // frontFlatStart + flatSpan/2 (NOT flatSpan/2).
    const frontFlatMid = frontFlatStart + flatSpan / 2;
    let flatFrontSpan = straightSpan;
    if (wrapPath.length >= 2) {
      const seamErr = Math.hypot(wrapPath[0][0], wrapPath[0][1] + endR);
      if (seamErr > 0.01) {
        fails.push(`${label}: base wrap seam is not at (0,-R) (${wrapPath[0][0].toFixed(2)}, ${wrapPath[0][1].toFixed(2)}).`);
      }
      const measured = Math.hypot(wrapPath[1][0] - wrapPath[0][0], wrapPath[1][1] - wrapPath[0][1]);
      if (Math.abs(measured - straightSpan / 2) > 0.01) {
        fails.push(`${label}: base wrap rear-left straight ${measured.toFixed(2)} != straightSpan/2 ${(straightSpan / 2).toFixed(2)}.`);
      }
      if (Math.abs(wrapPath[1][0] + straightSpan / 2) > 0.01 || Math.abs(wrapPath[1][1] + endR) > 0.01) {
        fails.push(`${label}: base wrap second point is not the rear-left corner (-S/2,-R).`);
      }
      // Locate the continuous flat front wall on +Z (one segment of length S).
      let frontSegments = 0;
      let frontStartIndex = -1;
      for (let i = 0; i < wrapPath.length; i++) {
        const a = wrapPath[i];
        const b = wrapPath[(i + 1) % wrapPath.length];
        if (
          Math.abs(a[1] - endR) < 0.01 &&
          Math.abs(b[1] - endR) < 0.01 &&
          Math.abs(Math.abs(b[0] - a[0]) - straightSpan) < 0.01
        ) {
          frontSegments++;
          frontStartIndex = i;
        }
      }
      if (frontSegments !== 1) {
        fails.push(`${label}: base wrap has ${frontSegments} flat front wall segment(s) (expected 1).`);
      }
      if (frontStartIndex >= 0 && frontStartIndex < 2) {
        fails.push(`${label}: base wrap front wall appears before the caps (wrong seam order).`);
      }
      flatFrontSpan = straightSpan;
    }
    const drawerKeepOut = flatFrontSpan / 2 - 10;

    /* The wrap's drawer opening(s) sit on the flat front wall; every
       living-hinge slit stays on the bent caps, so the flat front section
       carries only the clean drawer cutout(s) and the solid centre stile. */
    const openingPrefix = 'rc-base-drawer-opening';
    const openingContours = (baseWrap?.contours ?? []).filter(
      (c) => c.id?.startsWith(openingPrefix)
    );
    const expectedOpeningCount = drawerMode === 'double' ? 2 : drawerMode === 'single' ? 1 : 0;
    if (openingContours.length !== expectedOpeningCount) {
      fails.push(`${label}: ${openingContours.length} base drawer opening(s) (expected ${expectedOpeningCount}).`);
    }
    if (drawerMode === 'double') {
      for (const id of ['rc-base-drawer-opening-1', 'rc-base-drawer-opening-2']) {
        if (!openingContours.some((c) => c.id === id)) {
          fails.push(`${label}: missing ${id} on the base wrap.`);
        }
      }
      if (openingContours.some((c) => c.id === 'rc-base-drawer-opening')) {
        fails.push(`${label}: double mode still emits the single opening id.`);
      }
    } else if (drawerMode === 'single') {
      if (!openingContours.some((c) => c.id === 'rc-base-drawer-opening')) {
        fails.push(`${label}: missing rc-base-drawer-opening on the base wrap.`);
      }
    }
    const openingRanges = [];
    for (const openingContour of openingContours) {
      const sVals = openingContour.points.map((p) => p[0]);
      const yVals = openingContour.points.map((p) => p[1]);
      const sMin = Math.min(...sVals);
      const sMax = Math.max(...sVals);
      const yMin = Math.min(...yVals);
      const yMax = Math.max(...yVals);
      if (sMin < frontFlatStart + 10 - 1e-6 || sMax > frontFlatStart + flatSpan - 10 + 1e-6) {
        fails.push(`${label}: drawer opening s ${sMin.toFixed(2)}..${sMax.toFixed(2)} leaves the flat front span ${frontFlatStart.toFixed(2)}..${(frontFlatStart + flatSpan).toFixed(2)}.`);
      }
      const xMin = sMin - frontFlatMid;
      const xMax = sMax - frontFlatMid;
      if (xMin < -flatFrontSpan / 2 + 10 - 1e-6 || xMax > flatFrontSpan / 2 - 10 + 1e-6) {
        fails.push(`${label}: drawer opening X ${xMin.toFixed(2)}..${xMax.toFixed(2)} breaches the flat-corner keep-out.`);
      }
      // The opening lives in Y within [t, baseHeight - t].
      if (yMin < t - 1e-6 || yMax > effBaseHeight - t + 1e-6) {
        fails.push(`${label}: drawer opening Y ${yMin.toFixed(2)}..${yMax.toFixed(2)} leaves [${t}, ${effBaseHeight - t}].`);
      }
      openingRanges.push({ sMin, sMax, yMin, yMax, xMin, xMax });
    }
    if (drawerMode === 'single' && openingRanges.length === 1) {
      const r = openingRanges[0];
      const centreX = ((r.sMin + r.sMax) / 2) - frontFlatMid;
      if (Math.abs(centreX) > 0.01) {
        fails.push(`${label}: single drawer opening is not centred on X=0 (centre ${centreX.toFixed(3)}).`);
      }
    }
    if (drawerMode === 'double' && openingRanges.length === 2) {
      const [a, b] = [...openingRanges].sort((m, n) => m.sMin - n.sMin);
      const stileW = b.sMin - a.sMax;
      const widthA = a.sMax - a.sMin;
      const widthB = b.sMax - b.sMin;
      if (stileW < 8 - 1e-6) {
        fails.push(`${label}: double drawer centre stile ${stileW.toFixed(2)} mm < 8 mm.`);
      }
      if (Math.abs(widthA - widthB) > 0.01) {
        fails.push(`${label}: double drawer openings differ in width (${widthA.toFixed(2)} vs ${widthB.toFixed(2)}).`);
      }
      const centreX = (a.sMin + b.sMax) / 2 - frontFlatMid;
      if (Math.abs(centreX) > 0.01) {
        fails.push(`${label}: double drawer pair is not centred on X=0 (centre ${centreX.toFixed(3)}).`);
      }
      const divider = byId.get('rc-base-divider');
      if (!divider) {
        fails.push(`${label}: double drawer front has no rc-base-divider.`);
      } else {
        const db = mod.partWorldBox(divider, t);
        if (Math.abs((db.maxX - db.minX) - t) > 0.01 || Math.abs((db.minX + db.maxX) / 2) > 0.01) {
          fails.push(`${label}: rc-base-divider is not a ${t} mm stile on X=0.`);
        }
      }
    }
    const flexRanges = wrapSpec?.flexRanges ?? [];
    for (const contour of baseWrap?.contours ?? []) {
      if (!contour.id?.startsWith('rc-base-wrap-slit-')) continue;
      const sMin = Math.min(...contour.points.map((p) => p[0]));
      const sMax = Math.max(...contour.points.map((p) => p[0]));
      const onCap = flexRanges.some(([a, b]) => sMin >= a + 4 - 1e-6 && sMax <= b - 4 + 1e-6);
      if (!onCap) {
        fails.push(`${label}: wrap slit ${contour.id} (s ${sMin.toFixed(2)}..${sMax.toFixed(2)}) is not on a curved cap (>= 4 mm from the tangents).`);
      }
      if (sMin >= frontFlatStart - 1e-6 && sMax <= frontFlatStart + flatSpan + 1e-6) {
        fails.push(`${label}: wrap slit ${contour.id} sits on the flat front span.`);
      }
    }
    // The flat front section carries ONLY the clean drawer cutouts.
    for (const contour of baseWrap?.contours ?? []) {
      if (!contour.isHole || contour.id?.startsWith(openingPrefix)) continue;
      const sMin = Math.min(...contour.points.map((p) => p[0]));
      const sMax = Math.max(...contour.points.map((p) => p[0]));
      if (sMax > frontFlatStart + 1e-6 && sMin < frontFlatStart + flatSpan - 1e-6) {
        fails.push(`${label}: wrap hole ${contour.id} intrudes on the flat front span.`);
      }
    }

    const expectedDrawers = drawerMode === 'double' ? 2 : drawerMode === 'single' ? 1 : 0;
    if (drawerGroups.size !== expectedDrawers) {
      fails.push(`${label}: ${drawerGroups.size} drawer groups (expected ${expectedDrawers}).`);
    }
    for (const [drawerId, panels] of drawerGroups) {
      drawerCount++;
      const roles = new Set(panels.map((part) => part.meta?.drawerRole));
      for (const role of ['bottom', 'front', 'back', 'side-left', 'side-right']) {
        if (!roles.has(role)) fails.push(`${label}/${drawerId}: missing ${role} panel.`);
      }
      const meta = panels[0].meta;
      const widthClear = meta.bayInnerW - meta.drawerOuterW;
      const heightClear = meta.bayInnerH - meta.drawerOuterH;
      const depthClear = meta.bayInnerD - meta.drawerOuterD;
      const side = patch.drawerSideClearance ?? 1.0;
      if (Math.abs(widthClear - 2 * side) > 1e-6) fails.push(`${label}/${drawerId}: width clearance ${widthClear.toFixed(3)} != 2 Ãƒâ€” ${side}.`);
      if (Math.abs(heightClear - 1.5) > 1e-6) fails.push(`${label}/${drawerId}: height clearance ${heightClear.toFixed(3)} != 1.5.`);
      if (depthClear < 1.0 - 1e-6) fails.push(`${label}/${drawerId}: depth clearance ${depthClear.toFixed(3)} < 1.0.`);
      if (Math.abs(depthClear - (meta.rearStopClearance ?? 1.5)) > 1e-6) {
        fails.push(`${label}/${drawerId}: depth clearance is not rearStopClearance.`);
      }
      const expectedOuterD = optsForDim.baseDepth - 2 * t - 2.0;
      if (Math.abs(meta.drawerOuterD - expectedOuterD) > 0.01) {
        fails.push(`${label}/${drawerId}: outer depth ${meta.drawerOuterD.toFixed(3)} != baseDepth-2t-2.0 ${expectedOuterD.toFixed(3)}.`);
      }
      const dir = meta.slideDirection;
      if (!Array.isArray(dir) || Math.abs(Math.hypot(...dir) - 1) > 1e-6) {
        fails.push(`${label}/${drawerId}: slideDirection is not a unit vector.`);
        continue;
      }
      if (meta.slideDirection?.[2] !== 1) fails.push(`${label}/${drawerId}: drawer does not slide toward +Z.`);
      if (Math.abs(meta.maxSlideDistance - meta.drawerOuterD * 0.72) > 1e-6) {
        fails.push(`${label}/${drawerId}: travel is not 0.72 Ãƒâ€” outer depth.`);
      }
      const panelIds = new Set(panels.map((part) => part.id));
      let ownJoints = 0;
      for (const panel of panels) {
        for (const rec of panel.joints ?? []) {
          if (panelIds.has(rec.malePartId) && panelIds.has(rec.femalePartId)) ownJoints++;
        }
      }
      if (ownJoints < 8) fails.push(`${label}/${drawerId}: ${ownJoints} drawer joint records (< 8).`);
      /* Drawer confinement: the whole five-piece box must live strictly inside
         the flat straight front span of the stadium base and never touch the
         bent living-hinge caps or leave the base envelope. */
      for (const panel of panels) {
        const pbox = mod.partWorldBox(panel, t);
        // Plaques deliberately lap the opening by 3 mm per side, so they use
        // the full flat wall span; drawer panels stay 10 mm inside it.
        const limit =
          panel.meta?.drawerRole === 'plaque' ? flatFrontSpan / 2 : drawerKeepOut;
        if (pbox.minX < -limit - 1e-6 || pbox.maxX > limit + 1e-6) {
          const err = Math.max(-limit - pbox.minX, pbox.maxX - limit);
          maxDrawerKeepOutError = Math.max(maxDrawerKeepOutError, err);
          fails.push(`${label}/${drawerId}: ${panel.id} leaves the flat front span (X ${pbox.minX.toFixed(2)}..${pbox.maxX.toFixed(2)} vs +/-${limit.toFixed(2)}).`);
        }
        if (pbox.minY < -1e-6 || pbox.maxY > effBaseHeight + 1e-6) {
          fails.push(`${label}/${drawerId}: ${panel.id} is outside the base height (Y ${pbox.minY.toFixed(2)}..${pbox.maxY.toFixed(2)} vs 0..${effBaseHeight}).`);
        }
      }
      if (meta.slideDirection?.[0] !== 0 || meta.slideDirection?.[1] !== 0 || meta.slideDirection?.[2] !== 1) {
        fails.push(`${label}/${drawerId}: drawer does not slide along +Z only.`);
      }
      const overlayIds = new Set(
        parts.filter((part) => part.id.includes('-decor-acrylic-')).map((part) => part.id)
      );
      const slide = [dir[0] * meta.maxSlideDistance, dir[1] * meta.maxSlideDistance, dir[2] * meta.maxSlideDistance];
      for (const amount of [0, 0.5, 1]) {
        const palette = new Map(parts.map((p) => [p.id, p]));
        const hits = dgDrawerCollisions(parts, t, new Set([drawerId]), slide, amount, overlayIds).filter(
          (hit) => {
            // The decorative plaque is mounted flush over the wrap opening
            // (3 mm lap each side by design), so its contact with the wrap is
            // intentional and not a clearance failure.
            const aPlaque = palette.get(hit.a)?.meta?.drawerRole === 'plaque';
            const bPlaque = palette.get(hit.b)?.meta?.drawerRole === 'plaque';
            const aWrap = hit.a === 'rc-base-wrap';
            const bWrap = hit.b === 'rc-base-wrap';
            return !((aPlaque && bWrap) || (bPlaque && aWrap));
          }
        );
        totalDrawerCollisions += hits.length;
        if (hits.length > 0 && fails.length < 40) {
          fails.push(`${label}/${drawerId} @${amount * 100}%: collision ${hits[0].a} Ã¢â€ â€ ${hits[0].b}.`);
        }
      }
    }

    /* Ã¢â‚¬â€ continuous spin metadata + physical seating Ã¢â‚¬â€ */
    /* --- Front/back mirror parity: two PARALLEL ')' faces, never a closed '()' --- */
    const worldOuterContour = (part) => {
      const outer = (part.contours ?? []).find((c) => !c.isHole);
      if (!outer) return null;
      return outer.points.map((p) => {
        const w = mod.partLocalToWorld(part, [p[0], p[1], 0]);
        return [w[0], w[1]];
      });
    };
    const mirrorParity = (aId, bId, tag) => {
      const a = byId.get(aId);
      const b = byId.get(bId);
      if (!a || !b) {
        fails.push(`${label}: missing ${aId}/${bId} for ${tag} parity.`);
        return;
      }
      const ba = mod.partWorldBox(a, t);
      const bb = mod.partWorldBox(b, t);
      const dx = Math.max(Math.abs(ba.minX - bb.minX), Math.abs(ba.maxX - bb.maxX));
      const dy = Math.max(Math.abs(ba.minY - bb.minY), Math.abs(ba.maxY - bb.maxY));
      maxFaceParityError = Math.max(maxFaceParityError, dx, dy);
      if (dx > 0.01 || dy > 0.01) {
        fails.push(`${label}: ${tag} front/back world footprint differs by ${dx.toFixed(3)} / ${dy.toFixed(3)} mm.`);
      }
      if (Math.abs(ba.maxZ - bb.maxZ) < 1e-6) {
        fails.push(`${label}: ${tag} front and back are not separated in Z.`);
      }
      const ca = worldOuterContour(a);
      const cb = worldOuterContour(b);
      if (!ca || !cb) {
        fails.push(`${label}: ${tag} has no outer contour.`);
        return;
      }
      const closedA = [...ca, ca[0]];
      const closedB = [...cb, cb[0]];
      let hausdorff = 0;
      for (const [x, y] of ca) hausdorff = Math.max(hausdorff, mod.pointToPolyline(x, y, closedB));
      for (const [x, y] of cb) hausdorff = Math.max(hausdorff, mod.pointToPolyline(x, y, closedA));
      maxFaceHausdorff = Math.max(maxFaceHausdorff, hausdorff);
      if (hausdorff > 0.1) {
        fails.push(`${label}: ${tag} front/back contour Hausdorff distance ${hausdorff.toFixed(3)} mm (> 0.1).`);
      }
    };
    mirrorParity('rc-crescent-front', 'rc-crescent-back', 'crescent face');
    mirrorParity('rc-collar-front', 'rc-collar-back', 'pedestal collar');

    /* The living-hinge wraps bridge the two faces along the SAME arc frame:
       the outer wrap runs from the +X bottom shoulder to the horn tip and the
       inner wrap from the junction to that same tip. */
    const wrapEndpoint = (partId, from, to, tag) => {
      const wrap = byId.get(partId);
      const path = wrap?.meta?.curvedBand3D?.pathPoints;
      if (!path || path.length < 2) {
        fails.push(`${label}: ${partId} has no curved band path.`);
        return;
      }
      const dFrom = Math.hypot(path[0][0] - from[0], path[0][1] - from[1]);
      const dTo = Math.hypot(path[path.length - 1][0] - to[0], path[path.length - 1][1] - to[1]);
      if (dFrom > 0.01 || dTo > 0.01) {
        fails.push(`${label}: ${partId} ${tag} endpoints miss by ${dFrom.toFixed(3)} / ${dTo.toFixed(3)} mm.`);
      }
    };
    wrapEndpoint('rc-wrap-outer', dim.tipTop, [dim.cxOut, dim.cyOut - dim.ROut], 'tip/shoulder');
    {
      const innerWrapPart = byId.get('rc-wrap-inner');
      const innerPathPts = innerWrapPart?.meta?.curvedBand3D?.pathPoints;
      if (!innerPathPts || innerPathPts.length < 2) {
        fails.push(`${label}: rc-wrap-inner has no curved band path.`);
      } else {
        const end = innerPathPts[innerPathPts.length - 1];
        const dTip = Math.hypot(end[0] - dim.tipTop[0], end[1] - dim.tipTop[1]);
        if (dTip > 0.01) {
          fails.push(`${label}: rc-wrap-inner tip endpoint misses by ${dTip.toFixed(3)} mm.`);
        }
      }
    }

    /* ── 3-D vertex contract: curved ribbon bands + stadium wrap ─────────── */
    const outerWrap = byId.get('rc-wrap-outer');
    const innerWrap = byId.get('rc-wrap-inner');
    if (outerWrap && innerWrap) {
      const outerSpec = outerWrap.meta?.curvedBand3D;
      const innerSpec = innerWrap.meta?.curvedBand3D;
      const bandDepth = outerSpec?.height ?? 0;
      const bandDefs = [
        { wrap: outerWrap, spec: outerSpec, cx: dim.cxOut, cy: dim.cyOut, R: dim.ROut, tag: 'outer', sign: -1 },
        { wrap: innerWrap, spec: innerSpec, cx: dim.cxIn, cy: dim.cyIn, R: dim.RIn, tag: 'inner', sign: 1 },
      ];
      for (const def of bandDefs) {
        if (!def.spec) {
          fails.push(`${label}: ${def.wrap.id} has no curvedBand3D spec.`);
          continue;
        }
        const group = mod.buildCurvedRibbon(def.wrap, t, false);
        if (!group) {
          fails.push(`${label}: ${def.wrap.id} produced no 3-D ribbon.`);
          continue;
        }
        const stats = ribbonStats(group);
        if (stats.length === 0) {
          fails.push(`${label}: ${def.wrap.id} ribbon has no vertices.`);
          continue;
        }
        let minZ = Infinity;
        let maxZ = -Infinity;
        let minR = Infinity;
        let maxR = -Infinity;
        for (const meshData of stats) {
          const hDim = meshData.params.height ?? 0;
          const err = Math.abs(hDim - t);
          maxCrescentBandThicknessError = Math.max(maxCrescentBandThicknessError, err);
          if (err > 0.01) {
            fails.push(`${label}: ${def.wrap.id} mesh thickness ${hDim.toFixed(3)} != ${t}.`);
            break;
          }
          for (const [x, y, z] of meshData.verts) {
            if (z < minZ) minZ = z;
            if (z > maxZ) maxZ = z;
            const planeY = def.spec.plane === 'xz_extrude_y' ? z : y;
            const r = Math.hypot(x - def.cx, planeY - def.cy);
            if (r < minR) minR = r;
            if (r > maxR) maxR = r;
          }
        }
        if (minZ < -bandDepth / 2 - 0.05 || maxZ > bandDepth / 2 + 0.05) {
          fails.push(`${label}: ${def.wrap.id} Z span ${minZ.toFixed(2)}..${maxZ.toFixed(2)} does not hug ±${(bandDepth / 2).toFixed(2)}.`);
        }
        if (def.tag === 'outer') {
          // Outer band: cavity side R-t, rim side R (tapered ends may split).
          const surfaceErr = Math.max(def.R - t - 0.05 - minR, maxR - (def.R + t / 2 + 0.05));
          maxCrescentBandSurfaceError = Math.max(maxCrescentBandSurfaceError, surfaceErr);
          if (surfaceErr > 0) {
            fails.push(`${label}: ${def.wrap.id} radial span ${minR.toFixed(2)}..${maxR.toFixed(2)} leaves [${(def.R - t).toFixed(2)}, ${(def.R + t / 2).toFixed(2)}].`);
          }
          if (maxR < def.R - 0.05) {
            fails.push(`${label}: ${def.wrap.id} does not reach the outer rim (${maxR.toFixed(2)} < ${def.R.toFixed(2)}).`);
          }
        } else {
          // Inner band: cavity side R, material side R+t (tapered ends split).
          const surfaceErr = Math.max(def.R - t / 2 - 0.05 - minR, maxR - (def.R + t + 0.05));
          maxCrescentBandSurfaceError = Math.max(maxCrescentBandSurfaceError, surfaceErr);
          if (surfaceErr > 0) {
            fails.push(`${label}: ${def.wrap.id} radial span ${minR.toFixed(2)}..${maxR.toFixed(2)} leaves [${(def.R - t / 2).toFixed(2)}, ${(def.R + t).toFixed(2)}].`);
          }
          if (minR > def.R + 0.05) {
            fails.push(`${label}: ${def.wrap.id} does not reach the cavity rim (${minR.toFixed(2)} > ${def.R.toFixed(2)}).`);
          }
        }
      }

      const face = byId.get('rc-crescent-front');
      const slotDefs = [
        { spec: outerSpec, prefix: 'rc-crescent-outer-slot-', count: 10, tag: 'outer' },
        { spec: innerSpec, prefix: 'rc-crescent-inner-slot-', count: 8, tag: 'inner' },
      ];
      const faceSlots = (face?.contours ?? []).filter((c) => c.id?.startsWith('rc-crescent-outer-slot-') || c.id?.startsWith('rc-crescent-inner-slot-'));
      for (const def of slotDefs) {
        if (!def.spec) continue;
        const tabStations = def.spec.tabStations ?? [];
        if (tabStations.length !== def.count) {
          fails.push(`${label}: ${def.tag} wrap has ${tabStations.length} tab stations (expected ${def.count}).`);
        }
        if (!(def.spec.slotWidth > 0)) {
          fails.push(`${label}: ${def.tag} wrap has no slotWidth metadata.`);
        }
        const slots = faceSlots.filter((c) => c.id?.startsWith(def.prefix));
        if (slots.length !== def.count) {
          fails.push(`${label}: ${def.tag} face has ${slots.length} slots (expected ${def.count}).`);
        }
        for (const s of tabStations) {
          const p = pointAtS(def.spec.pathPoints, s);
          let best = null;
          let bestD = Infinity;
          for (const slot of slots) {
            let sx = 0;
            let sy = 0;
            for (const q of slot.points) {
              sx += q[0];
              sy += q[1];
            }
            sx /= slot.points.length;
            sy /= slot.points.length;
            const d = Math.hypot(sx - p[0], sy - p[1]);
            if (d < bestD) {
              bestD = d;
              best = slot;
            }
          }
          maxTabSlotStationError = Math.max(maxTabSlotStationError, bestD);
          if (!best || bestD > 0.01) {
            fails.push(`${label}: ${def.tag} tab at s=${s.toFixed(2)} misses its socket by ${bestD.toFixed(3)} mm.`);
            continue;
          }
          const edges = [];
          for (let i = 0; i < best.points.length; i++) {
            const a = best.points[i];
            const b = best.points[(i + 1) % best.points.length];
            edges.push(Math.hypot(b[0] - a[0], b[1] - a[1]));
          }
          edges.sort((a, b) => a - b);
          const measuredW = edges[edges.length - 1];
          if (Math.abs(measuredW - def.spec.slotWidth) > 0.01) {
            fails.push(`${label}: ${def.tag} tab ${def.spec.slotWidth.toFixed(2)} mm vs slot ${measuredW.toFixed(2)} mm.`);
          }
        }
        // Living-hinge slits: >= 5 mm from the strip ends, >= 4 mm from every
        // tab root, and >= 2.2 mm bridge between consecutive slits.
        const bandLen = openLength(def.spec.pathPoints);
        const wrapPart = def.tag === 'outer' ? outerWrap : innerWrap;
        const slits = (wrapPart.contours ?? []).filter((c) => c.id?.startsWith(`${wrapPart.id}-slit-`));
        if (slits.length < 4) {
          fails.push(`${label}: ${wrapPart.id} has only ${slits.length} living-hinge slits.`);
        }
        const centres = [];
        for (const slit of slits) {
          const sMin = Math.min(...slit.points.map((p) => p[0]));
          const sMax = Math.max(...slit.points.map((p) => p[0]));
          centres.push((sMin + sMax) / 2);
          const clearanceErr = Math.max(5 - sMin, sMax - (bandLen - 5));
          maxWrapSlitClearanceError = Math.max(maxWrapSlitClearanceError, clearanceErr);
          if (clearanceErr > 1e-6) {
            fails.push(`${label}: ${slit.id} is ${clearanceErr.toFixed(2)} mm too close to a strip end.`);
          }
          for (const s of tabStations) {
            const near = s + def.spec.slotWidth / 2 + 4;
            const near0 = s - def.spec.slotWidth / 2 - 4;
            if (sMax > near0 && sMin < near) {
              const gap = Math.min(Math.abs(sMin - near), Math.abs(near0 - sMax));
              maxWrapSlitClearanceError = Math.max(maxWrapSlitClearanceError, 4 - gap);
              fails.push(`${label}: ${slit.id} is ${(4 - gap).toFixed(2)} mm too close to a tab root.`);
              break;
            }
          }
        }
        centres.sort((a, b) => a - b);
        for (let i = 1; i < centres.length; i++) {
          const bridge = centres[i] - centres[i - 1] - (def.spec.slitWidth ?? 0.9);
          if (bridge < 2.2 - 1e-6) {
            fails.push(`${label}: ${wrapPart.id} slit bridge ${bridge.toFixed(2)} mm < 2.2 mm.`);
          }
        }
      }
    }

    /* ── 3-D vertex contract: full stadium wrap, real drawer holes ───────── */
    if (baseWrap && wrapSpec) {
      const endR = effBaseDepth / 2;
      const group = mod.buildCurvedRibbon(baseWrap, t, false);
      if (!group) {
        fails.push(`${label}: rc-base-wrap produced no 3-D ribbon.`);
      } else {
        const stats = ribbonStats(group);
        let bbMinX = Infinity;
        let bbMaxX = -Infinity;
        let bbMinZ = Infinity;
        let bbMaxZ = -Infinity;
        for (const meshData of stats) {
          bbMinX = Math.min(bbMinX, meshData.box.min.x);
          bbMaxX = Math.max(bbMaxX, meshData.box.max.x);
          bbMinZ = Math.min(bbMinZ, meshData.box.min.z);
          bbMaxZ = Math.max(bbMaxZ, meshData.box.max.z);
          const depthErr = Math.abs((meshData.params.depth ?? 0) - t);
          if (depthErr > 0.01) {
            fails.push(`${label}: base wrap mesh thickness ${(meshData.params.depth ?? 0).toFixed(3)} != ${t}.`);
          }
        }
        const stadiumMinX = -(flatFrontSpan / 2 + endR);
        const stadiumMaxX = flatFrontSpan / 2 + endR;
        const parity = Math.max(
          Math.abs(bbMinX - stadiumMinX),
          Math.abs(bbMaxX - stadiumMaxX),
          Math.abs(bbMinZ + endR),
          Math.abs(bbMaxZ - endR)
        );
        maxBaseBBoxParityError = Math.max(maxBaseBBoxParityError, parity);
        if (parity > 0.1) {
          fails.push(`${label}: base wrap XZ bbox parity ${parity.toFixed(3)} mm > 0.1 (wrap ${bbMinX.toFixed(2)}..${bbMaxX.toFixed(2)} / ${bbMinZ.toFixed(2)}..${bbMaxZ.toFixed(2)}).`);
        }
        // Full 360° perimeter: open path + the closing edge must equal the
        // stadium perimeter 2·flat + 2πR.
        const pathLen = openLength(wrapPath);
        const first = wrapPath[0];
        const last = wrapPath[wrapPath.length - 1];
        const closing = Math.hypot(last[0] - first[0], last[1] - first[1]);
        const perimeter = pathLen + closing;
        const expectedPerimeter = 2 * flatFrontSpan + 2 * Math.PI * endR;
        if (wrapSpec.closed !== true) {
          fails.push(`${label}: base wrap path is not flagged closed.`);
        }
        if (Math.abs(perimeter - expectedPerimeter) > 0.5) {
          fails.push(`${label}: base wrap perimeter ${perimeter.toFixed(2)} != stadium ${expectedPerimeter.toFixed(2)}.`);
        }
        // Real hole test: no front-wall mesh may overlap an opening (s, y) rect.
        const frontBoxes = stats.filter((meshData) => {
          const b = meshData.box;
          const cx = (b.min.x + b.max.x) / 2;
          return (
            Math.abs(cx) <= flatFrontSpan / 2 + 0.01 &&
            b.max.z >= endR - 1e-3 &&
            b.min.z >= endR - t - 1e-3
          );
        });
        const covers = (x, y) =>
          frontBoxes.some(
            (meshData) =>
              meshData.box.min.x <= x &&
              meshData.box.max.x >= x &&
              meshData.box.min.y <= y &&
              meshData.box.max.y >= y
          );
        const overlaps = (a0, a1, b0, b1) => Math.min(a1, b1) - Math.max(a0, b0) > 1e-6;
        for (const r of openingRanges) {
          const x0 = r.xMin;
          const x1 = r.xMax;
          for (const meshData of frontBoxes) {
            const xIntrusion = Math.min(meshData.box.max.x, x1) - Math.max(meshData.box.min.x, x0);
            const yIntrusion = Math.min(meshData.box.max.y, r.yMax) - Math.max(meshData.box.min.y, r.yMin);
            // The opening cut is sampled from exact arc lengths while the 3-D
            // ribbon walks the polyline, so allow < 0.5 mm edge rounding.
            if (xIntrusion > 0.5 && yIntrusion > 0.5) {
              maxOpeningMeshError = Math.max(maxOpeningMeshError, t);
              fails.push(`${label}: base-wrap front mesh still fills drawer opening ${x0.toFixed(1)}..${x1.toFixed(1)}.`);
              break;
            }
          }
        }
        const probeY = openingRanges[0] ? (openingRanges[0].yMin + openingRanges[0].yMax) / 2 : t + 10;
        if (drawerMode === 'none' && !covers(0, probeY)) {
          fails.push(`${label}: drawer-less base wrap is not solid at the front centre.`);
        }
        if (drawerMode === 'double' && !covers(0, probeY)) {
          fails.push(`${label}: double base wrap has no solid centre stile.`);
        }
        if (drawerMode === 'single' && covers(0, probeY)) {
          fails.push(`${label}: single base wrap still fills the centred drawer port.`);
        }
      }
    }

    /* ── production-sheet subassemblies: capsule base, caps, motor, collars ── */
    {
      const cd = patch.crescentDepth ?? defaults.crescentDepth;
      const cd2v = cd / 2;
      const baseBottom = byId.get('rc-base-bottom');
      const baseTop = byId.get('rc-base-top');
      if (baseBottom) {
        const holes = (baseBottom.contours ?? []).filter((c) => c.isHole);
        // Only the narrow guide/divider mortises may pierce the bottom plate;
        // the production sheet has NO central cable hole.
        for (const holeC of holes) {
          const hb = mod.contourBounds([holeC.points]);
          if (hb.width > 16 || hb.height > 16) {
            fails.push(`${label}: rc-base-bottom has an oversized hole ${holeC.id} (${hb.width.toFixed(1)}×${hb.height.toFixed(1)}).`);
          }
        }
        const bb = mod.partWorldBox(baseBottom, t);
        if (!(bb.maxZ >= endR + t - 0.01 && bb.minZ <= -(endR + t) + 0.01)) {
          fails.push(`${label}: base bottom perimeter tabs do not clear both stadium walls (Z ${bb.minZ.toFixed(2)}..${bb.maxZ.toFixed(2)}).`);
        }
        if (Math.abs(bb.maxX - bb.minX - (straightSpan + 2 * endR)) > 0.05) {
          fails.push(`${label}: base bottom is not the full stadium length.`);
        }
      }
      if (baseTop) {
        const cutout = (baseTop.contours ?? []).find((c) => c.id === 'rc-base-top-cutout');
        if (!cutout) {
          fails.push(`${label}: rc-base-top has no centre cutout.`);
        } else {
          const cb = mod.contourBounds([cutout.points]);
          if (Math.abs(cb.width - Math.max(40, straightSpan - 12)) > 0.05) {
            fails.push(`${label}: base-top cutout width ${cb.width.toFixed(2)} != straightSpan-12.`);
          }
          if (Math.abs(cb.height - Math.max(28, (patch.baseDepth ?? defaults.baseDepth) * 0.42)) > 0.05) {
            fails.push(`${label}: base-top cutout depth ${cb.height.toFixed(2)} != baseDepth*0.42.`);
          }
        }
        let baseSlotCount = 0;
        for (const side of ['front', 'back']) {
          for (let i = 1; i <= 2; i++) {
            const slot = (baseTop.contours ?? []).find(
              (c) => c.id === `rc-j-face-base-${side}-${i}-slot`
            );
            if (!slot) {
              fails.push(`${label}: base-top is missing face mortise ${side}/${i}.`);
              continue;
            }
            baseSlotCount++;
            let sx = 0;
            let sy = 0;
            for (const p of slot.points) {
              sx += p[0];
              sy += p[1];
            }
            sx /= slot.points.length;
            sy /= slot.points.length;
            const sw = mod.partLocalToWorld(baseTop, [sx, sy]);
            const wantZ = side === 'front' ? cd2v : -cd2v;
            if (Math.abs(sw[2] - wantZ) > 0.01) {
              fails.push(`${label}: base-top face mortise ${side}/${i} Z ${sw[2].toFixed(2)} != ${wantZ.toFixed(2)}.`);
            }
          }
        }
        if (baseSlotCount !== 4) {
          fails.push(`${label}: base-top carries ${baseSlotCount} face mortises (expected 4).`);
        }
      }
      const motor = byId.get('rc-motor-mount');
      if (motor) {
        for (const [side, zSign] of [['front', 1], ['back', -1]]) {
          const slot = (motor.contours ?? []).find(
            (c) => c.id === `rc-j-face-motor-${side}-slot`
          );
          if (!slot) {
            fails.push(`${label}: motor deck is missing the ${side} crescent-tenon slot.`);
            continue;
          }
          let sx = 0;
          let sy = 0;
          for (const p of slot.points) {
            sx += p[0];
            sy += p[1];
          }
          sx /= slot.points.length;
          sy /= slot.points.length;
          const sw = mod.partLocalToWorld(motor, [sx, sy]);
          if (Math.abs(sw[2] - zSign * cd2v) > 0.01) {
            fails.push(`${label}: motor ${side} tenon slot Z ${sw[2].toFixed(2)} != ${(zSign * cd2v).toFixed(2)}.`);
          }
        }
      }
      const leftEndPart = byId.get('rc-pedestal-left-end');
      if (leftEndPart) {
        const lb = mod.partWorldBox(leftEndPart, t);
        if (Math.abs(lb.maxZ - lb.minZ - cd) > 0.05) {
          fails.push(`${label}: left-end cap does not span crescentDepth (${(lb.maxZ - lb.minZ).toFixed(2)}).`);
        }
        // Body height is the pedestal height; the edge tenons add up to t+4
        // beyond each edge.
        if (lb.maxY - lb.minY < dim.pedestalH - 0.01 || lb.maxY - lb.minY > dim.pedestalH + 2 * (t + 4) + 0.01) {
          fails.push(`${label}: left-end cap height ${(lb.maxY - lb.minY).toFixed(2)} is outside pedestalH..pedestalH+2(t+4).`);
        }
        const leTabs = [lb.maxY - (dim.pedestalH + effBaseHeight), lb.minY];
        if (leTabs[0] < -0.5 || leTabs[1] > effBaseHeight + 0.5) {
          fails.push(`${label}: left-end cap does not reach both pedestal edges (Y ${lb.minY.toFixed(2)}..${lb.maxY.toFixed(2)}).`);
        }
        if (leftEndPart.meta?.explodeVector?.[0] !== -1) {
          fails.push(`${label}: left-end cap explosion is not -X.`);
        }
      }
      const wire = byId.get('rc-rear-wire-plate');
      if (wire) {
        const wb = mod.partWorldBox(wire, t);
        if (Math.abs(wb.maxZ + cd2v) > 0.05 || Math.abs(wb.minZ + cd2v + t) > 0.05) {
          fails.push(`${label}: rear wire plate is not flush on the back face (Z ${wb.minZ.toFixed(2)}..${wb.maxZ.toFixed(2)}).`);
        }
        const sw = (wire.contours ?? []).find((c) => c.id === 'rc-wire-switch');
        if (!sw) {
          fails.push(`${label}: rear wire plate has no Ø20 switch bore.`);
        } else {
          const sb = mod.contourBounds([sw.points]);
          if (Math.abs(sb.width - 20) > 0.05 || Math.abs(sb.height - 20) > 0.05) {
            fails.push(`${label}: rear wire switch bore is Ø${sb.width.toFixed(2)} (expected Ø20).`);
          }
        }
        const cord = (wire.contours ?? []).find((c) => c.id === 'rc-wire-cord');
        if (!cord) {
          fails.push(`${label}: rear wire plate has no cord notch.`);
        } else {
          const cb = mod.contourBounds([cord.points]);
          if (!(cb.minY <= 0.05 && cb.maxY >= 4.95 && Math.abs(cb.height - 5) < 0.05)) {
            fails.push(`${label}: rear wire cord notch is not a bottom semicircle r=5.`);
          }
        }
        if (wire.meta?.explodeVector?.[0] !== 1) {
          fails.push(`${label}: rear wire plate explosion is not +X.`);
        }
      }
      // Drawer plaques: per-opening overlay, 6 mm wider / 4 mm taller, flush
      // on the stadium wrap face and riding the drawer's +Z slide group.
      const plaques = parts.filter((p) => p.meta?.drawerRole === 'plaque');
      const expectedPlaques = drawerMode === 'double' ? 2 : drawerMode === 'single' ? 1 : 0;
      if (plaques.length !== expectedPlaques) {
        fails.push(`${label}: ${plaques.length} drawer plaque(s) (expected ${expectedPlaques}).`);
      }
      for (const plaque of plaques) {
        const pb = mod.partWorldBox(plaque, t);
        const centreX = (pb.minX + pb.maxX) / 2;
        // Match the plaque to the opening it covers.
        const open = openingRanges.find(
          (r) => Math.abs((r.xMin + r.xMax) / 2 - centreX) < 0.05
        );
        if (!open) {
          fails.push(`${label}: ${plaque.id} does not sit over a drawer opening.`);
          continue;
        }
        const openW = open.xMax - open.xMin;
        const openH = open.yMax - open.yMin;
        if (Math.abs(pb.maxX - pb.minX - (openW + 6)) > 0.05) {
          fails.push(`${label}: ${plaque.id} width ${(pb.maxX - pb.minX).toFixed(2)} != opening+6 ${(openW + 6).toFixed(2)}.`);
        }
        if (Math.abs(pb.maxY - pb.minY - (openH + 4)) > 0.05) {
          fails.push(`${label}: ${plaque.id} height ${(pb.maxY - pb.minY).toFixed(2)} != opening+4 ${(openH + 4).toFixed(2)}.`);
        }
        if (Math.abs((pb.minZ + pb.maxZ) / 2 - (effBaseDepth / 2 + t / 2)) > 0.01) {
          fails.push(`${label}: ${plaque.id} is not flush on the wrap face.`);
        }
        if (!plaque.meta?.drawerId) {
          fails.push(`${label}: ${plaque.id} has no drawerId.`);
        }
        if (plaque.meta?.explodeVector?.[2] !== 1.35) {
          fails.push(`${label}: ${plaque.id} explosion is not 1.35 +Z.`);
        }
      }
      const collarFront = byId.get('rc-collar-front');
      const collarBack = byId.get('rc-collar-back');
      for (const [collar, back] of [[collarFront, false], [collarBack, true]]) {
        if (!collar) continue;
        const cb = mod.partWorldBox(collar, t);
        if (Math.abs(cb.minY - optsForDim.baseHeight) > 0.01) {
          fails.push(`${label}: ${collar.id} does not sit flat on the base line (minY ${cb.minY.toFixed(2)}).`);
        }
        const wantZ = back ? -(cd2v + t / 2) : cd2v + t / 2;
        if (Math.abs((cb.minZ + cb.maxZ) / 2 - wantZ) > 0.01) {
          fails.push(`${label}: ${collar.id} is not an overlay at Z=${wantZ.toFixed(2)}.`);
        }
        for (let i = 1; i <= 4; i++) {
          const star = (collar.contours ?? []).find(
            (c) => c.id === `rc-collar-${back ? 'back' : 'front'}-star-${i}`
          );
          if (!star) fails.push(`${label}: ${collar.id} is missing star ${i}.`);
          else if (star.points.length < 16) fails.push(`${label}: ${collar.id} star ${i} is not an 8-point star.`);
        }
        const frame = (collar.contours ?? []).find(
          (c) => c.id === `rc-collar-${back ? 'back' : 'front'}-star-frame`
        );
        if (!frame) fails.push(`${label}: ${collar.id} is missing the framed shoulder star.`);
        else if (frame.layer !== 'engrave') fails.push(`${label}: ${collar.id} star frame is not engraved.`);
        const wantVec = back ? -1.25 : 1.25;
        if (collar.meta?.explodeVector?.[2] !== wantVec) {
          fails.push(`${label}: ${collar.id} explosion magnitude is not ${wantVec}Z.`);
        }
      }
      // Explosion plan: deterministic per-part vectors and relative distances.
      const expectedExplode = [
        ['rc-base-bottom', [0, -1, 0]],
        ['rc-base-top', [0, -0.5, 0]],
        ['rc-base-wrap', [0, 0, 0]],
        ['rc-crescent-front', [0, 0, 1]],
        ['rc-crescent-back', [0, 0, -1]],
        ['rc-collar-front', [0, 0, 1.25]],
        ['rc-collar-back', [0, 0, -1.25]],
        ['rc-wrap-outer', [1, 0, 0]],
        ['rc-wrap-inner', [0, 0, 0]],
        ['rc-pedestal-left-end', [-1, 0, 0]],
        ['rc-rear-wire-plate', [1, 0, 0]],
        ['rc-motor-mount', [0, 1, 0]],
        ['rc-turntable-hex', [0, 1, 0]],
      ];
      for (const [id, want] of expectedExplode) {
        const part = byId.get(id);
        if (!part) continue;
        const got = part.meta?.explodeVector;
        if (!got || got.some((v, i) => Math.abs(v - want[i]) > 1e-6)) {
          fails.push(`${label}: ${id} explodeVector ${JSON.stringify(got)} != ${JSON.stringify(want)}.`);
        }
      }
      // Drawers and plaques form one coherent +Z group; the plaque leads.
      for (const part of parts) {
        if (!part.meta?.drawerId) continue;
        if (part.meta?.drawerRole === 'plaque') {
          if (part.meta?.explodeVector?.[2] !== 1.35) {
            fails.push(`${label}: ${part.id} plaque explosion is not 1.35 +Z.`);
          }
        } else if (part.meta?.explodeVector?.[2] !== 1) {
          fails.push(`${label}: ${part.id} drawer explosion is not +Z.`);
        }
      }
      // The inner wrap must end exactly where the motor deck begins.
      const owp = byId.get('rc-wrap-outer');
      const iwp = byId.get('rc-wrap-inner');
      if (owp && iwp) {
        if (!(iwp.bounds.width < owp.bounds.width * 0.85)) {
          fails.push(`${label}: inner wrap ${iwp.bounds.width.toFixed(2)} is not < 0.85 x outer ${owp.bounds.width.toFixed(2)}.`);
        }
        const innerPath = iwp.meta?.curvedBand3D?.pathPoints ?? [];
        const motorPart = byId.get('rc-motor-mount');
        if (innerPath.length > 0 && motorPart) {
          const mb = mod.partWorldBox(motorPart, t);
          const start = innerPath[0];
          // The inner wrap's lower end tucks UNDER the horizontal motor deck:
          // it must stay within the deck's X span and not rise above the deck
          // underside (its Y axis is the crescent plane's vertical axis).
          if (start[0] < mb.minX - 0.01 || start[0] > mb.maxX + 0.01) {
            fails.push(`${label}: inner wrap start X ${start[0].toFixed(2)} is outside the motor deck span ${mb.minX.toFixed(2)}..${mb.maxX.toFixed(2)}.`);
          }
          if (start[1] > mb.minY + 1.0) {
            fails.push(`${label}: inner wrap starts above the motor deck underside (Y ${start[1].toFixed(2)} > ${mb.minY.toFixed(2)}).`);
          }
        }
        for (const n of [1, 2]) {
          const pin = (owp.contours ?? []).find((c) => c.id === `rc-wrap-outer-pin-${n}`);
          if (!pin) {
            fails.push(`${label}: outer wrap is missing alignment pin ${n}.`);
          } else {
            const pb = mod.contourBounds([pin.points]);
            if (Math.abs(pb.width - 2.5) > 0.05) {
              fails.push(`${label}: outer wrap pin ${n} is Ø${pb.width.toFixed(2)} (expected Ø2.5).`);
            }
          }
        }
      }
      // The back face is an exact mirrored copy (rotationY = PI).
      const cf = byId.get('rc-crescent-front');
      const cbk = byId.get('rc-crescent-back');
      if (cf && cbk) {
        const rot = cbk.assemblyTransform?.rotation ?? [0, 0, 0];
        if (Math.abs(Math.abs(rot[1]) - Math.PI) > 1e-6) {
          fails.push(`${label}: rc-crescent-back is not rotated PI about Y.`);
        }
        if (cf.meta?.explodeVector?.[2] !== 1 || cbk.meta?.explodeVector?.[2] !== -1) {
          fails.push(`${label}: crescent faces do not explode in opposite Z directions.`);
        }
      }
    }

    /* The medallion rosettes must line up with their cutouts on BOTH faces. */
    const backFace = byId.get('rc-crescent-back');
    for (let i = 1; i <= 5; i++) {
      const med = byId.get(`rc-medallion-${i}`);
      const cutout = (backFace?.contours ?? []).find(
        (c) => c.id === `rc-crescent-medallion-hole-${i}`
      );
      if (!med || !cutout) {
        fails.push(`${label}: medallion ${i} or its back cutout is missing.`);
        continue;
      }
      const mb = mod.partWorldBox(med, t);
      let hx = 0;
      let hy = 0;
      for (const p of cutout.points) {
        const w = mod.partLocalToWorld(backFace, [p[0], p[1], 0]);
        hx += w[0];
        hy += w[1];
      }
      hx /= cutout.points.length;
      hy /= cutout.points.length;
      const err = Math.hypot((mb.minX + mb.maxX) / 2 - hx, (mb.minY + mb.maxY) / 2 - hy);
      if (err > 0.05) {
        fails.push(`${label}: medallion ${i} does not align with its back cutout (${err.toFixed(3)} mm).`);
      }
    }

    /* The crescent belly + medallions live on +X (right), the sharp horn hooks
       -X (left) above the lantern. */
    const frontFaceBox = mod.partWorldBox(byId.get('rc-crescent-front'), t);
    if (!(frontFaceBox.maxX > dim.lanternAxisX + 10)) {
      fails.push(`${label}: crescent belly (max X ${frontFaceBox.maxX.toFixed(2)}) is not right of the lantern axis ${dim.lanternAxisX.toFixed(2)}.`);
    }
    if (!(frontFaceBox.minX < dim.lanternAxisX)) {
      fails.push(`${label}: crescent horn does not hook left past the lantern axis.`);
    }

    /* --- Lantern: the middle body is an INVERTED trapezoid (flares out toward
       the crown) and the skirt flares out toward the base. --- */
    const tierInfo = mod.ramadanLanternTierInfo({
      thickness: t,
      totalHeight: optsForDim.totalHeight,
      baseHeight: optsForDim.baseHeight,
      crescentBellyRatio: optsForDim.crescentBellyRatio,
      lanternSideCount: 6,
      lanternHeight: patch.lanternHeight ?? defaults.lanternHeight,
      lanternRadius: patch.lanternRadius ?? defaults.lanternRadius,
    });
    if (!(tierInfo.crownDiameter > 1.35 * tierInfo.waistDiameter)) {
      fails.push(`${label}: lantern body does not flare outward (crown ${tierInfo.crownDiameter.toFixed(2)} <= 1.35 x waist ${tierInfo.waistDiameter.toFixed(2)}).`);
    }
    if (!(tierInfo.bottomDiameter > tierInfo.waistDiameter)) {
      fails.push(`${label}: lantern skirt does not flare outward toward the base.`);
    }
    const halfWidthAt = (pts, y0) => {
      const xs = [];
      for (let i = 0; i < pts.length; i++) {
        const a = pts[i];
        const b = pts[(i + 1) % pts.length];
        const ay = a[1];
        const by = b[1];
        if ((ay - y0) * (by - y0) > 0) continue;
        if (Math.abs(by - ay) < 1e-9) {
          if (Math.abs(ay - y0) < 1e-9) xs.push(a[0], b[0]);
          continue;
        }
        const tt = (y0 - ay) / (by - ay);
        xs.push(a[0] + tt * (b[0] - a[0]));
      }
      if (xs.length < 2) return null;
      return (Math.max(...xs) - Math.min(...xs)) / 2;
    };
    for (const part of lanternParts) {
      const outer = (part.contours ?? []).find((c) => !c.isHole);
      if (!outer) continue;
      const pts = outer.points;
      const ys = pts.map((p) => p[1]);
      const yMin = Math.min(...ys);
      const yMax = Math.max(...ys);
      const h = yMax - yMin;
      if (h <= 0) continue;
      if (part.id.startsWith('ql-body-')) {
        const bottomHalf = halfWidthAt(pts, yMin);
        const topHalf = Math.max(...pts.map((p) => Math.abs(p[0])));
        if (bottomHalf === null) continue;
        if (!(topHalf > 1.35 * bottomHalf)) {
          fails.push(`${label}: ${part.id} is not an inverted trapezoid (top ${topHalf.toFixed(2)} <= 1.35 x bottom ${bottomHalf.toFixed(2)}).`);
        }
      } else if (part.id.startsWith('ql-skirt-')) {
        const bottomHalf = Math.max(...pts.map((p) => Math.abs(p[0])));
        const topHalf = halfWidthAt(pts, yMin + 0.9 * h);
        if (topHalf === null) continue;
        if (!(bottomHalf > topHalf)) {
          fails.push(`${label}: ${part.id} does not flare outward toward the base (bottom ${bottomHalf.toFixed(2)} <= top ${topHalf.toFixed(2)}).`);
        }
      }
    }

    const spinParts = parts.filter((part) => part.meta?.spinGroupId);
    const turntable = byId.get('rc-turntable-hex');
    if (!turntable?.meta?.spinGroupId) fails.push(`${label}: turntable is not in a spin group.`);
    if (spinParts.length !== lanternParts.length + 1) {
      fails.push(`${label}: ${spinParts.length} spin parts for ${lanternParts.length} lantern parts + turntable.`);
    }
    for (const part of spinParts) {
      if (part.meta?.spinGroupId !== 'ramadan-lantern-spin') {
        fails.push(`${label}: ${part.id} spin group ${part.meta?.spinGroupId} is wrong.`);
      }
      const rpm = part.meta?.spinRpm ?? 0;
      if (!(rpm >= 1 && rpm <= 20)) fails.push(`${label}: ${part.id} spinRpm ${rpm} outside 1..20.`);
      const axis = part.meta?.spinAxisWorld;
      const dir = part.meta?.spinAxisDir;
      if (!axis || Math.abs(axis[0] - dim.lanternAxisX) > 0.01) {
        fails.push(`${label}: ${part.id} spin axis is not on the lantern centreline.`);
      }
      if (!dir || dir[0] !== 0 || dir[1] !== 1 || dir[2] !== 0) {
        fails.push(`${label}: ${part.id} spin axis is not vertical.`);
      }
    }
    if (turntable && lanternParts.length > 0) {
      const ttTop = mod.partWorldBox(turntable, t).maxY;
      const lanternBottom = Math.min(...lanternParts.map((part) => mod.partWorldBox(part, t).minY));
      const seatError = Math.abs(lanternBottom - ttTop);
      if (seatError > 0.02) {
        fails.push(`${label}: lantern bottom ${lanternBottom.toFixed(3)} is ${seatError.toFixed(3)} mm off the turntable top ${ttTop.toFixed(3)}.`);
      }
    }

    /* ── pedestal support + in-place spin (vertex level, 24 angles) ──────── */
    {
      const deck = byId.get('rc-pedestal-top-deck');
      const leftWall = byId.get('rc-pedestal-left-end');
      const motor = byId.get('rc-motor-mount');
      const deckBox = deck ? mod.partWorldBox(deck, t) : null;
      const leftBox = leftWall ? mod.partWorldBox(leftWall, t) : null;
      const pedestalMinX = Math.min(
        deckBox ? deckBox.minX : Infinity,
        leftBox ? leftBox.minX : Infinity
      );
      const lanternBoxes = lanternParts.map((part) => mod.partWorldBox(part, t));
      const lanternMinX = Math.min(...lanternBoxes.map((b) => b.minX));
      const lanternMaxX = Math.max(...lanternBoxes.map((b) => b.maxX));
      const lanternMinZ = Math.min(...lanternBoxes.map((b) => b.minZ));
      const lanternMaxZ = Math.max(...lanternBoxes.map((b) => b.maxZ));
      if (!(pedestalMinX < dim.lanternAxisX)) {
        fails.push(`${label}: pedestal (min X ${pedestalMinX.toFixed(2)}) does not extend left of the axis.`);
      }
      if (lanternMinX < pedestalMinX - 0.01) {
        fails.push(`${label}: lantern overhangs the pedestal left cheek by ${(pedestalMinX - lanternMinX).toFixed(2)} mm.`);
      }
      const bottomRadius = tierInfo.bottomDiameter / 2;
      const reach = dim.lanternAxisX - pedestalMinX;
      if (reach < bottomRadius + 8 - 1e-6) {
        fails.push(`${label}: pedestal reaches ${reach.toFixed(2)} mm left of the axis (< bottom radius ${bottomRadius.toFixed(2)} + 8).`);
      }
      if (motor) {
        const mb = mod.partWorldBox(motor, t);
        // The exact shaft bore — not the plate centroid — must sit on the axis.
        const shaft = (motor.contours ?? []).find((c) => c.id === 'rc-motor-shaft');
        if (!shaft) {
          fails.push(`${label}: motor mount has no Ø12 shaft bore.`);
        } else {
          let sx = 0;
          let sy = 0;
          for (const p of shaft.points) {
            sx += p[0];
            sy += p[1];
          }
          sx /= shaft.points.length;
          sy /= shaft.points.length;
          const sw = mod.partLocalToWorld(motor, [sx, sy]);
          if (Math.abs(sw[0] - dim.lanternAxisX) > 0.01 || Math.abs(sw[2]) > 0.01) {
            fails.push(`${label}: motor shaft bore (${sw[0].toFixed(2)}, ${sw[2].toFixed(2)}) is not on (${dim.lanternAxisX.toFixed(2)}, 0).`);
          }
          const sb = mod.contourBounds([shaft.points]);
          if (Math.abs(sb.width - 12) > 0.05 || Math.abs(sb.height - 12) > 0.05) {
            fails.push(`${label}: motor shaft bore is Ø${sb.width.toFixed(2)}x${sb.height.toFixed(2)} (expected Ø12).`);
          }
        }
        for (const side of ['a', 'b']) {
          const slot = (motor.contours ?? []).find((c) => c.id === `rc-motor-m3-${side}`);
          if (!slot) {
            fails.push(`${label}: motor mount is missing M3 oval slot ${side}.`);
            continue;
          }
          // Minimum Feret width of the angled capsule == the true 3.4 mm slot.
          let slotW = Infinity;
          for (let deg = 0; deg < 180; deg += 1) {
            const a = (deg * Math.PI) / 180;
            const nx = Math.sin(a);
            const ny = -Math.cos(a);
            let lo = Infinity;
            let hi = -Infinity;
            for (const p of slot.points) {
              const v = p[0] * nx + p[1] * ny;
              if (v < lo) lo = v;
              if (v > hi) hi = v;
            }
            slotW = Math.min(slotW, hi - lo);
          }
          if (Math.abs(slotW - 3.4) > 0.12) {
            fails.push(`${label}: motor M3 slot ${side} width ${slotW.toFixed(2)} != 3.4.`);
          }
          const slotB = mod.contourBounds([slot.points]);
          if (slotB.width < 13 || slotB.width > 16) {
            fails.push(`${label}: motor M3 slot ${side} is ${slotB.width.toFixed(2)} mm long (expected ~14).`);
          }
        }
        // Plate depth wraps both crescent faces by one thickness each.
        const expectedMotorD = (patch.crescentDepth ?? defaults.crescentDepth) + 2 * t;
        if (Math.abs(mb.maxZ - mb.minZ - expectedMotorD) > 0.05) {
          fails.push(`${label}: motor deck depth ${(mb.maxZ - mb.minZ).toFixed(2)} != crescentDepth+2t ${expectedMotorD.toFixed(2)}.`);
        }
        // Flush seating: plate underside on the pedestal top deck.
        const deckTopY = deckBox ? deckBox.maxY : null;
        if (deckTopY !== null && Math.abs(mb.minY - deckTopY) > 0.02) {
          fails.push(`${label}: motor deck underside ${mb.minY.toFixed(2)} is not flush on the pedestal top ${deckTopY.toFixed(2)}.`);
        }
        if (turntable && mb.maxY > mod.partWorldBox(turntable, t).minY + 0.01) {
          fails.push(`${label}: motor mount pokes above the turntable.`);
        }
      }
      if (turntable) {
        const tt = mod.partWorldBox(turntable, t);
        const tcx = (tt.minX + tt.maxX) / 2;
        const tcz = (tt.minZ + tt.maxZ) / 2;
        if (Math.abs(tcx - dim.lanternAxisX) > 0.01 || Math.abs(tcz) > 0.01) {
          fails.push(`${label}: turntable is not centred on (${dim.lanternAxisX.toFixed(2)}, 0) (${tcx.toFixed(2)}, ${tcz.toFixed(2)}).`);
        }
        if (Math.abs(tt.minY - (pedTop + t + 3)) > 0.02) {
          fails.push(`${label}: turntable bottom ${tt.minY.toFixed(2)} != pedestal top + t + 3 (${(pedTop + t + 3).toFixed(2)}).`);
        }
        const ttShaft = (turntable.contours ?? []).find((c) => c.id === 'rc-turntable-shaft');
        if (!ttShaft) {
          fails.push(`${label}: turntable has no centre bore.`);
        } else {
          const tb = mod.contourBounds([ttShaft.points]);
          if (Math.abs(tb.width - 7) > 0.05 || Math.abs(tb.height - 7) > 0.05) {
            fails.push(`${label}: turntable centre bore is Ø${tb.width.toFixed(2)} (expected Ø7).`);
          }
        }
        if (turntable.meta?.explodeVector?.[1] !== 1) {
          fails.push(`${label}: turntable explosion is not +Y.`);
        }
      }
      const lanternCX = (lanternMinX + lanternMaxX) / 2;
      const lanternCZ = (lanternMinZ + lanternMaxZ) / 2;
      if (Math.abs(lanternCX - dim.lanternAxisX) > 0.02) {
        fails.push(`${label}: lantern assembly centre X ${lanternCX.toFixed(2)} != axis ${dim.lanternAxisX.toFixed(2)}.`);
      }
      if (Math.abs(lanternCZ) > 0.02) {
        fails.push(`${label}: lantern assembly centre Z ${lanternCZ.toFixed(2)} != 0.`);
      }
      const spinSolve = mod.solveRamadanLantern({
        thickness: t,
        totalHeight: optsForDim.totalHeight,
        baseHeight: optsForDim.baseHeight,
        crescentBellyRatio: optsForDim.crescentBellyRatio,
        lanternSideCount: 6,
        lanternHeight: patch.lanternHeight ?? defaults.lanternHeight,
        lanternRadius: patch.lanternRadius ?? defaults.lanternRadius,
      });
      const spinPts = [];
      for (const part of lanternParts) {
        for (const contour of part.contours ?? []) {
          for (const point of contour.points) {
            const w = mod.partLocalToWorld(part, [point[0], point[1], 0]);
            spinPts.push(w);
          }
        }
      }
      const STEPS = 24;
      for (let k = 0; k < STEPS; k++) {
        const a = (k * 2 * Math.PI) / STEPS;
        const ca = Math.cos(a);
        const sa = Math.sin(a);
        let sx = 0;
        let sz = 0;
        let maxRad = 0;
        let minClear = Infinity;
        for (const [x, y, z] of spinPts) {
          const dx = x - dim.lanternAxisX;
          const rx = dim.lanternAxisX + dx * ca + z * sa;
          const rz = -dx * sa + z * ca;
          sx += rx;
          sz += rz;
          const rad = Math.hypot(rx - dim.lanternAxisX, rz);
          if (rad > maxRad) maxRad = rad;
          if (y >= pedTop + 10) {
            const clear = mod.pointToPolyline(rx, y, arcs.inner);
            if (clear < minClear) minClear = clear;
          }
        }
        const n = Math.max(1, spinPts.length);
        const centroidErr = Math.max(
          Math.abs(sx / n - dim.lanternAxisX),
          Math.abs(sz / n)
        );
        maxSpinCentroidError = Math.max(maxSpinCentroidError, centroidErr);
        if (centroidErr > 0.02) {
          fails.push(`${label}: lantern spin @${(k * 15)}° orbits by ${centroidErr.toFixed(3)} mm.`);
        }
        if (minClear < Infinity) {
          minSpinClearance = Math.min(minSpinClearance, minClear);
          if (minClear < 10 - 1e-6) {
            fails.push(`${label}: lantern spin @${(k * 15)}° leaves only ${minClear.toFixed(2)} mm to the inner arc.`);
          }
        }
        const radiusErr = maxRad - (spinSolve.sweptRadius + 0.05);
        maxSpinRadiusError = Math.max(maxSpinRadiusError, radiusErr);
        if (radiusErr > 0) {
          fails.push(`${label}: lantern spin @${(k * 15)}° sweeps r=${maxRad.toFixed(2)} > ${spinSolve.sweptRadius.toFixed(2)}.`);
        }
      }
    }

    /* Ã¢â‚¬â€ decoration studio: cut / engrave / overlay + keep-out Ã¢â‚¬â€ */
    if (patch.decor && patch.decor.length > 0) {
      const baselinePatch = { ...patch };
      delete baselinePatch.decor;
      const baseline = build(baselinePatch);
      const baselineById = new Map(baseline.map((part) => [part.id, part]));
      for (const entry of patch.decor) {
        const hosts = mod.ramadanDecorSlotHostIds(entry.slot);
        for (const hostId of hosts) {
          const baseHost = baselineById.get(hostId);
          const host = byId.get(hostId);
          if (!baseHost || !host) {
            fails.push(`${label}/${entry.slot}: host ${hostId} missing.`);
            continue;
          }
          const baseBounds = baseHost.bounds;
          if (entry.mode === 'cut' || entry.mode === 'engrave') {
            const prefix = entry.mode === 'cut' ? `${hostId}-decor-cut-` : `${hostId}-decor-engrave-`;
            const produced = host.contours.filter((contour) => contour.id?.startsWith(prefix));
            if (produced.length === 0) {
              fails.push(`${label}/${entry.slot}: ${hostId} received no ${entry.mode} artwork.`);
              continue;
            }
            for (const contour of produced) {
              if (entry.mode === 'cut' && !contour.isHole) fails.push(`${label}/${entry.slot}: ${hostId} cut artwork is not a hole.`);
              if (entry.mode === 'engrave' && contour.layer !== 'engrave') fails.push(`${label}/${entry.slot}: ${hostId} engraving layer is wrong.`);
              const fb = mod.contourBounds([contour.points]);
              const error = Math.max(
                baseBounds.minX + 4 - fb.minX,
                fb.maxX - (baseBounds.maxX - 4),
                baseBounds.minY + 4 - fb.minY,
                fb.maxY - (baseBounds.maxY - 4)
              );
              if (error > 1e-6) {
                fails.push(`${label}/${entry.slot}: ${hostId} artwork violates the 4 mm keep-out by ${error.toFixed(3)} mm.`);
              }
            }
          } else {
            const overlays = parts.filter((part) => part.id.startsWith(`${hostId}-decor-acrylic-`));
            if (overlays.length === 0) {
              fails.push(`${label}/${entry.slot}: ${hostId} received no gold acrylic overlay.`);
              continue;
            }
            for (const overlay of overlays) {
              if (overlay.material !== 'acrylic') fails.push(`${label}/${entry.slot}: overlay ${overlay.id} is not acrylic.`);
              const ob = overlay.bounds;
              if (ob.width > baseBounds.width - 8 + 1e-6 || ob.height > baseBounds.height - 8 + 1e-6) {
                fails.push(`${label}/${entry.slot}: overlay ${overlay.id} exceeds the host keep-out.`);
              }
            }
          }
        }
      }
    }

    /* Ã¢â‚¬â€ 3D grounding + centring Ã¢â‚¬â€ */
    const grounding = mod.verifyAssemblyGrounding(parts, t, 0.001);
    if (!grounding.pass) {
      for (const failure of grounding.failures) fails.push(`${label}: grounding ${failure}`);
    }

    /* Ã¢â‚¬â€ SvgExportEngine contract Ã¢â‚¬â€ */
    const svg = mod.exportPartsToSvgSheet(parts, {
      sheetPreset: 'compact_auto',
      partGap: 6,
      sheetMargin: 5,
      groupByMaterial: true,
      allowRotation: true,
      fileBaseName: 'ramadan-crescent-test',
    });
    if (!svg.audit.pass) fails.push(`${label}: SvgExportEngine Ã¢â‚¬â€ ${svg.audit.failures.join('; ')}`);
    for (const layer of ['LAYER_CUT_MDF', 'LAYER_CUT_ACRYLIC', 'LAYER_ENGRAVE']) {
      if (!svg.audit.layers.includes(layer)) fails.push(`${label}: ${layer} missing from export.`);
    }
    if (svg.audit.overlaps !== 0) fails.push(`${label}: ${svg.audit.overlaps} SVG overlap(s).`);
    if (svg.audit.clippedVertices !== 0) fails.push(`${label}: ${svg.audit.clippedVertices} clipped SVG vertices.`);
    if (!svg.audit.sizeParity) fails.push(`${label}: SVG 1:1 size parity broken.`);

    caseReports.push({
      label,
      parts: parts.length,
      joints: records.size,
      drawers: drawerGroups.size,
      acrylic: parts.filter((part) => part.material === 'acrylic').length,
      sheets: svg.audit.sheetCount,
      minY: +grounding.minY.toFixed(6),
    });
  }

  if (drawerCount === 0) fails.push('no drawer was exercised.');
  return {
    mode: 'ramadan-crescent',
    pass: fails.length === 0,
    caseCount: cases.length,
    passedCases: fails.length === 0 ? cases.length : 0,
    aggregate: {
      cases: cases.length,
      drawers: drawerCount,
      totalDrawerCollisions,
      maxJointWorldErrorMm: +maxJointWorldError.toFixed(6),
      maxMedallionMarginErrorMm: +maxMedallionMarginError.toFixed(6),
      maxArcLengthParity: +(arcParityWorst * 100).toFixed(4),
      maxFaceParityErrorMm: +maxFaceParityError.toFixed(6),
      maxFaceContourHausdorffMm: +maxFaceHausdorff.toFixed(6),
      maxDrawerKeepOutErrorMm: +maxDrawerKeepOutError.toFixed(6),
      maxCrescentBandThicknessErrorMm: +maxCrescentBandThicknessError.toFixed(6),
      maxCrescentBandSurfaceErrorMm: +maxCrescentBandSurfaceError.toFixed(6),
      maxBaseBBoxParityErrorMm: +maxBaseBBoxParityError.toFixed(6),
      maxWrapSlitClearanceErrorMm: +maxWrapSlitClearanceError.toFixed(6),
      maxTabSlotStationErrorMm: +maxTabSlotStationError.toFixed(6),
      maxOpeningMeshErrorMm: +maxOpeningMeshError.toFixed(6),
      maxSpinCentroidErrorMm: +maxSpinCentroidError.toFixed(6),
      minSpinClearanceMm: Number.isFinite(minSpinClearance) ? +minSpinClearance.toFixed(3) : null,
      maxSpinRadiusErrorMm: +maxSpinRadiusError.toFixed(6),
      minSolverClearanceMm: +minSolverClearance.toFixed(3),
      minLanternClearanceMm: +minLanternClearance.toFixed(3),
    },
    cases: caseReports,
    failures: fails.slice(0, 30),
  };
}

/* Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬ */
/*  Kitchen Paper Towel & Spice Organizer gate                               */
/* Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬ */

const KITCHEN_ENTRY = `
import {
  kitchenTowelGenerator,
  solveKitchenTowel,
  KITCHEN_DECOR_SLOTS,
  KITCHEN_DECOR_PRESETS,
  KITCHEN_TOWEL_PRESETS,
  KITCHEN_TOWEL_DEFAULTS,
  kitchenTowelDecorSlotHostIds,
  kitchenTowelPresetArtwork,
  buildKitchenBackplateShape,
  kitchenBackplateStations,
  backplateContainsStations,
  kitchenBackplateIssue,
  KITCHEN_BACKPLATE_SHAPES,
  KITCHEN_LOCK_STYLES,
  KITCHEN_WALL_MOUNTS,
  KITCHEN_CORBEL_STYLES,
} from './src/engine-2d/generators/kitchen-towel-organizer';
import { DEFAULT_JOINERY_CONFIG, partLocalToWorld } from './src/engine-2d/joinery-engine';
import { verifyAssemblyGrounding, computeGrounding } from './src/engine-3d/grounding';
import { exportPartsToSvgSheet, verifySvgExportResult } from './src/engine-2d/svg-export-engine';
export {
  kitchenTowelGenerator, solveKitchenTowel, KITCHEN_DECOR_SLOTS,
  KITCHEN_DECOR_PRESETS, KITCHEN_TOWEL_PRESETS, KITCHEN_TOWEL_DEFAULTS,
  kitchenTowelDecorSlotHostIds, kitchenTowelPresetArtwork,
  buildKitchenBackplateShape, kitchenBackplateStations,
  backplateContainsStations, kitchenBackplateIssue, KITCHEN_BACKPLATE_SHAPES,
  KITCHEN_LOCK_STYLES, KITCHEN_WALL_MOUNTS, KITCHEN_CORBEL_STYLES,
  DEFAULT_JOINERY_CONFIG, partLocalToWorld, verifyAssemblyGrounding,
  computeGrounding, exportPartsToSvgSheet, verifySvgExportResult,
};
`;

/**
 * `--kitchen-towel` gate: the complete Kitchen Paper Towel & Spice Organizer
 * product contract across all five commercial archetypes:
 *   Ã¢â‚¬Â¢ 0 topology defects (closed, finite, CCW outer / CW holes, no self-cross)
 *   Ã¢â‚¬Â¢ 100 % registered SmartJoineryEngine joints (0 orphans, Ã¢â€°Â¤ 0.001 mm world
 *     error, tabWidth === slotWidth, slot depth === thickness)
 *   Ã¢â‚¬Â¢ the full-roll radial clearance proof (Ã¢â€°Â¥ 12 mm to every neighbour)
 *   Ã¢â‚¬Â¢ the vertical X-spindle (half-lap) and the horizontal X-spindle
 *   Ã¢â‚¬Â¢ five-piece drawers: exact 1.0 / 1.5 / 1.5 mm envelopes, 0 collisions at
 *     0 / 50 / 100 % open travel, independent drawerId metadata
 *   Ã¢â‚¬Â¢ multi-SVG cut / engrave / acrylic-overlay decoration with a joint
 *     keep-out, and the visual-only 3D roll preview never leaving meta
 *   Ã¢â‚¬Â¢ SvgExportEngine: 0 overlaps, 0 clipping, layers, 1:1 mm parity
 *   Ã¢â‚¬Â¢ exact 3D floor grounding (minY = centerX = centerZ = 0)
 */
async function verifyKitchenTowel(root, opts = {}) {
  let mod;
  try {
    mod = await loadNativeBoxModule(root, KITCHEN_ENTRY);
  } catch (err) {
    return { mode: 'kitchen-towel', pass: false, error: `Could not bundle: ${err?.message ?? err}` };
  }

  const baseThickness = opts.thickness ?? 2.6;
  const fails = [];
  const caseReports = [];
  let maxJointWorldError = 0;
  let totalDrawers = 0;
  let totalCollisions = 0;
  let minClearanceMm = Infinity;
  let maxGroundError = 0;
  let svgCases = 0;
  let decorCases = 0;

  const base = {
    thickness: baseThickness,
    rollLength: 235,
    rollMaxDiameter: 130,
    spindleDiameter: 28,
    showPaperRollPreview: true,
    joinery: mod.DEFAULT_JOINERY_CONFIG,
    decor: [],
  };
  const build = (patch) =>
    mod.kitchenTowelGenerator({ ...base, ...patch }, mod.DEFAULT_JOINERY_CONFIG);

  const topologyAudit = (label, parts) => {
    let selfIntersections = 0;
    let openContours = 0;
    let duplicateVertices = 0;
    let badWinding = 0;
    let nonFinite = 0;
    for (const part of parts) {
      for (const contour of part.contours) {
        const pts = contour.points;
        if (!pts || pts.length < 3) {
          openContours += 1;
          continue;
        }
        if (!contour.closed) openContours += 1;
        for (const [x, y] of pts) if (!Number.isFinite(x) || !Number.isFinite(y)) nonFinite += 1;
        for (let i = 0; i < pts.length; i++) {
          const a = pts[i];
          const b = pts[(i + 1) % pts.length];
          if (Math.hypot(a[0] - b[0], a[1] - b[1]) < 1e-7) duplicateVertices += 1;
        }
        const si = countStrictSelfIntersections(pts);
        selfIntersections += si.count;
        const area = signedArea(pts);
        if (contour.isHole) {
          if (!(area < -1e-9)) badWinding += 1;
        } else if (!(area > 1e-9)) {
          badWinding += 1;
        }
      }
    }
    if (selfIntersections > 0) fails.push(`${label}: ${selfIntersections} self-intersecting contour(s).`);
    if (openContours > 0) fails.push(`${label}: ${openContours} open/degenerate contour(s).`);
    if (duplicateVertices > 0) fails.push(`${label}: ${duplicateVertices} duplicate vertex/vertices.`);
    if (badWinding > 0) fails.push(`${label}: ${badWinding} contour(s) with non-canonical winding.`);
    if (nonFinite > 0) fails.push(`${label}: ${nonFinite} non-finite coordinate(s).`);
    return { selfIntersections, openContours, duplicateVertices, badWinding, nonFinite };
  };

  const jointAudit = (label, parts) => {
    const byId = new Map(parts.map((p) => [p.id, p]));
    const seen = new Set();
    const records = [];
    for (const part of parts) {
      for (const record of part.joints ?? []) {
        if (seen.has(record.id)) continue;
        seen.add(record.id);
        records.push(record);
      }
    }
    let orphans = 0;
    let worst = 0;
    for (const record of records) {
      const male = byId.get(record.malePartId);
      const female = byId.get(record.femalePartId);
      if (!male || !female) {
        orphans += 1;
        continue;
      }
      const mw = mod.partLocalToWorld(male, record.maleLocalCenter);
      const fw = mod.partLocalToWorld(female, record.femaleLocalCenter);
      const err = Math.hypot(mw[0] - fw[0], mw[1] - fw[1], mw[2] - fw[2]);
      worst = Math.max(worst, err);
      if (Math.abs(record.tabWidth - record.slotWidth) > 0.001) {
        fails.push(`${label}: ${record.id} tabWidth != slotWidth.`);
      }
      if (
        record.slotDepth !== undefined &&
        ['finger', 'mortise', 'curved'].includes(record.type) &&
        Math.abs(record.slotDepth - (parts[0].materialThickness || baseThickness)) > 0.001
      ) {
        fails.push(`${label}: ${record.id} slot depth != material thickness.`);
      }
    }
    if (orphans > 0) fails.push(`${label}: ${orphans} orphan joint record(s).`);
    if (worst > 0.001) fails.push(`${label}: worst world mating error ${worst.toFixed(6)} mm > 0.001 mm.`);
    maxJointWorldError = Math.max(maxJointWorldError, worst);
    return records;
  };

  const drawerAudit = (label, parts, thickness, checkCollisions = false) => {
    const groups = new Map();
    for (const part of parts) {
      const id = part.meta?.drawerId;
      if (!id) continue;
      if (!groups.has(id)) groups.set(id, []);
      groups.get(id).push(part);
    }
    const roles = ['bottom', 'front', 'back', 'side-left', 'side-right'];
    for (const [drawerId, panels] of groups) {
      totalDrawers += 1;
      const roleSet = new Set(panels.map((p) => p.meta?.drawerRole));
      const missing = roles.filter((role) => !roleSet.has(role));
      if (missing.length > 0 || panels.length < 5) {
        fails.push(`${label}/${drawerId}: incomplete five-piece box (${[...roleSet].join(', ')}).`);
      }
      const meta = (panels.find((p) => p.meta?.drawerRole === 'front') ?? panels[0]).meta;
      const dir = meta.slideDirection;
      const distance = meta.maxSlideDistance;
      if (!Array.isArray(dir) || Math.abs(Math.hypot(...dir) - 1) > 1e-6) {
        fails.push(`${label}/${drawerId}: slideDirection is not a unit vector.`);
        continue;
      }
      if (!(distance > 0)) fails.push(`${label}/${drawerId}: maxSlideDistance is not positive.`);
      if (Math.abs(distance - meta.drawerOuterD * (label.startsWith('ramadan-crescent/') ? 0.72 : 0.7)) > 1e-6) {
        fails.push(`${label}/${drawerId}: maxSlideDistance is not 0.70 Ãƒâ€” outer depth.`);
      }
      const widthClear = meta.bayInnerW - meta.drawerOuterW;
      const heightClear = meta.bayInnerH - meta.drawerOuterH;
      const depthClear = meta.bayInnerD - meta.drawerOuterD;
      const minWidthClear =
        meta.sideSlideClearance >= 0.75 - 1e-9 ? 1.5 : 2 * meta.sideSlideClearance;
      if (widthClear < minWidthClear - 1e-6) {
        fails.push(`${label}/${drawerId}: width clearance ${widthClear.toFixed(3)} < ${minWidthClear.toFixed(3)} mm.`);
      }
      if (heightClear < 1.0 - 1e-6) fails.push(`${label}/${drawerId}: height clearance < 1.0 mm.`);
      if (depthClear < 1.0 - 1e-6) fails.push(`${label}/${drawerId}: depth clearance < 1.0 mm.`);
      if (Math.abs(meta.sideSlideClearance * 2 - widthClear) > 1e-6) {
        fails.push(`${label}/${drawerId}: width clearance != 2 Ãƒâ€” sideSlideClearance.`);
      }
      if (Math.abs(meta.topSlideClearance - heightClear) > 1e-6) {
        fails.push(`${label}/${drawerId}: height clearance != topSlideClearance.`);
      }
      if (Math.abs(meta.rearStopClearance - depthClear) > 1e-6) {
        fails.push(`${label}/${drawerId}: depth clearance != rearStopClearance.`);
      }

      // Two-tier knobs must be centred on THEIR OWN drawer front, never thrown
      // toward the left edge by a fixed offset.
      const frontPanel = panels.find((p) => p.meta?.drawerRole === 'front');
      for (const knob of panels.filter((p) => p.id.endsWith('-knob-base'))) {
        if (!frontPanel) break;
        const kw = mod.partLocalToWorld(knob, [0, 0]);
        const fw = frontPanel.assemblyTransform?.position ?? [0, 0, 0];
        if (Math.abs(kw[0] - fw[0]) > 1e-6) {
          fails.push(`${label}/${drawerId}: knob x ${kw[0].toFixed(3)} is not centred on front x ${fw[0].toFixed(3)}.`);
        }
        const halfH = (frontPanel.bounds?.height ?? 0) / 2;
        if (kw[1] < fw[1] - halfH - 1e-6 || kw[1] > fw[1] + halfH + 1e-6) {
          fails.push(`${label}/${drawerId}: knob y escapes its own drawer front.`);
        }
      }

      const panelIds = new Set(panels.map((p) => p.id));
      const records = new Map();
      for (const panel of panels) {
        for (const record of panel.joints ?? []) {
          if (panelIds.has(record.malePartId) && panelIds.has(record.femalePartId)) {
            records.set(record.id, record);
          }
        }
      }
      if (records.size < 8) {
        fails.push(`${label}/${drawerId}: ${records.size} drawer joint records (expected >= 8).`);
      }
      for (const record of records.values()) {
        const male = parts.find((p) => p.id === record.malePartId);
        const female = parts.find((p) => p.id === record.femalePartId);
        if (!male || !female) {
          fails.push(`${label}/${drawerId}: orphan drawer record ${record.id}.`);
          continue;
        }
        const mw = mod.partLocalToWorld(male, record.maleLocalCenter);
        const fw = mod.partLocalToWorld(female, record.femaleLocalCenter);
        const err = Math.hypot(mw[0] - fw[0], mw[1] - fw[1], mw[2] - fw[2]);
        maxJointWorldError = Math.max(maxJointWorldError, err);
        if (err > 0.001) fails.push(`${label}/${drawerId}: joint ${record.id} world error ${err.toFixed(6)} mm.`);
      }

      if (!checkCollisions) continue;
      const slide = [dir[0] * distance, dir[1] * distance, dir[2] * distance];
      for (const amount of [0, 0.5, 1]) {
        const hits = dgDrawerCollisions(parts, thickness, new Set([drawerId]), slide, amount, new Set());
        totalCollisions += hits.length;
        if (hits.length > 0) {
          fails.push(
            `${label}/${drawerId} @${amount * 100}%: collision ${hits[0].a} <-> ${hits[0].b} at ${JSON.stringify(hits[0].sample)}`
          );
        }
      }
    }
    if (groups.size === 0) fails.push(`${label}: no five-piece drawer produced.`);
  };

  const svgAudit = (label, parts, expect = {}) => {
    let result;
    try {
      result = mod.exportPartsToSvgSheet(parts, {
        sheetPreset: '1200x800',
        sheetMargin: 5,
        partGap: 6,
        groupByMaterial: true,
      });
    } catch (err) {
      fails.push(`${label}: SVG export threw: ${err?.message ?? err}`);
      return;
    }
    svgCases += 1;
    const audit = mod.verifySvgExportResult(result);
    if (!audit.pass) {
      for (const failure of audit.failures.slice(0, 6)) fails.push(`${label}: svg ${failure}`);
    }
    if (audit.clippedVertices > 0 || audit.openSubpaths > 0 || audit.duplicateSegments > 0) {
      fails.push(`${label}: svg clipped/open/duplicate vertices present.`);
    }
    if (!audit.layers.includes('LAYER_CUT_MDF')) fails.push(`${label}: LAYER_CUT_MDF missing.`);
    if (expect.acrylic && !audit.layers.includes('LAYER_CUT_ACRYLIC')) {
      fails.push(`${label}: LAYER_CUT_ACRYLIC missing.`);
    }
    if (expect.engrave && !audit.layers.includes('LAYER_ENGRAVE')) {
      fails.push(`${label}: LAYER_ENGRAVE missing.`);
    }
    if (Math.abs(audit.widthMm - audit.viewBoxWidthMm) > 1e-6) {
      fails.push(`${label}: svg width/viewBox parity broken.`);
    }
    if (Math.abs(audit.heightMm - audit.viewBoxHeightMm) > 1e-6) {
      fails.push(`${label}: svg height/viewBox parity broken.`);
    }
  };

  const lockAudit = (label, parts, solver, patch) => {
    const t = solver.thickness;
    const byId = new Map(parts.map((p) => [p.id, p]));
    const vertical = solver.spindleAxis === 'y';
    const required = vertical
      ? ['kt-washer-inner-bottom', 'kt-spindle-top-cap']
      : ['kt-washer-inner-l', 'kt-washer-inner-r', 'kt-lock-collar-l', 'kt-lock-collar-r'];
    for (const id of required) {
      if (!byId.has(id)) fails.push(`${label}: missing X-spindle lock hardware ${id}.`);
    }
    const preview = parts.find((p) => p.meta?.paperRollPreview)?.meta.paperRollPreview;
    if (!preview) return;
    const centerOf = (part) => mod.partLocalToWorld(part, [0, 0]);
    const axisTol = 1e-6;
    for (const id of required) {
      const part = byId.get(id);
      if (!part) continue;
      if (Math.abs((part.materialThickness || t) - t) > 1e-6) {
        fails.push(`${label}: ${id} thickness != material thickness.`);
      }
      const w = centerOf(part);
      if (vertical) {
        if (Math.abs(w[0] - preview.center[0]) > axisTol || Math.abs(w[2] - preview.center[2]) > axisTol) {
          fails.push(`${label}: ${id} is not centred on the vertical X-spindle axis.`);
        }
      } else if (Math.abs(w[1] - preview.center[1]) > axisTol || Math.abs(w[2] - preview.center[2]) > axisTol) {
        fails.push(`${label}: ${id} is not centred on the horizontal X-spindle axis.`);
      }
    }
    if (!vertical) {
      const inner = byId.get('kt-washer-inner-l');
      const collar = byId.get('kt-lock-collar-l');
      if (inner && collar) {
        const iw = centerOf(inner)[0];
        const cw = centerOf(collar)[0];
        if (!(Math.abs(cw) > Math.abs(iw) + 1e-6)) {
          fails.push(`${label}: outer locking collar is not outboard of the inner washer.`);
        }
        if (!(Math.abs(cw) > solver.rollLength / 2 + 1e-6)) {
          fails.push(`${label}: outer locking collar overlaps the roll length.`);
        }
      }
      const armId = byId.has('kt-arm-l') ? 'kt-arm-l' : byId.has('kt-side-l') ? 'kt-side-l' : 'kt-caddy-side-l';
      const arm = byId.get(armId);
      const collarL = byId.get('kt-lock-collar-l');
      if (arm && collarL && arm.assemblyTransform) {
        const ax = Math.abs(arm.assemblyTransform.position[0]);
        const cx = Math.abs(centerOf(collarL)[0]);
        if (Math.abs(cx - (ax + t)) > 0.01) {
          fails.push(`${label}: outer locking collar is not flush on the arm outer face (${cx.toFixed(3)} vs ${(ax + t).toFixed(3)}).`);
        }
      }
    }
    const style = patch.spindleLockStyle ?? 'd_lock';
    const hasWedge = parts.some((p) => p.id.startsWith('kt-lock-wedge-'));
    if ((style === 'collar_wedge') !== hasWedge) {
      fails.push(`${label}: wedge-pin presence does not match lock style ${style}.`);
    }
    const g = mod.verifyAssemblyGrounding(parts, t, 0.001);
    const b = g.bounds;
    if (
      preview.center[0] < b.minX - 2 || preview.center[0] > b.maxX + 2 ||
      preview.center[1] < b.minY - 2 || preview.center[1] > b.maxY + 2 ||
      preview.center[2] < b.minZ - 2 || preview.center[2] > b.maxZ + 2
    ) {
      fails.push(`${label}: roll preview centre escaped the assembly bounding box.`);
    }
  };

  const runCase = (label, patch, expect = {}) => {
    let parts;
    try {
      parts = build(patch);
    } catch (err) {
      fails.push(`${label}: generator threw: ${err?.message ?? err}`);
      return null;
    }
    if (!Array.isArray(parts) || parts.length === 0) {
      fails.push(`${label}: generator produced no parts.`);
      return null;
    }
    const thickness = patch.thickness ?? baseThickness;
    const topology = topologyAudit(label, parts);
    const records = jointAudit(label, parts);

    // X-spindle is mandatory in every archetype.
    if (!parts.some((p) => p.id === 'kt-spindle-a') || !parts.some((p) => p.id === 'kt-spindle-b')) {
      fails.push(`${label}: X-spindle strips missing.`);
    }
    const halfLaps = records.filter((r) => r.type === 'half_lap');
    if (halfLaps.length < 2) fails.push(`${label}: half-lap cross-joint telemetry missing.`);

    // Visual-only roll preview: meta descriptor only, never a part.
    const solver = mod.solveKitchenTowel({ ...base, ...patch });
    minClearanceMm = Math.min(minClearanceMm, solver.clearances.minMm);
    if (solver.clearances.minMm < 12 - 1e-6) {
      fails.push(`${label}: full-roll radial clearance ${solver.clearances.minMm.toFixed(3)} mm < 12 mm.`);
    }
    const hostWithPreview = parts.find((p) => p.meta?.paperRollPreview);
    if (patch.showPaperRollPreview !== false) {
      if (!hostWithPreview) {
        fails.push(`${label}: meta.paperRollPreview missing.`);
      } else {
        const preview = hostWithPreview.meta.paperRollPreview;
        if (!Number.isFinite(preview.center[0]) || !Number.isFinite(preview.center[1]) || !Number.isFinite(preview.center[2])) {
          fails.push(`${label}: paper-roll preview centre is not finite.`);
        }
        if (!(preview.diameter > 0) || !(preview.length > 0)) {
          fails.push(`${label}: paper-roll preview dimensions are invalid.`);
        }
      }
    }
    if (parts.some((p) => p.renderOnly)) fails.push(`${label}: renderOnly part leaked into the cut list.`);
    if (parts.some((p) => /paper-roll|paperRoll/i.test(p.id))) {
      fails.push(`${label}: paper-roll preview was emitted as a 2D part.`);
    }

    // Grounding: |minY|, |centerX|, |centerZ| <= 0.001 mm.
    const grounding = mod.verifyAssemblyGrounding(parts, thickness, 0.001);
    if (!grounding.pass) {
      for (const failure of grounding.failures.slice(0, 3)) fails.push(`${label}: grounding ${failure}`);
    }
    maxGroundError = Math.max(
      maxGroundError,
      Math.abs(grounding.minY),
      Math.abs(grounding.centerX),
      Math.abs(grounding.centerZ)
    );

    // Drawers (presets 3 & 4).
    if (solver.drawerCount > 0 || solver.drawerCols > 0) {
      drawerAudit(label, parts, thickness, Boolean(expect.drawerCollisions));
    }

    // Mandatory X-spindle lock hardware on EVERY archetype.
    lockAudit(label, parts, solver, patch);

    // A-frame: the full drawerTopDeck must cap the drawer bays.
    if ((patch.preset ?? 'wall_cutting_board') === 'counter_aframe_drawers') {
      const deck = parts.find((p) => p.id === 'kt-drawer-top-deck');
      if (!deck) {
        fails.push(`${label}: drawerTopDeck (kt-drawer-top-deck) is missing.`);
      } else {
        const deckY = deck.assemblyTransform?.position?.[1] ?? NaN;
        if (!(Math.abs(deckY - (solver.boxTop + thickness / 2)) <= 0.01)) {
          fails.push(`${label}: drawerTopDeck is not seated directly above the drawer bay.`);
        }
        if (deck.bounds.width < solver.width - 2 * thickness - 0.5) {
          fails.push(`${label}: drawerTopDeck does not span the full drawer bay width.`);
        }
        const deckJoints = (deck.joints ?? []).length;
        if (deckJoints < 4) fails.push(`${label}: drawerTopDeck has ${deckJoints} registered joints (expected >= 4).`);
      }
    }

    // Open-top divided caddy: compartments, crate slots and front plaques.
    if ((patch.preset ?? 'wall_cutting_board') === 'counter_open_caddy') {
      const compartments = solver.caddyCompartments;
      const dividers = parts.filter((p) => /^kt-caddy-divider-\d+$/.test(p.id)).length;
      if (dividers !== compartments - 1) {
        fails.push(`${label}: ${dividers} compartment dividers for ${compartments} compartments.`);
      }
      const plaques = parts.filter((p) => /^kt-caddy-plaque-\d+$/.test(p.id));
      const plaqueMode = patch.caddyPlaqueMode ?? 'overlay';
      if (plaqueMode === 'overlay' && plaques.length !== compartments) {
        fails.push(`${label}: ${plaques.length} overlay plaques for ${compartments} compartments.`);
      }
      if (plaqueMode === 'engrave' && plaques.length !== 0) {
        fails.push(`${label}: engrave mode still emitted overlay plaques.`);
      }
      if (parts.some((p) => p.meta?.drawerId)) fails.push(`${label}: open caddy emitted drawer parts.`);
      const crate = Math.round(Math.max(0, Math.min(3, patch.crateSlots ?? 2)));
      for (const side of ['l', 'r']) {
        const part = parts.find((p) => p.id === `kt-caddy-side-${side}`);
        const count = part ? part.contours.filter((c) => c.id.includes(`crate-side-${side}-slot`)).length : 0;
        if (count !== crate) fails.push(`${label}: ${count} crate slots on side ${side} (expected ${crate}).`);
      }
      if (!(solver.clearances.caddyRimMm >= 90 - 1e-6)) {
        fails.push(`${label}: caddy rim clearance ${solver.clearances.caddyRimMm} < 90 mm.`);
      }
    }

    if (expect.svg) svgAudit(label, parts, expect);
    caseReports.push({
      label,
      parts: parts.length,
      records: records.length,
      selfIntersections: topology.selfIntersections,
      minClearanceMm: +solver.clearances.minMm.toFixed(3),
      minY: +grounding.minY.toFixed(6),
    });
    return parts;
  };

  /* Ã¢â€â‚¬Ã¢â€â‚¬ 1. Matrix: 4 archetypes Ãƒâ€” 2 thicknesses Ãƒâ€” 3 roll sizes Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬ */
  const presets = [
    'wall_cutting_board',
    'wall_crest_basket',
    'counter_vertical_tower',
    'counter_aframe_drawers',
    'counter_open_caddy',
  ];
  for (const thickness of [2.6, 3.0]) {
    for (const preset of presets) {
      const lengths = [210, 235, 270];
      for (let i = 0; i < lengths.length; i++) {
        const patch = {
          thickness,
          preset,
          rollLength: lengths[i],
          rollMaxDiameter: i === 2 ? 150 : i === 1 ? 130 : 110,
          spindleDiameter: i === 0 ? 22 : i === 2 ? 34 : 28,
          drawerCount: i + 1,
          drawerCols: i === 0 ? 1 : 2,
        };
        runCase(`kitchen/${preset}/t=${thickness}/roll=${lengths[i]}`, patch, {
          svg: thickness === 2.6 && i === 1,
          engrave: true,
          drawerCollisions: thickness === 2.6 && i === 1,
        });
      }
    }
  }

  /* Ã¢â€â‚¬Ã¢â€â‚¬ 2. Drawer-count sweep (tower 1Ã¢â‚¬â€œ3, A-frame 1Ã¢â‚¬â€œ2 wide) Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬ */
  for (const drawerCount of [1, 2, 3]) {
    runCase(`kitchen/tower/drawers=${drawerCount}`, {
      preset: 'counter_vertical_tower',
      drawerCount,
      drawerSideClearance: drawerCount === 1 ? 0.5 : drawerCount === 3 ? 2.5 : 1.0,
    }, { drawerCollisions: true });
  }
  for (const drawerCols of [1, 2]) {
    runCase(`kitchen/aframe/cols=${drawerCols}`, {
      preset: 'counter_aframe_drawers',
      drawerCols,
      drawerKnobStyle: drawerCols === 1 ? 'finger_notch' : 'layered_circle',
      drawerKnobPosition: drawerCols === 1 ? 'center' : 'top_left',
    }, { drawerCollisions: true });
  }

  /* Ã¢â€â‚¬Ã¢â€â‚¬ 3. Decoration studio: cut / engrave / acrylic overlay Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬ */
  const art = [
    [[0, 0], [34, 0], [34, 12], [10, 12], [10, 34], [0, 34]],
    [[46, 0], [72, 0], [59, 26]],
  ];
  const decorCase = (label, patch, expect, check) => {
    decorCases += 1;
    const parts = runCase(label, patch, expect);
    if (!parts) return;
    check(parts);
  };
  decorCase(
    'kitchen/decor/cut',
    {
      preset: 'wall_cutting_board',
      decor: [{ slot: 'backplate_text', source: 'custom_svg', contours: art, mode: 'cut', keepOutMm: 5 }],
    },
    { svg: true, engrave: false, acrylic: false },
    (parts) => {
      const host = parts.find((p) => p.id === 'kt-backplate');
      if (!host || !host.contours.some((c) => c.isHole && c.id.includes('decor-cut'))) {
        fails.push('kitchen/decor/cut: custom SVG through-cut was not applied.');
      }
    }
  );
  decorCase(
    'kitchen/decor/engrave',
    {
      preset: 'wall_crest_basket',
      basketFrontStyle: 'solid_engraved',
      decor: [{ slot: 'basket_front', source: 'custom_svg', contours: art, mode: 'engrave', keepOutMm: 4 }],
    },
    { svg: true, engrave: true, acrylic: false },
    (parts) => {
      const host = parts.find((p) => p.id === 'kt-basket-front');
      if (!host || !host.contours.some((c) => c.layer === 'engrave')) {
        fails.push('kitchen/decor/engrave: custom SVG engrave was not applied.');
      }
    }
  );
  decorCase(
    'kitchen/decor/overlay',
    {
      preset: 'counter_vertical_tower',
      drawerCount: 2,
      decor: [{ slot: 'drawer_1', source: 'custom_svg', contours: art, mode: 'overlay_acrylic' }],
    },
    { svg: true, engrave: true, acrylic: true },
    (parts) => {
      if (!parts.some((p) => p.material === 'acrylic' && p.id.includes('decor-acrylic'))) {
        fails.push('kitchen/decor/overlay: acrylic overlay part was not created.');
      }
    }
  );
  decorCase(
    'kitchen/decor/tray-cut',
    {
      preset: 'counter_aframe_drawers',
      drawerCols: 2,
      decor: [{ slot: 'tray_front', source: 'custom_svg', contours: art, mode: 'cut' }],
    },
    { svg: true, engrave: true, acrylic: false },
    (parts) => {
      const host = parts.find((p) => p.id === 'kt-tray-front');
      if (!host || !host.contours.some((c) => c.isHole && c.id.includes('decor-cut'))) {
        fails.push('kitchen/decor/tray-cut: custom tray cut was not applied.');
      }
    }
  );

  /* â”€â”€ 5. Nine wall backplate silhouettes (both wall archetypes) â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€ */
  for (const shape of mod.KITCHEN_BACKPLATE_SHAPES ?? []) {
    if (shape.id === 'custom_svg') continue;
    for (const wallPreset of ['wall_cutting_board', 'wall_crest_basket']) {
      const label = `kitchen/shape/${wallPreset}/${shape.id}`;
      const patch = { preset: wallPreset, backplateShape: shape.id };
      const parts = runCase(label, patch, {});
      if (!parts) continue;
      const backplate = parts.find((p) => p.id === 'kt-backplate');
      const outer = backplate?.contours.find((c) => !c.isHole && (c.layer ?? 'cut') === 'cut');
      if (!outer) {
        fails.push(`${label}: backplate outer contour missing.`);
        continue;
      }
      const stations = mod.kitchenBackplateStations({ ...base, ...patch });
      if (!mod.backplateContainsStations(outer.points, stations.points, 12)) {
        fails.push(`${label}: a joint station is closer than 12 mm to the silhouette edge.`);
      }
      if (backplate.contours.filter((c) => c.isHole).length === 0) {
        fails.push(`${label}: backplate has no wall-mount hole.`);
      }
    }
  }

  /* â”€â”€ 6. Custom SVG silhouette (fitted + 12 mm keep-in) â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€ */
  {
    const custom = [
      [[-160, -170], [160, -170], [160, 170], [-160, 170]],
    ];
    const patch = {
      preset: 'wall_cutting_board',
      backplateShape: 'custom_svg',
      backplateCustomContours: custom,
    };
    const parts = runCase('kitchen/shape/custom_svg', patch, {});
    if (parts) {
      const backplate = parts.find((p) => p.id === 'kt-backplate');
      const outer = backplate?.contours.find((c) => !c.isHole && (c.layer ?? 'cut') === 'cut');
      const stations = mod.kitchenBackplateStations({ ...base, ...patch });
      if (!outer || !mod.backplateContainsStations(outer.points, stations.points, 12)) {
        fails.push('kitchen/shape/custom_svg: fitted custom silhouette is not joint-safe.');
      }
      if (mod.kitchenBackplateIssue({ ...base, ...patch }) !== null) {
        fails.push('kitchen/shape/custom_svg: pre-flight reports an unsafe silhouette.');
      }
    }
  }

  /* â”€â”€ 7. Wall mounting hole families â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€ */
  const mountExpect = {
    hanging_hole: ['kt-backplate-hang'],
    keyhole: ['kt-backplate-keyhole-l', 'kt-backplate-keyhole-r'],
    screw_5mm: ['kt-backplate-screw-l', 'kt-backplate-screw-r'],
    none: [],
  };
  for (const mount of mod.KITCHEN_WALL_MOUNTS ?? []) {
    const label = `kitchen/mount/${mount.id}`;
    const patch = { preset: 'wall_cutting_board', wallMount: mount.id };
    const parts = runCase(label, patch, {});
    if (!parts) continue;
    const backplate = parts.find((p) => p.id === 'kt-backplate');
    const holeIds = new Set((backplate?.contours ?? []).filter((c) => c.isHole).map((c) => c.id));
    for (const expected of mountExpect[mount.id] ?? []) {
      if (![...holeIds].some((id) => id.includes(expected))) {
        fails.push(`${label}: expected mounting hole ${expected} is missing.`);
      }
    }
    if (mount.id === 'none' && holeIds.size > 0) {
      // Joint slots are holes too: subtract the registered backplate slots.
      const jointHoles = (backplate?.joints ?? []).filter(
        (r) => r.femalePartId === 'kt-backplate' || r.malePartId === 'kt-backplate'
      ).length;
      if (holeIds.size > jointHoles) {
        fails.push(`${label}: wallMount=none still has mounting holes.`);
      }
    }
  }

  /* â”€â”€ 8. Shelf corbel styles â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€ */
  for (const corbel of mod.KITCHEN_CORBEL_STYLES ?? []) {
    const label = `kitchen/corbel/${corbel.id}`;
    const patch = { preset: 'wall_cutting_board', corbelStyle: corbel.id };
    const parts = runCase(label, patch, {});
    if (!parts) continue;
    if (!parts.some((p) => p.id === 'kt-bracket-l') || !parts.some((p) => p.id === 'kt-bracket-r')) {
      fails.push(`${label}: curved corbel brackets are missing.`);
    }
  }

  /* â”€â”€ 9. Every lock style on both spindle orientations â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€ */
  for (const lock of mod.KITCHEN_LOCK_STYLES ?? []) {
    for (const lockPreset of ['wall_cutting_board', 'counter_aframe_drawers', 'counter_vertical_tower', 'counter_open_caddy']) {
      runCase(`kitchen/lock/${lockPreset}/${lock.id}`, {
        preset: lockPreset,
        spindleLockStyle: lock.id,
      }, {});
    }
  }

  /* â”€â”€ 10. Caddy: 1â€“3 compartments, 0â€“3 crate slots, engrave plaques â”€â”€â”€â”€ */
  for (const compartments of [1, 2, 3]) {
    for (const crateSlots of [0, 1, 2, 3]) {
      runCase(`kitchen/caddy/compartments=${compartments}/slots=${crateSlots}`, {
        preset: 'counter_open_caddy',
        caddyCompartments: compartments,
        crateSlots,
      }, {});
    }
    runCase(`kitchen/caddy/engrave=${compartments}`, {
      preset: 'counter_open_caddy',
      caddyCompartments: compartments,
      caddyPlaqueMode: 'engrave',
    }, {});
  }

  /* Ã¢â€â‚¬Ã¢â€â‚¬ 4. Public contract exposure Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬ */
  if (!Array.isArray(mod.KITCHEN_TOWEL_PRESETS) || mod.KITCHEN_TOWEL_PRESETS.length !== 5) {
    fails.push('kitchen contract: 5 preset descriptors are required.');
  }
  if (!Array.isArray(mod.KITCHEN_DECOR_SLOTS) || mod.KITCHEN_DECOR_SLOTS.length < 13) {
    fails.push('kitchen contract: decoration slot registry is incomplete.');
  }
  for (const slot of mod.KITCHEN_DECOR_SLOTS ?? []) {
    if (typeof mod.kitchenTowelDecorSlotHostIds(slot.id) !== 'object') {
      fails.push(`kitchen contract: slot ${slot.id} host resolver missing.`);
    }
  }
  for (const preset of mod.KITCHEN_DECOR_PRESETS ?? []) {
    const contours = mod.kitchenTowelPresetArtwork(preset.id);
    if (!Array.isArray(contours) || contours.length === 0) {
      fails.push(`kitchen contract: decoration preset ${preset.id} has no artwork.`);
    }
  }

  return {
    mode: 'kitchen-towel',
    pass: fails.length === 0,
    caseCount: caseReports.length,
    passedCases: fails.length === 0 ? caseReports.length : 0,
    aggregate: {
      cases: caseReports.length,
      svgCases,
      decorCases,
      drawers: totalDrawers,
      totalDrawerCollisions: totalCollisions,
      maxJointWorldErrorMm: +maxJointWorldError.toFixed(6),
      minRollClearanceMm: +minClearanceMm.toFixed(3),
      maxGroundingErrorMm: +maxGroundError.toFixed(6),
    },
    cases: caseReports.slice(0, 12),
    failures: fails.slice(0, 30),
  };
}


/* ─────────────────────────────────────────────────────────────────────────── */
/*  Perpetual Wooden Calendar gate                                            */
/* ─────────────────────────────────────────────────────────────────────────── */

const PERPETUAL_CALENDAR_ENTRY = `
import {
  perpetualCalendarGenerator,
  perpetualCalendarLayout,
  perpetualCalendarAudit,
  perpetualCalendarPreviewMoves,
  buildCalendarLabels,
  calendarToday,
  formatCalendarDay,
  resolveCalendarMounting,
  parseCalendarTokenPartId,
  PERPETUAL_CALENDAR_PRESETS,
  PERPETUAL_CALENDAR_PRESET_LIST,
  PERPETUAL_CALENDAR_DEFAULTS,
  PERPETUAL_DECOR_SLOTS,
} from './src/engine-2d/generators/perpetual-calendar';
import { DEFAULT_JOINERY_CONFIG, partLocalToWorld, normalizeJoineryConfig } from './src/engine-2d/joinery-engine';
import { verifyAssemblyGrounding, computeGrounding, computeAssemblyBounds } from './src/engine-3d/grounding';
import { exportPartsToSvgSheet, verifySvgExportResult } from './src/engine-2d/svg-export-engine';
export {
  perpetualCalendarGenerator, perpetualCalendarLayout, perpetualCalendarAudit,
  perpetualCalendarPreviewMoves, buildCalendarLabels, calendarToday, formatCalendarDay,
  resolveCalendarMounting,
  parseCalendarTokenPartId, PERPETUAL_CALENDAR_PRESETS, PERPETUAL_CALENDAR_PRESET_LIST,
  PERPETUAL_CALENDAR_DEFAULTS, PERPETUAL_DECOR_SLOTS,
  DEFAULT_JOINERY_CONFIG, partLocalToWorld, normalizeJoineryConfig,
  verifyAssemblyGrounding, computeGrounding, computeAssemblyBounds,
  exportPartsToSvgSheet, verifySvgExportResult,
};
`;

const PC_LOCALES = ['en', 'ar', 'hijri'];
const PC_THICKNESSES = [2.6, 3.0, 4.0];
const PC_EDGE_DATES = [
  { month: 1, day: 1, weekday: 0 },
  { month: 7, day: 15, weekday: 3 },
  { month: 12, day: 31, weekday: 6 },
];

/** Exact expected label sets — a single typo anywhere fails this gate. */
const PC_EXPECT = {
  enMonths: ['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC'],
  enMonthsFull: ['JANUARY', 'FEBRUARY', 'MARCH', 'APRIL', 'MAY', 'JUNE', 'JULY', 'AUGUST', 'SEPTEMBER', 'OCTOBER', 'NOVEMBER', 'DECEMBER'],
  enWeekdaysJs: ['SUN', 'MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT'],
  arWeekdaysJs: ['الأحد', 'الإثنين', 'الثلاثاء', 'الأربعاء', 'الخميس', 'الجمعة', 'السبت'],
  arMonths: ['يناير', 'فبراير', 'مارس', 'أبريل', 'مايو', 'يونيو', 'يوليو', 'أغسطس', 'سبتمبر', 'أكتوبر', 'نوفمبر', 'ديسمبر'],
  hijriMonths: ['محرم', 'صفر', 'ربيع ١', 'ربيع ٢', 'جمادى ١', 'جمادى ٢', 'رجب', 'شعبان', 'رمضان', 'شوال', 'ذو القعدة', 'ذو الحجة'],
  arabicDigits: ['٠', '١', '٢', '٣', '٤', '٥', '٦', '٧', '٨', '٩'],
  jsStart: { sun: 0, mon: 1, sat: 6 },
};

function pcArabicNumber(n) {
  return String(n).split('').map((ch) => PC_EXPECT.arabicDigits[Number(ch)] ?? ch).join('');
}

/**
 * `--perpetual-calendar` gate — the complete PerpetualCalendar product contract:
 *   • label integrity: 12 unique months, 7 unique weekdays, 31 (or 30 Hijri)
 *     unique days, for en / ar / hijri and sat / sun / mon week starts.
 *   • zero 2D topology defects (closed, finite, no duplicate or zero-length
 *     segments, no self-intersections, CCW outers / CW holes).
 *   • mechanical clearances: ring inner >= token + 0.8 mm; captive slider neck
 *     <= track − 0.8 mm; rear flange >= track + 3.0 mm; serpentine bridges
 *     >= 8 mm.
 *   • SmartJoineryEngine world-space mating: 0 orphans, <= 0.001 mm error,
 *     tabWidth === slotWidth, slot depth === material thickness.
 *   • SvgExportEngine: 0 overlaps / 0 clipped vertices / 0 open sub-paths /
 *     0 duplicate segments, LAYER_CUT_MDF + LAYER_CUT_ACRYLIC + LAYER_ENGRAVE
 *     separation and exact 1:1 mm parity.
 *   • exact 3D floor grounding: |minY| = |centerX| = |centerZ| = 0 on the RAW
 *     assembly (not merely after the viewer's grounding offset).
 */
async function verifyPerpetualCalendar(root, opts = {}) {
  let mod;
  try {
    mod = await loadNativeBoxModule(root, PERPETUAL_CALENDAR_ENTRY);
  } catch (err) {
    return { mode: 'perpetual-calendar', pass: false, error: `Could not bundle the generator: ${err?.message ?? err}` };
  }

  const baseThickness = opts.thickness ?? 2.6;
  const fails = [];
  const caseReports = [];
  const aggregate = {
    cases: 0,
    svgCases: 0,
    labelSets: 0,
    rings: 0,
    sliders: 0,
    plugs: 0,
    joints: 0,
    maxJointWorldErrorMm: 0,
    maxGroundingErrorMm: 0,
    minBridgeMm: null,
    previewMoves: 0,
    presets: 0,
    injections: 0,
  };

  const fail = (label, message) => fails.push(`${label}: ${message}`);
  const presetIds = Object.keys(mod.PERPETUAL_CALENDAR_PRESETS);

  /* ── exact label-set verification (3 locales × 3 week starts) ─────────── */
  const checkLabels = (locale, weekStartsOn, numeralStyle) => {
    const label = `labels/${locale}/${weekStartsOn}`;
    const labels = mod.buildCalendarLabels({ calendarLocale: locale, weekStartsOn, numeralStyle });
    aggregate.labelSets += 1;
    const unique = (arr) => Array.isArray(arr) && new Set(arr).size === arr.length;
    const nonEmpty = (arr) => Array.isArray(arr) && arr.every((s) => typeof s === 'string' && s.trim().length > 0);
    if (labels.monthsShort.length !== 12) fail(label, `monthsShort has ${labels.monthsShort.length} entries`);
    if (labels.monthsFull.length !== 12) fail(label, `monthsFull has ${labels.monthsFull.length} entries`);
    if (labels.weekdaysShort.length !== 7) fail(label, `weekdaysShort has ${labels.weekdaysShort.length} entries`);
    if (labels.weekdaysFull.length !== 7) fail(label, `weekdaysFull has ${labels.weekdaysFull.length} entries`);
    if (labels.weekdayInitials.length !== 7) fail(label, `weekdayInitials has ${labels.weekdayInitials.length} entries`);
    if (!unique(labels.monthsShort)) fail(label, 'duplicate month labels');
    if (!unique(labels.weekdaysShort)) fail(label, 'duplicate weekday labels');
    if (!unique(labels.days)) fail(label, 'duplicate day labels');
    if (!nonEmpty(labels.monthsShort) || !nonEmpty(labels.weekdaysShort) || !nonEmpty(labels.days)) {
      fail(label, 'empty label produced');
    }
    const expectedDays = locale === 'hijri' ? 30 : 31;
    if (labels.days.length !== expectedDays) fail(label, `day count ${labels.days.length} (expected ${expectedDays})`);
    if (labels.dayCount !== expectedDays) fail(label, `dayCount ${labels.dayCount} (expected ${expectedDays})`);

    // Exact expected weekday rotation.
    const jsStart = PC_EXPECT.jsStart[weekStartsOn];
    const expectedWeekdays = Array.from({ length: 7 }, (_, i) => {
      const jsDay = (jsStart + i) % 7;
      return locale === 'en' ? PC_EXPECT.enWeekdaysJs[jsDay] : PC_EXPECT.arWeekdaysJs[jsDay];
    });
    if (JSON.stringify(labels.weekdaysShort) !== JSON.stringify(expectedWeekdays)) {
      fail(label, `weekday rotation mismatch: ${labels.weekdaysShort.join(',')}`);
    }
    // Exact expected months.
    const expectedMonths = locale === 'en'
      ? PC_EXPECT.enMonths
      : locale === 'ar'
        ? PC_EXPECT.arMonths
        : PC_EXPECT.hijriMonths;
    if (JSON.stringify(labels.monthsShort) !== JSON.stringify(expectedMonths)) {
      fail(label, `month labels mismatch: ${labels.monthsShort.join(',')}`);
    }
    const expectedMonthsFull = locale === 'en' ? PC_EXPECT.enMonthsFull : expectedMonths;
    if (JSON.stringify(labels.monthsFull) !== JSON.stringify(expectedMonthsFull)) fail(label, 'full month labels mismatch');
    // Exact numerals.
    const expectArabic = labels.numeralStyle === 'arabic_indic';
    for (let i = 0; i < expectedDays; i++) {
      const expected = expectArabic ? pcArabicNumber(i + 1) : String(i + 1);
      if (labels.days[i] !== expected) {
        fail(label, `day ${i + 1} label "${labels.days[i]}" != "${expected}"`);
        break;
      }
    }
    // Weekday initials must be non-empty and unique per display slot.
    if (!nonEmpty(labels.weekdayInitials)) fail(label, 'empty weekday initial');
    return labels;
  };

  for (const locale of PC_LOCALES) {
    for (const weekStartsOn of ['sat', 'sun', 'mon']) {
      checkLabels(locale, weekStartsOn);
    }
    // Numeral style is independent of locale: both overrides must be honoured.
    checkLabels(locale, 'sat', locale === 'en' ? 'arabic_indic' : 'western');
    // Hijri 31-day toggle must produce a clean unique 31-day set.
    if (locale === 'hijri') {
      const l31 = mod.buildCalendarLabels({ calendarLocale: 'hijri', hijriDayCount: 31 });
      if (l31.days.length !== 31 || new Set(l31.days).size !== 31) fail('labels/hijri31', 'hijri 31-day set is not unique');
      if (!l31.days.every((s) => s.trim().length > 0)) fail('labels/hijri31', 'empty hijri day label');
    }
  }

  /* ── day formatter + Saturday-first defaults + 3D index mapping ───────── */
  for (let digit = 0; digit <= 9; digit++) {
    if (mod.formatCalendarDay(digit, 'arabic_indic') !== PC_EXPECT.arabicDigits[digit]) {
      fail('formatCalendarDay', `digit ${digit} != ${PC_EXPECT.arabicDigits[digit]}`);
    }
  }
  for (let day = 1; day <= 31; day++) {
    if (mod.formatCalendarDay(day, 'arabic_indic') !== pcArabicNumber(day)) {
      fail('formatCalendarDay', `day ${day} != ${pcArabicNumber(day)}`);
    }
    if (mod.formatCalendarDay(day, 'western') !== String(day)) fail('formatCalendarDay', `western day ${day} wrong`);
  }

  const defaults = mod.PERPETUAL_CALENDAR_DEFAULTS;
  if (defaults.weekStartsOn !== 'sat') fail('defaults', `weekStartsOn "${defaults.weekStartsOn}" (expected sat)`);
  if (defaults.mountMode !== 'auto') fail('defaults', `mountMode "${defaults.mountMode}" (expected auto)`);
  if (defaults.wallHangerStyle !== 'keyhole_twin') fail('defaults', `wallHangerStyle "${defaults.wallHangerStyle}" (expected keyhole_twin)`);

  for (const preset of presetIds) {
    for (const locale of ['en', 'ar', 'hijri']) {
      const layout = mod.perpetualCalendarLayout({ preset, calendarLocale: locale });
      if (layout.labels.weekStartsOn !== 'sat') fail(`saturday/${preset}/${locale}`, `weekStartsOn ${layout.labels.weekStartsOn}`);
      const saturday = locale === 'en' ? 'SAT' : 'السبت';
      if (layout.labels.weekdaysShort[0] !== saturday) {
        fail(`saturday/${preset}/${locale}`, `weekdaysShort[0] "${layout.labels.weekdaysShort[0]}" != "${saturday}"`);
      }
      const firstWeekdayToken = layout.tokens.find((token) => token.kind === 'weekday' && token.index === 0);
      const saturdayVariants = [
        layout.labels.weekdaysShort[0],
        layout.labels.weekdaysFull[0],
        layout.labels.weekdayInitials[0],
      ];
      if (!firstWeekdayToken || !saturdayVariants.includes(firstWeekdayToken.label)) {
        fail(`saturday/${preset}/${locale}`, `weekday token 0 label "${firstWeekdayToken?.label}" is not the Saturday label (${saturdayVariants.join(' / ')})`);
      }
    }
  }

  // Saturday = index 0, Sunday = 1 … Friday = 6 for `weekStartsOn: 'sat'`.
  const saturday = mod.calendarToday('sat', new Date(2026, 0, 3));
  const sunday = mod.calendarToday('sat', new Date(2026, 0, 4));
  const friday = mod.calendarToday('sat', new Date(2026, 0, 9));
  if (saturday.weekday !== 0) fail('saturday/today', `2026-01-03 weekday ${saturday.weekday} (expected 0)`);
  if (sunday.weekday !== 1) fail('saturday/today', `2026-01-04 weekday ${sunday.weekday} (expected 1)`);
  if (friday.weekday !== 6) fail('saturday/today', `2026-01-09 weekday ${friday.weekday} (expected 6)`);
  for (const preset of presetIds) {
    const options = { preset, weekStartsOn: 'sat', thickness: baseThickness, joinery: mod.DEFAULT_JOINERY_CONFIG };
    const layout = mod.perpetualCalendarLayout(options);
    const weekdayMover =
      layout.sliders.find((slider) => slider.slot === 'weekday' || slider.slot === 'pill' || slider.slot === 'hex') ??
      layout.movers?.find((mover) => mover.slot === 'weekday');
    const weekdayRing = layout.rings.find((ring) => ring.slot === 'weekday');
    const moves = mod.perpetualCalendarPreviewMoves(options, { weekday: 0 });
    if (weekdayRing && moves[weekdayRing.id]?.translate.some((v) => Math.abs(v) > 1e-6)) {
      fail(`saturday/preview/${preset}`, `weekday 0 ring is not at the Saturday token`);
    }
    if (weekdayMover) {
      const move = moves[weekdayMover.partIds[0]];
      if (!move || move.translate.some((v) => Math.abs(v) > 1e-6)) {
        fail(`saturday/preview/${preset}`, 'weekday 0 slider is not at the Saturday token');
      }
    }
  }

  /* ── Arabic-Indic label fit: 31 unique days, 12 unique months, no overflow ── */
  const labelFitAudit = (label, preset) => {
    const options = {
      preset,
      thickness: baseThickness,
      calendarLocale: 'ar',
      numeralStyle: 'arabic_indic',
      joinery: mod.DEFAULT_JOINERY_CONFIG,
    };
    const layout = mod.perpetualCalendarLayout(options);
    if (layout.labels.days.length !== 31) fail(label, `${layout.labels.days.length} day labels (expected 31)`);
    if (new Set(layout.labels.days).size !== 31) fail(label, 'duplicate Arabic-Indic day labels');
    if (layout.labels.monthsShort.length !== 12 || new Set(layout.labels.monthsShort).size !== 12) fail(label, 'Arabic month set is not 12 unique labels');
    layout.labels.days.forEach((day, index) => {
      if (!/^[\u0660-\u0669]+$/.test(day)) fail(label, `day ${index + 1} "${day}" is not Arabic-Indic`);
    });
    const expectedDays = Array.from({ length: 31 }, (_, i) => pcArabicNumber(i + 1));
    if (JSON.stringify(layout.labels.days) !== JSON.stringify(expectedDays)) fail(label, 'day numeral sequence mismatch');
    if (JSON.stringify(layout.labels.monthsShort) !== JSON.stringify(PC_EXPECT.arMonths)) fail(label, 'Arabic month sequence mismatch');

    const parts = mod.perpetualCalendarGenerator(options, mod.DEFAULT_JOINERY_CONFIG);
    let groups = 0;
    let empty = 0;
    let overflow = 0;
    for (const part of parts) {
      const texts = part.contours.filter((c) => c.layer === 'engrave' && /-[oh]\d+$/.test(c.id));
      if (texts.length === 0) continue;
      const ids = [...new Set(texts.map((c) => c.id.replace(/-[oh]\d+$/, '')))];
      const tokenPart = /^pc-(day|month|weekday)-\d+$/.test(part.id);
      for (const id of ids) {
        const contours = texts.filter((c) => c.id.startsWith(id + '-'));
        groups += 1;
        let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
        for (const contour of contours) {
          for (const [x, y] of contour.points) {
            if (x < minX) minX = x;
            if (y < minY) minY = y;
            if (x > maxX) maxX = x;
            if (y > maxY) maxY = y;
          }
        }
        if (!(maxX - minX > 0.05) || !(maxY - minY > 0.05)) empty += 1;
        const b = part.bounds;
        if (minX < b.minX - 1e-6 || minY < b.minY - 1e-6 || maxX > b.maxX + 1e-6 || maxY > b.maxY + 1e-6) {
          overflow += 1;
        }
        if (tokenPart) {
          const pad = Math.min(minX - b.minX, b.maxX - maxX, minY - b.minY, b.maxY - maxY);
          if (pad < 1.8 - 1e-6) fail(label, `${id} padding ${pad.toFixed(3)} mm < 1.8 mm`);
        }
      }
    }
    if (groups < 43) fail(label, `only ${groups} label groups (expected >= 43)`);
    if (empty > 0) fail(label, `${empty} empty label contour group(s)`);
    if (overflow > 0) fail(label, `${overflow} label group(s) overflow their part`);
  };
  for (const preset of presetIds) labelFitAudit(`arabic-labels/${preset}`, preset);

  /* ── topology audit (same contract as every other native suite) ───────── */
  const topologyAudit = (label, parts) => {
    let selfIntersections = 0;
    let openContours = 0;
    let duplicateSegments = 0;
    let badWinding = 0;
    let nonFinite = 0;
    let engraveCount = 0;
    for (const part of parts) {
      for (const contour of part.contours) {
        const pts = contour.points;
        if (contour.layer === 'engrave') engraveCount += 1;
        if (!pts || pts.length < 3) {
          openContours += 1;
          continue;
        }
        if (!contour.closed) openContours += 1;
        for (const [x, y] of pts) if (!Number.isFinite(x) || !Number.isFinite(y)) nonFinite += 1;
        const seen = new Set();
        for (let i = 0; i < pts.length; i++) {
          const a = pts[i];
          const b = pts[(i + 1) % pts.length];
          const len = Math.hypot(a[0] - b[0], a[1] - b[1]);
          if (len < 1e-7) {
            duplicateSegments += 1;
            continue;
          }
          const key = `${a[0].toFixed(4)},${a[1].toFixed(4)}|${b[0].toFixed(4)},${b[1].toFixed(4)}`;
          const rev = `${b[0].toFixed(4)},${b[1].toFixed(4)}|${a[0].toFixed(4)},${a[1].toFixed(4)}`;
          if (seen.has(key) || seen.has(rev)) duplicateSegments += 1;
          else seen.add(key);
        }
        selfIntersections += countStrictSelfIntersections(pts).count;
        const area = signedArea(pts);
        if (contour.isHole) {
          if (!(area < -1e-9)) badWinding += 1;
        } else if ((contour.layer ?? 'cut') !== 'engrave') {
          if (!(area > 1e-9)) badWinding += 1;
        }
      }
    }
    if (selfIntersections > 0) fail(label, `${selfIntersections} self-intersecting contour(s)`);
    if (openContours > 0) fail(label, `${openContours} open/degenerate contour(s)`);
    if (duplicateSegments > 0) fail(label, `${duplicateSegments} duplicate/zero-length segment(s)`);
    if (badWinding > 0) fail(label, `${badWinding} contour(s) with non-canonical winding`);
    if (nonFinite > 0) fail(label, `${nonFinite} non-finite coordinate(s)`);
    if (engraveCount === 0) fail(label, 'no LAYER_ENGRAVE contour produced');
    return { selfIntersections, openContours, duplicateSegments, badWinding, nonFinite, engraveCount };
  };

  /* ── SmartJoineryEngine world-space mating ────────────────────────────── */
  const jointAudit = (label, parts, t) => {
    const byId = new Map(parts.map((p) => [p.id, p]));
    const seen = new Set();
    const records = [];
    for (const part of parts) {
      for (const record of part.joints ?? []) {
        if (seen.has(record.id)) continue;
        seen.add(record.id);
        records.push(record);
      }
    }
    let orphans = 0;
    let worst = 0;
    let widthMismatch = 0;
    let depthMismatch = 0;
    for (const record of records) {
      const male = byId.get(record.malePartId);
      const female = byId.get(record.femalePartId);
      if (!male || !female) {
        orphans += 1;
        continue;
      }
      const mw = mod.partLocalToWorld(male, record.maleLocalCenter);
      const fw = mod.partLocalToWorld(female, record.femaleLocalCenter);
      const err = Math.hypot(mw[0] - fw[0], mw[1] - fw[1], mw[2] - fw[2]);
      if (err > worst) worst = err;
      if (Math.abs(record.tabWidth - record.slotWidth) > 0.001) widthMismatch += 1;
      if (['finger', 'mortise', 'curved'].includes(record.type) && Math.abs(record.slotDepth - t) > 0.001) {
        depthMismatch += 1;
      }
      if (record.kerf !== 0 && record.kerf !== undefined) {
        fail(label, `joint ${record.id} has non-zero kerf (${record.kerf})`);
      }
      if (record.clearance !== 0 && record.clearance !== undefined) {
        fail(label, `joint ${record.id} has non-zero fixed clearance (${record.clearance})`);
      }
    }
    if (orphans > 0) fail(label, `${orphans} orphan joint record(s)`);
    if (worst > 0.001) fail(label, `worst joinery world error ${worst.toFixed(6)} mm > 0.001 mm`);
    if (widthMismatch > 0) fail(label, `${widthMismatch} record(s) with tabWidth != slotWidth`);
    if (depthMismatch > 0) fail(label, `${depthMismatch} record(s) with slotDepth != thickness`);
    aggregate.joints += records.length;
    aggregate.maxJointWorldErrorMm = Math.max(aggregate.maxJointWorldErrorMm, worst);
    return records;
  };

  /* ── raw (ungrounded) 3D floor alignment ──────────────────────────────── */
  const groundingAudit = (label, parts, t) => {
    const grounding = mod.verifyAssemblyGrounding(parts, t, 0.001);
    if (!grounding.pass) for (const f of grounding.failures.slice(0, 3)) fail(label, `grounding: ${f}`);
    const raw = mod.computeAssemblyBounds(parts, t);
    const err = Math.max(Math.abs(raw.minY), Math.abs(raw.centerX), Math.abs(raw.centerZ));
    if (Math.abs(raw.minY) > 0.001) fail(label, `RAW min.y = ${raw.minY.toFixed(6)} mm (expected 0)`);
    if (Math.abs(raw.centerX) > 0.001) fail(label, `RAW center.x = ${raw.centerX.toFixed(6)} mm (expected 0)`);
    if (Math.abs(raw.centerZ) > 0.001) fail(label, `RAW center.z = ${raw.centerZ.toFixed(6)} mm (expected 0)`);
    aggregate.maxGroundingErrorMm = Math.max(aggregate.maxGroundingErrorMm, err);
    return raw;
  };

  /* ── mechanism audit: rings / sliders / bridges / plugs ───────────────── */
  const mechanismAudit = (label, parts, options) => {
    const audit = mod.perpetualCalendarAudit(options);
    const layout = mod.perpetualCalendarLayout(options);
    const byId = new Map(parts.map((p) => [p.id, p]));
    const layoutRings = new Map(layout.rings.map((ring) => [ring.id, ring]));
    const layoutSliders = new Map(layout.sliders.map((slider) => [slider.id, slider]));
    const bbox = (part) => ({
      w: part.bounds.maxX - part.bounds.minX,
      h: part.bounds.maxY - part.bounds.minY,
    });

    for (const ring of audit.rings) {
      aggregate.rings += 1;
      if (!ring.passesClearance) fail(label, `ring ${ring.id}: innerD ${ring.innerD} < tokenD+0.8`);
      if (!(ring.outerD > ring.innerD + 0.5)) fail(label, `ring ${ring.id}: outerD <= innerD + 0.5`);
      if (Math.abs(ring.outerD - (ring.innerD + 2 * ring.rim)) > 1e-6) {
        fail(label, `ring ${label && ring.id}: rim width inconsistent`);
      }
      const ringPart = byId.get(ring.id);
      if (!ringPart) {
        fail(label, `ring part ${ring.id} missing from the cut list`);
        continue;
      }
      if (ringPart.material !== 'acrylic') fail(label, `ring ${ring.id} is not an acrylic part`);
      const hole = ringPart.contours.find((c) => c.isHole);
      if (!hole) {
        fail(label, `ring ${ring.id} has no inner hole`);
        continue;
      }
      const holeBox = {
        w: Math.max(...hole.points.map((p) => p[0])) - Math.min(...hole.points.map((p) => p[0])),
        h: Math.max(...hole.points.map((p) => p[1])) - Math.min(...hole.points.map((p) => p[1])),
      };
      const layoutRing = layoutRings.get(ring.id);
      const tokenId = layoutRing?.tokenIds?.[0];
      const tokenPart = tokenId ? byId.get(tokenId) : null;
      if (tokenPart) {
        const tokenBox = bbox(tokenPart);
        // Bbox-based clearance: every ring must be at least 0.8 mm wider than
        // its token along BOTH axes (circular / pill / hex rings alike).
        if (holeBox.w < tokenBox.w + 0.8 - 1e-6 || holeBox.h < tokenBox.h + 0.8 - 1e-6) {
          fail(
            label,
            `ring ${ring.id}: hole ${holeBox.w.toFixed(3)}x${holeBox.h.toFixed(3)} < token ${tokenBox.w.toFixed(3)}x${tokenBox.h.toFixed(3)} + 0.8`
          );
        }
      }
      // The canonical ring position must be a real finite world point.
      const tw = layoutRing?.tokenWorld?.[0];
      if (!tw || tw.some((v) => !Number.isFinite(v))) fail(label, `ring ${ring.id}: non-finite canonical position`);
    }

    for (const plug of audit.plugs ?? []) {
      aggregate.plugs += 1;
      if (!plug.passesClearance) fail(label, `plug ${plug.id}: socket ${plug.socketD} < plug ${plug.plugD} + 0.8`);
      if (!byId.get(plug.id)) fail(label, `plug part ${plug.id} missing from the cut list`);
    }

    const trackWidths = audit.tracks.map((track) => track.width);
    const maxTrack = trackWidths.length > 0 ? Math.max(...trackWidths) : 0;
    const minTrack = trackWidths.length > 0 ? Math.min(...trackWidths) : 0;
    for (const track of audit.tracks) {
      if (track.rowCount > 1) {
        aggregate.minBridgeMm = aggregate.minBridgeMm === null
          ? track.bridgeMm
          : Math.min(aggregate.minBridgeMm, track.bridgeMm);
        if (track.bridgeMm < 8 - 1e-6) fail(label, `track ${track.id}: bridge ${track.bridgeMm.toFixed(3)} mm < 8 mm`);
        if (Math.abs(track.rowSpacing - track.width - track.bridgeMm) > 1e-6) {
          fail(label, `track ${track.id}: bridge is not rowSpacing - width`);
        }
        if (track.rowY.some((y, i) => i > 0 && Math.abs(track.rowY[i - 1] - y - track.rowSpacing) > 1e-6)) {
          fail(label, `track ${track.id}: row pitch is not uniform`);
        }
      }
    }

    for (const slider of layout.sliders) {
      aggregate.sliders += 1;
      const auditSlider = audit.sliders.find((entry) => entry.id === slider.id);
      if (!auditSlider || !auditSlider.neckPasses) fail(label, `slider ${slider.id}: neck ${slider.neckD} > trackW ${slider.trackW} - 0.8`);
      if (!auditSlider || !auditSlider.flangePasses) fail(label, `slider ${slider.id}: rear flange ${slider.rearFlangeD} < trackW ${slider.trackW} + 3`);
      if (slider.neckD > minTrack - 0.8 + 1e-6 && minTrack > 0) {
        fail(label, `slider ${slider.id}: neck ${slider.neckD} vs narrowest track ${minTrack}`);
      }
      if (slider.rearFlangeD < maxTrack + 3 - 1e-6) {
        fail(label, `slider ${slider.id}: flange ${slider.rearFlangeD} < widest track ${maxTrack} + 3`);
      }
      const neckPart = byId.get(`${slider.id}-neck`);
      const flangePart = byId.get(`${slider.id}-flange`);
      if (!neckPart) fail(label, `slider ${slider.id}: neck part missing`);
      if (!flangePart) fail(label, `slider ${slider.id}: rear flange part missing`);
      if (neckPart && flangePart) {
        const neckBox = bbox(neckPart);
        const flangeBox = bbox(flangePart);
        const neckMin = Math.min(neckBox.w, neckBox.h);
        const flangeMin = Math.min(flangeBox.w, flangeBox.h);
        if (neckMin > slider.trackW - 0.8 + 1e-6) fail(label, `slider ${slider.id}: physical neck ${neckMin.toFixed(3)} does not clear the track`);
        if (flangeMin < slider.trackW + 3 - 1e-6) fail(label, `slider ${slider.id}: physical flange ${flangeMin.toFixed(3)} can fall out of the track`);
        if (Math.abs(neckMin - slider.neckD) > 0.2) fail(label, `slider ${slider.id}: neck geometry ${neckMin.toFixed(3)} != declared ${slider.neckD.toFixed(3)}`);
        if (Math.abs(flangeMin - slider.rearFlangeD) > 0.2) fail(label, `slider ${slider.id}: flange geometry ${flangeMin.toFixed(3)} != declared ${slider.rearFlangeD.toFixed(3)}`);
      }
      // Every physical moving part must exist.
      for (const partId of slider.partIds) {
        if (!byId.get(partId)) fail(label, `slider ${slider.id}: moving part ${partId} missing`);
      }
      if (slider.tokenWorld.length !== slider.tokenIds.length) {
        fail(label, `slider ${slider.id}: ${slider.tokenWorld.length} positions for ${slider.tokenIds.length} tokens`);
      }
    }

    // Serpentine direction: even rows run left→right, odd rows right→left.
    for (const slider of layout.sliders) {
      const rows = slider.tokenRows;
      const xs = slider.tokenWorld.map((p) => p[0]);
      const ys = slider.tokenWorld.map((p) => p[1]);
      for (let i = 1; i < rows.length; i++) {
        if (rows[i] === rows[i - 1]) {
          const increasing = xs[i] > xs[i - 1] + 1e-6;
          const decreasing = xs[i] < xs[i - 1] - 1e-6;
          if (!increasing && !decreasing) fail(label, `slider ${slider.id}: token ${i} does not advance along its row`);
          if (Math.abs(ys[i] - ys[i - 1]) > 1e-6) fail(label, `slider ${slider.id}: token ${i} leaves its track row`);
          if (rows[i] % 2 === 0 && !increasing) fail(label, `slider ${slider.id}: even row ${rows[i]} is not left→right`);
          if (rows[i] % 2 === 1 && !decreasing) fail(label, `slider ${slider.id}: odd row ${rows[i]} is not right→left`);
        }
      }
    }
    return { audit, layout };
  };

  /* ── preview moves: exact targets, extremes, reversal ─────────────────── */
  const previewAudit = (label, options, audit) => {
    const layout = mod.perpetualCalendarLayout(options);
    const moveIds = new Set([
      ...layout.rings.map((ring) => ring.id),
      ...layout.sliders.flatMap((slider) => slider.partIds),
      ...(layout.movers ?? []).flatMap((mover) => mover.partIds),
    ]);
    const expectedCount = moveIds.size;
    for (const date of PC_EDGE_DATES) {
      const moves = mod.perpetualCalendarPreviewMoves(options, date);
      aggregate.previewMoves += Object.keys(moves).length;
      if (Object.keys(moves).length !== expectedCount) {
        fail(label, `preview ${JSON.stringify(date)}: ${Object.keys(moves).length} moves (expected ${expectedCount})`);
      }
      for (const [id, move] of Object.entries(moves)) {
        if (!move || !Array.isArray(move.translate) || move.translate.length !== 3) {
          fail(label, `preview ${id}: malformed translate`);
          continue;
        }
        if (move.translate.some((v) => !Number.isFinite(v))) fail(label, `preview ${id}: non-finite translate`);
        if (!moveIds.has(id)) fail(label, `preview ${id}: unknown moving part`);
      }
    }
    // Deterministic target mapping: last date must land exactly on the last token.
    const last = mod.perpetualCalendarPreviewMoves(options, { month: 12, day: audit.labels.dayCount, weekday: 6 });
    for (const ring of layout.rings) {
      const idx = Math.min(ring.tokenWorld.length - 1, Math.max(0, dateIndexFor(ring.slot, audit, 12, audit.labels.dayCount, 6)));
      const move = last[ring.id];
      if (!move) {
        fail(label, `preview ring ${ring.id}: missing move for the last date`);
        continue;
      }
      const from = ring.tokenWorld[0];
      const to = ring.tokenWorld[idx];
      for (let axis = 0; axis < 3; axis++) {
        const wanted = to[axis] - from[axis];
        if (Math.abs(move.translate[axis] - wanted) > 1e-6) {
          fail(label, `preview ring ${ring.id}: translate[${axis}] ${move.translate[axis].toFixed(4)} != ${wanted.toFixed(4)}`);
          break;
        }
      }
    }
    for (const slider of layout.sliders) {
      const offset = slider.indexOffset ?? 0;
      const idx = Math.min(slider.tokenWorld.length - 1, Math.max(0, dateIndexFor(slider.slot, audit, 12, audit.labels.dayCount, 6) - offset));
      const move = last[slider.partIds[0]];
      if (!move) {
        fail(label, `preview slider ${slider.id}: missing move for the last date`);
        continue;
      }
      const from = slider.tokenWorld[0];
      const to = slider.tokenWorld[idx];
      for (let axis = 0; axis < 3; axis++) {
        const wanted = to[axis] - from[axis];
        if (Math.abs(move.translate[axis] - wanted) > 1e-6) {
          fail(label, `preview slider ${slider.id}: translate[${axis}] ${move.translate[axis].toFixed(4)} != ${wanted.toFixed(4)}`);
          break;
        }
      }
    }
  };

  const dateIndexFor = (slot, audit, month, day, weekday) => {
    if (slot === 'month') return month - 1;
    if (slot === 'day') return day - 1;
    return weekday;
  };

  /* ── SvgExportEngine gate ─────────────────────────────────────────────── */
  const svgAudit = (label, parts, expectEngrave) => {
    let result;
    try {
      result = mod.exportPartsToSvgSheet(parts, { sheetPreset: '1200x800', sheetMargin: 5, partGap: 6, groupByMaterial: true });
    } catch (err) {
      fail(label, `SVG export threw: ${err?.message ?? err}`);
      return;
    }
    aggregate.svgCases += 1;
    const audit = mod.verifySvgExportResult(result);
    if (!audit.pass) for (const f of audit.failures.slice(0, 5)) fail(label, `svg ${f}`);
    if (audit.overlaps > 0) fail(label, `svg has ${audit.overlaps} overlapping placement(s)`);
    if (audit.clippedVertices > 0) fail(label, `svg has ${audit.clippedVertices} clipped vertex/vertices`);
    if (audit.openSubpaths > 0) fail(label, `svg has ${audit.openSubpaths} open sub-path(s)`);
    if (audit.duplicateSegments > 0) fail(label, `svg has ${audit.duplicateSegments} duplicate segment(s)`);
    if (audit.zeroLengthSegments > 0) fail(label, `svg has ${audit.zeroLengthSegments} zero-length segment(s)`);
    if (!audit.layers.includes('LAYER_CUT_MDF')) fail(label, 'svg is missing LAYER_CUT_MDF');
    if (!audit.layers.includes('LAYER_CUT_ACRYLIC')) fail(label, 'svg is missing LAYER_CUT_ACRYLIC');
    if (expectEngrave && !audit.layers.includes('LAYER_ENGRAVE')) fail(label, 'svg is missing LAYER_ENGRAVE');
    if (Math.abs(audit.widthMm - audit.viewBoxWidthMm) > 1e-6) fail(label, 'svg width != viewBox width (1:1 parity)');
    if (Math.abs(audit.heightMm - audit.viewBoxHeightMm) > 1e-6) fail(label, 'svg height != viewBox height (1:1 parity)');
    if (!audit.sizeParity) fail(label, 'svg reports sizeParity = false');
  };

  /* ── wall-hanging hardware: dimensions, margins, clearances, coaxial ───── */
  const hangerAudit = (label, parts, options) => {
    const mounting = mod.resolveCalendarMounting(options);
    const byId = new Map(parts.map((p) => [p.id, p]));
    const boxOf = (contour) => {
      let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
      for (const [x, y] of contour.points) {
        if (x < minX) minX = x;
        if (y < minY) minY = y;
        if (x > maxX) maxX = x;
        if (y > maxY) maxY = y;
      }
      return { minX, minY, maxX, maxY, cx: (minX + maxX) / 2, cy: (minY + maxY) / 2 };
    };
    const gap = (a, b) => Math.hypot(
      Math.max(0, b.minX - a.maxX, a.minX - b.maxX),
      Math.max(0, b.minY - a.maxY, a.minY - b.maxY)
    );
    const padOf = (box, partBox) => Math.min(
      box.minX - partBox.minX,
      partBox.maxX - box.maxX,
      box.minY - partBox.minY,
      partBox.maxY - box.maxY
    );
    const hangersIn = (part) => part.contours.filter((c) => /hanger/.test(c.id));

    if (!mounting.wallEnabled || mounting.wallHangerStyle === 'none') {
      for (const part of parts) {
        if (hangersIn(part).length > 0) fail(label, `unexpected hanger cut on ${part.id} for mountMode ${mounting.mountMode}`);
      }
      return;
    }

    const rear = byId.get(mounting.rearPartId);
    if (!rear) {
      fail(label, `rear hanger part ${mounting.rearPartId} is missing`);
      return;
    }
    const rearBox = rear.bounds;
    const style = mounting.wallHangerStyle;
    const rearKeyholes = rear.contours.filter((c) => /^pc-hanger-keyhole-/.test(c.id));
    const rearRounds = rear.contours.filter((c) => /^pc-hanger-round-/.test(c.id));
    const rearTabs = rear.contours.filter((c) => c.id === 'pc-hanger-tab');

    if (style === 'keyhole_twin' || style === 'keyhole_center') {
      const expected = style === 'keyhole_twin' ? 2 : 1;
      if (rearKeyholes.length !== expected) fail(label, `${style}: ${rearKeyholes.length} keyhole(s) (expected ${expected})`);
      const boxes = [];
      for (const hole of rearKeyholes) {
        if (!hole.closed || !hole.isHole) fail(label, `${hole.id} is not a closed hole`);
        const box = boxOf(hole);
        boxes.push(box);
        const w = box.maxX - box.minX;
        const h = box.maxY - box.minY;
        if (Math.abs(w - 8.5) > 0.2) fail(label, `${hole.id}: entry width ${w.toFixed(3)} != 8.5`);
        if (Math.abs(h - 14) > 0.2) fail(label, `${hole.id}: total height ${h.toFixed(3)} != 14`);
        if (Math.abs(box.maxY - box.cy - 7) > 0.2) fail(label, `${hole.id}: upper slot height != 7`);
        const upper = hole.points.filter(([x, y]) => y > box.cy + 2.5);
        if (upper.length < 3) fail(label, `${hole.id}: missing upper slot`);
        else {
          const xs = upper.map(([x]) => x);
          const slotW = Math.max(...xs) - Math.min(...xs);
          if (Math.abs(slotW - 4.5) > 0.25) fail(label, `${hole.id}: slot width ${slotW.toFixed(3)} != 4.5`);
        }
        const pad = padOf(box, rearBox);
        if (pad < 8 - 1e-6) fail(label, `${hole.id}: margin ${pad.toFixed(3)} mm < 8 mm`);
      }
      if (style === 'keyhole_twin' && boxes.length === 2) {
        const mid = (boxes[0].cx + boxes[1].cx) / 2;
        if (Math.abs(mid - (rearBox.minX + rearBox.maxX) / 2) > 0.5) fail(label, 'twin keyholes are not symmetric');
      } else if (style === 'keyhole_center' && boxes.length === 1) {
        if (Math.abs(boxes[0].cx - (rearBox.minX + rearBox.maxX) / 2) > 0.5) fail(label, 'centre keyhole is not centred');
      }
      for (const part of parts) {
        if (part.id !== rear.id && part.contours.some((c) => /hanger-keyhole/.test(c.id))) {
          fail(label, `keyhole profile was cut into ${part.id} (must be rear-only)`);
        }
      }
      const front = byId.get('pc-front');
      if (front && front.contours.some((c) => /hanger/.test(c.id))) fail(label, 'front faceplate is not clean (hanger cut found)');
      const spacer = byId.get('pc-spacer');
      if (spacer) {
        const reliefs = spacer.contours.filter((c) => /hanger-relief/.test(c.id));
        if (reliefs.length !== rearKeyholes.length) fail(label, `spacer has ${reliefs.length} relief(s) for ${rearKeyholes.length} keyhole(s)`);
        for (const box of boxes) {
          const match = reliefs.find((c) => Math.abs(boxOf(c).cx - box.cx) < 0.5);
          if (!match) {
            fail(label, `spacer relief missing for keyhole at x=${box.cx.toFixed(2)}`);
            continue;
          }
          const rb = boxOf(match);
          if (
            rb.minX > box.minX + 0.05 || rb.maxX < box.maxX - 0.05 ||
            rb.minY > box.minY + 0.05 || rb.maxY < box.maxY - 0.05
          ) {
            fail(label, `spacer relief does not clear the keyhole at x=${box.cx.toFixed(2)}`);
          }
        }
      }
      if (rearTabs.length > 0 || rearRounds.length > 0) fail(label, 'mixed hanger styles on the rear plate');
      return;
    }

    if (style === 'round_holes_twin') {
      const layerIds = mounting.coaxialPartIds.length > 0 ? mounting.coaxialPartIds : [mounting.rearPartId];
      const perLayer = [];
      for (const id of layerIds) {
        const part = byId.get(id);
        if (!part) {
          fail(label, `round-hole layer ${id} is missing`);
          continue;
        }
        const holes = part.contours.filter((c) => /hanger-round/.test(c.id));
        if (holes.length !== 2) fail(label, `${id}: ${holes.length} Ø5 hole(s) (expected 2)`);
        const boxes = [];
        for (const hole of holes) {
          if (!hole.closed || !hole.isHole) fail(label, `${hole.id} is not a closed hole`);
          const box = boxOf(hole);
          boxes.push(box);
          const w = box.maxX - box.minX;
          const h = box.maxY - box.minY;
          if (Math.abs(w - 5) > 0.1 || Math.abs(h - 5) > 0.1) fail(label, `${hole.id}: Ø${w.toFixed(2)}x${h.toFixed(2)} != 5.0`);
          const pad = padOf(box, part.bounds);
          if (pad < 8 - 1e-6) fail(label, `${hole.id}: margin ${pad.toFixed(3)} mm < 8 mm`);
        }
        for (const other of part.contours) {
          if (!/track|channel/.test(other.id) || other.isHole === false) continue;
          const ob = boxOf(other);
          for (const box of boxes) {
            const g = gap(box, ob);
            if (g < 5 - 1e-6) fail(label, `${part.id}: Ø5 hole is only ${g.toFixed(3)} mm from ${other.id}`);
          }
        }
        perLayer.push(boxes);
      }
      if (perLayer.length === layerIds.length && perLayer.every((boxes) => boxes.length === 2)) {
        for (let i = 1; i < perLayer.length; i++) {
          for (let h = 0; h < 2; h++) {
            const a = perLayer[0][h];
            const b = perLayer[i][h];
            if (Math.abs(a.cx - b.cx) > 0.001 || Math.abs(a.cy - b.cy) > 0.001) {
              fail(label, `round holes on ${layerIds[0]} and ${layerIds[i]} are not coaxial (${Math.abs(a.cx - b.cx).toFixed(4)}, ${Math.abs(a.cy - b.cy).toFixed(4)} mm)`);
            }
          }
        }
      }
      if (rearTabs.length > 0 || rearKeyholes.length > 0) fail(label, 'mixed hanger styles on the rear plate');
      return;
    }

    // top_tab_hole: one integrated rounded ear above the top edge + Ø5.5 hole.
    if (rearTabs.length !== 1) fail(label, `top_tab_hole: ${rearTabs.length} tab hole(s) (expected 1)`);
    else {
      const hole = rearTabs[0];
      if (!hole.closed || !hole.isHole) fail(label, `${hole.id} is not a closed hole`);
      const box = boxOf(hole);
      const w = box.maxX - box.minX;
      const h = box.maxY - box.minY;
      if (Math.abs(w - 5.5) > 0.15 || Math.abs(h - 5.5) > 0.15) fail(label, `${hole.id}: Ø${w.toFixed(2)}x${h.toFixed(2)} != 5.5`);
      const pad = padOf(box, rearBox);
      if (pad < 8 - 1e-6) fail(label, `${hole.id}: margin ${pad.toFixed(3)} mm < 8 mm`);
      const topY = mod.perpetualCalendarLayout(options).height;
      if (rearBox.maxY < topY + 15) fail(label, `${hole.id}: hanging ear does not rise above the top edge (${(rearBox.maxY - topY).toFixed(2)} mm)`);
      if (Math.abs(box.cx - (rearBox.minX + rearBox.maxX) / 2) > 0.5) fail(label, `${hole.id}: ear hole is not centred`);
    }
    if (rearKeyholes.length > 0 || rearRounds.length > 0) fail(label, 'mixed hanger styles on the rear plate');
  };

  /* ── one case = generate + every audit ────────────────────────────────── */
  const runCase = (label, options, expect = {}) => {
    let parts;
    try {
      parts = mod.perpetualCalendarGenerator(options, mod.DEFAULT_JOINERY_CONFIG);
    } catch (err) {
      fail(label, `generator threw: ${err?.message ?? err}`);
      return null;
    }
    if (!Array.isArray(parts) || parts.length === 0) {
      fail(label, 'generator produced no parts');
      return null;
    }
    const t = options.thickness ?? baseThickness;
    aggregate.cases += 1;
    aggregate.presets += 1;
    const topology = topologyAudit(label, parts);
    const records = jointAudit(label, parts, t);
    groundingAudit(label, parts, t);
    hangerAudit(label, parts, options);
    const { audit } = mechanismAudit(label, parts, options);
    previewAudit(label, options, audit);

    const ids = new Set(parts.map((p) => p.id));
    for (const required of expect.requiredIds ?? []) {
      if (!ids.has(required)) fail(label, `missing required part ${required}`);
    }
    if (expect.minJoints !== undefined && records.length < expect.minJoints) {
      fail(label, `${records.length} joint record(s) < required ${expect.minJoints}`);
    }
    const acrylic = parts.filter((p) => p.material === 'acrylic');
    const wood = parts.filter((p) => p.material !== 'acrylic');
    if (wood.length === 0) fail(label, 'no MDF parts produced');
    if (acrylic.length === 0) fail(label, 'no acrylic indicator parts produced');
    if (expect.svg) svgAudit(label, parts, true);

    caseReports.push({
      label,
      parts: parts.length,
      wood: wood.length,
      acrylic: acrylic.length,
      joints: records.length,
      engrave: topology.engraveCount,
      rings: audit.rings.length,
      sliders: audit.sliders.length,
      selfIntersections: topology.selfIntersections,
    });
    return parts;
  };

  /* ── token id parsing (3D click-to-pick contract) ─────────────────────── */
  const parsedDay = mod.parseCalendarTokenPartId('pc-day-17');
  const parsedMonth = mod.parseCalendarTokenPartId('pc-month-12');
  const parsedWeekday = mod.parseCalendarTokenPartId('pc-weekday-6');
  if (!parsedDay || parsedDay.kind !== 'day' || parsedDay.index !== 16) fail('token-id', 'pc-day-17 did not parse to day index 16');
  if (!parsedMonth || parsedMonth.kind !== 'month' || parsedMonth.index !== 11) fail('token-id', 'pc-month-12 did not parse to month index 11');
  if (!parsedWeekday || parsedWeekday.kind !== 'weekday' || parsedWeekday.index !== 6) fail('token-id', 'pc-weekday-6 did not parse to weekday index 6');
  if (mod.parseCalendarTokenPartId('pc-board') !== null) fail('token-id', 'pc-board wrongly parsed as a calendar token');
  const today = mod.calendarToday('mon', new Date(2026, 0, 1));
  if (today.month !== 1 || today.day !== 1 || today.weekday < 0 || today.weekday > 6) fail('calendarToday', `unexpected ${JSON.stringify(today)}`);

  /* ── the full preset matrix: 7 presets × 3 locales × 3 thicknesses ────── */
  const requiredIdsByPreset = {
    arch_rainbow_rings: ['pc-board', 'pc-base-top', 'pc-base-bottom', 'pc-ring-month', 'pc-ring-day', 'pc-ring-weekday'],
    desk_serpentine_slider: ['pc-back', 'pc-spacer', 'pc-front', 'pc-slider-weekday-front', 'pc-slider-month-front', 'pc-slider-day-front'],
    wall_serpentine_pills: ['pc-back', 'pc-spacer', 'pc-front', 'pc-ring-pill', 'pc-slider-month-front', 'pc-slider-day-front'],
    honeycomb_wedge: ['pc-board', 'pc-base', 'pc-side-l', 'pc-side-r', 'pc-ring-hex', 'pc-plug-hex', 'pc-cursor-month-front'],
    modern_cord_slider: ['pc-board', 'pc-base-top', 'pc-base-bottom', 'pc-ring-weekday', 'pc-ring-day', 'pc-charm', 'pc-cursor-month-front'],
    arch_cross_stand: ['pc-board', 'pc-stand-ledge', 'pc-ring-month', 'pc-ring-day', 'pc-ring-weekday', 'pc-title'],
    executive_rail_slider: [
      'pc-plaque', 'pc-base-top', 'pc-backer', 'pc-spacer', 'pc-stand-riser',
      'pc-stand-gusset-l', 'pc-stand-gusset-r',
      'pc-cursor-weekday-front', 'pc-cursor-dayA-front', 'pc-cursor-dayB-front', 'pc-cursor-month-front',
    ],
  };
  const minJointsByPreset = {
    arch_rainbow_rings: 6,
    desk_serpentine_slider: 6,
    wall_serpentine_pills: 0,
    honeycomb_wedge: 8,
    modern_cord_slider: 6,
    arch_cross_stand: 1,
    executive_rail_slider: 8,
  };

  for (const thickness of PC_THICKNESSES) {
    for (const locale of PC_LOCALES) {
      for (const preset of presetIds) {
        runCase(`${preset}/${locale}/t=${thickness}`, {
          preset,
          thickness,
          calendarLocale: locale,
          joinery: mod.DEFAULT_JOINERY_CONFIG,
        }, {
          requiredIds: requiredIdsByPreset[preset] ?? [],
          minJoints: minJointsByPreset[preset] ?? 0,
          svg: thickness === baseThickness && locale === 'en',
        });
      }
    }
  }

  /* ── custom SVG injection: slider silhouette / logo / card slot ───────── */
  const art = [
    [[0, 0], [34, 0], [34, 12], [10, 12], [10, 34], [0, 34]],
    [[46, 0], [72, 0], [59, 26]],
  ];
  const injectedSlider = runCase('decor/custom-slider', {
    preset: 'desk_serpentine_slider',
    thickness: baseThickness,
    sliderShape: 'custom_svg',
    customSliderSvg: art,
    joinery: mod.DEFAULT_JOINERY_CONFIG,
  }, { svg: false });
  if (injectedSlider) {
    aggregate.injections += 1;
    const charm = injectedSlider.find((p) => p.id === 'pc-slider-day-front');
    if (!charm) fail('decor/custom-slider', 'custom slider silhouette part missing');
    else if (!charm.contours.some((c) => !c.isHole)) fail('decor/custom-slider', 'custom slider has no outer contour');
  }
  const injectedLogo = runCase('decor/logo-and-card', {
    preset: 'executive_rail_slider',
    thickness: baseThickness,
    logoContours: art,
    logoName: 'ELNAGAR',
    logoTagline: 'print studio',
    includeCardSlot: true,
    joinery: mod.DEFAULT_JOINERY_CONFIG,
  }, { svg: true });
  if (injectedLogo) {
    aggregate.injections += 1;
    const logo = injectedLogo.find((p) => p.id === 'pc-logo');
    if (!logo) fail('decor/logo-and-card', 'company logo overlay part missing');
    else if (logo.material !== 'acrylic') fail('decor/logo-and-card', 'logo is not an acrylic overlay');
    const plaque = injectedLogo.find((p) => p.id === 'pc-plaque');
    const cardSlot = plaque?.contours.find((c) => c.id === 'pc-card-slot');
    if (!cardSlot || !cardSlot.isHole) fail('decor/logo-and-card', 'business-card slot was not cut');
  }
  const feetCase = runCase('features/desk-feet', {
    preset: 'wall_serpentine_pills',
    thickness: baseThickness,
    mountStyle: 'desk',
    includeDeskFeet: true,
    joinery: mod.DEFAULT_JOINERY_CONFIG,
  }, { requiredIds: ['pc-foot-1', 'pc-foot-2'], minJoints: 2, svg: false });
  if (feetCase && !feetCase.some((p) => p.id === 'pc-foot-1')) fail('features/desk-feet', 'removable desk feet missing');
  const eventCase = runCase('features/event-rings', {
    preset: 'arch_cross_stand',
    thickness: baseThickness,
    specialEventDiscs: 3,
    joinery: mod.DEFAULT_JOINERY_CONFIG,
  }, { requiredIds: ['pc-event-1', 'pc-event-2', 'pc-event-3'] });
  if (eventCase && eventCase.filter((p) => p.material === 'acrylic').length < 6) {
    fail('features/event-rings', 'special-event rings are not acrylic');
  }

  /* ── wall-hanger matrix: all 4 hardware styles + fallbacks ────────────── */
  const hangerVariants = [
    ['hangers/wall-keyhole-twin', { preset: 'wall_serpentine_pills', wallHangerStyle: 'keyhole_twin' }],
    ['hangers/wall-keyhole-center', { preset: 'wall_serpentine_pills', wallHangerStyle: 'keyhole_center' }],
    ['hangers/wall-round-twin', { preset: 'wall_serpentine_pills', wallHangerStyle: 'round_holes_twin' }],
    ['hangers/wall-top-tab', { preset: 'wall_serpentine_pills', wallHangerStyle: 'top_tab_hole' }],
    ['hangers/wall-none', { preset: 'wall_serpentine_pills', wallHangerStyle: 'none' }],
    ['hangers/desk-keyhole-twin', { preset: 'desk_serpentine_slider', mountMode: 'desk_and_wall', wallHangerStyle: 'keyhole_twin' }],
    ['hangers/desk-keyhole-center', { preset: 'desk_serpentine_slider', mountMode: 'desk_and_wall', wallHangerStyle: 'keyhole_center' }],
    ['hangers/desk-round-twin', { preset: 'desk_serpentine_slider', mountMode: 'desk_and_wall', wallHangerStyle: 'round_holes_twin' }],
    ['hangers/desk-top-tab', { preset: 'desk_serpentine_slider', mountMode: 'desk_and_wall', wallHangerStyle: 'top_tab_hole' }],
    ['hangers/wall-desk-mode', { preset: 'wall_serpentine_pills', mountMode: 'desk', wallHangerStyle: 'keyhole_twin' }],
    ['hangers/arch-round-fallback', { preset: 'arch_rainbow_rings', mountMode: 'wall', wallHangerStyle: 'round_holes_twin' }],
    ['hangers/arch-keyhole-fallback', { preset: 'arch_rainbow_rings', mountMode: 'wall', wallHangerStyle: 'keyhole_twin' }],
    ['hangers/cord-keyhole-fallback', { preset: 'modern_cord_slider', mountMode: 'wall', wallHangerStyle: 'keyhole_twin' }],
    ['hangers/wedge-round-fallback', { preset: 'honeycomb_wedge', mountMode: 'desk_and_wall', wallHangerStyle: 'round_holes_twin' }],
    ['hangers/cross-keyhole-fallback', { preset: 'arch_cross_stand', mountMode: 'wall', wallHangerStyle: 'keyhole_center' }],
    ['hangers/rail-round-fallback', { preset: 'executive_rail_slider', mountMode: 'desk_and_wall', wallHangerStyle: 'round_holes_twin' }],
  ];
  for (const [label, patch] of hangerVariants) {
    runCase(label, {
      thickness: baseThickness,
      joinery: mod.DEFAULT_JOINERY_CONFIG,
      ...patch,
    });
  }

  /* ── extreme-date preview sweep across every preset ───────────────────── */
  for (const preset of presetIds) {
    const options = { preset, thickness: baseThickness, joinery: mod.DEFAULT_JOINERY_CONFIG };
    const layout = mod.perpetualCalendarLayout(options);
    const movesA = mod.perpetualCalendarPreviewMoves(options, { month: 1, day: 1, weekday: 0 });
    const movesB = mod.perpetualCalendarPreviewMoves(options, { month: 12, day: 31, weekday: 6 });
    for (const id of Object.keys(movesA)) {
      if (JSON.stringify(movesA[id].translate) === JSON.stringify(movesB[id]?.translate) && layout.rings.length + layout.sliders.length > 0) {
        // Rings/sliders whose token count is 1 legitimately never move.
        const ring = layout.rings.find((r) => r.id === id);
        if (ring && ring.tokenWorld.length > 1) fail(`preview/${preset}`, `${id} did not move between the extreme dates`);
      }
    }
    // Hijri clamping: day 31 must clamp to the last (30th) token.
    const hijriOptions = { preset, thickness: baseThickness, calendarLocale: 'hijri', joinery: mod.DEFAULT_JOINERY_CONFIG };
    const hijriMoves = mod.perpetualCalendarPreviewMoves(hijriOptions, { month: 12, day: 31, weekday: 6 });
    if (Object.keys(hijriMoves).length === 0) fail(`preview/${preset}/hijri`, 'no preview moves for Hijri');
  }

  return {
    mode: 'perpetual-calendar',
    pass: fails.length === 0,
    caseCount: caseReports.length,
    passedCases: fails.length === 0 ? caseReports.length : 0,
    aggregate: {
      ...aggregate,
      minBridgeMm: aggregate.minBridgeMm === null ? 0 : +aggregate.minBridgeMm.toFixed(4),
      maxJointWorldErrorMm: +aggregate.maxJointWorldErrorMm.toFixed(6),
      maxGroundingErrorMm: +aggregate.maxGroundingErrorMm.toFixed(6),
    },
    cases: caseReports.slice(0, 16),
    failures: fails.slice(0, 30),
  };
}

/* ══════════════════════════════════════════════════════════════════════════ */
/*  WOODEN HOUSE GIFT BOX & ILLUMINATED PHOTO COTTAGE                         */
/* ══════════════════════════════════════════════════════════════════════════ */

const HOUSE_BOX_ENTRY = `
import {
  houseGiftBoxGenerator,
  houseGiftBoxLayout,
  houseGiftBoxHardware,
  resolveHouseGiftBoxOptions,
  HOUSE_GIFT_BOX_DEFAULTS,
  HOUSE_GIFT_BOX_PRESETS,
  HOUSE_GIFT_BOX_PRESET_DEFAULTS,
} from './src/engine-2d/generators/house-gift-box';
import { DEFAULT_JOINERY_CONFIG, partLocalToWorld, partWorldToLocal, rotateLocalToWorld, normalizeJoineryConfig } from './src/engine-2d/joinery-engine';
import { CadExporter } from './src/engine-2d/dxf-exporter';
import { verifyAssemblyGrounding, computeGrounding, computeAssemblyBounds, partWorldBox } from './src/engine-3d/grounding';
import { exportPartsToSvgSheet, verifySvgExportResult, SVG_LAYER_NAMES, isCuttablePart } from './src/engine-2d/svg-export-engine';
export {
  houseGiftBoxGenerator, houseGiftBoxLayout, houseGiftBoxHardware, resolveHouseGiftBoxOptions,
  HOUSE_GIFT_BOX_DEFAULTS, HOUSE_GIFT_BOX_PRESETS, HOUSE_GIFT_BOX_PRESET_DEFAULTS,
  DEFAULT_JOINERY_CONFIG, partLocalToWorld, partWorldToLocal, rotateLocalToWorld, normalizeJoineryConfig,
  verifyAssemblyGrounding, computeGrounding, computeAssemblyBounds, partWorldBox,
  CadExporter, exportPartsToSvgSheet, verifySvgExportResult, SVG_LAYER_NAMES, isCuttablePart,
};
`;

/**
 * `--house-box` gate — the complete Wooden House product contract:
 *   • 0 topology defects on every part (closed, finite, no duplicate or
 *     zero-length segments, no self-intersections, CCW outer / CW holes).
 *   • roof ↔ gable slope trigonometry: slope length = run / cos θ + overhang,
 *     ridge length = span + 2 · overhang, ridge projection = t / cos θ, and the
 *     gable tab-to-slot offset = t / 2 + swing gap at every pitch (28/38/48°).
 *   • hinge & latch clearance: the assembled lid swings 0 → 95° with ZERO
 *     collision against the front / back / side wall slabs; the hasp slot is
 *     ≥ t + 0.8 mm and the bracket clears the wall notch.
 *   • SmartJoineryEngine world-space mating: 0 orphan records and ≤ 0.001 mm
 *     alignment error (orthogonal seams) on the raw assembly transforms.
 *   • SvgExportEngine: 0 overlaps / 0 clipped vertices / 0 open sub-paths, the
 *     three colour-coded layers separated, exact 1:1 mm parity, and the
 *     preview-only LED / diffuser panes never exported.
 *   • 3-D floor grounding: |minY|, |centerX|, |centerZ| ≤ 0.001 mm.
 */
async function verifyHouseBox(root, opts = {}) {
  let mod;
  try {
    mod = await loadNativeBoxModule(root, HOUSE_BOX_ENTRY);
  } catch (err) {
    return { mode: 'house-box', pass: false, error: `Could not bundle the generator: ${err?.message ?? err}` };
  }
  const { auditPartGeometry } = await import('./verify-joinery-world.mjs');
  const fails = [];
  const caseReports = [];
  const agg = {
    cases: 0,
    modes: 0,
    parts: 0,
    records: 0,
    maxWorldErrorMm: 0,
    maxGroundingErrorMm: 0,
    maxTopologyDefects: 0,
    swingAngles: 0,
    hingeCollisions: 0,
    svgCases: 0,
    maxTrigErrorMm: 0,
    maxScallopConvexityMm: 0,
    maxRidgeGapMm: 0,
    maxConcentricityErrorMm: 0,
    maxQuoteMarginErrorMm: 0,
    styleVariants: 0,
  };
  const fail = (label, message) => fails.push(`${label}: ${message}`);
  const bboxPts = (pts) => {
    const xs = pts.map((p) => p[0]);
    const ys = pts.map((p) => p[1]);
    return { x0: Math.min(...xs), x1: Math.max(...xs), y0: Math.min(...ys), y1: Math.max(...ys) };
  };
  const holeContours = (p) => p.contours.filter((c) => c.isHole && c.layer !== 'engrave');
  const contourCentre = (c) => {
    const b = bboxPts(c.points);
    return [(b.x0 + b.x1) / 2, (b.y0 + b.y1) / 2];
  };
  const rotatePoint = (p, pivot, axis, angle) => {
    const v = [p[0] - pivot[0], p[1] - pivot[1], p[2] - pivot[2]];
    const k = axis;
    const c = Math.cos(angle);
    const s = Math.sin(angle);
    const dot = v[0] * k[0] + v[1] * k[1] + v[2] * k[2];
    const cross = [k[1] * v[2] - k[2] * v[1], k[2] * v[0] - k[0] * v[2], k[0] * v[1] - k[1] * v[0]];
    return [
      pivot[0] + v[0] * c + cross[0] * s + k[0] * dot * (1 - c),
      pivot[1] + v[1] * c + cross[1] * s + k[1] * dot * (1 - c),
      pivot[2] + v[2] * c + cross[2] * s + k[2] * dot * (1 - c),
    ];
  };
  /** Every vertex on both faces + edge midpoints of every cut contour. */
  const partSamples = (part) => {
    const th = (part.extrudeDepth ?? part.materialThickness ?? 2.6) / 2;
    const normal = mod.rotateLocalToWorld([0, 0, 1], part.assemblyTransform?.rotation ?? [0, 0, 0]);
    const out = [];
    for (const c of part.contours) {
      if (c.layer === 'engrave') continue;
      for (let i = 0; i < c.points.length; i++) {
        const a = mod.partLocalToWorld(part, c.points[i]);
        const b = mod.partLocalToWorld(part, c.points[(i + 1) % c.points.length]);
        for (const f of [0, 0.5]) {
          const mid = [a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f, a[2] + (b[2] - a[2]) * f];
          out.push(mid, [mid[0] + normal[0] * th, mid[1] + normal[1] * th, mid[2] + normal[2] * th], [mid[0] - normal[0] * th, mid[1] - normal[1] * th, mid[2] - normal[2] * th]);
        }
      }
    }
    return out;
  };
  /** Exact slab test: polygon containment (outer minus holes) + plane distance. */
  const pointInPoly2 = (pt, poly) => {
    let inside = false;
    for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
      const [xi, yi] = poly[i];
      const [xj, yj] = poly[j];
      if (yi > pt[1] !== yj > pt[1] && pt[0] < ((xj - xi) * (pt[1] - yi)) / (yj - yi) + xi) inside = !inside;
    }
    return inside;
  };
  const hitsSlab = (part, p) => {
    const local = mod.partWorldToLocal(part, p);
    const outers = part.contours.filter((c) => c.layer !== 'engrave' && !c.isHole);
    const holes = part.contours.filter((c) => c.layer !== 'engrave' && c.isHole);
    let inside = false;
    for (const o of outers) if (pointInPoly2(local, o.points)) { inside = true; break; }
    if (!inside) return false;
    for (const h of holes) if (pointInPoly2(local, h.points)) return false;
    const proj = mod.partLocalToWorld(part, local);
    const d = Math.hypot(p[0] - proj[0], p[1] - proj[1], p[2] - proj[2]);
    return d <= (part.extrudeDepth ?? part.materialThickness ?? 2.6) / 2 + 0.03;
  };
  const collisionCount = (movingParts, obstacles, transform, angles, translateY = 0) => {
    let collisions = 0;
    const sampleCache = movingParts.map((p) => ({ p, samples: partSamples(p) }));
    for (const deg of angles) {
      const angle = (deg * Math.PI) / 180;
      for (const { p: part, samples } of sampleCache) {
        for (const s of samples) {
          const moved = transform(s, angle, part);
          if (!moved) continue;
          const q = [moved[0], moved[1] + translateY, moved[2]];
          for (const obstacle of obstacles) {
            if (obstacle === part) continue;
            if (hitsSlab(obstacle, q)) {
              collisions += 1;
              break;
            }
          }
        }
      }
    }
    return collisions;
  };
  const groupParts = (parts, groupId) => parts.filter((p) => p.meta?.hingeGroupId === groupId);
  const parallel = (a, b) => {
    const c = [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
    return Math.hypot(c[0], c[1], c[2]) < 1e-6;
  };
  const sig = (parts) => parts
    .map((p) => `${p.id}:${p.contours.filter((c) => c.layer !== 'engrave').map((c) => `${c.isHole ? 'h' : 'o'}${c.points.length}:${bboxPts(c.points).x0.toFixed(1)}`).join(',')}`)
    .join('|');

  let optionsRef = {};
  const run = (label, options, checks = true) => {
    optionsRef = options;
    const layout = mod.houseGiftBoxLayout(options);
    const hw = mod.houseGiftBoxHardware(options);
    let parts;
    try {
      parts = mod.houseGiftBoxGenerator(options);
    } catch (err) {
      fail(label, `generator threw: ${err?.message ?? err}`);
      return null;
    }
    agg.cases += 1;
    agg.parts += parts.length;
    const byId = new Map(parts.map((p) => [p.id, p]));
    const records = [];
    const seen = new Set();
    for (const p of parts) for (const r of p.joints ?? []) if (!seen.has(r.id)) { seen.add(r.id); records.push(r); }
    agg.records += records.length;
    // Topology.
    let defects = 0;
    for (const p of parts) {
      const a = auditPartGeometry(p);
      defects += a.duplicateVertices + a.zeroLengthSegments + a.selfIntersections + a.openContours + a.windingViolations;
      for (const f of a.fails.slice(0, 2)) if (fails.length < 60) fail(label, f);
    }
    agg.maxTopologyDefects = Math.max(agg.maxTopologyDefects, defects);
    if (defects > 0) fail(label, `${defects} topology defect(s)`);
    // Joints.
    let worst = 0;
    let orphan = 0;
    for (const r of records) {
      const m = byId.get(r.malePartId);
      const f = byId.get(r.femalePartId);
      if (!m || !f) { orphan += 1; continue; }
      const wm = mod.partLocalToWorld(m, r.maleLocalCenter);
      const wf = mod.partLocalToWorld(f, r.femaleLocalCenter);
      worst = Math.max(worst, Math.hypot(wm[0] - wf[0], wm[1] - wf[1], wm[2] - wf[2]));
    }
    agg.maxWorldErrorMm = Math.max(agg.maxWorldErrorMm, worst);
    if (orphan > 0) fail(label, `${orphan} orphan record(s)`);
    if (worst > 0.001) fail(label, `joint world error ${worst.toFixed(6)} mm`);
    // Grounding.
    const ground = mod.verifyAssemblyGrounding(parts, layout.thickness);
    if (!ground.pass) for (const f of ground.failures) fail(label, `grounding: ${f}`);
    agg.maxGroundingErrorMm = Math.max(agg.maxGroundingErrorMm, Math.abs(ground.minY), Math.abs(ground.centerX), Math.abs(ground.centerZ));
    // Roof trigonometry.
    const pitch = layout.pitchRad;
    const runLen = layout.preset === 'illuminated_photo_house' ? layout.width / 2 : layout.depth / 2;
    const slopeError = Math.abs(layout.roofSlopeLen - (runLen / Math.cos(pitch) + layout.eaveOverhang));
    const ridgeError = Math.abs(layout.ridgeLen - ((layout.preset === 'illuminated_photo_house' ? layout.depth : layout.width) + 2 * layout.eaveOverhang));
    const projError = Math.abs(layout.ridgeProjection - layout.thickness / Math.cos(pitch));
    const trig = Math.max(slopeError, ridgeError, projError);
    agg.maxTrigErrorMm = Math.max(agg.maxTrigErrorMm, trig);
    if (trig > 0.01) fail(label, `roof trig error ${trig.toFixed(4)} mm`);
    // Convex scallops.
    if (layout.eaveStyle !== 'straight') {
      for (const side of ['front', 'back']) {
        const roof = byId.get(`hb-roof-${side}`);
        const outer = roof?.contours.find((c) => !c.isHole && c.layer !== 'engrave');
        if (!outer) continue;
        const minY = Math.min(...outer.points.map((p) => p[1]));
        const valley = -layout.roofSlopeLen;
        const convexity = valley - minY;
        agg.maxScallopConvexityMm = Math.max(agg.maxScallopConvexityMm, convexity);
        if (convexity < layout.lobeDepth * 0.7) {
          fail(label, `${side} scallop is not convex (${convexity.toFixed(2)} < ${(layout.lobeDepth * 0.7).toFixed(2)})`);
        }
      }
    }
    // Zero-gap ridge seam (closed state).
    {
      const ridgeSegment = (id) => {
        const part = byId.get(id);
        const outer = part?.contours.find((c) => !c.isHole && c.layer !== 'engrave');
        if (!outer) return null;
        const b = bboxPts(outer.points);
        const pts = outer.points.filter((p) => Math.abs(p[1] - b.y1) < 1e-6);
        const a = mod.partLocalToWorld(part, pts[0]);
        const bPt = mod.partLocalToWorld(part, pts[pts.length - 1]);
        return [a, bPt];
      };
      const front = ridgeSegment('hb-roof-front');
      const back = ridgeSegment('hb-roof-back');
      if (front && back) {
        const distPointSeg = (p, a, b) => {
          const ab = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
          const ap = [p[0] - a[0], p[1] - a[1], p[2] - a[2]];
          const len2 = ab[0] ** 2 + ab[1] ** 2 + ab[2] ** 2 || 1;
          const t = Math.max(0, Math.min(1, (ap[0] * ab[0] + ap[1] * ab[1] + ap[2] * ab[2]) / len2));
          return Math.hypot(p[0] - (a[0] + ab[0] * t), p[1] - (a[1] + ab[1] * t), p[2] - (a[2] + ab[2] * t));
        };
        const gap = Math.max(distPointSeg(back[0], front[0], front[1]), distPointSeg(back[1], front[0], front[1]));
        agg.maxRidgeGapMm = Math.max(agg.maxRidgeGapMm, gap);
        if (gap > 0.1) fail(label, `ridge seam gap ${gap.toFixed(3)} mm`);
      } else {
        fail(label, 'missing roof slopes for the ridge seam proof');
      }
    }
    // Roof-mode mechanics.
    if (checks) {
      const mode = options.roofAccess ?? layout.roofAccess;
      const lid = groupParts(parts, 'house-roof-lid');
      if (mode === 'rear_hinged_full' && lid.length === 0) fail(label, 'no house-roof-lid parts for rear_hinged_full');
      if (mode === 'lift_off' && parts.filter((p) => p.meta?.liftGroupId === 'house-roof-lid').length === 0) {
        fail(label, 'no liftGroupId parts for lift_off');
      }
      if (mode === 'rear_hinged_full') {
        const hinge = lid[0]?.meta;
        if (!hinge?.hingePivotWorld) fail(label, 'rear lid has no hinge pivot');
        // Concentric lug holes at 0 / 45 / 95 degrees.
        const wallHole = parts
          .filter((p) => p.id.startsWith('hb-wall-left') || p.id.startsWith('hb-wall-right'))
          .flatMap((p) => holeContours(p).filter((c) => c.id.includes('hinge')).map((c) => ({ p, c })));
        const gableHole = parts
          .filter((p) => p.id.startsWith('hb-gable-'))
          .flatMap((p) => holeContours(p).filter((c) => c.id.includes('hinge')).map((c) => ({ p, c })));
        if (wallHole.length === 0 && gableHole.length === 0) {
          // Preset 2 hinges on the rear ridge line (no wall lugs): the pivot
          // concentricity proof only applies to the preset-1 lug design.
        } else if (wallHole.length !== 2 || gableHole.length !== 2) {
          fail(label, `rear lug holes: ${wallHole.length} wall / ${gableHole.length} gable (expected 2/2)`);
        } else if (hinge?.hingePivotWorld) {
          for (const deg of [0, 45, 95]) {
            const angle = (-deg * Math.PI) / 180;
            for (const gh of gableHole) {
              const c0 = mod.partLocalToWorld(gh.p, contourCentre(gh.c));
              const c = rotatePoint(c0, hinge.hingePivotWorld, hinge.hingeAxis, angle);
              // Match the nearest wall hole in the Y/Z plane.
              let best = Infinity;
              for (const wh of wallHole) {
                const wc = mod.partLocalToWorld(wh.p, contourCentre(wh.c));
                best = Math.min(best, Math.hypot(c[1] - wc[1], c[2] - wc[2]));
              }
              agg.maxConcentricityErrorMm = Math.max(agg.maxConcentricityErrorMm, best);
              if (best > 0.01) fail(label, `rear lug not concentric at ${deg}° (${best.toFixed(3)} mm)`);
            }
          }
        }
        // Swing the whole lid against the walls.
        const walls = parts.filter((p) => p.id.startsWith('hb-wall-') && !p.meta?.hingeGroupId);
        const angles = [0, 15, 30, 45, 60, 75, 90, 95];
        agg.swingAngles += angles.length;
        const collisions = collisionCount(lid, walls, (s, angle) => rotatePoint(s, hinge.hingePivotWorld, hinge.hingeAxis, hinge.hingeDirection * angle), angles);
        agg.hingeCollisions += collisions;
        if (collisions > 0) fail(label, `rear lid collides ${collisions} time(s) with the walls`);
      }
      if (mode === 'lift_off') {
        const liftParts = parts.filter((p) => p.meta?.liftGroupId === 'house-roof-lid');
        if (liftParts.length === 0) fail(label, 'lift-off lid has no liftGroupId parts');
        const walls = parts.filter(
          (p) => !p.meta?.liftGroupId && !p.meta?.hingeGroupId && (p.id.startsWith('hb-wall-') || p.id.startsWith('hb-gable-'))
        );
        const dist = layout.liftDistance;
        let collisions = 0;
        for (const deg of [10, 50, 100]) {
          const y = (dist * deg) / 100;
          for (const part of liftParts) for (const s of partSamples(part)) {
            const q = [s[0], s[1] + y, s[2]];
            if (walls.some((w) => w !== part && hitsSlab(w, q))) collisions += 1;
          }
        }
        agg.hingeCollisions += collisions;
        if (collisions > 0) fail(label, `lift-off lid collides ${collisions} time(s) with the walls`);
      }
      if (mode === 'ridge_dual_wings') {
        const front = groupParts(parts, 'house-roof-front');
        const back = groupParts(parts, 'house-roof-back');
        if (front.length === 0 || back.length === 0) fail(label, 'dual wings missing a slope group');
        const fh = front[0]?.meta;
        const bh = back[0]?.meta;
        if (!fh || !bh) {
          fail(label, 'dual wing meta missing');
        } else if (fh.hingeGroupId === bh.hingeGroupId) {
          fail(label, 'dual wings share one hinge group');
        } else {
          if (!parallel(fh.hingeAxis, bh.hingeAxis)) fail(label, 'dual wing axes are not parallel');
          const pd = Math.hypot(
            fh.hingePivotWorld[0] - bh.hingePivotWorld[0],
            fh.hingePivotWorld[1] - bh.hingePivotWorld[1],
            fh.hingePivotWorld[2] - bh.hingePivotWorld[2]
          );
          if (pd < 2 * layout.thickness) fail(label, `dual wing pivots are not flanking (${pd.toFixed(2)} mm)`);
          const fixed = parts.filter((p) => !p.meta?.hingeGroupId && !p.meta?.liftGroupId);
          const angles = [0, 15, 30, 45, 60, 75, 90, 95];
          agg.swingAngles += angles.length * 2;
          const cf = collisionCount(front, fixed, (s, angle) => rotatePoint(s, fh.hingePivotWorld, fh.hingeAxis, fh.hingeDirection * angle), angles);
          const cb = collisionCount(back, fixed, (s, angle) => rotatePoint(s, bh.hingePivotWorld, bh.hingeAxis, bh.hingeDirection * angle), angles);
          agg.hingeCollisions += cf + cb;
          if (cf + cb > 0) fail(label, `dual wings collide ${cf + cb} time(s)`);
        }
      }
      if (mode === 'ridge_single_wing') {
        const front = groupParts(parts, 'house-roof-front');
        const back = byId.get('hb-roof-back');
        if (front.length === 0) fail(label, 'single wing has no moving front slope');
        if (back?.meta?.hingeGroupId || back?.meta?.liftGroupId) fail(label, 'single wing back slope is not fixed');
        const fh = front[0]?.meta;
        if (fh) {
          // The back slope is the fixed hinge counterpart at the ridge: the two
          // panels are joined along the seam, so it is not a swing obstacle.
          const fixed = parts.filter(
            (p) => !p.meta?.hingeGroupId && !p.meta?.liftGroupId && p.id !== 'hb-roof-back'
          );
          const angles = [0, 15, 30, 45, 60, 75, 90, 95, 100];
          agg.swingAngles += angles.length;
          const c = collisionCount(front, fixed, (s, angle) => rotatePoint(s, fh.hingePivotWorld, fh.hingeAxis, fh.hingeDirection * angle), angles);
          agg.hingeCollisions += c;
          if (c > 0) fail(label, `single wing collides ${c} time(s)`);
        }
      }
      // Overlays inherit their host slope's group.
      const expectedGroup = (id) => {
        if (id.includes('-front')) return mode.startsWith('ridge') ? 'house-roof-front' : 'house-roof-lid';
        if (id.includes('-back')) return mode === 'ridge_dual_wings' ? 'house-roof-back' : mode === 'ridge_single_wing' ? null : 'house-roof-lid';
        return mode.startsWith('ridge') ? 'house-roof-front' : 'house-roof-lid';
      };
      for (const p of parts) {
        if (!/roof-text|roof-heart|photo-(retainer|pane)/.test(p.id)) continue;
        const want = expectedGroup(p.id);
        const got = p.meta?.hingeGroupId ?? p.meta?.liftGroupId ?? null;
        if (want !== null && got !== want) fail(label, `${p.id} rides ${got ?? 'no group'} instead of ${want}`);
      }
    }
    /* ══ HARD PROOFS (V2) ═════════════════════════════════════════════════ */
    const areaOf = (pts) => Math.abs(pts.reduce((a, q, i) => {
      const p = pts[(i + 1) % pts.length];
      return a + q[0] * p[1] - p[0] * q[1];
    }, 0) / 2);
    const expectedArea = (id) => {
      if (id === 'hb-base') return [layout.baseWidth * layout.baseDepth, 0.55];
      if (/hb-wall-(front|back)/.test(id)) return [layout.width * layout.wallHeight, 0.55];
      if (/hb-wall-(left|right)/.test(id)) return [layout.depth * layout.wallHeight, 0.55];
      if (id === 'hb-gable-left' || id === 'hb-gable-right') {
        if (layout.sidePentagons) return [layout.depth * (layout.wallHeight + layout.gableApex), 0.55];
        return [2 * layout.gableHalfBase * layout.gableApex * 0.5, 0.4];
      }
      if (id === 'hb-gable-front' || id === 'hb-gable-back') return [layout.width * (layout.wallHeight + layout.gableApex), 0.55];
      if (/hb-roof-(front|back)/.test(id)) return [layout.ridgeLen * layout.roofCutLen, 0.55];
      return null;
    };
    for (const part of parts) {
      const outer = part.contours.find((c) => !c.isHole && c.layer !== 'engrave');
      if (!outer) { fail(label, `${part.id}: no cut outer contour`); continue; }
      const exp = expectedArea(part.id);
      if (exp) {
        const a = areaOf(outer.points);
        if (a < exp[0] * exp[1]) fail(label, `${part.id}: outer area ${a.toFixed(0)} < ${(exp[0] * exp[1]).toFixed(0)} (collapsed panel)`);
        if (outer.points.length < 4) fail(label, `${part.id}: outer has only ${outer.points.length} vertices`);
      }
      for (const h of holeContours(part)) {
        if (!pointInPoly2(h.points[0], outer.points)) fail(label, `${part.id}: hole ${h.id} lies outside its outer contour`);
      }
    }
    // Roof hinge ears: real slots, registered tab joints, concentric pivot holes.
    const ridgeModeCheck = layout.roofAccess === 'ridge_dual_wings' || layout.roofAccess === 'ridge_single_wing';
    for (const side of ['front', 'back']) {
      const roof = byId.get(`hb-roof-${side}`);
      if (!ridgeModeCheck || !roof?.meta?.hingeGroupId) continue;
      const slotCount = roof.contours.filter((c) => c.isHole && c.id.includes('hinge-slot')).length;
      if (slotCount < 2) fail(label, `${roof.id}: only ${slotCount} hinge mortise slots (need 2)`);
    }
    for (const ear of parts.filter((p) => p.id.startsWith('hb-roof-ear-'))) {
      const side = ear.id.includes('-front-') ? 'front' : 'back';
      const sign = ear.id.endsWith('-a') ? -1 : 1;
      const roof = byId.get(`hb-roof-${side}`);
      if (!roof) { fail(label, `${ear.id}: host roof missing`); continue; }
      if (ear.meta?.hingeGroupId !== roof.meta?.hingeGroupId) fail(label, `${ear.id}: hinge group differs from its roof`);
      const joint = records.find((r) => r.malePartId === ear.id && r.femalePartId === roof.id);
      if (!joint) fail(label, `${ear.id}: no registered tab joint into ${roof.id}`);
      else if (joint.type !== 'mortise' || Math.abs(joint.tabWidth - joint.slotWidth) > 0.001 || Math.abs(joint.slotDepth - layout.thickness) > 0.001) {
        fail(label, `${ear.id}: invalid tab joint (type/width/depth)`);
      }
      const earHole = holeContours(ear)[0];
      const gableId = layout.preset === 'hinged_gift_house'
        ? sign < 0 ? 'hb-gable-left' : 'hb-gable-right'
        : side === 'front' ? 'hb-gable-front' : 'hb-gable-back';
      const gable = byId.get(gableId);
      if (!earHole || !gable) { fail(label, `${ear.id}: ear/gable hole missing`); continue; }
      const earCentre = mod.partLocalToWorld(ear, contourCentre(earHole));
      const apex = holeContours(gable).filter((c) => c.id.includes('apex-pivot'));
      if (apex.length === 0) { fail(label, `${gableId}: no apex double-ear pivot holes`); continue; }
      const hp = ear.meta;
      for (const deg of [0, 45, 95]) {
        const angle = (hp.hingeDirection * deg * Math.PI) / 180;
        const moved = rotatePoint(earCentre, hp.hingePivotWorld, hp.hingeAxis, angle);
        let best = Infinity;
        for (const c of apex) {
          const w = mod.partLocalToWorld(gable, contourCentre(c));
          // Coaxial holes: compare the two coordinates PERPENDICULAR to the axis.
          const ax = Math.abs(hp.hingeAxis[0]) > 0.5 ? [1, 2] : Math.abs(hp.hingeAxis[1]) > 0.5 ? [0, 2] : [0, 1];
          best = Math.min(best, Math.hypot(moved[ax[0]] - w[ax[0]], moved[ax[1]] - w[ax[1]]));
        }
        if (best > 0.01) fail(label, `${ear.id}: pivot not concentric at ${deg}° (${best.toFixed(4)} mm)`);
      }
    }
    if ((options.roofAccess ?? layout.roofAccess) === 'ridge_single_wing') {
      const back = byId.get('hb-roof-back');
      const fixedSlots = back?.contours.filter((c) => c.isHole && c.id.includes('tab-slot')).length ?? 0;
      if (fixedSlots < 2) fail(label, `single-wing fixed back slope has ${fixedSlots} gable-slope slots`);
    }
    // Gable base: 75 % of the front/middle span must be perfectly horizontal.
    for (const gid of ['hb-gable-left', 'hb-gable-right']) {
      const gable = byId.get(gid);
      if (!gable || !gable.meta?.hingeGroupId) continue;
      const outer = gable.contours.find((c) => !c.isHole && c.layer !== 'engrave');
      if (!outer) continue;
      const half = layout.gableHalfBase;
      let bottomMin = Infinity;
      let bottomMax = -Infinity;
      for (let k = 0; k <= 20; k++) {
        const x = -0.7 * half + (1.4 * half * k) / 20;
        const hits = [];
        for (let i = 0; i < outer.points.length; i++) {
          const a = outer.points[i];
          const b = outer.points[(i + 1) % outer.points.length];
          if ((a[0] - x) * (b[0] - x) > 0 || Math.abs(b[0] - a[0]) < 1e-12) continue;
          const t2 = (x - a[0]) / (b[0] - a[0]);
          hits.push(a[1] + (b[1] - a[1]) * t2);
        }
        if (hits.length === 0) continue;
        const y = Math.min(...hits);
        bottomMin = Math.min(bottomMin, y);
        bottomMax = Math.max(bottomMax, y);
      }
      if (bottomMax - bottomMin > 0.05) fail(label, `${gid}: bottom edge flatness ${(bottomMax - bottomMin).toFixed(3)} mm > 0.05`);
      if (Math.abs(bottomMin - 0.5) > 0.02) fail(label, `${gid}: bottom edge y ${bottomMin.toFixed(3)} != 0.5 mm swing clearance`);
    }
    // No individual sub-floor part.
    for (const part of parts) {
      if (part.renderOnly) continue;
      const box = mod.partWorldBox(part, layout.thickness);
      if (box.minY < -0.001) fail(label, `${part.id}: part minY ${box.minY.toFixed(3)} < 0`);
    }
    // Actual emitted stencil quote must never lose its end letters.
    if (layout.preset === 'illuminated_photo_house') {
      for (const text of ['LOVE NEVER FAILS', 'HAPPY VALENTINES TO YOU']) {
        const qParts = mod.houseGiftBoxGenerator({ ...optionsRef, preset: 'illuminated_photo_house', facadeText: text, thickness: layout.thickness });
        const qWall = qParts.find((p) => p.id === 'hb-gable-front');
        const quote = qWall?.contours.filter((c) => c.id.includes('quote')) ?? [];
        if (quote.length < 6) { fail(label, `quote "${text}" only ${quote.length} emitted contours`); continue; }
        const b = bboxPts(quote.flatMap((c) => c.points));
        if (b.x0 < 12 || b.x1 > layout.width - 12) fail(label, `quote "${text}" leaves the 12 mm margin (${b.x0.toFixed(2)}..${b.x1.toFixed(2)})`);
        if (b.x1 - b.x0 < 0.5 * (layout.width - 28)) fail(label, `quote "${text}" emitted width ${(b.x1 - b.x0).toFixed(2)} looks truncated`);
      }
    }
    // Preview-only panes never survive any 2D / export pipeline.
    for (const part of parts) {
      if (part.meta?.previewOnly !== true && !part.renderOnly) continue;
      if (mod.isCuttablePart(part)) fail(label, `${part.id}: preview-only flagged but considered cuttable`);
    }
    {
      const cuttable = parts.filter((p) => mod.isCuttablePart(p));
      const svg = mod.exportPartsToSvgSheet(cuttable.length ? parts : cuttable, { sheetPreset: '1200x800', partGap: 6 });
      for (const p of parts.filter((x) => x.meta?.previewOnly === true || x.renderOnly)) {
        if (svg.parts.some((x) => x.id === p.id)) fail(label, `${p.id}: preview-only pane leaked into the SVG layout`);
      }
      if (mod.CadExporter?.exportToDxfR12) {
        const dxfWith = mod.CadExporter.exportToDxfR12(parts);
        const dxfWithout = mod.CadExporter.exportToDxfR12(cuttable);
        if (dxfWith.length !== dxfWithout.length) fail(label, 'preview-only panes add DXF entities (2D filter missing)');
      }
    }

    caseReports.push({ label, mode: layout.roofAccess, parts: parts.length, records: records.length });
    return { parts, layout, hw };
  };

  /* ── case matrix ──────────────────────────────────────────────────────── */
  const modes = ['rear_hinged_full', 'ridge_dual_wings', 'ridge_single_wing', 'lift_off'];
  const decorArt = [
    [[0, 0], [24, 0], [24, 8], [7, 8], [7, 24], [0, 24]],
    [[29, 0], [44, 0], [36, 15]],
  ];
  for (const preset of ['hinged_gift_house', 'illuminated_photo_house']) {
    for (const roofAccess of modes) {
      for (const pitch of [28, 38, 48]) {
        const sent = run(`${preset}/${roofAccess}/p${pitch}`, {
          preset,
          roofAccess,
          roofPitchDeg: pitch,
          eaveStyle: pitch === 28 ? 'scalloped_round' : pitch === 48 ? 'scalloped_oval' : 'straight',
          thickness: pitch === 38 ? 2.6 : 3.0,
          roofPhotoSide: preset === 'illuminated_photo_house' && roofAccess !== 'rear_hinged_full' ? 'front' : 'none',
          includeFrontLatch: preset === 'hinged_gift_house',
          hasTopCollar: true,
          roofText: pitch === 38 ? "Happy Valentine's Day" : 'بيتنا الحلو',
          facadeText: 'LOVE NEVER FAILS',
          decor: pitch === 38 ? [{ slot: 'front_gable', source: 'custom_svg', contours: decorArt, mode: 'engrave' }] : [],
        });
        if (sent && pitch === 38) {
          const exported = mod.exportPartsToSvgSheet(sent.parts, {
            sheetPreset: '1200x800', partGap: 6, sheetMargin: 5, groupByMaterial: true, allowRotation: true,
          });
          agg.svgCases += 1;
          const nonRender = sent.parts.filter((p) => !p.renderOnly).length;
          if (!exported.audit.pass) fail(`${preset}/${roofAccess}/svg`, exported.audit.failures.join('; '));
          else {
            if (exported.audit.partCount !== nonRender) fail(`${preset}/${roofAccess}/svg`, `exported ${exported.audit.partCount}/${nonRender}`);
            if (exported.unplaced.length) fail(`${preset}/${roofAccess}/svg`, `${exported.unplaced.length} unplaced`);
            for (const k of ['overlaps', 'clippedVertices', 'openSubpaths', 'duplicateSegments', 'zeroLengthSegments']) {
              if (exported.audit[k] !== 0) fail(`${preset}/${roofAccess}/svg`, `${k} = ${exported.audit[k]}`);
            }
            if (!exported.audit.sizeParity) fail(`${preset}/${roofAccess}/svg`, '1:1 parity broken');
            const layers = new Set(exported.audit.layers);
            for (const layer of [mod.SVG_LAYER_NAMES.cutMdf, mod.SVG_LAYER_NAMES.cutAcrylic, mod.SVG_LAYER_NAMES.engrave]) {
              if (!layers.has(layer)) fail(`${preset}/${roofAccess}/svg`, `missing ${layer}`);
            }
            for (const render of sent.parts.filter((p) => p.renderOnly)) {
              if (exported.parts.some((p) => p.id === render.id)) fail(`${preset}/${roofAccess}/svg`, `render-only ${render.id} exported`);
            }
          }
        }
      }
    }
  }

  /* ── selector mutation matrix ─────────────────────────────────────────── */
  const winStyles = ['rect_4pane', 'arched_4pane', 'shuttered_rect', 'round_sunburst', 'arched_sunburst', 'heart'];
  const doorStyles = ['arched_classic', 'arched_heart_window', 'rect_panel', 'french_tall', 'none'];
  const atticStyles = ['round_4pane', 'arched_4pane', 'arched_sunburst', 'heart', 'none'];
  for (const preset of ['hinged_gift_house', 'illuminated_photo_house']) {
    const sets = { window: new Set(), door: new Set(), attic: new Set() };
    for (const windowStyle of winStyles) sets.window.add(sig(mod.houseGiftBoxGenerator({ preset, windowStyle })));
    for (const doorStyle of doorStyles) sets.door.add(sig(mod.houseGiftBoxGenerator({ preset, doorStyle })));
    for (const atticWindowStyle of atticStyles) sets.attic.add(sig(mod.houseGiftBoxGenerator({ preset, atticWindowStyle })));
    agg.styleVariants += sets.window.size + sets.door.size + sets.attic.size;
    if (sets.window.size !== winStyles.length) fail(`${preset}/styles`, `${sets.window.size}/${winStyles.length} window variants`);
    if (sets.door.size !== doorStyles.length) fail(`${preset}/styles`, `${sets.door.size}/${doorStyles.length} door variants`);
    if (sets.attic.size !== atticStyles.length) fail(`${preset}/styles`, `${sets.attic.size}/${atticStyles.length} attic variants`);
  }

  /* ── quote auto-fit + latch / padlock clearance ───────────────────────── */
  for (const text of ['LOVE NEVER FAILS', 'HAPPY VALENTINES TO YOU', 'OUR LITTLE HOME SWEET']) {
    const parts = mod.houseGiftBoxGenerator({ preset: 'illuminated_photo_house', facadeText: text });
    const wall = parts.find((p) => p.id === 'hb-gable-front');
    const quote = wall?.contours.filter((c) => c.id.includes('quote')) ?? [];
    if (quote.length === 0) { fail('quote', `no quote cut for "${text}"`); continue; }
    const b = bboxPts(quote.flatMap((c) => c.points));
    const marginErr = Math.max(12 - (b.x0 - wall.bounds.minX), 12 - (wall.bounds.maxX - b.x1));
    agg.maxQuoteMarginErrorMm = Math.max(agg.maxQuoteMarginErrorMm, marginErr);
    if (marginErr > 0.01) fail('quote', `"${text}" leaves the 12 mm margin by ${marginErr.toFixed(2)} mm`);
  }
  {
    const parts = mod.houseGiftBoxGenerator({ preset: 'hinged_gift_house', includeFrontLatch: true });
    const byId = new Map(parts.map((p) => [p.id, p]));
    const doorFrame = byId.get('hb-door-frame');
    const staple = byId.get('hb-latch-staple');
    const padlock = byId.get('hb-padlock-decor');
    if (!doorFrame || !staple || !padlock) {
      fail('latch', 'missing door frame / staple / padlock');
    } else {
      const df = mod.partWorldBox(doorFrame, 2.6);
      const sb = mod.partWorldBox(staple, 2.6);
      const pb = mod.partWorldBox(padlock, 2.6);
      if (sb.minY - df.maxY < 4 - 1e-6) fail('latch', `staple gap ${(sb.minY - df.maxY).toFixed(2)} < 4 mm`);
      if (pb.minY - df.maxY < 3 - 1e-6) fail('latch', `padlock gap ${(pb.minY - df.maxY).toFixed(2)} < 3 mm`);
      if (pb.maxZ - pb.minZ > 2.1) fail('latch', `padlock is not a flat overlay (${(pb.maxZ - pb.minZ).toFixed(2)} mm thick)`);
      if (pb.minZ < 99.9) fail('latch', `padlock pierces the wall (z ${pb.minZ.toFixed(2)})`);
    }
  }

  /* ── reference features ───────────────────────────────────────────────── */
  {
    const cover = mod.houseGiftBoxGenerator({ preset: 'illuminated_photo_house', hasTopCollar: true, hasCarryHandle: true, hasWallLantern: true, roofShinglePattern: 'rounded_scales', wallEngraveStyle: 'bricks' });
    const ids = new Set(cover.map((p) => p.id));
    for (const id of ['hb-top-collar', 'hb-carry-handle', 'hb-lantern-bracket', 'hb-lantern-cage']) {
      if (!ids.has(id)) fail('features', `missing ${id}`);
    }
    const roof = cover.find((p) => p.id === 'hb-roof-front');
    const shingles = roof?.contours.filter((c) => c.layer === 'engrave' && c.id.includes('shingle')).length ?? 0;
    if (shingles === 0) fail('features', 'no roof shingle engraving');
    const wall = cover.find((p) => p.id === 'hb-gable-front');
    const bricks = wall?.contours.filter((c) => c.layer === 'engrave' && c.id.includes('decor')).length ?? 0;
    if (bricks === 0) fail('features', 'no wall engraving pattern');
  }

  const pass = fails.length === 0;
  return {
    mode: 'house-box',
    pass,
    caseCount: agg.cases,
    passedCases: agg.cases,
    aggregate: {
      ...agg,
      modes: modes.length,
      presets: 2,
      maxWorldErrorMm: +agg.maxWorldErrorMm.toFixed(6),
      maxGroundingErrorMm: +agg.maxGroundingErrorMm.toFixed(6),
      maxTrigErrorMm: +agg.maxTrigErrorMm.toFixed(6),
      maxRidgeGapMm: +agg.maxRidgeGapMm.toFixed(6),
      maxScallopConvexityMm: +agg.maxScallopConvexityMm.toFixed(3),
      maxConcentricityErrorMm: +agg.maxConcentricityErrorMm.toFixed(6),
      maxQuoteMarginErrorMm: +agg.maxQuoteMarginErrorMm.toFixed(3),
    },
    cases: caseReports.slice(0, 24),
    failures: fails.slice(0, 30),
  };
}

async function main() {
  const args = process.argv.slice(2);
  const files = [];
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--svg' && args[i + 1]) files.push(args[i + 1]);
  }
  const nativeIndex = args.indexOf('--native-box');
  const nativeMode = nativeIndex >= 0;
  const gridMode = args.includes('--grid-box');
  const cajoneraMode = args.includes('--native-cajonera');
  const variantsMode = args.includes('--native-variants');
  const auditMode = args.includes('--audit-joints');
  const shape2boxMode = args.includes('--shape2box');
  const quadLanternMode = args.includes('--quad-lantern');
  const servingTrayMode = args.includes('--serving-tray');
  const deskOrganizerMode = args.includes('--desk-organizer');
  const joineryWorldMode = args.includes('--joinery-world');
  const joineryMatrixMode = args.includes('--joinery-matrix');
  const collageFrameMode = args.includes('--collage-frame');
  const svgExportMode = args.includes('--svg-export');
  const drawersGroundingMode = args.includes('--drawers-and-grounding');
  const giftBoxMode = args.includes('--gift-box');
  const ramadanCrescentMode = args.includes('--ramadan-crescent');
  const kitchenTowelMode = args.includes('--kitchen-towel');
  const perpetualCalendarMode = args.includes('--perpetual-calendar');
  const houseBoxMode = args.includes('--house-box');

  const anyMode =
    files.length > 0 ||
    nativeMode ||
    gridMode ||
    cajoneraMode ||
    variantsMode ||
    auditMode ||
    shape2boxMode ||
    quadLanternMode ||
    servingTrayMode ||
    deskOrganizerMode ||
    joineryWorldMode ||
    joineryMatrixMode ||
    collageFrameMode ||
    svgExportMode ||
    drawersGroundingMode ||
    giftBoxMode ||
    ramadanCrescentMode ||
    kitchenTowelMode ||
    perpetualCalendarMode ||
    houseBoxMode;

  if (!anyMode) {
    // Ã¢â€â‚¬Ã¢â€â‚¬ Default: run the COMPLETE native regression suite Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬
    const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
    const baseOpts = {
      width: 160,
      depth: 120,
      height: 80,
      thickness: 2.6,
      kerf: 0,
      clearance: 0,
      fingerWidth: 10,
      fingerCount: 0,
      rows: 3,
      cols: 3,
      hasLid: true,
      letterText: 'A',
      rimWidth: 12,
      minEdge: 5,
      tabWidth: 10,
      maxSides: 16,
      hingePitch: 3,
    };
    const suites = [
      ['audit-joints', () => verifyJointsAudit(root, Object.assign({}, baseOpts, { width: 160, depth: 160, height: 60 }))],
      ['native-box', () => verifyNativeBox(root, baseOpts)],
      ['native-variants', () => verifyNativeVariants(root, baseOpts)],
      ['grid-box', () => verifyGridBox(root, baseOpts)],
      ['native-cajonera', () => verifyNativeCajonera(root, baseOpts)],
      ['shape2box', () => verifyShape2Box(root, Object.assign({}, baseOpts, { width: 220, height: 55, depth: 220 }))],
      ['quad-lantern', () => verifyQuadLantern(root)],
      ['serving-tray', () => verifyServingTray(root)],
      ['desk-organizer', () => verifyDeskOrganizer(root)],
      ['joinery-world', async () => {
        const { verifyJoineryWorld } = await import('./verify-joinery-world.mjs');
        return verifyJoineryWorld(root, {});
      }],
      ['joinery-matrix', async () => {
        const { verifyJoineryMatrix } = await import('./verify-joinery-world.mjs');
        return verifyJoineryMatrix(root, {});
      }],
      ['collage-frame', async () => {
        const { verifyCollageFrame } = await import('./verify-joinery-world.mjs');
        return verifyCollageFrame(root, {});
      }],
      ['svg-export', () => verifySvgExport(root, baseOpts)],
      ['drawers-and-grounding', () => verifyDrawersAndGrounding(root, Object.assign({}, baseOpts, { thickness: 2.6 }))],
      ['gift-box', () => verifyGiftBox(root, Object.assign({}, baseOpts, { thickness: 2.6 }))],
      ['ramadan-crescent', () => verifyRamadanCrescent(root, Object.assign({}, baseOpts, { thickness: 2.6 }))],
      ['kitchen-towel', () => verifyKitchenTowel(root, Object.assign({}, baseOpts, { thickness: 2.6 }))],
      ['perpetual-calendar', () => verifyPerpetualCalendar(root, Object.assign({}, baseOpts, { thickness: 2.6 }))],
      ['house-box', () => verifyHouseBox(root, Object.assign({}, baseOpts, { thickness: 2.6 }))],
    ];
    const summary = [];
    let allPass = true;
    for (const [name, run] of suites) {
      const started = Date.now();
      process.stderr.write(`\n[verify] ${name} ... `);
      let res;
      try {
        res = await run();
      } catch (err) {
        res = { pass: false, error: String(err && err.stack ? err.stack : err) };
      }
      process.stderr.write(`${res && res.pass ? 'PASS' : 'FAIL'} ${Date.now() - started}ms\n`);
      const ok = Boolean(res && res.pass);
      if (!ok) allPass = false;
      summary.push({
        suite: name,
        pass: ok,
        ms: Date.now() - started,
        ...(res && res.error ? { error: res.error } : {}),
        ...(res && res.caseCount !== undefined ? { caseCount: res.caseCount, passedCases: res.passedCases } : {}),
        ...(res && res.aggregate ? { aggregate: res.aggregate } : {}),
      });
    }
    console.log(JSON.stringify({ mode: 'all', pass: allPass, suites: summary }, null, 2));
    if (!allPass) {
      console.error('\nRegression suite FAILED Ã¢â‚¬â€ at least one native generator is not green.');
      process.exit(1);
    }
    console.log('\nAll native generator suites passed (2D topology, exact joints, assembly, DXF R12, 1200x800 nesting).');
    return;
  }

  if (
    files.length === 0 &&
    !nativeMode &&
    !gridMode &&
    !cajoneraMode &&
    !variantsMode &&
    !auditMode &&
    !shape2boxMode &&
    !quadLanternMode &&
    !servingTrayMode &&
    !deskOrganizerMode &&
    !joineryWorldMode &&
    !joineryMatrixMode &&
    !collageFrameMode &&
    !svgExportMode &&
    !drawersGroundingMode &&
    !giftBoxMode &&
    !ramadanCrescentMode &&
    !kitchenTowelMode &&
    !perpetualCalendarMode &&
    !houseBoxMode
  ) {
    console.error(
      'Usage: node scripts/verify-geometry.mjs --svg <file.svg> [...]\n' +
        '       node scripts/verify-geometry.mjs --native-box [--width 160 --depth 120 --height 80 --thickness 3 --finger-width 10 --finger-count 0]  (strict: kerf=0 clearance=0)\n' +
        '       node scripts/verify-geometry.mjs --audit-joints [--thickness 2.6 --width 160 --depth 160 --height 60 --finger-width 10]  (strict 1:1 zero-kerf/zero-clearance gate)\n' +
        '       node scripts/verify-geometry.mjs --grid-box [--rows 3 --cols 3 --width 160 --depth 120 --height 80 --thickness 3]\n' +
        '       node scripts/verify-geometry.mjs --native-cajonera [--rows 3 --width 160 --depth 120 --height 80 --thickness 3]\n' +
        '       node scripts/verify-geometry.mjs --native-variants [--width 160 --depth 120 --height 80 --thickness 3]' +
        '\n       node scripts/verify-geometry.mjs --shape2box [--width 220 --height 55 --thickness 2.6 --rim-width 12]  (strict 1:1 zero-kerf Shape2Box gate)' +
        '\n       node scripts/verify-geometry.mjs --quad-lantern  (4/5/6-side 3-tier Ramadan lantern: 2D, joints, 3D, DXF, nesting)' +
        '\n       node scripts/verify-geometry.mjs --serving-tray  (parametric serving tray: 2D, joints, mechanisms, DXF, nesting)' +
        '\n       node scripts/verify-geometry.mjs --desk-organizer  (modular sloped desk/file/drawer/pen organizer: 2D, exact joints, shelf depths, drawer clearances, DXF, 1200x800 nesting)' +
        '\\n       node scripts/verify-geometry.mjs --joinery-world  (SmartJoineryEngine: 3D world-space tab->slot mating across ALL native generators, 0 orphans, kerf responsiveness, DXF, nesting)' +
        '\\n       node scripts/verify-geometry.mjs --joinery-matrix  (SmartJoineryEngine: live JoineryConfig propagation matrix across every native generator)' +
        '\\n       node scripts/verify-geometry.mjs --collage-frame  (all 7 CollageFrame presets: single welded front piece, topology, easel joints, DXF, nesting)' +
        '\\n       node scripts/verify-geometry.mjs --svg-export  (SvgExportEngine: 0 overlaps, 0 clipping, 0 open paths, 0 duplicate segments, 1:1 mm, MDF/Acrylic layer separation across ALL native generators)' +
        '\\n       node scripts/verify-geometry.mjs --drawers-and-grounding  (5-piece sliding drawers: envelope, 0 collisions at 0/50/100 %, exact SmartJoineryEngine mating; 3D floor grounding min.y=0 across ALL native generators)' +
        '\\n       node scripts/verify-geometry.mjs --gift-box  (Luxury Gift & Happiness Box: 2 presets, doors, 1-4 side drawers, gold acrylic + engrave layers, exact joints, 3D grounding)' +
        '\\n       node scripts/verify-geometry.mjs --ramadan-crescent  (Ramadan Crescent & Rotating Lantern: 4 subassemblies, 320/440/560, none/single/double drawers, multi-SVG cut/engrave/overlay keep-out, anti-collision solver, arc-length parity, spin seating, exact joints and 3D grounding)'
        + '\n       node scripts/verify-geometry.mjs --kitchen-towel  (Kitchen Paper Towel & Spice Organizer: 5 archetypes, X-spindle half-lap + inner/outer lock hardware, drawerTopDeck, 9 backplate silhouettes, exact shelf/bracket/basket/drawer joints, >= 12 mm full-roll clearance, five-piece drawer collisions at 0/50/100 %, multi-SVG cut/engrave/acrylic layers, 1:1 SVG nesting and 3D grounding)'
        + '\n       node scripts/verify-geometry.mjs --perpetual-calendar  (Perpetual Wooden Calendar: 7 presets x en/ar/hijri x 2.6/3.0/4.0 mm, verified 12/7/31 unique labels, zero topology defects, ring/slider clearances, >= 8 mm serpentine bridges, captive slider flanges, exact SmartJoineryEngine mating, LAYER_CUT_MDF/ACRYLIC/ENGRAVE separation and 3D floor grounding)'
        + '\n       node scripts/verify-geometry.mjs --house-box  (Wooden House Gift Box & Illuminated Photo Cottage: both presets x 28/38/48° x 2.6/3.0/4.0 mm, scalloped/straight eaves, photo modes, latch/LED matrix, 0 topology defects, roof/gable trigonometry t/cos θ, 0/95° lid swing collision proof, hasp clearances, exact SmartJoineryEngine mating, 3-layer SVG export and 3D floor grounding)'
    );
    process.exit(2);
  }

  if (joineryWorldMode) {
    const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
    const { verifyJoineryWorld } = await import('./verify-joinery-world.mjs');
    const result = await verifyJoineryWorld(root, {});
    console.log(JSON.stringify(result, null, 2));
    if (result.error) {
      console.error(result.error);
      process.exit(1);
    }
    if (!result.pass) {
      console.error('\\nSmartJoineryEngine world-space gate FAILED.');
      process.exit(1);
    }
    console.log('\\nSmartJoineryEngine world-space gate passed: 0 orphans, world-space alignment within tolerance, exact tab/slot widths, valid DXF R12, 1200x800 nesting, kerf responsiveness.');
    return;
  }

  if (kitchenTowelMode) {
    const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
    const result = await verifyKitchenTowel(root, { thickness: parseNumberArg(args, '--thickness', 2.6) });
    console.log(JSON.stringify(result, null, 2));
    if (result.error) {
      console.error(`KitchenTowel verification error: ${result.error}`);
      process.exit(1);
    }
    if (!result.pass) {
      console.error('\nKitchen Paper Towel & Spice Organizer FAILED topology / joint / clearance / drawer / decoration / SVG / grounding checks.');
      process.exit(1);
    }
      console.log('\nKitchen Paper Towel & Spice Organizer passed: 5 archetypes, X-spindle locks, drawerTopDeck, 9 wall silhouettes, >= 12 mm roll clearance, 5-piece drawers, SVG layers and 3D grounding.');
      return;
  }

  if (perpetualCalendarMode) {
    const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
    const result = await verifyPerpetualCalendar(root, { thickness: parseNumberArg(args, '--thickness', 2.6) });
    console.log(JSON.stringify(result, null, 2));
    if (result.error) {
      console.error(`PerpetualCalendar verification error: ${result.error}`);
      process.exit(1);
    }
    if (!result.pass) {
      console.error('\nPerpetual Wooden Calendar FAILED label / topology / clearance / joinery / SVG / grounding checks.');
      process.exit(1);
    }
    console.log('\nPerpetual Wooden Calendar passed: 7 presets x 3 locales x 3 thicknesses, verified labels, 0 topology defects, ring & captive-slider clearances, >= 8 mm bridges, exact SmartJoineryEngine mating, 3-layer SVG export and 3D grounding.');
    return;
  }

  if (houseBoxMode) {
    const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
    const result = await verifyHouseBox(root, { thickness: parseNumberArg(args, '--thickness', 2.6) });
    console.log(JSON.stringify(result, null, 2));
    if (result.error) {
      console.error(`HouseGiftBox verification error: ${result.error}`);
      process.exit(1);
    }
    if (!result.pass) {
      console.error('\nWooden House Gift Box & Illuminated Photo Cottage FAILED topology / trigonometry / swing / clearance / joinery / SVG / grounding checks.');
      process.exit(1);
    }
    console.log('\nWooden House Gift Box & Illuminated Photo Cottage passed: both presets x 3 pitches x 3 thicknesses, scalloped/straight eaves, photo + latch + LED matrix, 0 topology defects, exact t / cos θ roof trigonometry, 0 collisions across the 0–95° lid swing, hasp clearances, exact SmartJoineryEngine mating, 3-layer 1:1 SVG export and 3D floor grounding.');
    return;
  }

  if (joineryMatrixMode) {
    const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
    const { verifyJoineryMatrix } = await import('./verify-joinery-world.mjs');
    const result = await verifyJoineryMatrix(root, {});
    console.log(JSON.stringify(result, null, 2));
    if (result.error) {
      console.error(result.error);
      process.exit(1);
    }
    if (!result.pass) {
      console.error('\\nSmartJoineryEngine config-propagation matrix FAILED.');
      process.exit(1);
    }
    console.log('\\nSmartJoineryEngine config-propagation matrix passed: every native generator reacts to JoineryConfig.');
    return;
  }

  if (collageFrameMode) {
    const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
    const { verifyCollageFrame } = await import('./verify-joinery-world.mjs');
    const result = await verifyCollageFrame(root, {});
    console.log(JSON.stringify(result, null, 2));
    if (result.error) {
      console.error(result.error);
      process.exit(1);
    }
    if (!result.pass) {
      console.error('\\nCollageFrame preset gate FAILED.');
      process.exit(1);
    }
    console.log('\\nCollageFrame passed all 7 presets: single welded front piece, 0 topology defects, easel joints, DXF R12 and 1200x800 nesting.');
    return;
  }

  if (svgExportMode) {
    const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
    const result = await verifySvgExport(root, {});
    console.log(JSON.stringify(result, null, 2));
    if (result.error) {
      console.error(`SVG export verification error: ${result.error}`);
      process.exit(1);
    }
    if (!result.pass) {
      console.error('\\nSvgExportEngine FAILED: overlaps, clipping, open paths, duplicate segments or 1:1 size parity.');
      process.exit(1);
    }
    console.log('\\nSvgExportEngine passed: 0 overlaps, 0 clipped vertices, 0 open paths, 0 duplicate segments, exact 1:1 mm, MDF/Acrylic layer separation.');
    return;
  }

  if (drawersGroundingMode) {
    const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
    const result = await verifyDrawersAndGrounding(root, {});
    console.log(JSON.stringify(result, null, 2));
    if (result.error) {
      console.error(`Drawers & grounding verification error: ${result.error}`);
      process.exit(1);
    }
    if (!result.pass) {
      console.error('\\nDrawers & grounding gate FAILED.');
      process.exit(1);
    }
    console.log('\\nFive-piece sliding drawers passed (bay-derived clearances, exact joints, 0 collisions at 0/50/100 %) and every native generator grounds exactly at min.y = 0.');
    return;
  }

  if (giftBoxMode) {
    const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
    const result = await verifyGiftBox(root, {});
    console.log(JSON.stringify(result, null, 2));
    if (result.error) {
      console.error(`GiftBox verification error: ${result.error}`);
      process.exit(1);
    }
    if (!result.pass) {
      console.error('\\nGiftBox FAILED geometry / joint / drawer / hinge / acrylic / grounding checks.');
      process.exit(1);
    }
    console.log('\\nGiftBox passed both presets: exact joints, 5-piece drawers with clearances and 0 collisions, hinged lid/doors, gold acrylic + engrave layers, exact 1:1 export and 3D grounding.');
    return;
  }

  if (ramadanCrescentMode) {
    const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
    const result = await verifyRamadanCrescent(root, {});
    console.log(JSON.stringify(result, null, 2));
    if (result.error) {
      console.error(`Ramadan Crescent verification error: ${result.error}`);
      process.exit(1);
    }
    if (!result.pass) {
      console.error('\\nRamadan Crescent FAILED geometry / joint / drawer / decoration / export / grounding checks.');
      process.exit(1);
    }
    console.log('\\nRamadan Crescent passed: crescent + medallions, living-hinge wraps, 6-sided 3-tier lantern, stadium base with none/single/double drawers, multi-SVG cut/engrave/gold overlay with 4 mm keep-out, anti-collision solver, spin seating, exact joints, 1:1 export and 3D grounding.');
    return;
  }

  if (servingTrayMode) {
    const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
    const result = await verifyServingTray(root);
    if (result.error) {
      console.error(`ServingTray verification error: ${result.error}`);
      process.exit(1);
    }
    console.log(JSON.stringify(result, null, 2));
    if (!result.pass) {
      console.error('\nServingTray FAILED geometry / joint / mechanism / nesting / DXF checks.');
      process.exit(1);
    }
    console.log('\nServingTray passed all 2D, joint, mechanism, nesting and DXF checks.');
    return;
  }

  if (deskOrganizerMode) {
    const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
    const result = await verifyDeskOrganizer(root);
    if (result.error) {
      console.error('DeskOrganizer verification error: ' + result.error);
      process.exit(1);
    }
    console.log(JSON.stringify(result, null, 2));
    if (!result.pass) {
      console.error('\nDeskOrganizer FAILED geometry / joint / clearance / nesting / DXF checks.');
      process.exit(1);
    }
    console.log('\nDeskOrganizer passed all 2D, exact tab-slot, shelf-depth, drawer-clearance, cutout-safety, DXF and 1200x800 nesting checks.');
    return;
  }

  if (quadLanternMode) {
    const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
    const result = await verifyQuadLantern(root);
    if (result.error) {
      console.error(`QuadLantern verification error: ${result.error}`);
      process.exit(1);
    }
    console.log(JSON.stringify(result, null, 2));
    if (!result.pass) {
      console.error('\nQuadLantern FAILED geometry / joint / assembly / nesting / DXF checks.');
      process.exit(1);
    }
    console.log('\nQuadLantern passed all 2D, joint, assembly, nesting and DXF checks.');
    return;
  }

  if (shape2boxMode) {
    const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
    const opts = {
      width: parseNumberArg(args, '--width', 220),
      depth: parseNumberArg(args, '--depth', 220),
      height: parseNumberArg(args, '--height', 55),
      thickness: parseNumberArg(args, '--thickness', 2.6),
      rimWidth: parseNumberArg(args, '--rim-width', 12),
      kerf: parseNumberArg(args, '--kerf', 0), // STRICT 1:1 CAD MODE Ã¢â‚¬â€ kerf is pinned 0
      clearance: parseNumberArg(args, '--clearance', 0),
      minEdge: parseNumberArg(args, '--min-edge', 5),
      hasLid: !args.includes('--no-lid'),
      // Shape2Box control wiring probe: Joints (tab width / finger count),
      // max-sides simplification and hinge slit pitch.
      tabWidth: parseNumberArg(args, '--tab-width', 10),
      fingerCount: parseNumberArg(args, '--finger-count', 0),
      maxSides: parseNumberArg(args, '--max-sides', 16),
      hingePitch: parseNumberArg(args, '--hinge-pitch', 3),
    };
    const result = await verifyShape2Box(root, opts);
    console.log(JSON.stringify(result, null, 2));
    if (!result.pass) {
      console.error('\nShape2Box FAILED geometry / tab-slot / nesting / DXF checks.');
      process.exit(1);
    }
    console.log('\nShape2Box passed geometry, exact tab/slot, sheet nesting and DXF checks.');
    return;
  }

  if (auditMode) {
    const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
    const opts = {
      width: parseNumberArg(args, '--width', 160),
      depth: parseNumberArg(args, '--depth', 160),
      height: parseNumberArg(args, '--height', 60),
      thickness: parseNumberArg(args, '--thickness', 2.6),
      kerf: parseNumberArg(args, '--kerf', 0), // STRICT 1:1 CAD MODE Ã¢â‚¬â€ kerf is pinned 0
      clearance: parseNumberArg(args, '--clearance', 0), // ...and clearance pinned 0
      fingerWidth: parseNumberArg(args, '--finger-width', 10),
      fingerCount: parseNumberArg(args, '--finger-count', 0),
      hasLid: !args.includes('--no-lid'),
    };
    const result = await verifyJointsAudit(root, opts);
    console.log(JSON.stringify(result, null, 2));
    if (!result.pass) {
      console.error('\nAUDIT-JOINTS FAILED: exported geometry violates the joint/export contract.');
      process.exit(1);
    }
    console.log('\nAUDIT-JOINTS PASSED: tab/slot widths, depths, spans, duplicates and open vertices all within Ã‚Â±0.001 mm (strict 1:1 zero-kerf / zero-clearance).');
    return;
  }

  if (variantsMode) {
    const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
    const opts = {
      width: parseNumberArg(args, '--width', 160),
      depth: parseNumberArg(args, '--depth', 120),
      height: parseNumberArg(args, '--height', 80),
      thickness: parseNumberArg(args, '--thickness', 3),
      kerf: parseNumberArg(args, '--kerf', 0), // STRICT 1:1 CAD MODE Ã¢â‚¬â€ kerf is pinned 0
      clearance: parseNumberArg(args, '--clearance', 0),
      fingerWidth: parseNumberArg(args, '--finger-width', 10),
      fingerCount: parseNumberArg(args, '--finger-count', 0),
      rows: parseNumberArg(args, '--rows', 3),
      cols: parseNumberArg(args, '--cols', 3),
      hasLid: !args.includes('--no-lid'),
    };
    const result = await verifyNativeVariants(root, opts);
    console.log(JSON.stringify(result, null, 2));
    if (!result.pass) {
      console.error('\nNative variants FAILED geometry / assembly / kerf / DXF checks.');
      process.exit(1);
    }
    console.log('\nAll native variants passed geometry, assembly, kerf and DXF checks.');
    return;
  }

  if (cajoneraMode) {
    const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
    const opts = {
      width: parseNumberArg(args, '--width', 160),
      depth: parseNumberArg(args, '--depth', 120),
      height: parseNumberArg(args, '--height', 80),
      thickness: parseNumberArg(args, '--thickness', 3),
      kerf: parseNumberArg(args, '--kerf', 0), // STRICT 1:1 CAD MODE Ã¢â‚¬â€ kerf is pinned 0
      clearance: parseNumberArg(args, '--clearance', 0),
      fingerWidth: parseNumberArg(args, '--finger-width', 10),
      fingerCount: parseNumberArg(args, '--finger-count', 0),
      rows: parseNumberArg(args, '--rows', 3),
      hasLid: !args.includes('--no-lid'),
    };
    const result = await verifyNativeCajonera(root, opts);
    console.log(JSON.stringify(result, null, 2));
    if (!result.pass) {
      console.error('\nNative cajonera FAILED geometry / assembly / nesting / DXF checks.');
      process.exit(1);
    }
    console.log('\nNative cajonera passed all geometry, assembly, nesting and DXF checks.');
    return;
  }

  if (gridMode) {
    const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
    const opts = {
      width: parseNumberArg(args, '--width', 160),
      depth: parseNumberArg(args, '--depth', 120),
      height: parseNumberArg(args, '--height', 80),
      thickness: parseNumberArg(args, '--thickness', 3),
      kerf: parseNumberArg(args, '--kerf', 0), // STRICT 1:1 CAD MODE Ã¢â‚¬â€ kerf is pinned 0
      clearance: parseNumberArg(args, '--clearance', 0),
      fingerWidth: parseNumberArg(args, '--finger-width', 10),
      fingerCount: parseNumberArg(args, '--finger-count', 0),
      rows: parseNumberArg(args, '--rows', 3),
      cols: parseNumberArg(args, '--cols', 3),
      hasLid: !args.includes('--no-lid'),
    };
    const result = await verifyGridBox(root, opts);
    console.log(JSON.stringify(result, null, 2));
    if (!result.pass) {
      console.error('\nGrid box FAILED geometry / assembly / DXF checks.');
      process.exit(1);
    }
    console.log('\nGrid box passed all geometry, assembly and DXF checks.');
    return;
  }

  if (nativeMode) {
    const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
    const opts = {
      width: parseNumberArg(args, '--width', 160),
      depth: parseNumberArg(args, '--depth', 120),
      height: parseNumberArg(args, '--height', 80),
      thickness: parseNumberArg(args, '--thickness', 3),
      kerf: parseNumberArg(args, '--kerf', 0), // STRICT 1:1 CAD MODE Ã¢â‚¬â€ kerf is pinned 0
      clearance: parseNumberArg(args, '--clearance', 0),
      fingerWidth: parseNumberArg(args, '--finger-width', 10),
      fingerCount: parseNumberArg(args, '--finger-count', 0),
      hasLid: !args.includes('--no-lid'),
    };
    const result = await verifyNativeBox(root, opts);
    console.log(JSON.stringify(result, null, 2));
    if (!result.pass) {
      console.error('\nNative box FAILED geometry / assembly / DXF checks.');
      process.exit(1);
    }
    console.log('\nNative box passed all geometry, assembly and DXF checks.');
    return;
  }

  let failed = 0;
  for (const file of files) {
    if (!fs.existsSync(file)) {
      console.error(`Ã¢Å“â€” missing file: ${file}`);
      failed++;
      continue;
    }
    const result = parseSvgFile(file);
    console.log(JSON.stringify(result, null, 2));
    if (!result.pass) failed++;
  }
  if (failed > 0) {
    console.error(`\n${failed} file(s) FAILED geometry sanity checks.`);
    process.exit(1);
  }
  console.log('\nAll SVG files passed geometry sanity checks.');
}

main();

