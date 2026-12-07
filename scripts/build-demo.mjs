// Bundles the browser demo into one self-contained HTML file (no network needed).
import { build } from 'esbuild';
import { copyFileSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const out = join(root, 'site');
mkdirSync(out, { recursive: true });

const pages = [
  ['demo', 'index.html'],
  ['stress', 'stress.html'],
  ['react', 'react.html'],
  ['r3f', 'r3f.html'],
];
for (const [name, file] of pages) {
  const result = await build({
    entryPoints: [join(root, `examples/browser/${name}.${name === 'react' || name === 'r3f' ? 'tsx' : 'ts'}`)],
    jsx: 'automatic',
    define: { 'process.env.NODE_ENV': '"production"' },
    bundle: true,
    format: 'esm',
    minify: true,
    target: 'es2022',
    write: false,
    legalComments: 'none',
  });
  const js = result.outputFiles[0].text.replace(/<\/script/gi, '<\\/script');
  const html = readFileSync(join(root, `examples/browser/${name}.html`), 'utf8').replace('/*__DEMO__*/', () => js);
  writeFileSync(join(out, file), html);
  console.log(`site/${file}  ${(html.length / 1024).toFixed(0)} KiB`);
}

// Sample models used by the demos.
mkdirSync(join(out, 'assets'), { recursive: true });
for (const f of readdirSync(join(root, 'examples/assets'))) if (f.endsWith('.glb')) copyFileSync(join(root, 'examples/assets', f), join(out, 'assets', f));
console.log('site/assets/*.glb');
