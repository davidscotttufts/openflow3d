// `openflow3d run --states`: segments as CSV (with a summary beside it) or JSON,
// the KPIs unchanged with it on, and the flag's checks. Runs the built CLI.
import { describe, expect, it } from 'vitest';
import { distFresh } from './helpers/dist.js';
import { runNode } from './helpers/spawn.js';

const mod = (m: string) => import(m) as Promise<any>;
const { mkdtempSync, readFileSync } = await mod('node:fs');
const { tmpdir } = await mod('node:os');
const { join } = await mod('node:path');

const built = distFresh();
const bin = new URL('../bin/openflow3d.mjs', import.meta.url).pathname;
const scenario = new URL('../examples/scenarios/goods-to-person-failures.json', import.meta.url).pathname;
const dir: string = mkdtempSync(join(tmpdir(), 'of3d-states-'));
const cli = async (...args: string[]) => {
  const r = await runNode([bin, ...args], { timeout: 55_000 });
  return { code: r.code ?? -1, out: r.out, err: r.err };
};

describe.skipIf(!built)('openflow3d run --states', () => {
  it('writes CSV and a summary CSV, and leaves the KPIs as they were', async () => {
    const csv = join(dir, 'states.csv');
    const plain = await cli('run', scenario, '--duration', '3600', '--json');
    const withStates = await cli('run', scenario, '--duration', '3600', '--json', '--states', csv);
    expect(withStates.code).toBe(0);
    expect(withStates.out).toBe(plain.out);
    const rows = readFileSync(csv, 'utf8').trim().split('\n');
    expect(rows[0]).toBe('resource,state,from,to,duration');
    expect(rows.some((r: string) => /,down,/.test(r))).toBe(true);
    const summary = readFileSync(join(dir, 'states.summary.csv'), 'utf8').trim().split('\n');
    expect(summary[0]).toMatch(/^resource,busy_s,/);
    // Each resource's seconds add up to the run.
    for (const r of summary.slice(1)) {
      const cells = r.split(',').slice(1, 8).map(Number);
      expect(cells.reduce((a: number, b: number) => a + b, 0)).toBeCloseTo(3600, 3);
    }
  }, 60_000);

  it('writes JSON with segments and summary', async () => {
    const out = join(dir, 'states.json');
    const r = await cli('run', scenario, '--duration', '300', '--states', out);
    expect(r.code).toBe(0);
    expect(r.out).toContain(`Resource states → ${out}`);
    const log = JSON.parse(readFileSync(out, 'utf8'));
    expect(log).toMatchObject({ from: 0, to: 300, dropped: 0 });
    expect(log.resources).toContain('pick1');
    expect(log.summary).toHaveLength(log.resources.length);
  }, 60_000);

  it('checks the file name and where the flag applies', async () => {
    expect((await cli('run', scenario, '--states', join(dir, 'x.txt'))).err).toMatch(/--states must name a \.csv or \.json file/);
    expect((await cli('check', scenario, '--states', join(dir, 'x.csv'))).err).toMatch(/--states does not apply to check/);
    expect((await cli('run', scenario, '--states', scenario.replace(/\.json$/, '.json'))).err).toMatch(/output is the input file/);
  }, 60_000);
});
