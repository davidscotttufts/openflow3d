// Round-6 AI fixes: exact offline replay of a language-model run that fell
// back (F1), option checks (F2), ScenarioEnv before reset() (F3), and tests
// for behaviour no test pinned (reward.perSecond, a significant negative
// paired difference, an offline miss, the agents' tie-break).
import { describe, expect, it } from 'vitest';
import { corridorScenario } from '../bench/dispatch.js';
import { distributionCentreSpec } from '../examples/scenarios/distribution-centre.js';
import {
  type DecisionAnswer,
  DecisionDriver,
  type DecisionRequest,
  ScenarioEnv,
  evaluateBatch,
  fitGaussianProcess,
  fleetAgents,
  languageModelDecider,
  parseDecision,
  runDecisions,
  surrogateSearch,
} from '../src/ai/index.js';
import { Simulation } from '../src/core/index.js';
import { assertScenario, buildScenario, pairResults } from '../src/scenario/index.js';
import { distFresh } from './helpers/dist.js';

const mod = (m: string) => import(m) as Promise<any>;
const { spawn } = await mod('node:child_process');
const { createInterface } = await mod('node:readline');
const node = (globalThis as any).process.execPath as string;
const built = distFresh();

const station = (id: number, t: number): DecisionRequest => ({ id, t, owner: 'rel', point: 'station', view: { line: { sku: 'a', order: id, waited: 0 }, stations: [{ id: 's1', assigned: 0 }] } }) as DecisionRequest;
const noCalls = { name: 'fake/1', complete: (): string => { throw new Error('an offline replay must not call the model'); } };

describe('languageModelDecider: an offline replay repeats fallbacks exactly', () => {
  it('a shared key that failed first, then got an answer, falls back at the same decision on replay', async () => {
    let n = 0;
    const model = { name: 'fake/1', complete: () => (++n === 1 ? Promise.reject(new Error('429')) : '{"station": "s1"}') };
    const live = languageModelDecider({ model, shareKey: () => 'same' });
    const first: DecisionAnswer[] = [];
    for (let i = 0; i < 4; i++) first.push(await live.decide(station(i, i)));
    expect(first).toEqual([undefined, 's1', 's1', 's1']);
    // The cache round-trips through JSON, as a saved run does.
    const replay = languageModelDecider({ model: noCalls, shareKey: () => 'same', offline: true, cache: JSON.parse(JSON.stringify(live.cache)) });
    const again: DecisionAnswer[] = [];
    for (let i = 0; i < 4; i++) again.push(await replay.decide(station(i, i)));
    expect(again).toEqual(first);
    expect(replay.stats).toMatchObject({ calls: 0, fallbacks: 1, cacheHits: 3 });
    // Replaying the replay's own cache is exact too: the count isn't added twice.
    expect(replay.cache).toEqual(live.cache);
  });

  it('a key over maxCallsPerSimHour in one hour and answered in the next falls back in the first hour on replay', async () => {
    const model = { name: 'fake/1', complete: (p: string) => `{"station": "s1"} ${p.length}` };
    // One call per simulated hour: "b" is over budget in hour 0 and called in hour 1.
    const opts = { shareKey: (r: DecisionRequest) => (r.id === 0 ? 'a' : 'b'), maxCallsPerSimHour: 1 };
    const live = languageModelDecider({ model, ...opts });
    const reqs = [station(0, 10), station(1, 20), station(2, 3700), station(3, 3800)];
    const first: DecisionAnswer[] = [];
    for (const r of reqs) first.push(await live.decide(r));
    expect(first).toEqual(['s1', undefined, 's1', 's1']);
    const replay = languageModelDecider({ model: noCalls, ...opts, offline: true, cache: { ...live.cache } });
    const again: DecisionAnswer[] = [];
    for (const r of reqs) again.push(await replay.decide(r));
    expect(again).toEqual(first);
  });

  it('the grader repro: corridor, seed 3, 600 s, a shared key whose first call fails; the replay has the same decisions and KPIs', async () => {
    const run = async (llmOpts: Parameters<typeof languageModelDecider>[0], log: unknown[]) => {
      const spec = assertScenario(corridorScenario());
      const sim = new Simulation({ seed: 3, dt: spec.dt });
      sim.on('warning', () => {});
      const driver = new DecisionDriver(sim);
      const b = buildScenario(sim, spec, { policy: (_kind: string, id: string) => (id === 'amr' ? driver.fleet() : undefined) } as never);
      const llm = languageModelDecider(llmOpts);
      await runDecisions(driver, async (r) => {
        const a = await llm.decide(r);
        log.push(a === undefined ? 'builtin' : a);
        return a;
      }, 600);
      return { llm, kpis: b.kpis.map((k) => [k.name, k.value(sim)]) };
    };
    let n = 0;
    const model = { name: 'fake/1', complete: () => (++n === 1 ? (() => { throw new Error('429'); })() : '{"wait": true}') };
    const log1: unknown[] = [];
    const a = await run({ model, shareKey: () => 'same' }, log1);
    const log2: unknown[] = [];
    const b = await run({ model: noCalls, shareKey: () => 'same', cache: { ...a.llm.cache }, offline: true }, log2);
    expect(log1[0]).toBe('builtin');
    expect(log2).toEqual(log1);
    expect(b.kpis).toEqual(a.kpis);
    expect(a.kpis.find(([k]) => k === 'Delivered / h')![1]).toBeGreaterThan(0);
  }, 60_000);

  it('offline, a prompt that is not in the cache gets the built-in rule and the model is never called', async () => {
    let calls = 0;
    const llm = languageModelDecider({ model: { name: 'm', complete: () => (calls++, '{"station": "s1"}') }, offline: true });
    expect(await llm.decide(station(0, 0))).toBeUndefined();
    expect(calls).toBe(0);
    expect(llm.stats).toMatchObject({ calls: 0, fallbacks: 1, cacheHits: 0 });
  });

  it('a fallback count in the cache must be a whole number', () => {
    const model = { name: 'm', complete: () => '' };
    expect(() => languageModelDecider({ model, cache: { 'abc:fallbacks': 'x' } })).toThrow(/cache\["abc:fallbacks"\] must be a count of fallbacks/);
    expect(() => languageModelDecider({ model, cache: { 'abc:fallbacks': '0' } })).toThrow(/count of fallbacks/);
    expect(() => languageModelDecider({ model, cache: { 'abc:fallbacks': '2' } })).not.toThrow();
  });
});

