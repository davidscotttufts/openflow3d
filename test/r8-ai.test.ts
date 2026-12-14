// Fixes from the eighth grading of the AI area: the assistant benchmark's tools
// are the MCP server's own (they had drifted), its grader honours `streams`,
// and tests for the surrogate search's guidance, ScenarioEnv's default
// invalid action, the paired `relative` value and four small checks.
import { describe, expect, it } from 'vitest';
import { distributionCentreSpec } from '../examples/scenarios/distribution-centre.js';
import { ScenarioEnv, applyVariables, evaluateBatch, surrogateSearch } from '../src/ai/index.js';
import { Simulation } from '../src/core/index.js';
import { buildScenario, pairResults, pairedComparison } from '../src/scenario/index.js';
import { measureRun } from '../bench/agents/measure.js';
import { SIM_TOOLS, loadTools } from '../bench/agents/tools.js';
import { distFresh } from './helpers/dist.js';

const built = distFresh();
const mcp = () => import('../bin/mcp-tools.mjs' as string) as Promise<any>;

/** The grader's repro: Poisson arrivals every 3 s into an 8-server station that can't keep up (about 81 dropped in an hour). */
const eightServers = (extra: Record<string, unknown> = {}) => ({
  version: 1,
  duration: 3600,
  ...extra,
  nodes: [
    { type: 'source', id: 'in', output: 'belt', interval: { exp: 3 } },
    { type: 'track', id: 'belt', path: { start: [0, 0.8, 0], segments: [{ straight: 20 }] }, exits: ['pick'] },
    { type: 'station', id: 'pick', position: [21, 0.8, 0], processTime: { uniform: [6, 10] }, capacity: 8, output: 'out' },
    { type: 'sink', id: 'out' },
  ],
  kpis: [
    { name: 'count', count: 'out.consumed' },
    { name: 'u', utilisation: 'pick' },
  ],
});

/** A line whose loads are sent to a sink nothing leads to: only the layout check (staticChecks) sees it. */
const island = () => {
  const s = eightServers({ duration: 600 }) as any;
  s.nodes[0].load = { dest: 'island' };
  s.nodes.push({ type: 'sink', id: 'island' });
  return s;
};

/** wallMs is the only field that changes from call to call. */
const stable = (x: any) => {
  const { wallMs: _w, ...rest } = x;
  return rest;
};

describe('the benchmark calls the MCP server\'s own tools', () => {
  it.skipIf(!built)('gives the same tool definitions, without `path` (scenarios are inline)', async () => {
    const { TOOLS } = await mcp();
    const { tools } = await loadTools();
    expect(tools.map((t) => t.name)).toEqual([...SIM_TOOLS, 'submit_scenario', 'give_up']);
    for (const name of SIM_TOOLS) {
      const ours = tools.find((t) => t.name === name)!;
      const theirs = TOOLS.find((t: any) => t.name === name);
      expect(ours.description).toBe(theirs.description);
      const { path: _p, scenario: _s, ...rest } = theirs.inputSchema.properties;
      const { scenario: _s2, ...ourRest } = ours.input_schema.properties;
      expect(ourRest).toEqual(rest);
    }
    expect(tools.find((t) => t.name === 'run_scenario')!.input_schema.properties).toHaveProperty('streams');
  });

  it.skipIf(!built)('agrees with the MCP handlers on the grader\'s repro scenarios, call by call', async () => {
    const { handlers } = await mcp();
    const { call } = await loadTools();
    const calls: [string, Record<string, unknown>][] = [
      ['explain_bottleneck', { scenario: eightServers() }],
      ['run_scenario', { scenario: eightServers({ warmup: 1800 }) }],
      ['run_scenario', { scenario: eightServers({ warmup: 1800 }), warmup: 1800 }],
      ['run_scenario', { scenario: eightServers(), streams: 'separate', duration: 900 }],
      ['explain_bottleneck', { scenario: eightServers(), warmup: 600, streams: 'separate' }],
      ['check_scenario', { scenario: island() }],
      ['validate_scenario', { scenario: island() }],
    ];
    for (const [name, args] of calls) {
      const r = await call(name, structuredClone(args));
      expect(r.isError, `${name}: ${r.text}`).toBe(false);
      expect(stable(JSON.parse(r.text)), name).toEqual(stable(await handlers[name](structuredClone(args))));
    }
  }, 60_000);

  it.skipIf(!built)('so the fixes the server has are the benchmark\'s too', async () => {
    const { call } = await loadTools();
    const json = async (name: string, args: Record<string, unknown>) => JSON.parse((await call(name, args)).text);
    // Keeping up: dropped arrivals mean throughput is not set by demand.
    const ex = await json('explain_bottleneck', { scenario: eightServers() });
    expect(ex.keepingUp).toBe(false);
    expect(ex.explanation).toMatch(/not keeping up/);
    expect(ex.explanation).not.toMatch(/set by demand/);
    // The scenario's warmup field changes no figure; the argument measures only after it.
    const field = await json('run_scenario', { scenario: eightServers({ warmup: 1800 }) });
    expect(field.warmup).toBe(0);
    expect(field.kpis).toEqual((await json('run_scenario', { scenario: eightServers() })).kpis);
    const arg = await json('run_scenario', { scenario: eightServers(), warmup: 1800 });
    expect(arg.warmup).toBe(1800);
    expect(arg.kpis.count).toBeLessThan(field.kpis.count * 0.7);
    // Layout checks, and streams.
    const chk = await json('check_scenario', { scenario: island() });
    expect(chk.checks.find((c: any) => c.name === 'reachable')).toMatchObject({ status: 'fail' });
    expect((await json('run_scenario', { scenario: eightServers(), streams: 'separate', duration: 600 })).streams).toBe('separate');
    // Bench-only limits: inline scenarios, runs of at most 2 days.
    expect(await call('run_scenario', { path: 'x.json' })).toMatchObject({ isError: true, text: expect.stringMatching(/give the scenario inline/) });
    expect(await call('run_scenario', { scenario: eightServers(), duration: 3 * 86400 })).toMatchObject({ isError: true, text: expect.stringMatching(/longer than 172800 s/) });
    expect(await call('kpi_series', { scenario: eightServers() })).toMatchObject({ isError: true, text: 'Unknown tool "kpi_series".' });
    expect(await call('run_scenario', { scenario: eightServers(), bogus: 1 })).toMatchObject({ isError: true, text: expect.stringMatching(/bogus: unknown argument/) });
  }, 60_000);
});

