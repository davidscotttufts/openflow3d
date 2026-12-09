// Phase 1: lift and shuttle sequencing hooks inside a storage aisle.
import { describe, expect, it } from 'vitest';
import { type StoragePolicy, Simulation, registerPolicy } from '../src/core/index.js';
import { type ScenarioSpec, buildScenario } from '../src/scenario/index.js';
import { goodsToPersonSpec } from '../examples/scenarios/goods-to-person.js';
import { runYielding } from './helpers/yielding.js';

type Node = Record<string, unknown> & { type: string };

/** A run's measurements, yielding to the test worker as it runs (seconds of work under load). */
async function run(spec: ScenarioSpec, seconds = 1800): Promise<string> {
  const sim = new Simulation({ seed: spec.seed ?? 1, dt: spec.dt });
  const b = buildScenario(sim, spec);
  await runYielding(sim, seconds);
  return JSON.stringify([b.kpis.map((k) => [k.name, k.value(sim)]), sim.metrics.snapshot()]);
}
const withStorage = (name: string) => {
  const s = structuredClone(goodsToPersonSpec());
  for (const n of s.nodes as unknown as Node[]) if (n.type === 'aisle') n.policy = name;
  return s;
};

describe('lift and shuttle sequencing', () => {
  it('hooks that return the built-in choice change nothing, and are asked', async () => {
    let lifts = 0;
    let shuttles = 0;
    const echo: StoragePolicy = {
      lift: (o) => (lifts++, o.alternate),
      shuttle: (o) => (shuttles++, o.alternate === 'store' ? 'store' : 0),
    };
    registerPolicy('storage.testEcho', 'storage', () => echo);
    expect(await run(withStorage('storage.testEcho'))).toBe(await run(goodsToPersonSpec()));
    expect(lifts).toBeGreaterThan(10);
    expect(shuttles).toBeGreaterThan(10);
  }, 60_000);

  it('outbound-first is a different, reproducible sequence', async () => {
    const a = await run(withStorage('storage.outboundFirst'));
    expect(a).not.toBe(await run(goodsToPersonSpec()));
    expect(await run(withStorage('storage.outboundFirst'))).toBe(a);
  }, 60_000);

  it('a shuttle can serve the newest request first, and impossible answers throw', async () => {
    const seen: number[] = [];
    registerPolicy('storage.testNewest', 'storage', () => ({ shuttle: (o) => (o.canRetrieve ? (seen.push(o.retrieveQueue.length), o.retrieveQueue.length - 1) : o.canStore ? 'store' : null) }) satisfies StoragePolicy);
    await run(withStorage('storage.testNewest'), 900);
    expect(seen.length).toBeGreaterThan(0);
    registerPolicy('storage.testBad', 'storage', () => ({ lift: (o) => (o.canOut ? 'in' : undefined) }) as StoragePolicy);
    await expect(run(withStorage('storage.testBad'), 1800)).rejects.toThrow(/lift policy chose/);
  }, 60_000);
});