describe('parseDecision', () => {
  const req = station(1, 0);
  it('reads the same answers as before: nested, after an echoed template, escaped keys, last duplicate wins', () => {
    expect(parseDecision(req, 'Sure: {"answer": {"station": "s1"}}')).toBe('s1');
    expect(parseDecision(req, 'Answer with JSON only: {"station": "<station id>"} or {"wait": true}. I pick {"station":"s1"}')).toBe(null);
    expect(parseDecision(req, '{"st\\u0061tion": "s1"}')).toBe('s1');
    expect(parseDecision(req, '{"station": "s1", "station": "zz"}')).toBe('invalid');
    expect(parseDecision(req, '{"x": "{\\"station\\": \\"s1\\"}"} {"station": "s1"}')).toBe('s1');
    expect(parseDecision(req, '{"a": [1, {"station": "s1"}]}')).toBe('s1');
    expect(parseDecision(req, '{"station": "s1",}')).toBe('invalid');
  });

  // Quadratic before: 40,000 '{' took 1.5 s, so these took minutes. Run in a child
  // process so a regression can't block the test worker, with a generous limit.
  it('is linear in the reply: 400,000 characters of runaway braces still find the answer', async () => {
    const code = `
      import { parseDecision } from ${JSON.stringify(new URL('../src/ai/llm.ts', import.meta.url).pathname)};
      const req = { id: 1, t: 0, owner: 'f', point: 'station', view: { line: {}, stations: [{ id: 's1', assigned: 0 }] } };
      const n = 400000;
      const out = [
        parseDecision(req, '{'.repeat(n) + ' {"station": "s1"}'),
        parseDecision(req, '{'.repeat(n / 2) + '}'.repeat(n / 2) + ' {"station": "s1"}'),
        parseDecision(req, '{"a":'.repeat(n / 5) + '1' + '}'.repeat(n / 5) + ' {"station": "s1"}'),
        parseDecision(req, '{"'.repeat(n / 2) + ' {"station": "s1"}'),
      ];
      console.log(JSON.stringify(out));`;
    const tsx = new URL('../node_modules/tsx/dist/cli.mjs', import.meta.url).pathname;
    const out = await new Promise<string>((resolve, reject) => {
      const child = spawn(node, [tsx, '--input-type=module', '-e', code], { stdio: ['ignore', 'pipe', 'pipe'] });
      let s = '';
      let err = '';
      const timer = setTimeout(() => (child.kill(), reject(new Error('parseDecision took over 30 s on 400,000 characters'))), 30_000);
      child.stdout.on('data', (d: unknown) => (s += String(d)));
      child.stderr.on('data', (d: unknown) => (err += String(d)));
      child.on('close', (code: number) => (clearTimeout(timer), code === 0 ? resolve(s) : reject(new Error(err.slice(-1000)))));
    });
    expect(JSON.parse(out.trim().split('\n').at(-1)!)).toEqual(['s1', 's1', 's1', 's1']);
  }, 60_000);
});

