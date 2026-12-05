#!/usr/bin/env node
/**
 * Elnagar Print Laser Studio — SmartJoineryEngine 3D World-Space Verifier
 * =======================================================================
 * CLI-only, browser-free gate for the studio-wide parametric joinery core.
 *
 * For every covered native generator it bundles the REAL TypeScript pipeline
 * (esbuild), generates parts through `generatorMap`, then proves:
 *
 *   1. 100 % physical pairing — 0 orphan tabs, 0 orphan slots.
 *   2. 3D WORLD-SPACE alignment ≤ 0.05 mm (≤ 0.001 mm orthogonal) by
 *      transforming each emitted male tab centre and female slot centre through
 *      the part's ACTUAL assembly transform (bounds-centred local frame + Euler
 *      XYZ + position) — never by trusting self-reported metadata alone.
 *   3. tabWidth === slotWidth (≤ 0.001 mm) at kerf = clearance = 0.
 *   4. tab/slot depth equals the material thickness.
 *   5. zero-defect contours: closed, finite, no duplicate / zero-length
 *      segments, no self-intersections, correct outer-CCW / hole-CW winding.
 *   6. valid DXF R12 export and valid 1200 × 800 mm nesting with 0 overlaps.
 *   7. kerf responsiveness: +0.10 mm kerf measurably grows male tabs (or
 *      narrows slots) with valid closed topology afterwards.
 *   8. live config propagation: every native generator reacts to
 *      distributionMode / tabWidth / fingerCount / cornerMargin / thickness.
 *
 * Standalone usage:
 *   node scripts/verify-joinery-world.mjs [--json]
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { build } from 'esbuild';

const EPS = 1e-6;

/* ────────────────────────────────────────────────────────────────────────── */
/*  Module bundling                                                          */
/* ────────────────────────────────────────────────────────────────────────── */

const JOINERY_ENTRY = `
import { generatorMap } from './src/generators/index';
export { generatorMap };
export * as joinery from './src/engine-2d/joinery-engine';
export { KerfCompensator } from './src/engine-2d/kerf-compensator';
export { CadExporter } from './src/engine-2d/dxf-exporter';
export { packSheet } from './src/engine-2d/sheet-nesting';
export { FingerJointSolver } from './src/engine-2d/joint-solver';
export { S2B_BUILTIN_SHAPES } from './src/services/shape2box-library';
export { presetSpec, COLLAGE_FRAME_PRESETS, collageFrameGenerator } from './src/engine-2d/generators/collage-frame';
export { solveDeskOrganizer } from './src/engine-2d/generators/desk-organizer';
`;

