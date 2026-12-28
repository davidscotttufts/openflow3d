// The authoring tools in the no-bundler scripts: openflow3d.js stubs them
// (they are for the CLI, the MCP server or a build step, not a page) and
// openflow3d-tools.js brings the real ones, sharing openflow3d.js's library
// instead of bundling a second copy. Used by scripts/build-standalone.mjs and
// test/standalone-tools.test.ts.
import { readFileSync } from 'node:fs';
import { join, relative, sep } from 'node:path';

/** Each stubbed module (under src/) and the names it exports. */
export const TOOLS_OUT = {
  'scenario/schema.ts': ['scenarioJsonSchema'],
  'scenario/layout.ts': ['layoutToScenario', 'dxfToLayout', 'dxfLayers', 'parseDxf'],
  'scenario/graph.ts': ['conveyorGraph', 'graphToScenario'],
  'scenario/static-checks.ts': ['staticChecks'],
  'scenario/kpicheck.ts': ['validateKpis'],
  'three/usd.ts': ['exportUSDZ', 'flattenForExport'],
  'assets/inspect.ts': ['inspectGltf', 'formatReport'],
  'assets/glb.ts': ['writeGlb', 'boxMesh'],
  'core/state-recorder.ts': ['recordStates', 'summarizeStates', 'statesCSV', 'stateSummaryCSV'],
};

/** The only modules that may import a stubbed one: the index files that re-export them. */
export const ALLOWED_IMPORTERS = ['src/scenario/index.ts', 'src/three/index.ts', 'src/assets/index.ts', 'src/core/index.ts'];

/** Where openflow3d-tools.js puts the real tools; the stubs look there first. */
export const REGISTRY = 'OpenFlow3DTools';

const message = (n) => `${n} needs openflow3d-tools.js: add <script src="openflow3d-tools.js"> after openflow3d.js, or use the npm package or the openflow3d CLI`;

/** The stub module for one stubbed file: each name calls the real tool once openflow3d-tools.js has loaded, else throws. */
export function stubSource(names) {
  const lines = [`const tools = () => globalThis[${JSON.stringify(REGISTRY)}];`];
  for (const n of names) {
    const err = `new Error(${JSON.stringify(message(n))})`;
    if (n === 'scenarioJsonSchema')
      // An object: every use reads through to the real schema, or throws.
      lines.push(
        `const real = () => { const t = tools(); if (!t) throw ${err}; return t.${n}; };`,
        `export const ${n} = new Proxy({}, { get: (_, k) => real()[k], has: (_, k) => k in real(), ownKeys: () => Reflect.ownKeys(real()), getOwnPropertyDescriptor: (_, k) => Reflect.getOwnPropertyDescriptor(real(), k) });`,
      );
    else lines.push(`export function ${n}(...args) { const t = tools(); if (!t) throw ${err}; return t.${n}(...args); }`);
  }
  return lines.join('\n');
}

const toPosix = (p) => p.split(sep).join('/');
const fileRe = (path) => new RegExp(`[\\\\/]src[\\\\/]${path.replace('/', '[\\\\/]').replace('.', '\\.')}$`);

/** esbuild plugin for openflow3d.js: the stubbed modules become stubs. */
export const toolsOutPlugin = {
  name: 'tools-out',
  setup(b) {
    for (const [path, names] of Object.entries(TOOLS_OUT)) b.onLoad({ filter: fileRe(path) }, () => ({ contents: stubSource(names), loader: 'js' }));
  },
};

/**
 * Problems in an openflow3d.js metafile: a module other than the re-exporting
 * index files imports a stubbed one. Such a module would get the stub, not the
 * tool, inside the page script, so a page feature would throw at run time.
 */
export function checkToolImports(metafile, root) {
  const stubbed = new Set(Object.keys(TOOLS_OUT).map((p) => `src/${p}`));
  const problems = [];
  for (const [input, info] of Object.entries(metafile.inputs)) {
    const from = toPosix(relative(root, join(root, input)));
    if (ALLOWED_IMPORTERS.includes(from)) continue;
    for (const imp of info.imports ?? []) {
      const to = toPosix(relative(root, join(root, imp.path)));
      if (stubbed.has(to))
        problems.push(
          `${from} imports ${to}, which openflow3d.js replaces with a stub (it is an authoring tool, shipped in openflow3d-tools.js). ` +
            'Code in the page script must not use it: move the call out of the page code, or take the module off TOOLS_OUT in scripts/standalone-tools.mjs (and budget for its size).',
        );
    }
  }
  return problems;
}

/**
 * esbuild plugin for openflow3d-tools.js: every library module the tools
 * import (anything under src/ that is not itself a tool) and three.js come
 * from the OpenFlow3D global, so the tools script holds only the tools.
 */
/** Small internal helpers the tools bundle a copy of, as the global does not export them. */
export const INLINE = new Set(['core/keys.ts', 'assets/accessor-check.ts']);

