// The no-bundler scripts: openflow3d.js stubs the authoring tools, and
// openflow3d-tools.js, loaded after it, brings the real ones (sharing its
// library); a build guard keeps page code off the stubbed modules.
import { describe, expect, it } from 'vitest';
import { dxfToLayout, layoutToScenario, scenarioJsonSchema, staticChecks } from '../src/core/index.js';
import { boxMesh, formatReport, inspectGltf, writeGlb } from '../src/assets/index.js';
import type { OpenFlow3DToolsRegistry, SharedThree } from '../src/standalone/registry.js';
import { distFresh } from './helpers/dist.js';

const mod = (m: string) => import(m) as Promise<any>;
const { readFileSync } = await mod('node:fs');
const vm = await mod('node:vm');
const { JSDOM } = await mod('jsdom');
const root = new URL('..', import.meta.url).pathname;
const tools = await mod('../scripts/standalone-tools.mjs');
const fixture = (f: string): string => readFileSync(new URL(`./fixtures/dxf/${f}`, import.meta.url), 'latin1');

/** A jsdom window with the given dist/standalone scripts run in it, in order. */
function page(...scripts: string[]) {
  const dom = new JSDOM('<!doctype html><body></body>', { runScripts: 'outside-only', pretendToBeVisual: true, url: 'http://localhost/' });
  for (const s of scripts) new vm.Script(readFileSync(`${root}dist/standalone/${s}`, 'utf8'), { filename: s }).runInContext(dom.getInternalVMContext());
  return dom.window as any;
}
const needs = (n: string) => `${n} needs openflow3d-tools.js: add <script src="openflow3d-tools.js"> after openflow3d.js, or use the npm package or the openflow3d CLI`;

describe.skipIf(!distFresh())('openflow3d.js and openflow3d-tools.js', () => {
  it('openflow3d.js alone: each authoring tool throws, saying which script to add', () => {
    const w = page('openflow3d.js');
    expect(typeof w.OpenFlow3D.scenarioTimeline).toBe('function');
    for (const n of ['layoutToScenario', 'dxfToLayout', 'dxfLayers', 'parseDxf', 'conveyorGraph', 'graphToScenario', 'staticChecks', 'validateKpis', 'flattenForExport', 'inspectGltf', 'formatReport', 'writeGlb', 'boxMesh'])
      expect(() => w.OpenFlow3D[n]({}), n).toThrow(needs(n));
    expect(() => w.OpenFlow3D.scenarioJsonSchema.title).toThrow(needs('scenarioJsonSchema'));
  }, 60_000);

  it('with openflow3d-tools.js: the real tools, matching the npm build', async () => {
    const w = page('openflow3d.js', 'openflow3d-tools.js');
    const O = w.OpenFlow3D;
    for (const f of ['left-turn.dxf', 'right-turn.dxf', 'r12-polyline.dxf']) {
      const layout = O.dxfToLayout(fixture(f), { stableIds: true });
      expect(JSON.stringify(layout), f).toBe(JSON.stringify(dxfToLayout(fixture(f), { stableIds: true })));
      const spec = O.layoutToScenario(layout);
      expect(JSON.stringify(spec), f).toBe(JSON.stringify(layoutToScenario(dxfToLayout(fixture(f), { stableIds: true }))));
      expect(JSON.stringify(O.staticChecks(spec)), f).toBe(JSON.stringify(staticChecks(spec)));
      const sim = new O.Simulation({ seed: 1 });
      expect(O.validateKpis(sim, O.buildScenario(sim, spec))).toEqual([]);
    }
    expect(JSON.stringify(O.scenarioJsonSchema)).toBe(JSON.stringify(scenarioJsonSchema));
    expect(O.dxfLayers(fixture('left-turn.dxf')).length).toBeGreaterThan(0);
    // The GLB writer and glTF inspection, as in the npm build (glbProblem and FILE_UNITS stay in openflow3d.js).
    const glb = O.writeGlb([O.boxMesh('crate', [0, 0, 0], [1, 2, 3])]);
    expect([...glb]).toEqual([...writeGlb([boxMesh('crate', [0, 0, 0], [1, 2, 3])])]);
    expect(JSON.stringify(O.inspectGltf(glb))).toBe(JSON.stringify(inspectGltf(glb)));
    expect(O.formatReport(O.inspectGltf(glb))).toBe(formatReport(inspectGltf(glb)));
    expect(O.glbProblem(glb)).toBeNull();
    expect(O.FILE_UNITS.cm).toBe(0.01);
    // USDZ export uses openflow3d.js's own three.js (instanceof holds across the two scripts).
    const g = new O._three.Group();
    g.add(new O._three.Mesh(new O._three.Mesh().geometry));
    const usdz: Uint8Array = await O.exportUSDZ(g);
    expect(usdz.length).toBeGreaterThan(100);
    expect(String.fromCharCode(usdz[0]!, usdz[1]!)).toBe('PK'); // a zip
  }, 60_000);

  it('openflow3d-tools.js on its own says to load openflow3d.js first', () => {
    expect(() => page('openflow3d-tools.js')).toThrow(/openflow3d-tools\.js needs openflow3d\.js/);
  }, 60_000);

  it('openflow3d-tools.js holds only the tools: none of the library or three.js is bundled again', () => {
    const code: string = readFileSync(`${root}dist/standalone/openflow3d-tools.js`, 'utf8');
    // About 99 kB of tools before the resource-state recorder (7 kB) came in, and 110 kB
    // after the benchmark's round 1 schema text. The library alone is several times this,
    // so the bound only has to catch it being bundled again; the gzip budget in
    // scripts/standalone-budgets.mjs (40 KiB) is the real size limit and is unchanged.
    // About 120 kB from three 0.188, whose USDZ exporter grew (its texture colour space).
    expect(code.length).toBeLessThan(125_000);
    expect(code).not.toContain('class FlowView');
    expect(code).not.toContain('WebGLRenderer');
    expect(code).toContain('globalThis.OpenFlow3D');
  });
});

