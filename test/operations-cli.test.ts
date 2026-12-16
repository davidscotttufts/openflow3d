// `--operations` on run, check and validate. Runs the built CLI.
import { describe, expect, it } from 'vitest';
import { distFresh } from './helpers/dist.js';
import { runNode } from './helpers/spawn.js';

const built = distFresh();
const path = (f: string) => new URL(`../${f}`, import.meta.url).pathname;
const site = path('examples/operations/truck-yard.json');
const ops = path('examples/operations/truck-yard-operations.json');
const picks = path('examples/operations/person-to-goods-operations.json');
const cli = async (...args: string[]) => {
  const r = await runNode([path('bin/openflow3d.mjs'), ...args], { timeout: 55_000 });
  return { code: r.code ?? -1, out: r.out, err: r.err };
};

describe.skipIf(!built)('openflow3d --operations', () => {
  it('runs a scenario with its operations: their KPIs follow the scenario\'s', async () => {
    const r = await cli('run', site, '--operations', ops, '--duration', '7200', '--json');
    expect(r.code).toBe(0);
    const { kpis } = JSON.parse(r.out);
    expect(Object.keys(kpis)).toEqual(['Pallets received', 'Trucks served', 'No-shows', 'Left after their time', 'Wait for a door (s)']);
    expect(kpis['Trucks served']).toBeGreaterThan(3);
  }, 60_000);

  for (const name of ['truck-yard', 'person-to-goods', 'ship-waves', 'forklift-crew'])
    it(`run --strict passes on ${name}, so every load is accounted for`, async () => {
      const r = await cli('run', path(`examples/operations/${name}.json`), '--operations', path(`examples/operations/${name}-operations.json`), '--strict');
      expect(r.out).toContain('loads conserved');
      expect(r.code).toBe(0);
    }, 60_000);

  it('writes the tasks of a run as CSV or JSON, and refuses another kind of file', async () => {
    const { mkdtempSync, readFileSync, rmSync } = await ((m: string) => import(m) as Promise<any>)('node:fs');
    const dir = mkdtempSync('/tmp/of3d-tasks-');
    try {
      for (const ext of ['csv', 'json']) expect((await cli('run', site, '--operations', ops, '--duration', '7200', '--activities', `${dir}/t.${ext}`)).code).toBe(0);
      const rows = JSON.parse(readFileSync(`${dir}/t.json`, 'utf8'));
      const csv = readFileSync(`${dir}/t.csv`, 'utf8').trimEnd().split('\n');
      expect(rows.length).toBeGreaterThan(0);
      expect(csv).toHaveLength(rows.length + 1);
      const bad = await cli('run', site, '--activities', `${dir}/t.txt`);
      expect(bad.code).toBe(1);
      expect(bad.err).toContain('--activities must name a .csv or .json file');
    } finally {
      rmSync(dir, { recursive: true });
    }
  }, 120_000);

  it('runs the forklift example\'s checks', async () => {
    const r = await cli('check', path('examples/operations/forklift-crew.json'), '--operations', path('examples/operations/forklift-crew-operations.json'));
    expect(r.out + r.err).not.toMatch(/fail/i);
    expect(r.code).toBe(0);
  }, 60_000);

  it('runs the shipping example\'s checks, loads in staging areas included', async () => {
    const ship = [path('examples/operations/ship-waves.json'), '--operations', path('examples/operations/ship-waves-operations.json')];
    expect((await cli('validate', ...ship, '--strict')).code).toBe(0);
    const r = await cli('check', ...ship, '--duration', '7200');
    expect(r.out + r.err).not.toMatch(/fail/i);
    expect(r.code).toBe(0);
  }, 120_000);

  it('validate and check take it, and name a file that doesn\'t fit the scenario', async () => {
    expect((await cli('validate', site, '--operations', ops, '--strict')).code).toBe(0);
    expect((await cli('check', site, '--operations', ops, '--duration', '3600')).code).toBe(0);
    const wrong = await cli('validate', site, '--operations', picks);
    expect(wrong.code).toBe(1);
    expect(wrong.out).toMatch(/pickAreas\[0\]\.crew: there is no "pickers"/);
    const two = await cli('validate', site, site, '--operations', ops);
    expect(two.code).toBe(1);
    expect(two.err).toMatch(/one scenario file, not 2/);
    expect((await cli('compare', site, site, '--operations', ops)).err).toMatch(/--operations does not apply to compare/);
  }, 120_000);
});
