// Builds the no-bundler files: dist/standalone/openflow3d.js (global OpenFlow3D)
// and dist/standalone/scene.js (runtime for `openflow3d build` pages). Checks size budgets.
import { build } from 'esbuild';
import { mkdirSync, readFileSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const outdir = join(root, 'dist/standalone');
mkdirSync(outdir, { recursive: true });
// Gzipped size budgets (KiB). three.js is most of it.
const budgets = { 'openflow3d.js': 300, 'scene.js': 280, 'openwop-viewer.js': 280, 'mcp-app.js': 280, 'worker.js': 80 };
const entries = [
  ['src/standalone/global.ts', 'openflow3d.js', 'OpenFlow3D'],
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
// The authoring tools that run in the CLI, the MCP server or a build step, not
// in a page: in the no-bundler global (openflow3d.js) they are stubs that
// throw, which keeps about 14 KiB (gzipped) out of every page that loads it.
// The page bundles (scene.js and the others) never import them anyway.
const TOOLS_OUT = {
  'scenario/schema.ts': ['scenarioJsonSchema'],
  'scenario/layout.ts': ['layoutToScenario', 'dxfToLayout', 'dxfLayers', 'parseDxf'],
  'scenario/graph.ts': ['conveyorGraph', 'graphToScenario'],
  'scenario/static-checks.ts': ['staticChecks'],
  'scenario/kpicheck.ts': ['validateKpis'],
  'three/usd.ts': ['exportUSDZ', 'flattenForExport'],
};
const toolsOut = {
  name: 'tools-out',
  setup(b) {
    for (const [path, names] of Object.entries(TOOLS_OUT))
      b.onLoad({ filter: new RegExp(`[\\/]src[\\/]${path.replace('/', '[\\/]').replace('.', '\\.')}$`) }, () => {
        const why = (n) => `"${n} is in the npm package and the openflow3d CLI, not the standalone script"`;
        // scenarioJsonSchema is an object: any use of it throws the same way.
        const stub = (n) => (n === 'scenarioJsonSchema' ? `export const ${n} = new Proxy({}, { get() { throw new Error(${why(n)}); } });` : `export function ${n}() { throw new Error(${why(n)}); }`);
        return { contents: names.map(stub).join('\n'), loader: 'js' };
      });
  },
};
let over = false;
for (const [entry, file, globalName] of entries) {
  await build({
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
    plugins: file === 'openflow3d.js' ? [noWebGPU, toolsOut] : [noWebGPU],
  });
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
