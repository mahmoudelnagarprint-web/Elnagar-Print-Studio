#!/usr/bin/env node
/**
 * Generation benchmark (native TypeScript pipeline).
 *
 * Usage: node scripts/bench-generation.mjs [--runs 15]
 *
 * Bundles the real src/generators registry with esbuild, then measures the
 * full synchronous part of a regeneration exactly like the app does:
 *   generator(params) → KerfCompensator.compensatePart(...) per part
 *
 * Reported per generator: part count, mean / min / max milliseconds.
 */

import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { build } from 'esbuild';

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const runsIdx = process.argv.indexOf('--runs');
const RUNS = runsIdx > 0 ? Math.max(1, Number(process.argv[runsIdx + 1])) : 15;

const ENTRY = `
import { generatorMap } from './src/generators/index';
import { KerfCompensator } from './src/engine-2d/kerf-compensator';

export function run(type, params) {
  const gen = generatorMap[type];
  if (!gen) throw new Error('unknown generator ' + type);
  const parts = gen({ ...params, loadedFont: undefined });
  const compensated = parts.map((p) => KerfCompensator.compensatePart(p, { kerfMm: params.kerf }));
  return { parts: compensated };
}
`;

const result = await build({
  stdin: { contents: ENTRY, resolveDir: root, sourcefile: 'bench-entry.ts', loader: 'ts' },
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node20',
  write: false,
  logLevel: 'silent',
});
const tmp = path.join(os.tmpdir(), `elnagar-bench-${process.pid}-${Date.now()}.mjs`);
fs.writeFileSync(tmp, result.outputFiles[0].text, 'utf8');
const mod = await import(pathToFileURL(tmp).href);

const BASE = {
  width: 160, depth: 160, height: 60, thickness: 3, kerf: 0.15,
  fingerWidth: 10, fingerCount: 0, clearance: 0.05, hasLid: true,
  gridRows: 3, gridCols: 3, letterText: 'ELN', loadedFont: undefined,
};

const generators = [
  'box', 'dividers', 'trapezoidal', 'hexagonal', 'sliding',
  'eye_hinge', 'integrated_hinge', 'rounded', 'flex_box', 'cajonera', 'letters',
];

// Warm up (module-level caches, JIT).
for (const type of generators) {
  try { mod.run(type, BASE); } catch { /* reported below */ }
}

const rows = [];
for (const type of generators) {
  const times = [];
  let partCount = 0;
  let error = null;
  for (let i = 0; i < RUNS; i++) {
    const t0 = process.hrtime.bigint();
    try {
      const out = mod.run(type, BASE);
      partCount = out.parts.length;
    } catch (e) {
      error = e instanceof Error ? e.message : String(e);
      break;
    }
    const t1 = process.hrtime.bigint();
    times.push(Number(t1 - t0) / 1e6);
  }
  if (error) {
    rows.push({ generator: type, error });
    continue;
  }
  times.sort((a, b) => a - b);
  const mean = times.reduce((a, b) => a + b, 0) / times.length;
  rows.push({
    generator: type,
    parts: partCount,
    runs: times.length,
    meanMs: +mean.toFixed(2),
    minMs: +times[0].toFixed(2),
    maxMs: +times[times.length - 1].toFixed(2),
  });
}

// Lid-off variant for the lid-capable generators.
const noLid = [];
for (const type of generators) {
  if (!['box', 'dividers', 'trapezoidal', 'hexagonal', 'eye_hinge', 'integrated_hinge', 'rounded', 'flex_box', 'cajonera'].includes(type)) continue;
  try {
    const out = mod.run(type, { ...BASE, hasLid: false });
    noLid.push({ generator: type, parts: out.parts.length });
  } catch (e) {
    noLid.push({ generator: type, error: e instanceof Error ? e.message : String(e) });
  }
}

console.log(JSON.stringify({ runs: RUNS, rows, noLid: noLid.map((r) => `${r.generator}:${r.parts ?? r.error}`) }, null, 2));
try { fs.unlinkSync(tmp); } catch { /* ignore */ }
