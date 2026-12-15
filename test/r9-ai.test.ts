// Fixes from the ninth grading of the AI area: the benchmark budget under
// concurrency (in-flight reservations, attempts cut short and their cost), a
// choice variable given by name outside its choices, ScenarioEnv.step all or
// nothing, pairResults with a seed that isn't a number, and tests for
// `maximize` in surrogateSearch and optimize, shared in-flight model calls
// and the default reward's reject sink.
import { describe, expect, it } from 'vitest';
import { ScenarioEnv, applyVariables, defaultRewardCounters, evaluateBatch, languageModelDecider, optimize, surrogateSearch, type DecisionRequest } from '../src/ai/index.js';
import { Simulation } from '../src/core/index.js';
import { buildScenario, pairResults } from '../src/scenario/index.js';
import { TASKS } from '../bench/agents/tasks.js';
import { markdown, runBench, type Provider, type Turn } from '../bench/agents/runner.js';
import { mockProvider } from '../bench/agents/providers/mock.js';
import { distFresh } from './helpers/dist.js';

const mod = (m: string) => import(m) as Promise<any>;
const { spawn } = await mod('node:child_process');
const { createInterface } = await mod('node:readline');
const node = (globalThis as any).process.execPath as string;

// runBench loads the MCP server's tools, and openflow3d-env runs the built library.
const built = distFresh();

const task = (id: string) => {
  const t = TASKS.find((x) => x.id === id);
  if (!t) throw new Error(`no task ${id}`);
  return t;
};

const queue = {
  version: 1,
  duration: 600,
  nodes: [
    { type: 'source', id: 'in', output: 'pick', interval: { exp: 60 } },
    { type: 'station', id: 'pick', position: [0, 0.8, 0], capacity: 1, processTime: { exp: 50 }, output: 'out' },
    { type: 'sink', id: 'out' },
  ],
  kpis: [{ name: 'Served', count: 'out.consumed' }],
};

describe('benchmark budget', () => {
  /**
   * A provider whose every request costs exactly its reserved estimate
   * (no input price, `maxTokens` of output), answers after a short wait, and
   * records how many requests were in flight at once. Each attempt makes
   * `turns` requests: text only until the last, which gives up.
   */
  const metered = (turns: number) => {
    let inFlight = 0;
    let peak = 0;
    const p: Provider = {
      name: 'metered',
      model: 'metered',
      price: { input: 0, output: 10, cacheRead: 0, cacheWrite: 0 },
      async complete(req) {
        inFlight++;
        peak = Math.max(peak, inFlight);
        await new Promise((r) => setTimeout(r, 15));
        inFlight--;
        const n = req.messages.filter((m) => m.role === 'assistant').length + 1;
        const usage = { input: 0, output: req.maxTokens, cacheRead: 0, cacheWrite: 0 };
        if (n < turns) return { content: [{ type: 'text', text: 'Thinking.' }], stopReason: 'end_turn', usage } satisfies Turn;
        return { content: [{ type: 'tool_use', id: `u${n}`, name: 'give_up', input: { reason: 'test' } }], stopReason: 'tool_use', usage } satisfies Turn;
      },
    };
    return { p, peak: () => peak };
  };
  const one = [task('single-station')];
  // 1000 output tokens at $10 a million: every request is estimated, and costs, $0.01.

  it.skipIf(!built)('runs attempts at once only while the money left covers the worst case of all of them', async () => {
    // toolCap 1: at most 5 requests an attempt, so an attempt could cost $0.05; $0.1 covers two at once.
    const tight = metered(1);
    const r = await runBench(one, tight.p, { tries: 10, maxUsd: 0.1, maxTokens: 1000, toolCap: 1, concurrency: 4 });
    expect(tight.peak()).toBe(2);
    expect(r.summary.costUsd).toBeLessThanOrEqual(0.1 + 1e-12);
    expect(r.summary.costUsd).toBeCloseTo(0.01 * r.attempts.length, 10);
    expect(r.attempts.length).toBeGreaterThanOrEqual(9);
    // With room for all four, four run at once.
    const roomy = metered(1);
    await runBench(one, roomy.p, { tries: 8, maxUsd: 10, maxTokens: 1000, toolCap: 1, concurrency: 4 });
    expect(roomy.peak()).toBe(4);
  });

  it.skipIf(!built)('a stop counts the cost of an attempt cut short, and concurrency finishes as many attempts as one at a time', async () => {
    const results = [];
    for (const concurrency of [1, 2, 4]) {
      const r = await runBench(one, metered(2).p, { tries: 4, maxUsd: 0.035, maxTokens: 1000, concurrency });
      const finished = r.attempts.reduce((x, a) => x + a.costUsd, 0);
      const cut = r.summary.unfinished.reduce((x, u) => x + u.costUsd, 0);
      // The reported cost is everything spent: three requests of $0.01.
      expect(r.summary.costUsd, `concurrency ${concurrency}`).toBeCloseTo(0.03, 10);
      expect(finished + cut).toBeCloseTo(r.summary.costUsd, 10);
      expect(r.attempts.length, `concurrency ${concurrency}`).toBe(1);
      expect(r.summary.unfinished.map((u) => [u.turns, u.costUsd.toFixed(4)])).toEqual([[1, '0.0100']]);
      expect(r.summary.stopped).toMatch(/\$0\.0300 spent in all, \$0\.0100 of it on 1 attempt cut short/);
      expect(markdown(r)).toMatch(/Estimated cost \$0\.03, of which \$0\.01 on 1 attempt cut short/);
      results.push(r.attempts.length);
    }
    expect(new Set(results).size).toBe(1);
  });

  it.skipIf(!built)('the mock run at --max-usd 0.3 finishes as many attempts at concurrency 4 as at 1', async () => {
    const tasks = TASKS.slice(0, 3);
    const serial = await runBench(tasks, mockProvider(), { tries: 2, maxUsd: 0.3, concurrency: 1 });
    const parallel = await runBench(tasks, mockProvider(), { tries: 2, maxUsd: 0.3, concurrency: 4 });
    expect(serial.attempts.length).toBeGreaterThan(0);
    expect(parallel.attempts.length).toBeGreaterThanOrEqual(serial.attempts.length);
    for (const r of [serial, parallel]) {
      expect(r.summary.costUsd).toBeLessThanOrEqual(0.3);
      expect(r.attempts.reduce((x, a) => x + a.costUsd, 0) + r.summary.unfinished.reduce((x, u) => x + u.costUsd, 0)).toBeCloseTo(r.summary.costUsd, 10);
    }
  }, 60_000);
});