describe('surrogateSearch and fitGaussianProcess option checks', () => {
  const q = {
    version: 1,
    nodes: [
      { type: 'source', id: 'in', output: 'q', interval: { exp: 10 } },
      { type: 'station', id: 'q', position: [0, 0, 0], processTime: { exp: 25 }, capacity: 1, output: 'out' },
      { type: 'sink', id: 'out' },
    ],
    kpis: [{ name: 'tis', mean: 'out.timeInSystem' }],
    duration: 600,
  };
  const v = [{ name: 'c', path: 'nodes[id=q].capacity', type: 'int', min: 1, max: 6 }] as never;
  it('budget, initial and screen must be whole numbers > 0, and fit a function', () => {
    expect(() => surrogateSearch(q, v, { budget: Number.NaN, seeds: [1] })).toThrow(/surrogateSearch: budget must be a whole number > 0, not NaN/);
    expect(() => surrogateSearch(q, v, { budget: 'x' as never, seeds: [1] })).toThrow(/budget must be a whole number > 0, not "x"/);
    expect(() => surrogateSearch(q, v, { budget: 2.5, seeds: [1] })).toThrow(/budget must be/);
    expect(() => surrogateSearch(q, v, { budget: 10, initial: -3, seeds: [1] })).toThrow(/initial must be a whole number > 0, not -3/);
    expect(() => surrogateSearch(q, v, { budget: 10, screen: 0, seeds: [1] })).toThrow(/screen must be a whole number > 0, not 0/);
    expect(() => surrogateSearch(q, v, { budget: 10, fit: 5 as never, seeds: [1] })).toThrow(/surrogateSearch: fit must be a function/);
  });

  it('a Gaussian process refuses a point of the wrong length', () => {
    const gp = fitGaussianProcess([[0, 0], [1, 1], [0.5, 0.2]], [1, 2, 3]);
    expect(() => gp.predict([0.5])).toThrow(/predict needs a point of 2 numbers.*got 1/);
    expect(Number.isFinite(gp.predict([0.5, 0.5]).mean)).toBe(true);
  });

  it('evaluateBatch refuses an infinite objective', () => {
    expect(() => evaluateBatch(q, v, [[2]], { seeds: [1], duration: 60, objective: () => Infinity })).toThrow(/objective is Infinity, not a finite number, for seed 1/);
    expect(() => evaluateBatch(q, v, [[2]], { seeds: [1], duration: 60, objective: () => -Infinity })).toThrow(/objective is -Infinity/);
  });
});

