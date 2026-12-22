// openflow3d.js bundles three.js's Draco loader as a plain import instead of
// loadModels' dynamic one (scripts/build-standalone.mjs, static-draco). The
// loader's module then runs when the script loads, so the script must still
// load where there is no document (a worker), and loadModels must still make
// a Draco loader only when asked, reading the page's URL only then.
import { describe, expect, it } from 'vitest';
import { distFresh } from './helpers/dist.js';

const mod = (m: string) => import(m) as Promise<any>;
const { readFileSync } = await mod('node:fs');
const vm = await mod('node:vm');
const { JSDOM } = await mod('jsdom');
const root = new URL('..', import.meta.url).pathname;
const script = () => new vm.Script(readFileSync(`${root}dist/standalone/openflow3d.js`, 'utf8'), { filename: 'openflow3d.js' });

/** openflow3d.js run in a context like a worker's: no window, no document. */
function bare() {
  const g = { console, TextDecoder, TextEncoder, URL, setTimeout, clearTimeout, queueMicrotask, performance } as Record<string, unknown>;
  const ctx = vm.createContext(g);
  script().runInContext(ctx);
  return g as any;
}

describe.skipIf(!distFresh())('openflow3d.js with the Draco loader bundled', () => {
  it('loads without a document, with every export', () => {
    const dom = new JSDOM('<!doctype html><body></body>', { runScripts: 'outside-only', url: 'http://localhost/' });
    script().runInContext(dom.getInternalVMContext());
    const page = Object.keys(dom.window.OpenFlow3D).sort();
    expect(Object.keys(bare().OpenFlow3D).sort()).toEqual(page);
    expect(page.length).toBeGreaterThan(200);
  }, 60_000);

  it('loadModels makes a Draco loader when asked for one; without a document that fails then, not on load', async () => {
    const dom = new JSDOM('<!doctype html><body></body>', { runScripts: 'outside-only', url: 'http://localhost/app/' });
    script().runInContext(dom.getInternalVMContext());
    const O = dom.window.OpenFlow3D;
    const lib = await O.loadModels({ load: new O._three.Group() }, { meshopt: false, dracoDecoderPath: '/draco/' });
    expect(lib.has('load')).toBe(true);
    const w = bare().OpenFlow3D;
    await expect(w.loadModels({}, { meshopt: false })).resolves.toBeTruthy();
    await expect(w.loadModels({}, { meshopt: false, dracoDecoderPath: '/draco/' })).rejects.toThrow(/document is not defined/);
  }, 60_000);
});
