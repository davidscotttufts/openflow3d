// The assistant benchmark harness (bench/agents), run offline with the mock
// provider: every task's reference scenario must grade correct, wrong
// answers must grade caught, flagged or silent, and the tool cap and budget must hold.
import { describe, expect, it } from 'vitest';
import { TASKS } from '../bench/agents/tasks.js';
import { grade } from '../bench/agents/grade.js';
import { runBench, wilson } from '../bench/agents/runner.js';
import { carefulScript, mockProvider, type Script } from '../bench/agents/providers/mock.js';
import { RateProfile, scenarioJsonSchema, validateScenario, type ScenarioSpec } from '../src/core/index.js';
import { rate as rateSchema } from '../src/scenario/schema.js';
import { runNode } from './helpers/spawn.js';
import { inChild } from './helpers/child.js';
import { distFresh } from './helpers/dist.js';
import { benchCli } from '../bench/agents/cli.js';
import { REPLIES, fakeClaudeApi, type FakeReply } from './helpers/fake-claude-api.js';

const mod = (m: string) => import(m) as Promise<any>;
const { existsSync, mkdtempSync, readdirSync, readFileSync } = await mod('node:fs');
const { tmpdir } = await mod('node:os');
const { join } = await mod('node:path');
const { fileURLToPath } = await mod('node:url');
const proc = (globalThis as any).process;
// tsx's command line, next to its esm/api entry (OF3D_TSX points at another copy, as in bench-pins.test.ts).
const tsxCli = ((): string | null => {
  const api = proc.env.OF3D_TSX ? new URL(proc.env.OF3D_TSX) : new URL('../node_modules/tsx/dist/esm/api/index.mjs', import.meta.url);
  const cli = fileURLToPath(new URL('../../cli.mjs', api));
  return existsSync(cli) ? cli : null;
})();

// The model's tools are the MCP server's (bin/mcp-tools.mjs), which run the built library.
const built = distFresh();

const task = (id: string) => {
  const t = TASKS.find((x) => x.id === id);
  if (!t) throw new Error(`no task ${id}`);
  return t;
};
const submit = (scenario: unknown): Script => () => [{ calls: [{ name: 'submit_scenario', input: { scenario } }] }];

describe('assistant benchmark tasks', () => {
  it('has 30 tasks with unique ids over every category', () => {
    expect(TASKS.length).toBe(30);
    expect(new Set(TASKS.map((t) => t.id)).size).toBe(30);
    expect(new Set(TASKS.map((t) => t.category))).toEqual(new Set(['conveyors', 'stations', 'crews', 'fleets', 'storage', 'sorters', 'failures', 'demand', 'docks']));
  });

  // In a child process (test/helpers/agents-bench-run.ts): the mock answers at once, so the run never
  // yields, and in the Vitest worker it would block the worker's RPC for 40 s or more under load.
  it.skipIf((!tsxCli && !proc.env.OF3D_REQUIRE_BUILD) || !built)('runs every task through the mock and grades every reference scenario correct', async () => {
    if (!tsxCli) throw new Error('tsx (a devDependency) is not installed: run `npm ci` (or point OF3D_TSX at tsx/esm/api)');
    const ran = await runNode([tsxCli, fileURLToPath(new URL('./helpers/agents-bench-run.ts', import.meta.url))], { timeout: 170_000 });
    expect(ran.code, ran.err.slice(-2000)).toBe(0);
    const { result: r, markdown: md } = JSON.parse(ran.out.trim().split('\n').at(-1)!) as { result: Awaited<ReturnType<typeof runBench>>; markdown: string };
    const wrong = r.attempts.filter((a) => a.outcome !== 'correct').map((a) => `${a.task}: ${a.reason}`);
    expect(wrong).toEqual([]);
    expect(r.summary.correct).toBe(30);
    expect(r.summary.rates.silent.rate).toBe(0);
    expect(r.summary.rates.correct.low).toBeCloseTo(wilson(30, 30).low, 9);
    expect(r.attempts.map((a) => a.task)).toEqual(TASKS.map((t) => t.id));
    expect(r.provenance).toMatchObject({ provider: 'mock', model: 'mock-scripted', tries: 1, toolCap: 8, gradeSeeds: [1, 2, 3] });
    expect(r.provenance.engine).toMatch(/^\d+\.\d+\.\d+/);
    expect(r.summary.costUsd).toBeGreaterThan(0);
    expect(md).toContain('| correct | 30 |');
    expect(md).toContain('95% Wilson interval');
    expect(r.attempts).toHaveLength(30);
    // The round 1 to 3 checks ("station outputs", "fleet traffic", "fleet lockups", "station places") never warn on a reference, on any grading seed.
    expect(r.attempts.flatMap((a) => a.checks.filter((c) => /:(station outputs|fleet traffic|fleet lockups|station places):/.test(c)).map((c) => `${a.task} ${c}`))).toEqual([]);
  }, 180_000);
});

