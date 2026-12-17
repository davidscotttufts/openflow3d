// Round-2 gaps in the AI layer, the MCP server and the data modules: each test
// here failed before its fix.
import { describe, expect, it, vi } from 'vitest';
import { markdown } from '../bench/agents/runner.js';
import { Simulation, replicateScenario, compareScenarios, buildScenario, validateScenario, vda5050Report, vda5050Topic } from '../src/core/index.js';
import { CmaEs, ReplayCursor, ScenarioEnv, applyVariables, diffScenarios, evaluateBatch, languageModelDecider, optimize } from '../src/ai/index.js';
import { ShadowTwin, TrajectoryRecorder, fitDistribution, startFromState } from '../src/data/index.js';
import { regionsFromIds } from '../src/synth/index.js';
import { distFresh } from './helpers/dist.js';

const mod = (m: string) => import(m) as Promise<any>;
const { spawn, spawnSync } = await mod('node:child_process');
const { createInterface } = await mod('node:readline');
const { mkdtempSync, readFileSync, writeFileSync } = await mod('node:fs');
const { tmpdir } = await mod('node:os');
const { join } = await mod('node:path');
const proc = (globalThis as any).process;
const node = proc.execPath as string;
const built = distFresh();

const queue = {
  version: 1,
  dt: 0.5,
  nodes: [
    { type: 'source', id: 'in', output: 'q', interval: { exp: 60 } },
    { type: 'track', id: 'q', path: { start: [0, 0.8, 0], segments: [{ straight: 30 }] }, speed: 1, exits: ['servers'] },
    { type: 'station', id: 'servers', position: [31, 0.8, 0], capacity: 3, processTime: { exp: 150 }, output: 'out' },
    { type: 'sink', id: 'out' },
  ],
  kpis: [
    { name: 'Time in system', mean: 'out.timeInSystem' },
    { name: 'Served', count: 'out.consumed' },
  ],
};
const servers = { name: 'servers', path: 'nodes[id=servers].capacity', type: 'int' as const, min: 1, max: 8 };

describe('prototype pollution through variable paths', () => {
  it('applyVariables refuses __proto__, constructor and prototype anywhere in a path, and Object.prototype stays clean', () => {
    const v = (path: string) => [{ name: 'x', path, type: 'int' as const, min: 0, max: 5 }];
    for (const path of ['__proto__.polluted', 'nodes[0].__proto__.polluted', 'constructor.prototype.polluted', 'nodes[0].constructor.prototype.polluted', '["__proto__"].polluted', 'nodes.prototype'])
      expect(() => applyVariables(queue, v(path), [3]), path).toThrow(/not allowed in a path/);
    expect(({} as any).polluted).toBeUndefined();
    // A key that only exists on the prototype is not "in" the scenario.
    expect(() => applyVariables(queue, v('toString.x'), [3])).toThrow(/no "toString"/);
    // Names and values can't smuggle it in either.
    expect(() => applyVariables(queue, [{ name: '__proto__', path: 'seed', type: 'int', min: 0, max: 5 }], { __proto__: 1 } as any)).toThrow(/not allowed/);
    const evil = JSON.parse('{"__proto__": {"polluted": 1}}');
    expect(() => applyVariables(queue, [{ name: 'p', path: 'nodes[id=servers].processTime', type: 'choice', choices: [evil] }], [0])).toThrow(/"__proto__" is not allowed/);
    expect(() => applyVariables(queue, [{ name: 'p', path: 'nodes[id=servers].processTime' }], { p: evil })).toThrow(/"__proto__" is not allowed/);
    expect(({} as any).polluted).toBeUndefined();
  });

  it('validateScenario refuses a "__proto__" key anywhere in a JSON scenario', () => {
    const s = JSON.parse(JSON.stringify(queue).replace('"kpis":', '"__proto__":{"seed":4242},"kpis":'));
    expect(validateScenario(s)).toContainEqual({ path: '$.__proto__', message: 'the key "__proto__" is not allowed' });
    const deep = JSON.parse(JSON.stringify(queue).replace('"interval":', '"load":{"data":{"__proto__":{"x":1}}},"interval":'));
    expect(validateScenario(deep).map((i) => i.path)).toEqual(['nodes[0].load.data.__proto__']);
  });
});

