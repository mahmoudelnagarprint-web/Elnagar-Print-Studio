import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { build } from 'esbuild';

const root = path.resolve('.');
const result = await build({
  stdin: {
    contents: `
import { solveCollageFrame, presetSpec, buildGlyphContours } from './src/engine-2d/generators/collage-frame';
export { solveCollageFrame, presetSpec, buildGlyphContours };
`,
    resolveDir: root,
    sourcefile: 'tmp-entry.ts',
    loader: 'ts',
  },
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node20',
  write: false,
  logLevel: 'silent',
});
const tmp = path.join(os.tmpdir(), `cf2-${process.pid}.mjs`);
fs.writeFileSync(tmp, result.outputFiles[0].text, 'utf8');
const mod = await import(pathToFileURL(tmp).href);

for (const w of ['FAMILY', 'LOVE', 'HOME', 'MEMORIES']) {
  const c = mod.buildGlyphContours(w, 60, 0, true);
  console.log(w, 'contours', c.length, 'holes', c.filter((x) => x.isHole).length, 'sizes', c.slice(0, 6).map((x) => x.points.length));
}

const m = mod.solveCollageFrame({ ...mod.presetSpec('love_rows') });
const fr = m.layers.front;
console.log('love_rows front outers', fr.outers.length, 'holes', fr.holes.length, 'components', m.metrics.islands.components);
console.log('areas top', m.metrics.islands.areas.slice(0, 8).map((a) => a.toFixed(1)));
console.log('outer sizes', fr.outers.slice(0, 10).map((o) => o.length));
fs.unlinkSync(tmp);
