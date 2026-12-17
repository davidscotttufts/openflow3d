// What has really come by now, in the forecasts of a site.
import { afterEach, describe, expect, it } from 'vitest';
import { forecastTrucks, handover, importArrivals, planAgainstActual } from '../src/operations/index.js';
import { breathe } from './helpers/yielding.js';
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Loose = any;
afterEach(breathe);

const door = (id: string, z: number) => ({ type: 'dock', id, position: [0, 0, z], mode: 'inbound', interval: 3600, handlingTime: 10, maneuverTime: 0, output: 'stock' });
const scenario = { version: 1, dt: 0.5, seed: 3, nodes: [door('door', 0), door('other', 10), { type: 'sink', id: 'stock' }] };
const ops = (...appointments: Loose[]): Loose => ({ operations: 1, docks: { door: { appointments } } });
const many = Array.from({ length: 200 }, (_, i) => i);
const by = (f: { trucks: { id: string }[] }) => Object.fromEntries(f.trucks.map((t) => [t.id, t])) as Loose;

describe('forecasts from the trucks that have really come', () => {
  const site = ops(
    { id: 'A', at: 1000, late: { uniform: [-500, 500] }, loads: 5, leaveBy: 3000 },
    { id: 'B', at: 1000, late: { uniform: [0, 2000] }, loads: 5, leaveBy: 4000 },
    { id: 'C', at: 1000, loads: 5, leaveBy: 4000 },
  );

  it('has each truck where it really is, whatever the seed', () => {
    for (const seed of [1, 2, 3]) {
      const f = by(forecastTrucks(scenario, site, { now: 1600, seed, seeds: [1, 2, 3], arrivals: [{ truck: 'A', came: 1590 }, { truck: 'C', missing: true }] }));
      expect([f.A.now, f.B.now, f.C.now]).toEqual(['at the door', 'due', 'missing']);
      expect(f.C.missing).toEqual({ share: 1, low: 1, high: 1 });
      expect(f.A.leaves.middle).toBeGreaterThan(1640);
      expect(f.A.leaves.middle).toBeLessThan(1700);
      expect(f.B.leaves.early).toBeGreaterThan(1650);
    }
    const left = by(forecastTrucks(scenario, site, { now: 1600, seeds: [1], arrivals: [{ truck: 'A', came: 600 }] }));
    expect(left.A.now).toBe('left');
  });

  it('draws a late truck from what its booking still allows', () => {
    const f = by(forecastTrucks(scenario, site, { now: 2000, seeds: many, arrivals: [] }));
    // Uniform from 1000 to 3000, and not by 2000: from 2000 to 3000, then about 50 s at the door.
    expect(f.B.leaves.middle).toBeGreaterThan(2400);
    expect(f.B.leaves.middle).toBeLessThan(2700);
    expect(f.B.leaves.latest).toBeLessThan(3200);
    expect(f.B.missing.share).toBe(0);
    // Later than their bookings allow: A and C come at once.
    expect([f.A.now, f.C.now]).toEqual(['due', 'due']);
    expect(f.A.leaves.latest).toBeLessThan(2200);
    expect(f.C.leaves.latest).toBeLessThan(2200);
  });

  it('finds it likelier that a truck never comes, the later it is', () => {
    const maybe = ops({ id: 'A', at: 1000, late: { uniform: [0, 1000] }, noShow: 0.2, loads: 5, leaveBy: 3000 });
    const share = (now: number) => forecastTrucks(scenario, maybe, { now, seeds: many, arrivals: [] }).trucks[0]!.missing;
    // 0.2 ÷ (0.2 + 0.8 × what is left of its range): 0.2, then 0.2 ÷ 0.36.
    const [early, late] = [share(500), share(1800)];
    expect(early.low).toBeLessThan(0.2);
    expect(early.high).toBeGreaterThan(0.2);
    expect(late.low).toBeLessThan(0.556);
    expect(late.high).toBeGreaterThan(0.556);
    // Past its range it can only be that it isn't coming.
    expect(share(2100).share).toBe(1);
    // With no range there is nothing to conclude from: the chance stays that of the booking.
    const sure = forecastTrucks(scenario, ops({ id: 'A', at: 1000, noShow: 0.2, loads: 5, leaveBy: 3000 }), { now: 1800, seeds: many, arrivals: [] }).trucks[0]!;
    expect(sure.now).toBe('due');
    expect(sure.missing.low).toBeLessThan(0.2);
    expect(sure.missing.high).toBeGreaterThan(0.2);
  });

  it('works for the trucks of a yard', () => {
    const yard: Loose = { operations: 1, yards: [{ id: 'yard', doors: ['door', 'other'], appointments: [{ id: 'A', at: 100, loads: 20, leaveBy: 3000 }, { id: 'B', at: 100, loads: 20, leaveBy: 3000 }, { at: 100, loads: 20, leaveBy: 3000 }] }] };
    const f = by(forecastTrucks(scenario, yard, { now: 900, seeds: [1, 2], arrivals: [{ truck: 'B', came: 860 }, { truck: 'yard/3', came: 850 }] }));
    expect([f.A.now, f.B.door, f['yard/3'].door]).toEqual(['due', 'other', 'door']);
  });

  it('goes into plan against actual and the handover', () => {
    const none = planAgainstActual(scenario, site, { now: 2000, seeds: [1, 2], arrivals: [] });
    const came = planAgainstActual(scenario, site, { now: 2000, seeds: [1, 2], arrivals: [{ truck: 'A', came: 1000 }, { truck: 'B', came: 1100 }] });
    const done = (p: typeof none) => p.points.find((x) => x.t === 2000)!.done;
    expect([done(none), done(came)]).toEqual([0, 10]);
    const h = handover(scenario, site, { now: 2000, seeds: [1, 2], arrivals: [{ truck: 'A', came: 1990 }] });
    expect(h.trucks.map((t) => [t.id, t.now]).sort()).toEqual([['A', 'at the door'], ['B', 'due'], ['C', 'due']]);
    expect(h.doors.find((d: Loose) => d.id === 'door')).toMatchObject({ truck: expect.anything() });
  });

  it('refuses what cannot be', () => {
    const go = (arrivals: Loose, o: Loose = site) => () => forecastTrucks(scenario, o, { now: 1000, seeds: [1], arrivals });
    expect(go([{ truck: 'Z', came: 5 }])).toThrow(/arrivals\[0\]: no truck "Z" is booked/);
    expect(go([{ truck: 'A', came: 1001 }])).toThrow(/from 0 to now/);
    expect(go([{ truck: 'A' }])).toThrow(/give came, or missing/);
    expect(go([{ truck: 'A', came: 5, missing: true }])).toThrow(/give came, or missing/);
    expect(go([{ truck: 'A', came: 5 }, { truck: 'A', came: 6 }])).toThrow(/already in the list/);
    expect(go([{ truck: 'A', cmae: 5 }])).toThrow(/unknown key "cmae"/);
    expect(go('A')).toThrow(/must be a list/);
    const two = { operations: 1, docks: { door: { appointments: [{ id: 'A', at: 5 }] }, other: { appointments: [{ id: 'A', at: 5 }] } } };
    expect(go([{ truck: 'A', came: 5 }], two)).toThrow(/booked at door and other; say which/);
    expect(go([{ truck: 'A', at: 'other', came: 5 }], two)).not.toThrow();
    // An operations file can't say what is known of a truck.
    expect(() => forecastTrucks(scenario, ops({ id: 'A', at: 5, news: { came: 1 } }))).toThrow(/news/);
  });
});

