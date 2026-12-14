// Round-7 fixes from the seventh independent grading of the AI phases: the
// shifting-bottleneck method counts a multi-server station by its capacity in
// use (so explain_bottleneck names the full single server, not an 8-server
// station a third used), an offline replay of a warm-started language-model run
// is exact, ScenarioEnv reports choices cut off past maxChoices, pairResults
// refuses a mix of seeded and unseeded results, int variables need whole
// bounds, the benchmark CLI refuses unknown flags and task ids, and its Wilson
// intervals are clustered by task. Also tests for mutants that survived the
// grader's runs: a replay that diverges on time alone, the first-on-a-tie
// rule of scoring policies, and the units of the GP leave-one-out error.
import { describe, expect, it } from 'vitest';
import { distributionCentreSpec } from '../examples/scenarios/distribution-centre.js';
import { DivergenceError, ReplayCursor, ScenarioEnv, applyVariables, fitGaussianProcess, languageModelDecider, optimize, surrogateSearch, type DecisionRequest } from '../src/ai/index.js';
import { ShiftingBottleneck, Simulation, Station, linearPolicy, markBusy, scoringPolicy, utilisationReport } from '../src/core/index.js';
import { buildScenario, pairResults } from '../src/scenario/index.js';
import { clusteredWilson, rates, wilson, type Attempt } from '../bench/agents/runner.js';
import { distFresh } from './helpers/dist.js';
import { runNode } from './helpers/spawn.js';

const mod = (m: string) => import(m) as Promise<any>;
const { existsSync } = await mod('node:fs');
const { fileURLToPath } = await mod('node:url');
const proc = (globalThis as any).process;
const root = fileURLToPath(new URL('..', import.meta.url));
const built = distFresh();
const mcp = () => import('../bin/mcp-tools.mjs' as string) as Promise<any>;
const tsxCli = ((): string | null => {
  const api = proc.env.OF3D_TSX ? new URL(proc.env.OF3D_TSX) : new URL('../node_modules/tsx/dist/esm/api/index.mjs', import.meta.url);
  const cli = fileURLToPath(new URL('../../cli.mjs', api));
  return existsSync(cli) ? cli : null;
})();

// The grader's line: an 8-server station about a third used, then a single server about 80% used.
const line = {
  version: 1,
  dt: 0.5,
  duration: 8 * 3600,
  nodes: [
    { type: 'source', id: 'in', output: 'big', interval: { exp: 60 } },
    { type: 'station', id: 'big', position: [0, 0.8, 0], capacity: 8, processTime: { exp: 150 }, output: 'small' },
    { type: 'station', id: 'small', position: [5, 0.8, 0], capacity: 1, processTime: { exp: 50 }, output: 'out' },
    { type: 'sink', id: 'out' },
  ],
  kpis: [{ name: 'Throughput', rate: 'out.consumed' }],
};