describe('ScenarioEnv', () => {
  const dc = () => distributionCentreSpec();
  it('kpis() and decisions() before reset() say "reset() first", as step does', () => {
    const env = new ScenarioEnv(dc(), { drive: ['forklifts'], horizon: 60 });
    expect(() => env.step({})).toThrow(/reset\(\) first/);
    expect(() => env.kpis()).toThrow(/^reset\(\) first$/);
    expect(() => env.decisions()).toThrow(/^reset\(\) first$/);
  });

  it('actions that are not an object say so', () => {
    const env = new ScenarioEnv(dc(), { drive: ['forklifts'], horizon: 600 });
    env.reset(1);
    expect(() => env.step('abc' as never)).toThrow(/actions must be an object of decision id → choice index or answer.*got string/);
    expect(() => env.step([0] as never)).toThrow(/actions must be an object.*got a list/);
    expect(() => env.step(null as never)).toThrow(/got null/);
  });

  it('reward.perSecond adds perSecond × elapsed time to the episode reward', () => {
    const episode = (perSecond: number) => {
      const env = new ScenarioEnv(dc(), { drive: ['forklifts'], horizon: 600, reward: { perSecond } });
      let r = env.reset(2);
      let total = r.reward;
      while (!r.truncated) {
        r = env.step(Object.fromEntries(r.decisions.map((d) => [d.id, 0])));
        total += r.reward;
      }
      return { total, t: r.t };
    };
    const a = episode(0);
    const b = episode(-0.5);
    expect(b.t).toBe(a.t);
    expect(b.total - a.total).toBeCloseTo(-0.5 * a.t, 6);
    expect(a.t).toBeGreaterThan(500);
  }, 60_000);

  it.skipIf(!built)('the env server: kpis before reset and actions that are not an object get clear errors', async () => {
    const p = spawn(node, [new URL('../bin/openflow3d-env.mjs', import.meta.url).pathname], { stdio: ['pipe', 'pipe', 'inherit'] });
    const waiting = new Map<number, (m: unknown) => void>();
    createInterface({ input: p.stdout }).on('line', (l: string) => {
      const m = JSON.parse(l) as { id: number };
      waiting.get(m.id)?.(m);
    });
    let next = 1;
    const call = (method: string, params: unknown = {}) =>
      new Promise<any>((resolve) => {
        const id = next++;
        waiting.set(id, resolve);
        p.stdin.write(`${JSON.stringify({ id, method, params })}\n`);
      });
    try {
      const { result: info } = await call('create', { scenario: dc(), drive: ['forklifts'], horizon: 600 });
      expect((await call('kpis', { env: info.env })).error.message).toMatch(/^reset\(\) first$/);
      await call('reset', { env: info.env, seed: 1 });
      expect((await call('step', { env: info.env, actions: 'abc' })).error.message).toMatch(/actions must be an object/);
      expect((await call('step', { env: info.env, actions: [0] })).error.message).toMatch(/actions must be an object/);
      expect((await call('kpis', { env: info.env })).result.length).toBeGreaterThan(0);
    } finally {
      p.kill();
    }
  }, 60_000);
});

describe('pairResults: significance is two-sided', () => {
  it('a variant that is clearly lower is a significant difference', () => {
    const r = (seed: number, v: number) => ({ seed, kpis: [{ name: 'tis', value: v }] });
    const base = [1, 2, 3, 4, 5].map((s) => r(s, 100 + s));
    const lower = [1, 2, 3, 4, 5].map((s) => r(s, 90 + s + (s % 2) * 0.5));
    const [d] = pairResults(base, lower);
    expect(d!.diff.high).toBeLessThan(0);
    expect(d!.significant).toBe(true);
    const higher = [1, 2, 3, 4, 5].map((s) => r(s, 110 + s + (s % 2) * 0.5));
    expect(pairResults(base, higher)[0]!.significant).toBe(true);
    const same = [1, 2, 3, 4, 5].map((s) => r(s, 100 + s + (s % 2 ? 0.5 : -0.5)));
    expect(pairResults(base, same)[0]!.significant).toBe(false);
  });
});

describe('fleetAgents: ties go to the lower index', () => {
  it('two free vehicles at the same distance: the lower index is sent', () => {
    const fa = fleetAgents();
    const fleet = { id: 'f', kind: 'amr', sim: new Simulation(), vehicles: [{ index: 0 }, { index: 1 }, { index: 2 }], distanceTo: (i: number) => (i === 0 ? 20 : 10) };
    const pickups = [{ id: 'p', waypoint: 'w', next: { createdAt: 0 } }];
    // Vehicles come in index order. 1 and 2 tie on distance; 1 must win.
    const a = fa.assign!({ fleet, pickups, vehicles: fleet.vehicles } as never, {} as never) as { vehicle: number };
    expect(a).toEqual({ pickup: 'p', vehicle: 1 });
    expect([...fa.granted.values()]).toEqual([1]);
  });
});
