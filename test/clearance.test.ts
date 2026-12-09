import { describe, expect, it } from 'vitest';
import { pacer } from './helpers/yielding.js';
import { distributionCentreSpec } from '../examples/scenarios/distribution-centre.js';
import { Simulation, box, clearanceWorld, layoutProblems, vehicleClashes } from '../src/core/index.js';
import { buildScenario } from '../src/scenario/index.js';

const build = (edit?: (spec: ReturnType<typeof distributionCentreSpec>) => void) => {
  const spec = distributionCentreSpec({ lanes: 3, forklifts: 3 });
  edit?.(spec);
  const sim = new Simulation({ seed: 7 });
  buildScenario(sim, spec);
  return sim;
};

describe('vehicle clearance', () => {
  it('the distribution centre: no layout problems, and no forklift drives into a load, equipment or another forklift', async () => {
    const pace = pacer(); // lets the test worker answer during the hour (seconds of work under load)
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
      await pace();
    }
    expect(carried).toBeGreaterThan(100); // forklifts did carry pallets
    expect([...seen]).toEqual([]);
  }, 60_000); // about a second alone, past the 5 s default under load

  it('finds a forklift pickup whose pallets wait under the forklift', () => {
    const sim = build((spec) => {
      for (const n of spec.nodes) if (n.type === 'fleet') for (const p of n.pickups ?? []) delete (p as { place?: unknown }).place;
    });
    const problems = layoutProblems(sim);
    expect(problems.length).toBe(3);
    expect(problems[0]).toMatch(/under the forklift/);
  });

  it('finds a building column standing in a truck bay; columns between the bays are fine', () => {
    const sim = build();
    const docks = [...sim.nodes].filter((n) => n.id.startsWith('out-')) as unknown as { id: string; frame: { origin: { x: number; z: number } } }[];
    const d = docks[0]!;
    const column = (id: string, x: number, z: number) => ({ id, shape: box(0.3, 0.3, 8), at: { x, y: 0, z } });
    // In the doorway, then 4 m along the wall (between two docks 8 m apart).
    const problems = layoutProblems(sim, { structure: [column('C7', d.frame.origin.x, d.frame.origin.z), column('C8', d.frame.origin.x + 4, d.frame.origin.z)] });
    expect(problems).toEqual([`${d.id}: C7 stands in the truck bay (doorway, trailer or leveler)`]);
  });
});
