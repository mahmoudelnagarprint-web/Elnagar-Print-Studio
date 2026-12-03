#!/usr/bin/env node
/**
 * Elnagar Print Laser Studio — CollageFrame variant drawing audit
 * ================================================================
 * The preset sweep (`verify-geometry.mjs --collage-frame`) only proves the
 * seven shipped layouts. This audit exercises the user-editable space that the
 * panel exposes — custom frames (all shapes, rotated, flipped), every shell
 * mode, every back/mount style, extreme border/width/thickness values, text
 * modes and the easel/keyhole hardware — and fails on any drawing defect:
 *
 *   (a) NaN / Infinity in any emitted contour
 *   (b) duplicate consecutive vertices or zero-length segments
 *   (c) a ring that is not closed (first != last after the implicit close)
 *   (d) self-intersecting front rings (a cutter cannot follow them)
 *   (e) holes that are not strictly inside an outer ring
 *   (f) a front face that is split into several islands while auto-bridge is on
 *   (g) a requested photo window missing from the front cuts
 *   (h) keyholes that overlap a photo window, or missing when requested
 *   (i) easel legs whose half-lap slot does not equal the leg material
 *
 * Usage: node scripts/audit-collage-frame.mjs [--verbose]
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { build } from 'esbuild';

const verbose = process.argv.includes('--verbose');
const EPS = 1e-6;

/* ── bundle the real generator ─────────────────────────────────────────── */
const root = path.resolve('.');
const bundled = await build({
  stdin: {
    contents: `
import { solveCollageFrame, presetSpec, estimateWordWidth } from './src/engine-2d/generators/collage-frame';
export { solveCollageFrame, presetSpec, estimateWordWidth };
`,
    resolveDir: root,
    sourcefile: 'audit-entry.ts',
    loader: 'ts',
  },
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node20',
  write: false,
  logLevel: 'silent',
});
const tmp = path.join(os.tmpdir(), `cf-audit-${process.pid}.mjs`);
fs.writeFileSync(tmp, bundled.outputFiles[0].text, 'utf8');
const mod = await import(pathToFileURL(tmp).href);
fs.unlinkSync(tmp);

/* ── geometry helpers ──────────────────────────────────────────────────── */
const area = (r) => {
  let a = 0;
  for (let i = 0; i < r.length; i++) {
    const p = r[i];
    const q = r[(i + 1) % r.length];
    a += p[0] * q[1] - q[0] * p[1];
  }
  return a / 2;
};

function pointInPolygon(p, poly) {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, yi] = poly[i];
    const [xj, yj] = poly[j];
    const crosses = yi > p[1] !== yj > p[1] && p[0] < ((xj - xi) * (p[1] - yi)) / (yj - yi) + xi;
    if (crosses) inside = !inside;
  }
  return inside;
}

function segIntersect(a, b, c, d) {
  const o = (p, q, r) => (q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0]);
  const d1 = o(a, b, c);
  const d2 = o(a, b, d);
  const d3 = o(c, d, a);
  const d4 = o(c, d, b);
  // Proper crossing only: touching/shared endpoints are not a self-intersection.
  if (((d1 > EPS && d2 < -EPS) || (d1 < -EPS && d2 > EPS)) &&
      ((d3 > EPS && d4 < -EPS) || (d3 < -EPS && d4 > EPS))) return true;
  return false;
}

/** Proper self-intersections of one closed ring, excluding adjacent edges. */
function selfIntersections(ring) {
  const n = ring.length;
  let hits = 0;
  const first = [];
  for (let i = 0; i < n; i++) {
    const a = ring[i];
    const b = ring[(i + 1) % n];
    for (let j = i + 1; j < n; j++) {
      if (j === i || j === (i + 1) % n || (j + 1) % n === i) continue;
      const c = ring[j];
      const d = ring[(j + 1) % n];
      if (segIntersect(a, b, c, d)) {
        hits++;
        if (first.length < 3) first.push([i, j, a, b, c, d]);
      }
    }
  }
  return { hits, first };
}

function ringDefects(ring, label, problems) {
  if (!Array.isArray(ring) || ring.length < 3) {
    problems.push(`${label}: ring has only ${ring?.length ?? 0} points`);
    return;
  }
  for (const [x, y] of ring) {
    if (!Number.isFinite(x) || !Number.isFinite(y)) {
      problems.push(`${label}: non-finite vertex (${x}, ${y})`);
      return;
    }
  }
  for (let i = 0; i < ring.length; i++) {
    const a = ring[i];
    const b = ring[(i + 1) % ring.length];
    if (Math.hypot(b[0] - a[0], b[1] - a[1]) < 1e-9) {
      problems.push(`${label}: zero-length segment at index ${i}`);
      break;
    }
  }
  // duplicate vertices anywhere (not just consecutive) — a doubled point
  // produces a zero-length edge after the cutter reorders the loop.
  const seen = new Set();
  for (const [x, y] of ring) {
    const k = `${x.toFixed(6)},${y.toFixed(6)}`;
    if (seen.has(k)) {
      problems.push(`${label}: duplicate vertex ${k}`);
      break;
    }
    seen.add(k);
  }
  const si = selfIntersections(ring);
  if (si.hits > 0) {
    problems.push(`${label}: ${si.hits} self-intersection(s) e.g. ${JSON.stringify(si.first[0]?.slice(0, 2))}`);
  }
}

