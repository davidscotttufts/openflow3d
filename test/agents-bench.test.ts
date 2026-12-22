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
