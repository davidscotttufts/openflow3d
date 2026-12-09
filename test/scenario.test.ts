import { describe, expect, it } from 'vitest';
import { Simulation } from '../src/core/index.js';
import { goodsToPerson } from '../examples/scenarios/goods-to-person.js';
import { runYielding } from './helpers/yielding.js';

describe('goods-to-person example', () => {
  it('runs an hour with every station picking and nothing jammed', async () => {
    const sim = new Simulation({ seed: 7 });
    const g = goodsToPerson(sim, { stations: 3 });
    await runYielding(sim, 3600); // sim.run, letting the test worker answer as it runs
    const picks = sim.metrics.count('release.lines');
    expect(picks).toBeGreaterThan(500);
    for (const s of g.stations) expect(s.utilisation()).toBeGreaterThan(0.4);
    // Every tote is either stored or somewhere in the system with a pose.
    let placed = 0;
    sim.forEachLoad(() => placed++);
    expect(placed).toBe(sim.loadCount);
    // Retrieved and stored roughly balance (totes go back into storage).
    const r = sim.metrics.count('aisle.retrieved');
    const s = sim.metrics.count('aisle.stored');
    expect(r - s).toBeLessThan(40);
    console.log({ picks, retrieved: r, stored: s, util: g.stations.map((x) => x.utilisation().toFixed(2)), lift: [g.aisle.liftUtilisation(0).toFixed(2), g.aisle.liftUtilisation(1).toFixed(2)] });
  }, 60_000); // about a second alone, past the 5 s default under load
});
