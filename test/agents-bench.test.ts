// The assistant benchmark harness (bench/agents), run offline with the mock
// provider: every task's reference scenario must grade correct, wrong
// answers must grade caught, flagged or silent, and the tool cap and budget must hold.
import { describe, expect, it } from 'vitest';
import { TASKS } from '../bench/agents/tasks.js';
import { grade } from '../bench/agents/grade.js';
import { runBench, wilson } from '../bench/agents/runner.js';
import { carefulScript, mockProvider, type Script } from '../bench/agents/providers/mock.js';
import type { ScenarioSpec } from '../src/core/index.js';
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
      duration: 3600,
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
