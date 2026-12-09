// Phase 3 of the AI roadmap: environments for learning agents, and learned
// policies (rule tables and small networks) that run anywhere, workers included.
import { describe, expect, it } from 'vitest';
import { runYielding } from './helpers/yielding.js';
import { distributionCentreSpec } from '../examples/scenarios/distribution-centre.js';
import { goodsToPersonSpec } from '../examples/scenarios/goods-to-person.js';
import { ScenarioEnv } from '../src/ai/index.js';
import { type MlpSpec, Simulation, choiceFeatures, mlpScore } from '../src/core/index.js';
import { type ScenarioSpec, buildScenario, validateScenario } from '../src/scenario/index.js';
import { ScenarioPool, type WorkerLike, handleRun } from '../src/worker/index.js';

type Node = Record<string, unknown> & { type: string };

function withFleetPolicy(policy: unknown): ScenarioSpec {
  const s = structuredClone(distributionCentreSpec());
  (s.nodes as unknown as Node[]).find((n) => n.type === 'fleet')!.policy = policy;
  return s;
}

/** A run's measurements, yielding to the test worker as it runs (seconds of work under load). */
async function fingerprint(spec: ScenarioSpec, seconds = 1800): Promise<string> {
  const sim = new Simulation({ seed: spec.seed ?? 1, dt: spec.dt });
  const b = buildScenario(sim, spec);
  await runYielding(sim, seconds);
  return JSON.stringify([b.kpis.map((k) => [k.name, k.value(sim)]), sim.metrics.snapshot()]);
}

// −distance, as a ReLU network: −(relu(d) − relu(−d)).
const negDistance: MlpSpec = {
  layers: [
    { w: [[1, 0, 0, 0], [-1, 0, 0, 0]], b: [0, 0], act: 'relu' },
    { w: [[-1, 1]], b: [0] },
  ],
};

describe('learned policies', () => {
  it('a network computing the same score as a weighted sum makes the same decisions', async () => {
    expect(mlpScore(negDistance, [3.5, 1, 2, 3])).toBe(-3.5);
    const linear = withFleetPolicy({ name: 'fleet.linear', params: { weights: [-1, 0, 0, 0] } });
    const mlp = withFleetPolicy({ name: 'fleet.mlp', params: { net: negDistance } });
    expect(validateScenario(linear)).toEqual([]);
    expect(validateScenario(mlp)).toEqual([]);
    const a = await fingerprint(linear);
    expect(await fingerprint(mlp)).toBe(a);
    // A different rule does change the run.
    expect(await fingerprint(withFleetPolicy({ name: 'fleet.linear', params: { weights: [1, 0, 0, 0] } }))).not.toBe(a);
  }, 60_000); // about a second alone, past the 5 s default under load

  it('validation builds the policy, so wrong parameters are reported', () => {
    const issues = validateScenario(withFleetPolicy({ name: 'fleet.linear', params: { weights: [1, 2] } }));
    expect(issues.map((i) => i.message).join()).toMatch(/weights needs 4 numbers/);
    const bad = validateScenario(withFleetPolicy({ name: 'fleet.mlp', params: { net: { layers: [{ w: [[1, 2, 3]], b: [0] }] } } }));
    expect(bad[0]!.path).toMatch(/policy\.params$/);
    expect(bad[0]!.message).toMatch(/4 finite numbers/);
  });

  it('crosses into workers: a pool run with a network policy equals the run in this thread', async () => {
    // Messages go through JSON, as they would through structured cloning.
    const jsonWorker = (): WorkerLike => {
      let listener: ((e: { data: unknown }) => void) | null = null;
      return {
        postMessage: (m) => setTimeout(() => listener?.({ data: JSON.parse(JSON.stringify(handleRun(JSON.parse(JSON.stringify(m))))) }), 0),
        addEventListener: (_t, fn) => (listener = fn),
        terminate: () => (listener = null),
      };
    };
    const pool = new ScenarioPool(jsonWorker, 2);
    const spec = withFleetPolicy({ name: 'fleet.mlp', params: { net: negDistance } });
    const [res] = await pool.all([spec], { duration: 1200 });
    const direct = handleRun({ of3dRun: 1, id: 0, scenario: spec, duration: 1200 });
    expect(direct.ok && direct.result.kpis).toEqual(res!.kpis);
    pool.close();
    // Two 1200 s runs through the pool: well under a second alone, but past vitest's 5 s
    // default is possible on a loaded machine (a full check has run at load average 51).
  }, 60_000);

  it('choice features list every reachable vehicle–pickup pair', () => {
    const c = choiceFeatures('assign', {
      pickups: [{ id: 'p', waypoint: 'w', waiting: 2, unclaimed: 1, oldestWait: 30 }],
      vehicles: [
        { index: 0, state: 'idle', at: 'a', distance: { p: 12 } },
        { index: 1, state: 'idle', at: 'b', distance: { p: Infinity } },
      ],
    });
    expect(c.answers).toEqual([{ pickup: 'p', vehicle: 0 }]);
    expect(c.features).toEqual([[12, 30, 2, 1]]);
  });
});