describe('a choice variable by name', () => {
  const vars = [{ name: 'p', path: 'nodes[id=pick].processTime', type: 'choice' as const, choices: [{ exp: 10 }, { exp: 20 }] }];
  it('takes one of its choices or an index, and refuses any other value, naming the variable and its choices', () => {
    expect((applyVariables(queue, vars, { p: { exp: 20 } }) as any).nodes[1].processTime).toEqual({ exp: 20 });
    expect((applyVariables(queue, vars, { p: 0 }) as any).nodes[1].processTime).toEqual({ exp: 10 });
    expect(() => applyVariables(queue, vars, { p: { exp: 30 } })).toThrow(/p: \{"exp":30\} is not one of its choices \[\{"exp":10\},\{"exp":20\}\]/);
    expect(() => applyVariables(queue, vars, [{ exp: 30 }] as any)).toThrow(/p: \{"exp":30\} is not one of its choices/);
    expect(() => evaluateBatch(queue, vars, [{ p: { exp: 30 } }], { seeds: [1], duration: 60 })).toThrow(/evaluateBatch: candidates\[0\]: p: \{"exp":30\} is not one of its choices/);
  });
  it('an int or float variable takes only a number', () => {
    const c = [{ name: 'c', path: 'nodes[id=pick].capacity', type: 'int' as const, min: 1, max: 3 }];
    expect(() => applyVariables(queue, c, { c: { exp: 2 } })).toThrow(/c: takes a number \(int\), not \{"exp":2\}/);
    expect(() => applyVariables(queue, c, { c: '2' })).toThrow(/c: takes a number \(int\), not "2"/);
  });
  it.skipIf(!built)('openflow3d-env evaluate refuses a value outside the choices', async () => {
    const p = spawn(node, [new URL('../bin/openflow3d-env.mjs', import.meta.url).pathname], { stdio: ['pipe', 'pipe', 'inherit'] });
    const lines = createInterface({ input: p.stdout });
    const reply = new Promise<any>((resolve) => lines.once('line', (l: string) => resolve(JSON.parse(l))));
    const variables = [{ name: 'p', path: 'nodes[id=pick].processTime.exp', type: 'choice', choices: [50, 60] }];
    p.stdin.write(`${JSON.stringify({ id: 1, method: 'evaluate', params: { scenario: queue, variables, candidates: [{ p: { exp: 5000 } }, { p: 50 }], seeds: [1], duration: 60 } })}\n`);
    const m = await reply;
    p.kill();
    expect(m.result).toBeUndefined();
    expect(m.error.message).toMatch(/candidates\[0\]: p: \{"exp":5000\} is not one of its choices \[50,60\]/);
  }, 30_000);
});