describe('importArrivals', () => {
  const site = ops({ id: 'A', at: 1000 }, { id: 'B', at: 1000 }, { id: 'C', at: 1000 });

  it('reads who came, who did not, and who will not', () => {
    const r = importArrivals(site, 'Trailer;Gate In;Status;Driver\nA;2026-03-02 06:10;;x\nB;;;y\nC;;No-show;z\nD;2026-03-02 06:20;;\nA;2026-03-02 06:30;;\n;06:00;;\n', { start: '2026-03-02 06:00' });
    expect(r.arrivals).toEqual([{ truck: 'A', came: 600 }, { truck: 'C', missing: true }]);
    expect(r.issues).toEqual([{ line: 5, message: 'truck "D" is not booked' }, { line: 6, message: 'truck "A" is already on line 2' }, { line: 7, message: 'has no truck' }]);
    expect(r.ignored).toEqual(['Driver']);
  });

  it('reads seconds and times of day, names its own columns, and needs a start for dates', () => {
    expect(importArrivals(site, 'truck,Gate time\nA,00:10\nB,900\nC,soon\n', { columns: { came: 'Gate time' } })).toMatchObject({ arrivals: [{ truck: 'A', came: 600 }, { truck: 'B', came: 900 }], issues: [{ line: 4, message: expect.stringMatching(/soon/) }] });
    expect(() => importArrivals(site, 'truck,arrived\nA,2026-03-02 06:10\n')).toThrow(/line 2.*start is needed/);
    expect(() => importArrivals(site, 'truck,door\nA,1\n')).toThrow(/no came column/);
  });
});
