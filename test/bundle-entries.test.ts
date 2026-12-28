// Vite (Rolldown, before that Rollup) drops a module that package.json "sideEffects" does not list, with the bare
// imports in it (vite comes with vitest). A bundled page must still have the modules that register on import: an entry that can check or build a
// scenario without them refuses front lanes, shuttle bands, deep racks and liftGroups that the same code runs in Node.
import { expect, it } from 'vitest';
import { distFresh } from './helpers/dist.js';

const mod = (m: string) => import(m) as Promise<any>;
const { readFileSync } = await mod('node:fs');
const { fileURLToPath } = await mod('node:url');
const root: string = fileURLToPath(new URL('../', import.meta.url));
const pkg = JSON.parse(readFileSync(`${root}package.json`, 'utf8')) as { exports: Record<string, string | { import?: string }> };

const REGISTER = ['storage-front', 'storage-bands', 'storage-deep'].map((n) => `core/equipment/${n}.js`).concat('core/lift-groups.js');
/** The entries that promise it. Others that check scenarios have it when the page also imports from 'openflow3d'. */
const entries = ['.', './editor', './compose', './library'].map((name) => [name, `${root}${(pkg.exports[name] as { import: string }).import.slice(2)}`] as const);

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

it.skipIf(!distFresh())('one name from an entry, bundled by Vite, reads an aisle with front lanes', async () => {
  const scenario = JSON.parse(readFileSync(`${root}docs/cookbook/storage-aisle-lanes.json`, 'utf8'));
  const { Buffer } = await mod('node:buffer');
  const load = async (code: string) => mod(`data:text/javascript;base64,${Buffer.from((await bundle(code)).code).toString('base64')}`);
  const { validateScenario } = await load(`export { validateScenario } from ${JSON.stringify(entries[0]![1])};`);
  expect(validateScenario(scenario)).toEqual([]);
  const { composeScenario } = await load(`export { composeScenario } from ${JSON.stringify(entries[2]![1])};`);
  const site = { compose: 1, kind: 'site', name: 'One aisle', fragments: { lanes: { compose: 1, kind: 'fragment', name: 'Lanes', nodes: scenario.nodes, ports: {} } }, use: [{ id: 'a', fragment: 'lanes' }] };
  expect(composeScenario(site).nodes).toHaveLength(scenario.nodes.length);
}, 60_000);
