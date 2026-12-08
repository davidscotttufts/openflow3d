import { describe, expect, it } from 'vitest';
import { distributionCentreSpec } from '../examples/scenarios/distribution-centre.js';
import { Simulation, clearanceWorld, layoutProblems, vehicleClashes } from '../src/core/index.js';
import { buildScenario } from '../src/scenario/index.js';

const build = (edit?: (spec: ReturnType<typeof distributionCentreSpec>) => void) => {
  const spec = distributionCentreSpec({ lanes: 3, forklifts: 3 });
  edit?.(spec);
  const sim = new Simulation({ seed: 7 });
  buildScenario(sim, spec);
  return sim;
};

describe('vehicle clearance', () => {
  it('the distribution centre: no layout problems, and no forklift drives into a load, equipment or another forklift', () => {
    const sim = build();
    expect(layoutProblems(sim)).toEqual([]);
    const fixed = clearanceWorld(sim);
    const seen = new Map<string, number>();
    let carried = 0;
    const fleet = [...sim.nodes].find((n) => n.id === 'forklifts') as unknown as { vehicles: { load: unknown }[] };
    for (let t = 0.5; t <= 3600; t += 0.5) {
      sim.advanceTo(t);
      carried += fleet.vehicles.filter((v) => v.load).length;
      for (const c of vehicleClashes(sim, {}, fixed)) seen.set(`${c.vehicle} ~ ${c.with.replace(/:\d+$/, '')}`, (seen.get(`${c.vehicle} ~ ${c.with.replace(/:\d+$/, '')}`) ?? 0) + 1);
    }
    expect(carried).toBeGreaterThan(100); // forklifts did carry pallets
    expect([...seen]).toEqual([]);
  });

  it('finds a forklift pickup whose pallets wait under the forklift', () => {
    const sim = build((spec) => {
      for (const n of spec.nodes) if (n.type === 'fleet') for (const p of n.pickups ?? []) delete (p as { place?: unknown }).place;
    });
    const problems = layoutProblems(sim);
    expect(problems.length).toBe(3);
    expect(problems[0]).toMatch(/under the forklift/);
  });
});