describe('shifting bottleneck with multi-server stations', () => {
  it('counts a station of several servers by its capacity in use, so the full single server is the bottleneck', () => {
    const sim = new Simulation({ seed: 1, dt: 0.5 });
    const b = buildScenario(sim, line as never);
    const sb = new ShiftingBottleneck(sim, { interval: 60 });
    const m = markBusy(sim);
    sim.run(8 * 3600);
    // utilisationReport keeps "busy while any server works": big looks busier than small.
    const u = Object.fromEntries(utilisationReport(sim, m).map((x) => [x.id, x.busy]));
    expect(u.big).toBeGreaterThan(u.small!);
    // Its capacity in use is about a third.
    const big = b.nodes.get('big') as Station;
    expect(big.serverBusyTime() / (8 * sim.time)).toBeGreaterThan(0.25);
    expect(big.serverBusyTime() / (8 * sim.time)).toBeLessThan(0.4);
    const shares = sb.shares();
    expect(shares[0]!.id).toBe('small');
    expect(shares.find((s) => s.id === 'big')?.total ?? 0).toBeLessThan(0.02);
  });

  it('a single-server station counts the same as before: server-seconds equal busy time', () => {
    const sim = new Simulation({ seed: 3, dt: 0.5 });
    const b = buildScenario(sim, line as never);
    sim.run(3600);
    const small = b.nodes.get('small') as Station;
    expect(small.serverBusyTime()).toBeCloseTo(small.busy.busyTime(sim.time), 6);
    // And a multi-server station: at most capacity × time, at least its any-busy time.
    const big = b.nodes.get('big') as Station;
    expect(big.serverBusyTime()).toBeGreaterThanOrEqual(big.busy.busyTime(sim.time) - 1e-6);
    expect(big.serverBusyTime()).toBeLessThanOrEqual(8 * sim.time);
  });

  it.skipIf(!built)('explain_bottleneck (the MCP tool) names the single server, with the 8-server station\'s capacity in use', async () => {
    const { handlers } = await mcp();
    const r = await handlers.explain_bottleneck({ scenario: line, seed: 1 });
    expect(r.bottlenecks[0].id).toBe('small');
    expect(r.explanation).toMatch(/^small was the bottleneck/);
    expect(r.explanation).not.toMatch(/^big/);
    const big = r.bottlenecks.find((x: { id: string }) => x.id === 'big');
    if (big) expect(big.busy).toBeLessThan(0.4);
    if (/Next: big/.test(r.explanation)) expect(r.explanation).toMatch(/Next: big \(\d+% of the time, \d+% of its capacity in use\)/);
  }, 60_000);
});

const station = (id: number, t: number): DecisionRequest => ({ id, t, owner: 'rel', point: 'station', view: { line: { sku: 'a', order: id, waited: 0 }, stations: [{ id: 's1', assigned: 0 }] } }) as DecisionRequest;
const noCalls = { name: 'fake/1', complete: (): string => { throw new Error('an offline replay must not call the model'); } };

describe('language-model replay after a warm start', () => {
  it('an offline replay of a run warm-started from an earlier cache repeats that run exactly', async () => {
    let n = 0;
    const model = { name: 'fake/1', complete: () => (++n === 1 ? Promise.reject(new Error('429')) : '{"station": "s1"}') };
    const run1 = languageModelDecider({ model, shareKey: () => 'same' });
    const a1 = [];
    for (let i = 0; i < 3; i++) a1.push(await run1.decide(station(i, i)));
    expect(a1).toEqual([undefined, 's1', 's1']);
    const saved = JSON.parse(JSON.stringify(run1.cache));
    const before = JSON.stringify(saved);
    const run2 = languageModelDecider({ model, shareKey: () => 'same', cache: saved });
    const a2 = [];
    for (let i = 0; i < 3; i++) a2.push(await run2.decide(station(i, i)));
    expect(a2).toEqual(['s1', 's1', 's1']);
    // The cache passed in is not changed; run2's own cache has no fallbacks.
    expect(JSON.stringify(saved)).toBe(before);
    expect(Object.keys(run2.cache).some((k) => k.endsWith(':fallbacks'))).toBe(false);
    const replay = languageModelDecider({ model: noCalls, shareKey: () => 'same', offline: true, cache: JSON.parse(JSON.stringify(run2.cache)) });
    const a3 = [];
    for (let i = 0; i < 3; i++) a3.push(await replay.decide(station(i, i)));
    expect(a3).toEqual(a2);
    // The offline replay of run 1 still repeats run 1.
    const replay1 = languageModelDecider({ model: noCalls, shareKey: () => 'same', offline: true, cache: saved });
    const a4 = [];
    for (let i = 0; i < 3; i++) a4.push(await replay1.decide(station(i, i)));
    expect(a4).toEqual(a1);
  });

  it('an offline miss does not write into the saved cache', async () => {
    const saved: Record<string, string> = {};
    const llm = languageModelDecider({ model: noCalls, offline: true, cache: saved });
    expect(await llm.decide(station(1, 1))).toBeUndefined();
    expect(saved).toEqual({});
  });
});

