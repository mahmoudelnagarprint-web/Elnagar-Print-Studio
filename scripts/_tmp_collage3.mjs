import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { build } from 'esbuild';

const root = path.resolve('.');
const result = await build({
  stdin: {
    contents: `
import { solveCollageFrame, presetSpec } from './src/engine-2d/generators/collage-frame';
export { solveCollageFrame, presetSpec };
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
const tmp = path.join(os.tmpdir(), `cf3-${process.pid}.mjs`);
fs.writeFileSync(tmp, result.outputFiles[0].text, 'utf8');
const mod = await import(pathToFileURL(tmp).href);

const m = mod.solveCollageFrame({ ...mod.presetSpec('love_rows') });
const fr = m.layers.front;
const box = (pts) => {
  let a = Infinity, b = Infinity, c = -Infinity, d = -Infinity;
  for (const [x, y] of pts) { a = Math.min(a, x); b = Math.min(b, y); c = Math.max(c, x); d = Math.max(d, y); }
  return `${(c - a).toFixed(1)}x${(d - b).toFixed(1)} @ ${a.toFixed(1)},${b.toFixed(1)}`;
};
console.log('frames', m.spec.frames.map((f) => `${f.cx.toFixed(1)},${f.cy.toFixed(1)} ${f.width.toFixed(1)}x${f.height.toFixed(1)}`));
console.log('outers:');
fr.outers.slice(0, 12).forEach((o, i) => console.log(' ', i, o.length, box(o)));
console.log('holes:');
fr.holes.slice(0, 12).forEach((o, i) => console.log(' ', i, o.length, box(o)));
fs.unlinkSync(tmp);
