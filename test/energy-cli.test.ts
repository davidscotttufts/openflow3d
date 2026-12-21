// `openflow3d energy`: the summary, --json, --csv, an energy file, --carbon by
// hour, an operations file and the errors. Runs the built CLI (dist/).
import { describe, expect, it } from 'vitest';
import { distFresh } from './helpers/dist.js';
import { runNode } from './helpers/spawn.js';

const mod = (m: string) => import(m) as Promise<any>;
const { mkdtempSync, writeFileSync, readFileSync, existsSync } = await mod('node:fs');
const { tmpdir } = await mod('node:os');
const { join } = await mod('node:path');

const built = distFresh();
const bin = new URL('../bin/openflow3d.mjs', import.meta.url).pathname;
const dir: string = mkdtempSync(join(tmpdir(), 'of3d-energy-'));
const at = (f: string) => join(dir, f);
const scenario = new URL('../examples/scenarios/goods-to-person.json', import.meta.url).pathname;
const ops = (f: string) => new URL(`../examples/operations/${f}.json`, import.meta.url).pathname;
const cli = async (...args: string[]) => {
  const r = await runNode([bin, ...args], { timeout: 55_000 });
  return { code: r.code ?? -1, out: r.out, err: r.err };
};

describe.skipIf(!built)('openflow3d energy', () => {
  it('prints kWh, the peak, per order line, CO₂, by kind, the most energy, the curve and the defaults used', async () => {
    const r = await cli('energy', scenario, '--duration', '1800', '--carbon', '250', '--price', '0.2');
    expect(r.code).toBe(0);
    expect(r.out).toMatch(/^Goods-to-person, 3 stations: 1800 s simulated \(seed 7\): [\d.]+ kWh from the grid$/m);
    expect(r.out).toMatch(/peak [\d.]+ kW \(\d+–1800 s\); mean [\d.]+ kW; used while nothing was being done: [\d.]+%/);
    expect(r.out).toMatch(/per order line: [\d.]+ kWh \(\d+ lines\)/);
    expect(r.out).toMatch(/CO₂: [\d.]+ kg \(250\.0 g\/kWh on average\)/);
    expect(r.out).toMatch(/cost: [\d.]+ \(0\.200 a kWh on average\)/);
    expect(r.out).toMatch(/^ {4}lift +[\d.]+ kWh +[\d.]+%$/m);
    expect(r.out).toMatch(/most energy \(10 of 27\):\n {4}aisle\/lift\//);
    expect(r.out).toMatch(/power, kW every 900 s: [\d.]+ [\d.]+$/m);
    expect(r.out).toMatch(/default figures \(assumptions\) for: conveyor, shuttle, lift, station/);
  }, 60_000);

  it('--json is the run; an energy file sets figures, and --carbon with 24 figures goes over its own', async () => {
    const a = JSON.parse((await cli('energy', scenario, '--duration', '600', '--json', '--seed', '3')).out);
    expect(a).toMatchObject({ scenario: 'Goods-to-person, 3 stations', seed: 3, duration: 600 });
    expect(a.report.equipment.length).toBe(27);
    const sum = a.report.equipment.reduce((s: number, e: any) => s + e.kWh, 0);
    expect(sum).toBeCloseTo(a.report.kWh, 9);
    writeFileSync(at('energy.json'), JSON.stringify({ kinds: { lift: { busy: 0, idle: 0, standby: 0, perLoad: 0 } }, carbon: 999, startHour: 6, interval: 300 }));
    const day = Array.from({ length: 24 }, (_, h) => (h === 6 ? 100 : 500)).join(',');
    const b = JSON.parse((await cli('energy', scenario, '--duration', '600', '--json', '--seed', '3', '--model', at('energy.json'), '--carbon', day)).out);
    expect(b.report.byKind.lift).toBe(0);
    expect(b.report.kWh).toBeCloseTo(a.report.kWh - a.report.byKind.lift, 9);
    expect(b.report.curve).toHaveLength(2);
    // 06:00–06:10 is all at the 06 figure, 100 g.
    expect(b.report.co2.gPerKWh).toBeCloseTo(100, 6);
    expect(b.report.defaults).toEqual(['conveyor', 'shuttle', 'station']);
    // The KPIs are those of a run without the meter.
    const run = JSON.parse((await cli('run', scenario, '--duration', '600', '--json', '--seed', '3')).out);
    expect(b.kpis).toEqual(run.kpis);
  }, 60_000);

  it('--csv writes the equipment and the curve beside it; --every sets the curve', async () => {
    const r = await cli('energy', scenario, '--duration', '600', '--every', '120', '--csv', at('e.csv'));
    expect(r.code).toBe(0);
    expect(r.out).toContain(`Equipment → ${at('e.csv')}; power curve → ${at('e.curve.csv')}`);
    expect(readFileSync(at('e.csv'), 'utf8').split('\n')[0]).toMatch(/^id,node,kind,kWh,/);
    expect(readFileSync(at('e.curve.csv'), 'utf8').trim().split('\n')).toHaveLength(6);
  }, 60_000);

  it('with an operations file: a battery fleet is paid for at its chargers', async () => {
    const r = JSON.parse((await cli('energy', ops('forklift-crew'), '--operations', ops('forklift-crew-operations'), '--duration', '3600', '--json')).out);
    const trucks = r.report.equipment.filter((e: any) => e.kind === 'vehicle');
    expect(trucks.length).toBe(3);
    for (const t of trucks) {
      expect(t.fromBatteryKWh).toBeGreaterThanOrEqual(0);
      expect(t.kWh).toBeCloseTo(t.byState.charging, 12);
    }
    expect(r.report.byState.charging).toBeGreaterThan(0);
  }, 60_000);

  it('warns when the figures of a battery fleet disagree, once a full battery has been used', async () => {
    const long = await cli('energy', ops('forklift-crew'), '--operations', ops('forklift-crew-operations'), '--duration', '14400');
    expect(long.code).toBe(0);
    expect(long.err).toMatch(/⚠ fleet "forklifts": its battery model took [\d.]+ kWh out of the batteries \(from battery\.runtime in the operations file and batteryKWh 24\), but the vehicles' own figures use [\d.]+ kWh, [\d.]+ times less/);
    const short = await cli('energy', ops('forklift-crew'), '--operations', ops('forklift-crew-operations'), '--duration', '3600');
    expect(short.err).not.toMatch(/⚠/);
    writeFileSync(at('agree.json'), JSON.stringify({ kinds: { vehicle: { batteryKWh: 4 } } }));
    const agree = await cli('energy', ops('forklift-crew'), '--operations', ops('forklift-crew-operations'), '--duration', '14400', '--model', at('agree.json'), '--json');
    expect(JSON.parse(agree.out).report.warnings).toEqual([]);
  }, 60_000);

  it('errors name the problem', async () => {
    writeFileSync(at('bad.json'), JSON.stringify({ kinds: { lfit: { busy: 1 } }, carbn: 3 }));
    let r = await cli('energy', scenario, '--model', at('bad.json'));
    expect(r.code).toBe(1);
    expect(r.err).toMatch(/\$\.carbn: is not part of an energy file \(did you mean "carbon"\?\)/);
    expect(r.err).toMatch(/\$\.kinds\.lfit: is not a kind of equipment \(did you mean "lift"\?\)/);
    writeFileSync(at('bad2.json'), JSON.stringify({ equipment: { aisel: { idle: 1 } } }));
    r = await cli('energy', scenario, '--model', at('bad2.json'), '--duration', '10');
    expect(r.err).toMatch(/\$\.equipment\["aisel"\]: names no equipment in this simulation \(did you mean "aisle"\?\)/);
    r = await cli('energy', scenario, '--carbon', '1,2,3');
    expect(r.err).toMatch(/--carbon must have 1 or 24 figures, not 3/);
    r = await cli('energy', scenario, '--every', '0.001');
    expect(r.err).toMatch(/--every must be at least the time step/);
    r = await cli('energy', scenario, '--csv', at('x.txt'));
    expect(r.err).toMatch(/--csv must name a \.csv file/);
    r = await cli('energy');
    expect(r.code).not.toBe(0);
    expect(r.err).toMatch(/give one scenario file/);
    r = await cli('energy', scenario, '--warmup', '10');
    expect(r.err).toMatch(/--warmup does not apply to energy/);
    expect(existsSync(at('x.txt'))).toBe(false);
  }, 60_000);
});