export function shareGlobalPlugin(root, opts = {}) {
  // Defaults: the tools script. Another script that sits on the global (the
  // layout editor) names its own entry, the files it bundles itself (paths
  // under src/, or a test on them) and its own name for the error message.
  const entry = join(root, opts.entry ?? 'src/standalone/tools.ts');
  const script = opts.script ?? 'openflow3d-tools.js';
  const tools = new Set(Object.keys(TOOLS_OUT).map((p) => join(root, 'src', p)));
  const own = opts.own ?? ((rel) => tools.has(join(root, 'src', rel)) || INLINE.has(rel));
  return {
    name: 'share-global',
    setup(b) {
      b.onResolve({ filter: /^three$/ }, () => ({ path: 'three', namespace: 'of3d-global' }));
      b.onResolve({ filter: /^\.\.?\// }, (a) => {
        if (a.namespace !== 'file' || !a.importer.startsWith(join(root, 'src'))) return undefined;
        const ts = join(a.resolveDir, a.path.replace(/\.js$/, '.ts'));
        const rel = toPosix(relative(join(root, 'src'), ts));
        if (ts === entry || own(rel)) return { path: ts };
        // The aisle modules and lift groups register on import, and openflow3d.js has already run them: nothing to share.
        if (rel === 'core/aisle-stages.ts') return { path: rel, namespace: 'of3d-registered' };
        // A .tsx file (a React component) is never shared: the global has no React.
        return { path: rel, namespace: 'of3d-global' };
      });
      // core/dist's `mean` is exported by the global as `distMean`.
      // Each shared module checks the global first: these run before the entry's own code.
      const first = `if (!globalThis.OpenFlow3D) throw new Error('${script} needs openflow3d.js: load <script src="openflow3d.js"> first');\n`;
      b.onLoad({ filter: /.*/, namespace: 'of3d-registered' }, () => ({ contents: '', loader: 'js' }));
      b.onLoad({ filter: /.*/, namespace: 'of3d-global' }, (a) => ({
        contents:
          first +
          (a.path === 'three'
            ? 'module.exports = globalThis.OpenFlow3D._three;'
            : a.path === 'core/dist.ts'
              ? 'module.exports = { ...globalThis.OpenFlow3D, mean: globalThis.OpenFlow3D.distMean };'
              : 'module.exports = globalThis.OpenFlow3D;'),
        loader: 'js',
      }));
    },
  };
}

/** The layout editor's script (openflow3d-editor.js): its own files and the scenario schema (a stub in openflow3d.js); the rest from the global. */
/** openflow3d-equipment-extra.js: its own files (openflow3d/equipment-extra); the core, registries and three.js from the global. */
export const EXTRA_SHARE = { entry: 'src/standalone/equipment-extra.ts', script: 'openflow3d-equipment-extra.js', own: (rel) => rel.startsWith('equipment-extra/') || rel === 'standalone/equipment-extra.ts' || rel === 'core/equipment/check.ts' || INLINE.has(rel) };

export const EDITOR_SHARE = { entry: 'src/standalone/editor.ts', script: 'openflow3d-editor.js', own: (rel) => rel.startsWith('editor/') || rel === 'scenario/schema.ts' || INLINE.has(rel) };

/**
 * The names the tools script takes from the global, from an
 * openflow3d-tools.js metafile: each bundled file's value imports from a
 * shared module, as "name" (from OpenFlow3D) or "_three.name".
 */
export function neededFromGlobal(metafile, root) {
  const need = new Set();
  for (const [input, info] of Object.entries(metafile.inputs)) {
    const shared = (info.imports ?? []).filter((i) => i.path.startsWith('of3d-global:'));
    if (!shared.length) continue;
    const file = join(root, input);
    const src = readFileSync(file, 'utf8');
    for (const m of src.matchAll(/^import\s*\{([^}]*)\}\s*from\s*['"]([^'"]+)['"]/gm)) {
      const spec = m[2];
      const target = spec === 'three' ? 'three' : spec.startsWith('.') ? toPosix(relative(join(root, 'src'), join(file, '..', spec.replace(/\.js$/, '.ts')))) : null;
      if (!target || !shared.some((i) => i.path === `of3d-global:${target}`)) continue;
      for (const part of m[1].split(',')) {
        const name = part.trim().split(/\s+as\s+/)[0];
        if (!name || name.startsWith('type ')) continue;
        need.add(target === 'three' ? `_three.${name}` : target === 'core/dist.ts' && name === 'mean' ? 'distMean' : name);
      }
    }
  }
  return [...need].sort();
}

/**
 * The names openflow3d.js's global provides: its entry's exports, plus
 * "_three.<name>" for each three.js class in `_three`. `plugins` are the
 * openflow3d.js build's plugins. (An IIFE's metafile lists no exports, so this
 * bundles the same entry as ESM, unwritten.)
 */
export async function globalNames(build, root, plugins) {
  const entry = join(root, 'src/standalone/global.ts');
  const esm = await build({ entryPoints: [entry], bundle: true, format: 'esm', write: false, metafile: true, outfile: 'names.js', logLevel: 'error', plugins, absWorkingDir: root });
  const names = new Set(Object.values(esm.metafile.outputs)[0].exports);
  const shared = readFileSync(entry, 'utf8').match(/export const _three(?:\s*:\s*\w+)?\s*=\s*\{([^}]*)\}/)?.[1];
  if (shared === undefined) throw new Error('src/standalone/global.ts: no `export const _three = { ... }` found');
  for (const k of shared.split(',')) if (k.trim()) names.add(`_three.${k.trim()}`);
  return names;
}

/** Names the tools script (from its metafile) takes from the global but the global doesn't provide. */
export const missingFromGlobal = (toolsMetafile, root, provided) => neededFromGlobal(toolsMetafile, root).filter((n) => !provided.has(n));
