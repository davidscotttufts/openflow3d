// "Keeping up" counts open orders from the order releases themselves, not from
// counter names: a counter of the user's own that ends in ".created" is not an order.
import { describe, expect, it } from 'vitest';
import { PickRelease, Simulation } from '../src/core/index.js';
import { buildScenario } from '../src/scenario/build.js';
import { FlowMonitor, sanityChecks } from '../src/ai/checks.js';
import { goodsToPersonSpec } from '../examples/scenarios/goods-to-person.js';
import { runYielding } from './helpers/yielding.js';

/** An hour of goods-to-person at `rate` orders/h and its checks, yielding to the test worker as it runs. */
async function run(rate: number, extra?: (sim: Simulation) => void) {
  const g = goodsToPersonSpec();
  const spec = { ...g, demand: [{ ...g.demand![0]!, rate }] };
  const sim = new Simulation({ seed: spec.seed, dt: spec.dt });
  const built = buildScenario(sim, spec);
  extra?.(sim);
  const monitor = new FlowMonitor(sim);
  await runYielding(sim, 3600);
  return { sim, built, monitor, keep: sanityChecks(sim, monitor).find((c) => c.name === 'keeping up')! };
}

describe('keeping up: open orders from the releases', () => {
  it('PickRelease.openOrders is orders created less orders completed', async () => {
    const { sim, built } = await run(700);
    const open = built.releases.reduce((a, r) => a + r.openOrders, 0);
    expect(built.releases[0]).toBeInstanceOf(PickRelease);
    expect(open).toBe(sim.metrics.count('orders.created') - sim.metrics.count('orders.completed'));
    expect(open).toBeGreaterThan(0);
  }, 60_000);

  it('a growing user counter named "*.created" does not count as an order backlog', async () => {
    const { keep } = await run(350, (sim) => {
      // Something of the user's own, counting 50 events a minute under a name ending in ".created".
      let next = 0;
      sim.add({ step: () => { if (sim.time >= next) { sim.metrics.inc('tickets.created', 50); next += 60; } } } as never);
    });
    expect(keep.status).toBe('pass');
    expect(keep.values!.ordersLastThird).toBeLessThan(50);
  }, 60_000);

  it('an overloaded release still warns', async () => {
    const { keep } = await run(5000);
    expect(keep.status).toBe('warn');
    expect(keep.detail).toMatch(/open orders/);
  }, 60_000);
});
