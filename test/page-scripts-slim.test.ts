// The page scripts (scene.js, scene-evidence.js) run scenarios the page
// builder has already validated, so they build them with assembleScenario
// (src/scenario/assemble.ts) and leave the validator out. The viewers that take
// a scenario from outside (openwop-viewer.js, mcp-app.js, view.js) keep it.
import { build } from 'esbuild';
import { describe, expect, it } from 'vitest';
import { Simulation } from '../src/core/simulation.js';
import { assembleScenario } from '../src/scenario/assemble.js';
import { buildScenario } from '../src/scenario/build.js';
import type { ScenarioSpec } from '../src/scenario/spec.js';

const mod = (m: string) => import(m) as Promise<any>;
const { readFileSync } = await mod('node:fs');
const root = new URL('..', import.meta.url).pathname;

/** The src modules a page entry bundles (three.js left external, which is enough to see them). */
async function bundled(entry: string): Promise<string[]> {
  const r = await build({ entryPoints: [`${root}src/standalone/${entry}`], bundle: true, write: false, format: 'iife', logLevel: 'silent', external: ['three', 'three/*'], metafile: true });
  return Object.keys(r.metafile.inputs).map((k) => k.replace(/^.*?src\//, 'src/'));
}

describe('page scripts without the validator', () => {
  it('scene.js, scene-evidence.js and scene-cameras.js leave validate.ts out; the viewers that take outside scenarios keep it', async () => {
    for (const page of ['scene.ts', 'scene-evidence.ts', 'scene-cameras.ts']) {
      const inputs = await bundled(page);
      expect(inputs, page).toContain('src/scenario/assemble.ts');
      expect(inputs, page).not.toContain('src/scenario/validate.ts');
      expect(inputs, page).not.toContain('src/scenario/build.ts');
    }
    for (const viewer of ['openwop-viewer.ts', 'mcp-app.ts', 'view.ts']) expect(await bundled(viewer), viewer).toContain('src/scenario/validate.ts');
  }, 60_000);

  it('assembleScenario runs a validated scenario exactly as buildScenario does', () => {
    for (const name of ['distribution-centre-failures', 'fulfilment-centre', 'goods-to-person']) {
      const spec = JSON.parse(readFileSync(`${root}examples/scenarios/${name}.json`, 'utf8')) as ScenarioSpec;
      const run = (make: (sim: Simulation) => { kpis: { name: string; value: (s: Simulation) => number }[] }) => {
        const sim = new Simulation({ seed: spec.seed, dt: spec.dt, streams: spec.streams });
        const built = make(sim);
        sim.run(300);
        return built.kpis.map((k) => [k.name, k.value(sim)]);
      };
      expect(run((sim) => assembleScenario(sim, spec)), name).toEqual(run((sim) => buildScenario(sim, spec)));
    }
  }, 60_000);

  it('buildScenario still validates and still warns; assembleScenario does neither', () => {
    const spec = {
      version: 1,
      nodes: [
        { type: 'crew', id: 'walkers', home: [0, 0, 0], size: 2, skills: [['pick']], walkGraph: { waypoints: { a: [0, 0, 0], b: [5, 0, 0], c: [9, 0, 9] }, lanes: [['a', 'b']] } },
        { type: 'sink', id: 'out' },
      ],
    };
    const built = buildScenario(new Simulation(), spec);
    expect(built.warnings).toHaveLength(2);
    expect(built.warnings[0]).toMatch(/^walkers: skills lists 1 person but the crew has 2/);
    expect(built.warnings[1]).toMatch(/^walkers: the walk graph is in 2 unconnected parts/);
    expect(assembleScenario(new Simulation(), spec as unknown as ScenarioSpec).warnings).toEqual([]);
    expect(() => buildScenario(new Simulation(), { ...spec, nodes: [{ type: 'sink' }] })).toThrow(/Invalid scenario/);
  });
});