describe('ScenarioEnv.step is all or nothing', () => {
  it('a malformed raw answer answers none of the decisions', () => {
    const env = new ScenarioEnv(task('crew-four-stations').reference, { drive: ['crew'], horizon: 1800 });
    let s = env.reset(1);
    for (let i = 0; i < 200 && s.decisions.length < 2 && !s.truncated; i++) s = env.step({ [s.decisions[0]!.id]: 0 });
    const ids = s.decisions.map((d) => d.id);
    expect(ids.length).toBeGreaterThanOrEqual(2);
    const [a, b] = ids as [number, number];
    expect(() => env.step({ [a]: 0, [b]: 'bogus' as any })).toThrow(new RegExp(`Decision ${b} .*malformed answer "bogus"`));
    expect(env.decisions().map((d) => d.id)).toEqual(ids);
    // The same call, corrected, still works: decision a was not answered.
    expect(() => env.step({ [a]: 0, [b]: 0 })).not.toThrow();
  });
});

describe('pairResults', () => {
  it('says a seed must be a number', () => {
    const r = (v: number) => ({ seed: '1', kpis: [{ name: 'x', value: v }] });
    expect(() => pairResults([r(1)], [r(2)])).toThrow(/pairResults: a seed must be a number, not "1"/);
  });
});

describe('maximize', () => {
  // The objective is the variable itself: the best is c = 1 minimising, c = 5 maximising.
  const c = [{ name: 'c', path: 'nodes[id=pick].capacity', type: 'int' as const, min: 1, max: 5 }];
  const objective = (_k: Record<string, number>, v: Record<string, unknown>) => v.c as number;
  it('surrogateSearch finds the largest objective with maximize and the smallest without', () => {
    const up = surrogateSearch(queue, c, { seeds: [1], duration: 1, budget: 12, seed: 1, objective, maximize: true });
    const down = surrogateSearch(queue, c, { seeds: [1], duration: 1, budget: 12, seed: 1, objective });
    expect(up.best.values.c).toBe(5);
    expect(down.best.values.c).toBe(1);
  });
  it('optimize finds the largest objective with maximize and the smallest without', () => {
    const up = optimize(queue, c, { seeds: [1], duration: 1, budget: 20, seed: 1, objective, maximize: true });
    const down = optimize(queue, c, { seeds: [1], duration: 1, budget: 20, seed: 1, objective });
    expect(up.best.values.c).toBe(5);
    expect(down.best.values.c).toBe(1);
  });
});

describe('language-model decider', () => {
  it('identical prompts asked at once share one call', async () => {
    let calls = 0;
    const waiting: ((s: string) => void)[] = [];
    const answer = (s: string) => waiting.splice(0).forEach((r) => r(s));
    const model = {
      name: 'fake/1',
      complete: () => {
        calls++;
        return new Promise<string>((r) => waiting.push(r));
      },
    };
    const llm = languageModelDecider({ model });
    const req = (): DecisionRequest => ({ id: 1, t: 5, owner: 'rel', point: 'station', view: { line: { sku: 'a', order: 1, waited: 0 }, stations: [{ id: 's1', assigned: 0 }] } }) as DecisionRequest;
    const both = Promise.all([llm.decide(req()), llm.decide(req())]);
    await new Promise((r) => setTimeout(r, 0));
    answer('{"station": "s1"}');
    expect(await both).toEqual(['s1', 's1']);
    expect(calls).toBe(1);
  });
});

describe('default reward', () => {
  it("counts a sorter's reject sink like any other sink", () => {
    const spec = task('sorter-reject').reference;
    const sim = new Simulation({ seed: 1 });
    const b = buildScenario(sim, spec);
    const counters = defaultRewardCounters(b);
    expect(counters['reject.consumed']).toBe(1);
    expect(Object.keys(counters).sort()).toEqual(['d1.consumed', 'd2.consumed', 'd3.consumed', 'reject.consumed']);
    sim.run(1800);
    expect(sim.metrics.count('reject.consumed')).toBeGreaterThan(0);
  });
});
