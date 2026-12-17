import { describe, expect, it } from 'vitest';
import { type MaintenanceJob, maintenanceCalendar, tryChanges } from '../src/operations/index.js';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Loose = any;
const { readFileSync } = await ((m: string) => import(m) as Promise<Loose>)('node:fs');
const read = (n: string) => JSON.parse(readFileSync(new URL(`../examples/operations/${n}.json`, import.meta.url), 'utf8')) as Loose;
const site = () => [read('forklift-crew'), read('forklift-crew-operations')] as const;
const plan = (jobs: MaintenanceJob[], days: number) => maintenanceCalendar(...site(), jobs, { days, seeds: [1, 2] }).days;

describe('maintenanceCalendar', () => {
  it('lays jobs out: one after another, a day apart, again after so many days, and over midnight', () => {
    const days = plan(
      [
        { what: 'forklifts/vehicle/*', at: 0, takes: 600, every: 1, reason: 'check' },
        { what: ['forklifts/vehicle/2', 'forklifts/vehicle/0'], at: 3600, takes: 1800, first: 1, every: 3, turn: 'days' },
        { what: 'forklifts/vehicle/1', at: 82_800, takes: 90_000, first: 4 },
      ],
      7,
    );
    const of = (day: number) => days[day]!.out.filter((o) => o.reason !== 'check').map((o) => [o.what.slice(-1), o.from, o.to]);
    expect(days[0]!.out).toEqual([0, 1, 2].map((v) => ({ what: `forklifts/vehicle/${v}`, from: v * 600, to: (v + 1) * 600, reason: 'check' })));
    expect([of(0), of(1), of(2), of(3)]).toEqual([[], [['2', 3600, 5400]], [['0', 3600, 5400]], []]);
    expect(of(4)).toEqual([['2', 3600, 5400], ['1', 82_800, 86_400]]);
    expect(of(5)).toEqual([['1', 0, 86_400], ['0', 3600, 5400]]);
    expect(of(6)).toEqual([]);
    expect(days[1]!.changes[3]).toEqual({ out: 'forklifts/vehicle/2', from: 3600, to: 5400 });
  }, 60_000);

  it('finds the days that leave too few, and a run of such a day agrees', () => {
    const days = plan([{ what: 'forklifts/vehicle/0', at: 0, takes: 28_800 }, { what: ['forklifts/vehicle/1', 'forklifts/vehicle/2'], at: 0, takes: 28_800, first: 1, turn: 'days' }, { what: 'forklifts/vehicle/0', at: 0, takes: 28_800, first: 2 }], 4);
    expect(days.map((d) => d.tooFew)).toEqual([false, false, true, false]);
    expect(days[2]!.hours).toHaveLength(8);
    for (const h of days[2]!.hours) expect(h.needed).toBeGreaterThan(h.left);
    const r = tryChanges(...site(), [{ name: 'one out', changes: days[0]!.changes }, { name: 'two out', changes: days[2]!.changes }], { seeds: [1, 2, 3] }).results;
    const moved = r.map((x) => x.differences.find((d) => d.kpi === 'Pallets to reserve')!);
    expect(Math.abs(moved[0]!.diff.mean)).toBeLessThan(2);
    expect(moved[1]!.diff.mean).toBeLessThan(-20);
  }, 120_000);

  it('counts a vehicle with two jobs at once only once, and nothing outside the run', () => {
    const one = plan([{ what: 'forklifts/vehicle/0', at: 0, takes: 7200 }, { what: 'forklifts/vehicle/1', at: 0, takes: 7200 }], 1)[0]!;
    const twice = plan([{ what: 'forklifts/vehicle/0', at: 0, takes: 7200 }, { what: 'forklifts/vehicle/1', at: 0, takes: 7200 }, { what: 'forklifts/vehicle/1', at: 1800, takes: 600 }], 1)[0]!;
    expect(one.hours).toHaveLength(2);
    expect(twice.hours).toEqual(one.hours);
    const night = plan([{ what: 'forklifts', at: 36_000, takes: 3600 }], 1)[0]!;
    expect([night.out.length, night.hours]).toEqual([1, []]);
  }, 60_000);

  it('names trucks booked at a dock that is out of use', () => {
    const { days } = maintenanceCalendar(read('ship-waves'), read('ship-waves-operations'), [{ what: 'door-1', at: 10_800, takes: 3600, first: 1 }], { days: 2, seeds: [1] });
    expect(days[0]!.tooFew).toBe(false);
    expect(days[1]).toMatchObject({ tooFew: true, trucks: [{ truck: 'north-2', door: 'door-1', at: 11_400 }], hours: [] });
  }, 60_000);

  it('says what is wrong with a job', () => {
    const says = (j: Loose, days: Loose = 1) => () => plan([j], days);
    expect(says({ what: 'forklifts/vehicle/7', at: 0, takes: 5 })).toThrow(/jobs\[0\]\.what: "forklifts\/vehicle\/7" can't be taken out of use/);
    expect(says({ what: 'nothing', at: 0, takes: 5 })).toThrow(/"nothing"/);
    expect(says({ what: 'floor/vehicle/*', at: 0, takes: 5 })).toThrow(/no fleet "floor"/);
    expect(says({ what: 'forklifts', at: 90_000, takes: 5 })).toThrow(/jobs\[0\]\.at/);
    expect(says({ what: 'forklifts', at: 0, takes: 0 })).toThrow(/takes/);
    expect(says({ what: 'forklifts', at: 0, takes: 5, every: 0 })).toThrow(/every/);
    expect(says({ what: 'forklifts', at: 0, takes: 5, evry: 2 })).toThrow(/evry/);
    expect(says({ what: 'forklifts', at: 0, takes: 5 }, 0)).toThrow(/days/);
  });
});
