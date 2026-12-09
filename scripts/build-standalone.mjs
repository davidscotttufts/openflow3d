// Builds the no-bundler files: dist/standalone/openflow3d.js (global OpenFlow3D),
// openflow3d-tools.js (the authoring tools it leaves out, see
// scripts/standalone-tools.mjs) and dist/standalone/scene.js (runtime for
// `openflow3d build` pages). Checks size budgets.
import { build } from 'esbuild';
import { mkdirSync, readFileSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';
import { checkToolImports, neededFromGlobal, shareGlobalPlugin, toolsOutPlugin } from './standalone-tools.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const outdir = join(root, 'dist/standalone');
mkdirSync(outdir, { recursive: true });
// Gzipped size budgets (KiB). three.js is most of it.
const budgets = { 'openflow3d.js': 300, 'openflow3d-tools.js': 40, 'scene.js': 280, 'openwop-viewer.js': 280, 'mcp-app.js': 280, 'worker.js': 80 };
const entries = [
  ['src/standalone/global.ts', 'openflow3d.js', 'OpenFlow3D'],
  // The authoring tools openflow3d.js stubs, sharing its library (scripts/standalone-tools.mjs).
  ['src/standalone/tools.ts', 'openflow3d-tools.js', undefined],
  ['src/standalone/scene.ts', 'scene.js', undefined],
  ['src/standalone/openwop-viewer.ts', 'openwop-viewer.js', undefined],
  ['src/standalone/mcp-app.ts', 'mcp-app.js', undefined],
  ['src/standalone/worker.ts', 'worker.js', undefined],
];
// The standalone files are single scripts: leave three's WebGPU build (it would
// more than double them; createFlowView falls back to WebGL), the USDZ
// exporter and the KTX2 loader (with its zstd WebAssembly decoder; KTX2 needs
// hosted transcoder files anyway) out. All three are in the npm package.
const noWebGPU = {
  name: 'no-webgpu',
  setup(b) {
    b.onResolve({ filter: /^three\/webgpu$/ }, () => ({ path: 'webgpu', namespace: 'stub' }));
    b.onResolve({ filter: /USDZExporter\.js$/ }, () => ({ path: 'usdz', namespace: 'stub' }));
    b.onResolve({ filter: /KTX2Loader\.js$/ }, () => ({ path: 'ktx2', namespace: 'stub' }));
    b.onLoad({ filter: /^ktx2$/, namespace: 'stub' }, () => ({
      contents: 'export class KTX2Loader { constructor() { throw new Error("KTX2 textures need the npm package (openflow3d/three), not the standalone script"); } }',
      loader: 'js',
    }));
    b.onLoad({ filter: /^webgpu$/, namespace: 'stub' }, () => ({ contents: 'export const WebGPURenderer = undefined;', loader: 'js' }));
    b.onLoad({ filter: /^usdz$/, namespace: 'stub' }, () => ({
      contents: 'export class USDZExporter { parseAsync() { return Promise.reject(new Error("USDZ export is in the npm package (openflow3d/three), not the standalone script")); } }',
      loader: 'js',
    }));
  },
};
let over = false;
let globalNames = new Set();
for (const [entry, file, globalName] of entries) {
  const result = await build({
    entryPoints: [join(root, entry)],
    outfile: join(outdir, file),
    bundle: true,
    format: 'iife',
    globalName,
    minify: true,
    target: 'es2022',
    // Third-party licence notices (three.js, meshoptimizer) go to <file>.LEGAL.txt beside the bundle.
    legalComments: 'external',
    logLevel: 'error',
    // Not an ES module: give modules that resolve files against their own URL the page's URL.
    define: { 'import.meta.url': 'document.baseURI' },
    plugins: file === 'openflow3d.js' ? [noWebGPU, toolsOutPlugin] : file === 'openflow3d-tools.js' ? [shareGlobalPlugin(root)] : [noWebGPU],
    metafile: true,
  });
  if (file === 'openflow3d.js') {
    // Nothing in the page script may use a stubbed tool (only the index files re-export them).
    const problems = checkToolImports(result.metafile, root);
    for (const p of problems) console.error(`openflow3d.js: ${p}`);
    if (problems.length) over = true;
    // The global's names (the entry's exports), and the three.js classes it shares as `_three`.
    // (An IIFE's metafile lists no exports: ask for the same bundle as ESM, unwritten.)
    const esm = await build({ entryPoints: [join(root, entry)], bundle: true, format: 'esm', write: false, metafile: true, outfile: 'names.js', logLevel: 'error', plugins: [noWebGPU, toolsOutPlugin] });
    globalNames = new Set(Object.values(esm.metafile.outputs)[0].exports);
    const shared = readFileSync(join(root, 'src/standalone/global.ts'), 'utf8').match(/export const _three = \{([^}]*)\}/)?.[1] ?? '';
    for (const k of shared.split(',')) if (k.trim()) globalNames.add(`_three.${k.trim()}`);
  }
  if (file === 'openflow3d-tools.js') {
    // Everything the tools take from the global must be there.
    const missing = neededFromGlobal(result.metafile, root).filter((n) => !globalNames.has(n));
    for (const n of missing) console.error(`openflow3d-tools.js uses ${n} from the OpenFlow3D global, which openflow3d.js does not export (add it to src/standalone/global.ts)`);
    if (missing.length) over = true;
  }
  // tsc's map for this file describes the module it compiled, not this bundle.
  rmSync(join(outdir, `${file}.map`), { force: true });
  const text = readFileSync(join(outdir, file));
  const gz = gzipSync(text).length / 1024;
  const budget = budgets[file];
  const ok = gz <= budget;
  if (!ok) over = true;
  console.log(`dist/standalone/${file}  ${(text.length / 1024).toFixed(0)} KiB, ${gz.toFixed(0)} KiB gzipped (budget ${budget}) ${ok ? 'ok' : 'OVER'}`);
  if (/\beval\(|new Function\(/.test(text.toString())) {
    console.error(`${file} uses eval or new Function: not allowed under a strict content security policy`);
    over = true;
  }
}
if (over) process.exit(1);