/* ── variant matrix ────────────────────────────────────────────────────── */
const PRESETS = ['family_cross', 'memories_grid', 'love_checker', 'love_rows', 'home_vertical', 'circle_ring', 'heart_collage'];

const variants = [];

// 1. Every preset at its defaults + both back/mount styles.
for (const p of PRESETS) {
  for (const mount of ['keyhole', 'easel_stand', 'none']) {
    for (const back of ['photo_pockets', 'solid_backer', 'front_only']) {
      variants.push({
        name: `${p}/${mount}/${back}`,
        spec: { ...mod.presetSpec(p), mountingStyle: mount, backLayerMode: back },
      });
    }
  }
}

// 2. Extreme sizes / borders / thicknesses on each preset.
for (const p of PRESETS) {
  for (const targetWidth of [160, 1600]) {
    variants.push({ name: `${p}/w${targetWidth}`, spec: { ...mod.presetSpec(p), targetWidth } });
  }
  for (const frameBorder of [6, 35]) {
    variants.push({ name: `${p}/border${frameBorder}`, spec: { ...mod.presetSpec(p), frameBorder } });
  }
  for (const thickness of [1, 12]) {
    variants.push({ name: `${p}/t${thickness}`, spec: { ...mod.presetSpec(p), thickness } });
  }
  for (const shell of ['rectangle', 'circle', 'heart', 'auto_frames']) {
    variants.push({ name: `${p}/shell:${shell}`, spec: { ...mod.presetSpec(p), outerShellMode: shell } });
  }
  variants.push({ name: `${p}/noBridge`, spec: { ...mod.presetSpec(p), autoBridgeDetached: false } });
  variants.push({ name: `${p}/scaleOff`, spec: { ...mod.presetSpec(p), scaleToWidth: false } });
}

// 3. Custom frames: all shapes, rotated, tight and wide layouts.
const shapes = ['rectangle', 'rounded_rect', 'circle', 'heart'];
for (const shape of shapes) {
  for (const rot of [0, 15, 45, 90, 137]) {
    variants.push({
      name: `custom/${shape}/rot${rot}`,
      spec: {
        preset: 'custom',
        targetWidth: 520,
        frames: [
          { id: 'a', cx: -90, cy: 0, width: 120, height: 100, shape, rotation: rot },
          { id: 'b', cx: 90, cy: 0, width: 120, height: 100, shape, rotation: -rot },
        ],
        text: { mode: 'typed', text: 'NOOR', font: 'bold_classic', sizeMm: 30, cx: 0, cy: 0 },
        outerShellMode: 'auto_frames',
        mountingStyle: 'keyhole',
      },
    });
  }
}

// 4. Text modes on a small preset.
for (const mode of ['none', 'typed']) {
  for (const font of ['bold_classic', 'english_bold', 'arabic_naskh', 'script']) {
    variants.push({
      name: `text/${mode}/${font}`,
      spec: {
        ...mod.presetSpec('love_rows'),
        text: { mode, text: mode === 'none' ? '' : 'سلام', font, sizeMm: 60, cx: 0, cy: 0 },
      },
    });
  }
}

// 5. Supply a custom silhouette (the uploaded-SVG path).
const star = [];
for (let i = 0; i < 10; i++) {
  const a = (Math.PI / 5) * i - Math.PI / 2;
  const r = i % 2 === 0 ? 280 : 130;
  star.push([Math.cos(a) * r, Math.sin(a) * r]);
}
for (const shell of ['custom_shape', 'auto_frames']) {
  variants.push({
    name: `customShell/${shell}`,
    spec: { ...mod.presetSpec('memories_grid'), outerShellMode: shell, customShell: star },
  });
}

// 6. SMART AUTO-LAYOUT: every mode at 1..16 frames.
const LAYOUT_MODES = ['around_text_rows', 'staggered_diamond', 'clean_grid', 'radial_circle', 'packed_heart'];
for (const mode of LAYOUT_MODES) {
  for (const frameCount of [1, 3, 6, 10, 16]) {
    variants.push({
      name: `auto/${mode}/${frameCount}`,
      spec: { ...mod.presetSpec('memories_grid'), layoutMode: mode, frameCount, frames: [] },
    });
  }
}

