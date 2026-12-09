// Phase 1 of the AI roadmap: every decision point pluggable. The built-in rules,
// written as named policies, must reproduce the unset path exactly.
import { describe, expect, it } from 'vitest';
import { Crew, type CrewPolicy, Fleet, type FleetPolicy, registerPolicy, Path, Simulation, Sink, Source, Station, crewNearest, fleetNearestIdle, makePolicy, policyNames, vec3 } from '../src/core/index.js';
import { type ScenarioSpec, buildScenario, validateScenario } from '../src/scenario/index.js';

import { distributionCentreSpec } from '../examples/scenarios/distribution-centre.js';
import { fulfilmentCentreSpec } from '../examples/scenarios/fulfilment-centre.js';
import { goodsToPersonSpec } from '../examples/scenarios/goods-to-person.js';
import { runYielding } from './helpers/yielding.js';

type Node = Record<string, unknown> & { type: string };

/** Run a scenario and return everything it measured (yielding to the test worker as it runs). */
async function fingerprint(spec: ScenarioSpec, seconds = 1800, seed = spec.seed ?? 1): Promise<string> {
  const sim = new Simulation({ seed, dt: spec.dt });
  const b = buildScenario(sim, spec);
  await runYielding(sim, seconds);
  return JSON.stringify([b.kpis.map((k) => [k.name, k.value(sim)]), sim.metrics.snapshot()]);
}

const DEFAULTS: Record<string, string> = { fleet: 'fleet.nearestIdle', crew: 'crew.nearest', aisle: 'storage.leastBusy', sorter: 'sorter.nearest' };

/** A copy of a scenario with a policy on every node of the given types (and on order release). */
function withPolicies(spec: ScenarioSpec, names: Record<string, string>, release?: string): ScenarioSpec {
  const s = structuredClone(spec);
  for (const n of s.nodes as unknown as Node[]) if (names[n.type]) n.policy = names[n.type];
  if (release && s.demand) for (const d of [s.demand].flat()) (d.release as Record<string, unknown>).policy = release;
  return s;
}

describe('built-in rules as named policies', () => {
  const cases: [string, ScenarioSpec][] = [
    ['goods-to-person', goodsToPersonSpec()],
    ['distribution centre', distributionCentreSpec()],
    ['fulfilment centre', fulfilmentCentreSpec()],
  ];
  for (const [name, spec] of cases) {
    it(`${name}: explicit default policies change nothing`, async () => {
      const policied = withPolicies(spec, DEFAULTS, 'release.leastAssigned');
      expect(validateScenario(policied)).toEqual([]);
      const seconds = name === 'fulfilment centre' ? 900 : 1800;
      expect(await fingerprint(policied, seconds)).toBe(await fingerprint(spec, seconds));
    }, 60_000);
  }

  it('crew: the default policy matches the built-in rule with fewer people than stations', async () => {
    const run = async (policy?: CrewPolicy) => {
      const sim = new Simulation({ seed: 3 });
      const crew = new Crew(sim, { id: 'crew', home: vec3(0, 0, 4), size: 2, policy });
      const done = new Sink(sim, { id: 'done' });
      [0, 6, 12, 18].forEach((x, i) => {
        const st = new Station(sim, { id: `s${i}`, position: vec3(x, 0.8, 0), processTime: 20, crew, crewPriority: i % 2, output: done });
        const feed = sim.track({ id: `f${i}`, path: Path.line(vec3(x, 0.8, -4), vec3(x, 0.8, -0.6)) }).connect(st);
        new Source(sim, { id: `in${i}`, output: feed, interval: (s) => s.rng.exp(45) });
      });
      await runYielding(sim, 3600);
      return JSON.stringify([sim.metrics.snapshot(), crew.members.map((m) => m.walked)]);
    };
    expect(await run(crewNearest)).toBe(await run());
    expect(await run(makePolicy('crew', 'crew.fifo'))).not.toBe(await run());
  }, 60_000); // about a second alone, past the 5 s default under load
});

describe('alternative policies', () => {
  it('change results and are reproducible', async () => {
    const base = fulfilmentCentreSpec();
    const alt = withPolicies(base, { fleet: 'fleet.random', sorter: 'sorter.random', aisle: 'storage.nearFront' }, 'release.roundRobin');
    expect(validateScenario(alt)).toEqual([]);
    const a = await fingerprint(alt, 900);
    expect(a).not.toBe(await fingerprint(base, 900));
    expect(await fingerprint(alt, 900)).toBe(a);
  }, 60_000);

  it('a policy drawing random numbers from its own stream leaves the run unchanged', async () => {
    // Draws, then answers exactly as the built-in rule would: nothing may change.
    const noisy: FleetPolicy = {
      assign(obs, ctx) {
        ctx.rng.next();
        return fleetNearestIdle.assign!(obs, ctx);
      },
    };
    registerPolicy('fleet.testNoisy', 'fleet', () => noisy);
    const base = distributionCentreSpec();
    expect(await fingerprint(withPolicies(base, { fleet: 'fleet.testNoisy' }))).toBe(await fingerprint(base));
  }, 60_000); // about a second alone, past the 5 s default under load

  it('a hand-written fleet policy, registered by name, can hold every load', () => {
    const hold: FleetPolicy = { assign: () => null };
    registerPolicy('fleet.testHold', 'fleet', () => hold);
    const spec = withPolicies(distributionCentreSpec(), { fleet: 'fleet.testHold' });
    expect(validateScenario(spec)).toEqual([]);
    const sim = new Simulation({ seed: 1, dt: spec.dt });
    const built = buildScenario(sim, spec);
    sim.run(900);
    const id = (spec.nodes as unknown as Node[]).find((n) => n.type === 'fleet')!.id as string;
    const fleet = built.nodes.get(id) as unknown as Fleet;
    expect(fleet.policy).toBe(hold);
    expect(fleet.vehicles.every((v) => v.load === null && v.state !== 'toPickup')).toBe(true);
  });
});

describe('policy registry and validation', () => {
  it('lists policies by kind', () => {
    const fleet = policyNames('fleet').map((p) => p.name);
    expect(fleet).toContain('fleet.nearestIdle');
    expect(fleet.every((n) => n.startsWith('fleet.'))).toBe(true);
    expect(policyNames().length).toBeGreaterThanOrEqual(12);
  });

  it('rejects unknown names, wrong kinds and bad shapes', () => {
    const spec = structuredClone(distributionCentreSpec());
    const fleet = (spec.nodes as unknown as Node[]).find((n) => n.type === 'fleet')!;
    fleet.policy = 'fleet.nearestIdel';
    expect(validateScenario(spec).map((i) => i.message).join()).toMatch(/unknown policy "fleet.nearestIdel".*nearestIdle/);
    fleet.policy = 'crew.fifo';
    expect(validateScenario(spec).map((i) => i.message).join()).toContain('is not a fleet policy');
    fleet.policy = { name: 'fleet.random', extra: 1 };
    expect(validateScenario(spec).some((i) => i.path.endsWith('policy.extra'))).toBe(true);
    fleet.policy = 42;
    expect(validateScenario(spec).some((i) => i.path.endsWith('.policy'))).toBe(true);
    expect(() => makePolicy('fleet', 'crew.fifo')).toThrow(/crew policy/);
  });
});