describe('optimisation candidates', () => {
  it('out-of-range and wrong-length candidates are errors, not clamped or ignored', () => {
    expect(() => applyVariables(queue, [servers], [99])).toThrow(/servers: value 99 is outside its range \[1, 8\]/);
    expect(() => applyVariables(queue, [servers], [Number.NaN])).toThrow(/not a finite number/);
    expect(() => applyVariables(queue, [{ name: 'm', path: 'nodes[id=q].policy', type: 'choice', choices: ['wait', 'recirculate'] }], [2])).toThrow(/choice index 2 is out of range \(0 to 1\)/);
    expect(() => applyVariables(queue, [servers], [3, 4])).toThrow(/2 values but there is 1 variable/);
    expect(() => applyVariables(queue, [servers], { servers: 3, typo: 1 })).toThrow(/no variable named "typo"/);
    expect(() => evaluateBatch(queue, [servers], [[3], [99]], { seeds: [1], duration: 60 })).toThrow(/candidates\[1\]: servers: value 99/);
    expect(() => evaluateBatch(queue, [servers], [[]], { seeds: [1], duration: 60 })).toThrow(/candidates\[0\]: the candidate has 0 values/);
    // Rounding inside the range is still fine.
    expect((applyVariables(queue, [servers], [4.4]) as typeof queue).nodes[2]).toMatchObject({ capacity: 4 });
  });

  it('a choice given by value round-trips (calibrate and surrogate pass Evaluation.values back)', () => {
    const v = [{ name: 'cap', path: 'nodes[id=servers].capacity', type: 'choice' as const, choices: [2, 4, 6] }];
    const [e] = evaluateBatch(queue, v, [[1]], { seeds: [1], duration: 600 });
    expect(e!.values).toEqual({ cap: 4 });
    expect((applyVariables(queue, v, e!.values) as typeof queue).nodes[2]).toMatchObject({ capacity: 4 });
  });

  it('CmaEs needs sigma > 0 and sensible options; a NaN objective is an error', () => {
    expect(() => new CmaEs([servers], { sigma: 0 })).toThrow(/sigma must be a number > 0/);
    expect(() => new CmaEs([servers], { sigma: Number.NaN })).toThrow(/sigma/);
    expect(() => new CmaEs([servers], { popSize: 1 })).toThrow(/popSize/);
    expect(() => new CmaEs([servers], { start: [20] })).toThrow(/outside its range/);
    expect(() => optimize(queue, [servers], { budget: 0, seeds: [1] })).toThrow(/budget must be/);
    expect(() => evaluateBatch(queue, [servers], [[3]], { seeds: [1], duration: 60, objective: () => Number.NaN })).toThrow(/objective is NaN/);
  });
});

describe('random streams in the scenario format and the runners', () => {
  // A structural variant: one more (unused) source upstream changes draw order under shared streams.
  const withFailure = { ...queue, failures: [{ target: 'servers', mtbf: { exp: 900 }, mttr: { exp: 60 } }] };

  it('scenario "streams" is validated, and "separate" keeps arrivals when a failure is added', () => {
    expect(validateScenario({ ...queue, streams: 'separate' })).toEqual([]);
    expect(validateScenario({ ...queue, streams: 'both' })).toEqual([{ path: '$.streams', message: 'must be "shared" or "separate"' }]);
    const arrivals = (spec: unknown, streams?: 'shared' | 'separate') =>
      replicateScenario(spec, { seeds: [1, 2, 3, 4], duration: 3600, streams, kpis: () => [{ name: 'created', value: (sim: Simulation) => sim.loadCount + sim.metrics.count('out.consumed') }] }).values[0];
    expect(arrivals(withFailure, 'separate')).toEqual(arrivals(queue, 'separate'));
    expect(arrivals({ ...withFailure, streams: 'separate' })).toEqual(arrivals({ ...queue, streams: 'separate' }));
    expect(arrivals(withFailure)).toEqual(arrivals(queue)); // the default
    expect(arrivals(withFailure, 'shared')).not.toEqual(arrivals(queue, 'shared'));
    // compareScenarios takes it too; the option overrides the scenario's field.
    const c = (o: object) => compareScenarios([{ name: 'a', scenario: { ...queue, streams: 'separate' } }], { duration: 1800, ...o }).runs[0]!.values;
    expect(c({ streams: 'shared' })).toEqual(compareScenarios([{ name: 'a', scenario: { ...queue, streams: 'shared' } }], { duration: 1800 }).runs[0]!.values);
  }, 60_000);
});