// 7. Openwork / back-layer and raised-3D-relief styles on every preset.
for (const p of PRESETS) {
  for (const back of ['openwork_pockets', 'openwork_front_only', 'contrast_solid_backer']) {
    variants.push({ name: `${p}/back:${back}`, spec: { ...mod.presetSpec(p), backLayerMode: back } });
  }
  for (const relief of ['flat_welded', 'raised_text', 'full_3d_relief']) {
    variants.push({ name: `${p}/relief:${relief}`, spec: { ...mod.presetSpec(p), reliefStyle: relief } });
  }
}

/* ── run ───────────────────────────────────────────────────────────────── */
const results = [];
for (const v of variants) {
  const problems = [];
  let model = null;
  try {
    model = mod.solveCollageFrame(v.spec);
  } catch (err) {
    problems.push(`threw: ${err?.message ?? err}`);
  }
  if (model) {
    const { front, back, overlay } = model.layers;
    const label = (layerKey, kind, i) => `${v.name} ${layerKey}.${kind}[${i}]`;

    for (const [key, layer] of Object.entries({ front, back, overlay })) {
      if (!layer) continue;
      layer.outers.forEach((r, i) => ringDefects(r, label(key, 'outer', i), problems));
      layer.holes.forEach((r, i) => ringDefects(r, label(key, 'hole', i), problems));
      // every hole must sit strictly inside one outer of the same layer
      for (const [i, h] of layer.holes.entries()) {
        const probe = h[0];
        if (!layer.outers.some((o) => pointInPolygon(probe, o))) {
          problems.push(`${label(key, 'hole', i)}: hole is outside every outer of that layer`);
        }
      }
    }

    if (model.metrics.islands.components > 1 && v.spec.autoBridgeDetached !== false) {
      problems.push(`front split into ${model.metrics.islands.components} islands with auto-bridge on`);
    }
    if (!Number.isFinite(model.metrics.width) || model.metrics.width <= 0) {
      problems.push(`metrics.width is ${model.metrics.width}`);
    }
    if (!Number.isFinite(model.metrics.height) || model.metrics.height <= 0) {
      problems.push(`metrics.height is ${model.metrics.height}`);
    }

    // every photo window must be an actual cut in the front face: material is
    // (inside an outer) AND NOT (inside a hole), so an open window reads as
    // "no material" at the window centre.
    const inMaterial = (p) =>
      (front?.outers ?? []).some((o) => pointInPolygon(p, o)) &&
      !(front?.holes ?? []).some((h) => pointInPolygon(p, h));
    // The solver re-centres the whole tableau on the origin, so a frame's
    // design-space centre is NOT its centre in the emitted layer. The 3D photo
    // panes carry the shifted window centre, which is exactly what a probe
    // against the front layer needs.
    const paneCentres = new Map();
    for (const part of model.parts) {
      const m = /^cf-pane-(\d+)$/.exec(part.id);
      if (m) paneCentres.set(Number(m[1]) - 1, part.assemblyTransform.position);
    }
    const wanted = model.spec.frames.length;
    let cutWindows = 0;
    model.spec.frames.forEach((f, index) => {
      const centre = paneCentres.get(index);
      const cx = centre ? centre[0] : f.cx;
      const cy = centre ? centre[1] : f.cy;
      const probes = [
        [cx, cy],
        [cx + f.width * 0.25, cy],
        [cx - f.width * 0.25, cy],
      ];
      if (probes.some((p) => !inMaterial(p))) cutWindows++;
    });
    if (cutWindows !== wanted) {
      problems.push(`${cutWindows}/${wanted} photo windows are not open in the front face`);
    }

    if (
      model.spec.mountingStyle === 'keyhole' &&
      model.spec.backLayerMode !== 'front_only' &&
      model.spec.backLayerMode !== 'openwork_front_only' &&
      model.metrics.keyholes === 0
    ) {
      problems.push('keyhole mounting requested but no keyhole was placed');
    }
    if (model.spec.mountingStyle === 'easel_stand') {
      if (!model.metrics.easel) problems.push('easel requested but no easel metrics');
      else if (Math.abs(model.metrics.easel.slotWidth - model.spec.thickness) > 1e-6 && !model.spec.joinery) {
        problems.push(`easel slot ${model.metrics.easel.slotWidth} != material ${model.spec.thickness}`);
      }
    }
  }
  results.push({ name: v.name, problems });
}

/* ── preset architecture gate ───────────────────────────────────────────── */

