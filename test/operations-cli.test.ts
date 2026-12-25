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

  it('forecast-trucks gives a row per truck, and JSON', async () => {
    const args = ['forecast-trucks', path('examples/operations/truck-yard.json'), '--operations', path('examples/operations/truck-yard-operations.json'), '--now', '7200', '--seeds', '3'];
    const r = await cli(...args);
    expect([r.code, r.err]).toEqual([0, '']);
    expect(r.out).toMatch(/3 runs on from 2:00/);
    expect(r.out).toMatch(/T01 +left/);
    expect(JSON.parse((await cli(...args, '--json')).out).trucks).toHaveLength(30);
    expect((await cli('forecast-trucks', path('examples/operations/truck-yard.json'))).code).not.toBe(0);
    // The trucks that have really come, from a file.
    const gate = await cli(...args, '--arrivals', path('examples/operations/import/gate.csv'));
    expect(gate.err).toMatch(/line 6: truck "T99" is not booked; not used/);
    expect(gate.out).toMatch(/T01 +left/);
    expect(gate.out).toMatch(/T04 +missing/);
    expect((await cli(...args, '--start', '2026-03-02')).err).toMatch(/--start goes with --arrivals/);
  }, 120_000);

  it('work-by-hour gives a row per hour for each crew and fleet', async () => {
    const args = ['work-by-hour', path('examples/operations/forklift-crew.json'), '--operations', path('examples/operations/forklift-crew-operations.json'), '--duration', '7200', '--seeds', '1-2'];
    const r = await cli(...args);
    expect([r.code, r.err]).toEqual([0, '']);
    expect(r.out).toMatch(/floor: 3 people\n +From +Needed +Possible[^\n]+\n +0:00[^\n]+\n +1:00/);
    expect(JSON.parse((await cli(...args, '--every', '1800', '--json')).out).teams[0].hours).toHaveLength(4);
  }, 120_000);

  it('try-changes runs the example plans', async () => {
    const args = ['try-changes', path('examples/operations/forklift-crew.json'), '--operations', path('examples/operations/forklift-crew-operations.json'), '--changes', path('examples/operations/forklift-crew-changes.json'), '--duration', '10800', '--seeds', '2'];
    const r = await cli(...args);
    expect([r.code, r.err]).toEqual([0, '']);
    expect(r.out).toMatch(/One more forklift from 4:00\n +As it is +Changed +Difference/);
    expect(JSON.parse((await cli(...args, '--json')).out).results).toHaveLength(3);
  }, 120_000);

  it('find-problems lists what went wrong, worst first', async () => {
    const args = ['find-problems', path('examples/operations/truck-yard.json'), '--operations', path('examples/operations/truck-yard-operations.json'), '--seed', '5'];
    const r = await cli(...args);
    expect([r.code, r.err]).toEqual([0, '']);
    expect(r.out).toMatch(/\n +1 +late +T11 [^\n]+door3 +left [^\n]+ late; it came [^]+why-late with --truck T11 --seed 5/);
    expect((await cli(...args, '--streams', 'shared')).out).not.toMatch(/why-late with --truck/);
    expect(JSON.parse((await cli(...args, '--json')).out).problems[0]).toMatchObject({ kind: 'late', level: 1 });
  }, 120_000);

  it('maintenance lists the days and those that leave too few', async () => {
    const args = ['maintenance', path('examples/operations/forklift-crew.json'), '--operations', path('examples/operations/forklift-crew-operations.json'), '--jobs', path('examples/operations/forklift-crew-maintenance.json'), '--days', '7', '--seeds', '1-2'];
    const r = await cli(...args);
    expect([r.code, r.err]).toEqual([0, '']);
    expect(r.out).toMatch(/^7 days, from day 0. Days that leave too few: 2 \(3, 4\)\. Tight: none\./);
    expect(r.out).toMatch(/Day 3: too few\n[^]+ ! 1:00-2:00 +forklifts: /);
    expect(JSON.parse((await cli(...args, '--json')).out).days).toHaveLength(7);
  }, 120_000);

  it('why-late tells how a truck came to be late', async () => {
    const args = ['why-late', path('examples/operations/truck-yard.json'), '--operations', path('examples/operations/truck-yard-operations.json'), '--seed', '5', '--seeds', '1-2'];
    const r = await cli(...args);
    expect([r.code, r.err]).toEqual([0, '']);
    expect(r.out).toMatch(/^T11 at door3, left [^\n]+ late\n[^]+T12 was at door3[^]+T12, which was there before it[^]+book T11 for/);
    expect(JSON.parse((await cli(...args, '--no-fixes', '--json')).out).fixes).toEqual([]);
    // Whole minutes as the clock times are, or seconds under a minute: not "0.83 min".
    const t01 = await cli('why-late', path('examples/operations/truck-yard.json'), '--operations', path('examples/operations/truck-yard-operations.json'), '--truck', 'T01', '--seed', '5', '--no-fixes');
    expect(t01.out).toMatch(/came 50 s before its time/);
    expect(t01.out).not.toMatch(/\d\.\d+ min/);
  }, 120_000);

  it('import-operations writes a file that runs, lists the rows left out, and with --strict writes nothing', async () => {
    const { existsSync, mkdtempSync, rmSync } = await ((m: string) => import(m) as Promise<any>)('node:fs');
    const dir = mkdtempSync('/tmp/of3d-import-');
    const ship = path('examples/operations/ship-waves.json');
    const args = ['import-operations', ship, '--operations', path('examples/operations/ship-waves-operations.json'), '--trucks', path('examples/operations/import/trucks.csv'), '--orders', path('examples/operations/import/orders.csv'), '--docks', 'D1=door-1,D2=door-2', '--start', '2026-03-02 06:00'];
    try {
      const r = await cli(...args, '-o', `${dir}/ops.json`);
      expect(r.code).toBe(0);
      expect(r.err).toContain('trucks.csv:10: there is no dock "D7"');
      expect((await cli('validate', ship, '--operations', `${dir}/ops.json`, '--strict')).code).toBe(0);
      const strict = await cli(...args, '-o', `${dir}/strict.json`, '--strict');
      expect([strict.code, existsSync(`${dir}/strict.json`)]).toEqual([1, false]);
    } finally {
      rmSync(dir, { recursive: true });
    }
  }, 120_000);

  it('plan-actual says how far the work is behind its bookings, and how far it still gets', async () => {
    const args = ['plan-actual', site, '--operations', ops, '--now', '9000', '--seeds', '1-3'];
    const r = await cli(...args);
    expect(r.code).toBe(0);
    expect(r.out).toMatch(/^At 2:30: \d+ loads? (ahead of|behind) the bookings/);
    expect(r.out).toMatch(/2:30 now/);
    const j = JSON.parse((await cli(...args, '--json')).out);
    expect(j).toMatchObject({ now: 9000, runs: 3 });
    expect((await cli('plan-actual', site)).err).toMatch(/give --operations/);
  }, 120_000);

  it('forecast-trucks, plan-actual and handover take times as delay-impact does (7:30, 90m, 1.5h or seconds)', async () => {
    const json = async (...args: string[]) => {
      const r = await cli(...args, '--seeds', '1-2', '--json');
      expect(r.err).toBe('');
      return JSON.parse(r.out);
    };
    expect(await json('forecast-trucks', site, '--operations', ops, '--now', '2:00')).toEqual(await json('forecast-trucks', site, '--operations', ops, '--now', '7200'));
    expect((await json('plan-actual', site, '--operations', ops, '--now', '2.5h')).now).toBe(9000);
    expect((await json('plan-actual', site, '--operations', ops, '--now', '150m', '--until', '4:00'))).toEqual(await json('plan-actual', site, '--operations', ops, '--now', '9000', '--until', '14400'));
    const h = await json('handover', site, '--operations', ops, '--now', '6:00', '--ahead', '2h');
    expect(h).toEqual(await json('handover', site, '--operations', ops, '--now', '21600', '--ahead', '7200'));
    expect((await cli('handover', site, '--operations', ops, '--now', 'six')).err).toMatch(/--now must be seconds \(5400\), a time such as 1:30, or a duration such as 90m or 1\.5h, not "six"/);
    // The library's own name is not said twice.
    expect((await cli('handover', site, '--operations', ops, '--now', '21600', '--ahead', '0')).err).toMatch(/^openflow3d handover: ahead must be from 900 to 86400 seconds, not 0$/m);
  }, 180_000);

  it('handover without -o writes the page to stdout; a terminal gets a one-line hint on stderr', async () => {
    const args = ['handover', site, '--operations', ops, '--now', '6:00', '--seeds', '1-2'];
    const piped = await cli(...args);
    expect(piped.code).toBe(0);
    expect(piped.out).toMatch(/^<!DOCTYPE html>/i);
    expect(piped.err).toBe('');
    // stdout a terminal: a preload makes it look like one.
    const tty = await runNode(['--import', 'data:text/javascript,process.stdout.isTTY=true', path('bin/openflow3d.mjs'), ...args], { timeout: 55_000 });
    expect(tty.out).toBe(piped.out);
    expect(tty.err).toBe('handover: writing HTML to the terminal; use -o file.html\n');
    // JSON on a terminal is meant to be read there: no hint.
    const json = await runNode(['--import', 'data:text/javascript,process.stdout.isTTY=true', path('bin/openflow3d.mjs'), ...args, '--json'], { timeout: 55_000 });
    expect(json.err).toBe('');
  }, 180_000);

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
    expect((await cli('size', site, '--operations', ops)).err).toMatch(/--operations does not apply to size/);
  }, 120_000);
});