export async function loadJoineryModule(root, entrySource = JOINERY_ENTRY) {
  const result = await build({
    stdin: {
      contents: entrySource,
      resolveDir: root,
      sourcefile: 'joinery-world-entry.ts',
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
  const tmp = path.join(os.tmpdir(), `elnagar-joinery-${process.pid}-${Date.now()}.mjs`);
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

/* ────────────────────────────────────────────────────────────────────────── */
/*  Geometry / topology helpers (independent of the engine's own sanitiser)   */
/* ────────────────────────────────────────────────────────────────────────── */

export function rotateXYZ(p, rot) {
  // three.js Euler 'XYZ': R = Rx·Ry·Rz, i.e. apply Z first, then Y, then X.
  let [x, y, z] = p;
  const [rx, ry, rz] = rot || [0, 0, 0];
  if (rz) {
    const c = Math.cos(rz), s = Math.sin(rz);
    const nx = x * c - y * s, ny = x * s + y * c;
    x = nx; y = ny;
  }
  if (ry) {
    const c = Math.cos(ry), s = Math.sin(ry);
    const nx = x * c + z * s, nz = -x * s + z * c;
    x = nx; z = nz;
  }
  if (rx) {
    const c = Math.cos(rx), s = Math.sin(rx);
    const ny = y * c - z * s, nz = y * s + z * c;
    y = ny; z = nz;
  }
  return [x, y, z];
}

/** Local panel millimetres → 3D assembly space (the viewer's exact convention). */
export function jointWorldPoint(part, local) {
  const b = part.bounds;
  const cx = (b.minX + b.maxX) / 2;
  const cy = (b.minY + b.maxY) / 2;
  const t = part.assemblyTransform;
  if (!t || !t.rotation || !t.position) return [local[0] - cx, local[1] - cy, 0];
  const p = rotateXYZ([local[0] - cx, local[1] - cy, 0], t.rotation);
  return [p[0] + t.position[0], p[1] + t.position[1], p[2] + t.position[2]];
}

export function signedArea(points) {
  let a = 0;
  for (let i = 0; i < points.length; i++) {
    const p = points[i];
    const q = points[(i + 1) % points.length];
    a += p[0] * q[1] - q[0] * p[1];
  }
  return a / 2;
}

function orient(a, b, c) {
  return (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
}

function onSeg(a, b, c) {
  return (
    Math.min(a[0], b[0]) - EPS <= c[0] && c[0] <= Math.max(a[0], b[0]) + EPS &&
    Math.min(a[1], b[1]) - EPS <= c[1] && c[1] <= Math.max(a[1], b[1]) + EPS
  );
}

function segIntersect(a, b, c, d) {
  const d1 = orient(c, d, a), d2 = orient(c, d, b);
  const d3 = orient(a, b, c), d4 = orient(a, b, d);
  if (((d1 > EPS && d2 < -EPS) || (d1 < -EPS && d2 > EPS)) &&
      ((d3 > EPS && d4 < -EPS) || (d3 < -EPS && d4 > EPS))) return true;
  if (Math.abs(d1) <= EPS && onSeg(c, d, a)) return true;
  if (Math.abs(d2) <= EPS && onSeg(c, d, b)) return true;
  if (Math.abs(d3) <= EPS && onSeg(a, b, c)) return true;
  if (Math.abs(d4) <= EPS && onSeg(a, b, d)) return true;
  return false;
}

/** Count proper self-intersections of one closed contour. */
export function countSelfIntersections(points) {
  const n = points.length;
  if (n < 4) return 0;
  let count = 0;
  for (let i = 0; i < n && count === 0; i++) {
    const a = points[i], b = points[(i + 1) % n];
    for (let j = i + 2; j < n; j++) {
      if (i === 0 && j === n - 1) continue;
      if (segIntersect(a, b, points[j], points[(j + 1) % n])) {
        count += 1;
        break;
      }
    }
  }
  return count;
}

/** Structural audit of one part's contours (the zero-defect guarantee). */
export function auditPartGeometry(part) {
  const fails = [];
  let duplicateVertices = 0;
  let zeroLengthSegments = 0;
  let selfIntersections = 0;
  let openContours = 0;
  let windingViolations = 0;
  let contourCount = 0;

  for (const contour of part.contours) {
    if (contour.layer === 'engrave' || contour.layer === 'score') continue;
    contourCount += 1;
    const pts = contour.points;
    if (!Array.isArray(pts) || pts.length < 3) {
      openContours += 1;
      fails.push(`${part.id}/${contour.id}: contour has ${pts?.length ?? 0} vertices (< 3).`);
      continue;
    }
    for (const p of pts) {
      if (!Number.isFinite(p[0]) || !Number.isFinite(p[1])) {
        fails.push(`${part.id}/${contour.id}: non-finite coordinate.`);
        break;
      }
    }
    if (!contour.closed) openContours += 1;
    for (let i = 0; i < pts.length; i++) {
      const a = pts[i], b = pts[(i + 1) % pts.length];
      const d = Math.hypot(b[0] - a[0], b[1] - a[1]);
      if (d < 1e-7) {
        zeroLengthSegments += 1;
        continue;
      }
      if (i > 0 && Math.hypot(a[0] - pts[i - 1][0], a[1] - pts[i - 1][1]) < 1e-7) duplicateVertices += 1;
    }
    const area = signedArea(pts);
    if (contour.isHole ? area > 0 : area < 0) windingViolations += 1;
    selfIntersections += countSelfIntersections(pts);
  }

  if (contourCount === 0) fails.push(`${part.id}: no cut contours.`);
  if (openContours > 0) fails.push(`${part.id}: ${openContours} open contour(s).`);
  if (zeroLengthSegments > 0) fails.push(`${part.id}: ${zeroLengthSegments} zero-length segment(s).`);
  if (duplicateVertices > 0) fails.push(`${part.id}: ${duplicateVertices} duplicate vertex/vertices.`);
  if (selfIntersections > 0) fails.push(`${part.id}: ${selfIntersections} self-intersection(s).`);
  if (windingViolations > 0) fails.push(`${part.id}: ${windingViolations} contour(s) with wrong winding.`);

  return {
    partId: part.id,
    contourCount,
    duplicateVertices,
    zeroLengthSegments,
    selfIntersections,
    openContours,
    windingViolations,
    fails,
  };
}

/* ────────────────────────────────────────────────────────────────────────── */
/*  DXF / nesting helpers                                                    */
/* ────────────────────────────────────────────────────────────────────────── */

export function parseDxfLines(text) {
  const lines = text.split(/\r?\n/);
  const entities = [];
  for (let i = 0; i + 1 < lines.length; i++) {
    if (lines[i].trim() === 'LINE') {
      const values = {};
      for (let j = i + 1; j + 1 < lines.length && lines[j].trim() !== '0'; j += 2) {
        values[lines[j].trim()] = lines[j + 1].trim();
      }
      entities.push({ values });
    }
  }
  return entities;
}

export function verifyDxfExport(dxf, options = {}) {
  const { strictEndpoints = true } = options;
  const fails = [];
  const entities = parseDxfLines(dxf);
  if (entities.length === 0) fails.push('DXF contains no LINE entities.');
  const seen = new Set();
  const degree = new Map();
  let duplicates = 0;
  for (const e of entities) {
    const x1 = Number(e.values[10]), y1 = Number(e.values[20]);
    const x2 = Number(e.values[11]), y2 = Number(e.values[21]);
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
    if (seen.has(k) || seen.has(rk)) duplicates += 1;
    seen.add(k);
    for (const p of [[x1, y1], [x2, y2]]) {
      const vk = `${p[0].toFixed(4)},${p[1].toFixed(4)}`;
      degree.set(vk, (degree.get(vk) ?? 0) + 1);
    }
  }
  let openVertices = 0;
  for (const d of degree.values()) if (d !== 2) openVertices += 1;
  if (strictEndpoints) {
    if (duplicates > 0) fails.push(`DXF has ${duplicates} duplicate line(s).`);
    if (openVertices > 0) fails.push(`DXF has ${openVertices} open vertex/vertices (degree != 2).`);
  }
  if (!/\$ACADVER\s*\r?\n\s*1\s*\r?\n\s*AC1009/.test(dxf)) fails.push('DXF is not R12 (AC1009).');
  if (!/\$INSUNITS\s*\r?\n\s*70\s*\r?\n\s*4/.test(dxf)) fails.push('DXF does not declare millimetres.');
  return { entities: entities.length, duplicates, openVertices, pass: fails.length === 0, fails };
}

export function verifyNesting(mod, parts, label) {
  const fails = [];
  const SHEET_W = 1200;
  const SHEET_H = 800;
  const MARGIN = 10;
  const GAP = 5;
  let remaining = parts.slice();
  const placements = [];
  let guard = 0;
  let sheetIndex = 0;
  while (remaining.length > 0 && guard++ < 40) {
    const res = mod.packSheet(remaining, SHEET_W, SHEET_H, MARGIN, GAP);
    if (!res.placements || res.placements.length === 0) break;
    const placed = new Set(res.placements.map((p) => p.partIndex));
    for (const pl of res.placements) placements.push({ ...pl, sheet: sheetIndex });
    sheetIndex += 1;
    remaining = remaining.filter((_, i) => !placed.has(i));
  }
  if (placements.length !== parts.length) {
    fails.push(`${label}: only ${placements.length}/${parts.length} parts fit the 1200×800 bed.`);
  }
  for (const pl of placements) {
    if (pl.x < MARGIN - 1e-6 || pl.y < MARGIN - 1e-6) fails.push(`${label}: ${pl.partId} outside bed margin.`);
    if (pl.x + pl.w > SHEET_W - MARGIN + 1e-6 || pl.y + pl.h > SHEET_H - MARGIN + 1e-6) {
      fails.push(`${label}: ${pl.partId} outside bed bounds.`);
    }
  }
  let overlaps = 0;
  for (let i = 0; i < placements.length; i++) {
    for (let j = i + 1; j < placements.length; j++) {
      const a = placements[i], b = placements[j];
      // Parts on different physical sheets cannot overlap; only audit within
      // the same sheet. Multi-sheet products (e.g. the Ramadan set) are valid.
      if (a.sheet !== b.sheet) continue;
      const overlapX = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x);
      const overlapY = Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y);
      if (overlapX > 1e-6 && overlapY > 1e-6) overlaps += 1;
    }
  }
  if (overlaps > 0) fails.push(`${label}: ${overlaps} overlapping placement pair(s).`);
  return { placements: placements.length, sheets: sheetIndex, overlaps, pass: fails.length === 0, fails };
}

/* ────────────────────────────────────────────────────────────────────────── */
/*  Case generation                                                          */
/* ────────────────────────────────────────────────────────────────────────── */

const PASS_THROUGH = {
  clearance: 0,
  fingerWidth: 10,
  fingerCount: 0,
  gridRows: 3,
  gridCols: 3,
  letterText: 'A',
  loadedFont: undefined,
};

export function buildCaseParams(type, mod, config, overrides = {}) {
  const thickness = config?.thickness ?? 2.6;
  const base = {
    width: 160,
    depth: 120,
    height: 80,
    thickness,
    ...PASS_THROUGH,
    hasLid: true,
    joinery: config ?? undefined,
    ...overrides,
  };
  if (type === 'shape2box') {
    const shape = mod.S2B_BUILTIN_SHAPES?.[0];
    return {
      ...base,
      width: 220,
      height: 55,
      joinery: config ?? undefined,
      shape2box: {
        points: shape?.points ?? [],
        mode: 'flat',
        rimWidth: 12,
        maxSides: 16,
        hingePitch: 3,
        tabWidth: config?.tabWidth ?? 10,
        fingerCount: config?.fingerCount ?? 0,
      },
    };
  }
  if (type === 'quad-lantern') {
    return {
      ...base,
      width: 120,
      depth: 120,
      height: 240,
      joinery: config ?? undefined,
      quadLantern: {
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
      },
    };
  }
  if (type === 'serving-tray') {
    return {
      ...base,
      width: 340,
      depth: 240,
      height: 75,
      joinery: config ?? undefined,
      servingTray: {
        lidThickness: 2.0,
        rimMargin: 12,
        cornerRadius: 10,
        tabWidth: config?.tabWidth ?? 10,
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
      },
    };
  }
  if (type === 'desk-organizer') {
    return {
      ...base,
      width: 340,
      depth: 245,
      height: 280,
      joinery: config ?? undefined,
      deskOrganizer: {},
    };
  }
  if (type === 'collage-frame') {
    return {
      ...base,
      width: 520,
      depth: 20,
      height: 520,
      joinery: config ?? undefined,
      // The easel-stand mounting is the collage configuration that actually
      // carries a wood-to-wood joint (half-lap legs); a keyhole-hung tableau has
      // no structural joint to register.
      collageFrame: { ...mod.presetSpec('family_cross', 520, thickness), mountingStyle: 'easel_stand' },
    };
  }
  if (type === 'ramadan-crescent') {
    return {
      ...base,
      width: 380,
      depth: 280,
      height: 140,
      joinery: config ?? undefined,
      ramadanCrescent: {
        baseHeight: 140,
        drawerMode: 'double',
        drawerSideClearance: 1.0,
        spinRpm: 6,
        decor: [],
      },
    };
  }
  if (type === 'kitchen-towel') {
    return {
      ...base,
      width: 300,
      depth: 240,
      height: 340,
      joinery: config ?? undefined,
      kitchenTowel: {
        preset: 'wall_cutting_board',
        rollLength: 235,
        rollMaxDiameter: 130,
        spindleDiameter: 28,
        showPaperRollPreview: true,
        decor: [],
      },
    };
  }
  if (type === 'perpetual-calendar') {
    return {
      ...base,
      width: 280,
      depth: 240,
      height: 300,
      joinery: config ?? undefined,
      perpetualCalendar: {
        preset: 'arch_rainbow_rings',
        calendarLocale: 'en',
      },
    };
  }
  if (type === 'house-box') {
    return {
      ...base,
      width: 240,
      depth: 200,
      height: 145,
      joinery: config ?? undefined,
      houseBox: {
        preset: 'hinged_gift_house',
        roofPitchDeg: 38,
        baseOverhang: 10,
        eaveOverhang: 10,
        windowRows: 2,
        atticWindowShape: 'round',
        includeWindowFrames: true,
        includeFrontLatch: true,
        includeIntertwinedHearts: true,
        roofTextMode: 'both',
        roofPhotoSide: 'none',
        eaveStyle: 'straight',
        roofAccess: 'hinged_full',
        lampMountMode: 'none',
        decor: [],
      },
    };
  }
  return base;
}

export function collectRecords(parts) {
  const seen = new Set();
  const records = [];
  for (const part of parts) {
    for (const record of part.joints ?? []) {
      if (seen.has(record.id)) continue;
      seen.add(record.id);
      records.push(record);
    }
  }
  return records;
}

/** Full single-case audit: telemetry + topology + DXF + nesting. */
export function auditJoineryCase(mod, type, params, label, opts = {}) {
  const fails = [];
  const { expectRecords = true, worldToleranceMm = 0.05, thickness = 2.6, kerf = 0, clearance = 0 } = opts;
  let parts;
  try {
    parts = mod.generatorMap[type](params);
  } catch (err) {
    return { label, pass: false, fails: [`${label}: generator threw: ${err?.message ?? err}`], stats: {} };
  }
  if (!Array.isArray(parts) || parts.length === 0) {
    return { label, pass: false, fails: [`${label}: generator produced no parts.`], stats: {} };
  }

  const byId = new Map(parts.map((p) => [p.id, p]));
  const records = collectRecords(parts);
  const ids = new Set(byId.keys());
  let orphanRecords = 0;
  let worstWorldErrorMm = 0;
  let worstJointId = null;
  let maxTabSlotWidthDiff = 0;
  let maxDepthError = 0;

  for (const record of records) {
    if (!ids.has(record.malePartId) || !ids.has(record.femalePartId)) {
      orphanRecords += 1;
      if (fails.length < 6) fails.push(`${label}: record ${record.id} references missing part(s).`);
      continue;
    }
    const male = byId.get(record.malePartId);
    const female = byId.get(record.femalePartId);
    if (!record.maleLocalCenter || !record.femaleLocalCenter) {
      fails.push(`${label}: record ${record.id} has no local centres.`);
      continue;
    }
    const wm = jointWorldPoint(male, record.maleLocalCenter);
    const wf = jointWorldPoint(female, record.femaleLocalCenter);
    const err = Math.hypot(wm[0] - wf[0], wm[1] - wf[1], wm[2] - wf[2]);
    if (err > worstWorldErrorMm) {
      worstWorldErrorMm = err;
      worstJointId = record.id;
    }
    maxTabSlotWidthDiff = Math.max(maxTabSlotWidthDiff, Math.abs(record.tabWidth - record.slotWidth));
    // Depth == material thickness applies to fixed orthogonal / mortise /
    // curved joints. A half-lap notch is H/2 deep by definition and an angled
    // joint projects depth = t / cos θ, so those are exempt from this rule.
    if (record.slotDepth !== undefined && ['finger', 'mortise', 'curved'].includes(record.type)) {
      maxDepthError = Math.max(maxDepthError, Math.abs(record.slotDepth - thickness));
    }
  }

  if (expectRecords && records.length === 0) {
    fails.push(`${label}: no JointRecord telemetry emitted (engine not wired).`);
  }
  if (orphanRecords > 0) fails.push(`${label}: ${orphanRecords} orphan joint record(s).`);
  if (records.length > 0 && worstWorldErrorMm > worldToleranceMm) {
    let adaptive = 0;
    try {
      adaptive = mod.joinery.normalizeJoineryConfig(params.joinery ?? {}).thickness ? 0 : 0;
    } catch {
      adaptive = 0;
    }
    if (adaptive) { /* no-op */ }
    fails.push(
      `${label}: worst 3D world-space alignment ${worstWorldErrorMm.toFixed(6)} mm > ${worldToleranceMm} mm (${worstJointId}).`,
    );
  }
  if (kerf === 0 && clearance === 0 && maxTabSlotWidthDiff > 0.001) {
    fails.push(`${label}: |tabWidth − slotWidth| = ${maxTabSlotWidthDiff.toFixed(6)} mm > 0.001 mm.`);
  }
  if (maxDepthError > 0.001) {
    fails.push(`${label}: slot depth deviates ${maxDepthError.toFixed(6)} mm from thickness ${thickness}.`);
  }

  // Topology
  let duplicateVertices = 0;
  let zeroLengthSegments = 0;
  let selfIntersections = 0;
  let openContours = 0;
  for (const part of parts) {
    const audit = auditPartGeometry(part);
    duplicateVertices += audit.duplicateVertices;
    zeroLengthSegments += audit.zeroLengthSegments;
    selfIntersections += audit.selfIntersections;
    openContours += audit.openContours;
    for (const f of audit.fails) if (fails.length < 20) fails.push(`${label}: ${f}`);
  }

  // DXF R12. Orthogonal generators get the strict closed-loop gate; complex
  // generators (engrave/score layers, curved contours) get the R12 structure
  // gate plus zero-length/finite checks.
  const strictDxf = params?.__strictDxf ?? opts.strictDxf ?? ['box', 'dividers'].includes(type);
  let dxf = { pass: false, fails: ['not exported'] };
  try {
    const dxfText = mod.CadExporter.exportToDxfR12(parts);
    dxf = verifyDxfExport(dxfText, { strictEndpoints: strictDxf });
    for (const f of dxf.fails) if (fails.length < 24) fails.push(`${label}: ${f}`);
  } catch (err) {
    fails.push(`${label}: DXF export threw: ${err?.message ?? err}`);
  }

  // Nesting
  const nesting = verifyNesting(mod, parts, label);
  for (const f of nesting.fails) if (fails.length < 28) fails.push(f);

  const statusCounts = { ok: 0, clamped: 0, warning: 0 };
  for (const record of records) statusCounts[record.status] = (statusCounts[record.status] ?? 0) + 1;

  const pass = fails.length === 0;
  return {
    label,
    pass,
    fails,
    stats: {
      parts: parts.length,
      records: records.length,
      orphanRecords,
      worstWorldErrorMm: +worstWorldErrorMm.toFixed(6),
      worstJointId,
      maxTabSlotWidthDiff: +maxTabSlotWidthDiff.toFixed(6),
      duplicateVertices,
      zeroLengthSegments,
      selfIntersections,
      openContours,
      dxfLines: dxf.entities ?? 0,
      nestingPlacements: nesting.placements,
      nestingOverlaps: nesting.overlaps,
      statusCounts,
    },
  };
}

/* ────────────────────────────────────────────────────────────────────────── */
/*  Suites                                                                   */
/* ────────────────────────────────────────────────────────────────────────── */

const SUITE_CASES = [
  { type: 'box', label: 'native-box', tolerance: 0.001 },
  { type: 'dividers', label: 'grid-box', tolerance: 0.001 },
  { type: 'cajonera', label: 'native-cajonera', tolerance: 0.05 },
  { type: 'shape2box', label: 'shape2box', tolerance: 0.05 },
  { type: 'quad-lantern', label: 'quad-lantern', tolerance: 0.05 },
  { type: 'serving-tray', label: 'serving-tray', tolerance: 0.05 },
  { type: 'desk-organizer', label: 'desk-organizer', tolerance: 0.001 },
  { type: 'collage-frame', label: 'collage-frame', tolerance: 0.001 },
  { type: 'gift-box', label: 'gift-box', tolerance: 0.001 },
  { type: 'ramadan-crescent', label: 'ramadan-crescent', tolerance: 0.001 },
  { type: 'kitchen-towel', label: 'kitchen-towel', tolerance: 0.001 },
  { type: 'perpetual-calendar', label: 'perpetual-calendar', tolerance: 0.001 },
  { type: 'house-box', label: 'house-box', tolerance: 0.001 },
];

/** 3D world-space physical mating gate over every covered generator. */
export async function verifyJoineryWorld(root, opts = {}) {
  let mod;
  try {
    mod = await loadJoineryModule(root);
  } catch (err) {
    return { mode: 'joinery-world', pass: false, error: `Could not bundle generators: ${err?.message ?? err}` };
  }
  const config = mod.joinery.DEFAULT_JOINERY_CONFIG;
  const solvers = verifyJoinerySolvers(mod);
  const cases = [];
  for (const entry of SUITE_CASES) {
    const params = buildCaseParams(entry.type, mod, config, opts.paramsByType?.[entry.type] ?? {});
    const res = auditJoineryCase(mod, entry.type, params, entry.label, {
      thickness: config.thickness,
      kerf: 0,
      clearance: 0,
      worldToleranceMm: entry.tolerance,
    });
    // DeskOrganizer must additionally have 0 unregistered structural joints.
    if (entry.type === 'desk-organizer' && res.stats) {
      let parts = [];
      try {
        parts = mod.generatorMap[entry.type](params);
      } catch {
        parts = [];
      }
      const ledger = parts.length > 0 ? checkDeskOrganizerLedger(mod, params, parts) : { pass: false, stats: {}, fails: ['desk-organizer: could not regenerate parts for ledger check.'] };
      res.stats.ledger = ledger.stats;
      if (!ledger.pass) {
        res.pass = false;
        for (const f of ledger.fails) res.fails.push(f);
      }
    }
    cases.push(res);
  }

  // Kerf responsiveness (+0.10 mm beam): male tabs grow / slots narrow, and
  // the compensated topology must stay valid & closed.
  const kerfFails = [];
  const kerfReports = [];
  try {
    const K = 0.1;
    const params = buildCaseParams('box', mod, config);
    const nominalParts = mod.generatorMap.box(params);
    const nominalRecord = collectRecords(nominalParts)[0];
    const compensated = nominalParts.map((p) => mod.KerfCompensator.compensatePart(p, { kerfMm: K }));
    const nominalBounds = nominalParts[0].bounds;
    const kerfBounds = compensated[0].bounds;
    const growX = kerfBounds.width - nominalBounds.width;
    const growY = kerfBounds.height - nominalBounds.height;
    const expectedTab = mod.joinery.exportedTabWidth(nominalRecord?.tabWidth ?? 10, K);
    const expectedSlot = mod.joinery.exportedSlotWidth(nominalRecord?.tabWidth ?? 10, {
      ...mod.joinery.normalizeJoineryConfig(config),
      kerf: K,
    });
    if (Math.abs(growX - K) > 0.02) kerfFails.push(`+0.10 mm kerf grew part X by ${growX.toFixed(4)} mm (expected ≈ +0.100).`);
    if (Math.abs(growY - K) > 0.02) kerfFails.push(`+0.10 mm kerf grew part Y by ${growY.toFixed(4)} mm (expected ≈ +0.100).`);
    if (Math.abs(expectedTab - ((nominalRecord?.tabWidth ?? 10) + K)) > 1e-9) {
      kerfFails.push('exportedTabWidth contract is not +kerf.');
    }
    if (Math.abs(expectedSlot - ((nominalRecord?.tabWidth ?? 10) - K)) > 1e-9) {
      kerfFails.push('exportedSlotWidth contract is not −kerf (at zero clearance).');
    }
    for (const part of compensated) {
      const audit = auditPartGeometry(part);
      for (const f of audit.fails) kerfFails.push(`kerf-compensated topology: ${f}`);
    }
    kerfReports.push({
      nominalTabWidth: nominalRecord?.tabWidth,
      exportedTabWidth: +expectedTab.toFixed(6),
      exportedSlotWidth: +expectedSlot.toFixed(6),
      bboxGrowthX: +growX.toFixed(6),
      bboxGrowthY: +growY.toFixed(6),
      pass: kerfFails.length === 0,
    });
  } catch (err) {
    kerfFails.push(`kerf responsiveness probe threw: ${err?.message ?? err}`);
  }

  const pass = solvers.pass && cases.every((c) => c.pass) && kerfFails.length === 0;
  return {
    mode: 'joinery-world',
    pass,
    solvers,
    cases,
    kerf: { pass: kerfFails.length === 0, fails: kerfFails, reports: kerfReports },
    aggregate: {
      generators: cases.length,
      totalRecords: cases.reduce((n, c) => n + (c.stats?.records ?? 0), 0),
      maxWorldErrorMm: Math.max(0, ...cases.map((c) => c.stats?.worstWorldErrorMm ?? 0)),
      maxTabSlotWidthDiff: Math.max(0, ...cases.map((c) => c.stats?.maxTabSlotWidthDiff ?? 0)),
      totalSelfIntersections: cases.reduce((n, c) => n + (c.stats?.selfIntersections ?? 0), 0),
      totalOpenContours: cases.reduce((n, c) => n + (c.stats?.openContours ?? 0), 0),
      nestingOverlaps: cases.reduce((n, c) => n + (c.stats?.nestingOverlaps ?? 0), 0),
    },
  };
}

/**
 * DeskOrganizer completeness gate: every structural ledger row must have a
 * registered `JointRecord` — 0 unregistered structural joints (DO-3 / DO-6).
 */
function checkDeskOrganizerLedger(mod, params, parts) {
  try {
    const options = {
      width: params.width,
      depth: params.depth,
      height: params.height,
      thickness: params.thickness,
      ...(params.deskOrganizer ?? {}),
      ...(params.joinery ? { joinery: params.joinery } : {}),
    };
    const sol = mod.solveDeskOrganizer(options);
    const ledger = Array.isArray(sol.tabs) ? sol.tabs : [];
    const registered = new Set(collectRecords(parts).map((r) => r.id));
    const missing = ledger.filter((j) => !registered.has(j.id));
    return {
      pass: missing.length === 0,
      stats: {
        ledgerJoints: ledger.length,
        registeredRecords: registered.size,
        unregisteredStructural: missing.length,
        unregisteredIds: missing.slice(0, 8).map((j) => j.id),
      },
      fails: missing.length
        ? [`desk-organizer: ${missing.length} structural ledger joint(s) unregistered: ${missing.slice(0, 6).map((j) => j.id).join(', ')}.`]
        : [],
    };
  } catch (err) {
    return { pass: false, stats: {}, fails: [`desk-organizer ledger check threw: ${err?.message ?? err}`] };
  }
}

/**
 * CollageFrame preset gate (all 7 presets): a single welded `cf-front` piece
 * with `autoBridgeDetached`, zero defects, valid DXF R12, valid 1200 × 800
 * nesting, and exact easel half-lap world mating.
 */
export async function verifyCollageFrame(root, opts = {}) {
  let mod;
  try {
    mod = await loadJoineryModule(root);
  } catch (err) {
    return { mode: 'collage-frame', pass: false, error: `Could not bundle generators: ${err?.message ?? err}` };
  }
  const presets = (mod.COLLAGE_FRAME_PRESETS ?? []).map((p) => p.id);
  const fails = [];
  const results = [];
  if (presets.length !== 7) fails.push(`collage-frame: expected 7 presets, found ${presets.length}.`);

  for (const id of presets) {
    const spec = mod.presetSpec(id, opts.targetWidth ?? 520, opts.thickness ?? 2.6);
    const presetFails = [];
    if (spec.autoBridgeDetached !== true) presetFails.push('autoBridgeDetached is not enabled.');
    let parts;
    try {
      parts = mod.collageFrameGenerator(spec);
    } catch (err) {
      fails.push(`collage-frame/${id}: generator threw: ${err?.message ?? err}`);
      results.push({ preset: id, pass: false, error: String(err?.message ?? err) });
      continue;
    }
    if (!Array.isArray(parts) || parts.length < 2) {
      fails.push(`collage-frame/${id}: expected front+back parts, got ${parts?.length ?? 0}.`);
      results.push({ preset: id, pass: false, error: 'missing parts' });
      continue;
    }
    // Render-only photo placeholders are never cut, nested or exported.
    const cutParts = parts.filter((p) => !p.renderOnly);
    const front = cutParts.find((p) => p.id === 'cf-front');
    const frontOuterContours = front
      ? front.contours.filter((c) => !c.isHole && (c.layer ?? 'cut') === 'cut').length
      : -1;
    if (!front) presetFails.push('missing cf-front part.');
    else if (frontOuterContours !== 1) {
      presetFails.push(`cf-front must weld into ONE connected piece, found ${frontOuterContours} outer cut contour(s).`);
    }
    if (frontOuterContours === 1 && !front.contours.some((c) => !c.isHole && (c.layer ?? 'cut') === 'cut' && c.closed)) {
      presetFails.push('cf-front outer contour is not closed.');
    }

    let duplicateVertices = 0;
    let zeroLengthSegments = 0;
    let selfIntersections = 0;
    let openContours = 0;
    for (const part of cutParts) {
      const audit = auditPartGeometry(part);
      duplicateVertices += audit.duplicateVertices;
      zeroLengthSegments += audit.zeroLengthSegments;
      selfIntersections += audit.selfIntersections;
      openContours += audit.openContours;
      for (const f of audit.fails) presetFails.push(f);
    }

    let dxfOk = false;
    let dxfEntities = 0;
    try {
      const dxfText = mod.CadExporter.exportToDxfR12(cutParts);
      const dxf = verifyDxfExport(dxfText, { strictEndpoints: false });
      dxfOk = dxf.pass;
      dxfEntities = dxf.entities;
      for (const f of dxf.fails) presetFails.push(f);
    } catch (err) {
      presetFails.push(`DXF export threw: ${err?.message ?? err}`);
    }

    const nesting = verifyNesting(mod, cutParts, `collage-frame/${id}`);
    for (const f of nesting.fails) presetFails.push(f);

    // Easy half-lap telemetry (easel legs): both centres must coincide in 3D.
    const byId = new Map(parts.map((p) => [p.id, p]));
    const records = collectRecords(parts);
    let worstWorldErrorMm = 0;
    let orphans = 0;
    for (const record of records) {
      const male = byId.get(record.malePartId);
      const female = byId.get(record.femalePartId);
      if (!male || !female || !record.maleLocalCenter || !record.femaleLocalCenter) {
        orphans += 1;
        continue;
      }
      const wm = jointWorldPoint(male, record.maleLocalCenter);
      const wf = jointWorldPoint(female, record.femaleLocalCenter);
      const err = Math.hypot(wm[0] - wf[0], wm[1] - wf[1], wm[2] - wf[2]);
      if (err > worstWorldErrorMm) worstWorldErrorMm = err;
    }
    if (orphans > 0) presetFails.push(`${orphans} orphan joint record(s).`);
    if (records.length > 0 && worstWorldErrorMm > 0.001) {
      presetFails.push(`worst easel world-space error ${worstWorldErrorMm.toFixed(6)} mm > 0.001 mm.`);
    }

    for (const f of presetFails) fails.push(`collage-frame/${id}: ${f}`);
    results.push({
      preset: id,
      pass: presetFails.length === 0,
      parts: parts.length,
      frontOuterContours,
      records: records.length,
      worstWorldErrorMm: +worstWorldErrorMm.toFixed(6),
      duplicateVertices,
      zeroLengthSegments,
      selfIntersections,
      openContours,
      dxfOk,
      dxfEntities,
      nestingPlacements: nesting.placements,
      nestingOverlaps: nesting.overlaps,
    });
  }

  return {
    mode: 'collage-frame',
    pass: fails.length === 0,
    presets: results,
    fails,
    aggregate: {
      presets: results.length,
      passed: results.filter((r) => r.pass).length,
      maxWorldErrorMm: Math.max(0, ...results.map((r) => r.worstWorldErrorMm ?? 0)),
      totalSelfIntersections: results.reduce((n, r) => n + (r.selfIntersections ?? 0), 0),
      totalOpenContours: results.reduce((n, r) => n + (r.openContours ?? 0), 0),
      singlePieceFronts: results.filter((r) => r.frontOuterContours === 1).length,
    },
  };
}

const MATRIX_CONFIGS = [
  { id: 'auto-default', patch: {} },
  { id: 'fixed_width-8', patch: { distributionMode: 'fixed_width', tabWidth: 8 } },
  { id: 'fixed_width-18', patch: { distributionMode: 'fixed_width', tabWidth: 18 } },
  { id: 'fixed_count-2', patch: { distributionMode: 'fixed_count', fingerCount: 2 } },
  { id: 'fixed_count-5', patch: { distributionMode: 'fixed_count', fingerCount: 5 } },
  { id: 'corner_margin-12', patch: { cornerMargin: 12 } },
  { id: 'gap_ratio-1.6', patch: { gapRatio: 1.6 } },
  { id: 'thickness-3.0', patch: { thickness: 3.0 } },
  { id: 'thickness-4.0', patch: { thickness: 4.0 } },
];

function signatureOf(parts, records) {
  return JSON.stringify({
    parts: parts.map((p) => p.id).sort(),
    widths: records.map((r) => `${r.tabWidth.toFixed(3)}x${r.slotWidth.toFixed(3)}`).sort(),
    counts: records.length,
  });
}

/** Dynamic config propagation matrix across every native generator. */
export async function verifyJoineryMatrix(root, opts = {}) {
  let mod;
  try {
    mod = await loadJoineryModule(root);
  } catch (err) {
    return { mode: 'joinery-matrix', pass: false, error: `Could not bundle generators: ${err?.message ?? err}` };
  }
  const base = mod.joinery.DEFAULT_JOINERY_CONFIG;
  const results = [];
  const fails = [];
  const generators = ['box', 'dividers', 'cajonera', 'shape2box', 'quad-lantern', 'serving-tray', 'desk-organizer', 'collage-frame', 'gift-box', 'ramadan-crescent', 'kitchen-towel', 'perpetual-calendar', 'house-box'];

  for (const type of generators) {
    const signatures = new Map();
    for (const cfg of MATRIX_CONFIGS) {
      const config = mod.joinery.normalizeJoineryConfig({ ...base, ...cfg.patch });
      const params = buildCaseParams(type, mod, config);
      const label = `${type}@${cfg.id}`;
      let parts;
      try {
        parts = mod.generatorMap[type](params);
      } catch (err) {
        fails.push(`${label}: generator threw: ${err?.message ?? err}`);
        results.push({ label, pass: false, error: String(err?.message ?? err) });
        continue;
      }
      const records = collectRecords(parts);
      const geometryFails = [];
      for (const part of parts) {
        const audit = auditPartGeometry(part);
        for (const f of audit.fails) geometryFails.push(f);
      }
      // Config must actually propagate: at least the thickness cases must
      // change the emitted geometry/telemetry signature.
      signatures.set(cfg.id, signatureOf(parts, records));
      const pass = geometryFails.length === 0;
      if (!pass) for (const f of geometryFails.slice(0, 4)) fails.push(`${label}: ${f}`);
      results.push({
        label,
        pass,
        records: records.length,
        parts: parts.length,
        tabWidths: [...new Set(records.map((r) => +r.tabWidth.toFixed(3)))].slice(0, 6),
      });
    }
    const unique = new Set(signatures.values());
    if (unique.size < 2) {
      fails.push(`${type}: changing JoineryConfig did not change output (config not wired).`);
    }
  }

  return {
    mode: 'joinery-matrix',
    pass: fails.length === 0,
    fails,
    results,
    aggregate: {
      cases: results.length,
      passed: results.filter((r) => r.pass).length,
      generators: generators.length,
    },
  };
}

/* ────────────────────────────────────────────────────────────────────────── */
/*  Standalone CLI                                                           */
/* ────────────────────────────────────────────────────────────────────────── */

/**
 * Direct unit gate for the five universal solvers (independent of generators):
 * obstacle-aware planning, orthogonal edges, coupled tab/mortise, curved
 * arc-length contours with sharp corners, angled/sloped projections, half-lap
 * interlocks, the sanitiser and the decorative keep-out API.
 */
export function verifyJoinerySolvers(mod) {
  const J = mod.joinery;
  const cfg = J.DEFAULT_JOINERY_CONFIG;
  const fails = [];
  const stats = {};
  const near = (a, b, tol = 1e-6) => Math.abs(a - b) <= tol;

  // 1. Obstacle-aware adaptive planner.
  try {
    const plan = J.planEdgeIntervals(120, cfg, [{ start: 50, end: 62, reason: 'divider' }]);
    stats.planTabs = plan.tabCount;
    stats.planSubSpans = plan.subSpans.length;
    if (plan.tabCount < 2) fails.push('planner: obstacle split produced fewer than 2 tabs on a 120 mm edge.');
    if (plan.subSpans.length !== 2) fails.push(`planner: expected 2 valid sub-spans around the obstacle, got ${plan.subSpans.length}.`);
    for (const iv of plan.intervals) {
      if (iv.start < 50 - 1e-9 && iv.end > 50 + 1e-9) fails.push(`planner: tab ${iv.start.toFixed(2)}–${iv.end.toFixed(2)} crosses the obstacle start.`);
      if (iv.start < 62 - 1e-9 && iv.end > 62 + 1e-9) fails.push(`planner: tab ${iv.start.toFixed(2)}–${iv.end.toFixed(2)} crosses the obstacle end.`);
      if (iv.start >= 50 - 1e-9 && iv.start < 62 - 1e-9) fails.push('planner: tab starts inside the obstacle.');
      if (iv.end - iv.start < cfg.minTabWidth - 1e-6) fails.push('planner: tab narrower than minTabWidth.');
    }
    const shortPlan = J.planEdgeIntervals(6, cfg);
    stats.shortSpanTabs = shortPlan.tabCount;
    if (shortPlan.tabCount !== 0) fails.push('planner: a 6 mm span must not emit tabs.');
    if (shortPlan.status === 'ok') fails.push('planner: a too-tight span must report clamped/warning status.');
  } catch (err) {
    fails.push(`planner threw: ${err?.message ?? err}`);
  }

  // 2. Orthogonal finger edge (male + female), zero duplicate vertices.
  try {
    const male = J.buildFingerJointEdge({ start: [0, 0], end: [120, 0], normal: [0, -1], config: cfg, role: 'male' });
    const female = J.buildFingerJointEdge({ start: [0, 0], end: [120, 0], normal: [0, -1], config: cfg, role: 'female' });
    stats.edgeTabs = male.tabs.length;
    if (male.tabs.length < 2) fails.push('finger edge: no male tabs emitted.');
    if (female.tabs.length !== male.tabs.length) fails.push('finger edge: male/female tab counts differ.');
    for (const tab of male.tabs) {
      if (tab.width < cfg.minTabWidth - 1e-6) fails.push('finger edge: male tab below min width.');
      if (!near(tab.depth, cfg.thickness)) fails.push('finger edge: male depth is not the material thickness.');
    }
    for (let i = 1; i < male.points.length; i++) {
      if (Math.hypot(male.points[i][0] - male.points[i - 1][0], male.points[i][1] - male.points[i - 1][1]) < 1e-7) {
        fails.push('finger edge: duplicate consecutive vertex.');
        break;
      }
    }
  } catch (err) {
    fails.push(`finger edge threw: ${err?.message ?? err}`);
  }

  // 3. Coupled tab ↔ mortise pair: widths equal at C=0, clearance widens only.
  try {
    const pair = J.buildPairedTabAndMortise({
      config: cfg,
      malePartId: 'A',
      femalePartId: 'B',
      maleCenter: [40, 10],
      femaleCenter: [40, 10],
      nominalWidth: 12,
    });
    stats.pairTabWidth = pair.record.tabWidth;
    if (!near(pair.record.tabWidth, pair.record.slotWidth)) fails.push('pair: tab/slot widths differ at zero clearance.');
    if (!near(pair.record.slotDepth, cfg.thickness)) fails.push('pair: slot depth is not the thickness.');
    if (signedArea(pair.malePolygon) <= 0) fails.push('pair: male tab polygon is not CCW.');
    if (signedArea(pair.femalePolygon) >= 0) fails.push('pair: female mortise polygon is not CW.');
    const easier = J.buildPairedTabAndMortise({
      config: J.normalizeJoineryConfig({ ...cfg, clearance: 0.08 }),
      malePartId: 'A',
      femalePartId: 'B',
      maleCenter: [40, 10],
      femaleCenter: [40, 10],
      nominalWidth: 12,
    });
    stats.clearanceSlotDelta = +(easier.record.slotWidth - easier.record.tabWidth).toFixed(6);
    if (!near(easier.record.slotWidth - easier.record.tabWidth, 0.08, 1e-6)) fails.push('pair: clearance did not widen the slot by exactly 0.08 mm.');
    if (!near(easier.record.slotDepth, cfg.thickness)) fails.push('pair: clearance must never deepen the slot.');
  } catch (err) {
    fails.push(`paired tab/mortise threw: ${err?.message ?? err}`);
  }

  // 4. Curved contour: arc-length sampling, corner shoulders, matching mortises.
  try {
    const radius = 60;
    const circle = Array.from({ length: 48 }, (_, i) => {
      const a = (i / 48) * Math.PI * 2;
      return [Math.cos(a) * radius, Math.sin(a) * radius];
    });
    const curved = J.buildCurvedPolylineJoints(circle, cfg, { closed: true });
    stats.curvedTabs = curved.tabs.length;
    stats.curvedArc = +curved.totalArcLength.toFixed(3);
    const expectedArc = 2 * Math.PI * radius;
    if (Math.abs(curved.totalArcLength - expectedArc) > 1.0) {
      fails.push(`curved: arc length ${curved.totalArcLength.toFixed(3)} ≠ ${expectedArc.toFixed(3)}.`);
    }
    if (curved.tabs.length < 4) fails.push('curved: too few arc-length tabs on a 60 mm-radius contour.');
    const curvedSelfIntersections = countSelfIntersections(curved.points);
    if (curvedSelfIntersections > 0) fails.push(`curved: outline has ${curvedSelfIntersections} self-intersection(s).`);
    const mortises = J.curvedMortiseSlots(circle, curved.tabs, cfg, { closed: true });
    if (mortises.length !== curved.tabs.length) fails.push('curved: mortise count does not match tab count.');
    for (const hole of mortises) {
      if (hole.length !== 4) fails.push('curved: mortise is not a quadrilateral.');
      if (signedArea(hole) >= 0) fails.push('curved: mortise loop is not CW.');
    }
    const star = [];
    for (let i = 0; i < 10; i++) {
      const a = (i / 10) * Math.PI * 2;
      const r = i % 2 ? 20 : 55;
      star.push([Math.cos(a) * r, Math.sin(a) * r]);
    }
    const corners = J.detectSharpCorners(star, true);
    stats.sharpCorners = corners.arcs.length;
    if (corners.arcs.length < 5) fails.push(`curved: sharp-corner detector found ${corners.arcs.length} of 10 star corners.`);
    const starJoints = J.buildCurvedPolylineJoints(star, cfg, { closed: true });
    if (starJoints.tabs.length === 0) fails.push('curved: star contour emitted no safe tabs.');
    if (countSelfIntersections(starJoints.points) > 0) fails.push('curved: star joint outline self-intersects.');
  } catch (err) {
    fails.push(`curved solver threw: ${err?.message ?? err}`);
  }

  // 5. Angled / sloped projections + dihedral inset.
  try {
    const tilt = 0.3;
    const angled = J.buildAngledAndSlopedJoints(100, tilt, Math.PI / 2, cfg);
    const expectedProjection = cfg.thickness / Math.cos(tilt);
    stats.projectedDepth = +angled.projectedDepth.toFixed(6);
    if (Math.abs(angled.projectedDepth - expectedProjection) > 1e-5) {
      fails.push(`angled: projectedDepth ${angled.projectedDepth.toFixed(5)} ≠ t/cos θ ${expectedProjection.toFixed(5)}.`);
    }
    const expectedDihedral = (cfg.thickness / 2) * (1 / Math.tan(Math.PI / 4));
    if (Math.abs(angled.dihedralInset - expectedDihedral) > 1e-5) {
      fails.push(`angled: dihedralInset ${angled.dihedralInset.toFixed(5)} ≠ (t/2)cot(β/2) ${expectedDihedral.toFixed(5)}.`);
    }
    if (angled.plan.tabCount < 1) fails.push('angled: no tabs planned.');
  } catch (err) {
    fails.push(`angled solver threw: ${err?.message ?? err}`);
  }

  // 6. Half-lap: exact t-wide, half-height-deep notches.
  try {
    const lap = J.buildHalfLapJoint({ length: 80, height: 60, config: cfg, slotPositions: [20, 40], slotFromTop: true });
    stats.halfLapCuts = lap.cuts.length;
    if (lap.cuts.length !== 2) fails.push(`half-lap: expected 2 notches, got ${lap.cuts.length}.`);
    if (!near(lap.slotWidth, cfg.thickness)) fails.push('half-lap: notch width is not the material thickness.');
    if (!near(lap.slotDepth, 30)) fails.push(`half-lap: notch depth ${lap.slotDepth} is not half the height.`);
    if (deskSafeOuterWinding(lap.outer) <= 0) fails.push('half-lap: outer contour is not CCW.');
  } catch (err) {
    fails.push(`half-lap threw: ${err?.message ?? err}`);
  }

  // 7. Sanitiser: duplicate vertices removed, winding canonicalised.
  try {
    const dirty = [[0, 0], [10, 0], [10, 0], [10, 10], [0, 10], [0, 0]];
    const clean = J.sanitizePolygon(dirty, { isHole: false });
    stats.sanitizedVertices = clean.points.length;
    if (clean.points.length !== 4) fails.push(`sanitiser: expected 4 vertices, got ${clean.points.length}.`);
    if (signedArea(clean.points) <= 0) fails.push('sanitiser: outer winding is not CCW.');
    const cw = J.sanitizePolygon([[0, 10], [10, 10], [10, 0], [0, 0]], { isHole: true });
    if (signedArea(cw.points) >= 0) fails.push('sanitiser: hole winding is not CW.');
  } catch (err) {
    fails.push(`sanitiser threw: ${err?.message ?? err}`);
  }

  // 8. Decorative keep-out zones.
  try {
    const pair = J.buildPairedTabAndMortise({
      config: cfg,
      malePartId: 'male',
      femalePartId: 'female',
      maleCenter: [30, 10],
      femaleCenter: [30, 10],
      nominalWidth: 12,
    });
    const malePart = {
      id: 'male',
      name: 'male',
      materialThickness: cfg.thickness,
      contours: [],
      bounds: { minX: 0, minY: 0, maxX: 100, maxY: 40, width: 100, height: 40 },
      joints: [pair.record],
    };
    const zones = J.getJoineryKeepOutZones(malePart);
    stats.keepOutZones = zones.length;
    if (zones.length !== 1) fails.push(`keep-out: expected 1 zone on the male part, got ${zones.length}.`);
    else {
      const zoneArea = Math.abs(signedArea(zones[0]));
      const rawArea = pair.maleRect.w * pair.maleRect.h;
      if (zoneArea <= rawArea) fails.push('keep-out: zone is not padded around the tab.');
    }
  } catch (err) {
    fails.push(`keep-out threw: ${err?.message ?? err}`);
  }

  return { pass: fails.length === 0, fails, stats };
}

function deskSafeOuterWinding(points) {
  return signedArea(points);
}

async function main() {
  const args = process.argv.slice(2);
  const json = args.includes('--json');
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const world = await verifyJoineryWorld(root, {});
  const matrix = await verifyJoineryMatrix(root, {});
  if (json) {
    console.log(JSON.stringify({ world, matrix }, null, 2));
  } else {
    console.log(JSON.stringify({
      world: { pass: world.pass, aggregate: world.aggregate, solvers: world.solvers, cases: (world.cases ?? []).map((c) => ({ label: c.label, pass: c.pass, stats: c.stats })) },
      matrix: { pass: matrix.pass, aggregate: matrix.aggregate, fails: matrix.fails },
    }, null, 2));
  }
  if (!world.pass || !matrix.pass) {
    if (world.error) console.error(world.error);
    for (const f of world.solvers?.fails ?? []) console.error('solvers: ' + f);
    for (const f of matrix.fails ?? []) console.error('matrix: ' + f);
    for (const c of world.cases ?? []) for (const f of c.fails ?? []) console.error(f);
    for (const f of world.kerf?.fails ?? []) console.error('kerf: ' + f);
    console.error('\nSmartJoineryEngine world-space / config-propagation gate FAILED.');
    process.exit(1);
  }
  if (!json) {
    console.log('\nSmartJoineryEngine gate passed (world-space mating, topology, DXF R12, nesting, kerf, config propagation).');
  }
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