function filledArea(model) {
  const { outers, holes } = model.layers.front;
  return (
    outers.reduce((s, r) => s + Math.abs(area(r)), 0) -
    holes.reduce((s, r) => s + Math.abs(area(r)), 0)
  );
}

function outerBox(model) {
  const all = [...model.layers.front.outers, ...model.layers.front.holes].flat();
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const [x, y] of all) {
    minX = Math.min(minX, x);
    maxX = Math.max(maxX, x);
    minY = Math.min(minY, y);
    maxY = Math.max(maxY, y);
  }
  return { w: maxX - minX, h: maxY - minY };
}

const presetResults = [];
function checkPreset(id, fn) {
  const problems = [];
  let model = null;
  try {
    model = mod.solveCollageFrame(mod.presetSpec(id));
  } catch (err) {
    problems.push(`threw: ${err?.message ?? err}`);
  }
  if (model) fn(model, problems);
  presetResults.push({ preset: id, problems });
}

checkPreset('memories_grid', (m, p) => {
  const word = m.spec.text.text ?? '';
  if (word !== 'MEMORIES') p.push(`expected the full word MEMORIES, got ${JSON.stringify(word)}`);
  const width = mod.estimateWordWidth(word, m.spec.text.sizeMm, m.spec.text.letterSpacing ?? 0);
  const bay = m.metrics.textBay.width;
  if (bay > 0 && width > bay - 16 + 0.5) {
    p.push(`MEMORIES is clipped: ${width.toFixed(1)} mm wide in a ${bay.toFixed(1)} mm bay`);
  }
  if (m.spec.backLayerMode !== 'openwork_pockets') p.push('memories_grid must default to openwork photo pockets');
});

checkPreset('family_cross', (m, p) => {
  if (m.spec.outerShellMode !== 'auto_frames') p.push('family_cross must be built from frames only (no solid outer slab)');
  if (m.spec.frames.length !== 8) p.push(`family_cross has ${m.spec.frames.length} frames (expected 8)`);
});

checkPreset('home_vertical', (m, p) => {
  if (m.spec.outerShellMode !== 'auto_frames') p.push('home_vertical must be built from frames only (no solid outer slab)');
  if (m.metrics.decorLetters !== 4) p.push('home_vertical must stack H-O-M-E as four welded letters');
});

checkPreset('love_checker', (m, p) => {
  if (m.metrics.decorLetters !== 4) p.push('love_checker must carry the four L-O-V-E letters');
  if (m.spec.frames.length !== 4) p.push(`love_checker has ${m.spec.frames.length} photo frames (expected 4)`);
});

checkPreset('love_rows', (m, p) => {
  if (m.spec.frames.length !== 6) p.push(`love_rows has ${m.spec.frames.length} photo frames (expected 6)`);
});

checkPreset('circle_ring', (m, p) => {
  if (m.spec.frames.length !== 7) p.push(`circle_ring has ${m.spec.frames.length} frames (expected 7 in three tiers)`);
  if (!(m.spec.rimWidth >= 12 && m.spec.rimWidth <= 22)) {
    p.push(`circle_ring rim is ${m.spec.rimWidth} mm (expected an open ring, 12..22 mm)`);
  }
  const box = outerBox(m);
  if (box.w > 0 && filledArea(m) > 0.75 * box.w * box.h) p.push('circle_ring is a solid disc instead of openwork');
});

checkPreset('heart_collage', (m, p) => {
  if (m.spec.frames.length < 10) {
    p.push(`heart_collage has ${m.spec.frames.length} heart photo frames (expected 10..12)`);
  }
  if (m.metrics.hearts < 8) p.push('heart_collage must weld its frames with decorative filler hearts');
  const box = outerBox(m);
  if (box.w > 0 && filledArea(m) > 0.68 * box.w * box.h) p.push('heart_collage is a solid heart slab instead of openwork lace');
});

const failed = results.filter((r) => r.problems.length > 0);
const failedPresets = presetResults.filter((r) => r.problems.length > 0);
if (verbose) {
  for (const r of results) console.log(r.problems.length ? `✗ ${r.name}` : `✓ ${r.name}`);
  for (const r of presetResults) console.log(r.problems.length ? `✗ preset:${r.preset}` : `✓ preset:${r.preset}`);
}
console.log(
  JSON.stringify(
    {
      variants: results.length,
      passed: results.length - failed.length,
      failed: failed.map((f) => ({ variant: f.name, problems: f.problems })),
      presets: presetResults.length,
      presetsPassed: presetResults.length - failedPresets.length,
      presetFailures: failedPresets.map((f) => ({ preset: f.preset, problems: f.problems })),
    },
    null,
    2
  )
);
process.exit(failed.length === 0 && failedPresets.length === 0 ? 0 : 1);
