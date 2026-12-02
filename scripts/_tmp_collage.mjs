import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { build } from 'esbuild';

const root = path.resolve('.');
const result = await build({
  stdin: {
    contents: `
import { solveCollageFrame, COLLAGE_FRAME_PRESETS, presetSpec } from './src/engine-2d/generators/collage-frame';
import { CadExporter } from './src/engine-2d/dxf-exporter';
import { packSheet } from './src/engine-2d/sheet-nesting';
export { solveCollageFrame, COLLAGE_FRAME_PRESETS, presetSpec, CadExporter, packSheet };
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
const tmp = path.join(os.tmpdir(), `cf-${process.pid}.mjs`);
fs.writeFileSync(tmp, result.outputFiles[0].text, 'utf8');
const mod = await import(pathToFileURL(tmp).href);

for (const p of mod.COLLAGE_FRAME_PRESETS) {
  const spec = mod.presetSpec(p.id);
  try {
    const model = mod.solveCollageFrame(spec);
    const fr = model.layers.front;
    const dxf = mod.CadExporter.exportToDxfR12(model.parts.filter((x) => !x.renderOnly));
    const pack = mod.packSheet(model.parts.filter((x) => !x.renderOnly), 1200, 800, 10, 5);
    console.log(
      p.id,
      'size', model.metrics.width.toFixed(1), model.metrics.height.toFixed(1),
      'frames', model.metrics.frameCount,
      'components', model.metrics.islands.components,
      'bridges', model.metrics.islands.bridges,
      'frontOuters', fr.outers.length, 'holes', fr.holes.length,
      'overlay', model.layers.overlay ? model.layers.overlay.outers.length : 0,
      'parts', model.parts.length,
      'dxfKB', (dxf.length / 1024).toFixed(0),
      'pack', pack.placements.length + '/' + (model.parts.filter((x) => !x.renderOnly).length), 'drop', pack.dropped.length,
      'util', pack.utilization.toFixed(1),
      'warn', model.warnings.length
    );
    if (model.warnings.length) console.log('   warnings:', model.warnings);
  } catch (e) {
    console.log(p.id, 'THREW', e.message);
  }
}
fs.unlinkSync(tmp);
