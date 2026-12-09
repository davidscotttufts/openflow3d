// Helpers for the Phase 2 tests: run the example layouts with a fleet policy.
import { DecisionDriver } from '../../src/ai/index.js';
import { type FleetPolicy, Simulation, registerPolicy } from '../../src/core/index.js';
import { type ScenarioSpec, buildScenario } from '../../src/scenario/index.js';
import { distributionCentreSpec } from '../../examples/scenarios/distribution-centre.js';
import { fulfilmentCentreSpec } from '../../examples/scenarios/fulfilment-centre.js';
import { runYielding } from './yielding.js';

type Node = Record<string, unknown> & { type: string };
type Which = 'distribution' | 'fulfilment';

export interface Driven {
  text: string;
  /** Decisions handed to the decider. */
  asked: number;
  /** Loads picked up by the fleet. */
  delivered: number;
}

export interface FleetFn {
  /** Everything measured in a run, with `policy()` as the fleet's policy (none if omitted). */
  fingerprint(policy?: () => FleetPolicy, which?: Which, seconds?: number, fleet?: Record<string, unknown>): string;
  /** fingerprint, letting the test worker answer as it runs (test/helpers/yielding.ts). */
  fingerprintAsync(policy?: () => FleetPolicy, which?: Which, seconds?: number, fleet?: Record<string, unknown>): Promise<string>;
  /** A run whose fleet decisions go through a `DecisionDriver`. */
  fingerprintDriven(policy: (d: DecisionDriver) => FleetPolicy, drive: (d: DecisionDriver, until: number) => void, seconds?: number): Driven;
  fingerprintDrivenAsync(policy: (d: DecisionDriver) => FleetPolicy, drive: (d: DecisionDriver, until: number) => Promise<void>, seconds?: number): Promise<Driven>;
}

let n = 0;

export function makeFleetRun(): FleetFn {
  const setup = (policy: (() => FleetPolicy) | undefined, which: Which, fleet: Record<string, unknown> = {}, sim?: Simulation) => {
    const spec: ScenarioSpec = structuredClone(which === 'fulfilment' ? fulfilmentCentreSpec() : distributionCentreSpec());
    const node = (spec.nodes as unknown as Node[]).find((x) => x.type === 'fleet')!;
    Object.assign(node, fleet);
    let picked = 0;
    if (policy) {
      const name = `fleet.test${++n}`;
      registerPolicy(name, 'fleet', () => {
        const p = policy();
        const spyDropoff = p.dropoff;
        // Count pickups without changing anything: undefined keeps the built-in drop-off.
        return { ...p, assign: p.assign?.bind(p), park: p.park?.bind(p), outranks: p.outranks?.bind(p), dropoff: (o, c) => (picked++, spyDropoff?.call(p, o, c)) } as FleetPolicy;
      });
      node.policy = name;
    }
    const s = sim ?? new Simulation({ seed: spec.seed ?? 1, dt: spec.dt });
    const built = buildScenario(s, spec);
    return { sim: s, built, picked: () => picked };
  };
  const text = (sim: Simulation, built: ReturnType<typeof buildScenario>) => JSON.stringify([built.kpis.map((k) => [k.name, k.value(sim)]), sim.metrics.snapshot()]);
  return {
    fingerprint(policy, which = 'distribution', seconds = 1800, fleet) {
      const { sim, built } = setup(policy, which, fleet);
      sim.run(seconds);
      return text(sim, built);
    },
    async fingerprintAsync(policy, which = 'distribution', seconds = 1800, fleet) {
      const { sim, built } = setup(policy, which, fleet);
      await runYielding(sim, seconds);
      return text(sim, built);
    },
    fingerprintDriven(policy, drive, seconds = 1800) {
      const spec = distributionCentreSpec();
      const sim = new Simulation({ seed: spec.seed ?? 1, dt: spec.dt });
      const driver = new DecisionDriver(sim);
      const { built, picked } = setup(() => policy(driver), 'distribution', {}, sim);
      drive(driver, seconds);
      return { text: text(sim, built), asked: driver.asked, delivered: picked() };
    },
    async fingerprintDrivenAsync(policy, drive, seconds = 1800) {
      const spec = distributionCentreSpec();
      const sim = new Simulation({ seed: spec.seed ?? 1, dt: spec.dt });
      const driver = new DecisionDriver(sim);
      const { built, picked } = setup(() => policy(driver), 'distribution', {}, sim);
      await drive(driver, seconds);
      return { text: text(sim, built), asked: driver.asked, delivered: picked() };
    },
  };
}
