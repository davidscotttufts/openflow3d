// The benchmark's command line and grading, rc.9 regrade: a budget stop with no
// attempt finished writes nothing and exits 1; --price is checked and is for the
// anthropic provider; --list follows --tasks; a scenario over the tools' 2 days
// is caught, not silent; a hand-in in the same turn as a give-up is graded.
import { describe, expect, it } from 'vitest';
import { TASKS } from '../bench/agents/tasks.js';
import { grade } from '../bench/agents/grade.js';
import { runBench } from '../bench/agents/runner.js';
import { mockProvider } from '../bench/agents/providers/mock.js';
import { benchCli } from '../bench/agents/cli.js';
import { createTools } from '../bench/agents/tools.js';
import { scenarioJsonSchema } from '../src/scenario/schema.js';
import { distFresh } from './helpers/dist.js';

const mod = (m: string) => import(m) as Promise<any>; // eslint-disable-line @typescript-eslint/no-explicit-any
const { mkdtempSync, readdirSync } = await mod('node:fs');
const { tmpdir } = await mod('node:os');
const { join } = await mod('node:path');

const built = distFresh();
const task = (id: string) => TASKS.find((x) => x.id === id)!;
const cli = async (args: string[]) => {
  const logs: string[] = [];
  const errors: string[] = [];
  let code: number;
  try {
    code = await benchCli(args, { log: (l) => logs.push(l), error: (l) => errors.push(l) });
  } catch (e) {
    errors.push((e as Error).message);
    code = -1;
  }
  return { code, logs, errors };
};

describe('assistant benchmark: command line and grading', () => {
  it.skipIf(!built)('a budget stop before any attempt finishes exits 1 and writes nothing', async () => {
    const out: string = mkdtempSync(join(tmpdir(), 'of3d-bench-stop-'));
    const r = await cli(['--tasks', 'single-station,two-pickers', '--tries', '2', '--max-usd', '0.1', '--out', out]);
    expect(r.code).toBe(1);
    expect(r.errors.join('\n')).toMatch(/^bench:agents: stopped before passing the \$0\.1 limit[^\n]*\. No attempt finished; no results written\.$/);
    expect(readdirSync(out)).toEqual([]);
  }, 60_000);

  it('checks --price, and --list lists only the --tasks given', async () => {
    expect((await cli(['--provider', 'anthropic', '--price', '1,,2'])).errors[0]).toMatch(/--price takes input,output\[,cacheRead,cacheWrite\].*not "1,,2"/);
    expect((await cli(['--price', '1,5'])).errors[0]).toMatch(/--price is for --provider anthropic/);
    const listed = await cli(['--list', '--tasks', 'single-station,two-pickers']);
    expect(listed.code).toBe(0);
    expect(listed.logs.map((l) => l.split(' ')[0])).toEqual(['single-station', 'two-pickers']);
    expect((await cli(['--list'])).logs).toHaveLength(TASKS.length);
  });

  it('a scenario longer than the tools run is caught (it is never run), not silent', () => {
    const t = task('single-station');
    const g = grade(t, { ...t.reference, duration: 259_200 }, null);
    expect(g).toMatchObject({ outcome: 'caught', expectations: [], checks: [] });
    expect(g.reason).toBe('too long to grade: duration 259200 s is over 172800 s, which the tools refuse too');
  });

  it.skipIf(!built)('scenario_schema comes whole, as in earlier rounds, not cut short', async () => {
    const tools = await createTools();
    try {
      const r = await tools.call('scenario_schema', {});
      expect(r.isError).toBe(false);
      expect(JSON.parse(r.text)).toEqual(JSON.parse(JSON.stringify(scenarioJsonSchema)));
    } finally {
      tools.close();
    }
  }, 60_000);

  it.skipIf(!built)('a turn that hands in a scenario and gives up is graded on the scenario', async () => {
    const t = task('single-station');
    const both = () => [{ calls: [{ name: 'submit_scenario', input: { scenario: t.reference } }, { name: 'give_up', input: { reason: 'unsure' } }] }];
    const r = await runBench([t], mockProvider({ scripts: { 'single-station': both } }), { tries: 1, maxUsd: 100 });
    expect(r.attempts[0]!.outcome).toBe('correct');
  }, 60_000);
});
