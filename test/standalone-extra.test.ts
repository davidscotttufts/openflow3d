// openflow3d-equipment-extra.js: loaded after openflow3d.js, it adds stacker
// cranes, cube-grid storage and tugger trains to the global's library, with
// the same results as the npm package.
import { describe, expect, it } from 'vitest';
import '../src/equipment-extra/index.js';
import { runScenario } from '../src/scenario/build.js';
import { distFresh } from './helpers/dist.js';
import { breathe } from './helpers/yielding.js';

const mod = (m: string) => import(m) as Promise<any>;
const { readFileSync } = await mod('node:fs');
const vm = await mod('node:vm');
const { JSDOM } = await mod('jsdom');
const root = new URL('..', import.meta.url).pathname;
const spec = JSON.parse(readFileSync(new URL('./fixtures/stacker-crew.json', import.meta.url), 'utf8'));

function page(...scripts: string[]) {
  const dom = new JSDOM('<!doctype html><body></body>', { runScripts: 'outside-only', pretendToBeVisual: true, url: 'http://localhost/' });
  for (const s of scripts) new vm.Script(readFileSync(`${root}dist/standalone/${s}`, 'utf8'), { filename: s }).runInContext(dom.getInternalVMContext());
  return dom.window as any;
}

describe.skipIf(!distFresh())('openflow3d-equipment-extra.js', () => {
  it('openflow3d.js alone refuses the nodes and names the script to add', () => {
    const w = page('openflow3d.js');
    expect(() => w.OpenFlow3D.runScenario(spec, { duration: 60 })).toThrow(/"stacker" is in openflow3d\/equipment-extra: .*load openflow3d-equipment-extra\.js after openflow3d\.js/);
  }, 60_000);

  it('after openflow3d.js: builds and runs them with the same results as the npm package, and draws them', async () => {
    await breathe();
    const w = page('openflow3d.js', 'openflow3d-equipment-extra.js');
    const O = w.OpenFlow3D;
    const X = w.OpenFlow3DExtra;
    expect([...X.EXTRA_TYPES]).toEqual(['stacker', 'cubegrid', 'tugger']);
    const there = O.runScenario(spec, { duration: 1800 });
    const here = runScenario(spec, { duration: 1800 });
    await breathe();
    const counts = (r: any) => Object.fromEntries(r.built.kpis.map((k: any) => [k.name, k.value(r.sim)]));
    expect(counts(there)).toEqual(counts(here));
    expect(Object.keys(counts(here)).length).toBeGreaterThan(0);
    // The node is the script's own class, built by the global's buildScenario.
    expect([...there.built.nodes.values()].some((n: unknown) => n instanceof X.StackerCrane)).toBe(true);
    // Their three renderers join the global's, so every FlowView draws them.
    expect(O.defaultRenderers.length).toBe(page('openflow3d.js').OpenFlow3D.defaultRenderers.length + 3);
    // The textbook formula the crane is checked against is exposed too.
    expect(typeof X.bozerWhite).toBe('function');
  }, 120_000);

  it('with openflow3d-editor.js, in either order: the three join the editor\'s palette', () => {
    for (const order of [['openflow3d-editor.js', 'openflow3d-equipment-extra.js'], ['openflow3d-equipment-extra.js', 'openflow3d-editor.js']]) {
      const w = page('openflow3d.js', ...order);
      expect(w.OpenFlow3DEditor.paletteKinds().slice(-3), order.join(' then ')).toEqual(['stacker', 'cubegrid', 'tugger']);
      const m = new w.OpenFlow3DEditor.LayoutModel();
      m.place('cubegrid', [0, 0]);
      expect(w.OpenFlow3D.validateScenario(m.scenario)).toEqual([]);
    }
  }, 120_000);
});
