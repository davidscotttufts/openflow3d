// An agent that decides in a scenario with its operations file.
import { afterEach, describe, expect, it } from 'vitest';
import { type EnvStep, ScenarioEnv } from '../src/ai/index.js';
import { SiteEnv, runOperations } from '../src/operations/index.js';
import { breathe } from './helpers/yielding.js';
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Loose = any;
afterEach(breathe);

const scenario: Loose = {
  version: 1,
  dt: 0.5,
  duration: 1200,
  nodes: [{ type: 'sink', id: 'out' }, { type: 'crew', id: 'people', home: [20, 0, 0], size: 2 }],
  kpis: [{ name: 'Out', count: 'out.consumed' }],
};
const operations: Loose = {
  operations: 1,
  // A 20 s setup a tour (the default was 20 s until it became 180 s), so enough comes out in 20 minutes.
  pickAreas: [{ id: 'racks', position: [20, 0, 5], aisles: 2, bays: 10, crew: 'people', output: 'out', setupTime: 20 }],
  orders: [{ rate: 240, skus: { count: 50 }, area: 'racks' }],
  kpis: [{ name: 'Tours', count: 'racks.tours' }],
};
/** Play an episode, always taking the same choice; gives the total reward. */
const play = (env: ScenarioEnv, seed: number, choice: (n: number) => number) => {
  let s: EnvStep = env.reset(seed);
  let reward = s.reward;
  let steps = 0;
  while (!s.truncated) {
    s = env.step(Object.fromEntries(s.decisions.map((d) => [d.id, choice(d.choices.length)])));
    reward += s.reward;
    steps++;
  }
  return { reward, steps, kpis: Object.fromEntries(env.kpis().map((k) => [k.name, k.value])) };
};

describe('SiteEnv', () => {
  it('asks for the work the operations file makes, and gives the KPIs of both files', () => {
    const env = new SiteEnv({ scenario, operations }, { drive: ['people'] });
    const a = play(env, 3, () => 0);
    expect(a.steps).toBeGreaterThan(10);
    expect(a.kpis.Out).toBeGreaterThan(10);
    expect(a.reward).toBe(a.kpis.Out);
    expect(Object.keys(a.kpis)).toEqual(['Out', 'Tours']);
    // The same seed and answers are the same episode.
    expect(play(env, 3, () => 0)).toEqual(a);
    // The scenario alone has no work to decide on.
    expect(new ScenarioEnv(scenario, { drive: ['people'] }).reset(3).decisions).toEqual([]);
  });

  it('runs the same trucks and orders as a plain run', () => {
    const env = new SiteEnv({ scenario, operations }, { drive: ['people'] });
    play(env, 5, () => 0);
    const { sim } = runOperations(scenario, operations, { seed: 5 });
    expect(env.sim.metrics.count('orders.created')).toBe(sim.metrics.count('orders.created'));
  });

  it('rewards what the operations file counts, and refuses what nothing counts', () => {
    const env = new SiteEnv({ scenario, operations }, { drive: ['people'], reward: { counters: { 'racks.tours': 2, 'out.consumed': 0 } } });
    const a = play(env, 3, () => 0);
    expect(a.reward).toBe(2 * a.kpis.Tours!);
    expect(() => new SiteEnv({ scenario, operations }, { drive: ['people'], reward: { counters: { 'racks.tuors': 1 } } })).toThrow(/reward\.counters\["racks\.tuors"\].*0 reward/);
  });

  it('says what is wrong: an unknown id, a misspelt key, a file that does not fit', () => {
    expect(() => new SiteEnv({ scenario, operations }, { drive: ['nobody'] })).toThrow(/"nobody"/);
    expect(() => new SiteEnv({ scenario, operatoins: operations } as Loose, { drive: ['people'] })).toThrow(/operatoins/);
    expect(() => new SiteEnv({ scenario, operations: { operations: 1, docks: { nowhere: {} } } }, { drive: ['people'] })).toThrow(/nowhere/);
  });
});
