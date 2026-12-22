// A run with a real language model as the in-run decision maker, replayed exactly
// (examples/ai/llm-recorded). The owner records it once with a key (record.mjs);
// here it is replayed offline from cache.json, with no model calls, and must match
// run.json exactly. Before that recording exists the replay test is skipped.
import { describe, expect, it } from 'vitest';
import { distFresh } from './helpers/dist.js';

// Node modules through variables: the project has no Node type declarations.
const mod = (m: string) => import(/* @vite-ignore */ m) as Promise<any>;
const { existsSync, readFileSync } = await mod('node:fs');
const { spawnSync } = await mod('node:child_process');
const { fileURLToPath } = await mod('node:url');
const proc = (globalThis as any).process;

const dir = new URL('../examples/ai/llm-recorded/', import.meta.url);
const cacheFile = fileURLToPath(new URL('cache.json', dir));
const runFile = fileURLToPath(new URL('run.json', dir));
const recorded: boolean = existsSync(cacheFile) && existsSync(runFile);
const built = distFresh();
// The example runs the built library (dist/).
const ex = built ? await mod(fileURLToPath(new URL('setup.mjs', dir))) : null;
const recorder = built ? await mod(fileURLToPath(new URL('record.mjs', dir))) : null;

/** Run a script of the example with no API key in its environment. */
const script = (name: string, ...args: string[]) => {
  const env = { ...proc.env };
  delete env.ANTHROPIC_API_KEY;
  return spawnSync(proc.execPath, [fileURLToPath(new URL(name, dir)), ...args], { env, encoding: 'utf8' });
};

describe('llm-recorded: the recorded run', () => {
  if (!recorded) {
    it.skip('is replayed exactly: no recording yet. examples/ai/llm-recorded/cache.json and run.json are made by the owner with `ANTHROPIC_API_KEY=... node examples/ai/llm-recorded/record.mjs` (see docs/agents.md)', () => {});
    return;
  }
  it.skipIf(!built)('replays offline with the KPIs of run.json exactly and no model calls', async () => {
    const record = JSON.parse(readFileSync(runFile, 'utf8'));
    const cache = JSON.parse(readFileSync(cacheFile, 'utf8'));
    const model = ex.noModel(record.model);
    const replayed = await ex.runExample({ model, cache, offline: true, maxCalls: record.settings.maxCalls });
    expect(ex.sameRun(record, replayed)).toEqual([]);
    expect(replayed.kpis).toEqual(record.kpis);
    expect(replayed.stats.calls).toBe(0);
    expect(model.calls).toBe(0);
    expect(replayed.decisions).toBeGreaterThan(0);
  }, 120_000);
  it.skipIf(!built)('replay.mjs passes', () => {
    const r = script('replay.mjs');
    expect(r.stderr).toBe('');
    expect(r.status).toBe(0);
    expect(r.stdout).toContain('repeats run.json exactly');
  }, 120_000);
});

describe.skipIf(!built)('llm-recorded: record and replay with the local fake model', () => {
  it('a recording replays exactly offline, and one changed answer is caught', async () => {
    const live = await ex.runExample({ model: ex.fakeModel() });
    const record = { ...live, stats: { ...live.stats } };
    expect(live.stats.calls).toBeGreaterThan(20);
    const waits = Object.values(live.cache as Record<string, string>).filter((t) => t.includes('"wait"')).length;
    expect(waits).toBeGreaterThan(0);

    const model = ex.noModel(ex.fakeModel().name);
    const again = await ex.runExample({ model, cache: live.cache, offline: true });
    expect(ex.sameRun(record, again)).toEqual([]);
    expect(model.calls).toBe(0);

    // The same cache under another model name is not this run's: every decision falls back.
    const other = await ex.runExample({ model: ex.noModel('local/another-model'), cache: live.cache, offline: true });
    expect(ex.sameRun(record, other).length).toBeGreaterThan(0);

    // Change one recorded dispatch to the other forklift: the replay no longer matches.
    const cache = { ...live.cache } as Record<string, string>;
    const k = Object.keys(cache).find((key) => /"vehicle": 0\}/.test(cache[key]!));
    expect(k).toBeDefined();
    cache[k!] = cache[k!]!.replace('"vehicle": 0}', '"vehicle": 1}');
    const edited = await ex.runExample({ model: ex.noModel(ex.fakeModel().name), cache, offline: true });
    expect(ex.sameRun(record, edited).length).toBeGreaterThan(0);
  }, 180_000);

  it('the default run costs at most US$1 with claude-haiku-5-5', () => {
    const most = recorder.maxCostUSD({ input: 0.1, output: 0.5 }, ex.DEFAULT_MAX_CALLS);
    expect(most).toBeGreaterThan(0);
    expect(most).toBeLessThan(1);
  });

  it('record.mjs refuses a run that could cost over US$1, and starts nothing', () => {
    const r = script('record.mjs', '--force', '--max-calls', '100000');
    expect(r.status).toBe(1);
    expect(r.stdout).toMatch(/Most this run can cost: US\$[0-9.]+/);
    expect(r.stderr).toContain('over US$1');
  });

  it('record.mjs needs ANTHROPIC_API_KEY for a real model and names it', () => {
    const r = script('record.mjs', '--force');
    expect(r.status).toBe(1);
    expect(r.stderr).toContain('Set ANTHROPIC_API_KEY');
  });

  it('record.mjs checks its options', () => {
    expect(script('record.mjs', '--max-calls', '0').stderr).toContain('--max-calls must be a whole number');
    expect(script('record.mjs', '--price', 'cheap').stderr).toContain('--price must be');
    expect(script('record.mjs', '--force', '--model', 'unknown-model').stderr).toContain('No price known for unknown-model');
    expect(script('record.mjs', '--maxcalls', '3').stderr).toContain('unknown option');
  });
});
