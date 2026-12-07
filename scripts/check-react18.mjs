// Renders the React UI kit with React 18. React 18 is installed into its own
// folder (npm won't put React 18 and 19 in one tree), then aliased in when
// bundling test/compat/react18.entry.tsx.
import { build } from 'esbuild';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const cache = join(root, 'node_modules/.cache/react18');
const mods = join(cache, 'node_modules');
if (!existsSync(join(mods, 'react-dom/package.json'))) {
  mkdirSync(cache, { recursive: true });
  writeFileSync(join(cache, 'package.json'), '{"private":true}');
  execFileSync('npm', ['install', '--no-audit', '--no-fund', '--silent', 'react@18', 'react-dom@18'], { cwd: cache, stdio: 'inherit' });
}
const out = join(cache, 'run.mjs');
await build({
  entryPoints: [join(root, 'test/compat/react18.entry.tsx')],
  bundle: true,
  platform: 'node',
  format: 'esm',
  jsx: 'automatic',
  outfile: out,
  external: ['jsdom'],
  logLevel: 'error',
  nodePaths: [join(root, 'node_modules')],
  alias: { react: join(mods, 'react'), 'react-dom': join(mods, 'react-dom') },
});
execFileSync(process.execPath, [out], { stdio: 'inherit', timeout: 60_000, cwd: root });
