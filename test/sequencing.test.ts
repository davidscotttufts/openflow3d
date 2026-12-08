// Phase 1: lift and shuttle sequencing hooks inside a storage aisle.
import { describe, expect, it } from 'vitest';
import { type StoragePolicy, Simulation, registerPolicy } from '../src/core/index.js';
import { type ScenarioSpec, buildScenario } from '../src/scenario/index.js';
import { goodsToPersonSpec } from '../examples/scenarios/goods-to-person.js';

type Node = Record<string, unknown> & { type: string };

function run(spec: ScenarioSpec, seconds = 1800): string {
  const sim = new Simulation({ seed: spec.seed ?? 1, dt: spec.dt });
  const b = buildScenario(sim, spec);
  sim.run(seconds);
  return JSON.stringify([b.kpis.map((k) => [k.name, k.value(sim)]), sim.metrics.snapshot()]);
}
const withStorage = (name: string) => {
  const s = structuredClone(goodsToPersonSpec());
  for (const n of s.nodes as unknown as Node[]) if (n.type === 'aisle') n.policy = name;
  return s;
};

describe('lift and shuttle sequencing', () => {
  it('hooks that return the built-in choice change nothing, and are asked', () => {
    let lifts = 0;
    let shuttles = 0;
    const echo: StoragePolicy = {
      lift: (o) => (lifts++, o.alternate),
      shuttle: (o) => (shuttles++, o.alternate === 'store' ? 'store' : 0),
    };
    registerPolicy('storage.testEcho', 'storage', () => echo);
    expect(run(withStorage('storage.testEcho'))).toBe(run(goodsToPersonSpec()));
    expect(lifts).toBeGreaterThan(10);
    expect(shuttles).toBeGreaterThan(10);
  }, 60_000);

  it('outbound-first is a different, reproducible sequence', () => {
    const a = run(withStorage('storage.outboundFirst'));
    expect(a).not.toBe(run(goodsToPersonSpec()));
    expect(run(withStorage('storage.outboundFirst'))).toBe(a);
  }, 60_000);

  it('a shuttle can serve the newest request first, and impossible answers throw', () => {
    const seen: number[] = [];
    registerPolicy('storage.testNewest', 'storage', () => ({ shuttle: (o) => (o.canRetrieve ? (seen.push(o.retrieveQueue.length), o.retrieveQueue.length - 1) : o.canStore ? 'store' : null) }) satisfies StoragePolicy);
    run(withStorage('storage.testNewest'), 900);
    expect(seen.length).toBeGreaterThan(0);
    registerPolicy('storage.testBad', 'storage', () => ({ lift: (o) => (o.canOut ? 'in' : undefined) }) as StoragePolicy);
    expect(() => run(withStorage('storage.testBad'), 1800)).toThrow(/lift policy chose/);
  }, 60_000);
});
