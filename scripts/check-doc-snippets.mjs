#!/usr/bin/env node
// Check the documentation's code: docs/*.md and the training course, docs/course/*.md.
//
// - ```ts run blocks: the blocks of one page are joined in order (a tutorial
//   builds up step by step), type-checked strictly against the source, then run
//   headless in Node against the built library (dist/). Run `npm run build` first.
// - Every other ```ts / ```tsx block is type-checked on its own, the same way,
//   but not run. What a fragment uses without defining (a `view`, a `scenario`)
//   comes from the page's preludes: HTML comments, which GitHub doesn't show,
//
//     <!-- ts-prelude
//     import type { FlowView } from 'openflow3d/three';
//     declare const view: FlowView;
//     -->
//
//   A prelude applies to every block below it on the page; later preludes add
//   to earlier ones, and a later `declare … name` replaces an earlier one. What
//   a block imports or declares itself is left out of the prelude. A block that
//   is partial on purpose is marked ```ts no-check.
// - Every other code block (```js…, ```ts no-check): each name it imports from
//   openflow3d must be a real export of that entry point.
//
//   node scripts/check-doc-snippets.mjs            all pages
//   node scripts/check-doc-snippets.mjs tutorial   pages whose name contains "tutorial"
//   node scripts/check-doc-snippets.mjs course/    the course's lessons
//   DOCS_VERBOSE=1 node scripts/check-doc-snippets.mjs course/   also print what each page logs
//   DOCS_NO_RUN=1 node scripts/check-doc-snippets.mjs   type checks only
// Blocks run with the repository as the working directory, so they may read its files.
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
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
  for (const m of text.matchAll(/^```(ts|tsx|typescript|js|jsx|mjs|javascript)(?: no-check)?\s*\n([\s\S]*?)^```\s*$/gm)) {
    const imports = [...m[2].matchAll(/^import\s[^;]*?from\s+'openflow3d[^']*';/gm)].map((x) => x[0]);
    if (imports.length) importBlocks.push({ file: f, imports });
  }
}
// Fragments: every other ```ts / ```tsx block, with the preludes above it.
const fragments = [];
// `declare const a: A, b: B;` becomes one line per name.
const expandDeclares = (text) =>
  text.replace(/^declare\s+(const|let|var)\s+(.*);[ \t]*$/gm, (line, kind, list) => {
    const parts = [];
    let depth = 0;
    let from = 0;
    for (let i = 0; i < list.length; i++) {
      const c = list[i];
      if ('<([{'.includes(c)) depth++;
      else if ('>)]}'.includes(c) && list[i - 1] !== '=') depth--;
      else if (c === ',' && depth === 0) (parts.push(list.slice(from, i)), (from = i + 1));
    }
    parts.push(list.slice(from));
    return parts.map((x) => `declare ${kind} ${x.trim()};`).join('\n');
  });
for (const f of docFiles) {
  if (filter && !f.includes(filter)) continue;
  const text = readFileSync(join(root, 'docs', f), 'utf8');
  const preludes = [];
  for (const m of text.matchAll(/^<!-- ts-prelude[ \t]*\n([\s\S]*?)^--!?>[ \t]*$|^```([^\n]*)\n([\s\S]*?)^```[ \t]*$/gm)) {
    if (m[1] !== undefined) {
      // A later `declare … name` replaces an earlier one.
      const prelude = expandDeclares(m[1]);
      const decl = /^declare\s+(?:const|let|var|function|class|type|interface)\s+([\w$]+)/gm;
      const redeclared = new Set([...prelude.matchAll(decl)].map((d) => d[1]));
      for (const [k, p] of preludes.entries()) preludes[k] = p.replace(new RegExp(decl.source + '.*$', 'gm'), (line, name) => (redeclared.has(name) ? '' : line));
      preludes.push(prelude);
      continue;
    }
    const [lang, ...flags] = m[2].trim().split(/\s+/);
    if (!['ts', 'tsx', 'typescript'].includes(lang) || flags.includes('run') || flags.includes('no-check')) continue;
    const line = text.slice(0, m.index).split('\n').length + 1; // first line of the code
    fragments.push({ file: f, line, tsx: lang === 'tsx', prelude: preludes.join('\n'), code: m[3] });
  }
}
if (!pages.length && !importBlocks.length && !fragments.length) {
  console.log('check-doc-snippets: no ```ts run blocks found');
  process.exit(0);
}

// Imports first (hoisted from any block), then the rest in order.
const split = (code) => {
  const imports = [];
  const body = code.replace(/^import [\s\S]*?from '[^']+';\s*$/gm, (m) => (imports.push(m), ''));
  return { imports, body };
};