describe('decision replay and language-model options', () => {
  it('ReplayCursor checks its log', () => {
    expect(() => new ReplayCursor(null as any)).toThrow(/must be a DecisionLog/);
    expect(() => new ReplayCursor({} as any)).toThrow(/must be a DecisionLog/);
    expect(() => new ReplayCursor({ version: 2, records: [] } as any)).toThrow(/unknown log version 2/);
    expect(() => new ReplayCursor({ version: 1, records: [{ t: 0, owner: 'a', point: 'assign' }] } as any)).toThrow(/records\[0\]\.obs must be a string/);
    expect(new ReplayCursor({ version: 1, records: [] }).done).toBe(true);
  });

  it('languageModelDecider validates options and times out a model that never answers', async () => {
    const model = { name: 'm', complete: () => '{"choice":0}' };
    expect(() => languageModelDecider({ model, maxCalls: -1 })).toThrow(/maxCalls must be a whole number/);
    expect(() => languageModelDecider({ model, maxCalls: 1.5 })).toThrow(/maxCalls/);
    expect(() => languageModelDecider({} as any)).toThrow(/model must be/);
    expect(() => languageModelDecider({ model: { complete: model.complete } as any })).toThrow(/model.name/);
    expect(() => languageModelDecider({ model, timeoutMs: 0 })).toThrow(/timeoutMs/);
    const never = { name: 'never', complete: () => new Promise<string>(() => {}) };
    const d = languageModelDecider({ model: never, timeoutMs: 20, retries: 1 });
    const req = { id: 1, t: 0, owner: 'amr', point: 'assign', view: { tasks: [], vehicles: [] } } as any;
    // On fake timers, not a 2 s wall-clock limit: two tries of 20 ms each must give up by 40 ms.
    vi.useFakeTimers();
    try {
      let answer: unknown = 'pending';
      void d.decide(req).then((a) => (answer = a));
      await vi.advanceTimersByTimeAsync(39);
      expect(answer).toBe('pending');
      await vi.advanceTimersByTimeAsync(1);
      expect(answer).toBeUndefined();
    } finally {
      vi.useRealTimers();
    }
    expect(d.stats).toMatchObject({ errors: 2, fallbacks: 1 });
  });
});

describe('human factors', () => {
  const crew = (extra: object) => ({
    version: 1,
    nodes: [
      { type: 'crew', id: 'c', home: [0, 0, 0], size: 3, ...extra },
      { type: 'source', id: 'in', output: 'st', interval: 60 },
      { type: 'station', id: 'st', position: [0, 0, 0], capacity: 1, processTime: 30, crew: 'c', output: 'out' },
      { type: 'sink', id: 'out' },
    ],
  });
  const warnings = (extra: object) => buildScenario(new Simulation(), crew(extra)).warnings;

  it('warns about breaks longer than the work between them, skill lists that do not match the crew, and extreme learning', () => {
    expect(warnings({})).toEqual([]);
    expect(warnings({ breaks: { after: 60, length: 600 } })[0]).toMatch(/c: breaks of 600 s after every 60 s of work/);
    expect(warnings({ skills: [['pick']] })[0]).toMatch(/skills lists 1 person but the crew has 3; the lists repeat/);
    expect(warnings({ skills: [['a'], ['b'], ['c']] })).toEqual([]);
    expect(warnings({ learning: { first: 5, halfLife: 10 } })[0]).toMatch(/5 times slower/);
    expect(validateScenario(crew({ learning: { first: 1e6, halfLife: 10 } }))).toEqual([{ path: 'nodes[0].learning', message: 'must be { first 1–10 (how many times slower at first), halfLife > 0 }' }]);
  });
});

