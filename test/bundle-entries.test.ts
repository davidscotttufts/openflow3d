// Vite (Rolldown, before that Rollup) drops a module that package.json "sideEffects" does not list, with the bare
// imports in it (vite comes with vitest). A bundled page must still have the modules that register on import: an entry that can check, build or record a
// scenario without them refuses front lanes, shuttle bands, deep racks and liftGroups that the same code runs in Node.
// Each such entry imports src/core/aisle-stages.ts (or src/scenario/index.ts) and is listed in "sideEffects".
import { expect, it } from 'vitest';
import { distFresh } from './helpers/dist.js';

const mod = (m: string) => import(m) as Promise<any>;
const { readFileSync } = await mod('node:fs');
const { fileURLToPath } = await mod('node:url');
const root: string = fileURLToPath(new URL('../', import.meta.url));
const pkg = JSON.parse(readFileSync(`${root}package.json`, 'utf8')) as { exports: Record<string, string | { import?: string }> };

const REGISTER = ['storage-front', 'storage-bands', 'storage-deep'].map((n) => `core/equipment/${n}.js`).concat('core/lift-groups.js');
const fileOf = (name: string) => `${root}${(pkg.exports[name] as { import: string }).import.slice(2)}`;
const scenarios = ['storage-aisle-lanes', 'lift-groups'].map((n) => [n, JSON.parse(readFileSync(`${root}docs/cookbook/${n}.json`, 'utf8'))] as const);
const ok = { maxDuration: 100, maxRunMs: 20_000 };

/**
 * Every entry that can check, build or record a scenario, one name it exports, and (where it runs without a DOM,
 * React, three.js or a worker) a call of it that checks, builds or records `s`. A null name: a worker script with
 * no exports, imported bare.
 */
const ENTRIES: Array<[entry: string, name: string | null, run?: (e: any, s: any) => unknown]> = [
  ['.', 'validateScenario', (e, s) => expect(e.validateScenario(s)).toEqual([])],
  ['./worker', 'handleRun', (e, s) => expect(e.handleRun({ of3dRun: 1, id: 1, scenario: s, duration: 10 })).toMatchObject({ ok: true })],
  ['./ai', 'proveScenario', (e, s) => expect(e.proveScenario(s, { seeds: [1, 2], duration: 10 }).verdict).not.toBe('fail')],
  ['./data', 'startFromState', (e, s) => expect(e.startFromState(s, {}).sim).toBeDefined()],
  ['./energy', 'energyOfScenario', (e, s) => expect(e.energyOfScenario(s, { duration: 10 }).duration).toBe(10)],
  ['./operations', 'validateOperations', (e, s) => expect(e.validateOperations({ operations: 1 }, s)).toEqual([])],
  ['./operations/react', 'DoorBoard'],
  ['./operations/worker', null],
  ['./editor', 'LayoutModel'],
  ['./editor/three', 'mountLayoutEditor'],
  ['./editor/react', 'LayoutEditor'],
  ['./cameras', 'validateCameras', (e, s) => expect(e.validateCameras({ cameras: 1, list: [] }, s)).toEqual([])],
  ['./ifc', 'importIfc'],
  ['./cosim', 'CoSimulation'],
  ['./usd', 'estimateAnimatedUSD', (e, s) => expect(e.estimateAnimatedUSD(s, { end: 5 }).frames).toBeGreaterThan(0)],
  ['./usd/import', 'importUsd'],
  ['./interop', 'fromAas'],
  ['./project', 'checkProject', async (e, s) => expect(await e.checkProject({ project: 1, scenario: 's.json' }, () => s)).toEqual([])],
  ['./twin', 'validateTwinArtifact', (e, s) => expect(e.validateTwinArtifact({ scenario: s })).toEqual([])],
  ['./assistant', 'runSimulationTool', (e, s) => expect(e.runSimulationTool('validate_scenario', { scenario: s }, ok)).toEqual({ valid: true })],
  ['./assistant/react', 'AssistantPanel'],
  ['./bundle', 'createBundle', async (e, s) => {
    const sign = await e.generateSigningKeys();
    expect((await e.createBundle([{ name: 's.json', kind: 'scenario', content: s }], { sign, created: '2026-01-01T00:00:00Z' })).bundle).toBeDefined();
  }],
  ['./network', 'capacityCurve'],
  ['./network/worker', null],
  ['./network/worker-extra', null],
  ['./compose', 'composeScenario'],
  // A brick holds nodes only (no liftGroups): its fragment is checked as a scenario's nodes are.
  ['./library', 'validateBrick', (e, s) => expect(e.validateBrick({ id: 'b', version: '1.0.0', title: 'B', category: 'conveyor', params: { type: 'object', properties: {} }, ports: [], models: [], fragment: { compose: 1, kind: 'fragment', name: 'B', nodes: s.nodes, ports: {} } })).toEqual([])],
  ['./cinema', 'recordTargets', (e, s) => expect(typeof e.recordTargets(s, [], { until: 10 })).toBe('function')],
  ['./plan', 'recordPlan', (e, s) => expect(e.recordPlan(s, { from: 0, to: 10, sampleEvery: 1 }).times).toHaveLength(11)],
];
const entries = ENTRIES.map(([name]) => [name, fileOf(name)] as const);