// Inside the repository, so that the blocks' imports of installed packages resolve.
mkdirSync(join(root, 'node_modules/.cache'), { recursive: true });
const dir = mkdtempSync(join(root, 'node_modules/.cache/of3d-snippets-'));
let failed = 0;
try {
  // 1. Type-check every page as a strict module against src/.
  // Every entry point in package.json's exports, mapped to its source.
  const exportsMap = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).exports;
  const allPaths = {};
  for (const k of Object.keys(exportsMap)) {
    if (k.endsWith('.json') || k.includes('*')) continue;
    const sub = k === '.' ? 'core' : k.slice(2);
    const hit = [`src/${sub}/index.ts`, `src/${sub}.ts`, `src/${sub}/index.tsx`, `src/${sub}.tsx`].map((c) => join(root, c)).find((c) => existsSync(c));
    if (hit) allPaths[k === '.' ? 'openflow3d' : `openflow3d/${sub}`] = [hit];
  }
  const paths = allPaths;
  // Names a block imports or declares itself are dropped from the prelude
  // (from its imports, and its `declare …` lines).
  const names = (list) => list.replace(/[{}[\]]/g, ',').split(',').map((x) => x.trim().replace(/^(type|\.\.\.)\s*/, '').split(/\s+as\s+|\s*:\s*/).pop().split(/\s*=/)[0]).filter(Boolean);
  const bound = (code) => new Set([
    ...[...code.matchAll(/^import\s+(?:type\s+)?([\s\S]*?)\s+from\s+'[^']+';/gm)].flatMap((m) => names(m[1].replace(/^\*\s+as\s+/, ''))),
    ...[...code.matchAll(/^(?:export\s+)?(?:const|let|var)\s+(\{[^}]*\}|\[[^\]]*\]|[\w$]+)/gm)].flatMap((m) => names(m[1])),
    ...[...code.matchAll(/^(?:export\s+)?(?:async\s+)?(?:function\*?|class|interface|type|enum)\s+([\w$]+)/gm)].map((m) => m[1]),
  ]);
  const preludeFor = (prelude, code) => {
    const own = bound(code);
    return prelude.replace(/^declare\s+(?:const|let|var|function|class|type|interface)\s+([\w$]+).*$/gm, (line, name) => (own.has(name) ? '' : line)).replace(/^import\s+(type\s+)?\{([\s\S]*?)\}\s+from\s+('[^']+');/gm, (_, t, names, from) => {
      const keep = names.split(',').map((x) => x.trim()).filter((x) => x && !own.has(x.replace(/^type\s+/, '').split(/\s+as\s+/).pop()));
      return keep.length ? `import ${t ?? ''}{ ${keep.join(', ')} } from ${from};` : '';
    });
  };
  const fragFiles = fragments.map((fr, i) => {
    const head = preludeFor(fr.prelude, fr.code);
    fr.offset = head.split('\n').length; // lines before the block's first line
    const file = join(dir, `frag${i}.${fr.tsx ? 'tsx' : 'ts'}`);
    writeFileSync(file, `${head}\n${fr.code}\nexport {};\n`);
    return file;
  });
  // Optional packages a page shows but the repository doesn't install are typed as `any`.
  const missing = new Set();
  for (const fr of fragments) {
    for (const [, spec] of fr.code.matchAll(/^import\s[\s\S]*?from\s+'([^'.][^']*)';/gm)) {
      if (spec.startsWith('openflow3d') || spec.startsWith('node:')) continue;
      const pkg = spec.startsWith('@') ? spec.split('/').slice(0, 2).join('/') : spec.split('/')[0];
      if (!existsSync(join(root, 'node_modules', pkg)) && !existsSync(join(root, 'node_modules/@types', pkg))) missing.add(spec);
    }
  }
  const ambient = join(dir, 'ambient.d.ts');
  writeFileSync(ambient, [...missing].map((m) => `declare module '${m}';`).join('\n'));
  fragFiles.push(ambient);
  const tsFiles = pages.map((p, i) => {
    const { imports, body } = split(p.code);
    const file = join(dir, `page${i}.ts`);
    writeFileSync(file, `${imports.join('\n')}\n${body}\nexport {};\n`);
    return file;
  });
  writeFileSync(
    join(dir, 'tsconfig.json'),
    JSON.stringify({
      compilerOptions: { target: 'ES2022', module: 'ESNext', moduleResolution: 'Bundler', lib: ['ES2022', 'DOM', 'DOM.Iterable'], jsx: 'react-jsx', strict: true, noUncheckedIndexedAccess: true, skipLibCheck: true, noEmit: true, verbatimModuleSyntax: true, paths, types: ['node'] },
      files: [...tsFiles, ...fragFiles],
    }),
  );
  const tsc = spawnSync(process.execPath, [join(root, 'node_modules/typescript/bin/tsc'), '-p', join(dir, 'tsconfig.json')], { encoding: 'utf8' });
  if (tsc.status !== 0) {
    failed++;
    const out = tsc.stdout
      .replace(/\S*page(\d+)\.ts/g, (_, i) => `docs/${pages[Number(i)].file} (joined ts run blocks)`)
      .replace(/\S*frag(\d+)\.tsx?\((\d+),(\d+)\)/g, (_, i, l, c) => {
        const fr = fragments[Number(i)];
        const at = Number(l) - fr.offset;
        return at >= 1 ? `docs/${fr.file}:${fr.line + at - 1}:${c} (code block)` : `docs/${fr.file} (a ts-prelude)`;
      });
    // A prelude's error shows once, not once per block below it.
    const entries = out.trimEnd().split(/\n(?=\S)/);
    console.error(`✗ type check\n${entries.filter((e, i) => entries.indexOf(e) === i).join('\n')}\n${tsc.stderr ?? ''}${tsc.error?.message ?? ''}`);
  } else console.log(`✓ type check: ${pages.length} pages of ts run blocks, ${fragments.length} other ts blocks`);

  // 1b. The imports of every other block name real exports.
  if (importBlocks.length) {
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
  for (const [i, p] of (process.env.DOCS_NO_RUN ? [] : pages).entries()) {
    const { imports, body } = split(p.code);
    // An entry point whose built file is not dist/<sub>/index.js (openflow3d/rig/three is dist/rig/three.js) is found through package.json's exports.
    const built = (sub) => {
      const own = sub && sub.includes('/') ? exportsMap[`./${sub}`]?.import : undefined;
      return typeof own === 'string' && existsSync(join(root, own)) ? own : `dist/${sub ?? 'core'}/index.js`;
    };
    const src = `${imports.join('\n')}\n${body}`.replace(/from 'openflow3d(\/(live\/node|usd\/import|rig\/three|kinematics\/three|[\w-]+))?'/g, (_, __, sub) => `from '${pathToFileURL(join(root, built(sub))).href}'`);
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