describe('the decision environment', () => {
  const amr = JSON.parse(readFileSync(new URL('../docs/cookbook/amr-fleet.json', import.meta.url), 'utf8'));
  const fleet = amr.nodes.find((n: { type: string }) => n.type === 'fleet').id as string;

  it('rejects a horizon that is not finite and > 0, maxChoices < 1, and actions that are not whole numbers', () => {
    expect(() => new ScenarioEnv(amr, { drive: [fleet], horizon: -5 })).toThrow(/horizon must be a finite number of seconds > 0/);
    expect(() => new ScenarioEnv(amr, { drive: [fleet], horizon: Number.NaN })).toThrow(/horizon/);
    expect(() => new ScenarioEnv(amr, { drive: [fleet], horizon: Infinity })).toThrow(/horizon/);
    expect(() => new ScenarioEnv(amr, { drive: [fleet], maxChoices: 0 })).toThrow(/maxChoices must be a whole number ≥ 1/);
    expect(() => new ScenarioEnv(amr, null as any)).toThrow(/options must be/);
    expect(() => new ScenarioEnv(amr, { drive: [3 as any] })).toThrow(/drive\[0\]: expected an id/);
    const env = new ScenarioEnv(amr, { drive: [fleet], horizon: 600 });
    const s = env.reset(1);
    expect(s.decisions.length).toBeGreaterThan(0);
    expect(() => env.step({ [s.decisions[0]!.id]: 1.7 })).toThrow(/action 1.7 is not a whole number/);
  });
});

describe('data module inputs', () => {
  it('diffScenarios needs two objects and unique ids', () => {
    expect(() => diffScenarios(null, queue)).toThrow(/before must be a scenario object, got null/);
    expect(() => diffScenarios(queue, [])).toThrow(/after must be a scenario object, got a list/);
    const dup = { ...queue, nodes: [...queue.nodes, { type: 'sink', id: 'out' }] };
    expect(() => diffScenarios(queue, dup)).toThrow(/after.nodes\[4\] has the id "out", already used by nodes\[3\]/);
  });

  it('fitDistribution rejects NaN and infinite samples', () => {
    expect(() => fitDistribution([Number.NaN, 1, 2])).toThrow(/samples\[0\] is NaN, not a finite number/);
    expect(() => fitDistribution([1, 2, Infinity])).toThrow(/samples\[2\]/);
  });

  it('startFromState rejects a load id seen twice', () => {
    const aisle = { version: 1, nodes: [{ type: 'aisle', id: 'a1', position: [0, 0, 0], levels: 2, bays: 5 }] };
    expect(() => startFromState(aisle, { storage: { a1: [{ id: 'X' }, { id: 'X' }] } })).toThrow(/load id "X" is at both storage.a1\[0\] and storage.a1\[1\]/);
    const { sim } = startFromState(aisle, { storage: { a1: [{ id: 'X' }, { id: 'Y' }] } });
    expect(sim.loadCount).toBe(2);
  });

  it('ShadowTwin, TrajectoryRecorder and regionsFromIds give clear errors', () => {
    expect(() => new ShadowTwin(null as any)).toThrow(/ShadowTwin: needs a Forecast/);
    expect(() => new TrajectoryRecorder(new Simulation(), 0)).toThrow(/every must be a number of seconds > 0/);
    expect(() => new TrajectoryRecorder(new Simulation(), -1)).toThrow(/every/);
    expect(() => regionsFromIds(new Uint8Array(4 * 4), 4, 4)).toThrow(/the buffer has 16 bytes but 4 × 4 RGBA pixels need 64/);
  });

  it('VDA 5050 topics reject levels with "/", "+" or "#", and a null state message is a clear error', () => {
    expect(vda5050Topic()).toBe('uagv/v2/+/+/state');
    expect(vda5050Topic({ manufacturer: 'acme', serialNumber: 'amr-7' })).toBe('uagv/v2/acme/amr-7/state');
    expect(vda5050Topic({ topic: '#' })).toBe('uagv/v2/+/+/#');
    expect(() => vda5050Topic({ manufacturer: 'a/b' })).toThrow(/manufacturer "a\/b" must be a non-empty topic level/);
    expect(() => vda5050Topic({ serialNumber: '#' })).toThrow(/serialNumber/);
    expect(() => vda5050Topic({ serialNumber: 'x+y' })).toThrow(/serialNumber/);
    expect(() => vda5050Topic({ manufacturer: '' })).toThrow(/manufacturer/);
    expect(() => vda5050Report(null as any)).toThrow(/expected a VDA 5050 state message/);
  });
});