/** The code Vite makes of `code`, and the files of dist/ in it. */
async function bundle(code: string): Promise<{ code: string; files: string[] }> {
  const { build } = await mod('vite');
  const out = await build({
    root, configFile: false, logLevel: 'silent',
    plugins: [{ name: 'entry', resolveId: (id: string) => (id === 'virtual:entry' ? '\0entry' : undefined), load: (id: string) => (id === '\0entry' ? code : undefined) }],
    build: { write: false, minify: false, rollupOptions: { input: 'virtual:entry', preserveEntrySignatures: 'strict', external: (id: string) => !/^[./\0]|^virtual:/.test(id), output: { codeSplitting: false } } },
  });
  const chunks = [out].flat()[0].output.filter((o: any) => o.type === 'chunk') as Array<{ code: string; modules: Record<string, { renderedLength: number }> }>;
  return { code: chunks.map((c) => c.code).join('\n'), files: chunks.flatMap((c) => Object.entries(c.modules).filter(([, m]) => m.renderedLength > 0).map(([id]) => id.replace(`${root}dist/`, ''))) };
}

it.skipIf(!distFresh()).each(entries)('%s: bundled by Vite, it has the modules that register on import', async (_name, file) => {
  const { files } = await bundle(`import * as entry from ${JSON.stringify(file)}; globalThis.kept = entry;`);
  expect(REGISTER.filter((m) => !files.includes(m))).toEqual([]);
}, 60_000);

// One name (or a bare import): a bundler goes past an index that only re-exports unless "sideEffects" lists it, and with
// it the index's imports that register.
it.skipIf(!distFresh()).each(ENTRIES)('%s: one name bundled by Vite (%s) keeps the modules and runs both scenarios', async (entry, name, run) => {
  const file = JSON.stringify(fileOf(entry));
  const code = name === null ? `import ${file};` : `export { ${name}${entry === './bundle' ? ', generateSigningKeys' : ''} } from ${file};`;
  const out = await bundle(code);
  expect(REGISTER.filter((m) => !out.files.includes(m))).toEqual([]);
  if (!run) return;
  const { Buffer } = await mod('node:buffer');
  // A data: URL resolves no package names: the ones left outside the bundle (three) as the test would.
  const code2 = out.code.replace(/^((?:import|export)\b[^;"]*)"([^./\0"][^"]*)"/gm, (_m, head: string, spec: string) => `${head}"${import.meta.resolve(spec)}"`);
  const e = await mod(`data:text/javascript;base64,${Buffer.from(code2).toString('base64')}`);
  for (const [, s] of scenarios) await run(e, s);
}, 60_000);

// esbuild reads "sideEffects" too: one name from each entry keeps the modules.
it.skipIf(!distFresh())('one name from each entry, bundled by esbuild, keeps the modules', async () => {
  const { build } = await mod('esbuild');
  const missing: string[] = [];
  for (const [entry, name] of ENTRIES) {
    const file = JSON.stringify(fileOf(entry));
    const out = await build({
      stdin: { contents: name === null ? `import ${file};` : `export { ${name} } from ${file};`, resolveDir: root, loader: 'js' },
      bundle: true, write: false, format: 'esm', platform: 'neutral', treeShaking: true, metafile: true, logLevel: 'silent',
      packages: 'external',
    });
    const kept = Object.values(out.metafile.outputs as Record<string, { inputs: Record<string, { bytesInOutput: number }> }>)
      .flatMap((o) => Object.entries(o.inputs).filter(([, i]) => i.bytesInOutput > 0).map(([f]) => f.replace(/^dist\//, '')));
    for (const m of REGISTER) if (!kept.includes(m)) missing.push(`${entry}: ${m}`);
  }
  expect(missing).toEqual([]);
}, 120_000);

it.skipIf(!distFresh())('one name from an entry, bundled by Vite, reads an aisle with front lanes', async () => {
  const scenario = JSON.parse(readFileSync(`${root}docs/cookbook/storage-aisle-lanes.json`, 'utf8'));
  const { Buffer } = await mod('node:buffer');
  const load = async (code: string) => mod(`data:text/javascript;base64,${Buffer.from((await bundle(code)).code).toString('base64')}`);
  const { validateScenario } = await load(`export { validateScenario } from ${JSON.stringify(fileOf('.'))};`);
  expect(validateScenario(scenario)).toEqual([]);
  const { composeScenario } = await load(`export { composeScenario } from ${JSON.stringify(fileOf('./compose'))};`);
  const site = { compose: 1, kind: 'site', name: 'One aisle', fragments: { lanes: { compose: 1, kind: 'fragment', name: 'Lanes', nodes: scenario.nodes, ports: {} } }, use: [{ id: 'a', fragment: 'lanes' }] };
  expect(composeScenario(site).nodes).toHaveLength(scenario.nodes.length);
}, 60_000);