describe('ScenarioEnv choices past maxChoices', () => {
  it('reports how many real choices each decision had, and warns once that some were cut off', () => {
    const env = new ScenarioEnv(distributionCentreSpec(), { drive: ['forklifts'], horizon: 1800, maxChoices: 1 });
    let s = env.reset(1);
    let most = 0;
    for (let i = 0; i < 300 && !s.truncated; i++) {
      const d = s.decisions[0]!;
      expect(d.choices.length).toBe(1);
      expect(d.available).toBeGreaterThanOrEqual(1);
      most = Math.max(most, d.available);
      s = env.step({ [d.id]: 0 });
    }
    expect(most).toBeGreaterThan(1);
    const cut = env.sim.warnings.filter((w) => /more choices than maxChoices \(1\)/.test(w));
    expect(cut).toHaveLength(1);
    expect(cut[0]).toMatch(/forklifts/);
  });

  it('with room for every choice, nothing is cut and nothing is warned', () => {
    const env = new ScenarioEnv(distributionCentreSpec(), { drive: ['forklifts'], horizon: 900, maxChoices: 4096 });
    let s = env.reset(1);
    for (let i = 0; i < 100 && !s.truncated; i++) {
      const d = s.decisions[0]!;
      expect(d.available).toBe(d.choices.length);
      s = env.step({ [d.id]: 0 });
    }
    expect(env.sim.warnings.filter((w) => /maxChoices/.test(w))).toEqual([]);
  });
});

describe('pairResults with some seeds missing', () => {
  const r = (v: number, seed?: number) => ({ kpis: [{ name: 'x', value: v }], ...(seed === undefined ? {} : { seed }) });
  it('refuses a mix of seeded and unseeded results instead of pairing them by position', () => {
    expect(() => pairResults([r(10, 1), r(20, 2), r(30, 3)], [r(31, 3), r(21, 2), r(11)])).toThrow(/pairResults: some results have a seed and some do not/);
    expect(() => pairResults([r(10, 1), r(20)], [r(11, 1), r(21, 2)])).toThrow(/some results have a seed/);
  });
  it('all seeded pairs by seed; none seeded pairs by position', () => {
    expect(pairResults([r(10, 1), r(20, 2), r(30, 3)], [r(31, 3), r(21, 2), r(11, 1)])[0]!.diff.mean).toBeCloseTo(1, 12);
    expect(pairResults([r(10), r(20)], [r(11), r(21)])[0]!.diff.mean).toBeCloseTo(1, 12);
  });
});

describe('int variables need whole-number bounds', () => {
  const queue = {
    version: 1,
    dt: 0.5,
    nodes: [
      { type: 'source', id: 'in', output: 'c', interval: { exp: 60 } },
      { type: 'station', id: 'c', position: [0, 0.8, 0], capacity: 1, processTime: { exp: 50 }, output: 'out' },
      { type: 'sink', id: 'out' },
    ],
    kpis: [{ name: 'Served', rate: 'out.consumed' }],
  };
  const v = (min: number, max: number) => [{ name: 'c', path: 'nodes[id=c].capacity', type: 'int' as const, min, max }];
  it('optimize, surrogateSearch and applyVariables refuse non-whole bounds, naming the variable and a whole bound', () => {
    expect(() => optimize(queue, v(1, 2.5), { seeds: [1], duration: 60, budget: 4 })).toThrow(/c: an int variable needs whole-number bounds; max is 2\.5 \(use 2\)/);
    expect(() => surrogateSearch(queue, v(0.4, 3), { seeds: [1], duration: 60, budget: 10 })).toThrow(/c: an int variable needs whole-number bounds; min is 0\.4 \(use 1\)/);
    expect(() => applyVariables(queue, v(0.4, 3), [0.4])).toThrow(/min is 0\.4/);
  });
  it('whole bounds still work', () => {
    const s = applyVariables(queue, v(1, 3), [2.4]) as typeof queue;
    expect((s.nodes[1] as { capacity: number }).capacity).toBe(2);
    const o = optimize(queue, v(1, 3), { seeds: [1], duration: 600, budget: 6, objective: 'Served', maximize: true });
    expect([1, 2, 3]).toContain(o.best.values.c);
  });
});

