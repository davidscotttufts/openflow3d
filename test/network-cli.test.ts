// `openflow3d capacity` and `openflow3d plan-capacity`, and the capacity_curve
// MCP tool. Run the built CLI and server tools (dist/).
import { describe, expect, it } from 'vitest';
import { distFresh } from './helpers/dist.js';
import { runNode } from './helpers/spawn.js';

type Loose = any; // eslint-disable-line @typescript-eslint/no-explicit-any
const mod = (m: string): Promise<Loose> => import(/* @vite-ignore */ m);
const { mkdtempSync, writeFileSync, readFileSync } = await mod('node:fs');
const { tmpdir } = await mod('node:os');
const { join } = await mod('node:path');

const built = distFresh();
const bin = new URL('../bin/openflow3d.mjs', import.meta.url).pathname;
const dir: string = mkdtempSync(join(tmpdir(), 'of3d-network-'));
const at = (f: string) => join(dir, f);
const scenario = new URL('../examples/operations/person-to-goods.json', import.meta.url).pathname;
const ops = new URL('../examples/operations/person-to-goods-operations.json', import.meta.url).pathname;
const cli = async (...args: string[]) => {
  const r = await runNode([bin, ...args], { timeout: 55_000 });
  return { code: r.code ?? -1, out: r.out, err: r.err };
};
const curveArgs = ['--operations', ops, '--volumes', '60,140', '--levels', '3,6', '--target-time', '900', '--duration', '3600', '--warmup', '600', '--seeds', '1-2'];

describe.skipIf(!built)('openflow3d capacity --workers with equipment-extra nodes', () => {
  it('runs a scenario with a stacker crane on workers, with the same curve as without', async () => {
    const extra = new URL('./fixtures/stacker-crew.json', import.meta.url).pathname;
    const args = ['capacity', extra, '--volumes', '40,80', '--levels', '1,2', '--target-time', '600', '--seeds', '2', '--duration', '1800', '--json'];
    const one = await cli(...args);
    const two = await cli(...args, '--workers', '2');
    expect(one.code).toBe(0);
    expect(two.err).toBe('');
    expect(two.code).toBe(0);
    expect(JSON.parse(two.out)).toEqual(JSON.parse(one.out));
  });
});

describe.skipIf(!built)('openflow3d capacity and plan-capacity', () => {
  it('prints the curve, writes the facility capacity file in JSON and CSV, and gives the same on workers', async () => {
    const r = await cli('capacity', scenario, ...curveArgs, '--labour-cost', '28', '--fixed-cost', '150', '--currency', 'EUR', '-o', at('curve.json'), '--csv', at('curve.csv'));
    expect(r.code).toBe(0);
    expect(r.out).toMatch(/^Person-to-goods picking: capacity over 2 seeds, 3000 s measured each; unit: order; service: 95% within 900 s$/m);
    expect(r.out).toMatch(/^ {2}option +volume\/h +done\/h +± 95% +service +lead s +p95 s +busiest +labour h\/h +cost\/order EUR +ok$/m);
    expect(r.out).toMatch(/^ {2}pickers=3 +60 +[\d.]+ +[\d.]+ +[\d.]+% +\d+ +\d+ +\S+ \d+% +3\.00 +[\d.]+ +[✓✗]/m);
    expect(r.out).toMatch(/pickers=6: knee (\d+|none) per hour, at most [\d.]+ done per hour/);
    expect(r.out).toMatch(/costs are inputs: 28 per paid hour and 150 per hour fixed/);
    const { readCapacityCurve } = await mod(new URL('../dist/network/index.js', import.meta.url).pathname);
    const json = readCapacityCurve(readFileSync(at('curve.json'), 'utf8'));
    const csv = readCapacityCurve(readFileSync(at('curve.csv'), 'utf8'));
    expect(csv.rows).toEqual(json.rows);
    expect(json.rows).toHaveLength(4);
    expect(json.metadata).toMatchObject({ unit: 'order', seeds: [1, 2], costs: { labourPerHour: 28, fixedPerHour: 150, currency: 'EUR', source: 'input' } });
    const w = await cli('capacity', scenario, ...curveArgs, '--labour-cost', '28', '--fixed-cost', '150', '--currency', 'EUR', '--workers', '2', '--json');
    expect(w.code).toBe(0);
    expect(JSON.parse(w.out)).toEqual(JSON.parse(readFileSync(at('curve.json'), 'utf8')));
  }, 60_000);

  it('plans staffing for a forecast from a curve file, and fails for a period no option can serve', async () => {
    writeFileSync(at('forecast.csv'), 'period,volume,hours\nMon,800,16\nTue,2000,16\nWed,3000,16\n');
    const r = await cli('plan-capacity', scenario, '--operations', ops, '--forecast', at('forecast.csv'), '--curve', at('curve.csv'), '--csv', at('plan.csv'));
    // With the cited pick setup times the curve's 60/h point can miss 900 s, so the light Monday may find no option; Tuesday is served.
    expect(r.out).toMatch(/^ {2}Tue: 2000 orders in 16 h \(125\.0\/h\) → pickers=\d, [\d.]+ paid hours, cost \d+$/m);
    expect(r.out).toMatch(/^ {2}Wed: 3000 orders in 16 h \(187\.5\/h\) → none feasible \(past the curve: 187\.5 per hour is more than its highest volume \(140\)\)$/m);
    expect(r.code).toBe(1);
    expect(readFileSync(at('plan.csv'), 'utf8')).toMatch(/^period,volume,hours,per_hour,curve_volume,option,/);
    const j = await cli('plan-capacity', scenario, '--operations', ops, '--forecast', at('forecast.csv'), '--curve', at('curve.json'), '--json');
    expect(JSON.parse(j.out).periods.map((p: { period: string }) => p.period)).toEqual(['Mon', 'Tue', 'Wed']);
  }, 60_000);

  it('names what is wrong', async () => {
    expect((await cli('capacity', scenario, '--operations', ops, '--volumes', '60', '--target-time', '900')).err).toMatch(/give --levels: the people to try/);
    expect((await cli('capacity', scenario, '--operations', ops, '--levels', '3', '--target-time', '900')).err).toMatch(/give --volumes/);
    expect((await cli('capacity', scenario, '--operations', ops, '--volumes', '60,x', '--levels', '3', '--target-time', '900')).err).toMatch(/--volumes must be comma-separated numbers, not "60,x"/);
    expect((await cli('capacity', scenario, '--operations', ops, '--volumes', '60', '--levels', '3', '--target-time', '900', '--staff', 'belt')).err).toMatch(/staffing.target "belt" is a track; staff a crew/);
    expect((await cli('capacity', scenario, '--operations', ops, '--volumes', '60', '--levels', '3', '--target-time', '900', '--fixed-cost', '3')).err).toMatch(/--fixed-cost goes with --labour-cost/);
    expect((await cli('capacity', scenario, '--forecast', 'x.csv')).err).toMatch(/--forecast does not apply to capacity/);
    writeFileSync(at('bad.csv'), 'period,volume,hours\nMon,lots,16\n');
    const bad = await cli('plan-capacity', scenario, '--operations', ops, '--forecast', at('bad.csv'), '--curve', at('curve.json'));
    expect(bad.code).toBe(1);
    expect(bad.err).toMatch(/bad\.csv: line 2: volume "lots" is not a number/);
    expect((await cli('plan-capacity', scenario, '--operations', ops, '--forecast', at('forecast.csv'), '--curve', at('curve.json'), '--levels', '3')).err).toMatch(/--levels makes a curve; with --curve the curve is made already/);
    expect((await cli('plan-capacity', scenario, '--operations', ops, '--forecast', at('forecast.csv'), '--curve', at('forecast.csv'))).err).toMatch(/no "# capacity_curve: 1" line/);
    // A curve made from this scenario with its operations file, used without it (or for another scenario): refused, unless --allow-mismatch.
    const other = await cli('plan-capacity', scenario, '--forecast', at('forecast.csv'), '--curve', at('curve.json'));
    expect(other.code).toBe(1);
    expect(other.err).toMatch(/curve\.json: the curve was made with an operations file \([0-9a-f]{12}…\), and this site has none\. Its figures are for that site: make the curve again from this one, or give --allow-mismatch to use it anyway/);
    const allowed = await cli('plan-capacity', scenario, '--forecast', at('forecast.csv'), '--curve', at('curve.json'), '--allow-mismatch');
    expect(allowed.err).toMatch(/^Warning: .*curve\.json: the curve was made with an operations file/m);
    expect(allowed.out).toMatch(/^ {2}Tue: 2000 orders in 16 h/m);
    expect((await cli('plan-capacity', scenario, '--operations', ops, '--forecast', at('forecast.csv'), '--levels', '3', '--target-time', '900', '--allow-mismatch')).err).toMatch(/--allow-mismatch is for a curve given with --curve/);
  }, 60_000);
});

