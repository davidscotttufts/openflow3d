#!/usr/bin/env node
// Run the documentation's runnable examples: every ```ts run block in docs/*.md
// and in the training course, docs/course/*.md. Then check the imports of every
// other code block (```ts, ```tsx, ```js…): each name imported from openflow3d
// must be a real export of that entry point. Those blocks are often fragments,
// so only their imports are checked.
// The blocks of one page are joined in order (a tutorial builds up step by
// step), type-checked strictly against the source, then run headless in Node
// against the built library (dist/). Run `npm run build` first.
//
//   node scripts/check-doc-snippets.mjs            all pages
//   node scripts/check-doc-snippets.mjs tutorial   pages whose name contains "tutorial"
//   node scripts/check-doc-snippets.mjs course/    the course's lessons
//   DOCS_VERBOSE=1 node scripts/check-doc-snippets.mjs course/   also print what each page logs
// Blocks run with the repository as the working directory, so they may read its files.
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { transform } from 'esbuild';

const root = fileURLToPath(new URL('..', import.meta.url));
const filter = process.argv[2];
if (!existsSync(join(root, 'dist/core/index.js'))) {
  console.error('check-doc-snippets: build first (npm run build)');
  process.exit(1);
}

const pages = [];
const docFiles = [
  ...readdirSync(join(root, 'docs')).filter((x) => x.endsWith('.md')).sort(),
  ...readdirSync(join(root, 'docs/course')).filter((x) => x.endsWith('.md')).sort().map((x) => `course/${x}`),
];
for (const f of docFiles) {
  if (filter && !f.includes(filter)) continue;
  const text = readFileSync(join(root, 'docs', f), 'utf8');
  const blocks = [...text.matchAll(/^```ts run\s*\n([\s\S]*?)^```\s*$/gm)].map((m) => m[1]);
  if (blocks.length) pages.push({ file: f, code: blocks.join('\n') });
}
// Other code blocks: only their `import … from 'openflow3d…'` statements.
const importBlocks = [];
for (const f of docFiles) {
  if (filter && !f.includes(filter)) continue;
  const text = readFileSync(join(root, 'docs', f), 'utf8');
  for (const m of text.matchAll(/^```(ts|tsx|typescript|js|jsx|mjs|javascript)\s*\n([\s\S]*?)^```\s*$/gm)) {
    const imports = [...m[2].matchAll(/^import\s[^;]*?from\s+'openflow3d[^']*';/gm)].map((x) => x[0]);
    if (imports.length) importBlocks.push({ file: f, imports });
  }
}
if (!pages.length && !importBlocks.length) {
  console.log('check-doc-snippets: no ```ts run blocks found');
  process.exit(0);
}

// Imports first (hoisted from any block), then the rest in order.
const split = (code) => {
  const imports = [];
  const body = code.replace(/^import [\s\S]*?from '[^']+';\s*$/gm, (m) => (imports.push(m), ''));
  return { imports, body };
};
const SUBPATHS = ['three', 'react', 'r3f', 'assets', 'embed', 'worker', 'ai', 'data', 'synth', 'delivery', 'energy', 'cinema', 'operations', 'operations/three', 'xr', 'editor', 'editor/three', 'editor/react', 'share', 'live', 'live/node', 'compose', 'sd', 'interop', 'kinematics', 'equipment-extra', 'network', 'bundle', 'usd', 'assistant', 'assistant/react', 'ifc', 'cameras', 'photoreal', 'splat', 'fleet-control', 'emulate', 'cosim', 'cosim/node', 'usd/import', 'tracks', 'tracks/three', 'areas', 'areas/three', 'building', 'building/three', 'layers', 'timeline'];

const dir = mkdtempSync(join(tmpdir(), 'of3d-snippets-'));
let failed = 0;
try {
  // 1. Type-check every page as a strict module against src/.
  const paths = { openflow3d: [join(root, 'src/core/index.ts')] };
  for (const s of SUBPATHS) paths[`openflow3d/${s}`] = [join(root, s === 'operations/three' || s === 'editor/three' || s === 'cosim/node' || s === 'tracks/three' || s === 'areas/three' || s === 'building/three' ? `src/${s}.ts` : `src/${s}/index.ts`)];
  const tsFiles = pages.map((p, i) => {
    const { imports, body } = split(p.code);
    const file = join(dir, `page${i}.ts`);
    writeFileSync(file, `${imports.join('\n')}\n${body}\nexport {};\n`);
    return file;
  });
  writeFileSync(
    join(dir, 'tsconfig.json'),
    JSON.stringify({
      compilerOptions: { target: 'ES2022', module: 'ESNext', moduleResolution: 'Bundler', lib: ['ES2022', 'DOM', 'DOM.Iterable'], strict: true, noUncheckedIndexedAccess: true, skipLibCheck: true, noEmit: true, verbatimModuleSyntax: true, paths, types: [] },
      files: tsFiles,
    }),
  );
  const tsc = spawnSync(process.execPath, [join(root, 'node_modules/typescript/bin/tsc'), '-p', join(dir, 'tsconfig.json')], { encoding: 'utf8' });
  if (tsc.status !== 0) {
    failed++;
    const out = tsc.stdout.replace(/\S*page(\d+)\.ts/g, (_, i) => `docs/${pages[Number(i)].file} (joined ts run blocks)`);
    console.error(`✗ type check\n${out}`);
  }

  // 1b. The imports of every other block name real exports.
  if (importBlocks.length) {
    const exportsMap = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).exports;
    const allPaths = {};
    for (const k of Object.keys(exportsMap)) {
      if (k.endsWith('.json') || k.includes('*')) continue;
      const sub = k === '.' ? 'core' : k.slice(2);
      const hit = [`src/${sub}/index.ts`, `src/${sub}.ts`, `src/${sub}/index.tsx`, `src/${sub}.tsx`].map((c) => join(root, c)).find((c) => existsSync(c));
      if (hit) allPaths[k === '.' ? 'openflow3d' : `openflow3d/${sub}`] = [hit];
    }
    const files = importBlocks.map((b, i) => {
      const file = join(dir, `imports${i}.ts`);
      writeFileSync(file, `${b.imports.join('\n')}\nexport {};\n`);
      return file;
    });
    writeFileSync(
      join(dir, 'tsconfig.imports.json'),
      JSON.stringify({
        compilerOptions: { target: 'ES2022', module: 'ESNext', moduleResolution: 'Bundler', lib: ['ES2022', 'DOM', 'DOM.Iterable'], jsx: 'react-jsx', strict: true, skipLibCheck: true, noEmit: true, paths: allPaths, types: [] },
        files,
      }),
    );
    const r = spawnSync(process.execPath, [join(root, 'node_modules/typescript/bin/tsc'), '-p', join(dir, 'tsconfig.imports.json')], { encoding: 'utf8' });
    // Only what is wrong with the imports themselves: a missing entry point or export.
    const bad = r.stdout.split('\n').filter((l) => /imports\d+\.ts\(\d+,\d+\): error TS(2305|2307|2614|2724|2459|2460)/.test(l));
    if (bad.length || (r.status !== 0 && !/error TS/.test(r.stdout))) {
      failed++;
      const out = bad.length ? bad.map((l) => l.replace(/^\S*imports(\d+)\.ts/, (_, i) => `docs/${importBlocks[Number(i)].file} (an import in a code block)`)).join('\n') : `${r.stdout}${r.stderr}`;
      console.error(`✗ imports in code blocks\n${out}`);
    } else console.log(`✓ imports in ${importBlocks.length} other code blocks`);
  }

  // 2. Run every page headless against dist/.
  for (const [i, p] of pages.entries()) {
    const { imports, body } = split(p.code);
    const src = `${imports.join('\n')}\n${body}`.replace(/from 'openflow3d(\/(live\/node|usd\/import|[\w-]+))?'/g, (_, __, sub) => `from '${pathToFileURL(join(root, `dist/${sub ?? 'core'}/index.js`)).href}'`);
    const { code } = await transform(src, { loader: 'ts', format: 'esm', target: 'node20' });
    const file = join(dir, `page${i}.mjs`);
    writeFileSync(file, code);
    const t0 = performance.now();
    const r = spawnSync(process.execPath, [file], { encoding: 'utf8', timeout: 60_000, cwd: root });
    const ms = Math.round(performance.now() - t0);
    if (r.status !== 0) {
      failed++;
      console.error(`✗ docs/${p.file} (${ms} ms)\n${process.env.DOCS_VERBOSE ? `${r.stdout.trim()}\n` : ''}${(r.stderr || r.error?.message || '').trim()}`);
    } else console.log(`✓ docs/${p.file} (${ms} ms)${process.env.DOCS_VERBOSE ? `\n${r.stdout.trim()}` : ''}`);
  }
} finally {
  rmSync(dir, { recursive: true, force: true });
}
process.exit(failed ? 1 : 0);
