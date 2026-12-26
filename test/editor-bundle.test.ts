// openflow3d-editor.js, the layout editor for pages without a bundler: it sits
// on openflow3d.js's global (no second copy of the library or three.js), and
// openflow3d.js itself holds none of the editor.
import { describe, expect, it } from 'vitest';
import { emptyLayout } from '../src/editor/index.js';
import { distFresh } from './helpers/dist.js';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const mod = (m: string) => import(m) as Promise<any>;
const { readFileSync } = await mod('node:fs');
const vm = await mod('node:vm');
const { JSDOM } = await mod('jsdom');
const tools = await mod('../scripts/standalone-tools.mjs');
const budgets = await mod('../scripts/standalone-budgets.mjs');
const root = new URL('..', import.meta.url).pathname;

/** A jsdom window with the given dist/standalone scripts run in it, in order. */
function page(...scripts: string[]) {
  const dom = new JSDOM('<!doctype html><body><div id="ed" style="width:800px;height:600px"></div></body>', { runScripts: 'outside-only', pretendToBeVisual: true, url: 'http://localhost/' });
  for (const s of scripts) new vm.Script(readFileSync(`${root}dist/standalone/${s}`, 'utf8'), { filename: s }).runInContext(dom.getInternalVMContext());
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return dom.window as any;
}

describe('what openflow3d-editor.js takes from the OpenFlow3D global', () => {
  it('only library names the global provides (pinned, so a change shows here)', async () => {
    const { build } = await mod('esbuild');
    const r = await build({ entryPoints: [`${root}src/standalone/editor.ts`], bundle: true, format: 'iife', write: false, metafile: true, logLevel: 'silent', plugins: [tools.shareGlobalPlugin(root, tools.EDITOR_SHARE)], absWorkingDir: root });
    const need = tools.neededFromGlobal(r.metafile, root);
    expect(need).toEqual(['BAND_SHAPES', 'DEG', 'FlowView', 'Path', 'SCENARIO_LIMITS', 'ScenarioError', 'Simulation', '_three.WebGLRenderer', 'buildScenario', 'clock', 'nodeKind', 'validateScenario']);
    const provided = await tools.globalNames(build, root, [tools.toolsOutPlugin]);
    expect(tools.missingFromGlobal(r.metafile, root, provided)).toEqual([]);
    // Its own code and the schema are bundled; nothing else of the library is.
    const own = Object.keys(r.metafile.inputs).filter((f) => f.startsWith('src/'));
    expect(own.every((f) => f.startsWith('src/editor/') || f === 'src/scenario/schema.ts' || f === 'src/standalone/editor.ts'), own.join(', ')).toBe(true);
  }, 120_000);
});

describe.skipIf(!distFresh())('openflow3d.js and openflow3d-editor.js', () => {
  it('openflow3d.js holds none of the editor', () => {
    const text = readFileSync(`${root}dist/standalone/openflow3d.js`, 'utf8');
    expect(text).not.toMatch(/of3d-ed-|mountLayoutEditor|LayoutModel/);
    const { BUDGETS } = budgets;
    for (const f of Object.keys(BUDGETS).filter((x) => x !== 'openflow3d-editor.js')) expect(readFileSync(`${root}dist/standalone/${f}`, 'utf8'), f).not.toMatch(/mountLayoutEditor/);
  });

  it('alone, it says to load openflow3d.js first', () => {
    expect(() => page('openflow3d-editor.js')).toThrow('openflow3d-editor.js needs openflow3d.js: load <script src="openflow3d.js"> first');
  });

  it('after openflow3d.js: the model round-trips, and the editor mounts and edits', () => {
    const w = page('openflow3d.js', 'openflow3d-editor.js');
    const E = w.OpenFlow3DEditor;
    expect(typeof E.mountLayoutEditor).toBe('function');
    const spec = JSON.parse(readFileSync(`${root}examples/scenarios/goods-to-person.json`, 'utf8'));
    const m = new E.LayoutModel(spec);
    expect(JSON.stringify(m.exportScenario())).toBe(JSON.stringify(spec));
    expect(m.issues({ build: true }).filter((i: { severity: string }) => i.severity === 'error')).toEqual([]);
    const ed = E.mountLayoutEditor(w.document.getElementById('ed'), { scenario: emptyLayout(), preview: false, settle: 0 });
    w.document.querySelector('[data-kind=station]').click();
    expect(ed.model.node('station-1')).toBeDefined();
    expect(w.document.querySelectorAll('[data-id]').length).toBe(4);
    ed.dispose();
    expect(w.document.getElementById('ed').children.length).toBe(0);
  }, 60_000);
});
