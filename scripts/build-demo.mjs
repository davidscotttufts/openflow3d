// Bundles the browser demo into one self-contained HTML file (no network needed).
import { build } from 'esbuild';
import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const out = join(root, 'site');
mkdirSync(out, { recursive: true });

const pages = [
  ['showcase', 'index.html'],
  ['demo', 'goods-to-person.html'],
  ['cinema', 'cinema.html'],
  ['stress', 'stress.html'],
  ['xr', 'xr.html'],
  ['stress-worker', 'stress-worker.html'],
  ['react', 'react.html'],
  ['r3f', 'r3f.html'],
  ['embed', 'embed.html'],
  ['share', 'share.html'],
  ['openwop-host', 'openwop-host.html'],
  ['editor', 'editor.html'],
  ['live-conveyor', 'live-conveyor.html'],
  ['fleet-control', 'fleet-control.html'],
  ['delay', 'delay.html'],
  ['sankey', 'sankey.html'],
  ['kinematics', 'kinematics.html'],
  ['synth', 'synth.html'],
  ['assistant', 'assistant.html'],
  ['live-site', 'live-site.html'],
  ['cameras', 'cameras.html'],
  ['photoreal', 'photoreal.html'],
  ['splat', 'splat.html'],
  ['stock-scan', 'stock-scan.html'],
  ['energy', 'energy.html'],
  ['system-dynamics', 'system-dynamics.html'],
  ['network', 'network.html'],
  ['compose', 'compose.html'],
  ['fitting', 'fitting.html'],
  ['operations', 'operations.html', { OPERATIONS_WORKER: 'operations-worker' }],
  ['bundle', 'bundle.html'],
  ['delivery', 'delivery.html'],
  ['floor', 'floor.html'],
  ['storage', 'storage.html'],
  ['lifts', 'lifts.html'],
  ['plan2d', 'plan2d.html'],
  ['weather', 'weather.html'],
  ['bricks', 'bricks.html'],
  ['rig', 'rig.html'],
  ['equipment-extra', 'equipment-extra.html'],
  ['import', 'import.html'],
];
// Options both a page and the workers it carries are bundled with.
const common = {
  jsx: 'automatic',
  define: { 'process.env.NODE_ENV': '"production"' },
  bundle: true,
  format: 'esm',
  minify: true,
  target: 'es2022',
  write: false,
  legalComments: 'none',
  // Data files a page imports (examples/browser/data-files.d.ts): JSON lines and CSV as text.
  loader: { '.jsonl': 'text', '.csv': 'text' },
};
for (const [name, file, workers = {}] of pages) {
  // A worker a page starts is bundled into the page as text (a constant the page declares), so the page stays one file.
  const define = { ...common.define };
  for (const [constant, worker] of Object.entries(workers)) {
    const w = await build({ ...common, entryPoints: [join(root, `examples/browser/${worker}.ts`)] });
    define[constant] = JSON.stringify(w.outputFiles[0].text);
  }
  // .tsx when the page has one (React pages), else .ts.
  const tsx = join(root, `examples/browser/${name}.tsx`);
  const result = await build({ ...common, define, entryPoints: [existsSync(tsx) ? tsx : join(root, `examples/browser/${name}.ts`)] });
  const js = result.outputFiles[0].text.replace(/<\/script/gi, '<\\/script');
  const html = readFileSync(join(root, `examples/browser/${name}.html`), 'utf8').replace('/*__DEMO__*/', () => js);
  writeFileSync(join(out, file), html);
  console.log(`site/${file}  ${(html.length / 1024).toFixed(0)} KiB`);
}

// Sample models used by the demos.
mkdirSync(join(out, 'assets'), { recursive: true });
if (existsSync(join(root, 'dist/standalone/worker.js'))) copyFileSync(join(root, 'dist/standalone/worker.js'), join(out, 'openflow3d-worker.js'));
if (existsSync(join(root, 'dist/standalone/live-worker.js'))) copyFileSync(join(root, 'dist/standalone/live-worker.js'), join(out, 'openflow3d-live-worker.js'));
for (const f of readdirSync(join(root, 'examples/assets'))) if (/\.(glb|webp|svg)$/.test(f)) copyFileSync(join(root, 'examples/assets', f), join(out, 'assets', f));
console.log('site/assets/*.{glb,webp}');

// A self-contained scene page made by the offline builder (needs npm run build first).
if (existsSync(join(root, 'dist/standalone/scene.js'))) {
  const { buildScenePage } = await import('../bin/build-scene.mjs');
  const scenario = JSON.parse(readFileSync(join(root, 'examples/scenarios/goods-to-person-failures.json'), 'utf8'));
  const { html } = buildScenePage({ scenario, modelsFile: join(root, 'examples/assets/models.json'), view: { heat: 'utilisation', lighting: 'studio' } });
  writeFileSync(join(out, 'scene.html'), html);
  console.log(`site/scene.html  ${(html.length / 1024).toFixed(0)} KiB`);
  const dc = JSON.parse(readFileSync(join(root, 'examples/scenarios/distribution-centre.json'), 'utf8'));
  writeFileSync(join(out, 'distribution-centre.html'), buildScenePage({ scenario: dc, view: { heat: 'utilisation', lighting: 'studio', speed: 20 } }).html);
  console.log('site/distribution-centre.html');
  // The cinema demo as data: a scenario and a cinema script in one offline file (docs/cinema.md).
  const film = (f) => JSON.parse(readFileSync(join(root, 'examples/cinema', f), 'utf8'));
  writeFileSync(join(out, 'cinema-scene.html'), buildScenePage({ scenario: film('distribution-centre.json'), cinema: film('distribution-centre-film.json'), assets: join(root, 'examples/assets') }).html);
  console.log('site/cinema-scene.html');
  const { buildOpenwopViewer, buildViewerPage } = await import('../bin/build-scene.mjs');
  writeFileSync(join(out, 'openwop-entry.html'), buildOpenwopViewer());
  console.log('site/openwop-entry.html');
  // The viewer for scene links (#s1=…) that the MCP server's show_scenario returns.
  writeFileSync(join(out, 'view.html'), buildViewerPage());
  console.log('site/view.html');
}