const tools = built ? await mod(new URL('../bin/mcp-tools.mjs', import.meta.url).pathname) : null;

describe.skipIf(!built)('capacity_curve (MCP)', () => {
  it('gives the curve, the options and the envelope, with provenance, the same every time', async () => {
    const args = { path: 'examples/operations/person-to-goods.json', operationsPath: 'examples/operations/person-to-goods-operations.json', volumes: [60, 140], levels: [3, 6], targetTime: 900, duration: 3600, warmup: 600, seeds: [1, 2], costs: { labourPerHour: 28 } };
    const r = await tools.handlers.capacity_curve(args);
    expect(r).toMatchObject({ unit: 'order', seeds: [1, 2], duration: 3600, warmup: 600, note: expect.stringMatching(/Costs are inputs/) });
    expect(r.rows).toHaveLength(4);
    expect(r.options.map((o: { option: string }) => o.option)).toEqual(['pickers=3', 'pickers=6']);
    expect(r.byVolume.map((b: { volume: number }) => b.volume)).toEqual([60, 140]);
    expect(r.provenance).toMatchObject({ tool: 'capacity_curve', scenarioHash: expect.stringMatching(/^[0-9a-f]{8}$/), operationsHash: expect.stringMatching(/^[0-9a-f]{8}$/) });
    const { provenance: _a, ...a } = r;
    const { provenance: _b, ...b } = await tools.handlers.capacity_curve(args);
    expect(b).toEqual(a);
  }, 60_000);

  it('checks its arguments', () => {
    const path = 'examples/operations/person-to-goods.json';
    expect(() => tools.checkArguments('capacity_curve', { path, levels: [3], targetTime: 9 })).toThrow(/volumes/);
    expect(() => tools.checkArguments('capacity_curve', { path, volumes: [-1], levels: [3], targetTime: 9 })).toThrow(/volumes/);
    expect(() => tools.checkArguments('capacity_curve', { path, volumes: [1], levels: [3], targetTime: 0 })).toThrow(/targetTime: must be/);
    expect(() => tools.checkArguments('capacity_curve', { path, volumes: Array.from({ length: 30 }, (_, i) => i + 1), levels: Array.from({ length: 10 }, (_, i) => i + 1), targetTime: 9 })).toThrow(/300 points is over this server's limit/);
  });
});
