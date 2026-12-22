// A run with a real language model as the in-run decision maker, replayed exactly
// (examples/ai/llm-recorded). The owner records it once with a key (record.mjs);
// here it is replayed offline from cache.json, with no model calls, and must match
// run.json exactly. Before that recording exists the replay test is skipped.
import { describe, expect, it } from 'vitest';
import { distFresh } from './helpers/dist.js';
import { REPLIES, fakeClaudeApi, type FakeReply } from './helpers/fake-claude-api.js';

// Node modules through variables: the project has no Node type declarations.
const mod = (m: string) => import(/* @vite-ignore */ m) as Promise<any>;
const { existsSync, mkdtempSync, readFileSync, writeFileSync } = await mod('node:fs');
const { tmpdir } = await mod('node:os');
const { join } = await mod('node:path');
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

// record.mjs against a fake Claude API (the SDK with a stand-in for fetch): no network, no key.
describe.skipIf(!built)('llm-recorded: record.mjs when the API fails', () => {
  const KEY = 'sk-ant-test-NOT-A-REAL-KEY-0123';
  const run = async (replies: FakeReply[] | ((n: number) => FakeReply), opts: { existing?: boolean } = {}) => {
    const dir: string = mkdtempSync(join(tmpdir(), 'of3d-llm-rec-'));
    const cacheFile = join(dir, 'cache.json');
    const runFile = join(dir, 'run.json');
    if (opts.existing) {
      writeFileSync(cacheFile, 'old cache');
      writeFileSync(runFile, 'old run');
    }
    const api = fakeClaudeApi(replies);
    const lines: string[] = [];
    let error: Error | null = null;
    try {
      await recorder.record(['--force'], { apiKey: KEY, fetch: api.fetch, cacheFile, runFile, log: (l: string) => lines.push(l) });
    } catch (e) {
      error = e as Error;
    }
    const read = (f: string) => (existsSync(f) ? readFileSync(f, 'utf8') : null);
    return { error, requests: api.requests, cache: read(cacheFile), run: read(runFile), out: lines.join('\n') };
  };

  it.each([
    ['401 (bad key)', REPLIES.auth, /401 authentication_error: invalid x-api-key\): check ANTHROPIC_API_KEY/],
    ['403 (no permission)', REPLIES.permission, /403 permission_error.*no access to this model or workspace/],
    ['400 (credit balance too low)', REPLIES.credit, /400 invalid_request_error: Your credit balance is too low.*add credits under Billing in the Claude Console/],
  ])('a %s stops at the first call, says why, and writes nothing', async (_name, reply, hint) => {
    const r = await run([reply], { existing: true });
    expect(r.error?.message).toMatch(hint);
    expect(r.error?.message).toContain('nothing was written');
    expect(r.error?.message).not.toContain(KEY);
    expect(r.out).not.toContain(KEY);
    expect(r.requests).toBe(1);
    // The existing files are left as they were.
    expect(r.cache).toBe('old cache');
    expect(r.run).toBe('old run');
  }, 60_000);

  it('never prints the key, even if the API echoes it', async () => {
    const r = await run([{ status: 401, type: 'authentication_error', message: `invalid x-api-key ${KEY}` }]);
    expect(r.error?.message).toContain('[key]');
    expect(r.error?.message).not.toContain(KEY);
    expect(r.cache).toBeNull();
    expect(r.run).toBeNull();
  }, 60_000);

  it('a call that fails for good (after its retry) means nothing is written', async () => {
    // A lost connection on the 5th request and its retry: two failed calls, one fallback.
    const r = await run((n) => (n === 4 || n === 5 ? { network: true } : { status: 200 }));
    expect(r.error?.message).toMatch(/^2 of \d+ model calls failed .* decisions in all fell back to the built-in rule: this run is not a recording of the model, so nothing was written/);
    expect(r.requests).toBeGreaterThan(20);
    expect(r.cache).toBeNull();
    expect(r.run).toBeNull();
  }, 180_000);

  it('a 429, a 500 and a 529 are retried, and the run is recorded', async () => {
    const r = await run((n) => (n === 0 ? REPLIES.rateLimit : n === 1 ? REPLIES.server : n === 7 ? REPLIES.overloaded : { status: 200 }));
    expect(r.error).toBeNull();
    const rec = JSON.parse(r.run!);
    expect(rec.stats.errors).toBe(0);
    expect(rec.stats.calls).toBe(r.requests - 3);
    expect(rec.usage.inputTokens).toBe(10 * rec.stats.calls);
    expect(Object.keys(JSON.parse(r.cache!)).length).toBeGreaterThan(0);
    expect(r.out).toContain('The offline replay repeats the run exactly');
  }, 180_000);
});

describe('docs/agents.md on the recorded run', () => {
  it('gives the decisions and the prompt size of the committed recording', () => {
    const doc: string = readFileSync(new URL('../docs/agents.md', import.meta.url), 'utf8').replace(/\s+/g, ' ');
    const run = JSON.parse(readFileSync(new URL('../examples/ai/llm-recorded/run.json', import.meta.url), 'utf8'));
    expect(doc).toContain(`The recorded run has ${run.decisions} decisions`);
    const perCall = Math.round(run.usage.inputTokens / run.stats.calls / 10) * 10;
    expect(doc).toContain(`about ${perCall} input tokens a call (${run.usage.inputTokens.toLocaleString('en-US')} over ${run.stats.calls} calls`);
  });
});