describe('benchmark command line', () => {
  const cli = fileURLToPath(new URL('../bench/agents/cli.ts', import.meta.url));
  const run = (args: string[]) => runNode([tsxCli!, cli, ...args], { cwd: root, timeout: 60_000 });
  it.skipIf(!tsxCli)('refuses an unknown flag before any run, so a misspelt --max-usd never runs with the default budget', async () => {
    const r = await run(['--provider', 'mock', '--tasks', 'single-station', '--tries', '1', '--maxusd', '0.01']);
    expect(r.code).toBe(1);
    expect(r.err).toMatch(/Unknown option --maxusd \(did you mean --max-usd\?\)/);
    expect(r.out).not.toMatch(/tasks ×/);
  }, 70_000);
  it.skipIf(!tsxCli)('refuses a task id or category that names nothing, even beside one that does', async () => {
    const r = await run(['--provider', 'mock', '--tasks', 'single-station,nosuchtask', '--tries', '1']);
    expect(r.code).toBe(1);
    expect(r.err).toMatch(/--tasks: no task or category "nosuchtask" \(see --list\)/);
    expect(r.out).not.toMatch(/tasks ×/);
  }, 70_000);
});

describe('benchmark intervals clustered by task', () => {
  const at = (task: string, outcome: Attempt['outcome']) => ({ task, outcome }) as Attempt;
  it('tries that always agree within a task count as one attempt per task', () => {
    // 10 tasks × 3 tries: 5 tasks right every time, 5 wrong every time.
    const list = Array.from({ length: 10 }, (_, t) => Array.from({ length: 3 }, () => at(`t${t}`, t < 5 ? 'correct' : 'caught'))).flat();
    const c = rates(list).rates.correct;
    const w = wilson(5, 10);
    expect(c.rate).toBe(0.5);
    expect(c.low).toBeCloseTo(w.low, 9);
    expect(c.high).toBeCloseTo(w.high, 9);
    // Pooled as 30 independent attempts the interval would be far too narrow.
    expect(c.high - c.low).toBeGreaterThan(wilson(15, 30).high - wilson(15, 30).low + 0.1);
  });
  it('all right counts one per task; one try per task is plain Wilson; one task is plain Wilson over its tries', () => {
    const all = Array.from({ length: 30 }, (_, i) => at(`t${i % 10}`, 'correct'));
    expect(rates(all).rates.correct.low).toBeCloseTo(wilson(10, 10).low, 9);
    const once = Array.from({ length: 30 }, (_, i) => at(`t${i}`, i < 12 ? 'correct' : 'silent'));
    expect(rates(once).rates.correct.low).toBeCloseTo(wilson(12, 30).low, 9);
    expect(clusteredWilson([[2, 3]]).low).toBeCloseTo(wilson(2, 3).low, 12);
  });
  it('never narrower than independent attempts', () => {
    // Tries spread evenly over tasks (each task 2 of 3): no extra spread, capped at the plain interval.
    const list = Array.from({ length: 10 }, (_, t) => [at(`t${t}`, 'correct'), at(`t${t}`, 'correct'), at(`t${t}`, 'caught')]).flat();
    const c = rates(list).rates.correct;
    expect(c.low).toBeCloseTo(wilson(20, 30).low, 9);
  });
});