describe('the benchmark grader honours the scenario\'s streams', () => {
  it('grades a "separate" scenario with separate streams', () => {
    const spec = { ...eightServers({ duration: 1200 }), streams: 'separate' } as any;
    const direct = (streams: 'shared' | 'separate') => {
      const sim = new Simulation({ seed: 1, dt: spec.dt, streams });
      buildScenario(sim, spec);
      sim.run(1200);
      return sim.metrics.count('out.consumed');
    };
    // The two stream modes give different runs here, so the check can tell them apart.
    expect(direct('separate')).not.toBe(direct('shared'));
    expect(measureRun(spec, 1).counters['out.consumed']).toBe(direct('separate'));
  }, 30_000);
});

describe('surrogate search is guided by expected improvement', () => {
  // A cheap objective with a known optimum: (a − 21)² + (b − 3)² over [−10, 30]².
  // 60 random points come within 0.05 of it with probability about 0.6%; the
  // surrogate gets there on every seed.
  const vars = [
    { name: 'a', path: 'nodes[id=pick].position[0]', min: -10, max: 30 },
    { name: 'b', path: 'nodes[id=pick].position[2]', min: -10, max: 30 },
  ];
  const sphere = (_k: unknown, v: Record<string, unknown>) => ((v.a as number) - 21) ** 2 + ((v.b as number) - 3) ** 2;
  it.each([1, 2, 3])('finds the optimum of a 2-D bowl in 60 runs (seed %i)', (seed) => {
    const r = surrogateSearch(eightServers(), vars, { seeds: [1], duration: 1, budget: 60, seed, objective: sphere });
    expect(r.history).toHaveLength(60);
    expect(r.best.objective.mean).toBeLessThan(0.05);
  }, 60_000);

  it('picks the point of highest expected improvement: a sure small gain over a wide unknown, an unknown over a sure loss', () => {
    // A stand-in surrogate over a ∈ [0, 1] with the best so far at 0 (every run scores 0):
    // a < 0.3 is a sure gain of 1 (EI ≈ 1), 0.3–0.7 is unknown (mean 0, sd 1: EI ≈ 0.40),
    // and from 0.7 a sure loss of 1 (EI ≈ 0). Each search must simulate a < 0.3 next.
    const predict = (u: number[]) => (u[0]! < 0.3 ? { mean: -1, sd: 0.01 } : u[0]! < 0.7 ? { mean: 0, sd: 1 } : { mean: 1, sd: 0.01 });
    const one = [{ name: 'a', path: 'nodes[id=pick].position[0]', min: 0, max: 1 }];
    for (const seed of [1, 2, 3, 4, 5]) {
      const r = surrogateSearch(eightServers(), one, { seeds: [1], duration: 1, budget: 7, initial: 6, seed, objective: () => 0, fit: () => ({ predict }) });
      expect(r.history).toHaveLength(7);
      expect(r.history[6]!.values.a as number, `seed ${seed}`).toBeLessThan(0.3);
    }
  }, 60_000);
});

