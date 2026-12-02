import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';
import { pathToFileURL } from 'node:url';
import { build } from 'esbuild';

const root = process.argv[2];
const ENTRY = `
import { flexBoxGenerator } from './src/generators/flex-box-generator';
export function run() { return flexBoxGenerator({ width:160, depth:160, height:60, thickness:3, fingerWidth:10, fingerCount:0, clearance:0.05, hasLid:true }); }
`;
const result = await build({
  stdin: { contents: ENTRY, resolveDir: root, sourcefile: 'x.ts', loader: 'ts' },
  bundle: true, platform: 'node', format: 'esm', target: 'node20', write: false, logLevel: 'silent',
});
const tmp = path.join(os.tmpdir(), `flex-dump-${Date.now()}.mjs`);
fs.writeFileSync(tmp, result.outputFiles[0].text, 'utf8');
const { run } = await import(pathToFileURL(tmp).href);
const parts = run();
for (const p of parts) {
  const info = p.contours.map((c) => ({
    id: c.id, hole: c.isHole, n: c.points.length,
    minX: +Math.min(...c.points.map((q) => q[0])).toFixed(1),
    maxX: +Math.max(...c.points.map((q) => q[0])).toFixed(1),
    minY: +Math.min(...c.points.map((q) => q[1])).toFixed(1),
    maxY: +Math.max(...c.points.map((q) => q[1])).toFixed(1),
  }));
  console.log(p.id, JSON.stringify(info));
}
unlink();
function unlink() { try { fs.unlinkSync(tmp); } catch {} }
