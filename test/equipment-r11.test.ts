import { describe, expect, it } from 'vitest';
import { Depalletizer, Simulation, Sink, buildScenario, vec3 } from '../src/core/index.js';
import { releasesOf } from '../src/core/demand.js';

// Node modules through variables: the project has no Node type declarations.
const { readFileSync } = (await (import('node:fs' as string) as Promise<any>)) as { readFileSync: (p: unknown, e: string) => string };
const { recordsFor } = (await (import('../bin/equipment-library.mjs' as string) as Promise<any>)) as {
  recordsFor: (spec: unknown, records: unknown[]) => { used: unknown[]; missing: string[] };
};

describe('round 11 grading: equipment', () => {
  it('pick release: a station never has more totes assigned than the WIP cap, and the cap is reached', () => {
    const spec = JSON.parse(readFileSync(new URL('../examples/scenarios/goods-to-person-failures.json', import.meta.url), 'utf8'));
    const sim = new Simulation({ seed: 3, dt: spec.dt });
    sim.on('warning', () => {});
    buildScenario(sim, spec);
    const rels = releasesOf(sim);
    expect(rels.length).toBe(1);
    let max = 0;
    for (let t = 0; t < 900; t++) {
      sim.run(1);
      for (const r of rels) for (const s of r.stationIds) max = Math.max(max, r.assigned(s));
    }
    // The scenario's release has wip 4.
    expect(max).toBe(4);
  }, 60_000);

  it('depalletizer: sends cases every cycleTime seconds, also when the cycle is not a whole number of steps', () => {
    for (const [cycleTime, want] of [
      [0.05, 12000],
      [1.01, 594],
      [0.03, 20000],
      [5, 120],
    ] as const) {
      const sim = new Simulation({ seed: 1 });
      const k = new Sink(sim, { id: 'k' });
      const d = new Depalletizer(sim, { id: 'd', position: vec3(0, 0, 0), cycleTime, cases: 1_000_000, output: k });
      d.accept(sim.createLoad({ kind: 'pallet' }));
      sim.run(600);
      // Ideal: floor(600 / cycleTime), within one case.
      expect(Math.abs(sim.metrics.count('k.consumed') - want), `cycleTime ${cycleTime}`).toBeLessThanOrEqual(1);
    }
  });

  it('equipment notes: a note naming a version the library does not hold counts as missing', () => {
    const records = [{ id: 'generic.x', version: '0.2.0' }];
    const spec = { equipment: [{ node: 'n1', id: 'generic.x', version: '0.1.0' }, { node: 'n2', id: 'generic.x', version: '0.2.0' }] };
    const { used, missing } = recordsFor(spec, records);
    expect(missing).toEqual(['n1: generic.x 0.1.0']);
    expect(used).toEqual([records[0]]);
  });
});
