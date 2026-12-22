// The assistant benchmark harness (bench/agents), run offline with the mock
// provider: every task's reference scenario must grade correct, wrong
// answers must grade caught, flagged or silent, and the tool cap and budget must hold.
import { describe, expect, it } from 'vitest';
import { TASKS } from '../bench/agents/tasks.js';
import { grade } from '../bench/agents/grade.js';
import { runBench, wilson } from '../bench/agents/runner.js';
import { carefulScript, mockProvider, type Script } from '../bench/agents/providers/mock.js';
import { RateProfile, validateScenario, type ScenarioSpec } from '../src/core/index.js';
import { rate as rateSchema } from '../src/scenario/schema.js';
import { runNode } from './helpers/spawn.js';
import { inChild } from './helpers/child.js';
import { distFresh } from './helpers/dist.js';

const mod = (m: string) => import(m) as Promise<any>;
const { existsSync } = await mod('node:fs');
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
    // The round 1 checks ("station outputs", "fleet traffic") never warn on a reference, on any grading seed.
    expect(r.attempts.flatMap((a) => a.checks.filter((c) => /:(station outputs|fleet traffic):/.test(c)).map((c) => `${a.task} ${c}`))).toEqual([]);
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