describe('the openflow3d.js build guard', () => {
  const bundle = async (entry: string) => {
    const { build } = await mod('esbuild');
    const r = await build({ entryPoints: [entry], bundle: true, format: 'iife', write: false, metafile: true, logLevel: 'silent', plugins: [tools.toolsOutPlugin], absWorkingDir: root });
    return tools.checkToolImports(r.metafile, root) as string[];
  };

  it('fails a page module that imports a stubbed tool directly', async () => {
    const problems = await bundle(`${root}test/fixtures/tools-importer.ts`);
    expect(problems).toHaveLength(1);
    expect(problems[0]).toMatch(/^test\/fixtures\/tools-importer\.ts imports src\/scenario\/layout\.ts, which openflow3d\.js replaces with a stub/);
  }, 60_000);

  it('passes the real global (only the index files re-export the tools)', async () => {
    expect(await bundle(`${root}src/standalone/global.ts`)).toEqual([]);
  }, 60_000);
});

describe('what openflow3d-tools.js takes from the OpenFlow3D global', () => {
  const tooling = async () => {
    const { build } = await mod('esbuild');
    const r = await build({ entryPoints: [`${root}src/standalone/tools.ts`], bundle: true, format: 'iife', write: false, metafile: true, logLevel: 'silent', plugins: [tools.shareGlobalPlugin(root)], absWorkingDir: root });
    const provided: Set<string> = await tools.globalNames(build, root, [tools.toolsOutPlugin]);
    return { meta: r.metafile, provided };
  };

  it('the global provides every name the tools use (pinned, so a change shows here)', async () => {
    const { meta, provided } = await tooling();
    expect(tools.neededFromGlobal(meta, root)).toEqual([
      'BAND_SHAPES', 'BusyTracker', 'Crew', 'FILE_UNITS', 'Fleet', 'RESOURCE_STATES', 'SCENARIO_LIMITS', 'Simulation', 'Station', 'StorageAisle', 'Track', '_three.BufferAttribute', '_three.Color', '_three.ColorManagement', '_three.DoubleSide', '_three.Group', '_three.InstancedMesh', '_three.Matrix4', '_three.Mesh', '_three.MeshStandardMaterial', '_three.PropertyBinding', '_three.SRGBTransfer', '_three.SkinnedMesh', '_three.Vector3', '_three.Vector4', 'assertScenario', 'buildScenario', 'distMean', 'failures', 'glbProblem', 'nodeKind',
    ]);
    expect(tools.missingFromGlobal(meta, root, provided)).toEqual([]);
  }, 120_000);

  it('names a tool needs that the global dropped are reported', async () => {
    const { meta, provided } = await tooling();
    provided.delete('buildScenario');
    provided.delete('_three.Mesh');
    expect(tools.missingFromGlobal(meta, root, provided)).toEqual(['_three.Mesh', 'buildScenario']);
  }, 120_000);

  it('the registry and _three hold exactly their declared names', async () => {
    const registry: Record<keyof OpenFlow3DToolsRegistry, true> = { scenarioJsonSchema: true, layoutToScenario: true, dxfToLayout: true, dxfLayers: true, parseDxf: true, conveyorGraph: true, graphToScenario: true, staticChecks: true, validateKpis: true, exportUSDZ: true, flattenForExport: true, inspectGltf: true, formatReport: true, writeGlb: true, boxMesh: true, recordStates: true, summarizeStates: true, statesCSV: true, stateSummaryCSV: true };
    expect(Object.keys(registry).sort()).toEqual(Object.values(tools.TOOLS_OUT as Record<string, string[]>).flat().sort());
    const three: Record<keyof SharedThree, true> = { BufferAttribute: true, Color: true, ColorManagement: true, DoubleSide: true, Group: true, InstancedMesh: true, Matrix4: true, Mesh: true, MeshStandardMaterial: true, NoColorSpace: true, PropertyBinding: true, SkinnedMesh: true, SRGBTransfer: true, Vector3: true, Vector4: true, WebGLRenderer: true };
    const { _three } = await import('../src/standalone/global.js');
    expect(Object.keys(_three).sort()).toEqual(Object.keys(three).sort());
    if (distFresh()) {
      const w = page('openflow3d.js', 'openflow3d-tools.js');
      expect(Object.keys(w.OpenFlow3DTools).sort()).toEqual(Object.keys(registry).sort());
      expect(Object.keys(w.OpenFlow3D._three).sort()).toEqual(Object.keys(three).sort());
    }
  }, 120_000);
});