describe('ScenarioEnv', () => {
  it('runs decision by decision, repeats exactly for a seed, and ends at the horizon', () => {
    const play = (seed: number, choose: (n: number, k: number) => number) => {
      const env = new ScenarioEnv(distributionCentreSpec(), { drive: ['forklifts'], horizon: 1200 });
      let s = env.reset(seed);
      let total = 0;
      let k = 0;
      const trace: number[] = [];
      while (!s.truncated) {
        const d = s.decisions[0]!;
        expect(d.features).toHaveLength(env.maxChoices);
        const n = d.mask.filter(Boolean).length;
        const a = choose(n, k++);
        trace.push(d.t, a);
        s = env.step({ [d.id]: a });
        total += s.reward;
      }
      return { total, trace, t: s.t, kpis: env.kpis() };
    };
    const a = play(1, (n, k) => k % n);
    const b = play(1, (n, k) => k % n);
    expect(b).toEqual(a);
    expect(a.t).toBeCloseTo(1200, 6);
    expect(a.trace.length).toBeGreaterThan(10);
    expect(a.total).toBeGreaterThan(0);
  }, 60_000); // about a second alone, past the 5 s default under load

  it('answers decisions one at a time without time passing, and drives order release', () => {
    const env = new ScenarioEnv(goodsToPersonSpec(), { drive: ['release'], horizon: 900 });
    let s = env.reset(2);
    let rewarded = 0;
    while (!s.truncated) {
      const before = s.t;
      const d = s.decisions[0]!;
      expect(d.point).toBe('station');
      s = env.step({ [d.id]: 0 });
      if (s.decisions.length && s.t === before) expect(s.reward).toBe(0);
      rewarded += s.reward;
    }
    expect(rewarded).toBeGreaterThan(10);
  }, 60_000); // about a second alone, past the 5 s default under load

  it('reports what can not be driven', () => {
    expect(() => new ScenarioEnv(distributionCentreSpec(), { drive: ['nope'] }).reset(1)).toThrow(/no fleet, crew or order release with id "nope"/);
    expect(() => new ScenarioEnv(distributionCentreSpec(), { drive: ['sorter'] }).reset(1)).toThrow(/only fleets, crews and order releases/);
  });
});

describe('model decider', () => {
  it('scores choices with an outside model and repeats exactly', async () => {
    const { DecisionDriver, modelDecider, runDecisions } = await import('../src/ai/index.js');
    const run = async () => {
      const spec = distributionCentreSpec();
      const sim = new Simulation({ seed: 1, dt: spec.dt });
      const driver = new DecisionDriver(sim);
      buildScenario(sim, spec, { policy: (kind, id) => (kind === 'fleet' && id === 'forklifts' ? driver.fleet() : undefined) });
      let calls = 0;
      // An "outside" model: prefer short distances, a little for long waits.
      const decide = modelDecider({ score: async (f, rows, cols) => (calls++, Array.from({ length: rows }, (_, i) => -f[i * cols]! + 0.01 * f[i * cols + 1]!)) });
      await runDecisions(driver, decide, 1200);
      return { snap: JSON.stringify(sim.metrics.snapshot()), calls };
    };
    const a = await run();
    expect(a.calls).toBeGreaterThan(5);
    expect(await run()).toEqual(a);
  }, 60_000); // about a second alone, past the 5 s default under load
});