describe('ScenarioEnv: an invalid action takes the first choice by default', () => {
  it('stepping with an index past the end runs exactly as choice 0 does, and not as the last', () => {
    const play = (pick: (n: number) => number) => {
      const env = new ScenarioEnv(distributionCentreSpec(), { drive: ['forklifts'], horizon: 900 });
      let s = env.reset(1);
      const trace: string[] = [];
      let multi = 0;
      for (let i = 0; i < 200 && s.decisions.length; i++) {
        const d = s.decisions[0]!;
        if (d.available > 1) multi++;
        s = env.step({ [d.id]: pick(d.available) });
        trace.push(`${s.t.toFixed(3)}:${s.reward}`);
      }
      return { trace, multi };
    };
    const first = play(() => 0);
    expect(first.multi).toBeGreaterThan(0);
    expect(play((n) => n + 5).trace).toEqual(first.trace);
    expect(play(() => -1).trace).toEqual(first.trace);
    // The last choice gives another episode, so the check above can tell them apart.
    expect(play((n) => n - 1).trace).not.toEqual(first.trace);
  }, 60_000);
});

describe('the relative change of a paired comparison is the mean difference over the baseline mean', () => {
  const r = (v: number, seed: number) => ({ seed, kpis: [{ name: 'x', value: v }, { name: 'y', value: -v }] });
  it('pairResults: (variant − baseline) / |baseline|, also for a negative baseline', () => {
    const [x, y] = pairResults([r(10, 1), r(20, 2), r(30, 3)], [r(13, 1), r(21, 2), r(35, 3)]);
    // Baseline mean 20, differences 3, 1, 5: mean 3, so +15%. For y the baseline is −20 and the mean difference −3: −15%.
    expect(x!.relative).toBeCloseTo(0.15, 12);
    expect(y!.relative).toBeCloseTo(-0.15, 12);
  });

  it('pairedComparison: the same, from the runs', () => {
    const base = eightServers({ duration: 600 });
    const faster = eightServers({ duration: 600 }) as any;
    faster.nodes[2].processTime = { uniform: [3, 5] };
    const out = pairedComparison(base, faster, { seeds: [1, 2, 3], duration: 600 });
    expect(out.map((x) => x.kpi)).toEqual(['count', 'u']);
    const d = out[1];
    expect(d!.diff.mean).not.toBe(0);
    expect(d!.relative).toBeCloseTo(d!.diff.mean / Math.abs(d!.base.mean), 12);
    expect(d!.relative).toBeCloseTo(d!.variant.mean / d!.base.mean - 1, 9);
  }, 60_000);
});

describe('small checks', () => {
  const line = eightServers({ duration: 60 });
  const cap = [{ name: 'c', path: 'nodes[id=pick].capacity', type: 'int' as const, min: 1, max: 3 }];

  it('a NaN or infinite reward weight is named as such, not as null', () => {
    const env = (reward: unknown) => () => new ScenarioEnv(distributionCentreSpec(), { drive: ['forklifts'], reward: reward as never });
    expect(env({ perSecond: Number.NaN })).toThrow('reward.perSecond must be a finite number (got NaN)');
    expect(env({ counters: { 'out.consumed': Number.POSITIVE_INFINITY } })).toThrow(/must be a finite number \(got Infinity\)/);
    expect(env({ perSecond: 'x' })).toThrow('(got "x")');
  });

  it('evaluateBatch checks level up front, also with one seed', () => {
    expect(() => evaluateBatch(line, cap, [[1]], { seeds: [1], level: 0.97 })).toThrow('evaluateBatch: level must be 0.9, 0.95 or 0.99, not 0.97');
    expect(() => evaluateBatch(line, cap, [[1]], { seeds: [1, 2], level: 0.97 })).toThrow(/^evaluateBatch: level/);
    expect(evaluateBatch(line, cap, [[1]], { seeds: [1, 2], level: 0.9 })[0]!.objective.level).toBe(0.9);
  });

  it('an objective named after an Object.prototype member is no KPI', () => {
    for (const name of ['toString', 'constructor', 'hasOwnProperty'])
      expect(() => evaluateBatch(line, cap, [[1]], { seeds: [1], objective: name })).toThrow(`evaluateBatch: no KPI "${name}" (KPIs: count, u)`);
  });

  it('a variable path can\'t set a list\'s length (or any other non-index key in a list)', () => {
    expect(() => applyVariables(line, [{ name: 'c', path: 'nodes.length', type: 'int', min: 1, max: 3 }], [1])).toThrow('nodes.length: "length" is not an index into a list');
    expect(() => applyVariables(line, [{ name: 'c', path: 'kpis.foo.name', type: 'choice', choices: ['a'] }], [0])).toThrow(/"foo" is not an index into a list/);
    // Indexes still work, written either way.
    const s = applyVariables(line, [{ name: 'x', path: 'nodes.2.capacity', type: 'int', min: 1, max: 9 }, { name: 'y', path: 'nodes[0].interval.exp', min: 1, max: 9 }], [4, 5]) as any;
    expect(s.nodes[2].capacity).toBe(4);
    expect(s.nodes[0].interval.exp).toBe(5);
    expect(s.nodes).toHaveLength(4);
  });
});
