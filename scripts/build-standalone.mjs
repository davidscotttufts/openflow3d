// Builds the no-bundler files: dist/standalone/openflow3d.js (global OpenFlow3D),
// openflow3d-tools.js (the authoring tools it leaves out, see
// scripts/standalone-tools.mjs) and dist/standalone/scene.js (runtime for
// `openflow3d build` pages). Checks size budgets (scripts/standalone-budgets.mjs).
import { build } from 'esbuild';
import { mkdirSync, readFileSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { WARN_WITHIN, budgetCheck } from './standalone-budgets.mjs';
import { trimLines, trimShader } from './glsl-trim.mjs';
import { EDITOR_SHARE, EXTRA_SHARE, checkToolImports, globalNames, missingFromGlobal, shareGlobalPlugin, toolsOutPlugin } from './standalone-tools.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const outdir = join(root, 'dist/standalone');
mkdirSync(outdir, { recursive: true });
const entries = [
  ['src/standalone/global.ts', 'openflow3d.js', 'OpenFlow3D'],
  // The authoring tools openflow3d.js stubs, sharing its library (scripts/standalone-tools.mjs).
  ['src/standalone/tools.ts', 'openflow3d-tools.js', undefined],
  // Stacker cranes, cube-grid storage and tugger trains for the global, loaded after it (src/standalone/equipment-extra.ts).
  ['src/standalone/equipment-extra.ts', 'openflow3d-equipment-extra.js', 'OpenFlow3DExtra'],
  // The layout editor (openflow3d/editor), loaded on demand after openflow3d.js and sharing its library.
  ['src/standalone/editor.ts', 'openflow3d-editor.js', 'OpenFlow3DEditor'],
  ['src/standalone/scene.ts', 'scene.js', undefined],
  // Pages whose scenario has openflow3d/equipment-extra nodes: scene.js plus their builders and renderers.
  ['src/standalone/scene-extra.ts', 'scene-extra.js', undefined],
  ['src/standalone/scene-extra-site.ts', 'scene-extra-site.js', undefined],
  ['src/standalone/scene-evidence.ts', 'scene-evidence.js', undefined],
  // Pages built with --cameras: scene-evidence.js plus the site's cameras (openflow3d/cameras).
  ['src/standalone/scene-cameras.ts', 'scene-cameras.js', undefined],
  ['src/standalone/scene-cinema.ts', 'scene-cinema.js', undefined],
  ['src/standalone/scene-operations.ts', 'scene-operations.js', undefined],
  ['src/standalone/scene-operations-cinema.ts', 'scene-operations-cinema.js', undefined],
  ['src/standalone/openwop-viewer.ts', 'openwop-viewer.js', undefined],
  ['src/standalone/mcp-app.ts', 'mcp-app.js', undefined],
  ['src/standalone/view.ts', 'view.js', undefined],
  ['src/standalone/worker.ts', 'worker.js', undefined],
  ['src/standalone/live-worker.ts', 'live-worker.js', undefined],
  // Both workers' jobs for scenarios with openflow3d/equipment-extra nodes: worker.js and live-worker.js plus those node types.
  ['src/standalone/worker-extra.ts', 'worker-extra.js', undefined],
  // The lock screen of pages built from a signed bundle (`openflow3d build --bundle`): WebCrypto only, no engine.
  ['src/standalone/bundle-page.ts', 'bundle-page.js', undefined],
  // The 2D plan of a running plant (openflow3d/plan, experimental) for film renderers: the engine and the plan, no three.js, no DOM.
  ['src/standalone/plan.ts', 'plan.js', 'OpenFlow3DPlan'],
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
// The page scripts load models only through mountScene, which never asks for
// Draco (SceneData has no decoder path), so they leave the Draco loader out;
// openflow3d.js keeps it for loadModels({ dracoDecoderPath }).
const noDraco = {
  name: 'no-draco',
  setup(b) {
    b.onResolve({ filter: /DRACOLoader\.js$/ }, () => ({ path: 'draco', namespace: 'stub' }));
    b.onLoad({ filter: /^draco$/, namespace: 'stub' }, () => ({
      contents: 'export class DRACOLoader { constructor() { throw new Error("Draco-compressed models need openflow3d.js or the npm package, not a page script"); } }',
      loader: 'js',
    }));
  },
};
// openflow3d.js: loadModels imports the Draco loader only when asked for it. That
// dynamic import makes esbuild wrap three.js (which the loader imports) in lazy
// initialisers, which costs about 1.7 KiB gzipped. Bundled as a plain import instead,
// the loader's module runs when the script loads, so its default decoder URLs (from
// `import.meta.url`, here `document.baseURI`) become functions read when a loader is
// made: the script still loads where there is no document (a worker), and loadModels
// still settles one tick after asking for the loader, as it did.
const DRACO_IMPORT = "await import('three/examples/jsm/loaders/DRACOLoader.js')";
const staticDraco = {
  name: 'static-draco',
  setup(b) {
    b.onLoad({ filter: /[\\/]src[\\/]three[\\/]models\.ts$/ }, (a) => ({
      contents: `import * as of3dDraco from 'three/examples/jsm/loaders/DRACOLoader.js';\n${swap(readFileSync(a.path, 'utf8'), new RegExp(DRACO_IMPORT.replace(/[().*/]/g, '\\$&')), 'await Promise.resolve().then(() => of3dDraco)', 'the Draco import in loadModels')}`,
      loader: 'ts',
    }));
    b.onLoad({ filter: /[\\/]DRACOLoader\.js$/ }, (a) => {
      let src = readFileSync(a.path, 'utf8');
      const urls = /^const (WASM_BIN_URL|WASM_JS_URL|JS_URL) = (new URL\( '[^']+', import\.meta\.url \)\.toString\(\));$/gm;
      if ([...src.matchAll(urls)].length !== 3) throw new Error('build-standalone: the three Draco decoder URLs not found; check static-draco after the three.js upgrade');
      src = src.replace(urls, (_, name, value) => `const ${name} = () => ${value};`);
      src = swap(src, /js: WASM_JS_URL,\s*wasm: WASM_BIN_URL,\s*dep_js: JS_URL,/, 'js: WASM_JS_URL(), wasm: WASM_BIN_URL(), dep_js: JS_URL(),', 'the Draco decoder defaults');
      const gltf = /\tjs: (new URL\( '[^']+', import\.meta\.url \)\.toString\(\)),\n\twasm: (new URL\( '[^']+', import\.meta\.url \)\.toString\(\)),\n/;
      if (!gltf.test(src)) throw new Error('build-standalone: DRACO_GLTF_CONFIG not found; check static-draco after the three.js upgrade');
      src = src.replace(gltf, (_, js, wasm) => `\tget js() { return ${js}; },\n\tget wasm() { return ${wasm}; },\n`);
      return { contents: src, loader: 'js' };
    });
  },
};
// Nothing in a page script makes a LiveFleet (scenarios have no live nodes, and
// the pages expose no API), so there its renderer, which draws only LiveFleets,
// is one that never matches (as the real one never would there), and the
// LiveFleet class stays out.
const noLiveFleet = {
  name: 'no-live-fleet',
  setup(b) {
    b.onLoad({ filter: /[\\/]src[\\/]three[\\/]live\.ts$/ }, () => ({ contents: 'export const liveFleetRenderer = () => null;', loader: 'js' }));
  },
};
// Nothing in a page script sets quality options or calls setQuality (the pages
// expose no API), so there checking them is a pass-through and texture filtering
// (off in every preset) does nothing: the views render the same. openflow3d.js and
// the npm package have the real file.
const noQualityOptions = {
  name: 'no-quality-options',
  setup(b) {
    b.onLoad({ filter: /[\\/]src[\\/]three[\\/]quality\.ts$/ }, () => ({ contents: 'export const qualityOf = (presets, base) => base, filterTextures = () => {}, shadowMapSizeFor = (r, q) => q.shadowMapSize;', loader: 'js' }));
  },
};
// Nothing in a page script starts a VR or AR session, so there three's WebXR manager (about
// 1,000 lines) is one that never presents. openflow3d.js and the npm package have the real one.
const NO_XR = `class WebXRManager extends EventDispatcher {
  enabled = false; isPresenting = false; cameraAutoUpdate = true;
  getEnvironmentBlendMode() {} hasDepthSensing() { return false; } getDepthSensingMesh() { return null; }
  setAnimationLoop() {} updateCamera() {} getCamera() {} dispose() {} getSession() { return null; }
  async setSession() { throw new Error('VR and AR sessions need openflow3d.js or the npm package, not a page script'); }
}
`;
// Shaders of materials nothing in a page script makes: the views and the glTF loader use basic,
// standard, physical, line and points materials. openflow3d.js keeps them, for pages with
// renderers of their own.
const PAGE_UNUSED = /^(linedashed|meshlambert|meshmatcap|meshnormal|meshphong|meshtoon|shadow|sprite)_(vert|frag)$|^lights_(lambert|phong|toon)_|^gradientmap_/;
// Camera labels are sprites, so the scripts that show cameras keep the sprite shaders.
const CAMERA_PAGES = new Set(['scene-cameras.js', 'scene-extra-site.js']);
const dropShaders = (src, keepSprite) => {
  const chunks = /^const ShaderChunk = \{\n([\s\S]*?)^\};/m.exec(src)?.[1];
  let n = 0;
  for (const [, key, name] of chunks?.matchAll(/^\t(\w+): ([\w$]+)/gm) ?? []) {
    if (!PAGE_UNUSED.test(key) || (keepSprite && /^sprite_/.test(key))) continue;
    const line = new RegExp(`^(const|var) ${name.replace('$', '\\$')} = ".*";$`, 'm');
    if (line.test(src)) n++;
    src = src.replace(line, () => `const ${name} = "";`);
  }
  if (n !== (keepSprite ? 21 : 23)) throw new Error(`build-standalone: expected ${keepSprite ? 21 : 23} unused shader chunks in three.module.js, found ${n}; check the three-trim step after the three.js upgrade`);
  return src;
};
/** Replace one part of a three.js file; an upgrade that moves it fails the build instead of quietly growing the scripts. */
const swap = (src, re, to, what) => {
  if (!re.test(src)) throw new Error(`build-standalone: ${what} not found; check the trims after the three.js upgrade`);
  return src.replace(re, () => to);
};
// The meshopt decoder carries two WebAssembly builds. The plain one runs everywhere and gives
// the same bytes; the SIMD one (about 14 KB of text that hardly compresses) is in the npm package.
const oneMeshopt = {
  name: 'one-meshopt',
  setup(b) {
    b.onLoad({ filter: /[\\/]meshopt_decoder\.module\.js$/ }, (a) => ({
      contents: swap(swap(readFileSync(a.path, 'utf8'), /var wasm_simd =\s*'[^']*';/, '', 'the SIMD meshopt build'), /WebAssembly\.validate\(detector\) \? unpack\(wasm_simd\) : unpack\(wasm_base\)/, 'unpack(wasm_base)', 'the choice of meshopt build'),
      loader: 'js',
    }));
  },
};
// three.js's shader strings lose their spaces, comments and blank lines (scripts/glsl-trim.mjs).
const threeTrim = (page, keepSprite = false) => ({
  name: 'three-trim',
  setup(b) {
    b.onLoad({ filter: /[\\/]three[\\/]build[\\/]three\.(module|core)\.js$/ }, (a) => {
      let src = readFileSync(a.path, 'utf8');
      if (a.path.endsWith('three.module.js')) {
        if (page) src = swap(src, /^class WebXRManager extends EventDispatcher \{[\s\S]*?^\}\n/m, NO_XR, 'WebXRManager');
        if (page) src = dropShaders(src, keepSprite);
        // The views draw PCF shadows (FlowView sets the type) and pages have no API to change it, so the VSM blur shader is never compiled there.
        if (page) src = swap(src, /^const fragment = "uniform sampler2D shadow_pass;.*";$/m, 'const fragment = "";', 'the VSM shadow blur shader');
      }
      src = src.replace(/(\/\* glsl \*\/ ?`)([^`]*)`/g, (_, open, body) => `${open}${trimLines(body.split('\n')).join('\n')}`.concat('`'));
      return { contents: src.replace(/"(?:[^"\\\n]|\\.)*"/g, trimShader), loader: 'js' };
    });
    // The studio lighting's RoomEnvironment draws its area lights with an emissive-only
    // Lambert material (three.js 0.188), whose shaders the page scripts drop (PAGE_UNUSED):
    // the lights then failed to compile and the environment had none. On pages they are
    // basic materials of the same colour, as in three.js before 0.188: the same light.
    if (page)
      b.onLoad({ filter: /[\\/]environments[\\/]RoomEnvironment\.js$/ }, (a) => {
        let src = readFileSync(a.path, 'utf8');
        src = swap(src, /^\tMeshLambertMaterial,$/m, '\tMeshBasicMaterial,', 'the RoomEnvironment Lambert import');
        src = swap(src, /const material = new MeshLambertMaterial\( \{\s*color: 0x000000,\s*emissive: 0xffffff,\s*emissiveIntensity: intensity\s*\} \);/, 'const material = new MeshBasicMaterial(); material.color.setScalar( intensity );', 'the RoomEnvironment area light material');
        return { contents: src, loader: 'js' };
      });
  },
});
// live-worker.js has no room for the vertical lift (a scenario \`lift\` node):
// there the class is one that refuses, and workerScriptFor sends scenarios with
// a lift to worker-extra.js, which has it. worker.js and the pages keep it.
const noLift = {
  name: 'no-lift',
  setup(b) {
    b.onLoad({ filter: /[\\/]src[\\/]core[\\/]equipment[\\/]lift\.ts$/ }, () => ({
      contents: 'export class VerticalLift { constructor(_s, o) { throw new Error(`lift "${o && o.id}": live-worker.js has no lifts; use worker-extra.js (workerScriptFor(scenario, "live") says so)`); } }',
      loader: 'js',
    }));
  },
};
// The worker scripts and the page scripts never ask an aisle what limits it (`aisle.limits()` is a call on the engine's
// own objects, which no worker message makes and the pages, with no API, can't): there the report is one that refuses,
// and its bookkeeping (TimeSplit), which only that report reads, keeps nothing. openflow3d.js keeps the real one.
const noAisleLimits = {
  name: 'no-aisle-limits',
  setup(b) {
    b.onLoad({ filter: /[\\/]src[\\/]core[\\/]equipment[\\/]storage-limits\.ts$/ }, (a) => {
      const src = readFileSync(a.path, 'utf8');
      const cut = src.indexOf('\n/** @internal A state over time');
      if (cut < 0 || !src.includes('\nexport class TimeSplit {')) throw new Error('no-aisle-limits: storage-limits.ts changed; update the plugin');
      return { contents: `${src.slice(0, cut)}\nexport class TimeSplit { set() {} }\nexport function aisleLimits(x) { throw new Error(\`"\${x.aisle}": limits() is not in the worker scripts\`); }\n`, loader: 'ts' };
    });
  },
};
const workers = new Set(['worker.js', 'live-worker.js', 'worker-extra.js']);
const pages = new Set(['scene.js', 'scene-extra.js', 'scene-extra-site.js', 'scene-evidence.js', 'scene-cameras.js', 'scene-cinema.js', 'scene-operations.js', 'scene-operations-cinema.js', 'openwop-viewer.js', 'mcp-app.js', 'view.js']);
let over = false;
let provided = new Set();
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
    plugins: [threeTrim(pages.has(file), CAMERA_PAGES.has(file)), oneMeshopt, ...(file === 'openflow3d.js' ? [noWebGPU, toolsOutPlugin, staticDraco] : file === 'openflow3d-tools.js' ? [shareGlobalPlugin(root)] : file === 'openflow3d-editor.js' ? [shareGlobalPlugin(root, EDITOR_SHARE)] : file === 'openflow3d-equipment-extra.js' ? [shareGlobalPlugin(root, EXTRA_SHARE)] : pages.has(file) ? [noWebGPU, noDraco, noLiveFleet, noQualityOptions, noAisleLimits] : file === 'live-worker.js' ? [noWebGPU, noLift, noAisleLimits] : workers.has(file) || file === 'plan.js' ? [noWebGPU, noAisleLimits] : [noWebGPU])],
    metafile: true,
  });
  if (file === 'openflow3d.js') {
    // Nothing in the page script may use a stubbed tool (only the index files re-export them).
    const problems = checkToolImports(result.metafile, root);
    for (const p of problems) console.error(`openflow3d.js: ${p}`);
    if (problems.length) over = true;
    // The global's names (its exports, and the three.js classes it shares as `_three`).
    provided = await globalNames(build, root, [noWebGPU, toolsOutPlugin]);
  }
  if (file === 'openflow3d-tools.js' || file === 'openflow3d-editor.js' || file === 'openflow3d-equipment-extra.js') {
    // Everything the tools (or the editor) take from the global must be there.
    const missing = missingFromGlobal(result.metafile, root, provided);
    for (const n of missing) console.error(`${file} uses ${n} from the OpenFlow3D global, which openflow3d.js does not export (add it to src/standalone/global.ts)`);
    if (missing.length) over = true;
  }
  // tsc's map for this file describes the module it compiled, not this bundle.
  rmSync(join(outdir, `${file}.map`), { force: true });
  const text = readFileSync(join(outdir, file));
  const c = budgetCheck(file, text);
  if (c.over) over = true;
  console.log(
    `dist/standalone/${file}  ${(text.length / 1024).toFixed(0)} KiB, ${c.gz.toFixed(1)} KiB gzipped (budget ${c.budget}, headroom ${c.headroom.toFixed(1)} KiB) ${c.over ? 'OVER' : c.close ? `ok, but within ${WARN_WITHIN} KiB of the budget` : 'ok'}`,
  );
  if (/\beval\(|new Function\(/.test(text.toString())) {
    console.error(`${file} uses eval or new Function: not allowed under a strict content security policy`);
    over = true;
  }
}
if (over) process.exit(1);