describe('assistant benchmark grading', () => {
  it('a clean run with wrong figures is silent', () => {
    // The labelling station takes 25 s instead of 20 s: it still keeps up, so
    // nothing warns, but utilisation is 0.83, not 0.67.
    const t = task('deterministic-line');
    const wrong = structuredClone(t.reference);
    for (const n of wrong.nodes) if (n.type === 'station') n.processTime = 25;
    const g = grade(t, wrong, null);
    expect(g.outcome).toBe('silent');
    expect(g.checks).toEqual([]);
    expect(g.reason).toContain('mean station utilisation');
  }, 60_000);

  it('the first-exit trap: one station gets all the work, and only a warning shows it (flagged)', async () => {
    // A conveyor with two exits and no destinations sends every tote to the
    // first: half the capacity, a growing backlog and dropped arrivals.
    const naive: ScenarioSpec = {
      version: 1,
      duration: 14400,
      nodes: [
        { type: 'source', id: 'in', output: 'feed', interval: { exp: 40 } },
        { type: 'track', id: 'feed', path: { start: [0, 0.8, 0], segments: [{ straight: 20 }] }, exits: ['p1', 'p2'] },
        { type: 'station', id: 'p1', position: [20.6, 0.8, -0.8], processTime: { exp: 60 }, output: 'out' },
        { type: 'station', id: 'p2', position: [20.6, 0.8, 0.8], processTime: { exp: 60 }, output: 'out' },
        { type: 'sink', id: 'out' },
      ],
    };
    // Graded in a child process (test/helpers/jobs/agents-grade.ts): the run is seconds of work under load.
    const g = await inChild<ReturnType<typeof grade>>(new URL('./helpers/jobs/agents-grade.ts', import.meta.url), 'gradeTask', 'two-pickers', naive, null);
    expect(g.outcome).toBe('flagged');
    expect(g.checks.some((c) => c.endsWith(':warn'))).toBe(true);
    expect(g.expectations.find((e) => e.name.startsWith('throughput'))?.pass).toBe(false);
  }, 60_000);

  it('invalid scenarios and give-ups are caught', () => {
    const t = task('single-station');
    const bad = structuredClone(t.reference) as unknown as { nodes: Record<string, unknown>[] };
    delete bad.nodes[0]!.output;
    expect(grade(t, bad, null)).toMatchObject({ outcome: 'caught' });
    expect(grade(t, bad, null).reason).toMatch(/^invalid/);
    expect(grade(t, null, 'gave up: no idea')).toMatchObject({ outcome: 'caught', reason: 'no scenario: gave up: no idea' });
  });

  it.skipIf(!built)('caps tool calls, reminds once, and counts no hand-in as caught', async () => {
    const t = task('fixed-batch');
    const chatty: Script = (x) => [
      { calls: Array.from({ length: 10 }, () => ({ name: 'validate_scenario', input: { scenario: x.reference } })) },
      { calls: [{ name: 'run_scenario', input: { scenario: x.reference } }] },
      ...carefulScript(x, 1).slice(-1),
    ];
    const silentModel: Script = () => [{ text: 'Here is my scenario: …' }, { text: 'Done.' }];
    const r = await runBench([t, task('belt-transit-time')], mockProvider({ scripts: { 'fixed-batch': chatty, 'belt-transit-time': silentModel } }), { tries: 1, maxUsd: 100 });
    const [a, b] = r.attempts;
    expect(a!.toolCalls).toBe(8);
    expect(a!.outcome).toBe('correct');
    // The trail lists every call in order, the refused ones marked "!", so a run can be read back.
    expect(a!.trail).toHaveLength(12);
    expect(a!.trail[7]).toMatch(/^validate_scenario: \{"valid":true/);
    expect(a!.trail[8]).toMatch(/^validate_scenario!: No tool calls left \(8 used\)/);
    expect(a!.trail.at(-1)).toBe('submit_scenario: Received.');
    expect(b!.trail).toEqual([]);
    expect(b!.outcome).toBe('caught');
    expect(b!.reason).toContain('stopped without handing in');
    expect(b!.turns).toBe(2);
  }, 60_000);

  it.skipIf(!built)('stops before the budget is exceeded', async () => {
    const r = await runBench(TASKS.slice(0, 3), mockProvider({ fallback: submit(null) }), { tries: 3, maxUsd: 0.18, maxTokens: 16000 });
    expect(r.summary.stopped).toMatch(/limit/);
    expect(r.attempts.length).toBeLessThan(9);
    expect(r.summary.costUsd).toBeLessThanOrEqual(0.18);
  });

  it('Wilson intervals', () => {
    const a = wilson(5, 10);
    expect(a.low).toBeCloseTo(0.2366, 3);
    expect(a.high).toBeCloseTo(0.7634, 3);
    expect(wilson(0, 10).high).toBeCloseTo(0.2775, 3);
    expect(wilson(0, 0).rate).toBeNaN();
  });
});

// Round 1 changes after the first real run (docs/ai.md, "Round 1 changes"). Each changed task
// still grades its reference correct (the mock run above) and still grades the mistake it
// targets as not correct. The fixtures are scenarios models submitted in that run, and a few
// with one thing changed (var-*).
describe('assistant benchmark round 1', () => {
  const { readFileSync } = (globalThis as any).process.getBuiltinModule('node:fs');
  const fx = (f: string): ScenarioSpec => JSON.parse(readFileSync(`test/fixtures/agents-bench/round1/${f}.json`, 'utf8'));
  const gradeJob = new URL('./helpers/jobs/agents-grade.ts', import.meta.url);
  type G = ReturnType<typeof grade>;
  const many = (list: [string, ScenarioSpec][]) => inChild<G[]>(gradeJob, 'gradeMany', list);
  const missed = (g: G) => g.expectations.filter((e) => !e.pass).map((e) => e.name);
  const at = <T extends ScenarioSpec>(s: T, duration: number): T => ({ ...s, duration });

  it('mm1-time-in-system grades time in system less the empty-belt transit, and still rejects deterministic service', async () => {
    const t = task('mm1-time-in-system');
    const md1 = structuredClone(t.reference);
    for (const n of md1.nodes) if (n.type === 'station') n.processTime = 45;
    const [s1, h1, d] = await many([
      [t.id, fx('S-mm1-time-in-system-1')], // 300 m at 1 m/s: 300 s of transit
      [t.id, fx('H-mm1-time-in-system-1')], // 300 m at the default 0.8 m/s plus a 5 m outfeed: 381 s
      [t.id, md1], // M/D/1: W = 112.5 s
    ]);
    expect(s1!.outcome, s1!.reason).toBe('correct');
    expect(h1!.outcome, h1!.reason).toBe('correct');
    expect(d!.outcome).not.toBe('correct');
    expect(missed(d!)).toContain('Poisson arrivals at 60/h and exponential service with a mean of 45 s');
  }, 120_000);

  it('two-pickers runs 4 h with a ceiling on time in system: head-of-line blocking is not sharing the work', async () => {
    const t = task('two-pickers');
    expect(t.prompt).toContain('Run 4 h.');
    const [spurs, h1, s2] = await many([
      [t.id, at(fx('var-S-two-pickers-2-spurs'), 14400)], // the same layout with a spur to each station
      [t.id, at(fx('H-two-pickers-1'), 14400)],
      [t.id, at(fx('S-two-pickers-2'), 14400)],
    ]);
    expect(spurs!.outcome, spurs!.reason).toBe('correct');
    for (const g of [h1!, s2!]) {
      expect(g.outcome).not.toBe('correct');
      expect(missed(g)).toContain('mean time in system (s) ≤ 500');
    }
  }, 120_000);

  it('three-packers asks for three stations, and one station of capacity 3 is still wrong', async () => {
    const t = task('three-packers');
    expect(t.prompt).toMatch(/Three separate packing stations, one packer each/);
    const [g] = await many([[t.id, fx('S-three-packers-2')]]);
    expect(g!.outcome).not.toBe('correct');
    expect(missed(g!)).toContain('3 station nodes');
  }, 60_000);

  it('shared-crew names where totes go; stations with no output are wrong and now flagged', async () => {
    const t = task('shared-crew');
    expect(t.prompt).toContain('Finished totes from both stations go to one outbound point.');
    const bare = structuredClone(t.reference);
    for (const n of bare.nodes) if (n.type === 'station') delete (n as { output?: string }).output;
    const [h3, b] = await many([
      [t.id, fx('H-shared-crew-3')],
      [t.id, bare],
    ]);
    for (const g of [h3!, b!]) {
      expect(g.outcome).toBe('flagged');
      expect(g.checks.some((c) => c.endsWith(':station outputs:warn'))).toBe(true);
    }
  }, 60_000);

  it('a rate profile steps where two points share an hour and ramps between others, as the schema now says', () => {
    const step = new RateProfile([[0, 60], [12, 60], [12, 180], [24, 180]]);
    expect([0, 11.99, 12, 23.9].map((h) => step.rateAt(h * 3600))).toEqual([60, 60, 180, 180]);
    const ramp = new RateProfile([[0, 60], [12, 180]]);
    expect(ramp.rateAt(6 * 3600)).toBeCloseTo(120, 9);
    expect(ramp.rateAt(18 * 3600)).toBeCloseTo(120, 9); // back down towards 60 at midnight
    expect(rateSchema.description).toContain('[[0, 60], [12, 60], [12, 180], [24, 180]]');
    const s = structuredClone(task('step-demand').reference);
    for (const n of s.nodes) if (n.type === 'source') n.rate = [[0, 60], [12, 60], [12, 180], [24, 180]];
    expect(validateScenario(s)).toEqual([]);
  });

  it('fleet-sizing allows 5 to 10 vehicles (twice the 5 needed), not 4 or 11', () => {
    const t = task('fleet-sizing');
    const e = t.expect.find((x) => x.name === '5 to 10 vehicles')!;
    const withVehicles = (v: number) => {
      const s = structuredClone(t.reference);
      for (const n of s.nodes) if (n.type === 'fleet') n.vehicles = v;
      return e.check({ spec: s, nodeCount: {}, runs: [], mean: () => NaN }).pass;
    };
    expect([4, 5, 10, 11].map(withVehicles)).toEqual([false, true, true, false]);
  });

  it('fleet layouts with one long lane or a coarse loop are flagged by "fleet traffic"; the same with fine waypoints and homes is correct', async () => {
    const [s1, s2, fine] = await many([
      ['amr-shuttle-run', fx('S-amr-shuttle-run-1')],
      ['fleet-sizing', fx('S-fleet-sizing-2')],
      ['amr-shuttle-run', fx('var-S-amr-2-fine-homes')],
    ]);
    for (const g of [s1!, s2!]) {
      expect(g.outcome).toBe('flagged');
      expect(g.checks.some((c) => c.endsWith(':fleet traffic:warn'))).toBe(true);
    }
    expect(fine!.outcome, fine!.reason).toBe('correct');
  }, 120_000);

  it('the goods-to-person prompts name the Zipf exponent; the default exponent still misses the band', async () => {
    for (const id of ['gtp-single-line', 'gtp-multi-line']) {
      const t = task(id);
      expect(t.prompt).toContain('SKU popularity follows a Zipf distribution with exponent 0.8.');
      expect(t.reference.demand?.[0]?.skus).toMatchObject({ zipf: 0.8 });
    }
    const [dflt, z] = await many([
      ['gtp-multi-line', fx('S-gtp-multi-line-1')], // skus: { count: 300 }, so zipf 1
      ['gtp-multi-line', fx('var-S-gtp-multi-line-1-zipf')], // the same with zipf 0.8
    ]);
    expect(dflt!.outcome).not.toBe('correct');
    expect(z!.outcome, z!.reason).toBe('correct');
  }, 180_000);
});

// Round 2 changes after the second real run (docs/ai.md, "Round 2 changes"). The fixtures in
// test/fixtures/agents-bench/round2 are the scenarios that run graded not correct, with their
// outcomes then in outcomes.json.
describe('assistant benchmark round 2', () => {
  const { readFileSync } = (globalThis as any).process.getBuiltinModule('node:fs');
  const fx = (f: string): ScenarioSpec => JSON.parse(readFileSync(`test/fixtures/agents-bench/round2/${f}.json`, 'utf8'));
  const gradeJob = new URL('./helpers/jobs/agents-grade.ts', import.meta.url);
  type G = ReturnType<typeof grade>;
  const many = (list: [string, ScenarioSpec][]) => inChild<G[]>(gradeJob, 'gradeMany', list);
  const missed = (g: G) => g.expectations.filter((e) => !e.pass).map((e) => e.name);
  const work = (seconds: number) => {
    const s = structuredClone(task('shared-crew').reference);
    for (const n of s.nodes) if (n.type === 'station') n.processTime = seconds;
    return s;
  };

  it('shared-crew grades crew work per tote, not a busy floor next to theory: a correct scenario with low draws passes, a wrong work time does not', async () => {
    const t = task('shared-crew');
    const [ref, s2, slow, fast] = await many([
      [t.id, t.reference],
      [t.id, fx('S-shared-crew-2')], // right, but its sources drew 111 arrivals in 2 h against 120 expected
      [t.id, work(60)],
      [t.id, work(30)],
    ]);
    expect(ref!.outcome, ref!.reason).toBe('correct');
    // Work only, from reaching the station to finishing: exactly the 45 s, with no walking in it.
    expect(ref!.expectations.find((e) => e.name.startsWith('mean crew work per tote'))!.detail).toBe('mean crew work per tote (s) = 45');
    expect(s2!.outcome, s2!.reason).toBe('correct');
    for (const g of [slow!, fast!]) {
      expect(g.outcome).not.toBe('correct');
      expect(missed(g)).toContain('mean crew work per tote (s) 43–48');
    }
    // 60 s of work keeps each person 0.5 busy, inside the busy band: only the work per tote tells it apart.
    expect(missed(slow!)).toEqual(['mean crew work per tote (s) 43–48']);
    // A crew that walks home between totes (a fair reading of the prompt) does the same work: correct (it was 49.2 s
    // with walking counted, graded silent in the run of 22 December 2026).
    const home = structuredClone(t.reference!);
    for (const n of home.nodes) if (n.type === 'crew') n.returnHome = true;
    const [h] = await many([[t.id, home]]);
    expect(h!.outcome, h!.reason).toBe('correct');
  }, 120_000);

  it('fleets whose two-way lanes lock up are flagged by "fleet lockups"; the same loops made one-way are correct', async () => {
    const oneWay = (s: ScenarioSpec): ScenarioSpec => {
      const c = structuredClone(s);
      for (const n of c.nodes) if (n.type === 'fleet') n.lanes = n.lanes.map(([a, b]) => [a, b, 'one-way'] as [string, string, 'one-way']);
      return c;
    };
    const [h2, h3, h2one, h3one] = await many([
      ['amr-shuttle-run', fx('H-amr-shuttle-run-2')],
      ['amr-shuttle-run', fx('H-amr-shuttle-run-3')],
      ['amr-shuttle-run', oneWay(fx('H-amr-shuttle-run-2'))],
      ['amr-shuttle-run', oneWay(fx('H-amr-shuttle-run-3'))],
    ]);
    for (const g of [h2!, h3!]) {
      expect(g.outcome, g.reason).toBe('flagged');
      expect(g.checks).toContain('1:fleet lockups:warn');
    }
    expect(h3!.checks.filter((c) => c.endsWith(':fleet lockups:warn'))).toHaveLength(3);
    for (const g of [h2one!, h3one!]) expect(g.outcome, g.reason).toBe('correct');
  }, 180_000);

  it('the plain schema the models get says how track exits block and that lanes are two-way unless one-way, and still fits whole', () => {
    const text = JSON.stringify(scenarioJsonSchema);
    expect(text).toContain('holds up every load behind it, even when another exit is free');
    expect(text).toContain('give each station its own short spur');
    expect(text).toContain('Lanes are two-way unless marked [from, to, \\"one-way\\"]');
    expect(text).toContain('use a loop of one-way lanes');
    // The benchmark and the in-page assistant give tool results of up to 40,000 characters.
    expect(text.length).toBeLessThan(40_000);
  });
});

// Round 3 changes after the third real run (docs/ai.md). The fixtures in
// test/fixtures/agents-bench/round3 are the scenarios that run graded not correct, with their
// outcomes then in outcomes.json.
describe('assistant benchmark round 3', () => {
  const { readFileSync } = (globalThis as any).process.getBuiltinModule('node:fs');
  const fx = (f: string): ScenarioSpec => JSON.parse(readFileSync(`test/fixtures/agents-bench/round3/${f}.json`, 'utf8'));
  const gradeJob = new URL('./helpers/jobs/agents-grade.ts', import.meta.url);
  type G = ReturnType<typeof grade>;
  const many = (list: [string, ScenarioSpec][]) => inChild<G[]>(gradeJob, 'gradeMany', list);

  it('two picker stations of capacity 3 (six pickers) are flagged by "station places", no longer silent; the capacity-2 reference stays correct and quiet', async () => {
    const [h2, two] = await many([
      ['two-pickers', fx('H-two-pickers-2')],
      ['two-up-station', task('two-up-station').reference],
    ]);
    expect(h2!.outcome, h2!.reason).toBe('flagged');
    expect(h2!.checks).toEqual(['1:station places:warn', '2:station places:warn', '3:station places:warn']);
    expect(h2!.expectations.filter((e) => !e.pass).map((e) => e.name)).toEqual(['mean station utilisation 0.63–0.87']);
    expect(two!.outcome, two!.reason).toBe('correct');
    expect(two!.checks.filter((c) => c.includes('station places'))).toEqual([]);
  }, 120_000);

  it('a KPI with both count and rate is caught, and the error says to make one KPI for each', () => {
    for (const [id, f] of [['single-forklift', 'H-single-forklift-1'], ['three-packers', 'H-three-packers-3']] as const) {
      const g = grade(task(id), fx(f), null);
      expect(g.outcome).toBe('caught');
      expect(g.reason).toContain('kpis[0]: give exactly one of count, rate, mean, utilisation (it has count and rate: make one KPI for each)');
    }
  });

  it('the plain schema the models get says what station capacity is and that a KPI gives one figure, and still fits whole', () => {
    const s = scenarioJsonSchema as unknown as { properties: { kpis: { description?: string }; nodes: { items: { oneOf: { properties: Record<string, { const?: string; description?: string }> }[] } } } };
    const station = s.properties.nodes.items.oneOf.find((n) => n.properties.type?.const === 'station')!;
    expect(station.properties.capacity!.description).toMatch(/^Loads worked on at once \(people or machine places\), not room to wait\./);
    expect(s.properties.kpis.description).toMatch(/exactly one of count, rate, mean, utilisation: one figure per KPI/);
    expect(JSON.stringify(scenarioJsonSchema).length).toBeLessThan(40_000);
  });
});

// The command line with the anthropic provider against a fake Claude API (the SDK
// with a stand-in for fetch): no network, no key, nothing spent.
describe.skipIf(!built)('assistant benchmark: when the API fails', () => {
  const KEY = 'sk-ant-test-NOT-A-REAL-KEY-0123';
  const bench = async (replies: FakeReply[] | ((n: number) => FakeReply), tries = 1) => {
    const out: string = mkdtempSync(join(tmpdir(), 'of3d-bench-fail-'));
    const api = fakeClaudeApi(replies);
    const logs: string[] = [];
    const errors: string[] = [];
    const code = await benchCli(['--provider', 'anthropic', '--model', 'claude-haiku-5-5', '--tasks', 'single-station', '--tries', String(tries), '--concurrency', '1', '--out', out], {
      apiKey: KEY,
      fetch: api.fetch,
      log: (l) => logs.push(l),
      error: (l) => errors.push(l),
    });
    const files: string[] = readdirSync(out);
    return { code, requests: api.requests, files, out, logs: logs.join('\n'), errors };
  };

  it.each([
    ['401 (bad key)', REPLIES.auth, /401 authentication_error: invalid x-api-key\): check ANTHROPIC_API_KEY/],
    ['403 (no permission)', REPLIES.permission, /403 permission_error.*no access to this model or workspace/],
    ['400 (credit balance too low)', REPLIES.credit, /400 invalid_request_error: Your credit balance is too low.*add credits under Billing in the Claude Console/],
  ])('a %s exits 1 with a one-line hint after one request, and writes no results', async (_name, reply, hint) => {
    const r = await bench([reply], 3);
    expect(r.code).toBe(1);
    expect(r.errors).toHaveLength(1);
    expect(r.errors[0]).toMatch(hint);
    expect(r.errors[0]).toContain('No attempt finished; no results written.');
    expect(r.errors[0]).not.toContain('\n');
    expect(r.requests).toBe(1);
    expect(r.files).toEqual([]);
    expect(r.logs + r.errors.join('')).not.toContain(KEY);
  }, 60_000);

  it('a refusal after some attempts finished exits 1 and keeps their results, marked as stopped early', async () => {
    // Each attempt answers twice in text (no hand-in) and ends; the third request is refused.
    const r = await bench((n) => (n < 2 ? { status: 200, text: 'No scenario.' } : REPLIES.credit), 3);
    expect(r.code).toBe(1);
    expect(r.errors[0]).toMatch(/add credits under Billing.*Results of the 1 attempt that finished were written\./);
    expect(r.files.sort()).toHaveLength(2);
    const md: string = readFileSync(join(r.out, r.files.find((f) => f.endsWith('.md'))!), 'utf8');
    expect(md).toContain('**Stopped early:** stopped on an error: The Claude API rejected the request (400');
    const json = JSON.parse(readFileSync(join(r.out, r.files.find((f) => f.endsWith('.json'))!), 'utf8'));
    expect(json.summary.attempts).toBe(1);
    expect(json.summary.error).toMatch(/^The Claude API rejected the request \(400/);
  }, 60_000);

  it('a 429, a 500 and a 529 are retried by the SDK and the run finishes', async () => {
    const r = await bench((n) => (n === 0 ? REPLIES.rateLimit : n === 1 ? REPLIES.server : n === 2 ? REPLIES.overloaded : { status: 200, text: 'No scenario.' }), 1);
    expect(r.errors).toEqual([]);
    expect(r.code).toBe(0);
    expect(r.requests).toBe(5);
    expect(r.files).toHaveLength(2);
    const json = JSON.parse(readFileSync(join(r.out, r.files.find((f) => f.endsWith('.json'))!), 'utf8'));
    expect(json.summary.attempts).toBe(1);
    expect(json.summary.error).toBeNull();
    expect(json.summary.stopped).toBeNull();
  }, 60_000);
});