describe('assistant benchmark report', () => {
  it('labels the mock provider cost as nominal', () => {
    const r = {
      provenance: { model: 'mock-scripted', engine: 'x', commit: null, provider: 'mock', servedBy: [], tries: 1, toolCap: 1, gradeSeeds: [1], startedAt: '', finishedAt: '', settings: {}, price: { input: 2, output: 10 } },
      summary: { tasks: 0, attempts: 0, correct: 0, caught: 0, flagged: 0, silent: 0, rates: Object.fromEntries(['correct', 'caught', 'flagged', 'silent'].map((k) => [k, { rate: 0, low: 0, high: 0 }])), usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, costUsd: 3.43, costPerTaskUsd: 0, costPerAttemptUsd: 0 },
      byCategory: {},
      attempts: [],
    } as any;
    expect(markdown(r)).toMatch(/Nominal cost \(mock provider[^)]*nothing was spent\) \$3\.43/);
    expect(markdown({ ...r, provenance: { ...r.provenance, provider: 'anthropic' } })).toMatch(/Estimated cost \$3\.43/);
  });
});

// ------------------------------------------------------------------ MCP server

function server(dir: string, env: Record<string, string> = {}) {
  const p = spawn(node, [new URL('../bin/openflow3d-mcp.mjs', import.meta.url).pathname], { stdio: ['pipe', 'pipe', 'pipe'], cwd: dir, env: { ...proc.env, ...env } });
  let stderr = '';
  p.stderr.on('data', (d: unknown) => (stderr += String(d)));
  const waiting = new Map<unknown, (m: unknown) => void>();
  createInterface({ input: p.stdout }).on('line', (l: string) => {
    const m = JSON.parse(l);
    waiting.get(m.id)?.(m);
    waiting.delete(m.id);
  });
  let next = 1;
  const call = (method: string, params: unknown = {}) =>
    new Promise<any>((resolve) => {
      const id = next++;
      waiting.set(id, resolve);
      p.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
    });
  const tool = async (name: string, args: unknown, meta?: object) => (await call('tools/call', { name, arguments: args, ...(meta ? { _meta: meta } : {}) })).result;
  return { p, call, tool, stderr: () => stderr, close: () => p.kill() };
}
const errorText = (r: any) => (r.isError ? r.content[0].text : `not an error: ${JSON.stringify(r).slice(0, 200)}`);