describe('replay diverging on time alone', () => {
  it('throws when the decision, owner and observation match but the time differs', () => {
    const log = { version: 1 as const, records: [{ t: 10, owner: 'amr', point: 'assign', obs: 'x', answer: null }] };
    const ok = new ReplayCursor(JSON.parse(JSON.stringify(log)));
    expect(() => ok.next({ sim: { time: 10 }, owner: 'amr', point: 'assign' } as never, 'x')).not.toThrow();
    const late = new ReplayCursor(JSON.parse(JSON.stringify(log)));
    let e: unknown;
    try {
      late.next({ sim: { time: 10.5 }, owner: 'amr', point: 'assign' } as never, 'x');
    } catch (x) {
      e = x;
    }
    expect(e).toBeInstanceOf(DivergenceError);
    expect((e as Error).message).toMatch(/Replay diverged at decision 0 \(t=10\.50 s, amr\.assign\): recorded at t=10\.00 s/);
  });
});

describe('scoring policies take the first choice on a tie', () => {
  const obs = { line: { sku: 'a', order: { id: 'o1', createdAt: 0 } }, stations: ['s1', 's2', 's3'].map((id) => ({ station: { id }, assigned: 0 })) };
  const ctx = { sim: { time: 5 } } as never;
  it('equal scores, all-NaN scores and zero weights all give the first station', () => {
    expect(scoringPolicy('release', () => 1).station!(obs as never, ctx)).toBe('s1');
    expect(scoringPolicy('release', () => Number.NaN).station!(obs as never, ctx)).toBe('s1');
    expect((linearPolicy('release', [0]) as { station: (o: never, c: never) => unknown }).station(obs as never, ctx)).toBe('s1');
    // A strictly higher score later still wins.
    let i = 0;
    expect(scoringPolicy('release', () => (i++ === 2 ? 2 : 1)).station!(obs as never, ctx)).toBe('s3');
  });
});

describe('GP leave-one-out error is in the units of y', () => {
  it('scales with y: 1000 × the values gives 1000 × the error', () => {
    const X = [[0], [0.2], [0.4], [0.6], [0.8], [1]];
    const y = [0.1, 0.5, 0.2, 0.9, 0.4, 0.7];
    const a = fitGaussianProcess(X, y);
    const b = fitGaussianProcess(X, y.map((v) => 1000 * v));
    expect(a.looRmse).toBeGreaterThan(0);
    expect(b.looRmse / a.looRmse).toBeCloseTo(1000, 6);
    // Shifting y moves no residual.
    expect(fitGaussianProcess(X, y.map((v) => v + 50)).looRmse).toBeCloseTo(a.looRmse, 9);
  });
});

describe('ScenarioEnv.step with a bad decision id', () => {
  it('answers none of the decisions, not the ones before the bad id', () => {
    const env = new ScenarioEnv(distributionCentreSpec(), { drive: ['forklifts'], horizon: 900 });
    const s = env.reset(1);
    const d = s.decisions[0]!;
    expect(() => env.step({ [d.id]: 0, 99999: 0 })).toThrow(/No waiting decision 99999/);
    // The good one is still waiting.
    expect(env.decisions().map((x) => x.id)).toContain(d.id);
    expect(() => env.step({ [d.id]: 0 })).not.toThrow();
  });
});

describe('surrogateSearch names itself', () => {
  const q = { version: 1, dt: 0.5, nodes: [{ type: 'source', id: 'in', output: 'out', interval: { exp: 60 } }, { type: 'sink', id: 'out' }], kpis: [{ name: 'Served', rate: 'out.consumed' }] };
  const v = [{ name: 'r', path: 'nodes[id=in].interval.exp', min: 30, max: 90 }];
  it('in errors about seeds and maximize, not as evaluateBatch', () => {
    expect(() => surrogateSearch(q, v, { seeds: 'abc' as never, budget: 10 })).toThrow(/^surrogateSearch: seeds must list at least one seed/);
    expect(() => surrogateSearch(q, v, { seeds: [1, 1], budget: 10 })).toThrow(/^surrogateSearch: seed 1 is given twice/);
    expect(() => surrogateSearch(q, v, { seeds: [1], budget: 10, maximize: 'yes' as never })).toThrow(/^surrogateSearch: maximize must be true or false \(got "yes"\)/);
  });
});
