// A stand-in host app that lazy-loads openflow3d/react (as an app shell loads
// its 3D view in a chunk of its own), built with Vite twice: once with three.js
// left in the lazy chunk, once split into its own chunk (manualChunks). Prints
// each chunk's gzipped size, for docs/embedding.md. Needs `npm run build` first
// (it uses dist/, as a host would use the package).
// `node scripts/host-chunks.mjs`
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';
import { build } from 'vite';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
// Inside the repo (under dist/, not committed), so react and three resolve from its node_modules.
const dir = join(root, 'dist', 'host-chunks');
rmSync(dir, { recursive: true, force: true });
mkdirSync(join(dir, 'src'), { recursive: true });
// The host's main frame: React and a button; the 3D view comes in on demand.
writeFileSync(join(dir, 'index.html'), '<!doctype html><div id="app"></div><script type="module" src="/src/main.js"></script>');
writeFileSync(
  join(dir, 'src/main.js'),
  `import { createElement as h, lazy, Suspense, useState } from 'react';
import { createRoot } from 'react-dom/client';
const View3D = lazy(() => import('./view3d.js'));
function App() {
  const [open, setOpen] = useState(false);
  return h('main', null, h('button', { onClick: () => setOpen(true) }, 'Open 3D'), open && h(Suspense, { fallback: 'Loading' }, h(View3D)));
}
createRoot(document.getElementById('app')).render(h(App));
`,
);
// The lazy chunk: a simulation and <OpenFlowView>.
writeFileSync(
  join(dir, 'src/view3d.js'),
  `import { createElement as h } from 'react';
import { OpenFlowView } from 'openflow3d/react';
import { Simulation, Source, Sink, Path, vec3 } from 'openflow3d';
export default function View3D() {
  const sim = new Simulation({ seed: 1 });
  const sink = new Sink(sim, { id: 'out' });
  const t = sim.track({ id: 't', path: Path.line(vec3(0, 0.8, 0), vec3(10, 0.8, 0)) }).connect(sink);
  new Source(sim, { id: 'in', output: t, interval: 2 });
  return h(OpenFlowView, { source: sim, style: { height: 480 } });
}
`,
);

const perCopy = readFileSync(join(root, 'node_modules/three/build/three.core.js'), 'utf8').split('__THREE__').length - 1;
const kib = (bytes) => (gzipSync(bytes).length / 1024).toFixed(1);
async function measure(splitThree) {
  const out = await build({
    root: dir,
    logLevel: 'silent',
    configFile: false,
    // As package.json's exports map them: the package itself is the core.
    resolve: { alias: [{ find: /^openflow3d$/, replacement: `${root}/dist/core/index.js` }, { find: /^openflow3d\/(.*)$/, replacement: `${root}/dist/$1/index.js` }] },
    build: {
      write: false,
      minify: true,
      rollupOptions: { output: splitThree ? { manualChunks: (id) => (/[\\/]node_modules[\\/]three[\\/]/.test(id) ? 'three' : undefined) } : {} },
    },
  });
  const chunks = (Array.isArray(out) ? out : [out]).flatMap((o) => o.output).filter((c) => c.type === 'chunk');
  // three.js registers itself on the page (window.__THREE__, named twice in its core): more names, more copies.
  const copies = chunks.reduce((n, c) => n + c.code.split('__THREE__').length - 1, 0) / perCopy;
  return { copies, chunks: chunks.map((c) => ({ name: c.isEntry ? 'main frame' : c.isDynamicEntry ? 'lazy 3D chunk' : c.name, kib: kib(c.code) })) };
}

try {
  for (const split of [false, true]) {
    console.log(split ? 'three.js in its own chunk (manualChunks):' : 'three.js inlined in the lazy chunk:');
    const { copies, chunks } = await measure(split);
    for (const c of chunks) console.log(`  ${c.name.padEnd(14)} ${c.kib} KiB gzipped`);
    console.log(`  copies of three.js: ${copies}`);
  }
} finally {
  rmSync(dir, { recursive: true, force: true });
}