describe.runIf(built)('MCP server: security, warm-up, limits, tasks, shutdown', () => {
  const dir = mkdtempSync(join(tmpdir(), 'of3d-r2ai-'));
  writeFileSync(join(dir, 'q.json'), JSON.stringify({ ...queue, seed: 7, duration: 3600 }));

  it('a __proto__ path or key is refused, Object.prototype in the workers stays clean, and later seeds are unaffected', async () => {
    const s = server(dir);
    try {
      const before = await s.tool('run_scenario', { path: 'q.json', duration: 60 });
      expect(before.structuredContent.seed).toBe(7);
      for (const path of ['__proto__.seed', 'nodes[0].__proto__.seed', 'constructor.prototype.seed']) {
        const r = await s.tool('sweep_parameters', { path: 'q.json', duration: 30, seeds: [1], variables: [{ name: 'x', path, type: 'choice', choices: [4242] }], candidates: [[0]] });
        expect(errorText(r)).toMatch(/uses __proto__, constructor or prototype/);
        const o = await s.tool('optimize', { path: 'q.json', duration: 30, seeds: [1], budget: 2, variables: [{ name: 'x', path, type: 'int', min: 4242, max: 4243 }] });
        expect(errorText(o)).toMatch(/not allowed in a path/);
      }
      // A JSON "__proto__" key, in the arguments or in the scenario.
      const raw = await s.call('tools/call', JSON.parse(`{"name":"run_scenario","arguments":{"scenario":${JSON.stringify(queue).replace('"kpis":', '"__proto__":{"seed":4242},"kpis":')},"duration":60}}`));
      expect(errorText(raw.result)).toMatch(/scenario.__proto__: this key is not allowed/);
      for (let i = 0; i < 4; i++) expect((await s.tool('run_scenario', { path: 'q.json', duration: 60 })).structuredContent.seed).toBe(7);
      expect(({} as any).seed).toBeUndefined();
    } finally {
      s.close();
    }
  }, 60_000);

  it('run_scenario measures after its warm-up (as compare --warmup does); the scenario warmup field changes no figure', async () => {
    const s = server(dir);
    try {
      const spec = { ...queue, seed: 3 };
      const w = (await s.tool('run_scenario', { scenario: spec, duration: 3600, warmup: 1800 })).structuredContent;
      const lib = compareScenarios([{ name: 'a', scenario: spec }], { duration: 3600, warmup: 1800 }).runs[0]!.values;
      expect(w.warmup).toBe(1800);
      expect(w.kpis.Served).toBe(lib[1]);
      expect(w.kpis['Time in system']).toBeCloseTo(lib[0]!, 3);
      const all = (await s.tool('run_scenario', { scenario: spec, duration: 3600 })).structuredContent;
      expect(all.kpis.Served).toBeGreaterThan(w.kpis.Served);
      // The view-only warmup field: same figures with or without it.
      const view = (await s.tool('run_scenario', { scenario: { ...spec, warmup: 1800 }, duration: 3600 })).structuredContent;
      expect(view.kpis).toEqual(all.kpis);
      expect(view.warmup).toBe(0);
      const g2p = JSON.parse(readFileSync(new URL('../examples/scenarios/goods-to-person.json', import.meta.url), 'utf8'));
      const sweep = (x: object) => s.tool('capacity_sweep', { scenario: x, rates: [300, 700], seeds: [1], duration: 1200 });
      const a = (await sweep(g2p)).structuredContent;
      const b = (await sweep({ ...g2p, warmup: 1000 })).structuredContent;
      expect(a.points.length).toBe(2);
      expect(b.points).toEqual(a.points);
      const why = (x: object) => s.tool('explain_bottleneck', { scenario: x, duration: 3600 });
      expect((await why({ ...spec, warmup: 3000 })).structuredContent.measured).toBe(3600);
      expect((await why(spec)).structuredContent.busiest).toEqual((await why({ ...spec, warmup: 3000 })).structuredContent.busiest);
      // compare_scenarios takes warmup and streams too.
      const cmp = (await s.tool('compare_scenarios', { variants: [{ scenario: spec }, { scenario: spec }], duration: 3600, warmup: 1800, streams: 'separate' })).structuredContent;
      expect(cmp.runs[0].values).toEqual(cmp.runs[1].values);
    } finally {
      s.close();
    }
  }, 120_000);

  it('caps the work per call with clear errors, and the caps can be changed', async () => {
    const s = server(dir);
    try {
      expect(errorText(await s.tool('run_scenario', { scenario: queue, duration: 1e8 }))).toMatch(/duration: 100000000 s is over this server's limit of 604800 \(set OPENFLOW3D_MCP_MAX_DURATION/);
      // Within the library's 30-day maximum but over this server's 7 days (1e8 s is a scenario error: SCENARIO_LIMITS).
      expect(errorText(await s.tool('run_scenario', { scenario: { ...queue, duration: 1e6 } }))).toMatch(/The scenario's duration \(1000000 s\) is over this server's limit/);
      expect(errorText(await s.tool('run_scenario', { scenario: { ...queue, duration: 1e8 } }))).toMatch(/\$\.duration: must be ≤ 2,592,000/);
      expect(errorText(await s.tool('agent_step', { scenario: queue, drive: ['x'], horizon: 1e9 }))).toMatch(/horizon: .* over this server's limit/);
      const seeds = Array.from({ length: 101 }, (_, i) => i + 1);
      expect(errorText(await s.tool('capacity_sweep', { scenario: queue, rates: [60], seeds }))).toMatch(/seeds: 101 seeds is over this server's limit of 100/);
      expect(errorText(await s.tool('capacity_sweep', { scenario: queue, rates: Array.from({ length: 30 }, (_, i) => i + 1), seeds: seeds.slice(0, 90) }))).toMatch(/30 × 90 = 2700 runs is over this server's limit of 2000/);
      expect(errorText(await s.tool('optimize', { scenario: queue, variables: [servers], budget: 5000 }))).toMatch(/budget: 5000 runs is over this server's limit of 2000/);
      expect(errorText(await s.tool('sweep_parameters', { scenario: queue, variables: [servers], candidates: [[3]], seeds: [1, 1] }))).toMatch(/seeds\[1\]: seed 1 is listed twice/);
      expect(errorText(await s.tool('sweep_parameters', { scenario: queue, variables: [servers], candidates: [[99]], seeds: [1], duration: 60 }))).toMatch(/servers: value 99 is outside its range/);
      expect(errorText(await s.tool('sweep_parameters', { scenario: queue, variables: [servers], candidates: [[3, 4]], seeds: [1], duration: 60 }))).toMatch(/2 values but there is 1 variable/);
    } finally {
      s.close();
    }
    const small = server(dir, { OPENFLOW3D_MCP_MAX_DURATION: '100' });
    try {
      expect(errorText(await small.tool('run_scenario', { scenario: queue, duration: 101 }))).toMatch(/limit of 100/);
      expect((await small.tool('run_scenario', { scenario: queue, duration: 100 })).isError).toBeUndefined();
    } finally {
      small.close();
    }
  }, 60_000);

  it('run_scenario and agent_step run as tasks when the client supports them', async () => {
    const s = server(dir);
    const meta = { 'io.modelcontextprotocol/clientCapabilities': { extensions: { 'io.modelcontextprotocol/tasks': {} } } };
    try {
      for (const [name, args] of [
        ['run_scenario', { scenario: queue, duration: 600 }],
        ['agent_step', { scenario: queue, drive: ['nope'] }],
      ] as const) {
        const r = await s.call('tools/call', { name, arguments: args, _meta: meta });
        expect(r.result.resultType, name).toBe('task');
        let t;
        do t = (await s.call('tasks/get', { taskId: r.result.taskId, _meta: meta })).result;
        while (t.status === 'working');
        expect(t.status).toBe(name === 'run_scenario' ? 'completed' : 'failed');
      }
    } finally {
      s.close();
    }
  }, 60_000);

  it('answers requests already received when stdin closes, and exits quietly when stdout closes', async () => {
    const req = JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'run_scenario', arguments: { path: 'q.json', duration: 600 } } });
    const r = spawnSync(node, [new URL('../bin/openflow3d-mcp.mjs', import.meta.url).pathname], { cwd: dir, input: `${req}\n`, encoding: 'utf8', timeout: 30_000 });
    expect(r.status).toBe(0);
    const reply = JSON.parse(r.stdout.trim());
    expect(reply.id).toBe(1);
    expect(reply.result.structuredContent.simulated).toBe(600);

    const p = spawn(node, [new URL('../bin/openflow3d-mcp.mjs', import.meta.url).pathname], { stdio: ['pipe', 'pipe', 'pipe'], cwd: dir });
    let stderr = '';
    p.stderr.on('data', (d: unknown) => (stderr += String(d)));
    p.stdout.destroy();
    for (let i = 1; i <= 3; i++) p.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id: i, method: 'ping' })}\n`);
    const code = await new Promise((resolve) => {
      p.on('exit', (c: number) => resolve(c));
      setTimeout(() => p.stdin.end(), 2000);
    });
    expect(stderr).not.toMatch(/EPIPE|Unhandled/);
    expect(code).toBe(0);
  }, 60_000);
});

describe.runIf(built)('CLI --streams and the env server', () => {
  const cli = new URL('../bin/openflow3d.mjs', import.meta.url).pathname;
  const dir = mkdtempSync(join(tmpdir(), 'of3d-r2ai-cli-'));
  writeFileSync(join(dir, 'a.json'), JSON.stringify(queue));
  writeFileSync(join(dir, 'b.json'), JSON.stringify({ ...queue, failures: [{ target: 'servers', mtbf: { exp: 900 }, mttr: { exp: 60 } }] }));

  it('openflow3d compare --streams separate matches pairedComparison with streams, and bad values are refused', async () => {
    const { pairedComparison } = await import('../src/core/index.js');
    const run = (...a: string[]) => spawnSync(node, [cli, 'compare', join(dir, 'a.json'), join(dir, 'b.json'), '--duration', '1800', '--seeds', '1-3', '--json', ...a], { encoding: 'utf8' });
    const sep = JSON.parse(run('--streams', 'separate').stdout);
    const lib = pairedComparison(queue, { ...queue, failures: [{ target: 'servers', mtbf: { exp: 900 }, mttr: { exp: 60 } }] }, { seeds: [1, 2, 3], duration: 1800, streams: 'separate' });
    expect(sep.variants[0].diffs.map((d: any) => d.diff.mean)).toEqual(lib.map((d) => d.diff.mean));
    expect(JSON.parse(run().stdout).variants).toEqual(sep.variants); // the default
    const shared = JSON.parse(run('--streams', 'shared').stdout);
    expect(shared.variants[0].diffs.map((d: any) => d.diff.mean)).not.toEqual(lib.map((d) => d.diff.mean));
    const bad = run('--streams', 'both');
    expect(bad.status).not.toBe(0);
    expect(bad.stderr).toMatch(/--streams must be "shared" or "separate", not "both"/);
  }, 60_000);

  it('the env server does not quote a file it cannot parse', () => {
    const secret = join(dir, 'secret.txt');
    writeFileSync(secret, 'TOP-SECRET-LINE\n');
    const env = new URL('../bin/openflow3d-env.mjs', import.meta.url).pathname;
    const r = spawnSync(node, [env], { input: `${JSON.stringify({ id: 1, method: 'create', params: { scenario: secret, drive: ['x'] } })}\n${JSON.stringify({ id: 2, method: 'constructor' })}\n`, encoding: 'utf8', timeout: 30_000 });
    const [a, b] = r.stdout.trim().split('\n').map((l: string) => JSON.parse(l));
    expect(a.error.message).toMatch(/the file is not valid JSON/);
    expect(r.stdout).not.toMatch(/TOP-SECRET/);
    expect(b.error.message).toMatch(/Unknown method "constructor"/);
    // Starts a Node process: about 0.1 s alone, but process start-up under heavy load can pass
    // vitest's 5 s default. The child is killed at 30 s, so the test gets a little longer.
  }, 40_000);
});
