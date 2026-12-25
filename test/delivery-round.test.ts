// openflow3d/delivery: the round's timing against time windows, breaks under
// duty-hour limits, the cost from given rates, seeded variability and the
// stop-order heuristic. Timelines are worked out by hand in the comments;
// costs are summed again here from the travel inputs, not from the result.
import { describe, expect, it } from 'vitest';
import { Rng } from '../src/core/rng.js';
import {
  type CaseSpec,
  type DeliveryRound,
  type LoadPlan,
  clockSeconds,
  formatClock,
  legDuration,
  roundIssues,
  simulateDelivery,
  suggestRoundOrder,
  validateLoadPlan,
} from '../src/delivery/index.js';

const size: [number, number, number] = [0.4, 0.3, 0.25];
/** One pallet, one case per stop side by side: no rehandles. */
function flat(stops: string[]): LoadPlan {
  return {
    stops,
    pallets: [{ id: 'P1', size: [1.2, 0.8], maxHeight: 1.8 }],
    cases: stops.map((s, i): CaseSpec => ({ id: `c${i}`, size, position: [(i % 3) * 0.4, Math.floor(i / 3) * 0.3, 0], pallet: 'P1', order: `o${i}`, stop: s })),
    trailer: { compartments: [{ id: 'main', rows: [['P1']] }] },
  };
}
/** One pallet, one column, bottom up in the given stop order: the first stop's case at the bottom. */
function column(bottomUp: string[], stops: string[]): LoadPlan {
  return {
    stops,
    pallets: [{ id: 'P1', size: [1.2, 0.8], maxHeight: 1.8 }],
    cases: bottomUp.map((s, i): CaseSpec => ({ id: `k${i}`, size, position: [0, 0, i * 0.25], pallet: 'P1', order: `o${i}`, stop: s })),
    trailer: { compartments: [{ id: 'main', rows: [['P1']] }] },
  };
}
const h = (hh: number, mm = 0, ss = 0) => hh * 3600 + mm * 60 + ss;

describe('clock times', () => {
  it('reads "HH:MM", "HH:MM:SS" and seconds, and writes them back', () => {
    expect(clockSeconds('08:05')).toBe(h(8, 5));
    expect(clockSeconds('25:30:15')).toBe(h(25, 30, 15));
    expect(clockSeconds(3600)).toBe(3600);
    for (const bad of ['8', '08:60', '168:01', '169:00', '1000:00', 604801, '08:00:', ' 08:00', 'aa:bb', -1, '1'.repeat(40) + ':00']) expect(() => clockSeconds(bad as string)).toThrow(/not a time of day/);
    expect(formatClock(h(9, 7))).toBe('09:07');
    expect(formatClock(h(25, 0, 30))).toBe('25:00:30');
  });

  it('strings and seconds share one maximum, seven days', () => {
    expect(clockSeconds('48:00')).toBe(h(48));
    expect(clockSeconds('167:59:59')).toBe(7 * 86400 - 1);
    expect(clockSeconds('168:00')).toBe(7 * 86400);
    expect(clockSeconds(7 * 86400)).toBe(7 * 86400);
    expect(formatClock(clockSeconds('120:30'))).toBe('120:30');
  });

  it('reports every bad window, and shows NaN and Infinity as themselves', () => {
    const legs = { legs: [{ seconds: 1 }, { seconds: 1 }] };
    expect(roundIssues({ depart: '06:00', travel: legs, stops: [{ stop: 'S1', windows: [['10:00', '09:00'], ['08:00', '08:30']] }] })).toEqual([
      'stops[0].windows[0]: closes (09:00) before it opens (10:00)',
      'stops[0].windows[1]: opens (08:00) before the window before it closes (09:00): give windows earliest first, not overlapping',
    ]);
    expect(roundIssues({ depart: '06:00', travel: legs, stops: [{ stop: 'S1', windows: [['x', NaN], ['08:00', '08:30']] }] })).toEqual(['stops[0].windows[0][0]: not a time of day: "x"', 'stops[0].windows[0][1]: not a time of day: NaN']);
    expect(roundIssues({ depart: NaN, travel: { legs: [{ seconds: Infinity }] } })).toEqual(
      expect.arrayContaining([expect.stringMatching(/^depart: .*got NaN$/), 'travel.legs[0].seconds: must be a number of seconds ≥ 0, got Infinity']),
    );
    expect(() => clockSeconds(-Infinity)).toThrow(/not a time of day: -Infinity/);
  });

  it('the "HH:MM" pattern stays fast on long hostile input', () => {
    const t0 = performance.now();
    for (let i = 0; i < 1000; i++) expect(roundIssues({ depart: '1'.repeat(5000), travel: { legs: [] } }).length).toBeGreaterThan(0);
    expect(performance.now() - t0).toBeLessThan(2000);
  });
});

describe('legDuration with time-of-day factors', () => {
  it('drives each hour at its own factor', () => {
    const byHour = Array.from({ length: 24 }, (_, i) => (i === 8 ? 2 : 1));
    // Leaving 08:30: the last 30 min of hour 8 cover 900 s of base time at factor 2, the other 2700 s go at factor 1.
    expect(legDuration(3600, h(8, 30), byHour)).toBe(1800 + 2700);
    expect(legDuration(600, h(8, 0), byHour)).toBe(1200);
    expect(legDuration(600, h(9, 0), byHour)).toBe(600);
    // Hours wrap at midnight: 32:00 is hour 8 of the next day.
    expect(legDuration(600, h(32, 0), byHour)).toBe(1200);
    expect(legDuration(600, h(8, 0))).toBe(600);
  });
});

describe('the round timeline (worked by hand)', () => {
  // Example figures only, invented for the test.
  const round: DeliveryRound = {
    depart: '08:00',
    fixedSeconds: 300,
    stops: [
      { stop: 'S1', windows: [['08:45', '10:00']], fixedCost: 5 },
      { stop: 'S2', windows: [['09:00', '09:05']] },
      { stop: 'S3', windows: [['09:00', '09:30']], lateGraceMinutes: 20 },
    ],
    travel: { legs: [{ seconds: 1800, km: 10 }, { seconds: 1200, km: 8, toll: 3.2 }, { seconds: 2400, km: 15 }, { seconds: 600, km: 4 }] },
    cost: { driverPerHour: 30, overtimeAfterHours: 2, overtimePerHour: 45, perKm: 0.5, perStop: 2, perLateMinute: 1, perMissedWindow: 50, redelivery: 80 },
  };
  const plan = flat(['S1', 'S2', 'S3']);

  it('waits, is late, misses a window, and costs what the rates say', () => {
    const r = simulateDelivery(plan, { timing: { handle: 60 }, round });
    const t = r.round!;
    // S1: arrive 08:30, wait 15 min for 08:45, serve 60 + 300 s, leave 08:51.
    expect(t.stops[0]).toMatchObject({ arrival: h(8, 30), waitSeconds: 900, serviceStart: h(8, 45), departure: h(8, 51), status: 'waited', lateMinutes: 0, service: { unload: 60, fixed: 300, total: 360 } });
    // S2: arrive 08:51 + 20 min = 09:11, 6 min after 09:05: served late.
    expect(t.stops[1]).toMatchObject({ arrival: h(9, 11), waitSeconds: 0, departure: h(9, 17), status: 'late', lateMinutes: 6 });
    // S3: arrive 09:17 + 40 min = 09:57, 27 min late, more than the 20 min grace: missed, not served.
    expect(t.stops[2]).toMatchObject({ arrival: h(9, 57), departure: h(9, 57), status: 'missed', lateMinutes: 27, service: { total: 0 } });
    // Back 10 min later, 10:07: 2 h 7 min after leaving.
    expect(t.return).toMatchObject({ arrival: h(10, 7), legSeconds: 600 });
    expect(t.totals).toMatchObject({ drivingSeconds: 6000, waitingSeconds: 900, serviceSeconds: 720, dutySeconds: 7620, km: 37, tolls: 3.2 });
    expect(t.findings.map((f) => [f.code, f.stop, f.value])).toEqual([
      ['early-wait', 'S1', 15],
      ['late', 'S2', 6],
      ['missed', 'S3', 27],
    ]);
    expect(t.ok).toBe(false);
    // 2 h × 30 + (7 / 60) h × 45 + 37 km × 0.5 + 3.2 + (3 × 2 + 5) + 6 min × 1 + 50 + 80.
    expect(t.cost).toEqual({ driver: 60, overtime: 5.25, distance: 18.5, tolls: 3.2, stops: 11, latePenalty: 6, missedPenalty: 50, redelivery: 80, total: 233.95, paidHours: 2.116667, overtimeHours: 0.116667, km: 37, lateMinutes: 6, missed: 1 });
  });

  it('early "serve" starts at once; a later window is waited for; no windows means no-window', () => {
    const r2: DeliveryRound = { ...round, stops: [{ stop: 'S1', windows: [['08:45', '10:00']], early: 'serve' }, { stop: 'S2', windows: [['08:00', '08:10'], ['09:30', '11:00']] }] };
    const t = simulateDelivery(plan, { round: r2 }).round!;
    // S1: arrive 08:30, serve at once (300 s fixed), leave 08:35. S2: arrive 08:55, between windows: wait for 09:30.
    expect(t.stops[0]).toMatchObject({ arrival: h(8, 30), status: 'on-time', departure: h(8, 35) });
    expect(t.stops[1]).toMatchObject({ arrival: h(8, 55), waitSeconds: 35 * 60, window: [h(9, 30), h(11)], status: 'waited' });
    expect(t.stops[2]).toMatchObject({ status: 'no-window', window: null });
  });

  it('nothing changes without a round', () => {
    const a = simulateDelivery(plan, { timing: { handle: 60 } });
    expect('round' in a).toBe(false);
    expect(JSON.stringify(simulateDelivery({ ...plan, round }, { timing: { handle: 60 } }))).toBe(JSON.stringify(simulateDelivery(plan, { timing: { handle: 60 }, round })));
  });
});

describe('breaks under duty-hour limits (worked by hand)', () => {
  const plan = flat(['S1', 'S2', 'S3']);
  const base: DeliveryRound = {
    depart: '08:00',
    fixedSeconds: 600,
    travel: { legs: [{ seconds: 2400 }, { seconds: 2400 }, { seconds: 1200 }, { seconds: 3000 }] },
    duty: { breakAfterDrivingHours: 1, breakMinutes: 30 },
  };

  it('takes the break before the first leg that would pass the limit', () => {
    const t = simulateDelivery(plan, { round: base }).round!;
    // S1: 08:40–08:50 (40 min driven). The next 40 min would make 80 > 60: break 08:50–09:20 at S1, then S2 10:00–10:10.
    // S3: 20 min more makes exactly 60, allowed: 10:30–10:40. The 50 min back would pass it: break 10:40–11:10, home 12:00.
    expect(t.breaks).toEqual([
      { start: h(8, 50), end: h(9, 20), kind: 'before-leg', at: 'S1' },
      { start: h(10, 40), end: h(11, 10), kind: 'before-leg', at: 'S3' },
    ]);
    expect(t.stops.map((s) => formatClock(s.arrival))).toEqual(['08:40', '10:00', '10:30']);
    expect(t.return.arrival).toBe(h(12));
    expect(t.totals).toMatchObject({ breakSeconds: 3600, drivingSeconds: 9000, dutySeconds: 4 * 3600 });
    expect(t.ok).toBe(true);
  });

  it('a wait for a window long enough counts as the break', () => {
    const r: DeliveryRound = { ...base, stops: [{ stop: 'S2', windows: [['10:30', '12:00']] }] };
    const t = simulateDelivery(plan, { round: r }).round!;
    // Break 08:50–09:20 at S1 as before; S2 at 10:00 waits 30 min for 10:30, which is the break; S3 11:00–11:10;
    // 20 + 50 min > 60: break 11:10–11:40, home 12:30.
    expect(t.breaks.map((b) => [b.kind, b.at, formatClock(b.start), formatClock(b.end)])).toEqual([
      ['before-leg', 'S1', '08:50', '09:20'],
      ['wait', 'S2', '10:00', '10:30'],
      ['before-leg', 'S3', '11:10', '11:40'],
    ]);
    expect(t.return.arrival).toBe(h(12, 30));
    // A wait shorter than the break does not count.
    const short = simulateDelivery(plan, { round: { ...base, stops: [{ stop: 'S2', windows: [['10:20', '12:00']] }] } }).round!;
    expect(short.breaks.some((b) => b.kind === 'wait')).toBe(false);
  });

  it('flags driving and on-duty limits, and a leg too long for the break rule', () => {
    const r: DeliveryRound = { ...base, duty: { ...base.duty, maxDrivingHours: 1.5, maxOnDutyHours: 3.5 } };
    const t = simulateDelivery(plan, { round: r }).round!;
    // Driving after each leg: 40, 80, 100, 150 min: 90 min is passed on the leg to S3. Back at 12:00, 4 h > 3.5 h.
    expect(t.findings.map((f) => [f.code, f.stop, f.value])).toEqual([
      ['driving-over', 'S3', 2.5],
      ['on-duty-over', 'return', 4],
    ]);
    expect(t.findings[1]!.message).toMatch(/can't finish within the on-duty limit: back at 12:00, 4\.00 h after leaving, more than 3\.5 h; the limit \(11:30\) is passed on the way back/);
    expect(t.ok).toBe(false);
    const long = simulateDelivery(plan, { round: { ...base, travel: { legs: [{ seconds: 600 }, { seconds: 4000 }, { seconds: 600 }, { seconds: 600 }] } } }).round!;
    expect(long.findings.map((f) => [f.code, f.stop])).toEqual([['leg-over-break-limit', 'S2']]);
    expect(long.breaks[0]).toMatchObject({ at: 'S1', kind: 'before-leg' });
  });
});

describe('cost, summed again from the inputs', () => {
  it('matches a brute-force sum over random rounds', () => {
    const rng = new Rng(11);
    for (let trial = 0; trial < 40; trial++) {
      const n = rng.int(1, 6);
      const stops = Array.from({ length: n }, (_, i) => `s${i}`);
      const ids = ['depot', ...stops];
      const mat = () => ids.map(() => ids.map(() => Math.round(rng.range(0, 3600))));
      const seconds = mat();
      const km = ids.map(() => ids.map(() => Math.round(rng.range(0, 40) * 10) / 10));
      const tolls = ids.map(() => ids.map(() => (rng.chance(0.3) ? 2.5 : 0)));
      const rates = { driverPerHour: 28, overtimeAfterHours: rng.range(0.5, 3), overtimePerHour: 40, perKm: 0.6, perStop: 1.5, perLateMinute: 0.8, perMissedWindow: 25, redelivery: 60 };
      const cfg = stops.map((s) => ({ stop: s, windows: [[h(8) + rng.int(0, 7200), h(8) + rng.int(7200, 10800)]] as [number, number][], fixedSeconds: rng.int(0, 900), fixedCost: rng.chance(0.5) ? 4 : 0, ...(rng.chance(0.4) ? { lateGraceMinutes: rng.int(0, 30) } : {}) }));
      const round: DeliveryRound = { depart: h(8), depot: 'depot', stops: cfg, travel: { ids, seconds, km, tolls }, cost: rates };
      const t = simulateDelivery(flat(stops), { round }).round!;
      // Again by hand: the path through the matrix, the paid hours, the stops' fixed costs, late minutes and misses.
      const path = [0, ...stops.map((_, i) => i + 1), 0];
      let kmSum = 0;
      let tollSum = 0;
      for (let i = 0; i + 1 < path.length; i++) (kmSum += km[path[i]!]![path[i + 1]!]!), (tollSum += tolls[path[i]!]![path[i + 1]!]!);
      const paid = (t.return.arrival - h(8)) / 3600;
      const ot = Math.max(0, paid - rates.overtimeAfterHours);
      const late = t.stops.filter((s) => s.status === 'late').reduce((a, s) => a + s.lateMinutes, 0);
      const missed = t.stops.filter((s) => s.status === 'missed').length;
      const want = (paid - ot) * 28 + ot * 40 + kmSum * 0.6 + tollSum + cfg.reduce((a, c) => a + 1.5 + c.fixedCost, 0) + late * 0.8 + missed * (25 + 60);
      expect(t.cost!.total).toBeCloseTo(want, 4);
      // Each part adds up to the total.
      const c = t.cost!;
      expect(c.driver + c.overtime + c.distance + c.tolls + c.stops + c.latePenalty + c.missedPenalty + c.redelivery).toBeCloseTo(c.total, 4);
      // The timeline itself: every arrival is the departure before plus the leg (no breaks or factors here).
      let prev = h(8);
      t.stops.forEach((s, i) => {
        expect(s.arrival).toBeCloseTo(prev + seconds[path[i]!]![path[i + 1]!]!, 6);
        expect(s.departure).toBeCloseTo(s.serviceStart + s.service.total, 6);
        prev = s.departure;
      });
    }
  });
});

describe('variability: seeded runs', () => {
  const plan = flat(['S1', 'S2', 'S3']);
  const round: DeliveryRound = {
    depart: '08:00',
    fixedSeconds: { triangular: [120, 300, 900] },
    stops: [{ stop: 'S1', windows: [['08:00', '08:40']] }, { stop: 'S2', windows: [['08:00', '09:20']] }, { stop: 'S3', windows: [['08:00', '12:00']] }],
    travel: { legs: [{ seconds: 1800 }, { seconds: 1800 }, { seconds: 1800 }, { seconds: 1800 }] },
    cost: { driverPerHour: 30, perLateMinute: 1 },
    variability: { replications: 200, seed: 5, travelFactor: { triangular: [0.9, 1, 1.6] }, serviceFactor: { uniform: [0.8, 1.3] } },
  };
  const timing = { handle: { triangular: [20, 40, 120] as [number, number, number] }, park: 60, seed: 3 };

  it('is the same for a seed, different for another, and reports rates and percentiles', () => {
    const a = simulateDelivery(plan, { timing, round }).round!.variability!;
    const b = simulateDelivery(plan, { timing, round }).round!.variability!;
    expect(b).toEqual(a);
    const c = simulateDelivery(plan, { timing, round: { ...round, variability: { ...round.variability!, seed: 6 } } }).round!.variability!;
    expect(c).not.toEqual(a);
    expect(a.replications).toBe(200);
    for (const s of a.stops) {
      expect(s.onTimeRate + s.lateRate + s.missedRate).toBeCloseTo(1, 9);
      expect(s.p95LateMinutes).toBeGreaterThanOrEqual(0);
    }
    // S1 at 08:30 with a factor up to 1.6 (48 min) can pass 08:40; S3's window is wide.
    expect(a.stops[0]!.onTimeRate).toBeGreaterThan(0.3);
    expect(a.stops[0]!.onTimeRate).toBeLessThan(1);
    expect(a.stops[2]!.onTimeRate).toBe(1);
    expect(a.cost!.total).toBeGreaterThan(0);
    expect(a.returnTime.p95).toBeGreaterThanOrEqual(a.returnTime.mean - 1e-6);
  });

  it('the base timeline takes each fixed time at its mean, whatever the seed', () => {
    const one = (r: DeliveryRound) => simulateDelivery(plan, { timing: { handle: 30 }, round: r }).round!;
    const a = one(round);
    // triangular [120, 300, 900]: mean 440 s at every stop.
    expect(a.stops.map((s) => s.service.fixed)).toEqual([440, 440, 440]);
    const b = one({ ...round, variability: { ...round.variability!, seed: 99 } });
    expect(b.stops).toEqual(a.stops);
    const own = one({ ...round, stops: [{ stop: 'S2', fixedSeconds: { uniform: [100, 200] } }], variability: undefined });
    expect(own.stops.map((s) => s.service.fixed)).toEqual([440, 150, 440]);
  });

  it('constant factors and fixed times give every run the base timeline', () => {
    const fixed: DeliveryRound = { ...round, fixedSeconds: 300, variability: { replications: 7, travelFactor: 1, serviceFactor: { const: 1 } } };
    const r = simulateDelivery(plan, { timing: { handle: 30 }, round: fixed }).round!;
    expect(r.variability!.returnTime).toEqual({ mean: r.return.arrival, p95: r.return.arrival });
    expect(r.variability!.stops.map((s) => s.meanLateMinutes)).toEqual(r.stops.map((s) => s.lateMinutes));
  });
});

describe('suggestRoundOrder', () => {
  // A column bottom up S3, S2, S1: unloading S1, S2, S3 has no rehandles; any other order does.
  const plan = column(['S3', 'S2', 'S1'], ['S1', 'S2', 'S3']);
  const ids = ['depot', 'S1', 'S2', 'S3'];
  // Example travel: S1 is far from the depot, S3 near it and near S1: S3, S1, S2 drives 70 min, S1, S2, S3 100 min.
  const seconds = [
    [0, 3000, 1800, 600],
    [3000, 0, 1200, 600],
    [1800, 1200, 0, 1200],
    [600, 600, 1200, 0],
  ];
  const round: DeliveryRound = { depart: '06:00', travel: { ids, seconds }, cost: { driverPerHour: 60 } };
  const timing = { handle: 30, rehandle: 600 };
  const costOf = (order: string[]) => simulateDelivery({ ...plan, stops: order }, { timing, round }).round!.cost!.total;
  const perms = (xs: string[]): string[][] => (xs.length <= 1 ? [xs] : xs.flatMap((x, i) => perms([...xs.slice(0, i), ...xs.slice(i + 1)]).map((p) => [x, ...p])));

  it('finds the cheapest order of three, recounting rehandles for each', () => {
    const s = suggestRoundOrder(plan, { timing, round });
    const best = Math.min(...perms(['S1', 'S2', 'S3']).map(costOf));
    expect(s.after.cost).toBeCloseTo(best, 6);
    expect(s.after.cost).toBeLessThanOrEqual(s.before.cost);
    // Its rehandles are the unloader's for that order.
    expect(s.after.rehandled).toBe(simulateDelivery({ ...plan, stops: s.after.order }).totals.rehandled);
    expect(s.before).toMatchObject({ order: ['S1', 'S2', 'S3'], rehandled: 0 });
    expect(suggestRoundOrder(plan, { timing, round })).toEqual(s);
    // Rehandles cheap: travel wins and the order changes, at the price of rehandles.
    const cheap = suggestRoundOrder(plan, { timing: { handle: 30, rehandle: 1 }, round });
    expect(cheap.improved).toBe(true);
    expect(cheap.after.rehandled).toBeGreaterThan(0);
    expect(cheap.after.cost).toBeCloseTo(Math.min(...perms(['S1', 'S2', 'S3']).map((o) => simulateDelivery({ ...plan, stops: o }, { timing: { handle: 30, rehandle: 1 }, round }).round!.cost!.total)), 6);
  });

  it('scores every order when they fit the cap: the optimum on 60 random rounds of four stops', () => {
    const rng = new Rng(23);
    const stops = ['A', 'B', 'C', 'D'];
    const rid = ['depot', ...stops];
    for (let trial = 0; trial < 60; trial++) {
      const bottomUp = [...stops].sort(() => rng.next() - 0.5);
      const p = column(bottomUp, [...stops].sort(() => rng.next() - 0.5));
      const sec = rid.map((_, i) => rid.map((_, j) => (i === j ? 0 : rng.int(300, 3600))));
      const r: DeliveryRound = {
        depart: '07:00',
        fixedSeconds: rng.int(0, 600),
        stops: stops.filter(() => rng.chance(0.5)).map((s) => ({ stop: s, windows: [[h(7) + rng.int(0, 7200), h(9) + rng.int(0, 7200)]] as [number, number][] })),
        travel: { ids: rid, seconds: sec },
        cost: { driverPerHour: 30, perLateMinute: rng.chance(0.5) ? 2 : 0 },
      };
      const tm = { handle: 20, rehandle: rng.int(10, 400) };
      const s = suggestRoundOrder(p, { timing: tm, round: r });
      const best = Math.min(...perms(p.stops).map((o) => simulateDelivery({ ...p, stops: o }, { timing: tm, round: r }).round!.cost!.total));
      expect(s.exhaustive).toBe(true);
      expect(s.evaluations).toBe(24);
      expect(s.after.cost).toBeCloseTo(best, 9);
      expect(s.heuristic).toMatch(/the optimum/);
    }
  });

  it('keeps the heuristic past the cap, and a tie keeps the given order', () => {
    const p = flat(['S1', 'S2', 'S3', 'S4']);
    const rid = ['depot', 'S1', 'S2', 'S3', 'S4'];
    const r: DeliveryRound = { depart: '06:00', travel: { ids: rid, seconds: rid.map(() => rid.map(() => 600)) }, cost: { driverPerHour: 60 } };
    const tie = suggestRoundOrder(p, { round: r });
    expect(tie).toMatchObject({ exhaustive: true, improved: false, evaluations: 24 });
    expect(tie.after.order).toEqual(['S1', 'S2', 'S3', 'S4']);
    const capped = suggestRoundOrder(p, { round: r, maxEvaluations: 23 });
    expect(capped.exhaustive).toBe(false);
    expect(capped.heuristic).toMatch(/not an optimum/);
  });

  it('keeps fixed stops, stops at the cap, and refuses legs or no rates', () => {
    const none = suggestRoundOrder(plan, { timing, round: { ...round, fixedOrder: true } });
    expect(none).toMatchObject({ improved: false, evaluations: 1, fixed: ['S1', 'S2', 'S3'] });
    const pinned = suggestRoundOrder(plan, { timing: { handle: 30, rehandle: 1 }, round: { ...round, stops: [{ stop: 'S1', fixedPosition: true }] } });
    expect(pinned.after.order[0]).toBe('S1');
    expect(pinned.fixed).toEqual(['S1']);
    expect(suggestRoundOrder(plan, { timing, round, maxEvaluations: 2 }).evaluations).toBeLessThanOrEqual(2);
    expect(() => suggestRoundOrder(plan, { round: { depart: 0, travel: { legs: [{ seconds: 1 }, { seconds: 1 }, { seconds: 1 }, { seconds: 1 }] }, cost: {} } })).toThrow(/matrix/);
    expect(() => suggestRoundOrder(plan, { round: { depart: 0, travel: { ids, seconds } } })).toThrow(/cost/);
  });
});

describe('round validation', () => {
  const plan = flat(['S1', 'S2']);
  it('names the path of each problem', () => {
    const bad = {
      depart: '8am',
      stops: [{ stop: 'S9', windows: [['10:00', '09:00']] }, { stop: 'S1', windows: [['08:00', '09:00'], ['08:30', '10:00']], early: 'late', colour: 1 }],
      travel: { ids: ['depot', 'S1'], seconds: [[0, 1], [1, -1]], byHour: [1, 2] },
      duty: { breakMinutes: 30 },
      cost: { perKm: 1, overtimePerHour: 5 },
      variability: { replications: 0, travelFactor: { exp: -1 } },
    };
    const issues = roundIssues(bad, plan);
    for (const want of [
      /^depart: must be a time of day/,
      /^stops\[0\]\.stop: no stop "S9" in the plan/,
      /^stops\[0\]\.windows\[0\]: closes \(09:00\) before it opens \(10:00\)/,
      /^stops\[1\]\.windows\[1\]: opens \(08:30\) before the window before it closes/,
      /^stops\[1\]\.early: must be "wait" or "serve"/,
      /^stops\[1\]\.colour: unknown field/,
      /^travel\.ids: has no stop "S2"/,
      /^travel\.seconds\[1\]\[1\]: must be a number ≥ 0/,
      /^travel\.byHour: must be 24 factors/,
      /^duty: give breakAfterDrivingHours and breakMinutes together/,
      /^cost\.perKm: needs km in the travel/,
      /^cost\.overtimePerHour: needs overtimeAfterHours/,
      /^variability\.replications: must be a whole number from 1 to 10000/,
      /^variability\.travelFactor: /,
    ])
      expect(issues.some((i) => want.test(i)), `${want}\n${issues.join('\n')}`).toBe(true);
    expect(roundIssues({ depart: 0, travel: { legs: [{ seconds: 1 }] } }, plan)).toEqual(['travel.legs: must have 3 legs (depot → first stop, one per stop after it, last stop → depot), got 1']);
  });

  it('a plan carries its round; its problems come with the round. prefix', () => {
    const issues = validateLoadPlan({ ...plan, round: { depart: '09:00', travel: { legs: [{ seconds: 1 }, { seconds: 1 }, { seconds: 'x' }] } } });
    expect(issues).toEqual([{ path: 'round.travel.legs[2].seconds', message: 'must be a number of seconds ≥ 0, got "x"' }]);
    expect(() => simulateDelivery(plan, { round: { depart: '09:00' } as unknown as DeliveryRound })).toThrow(/Invalid delivery round:\n {2}travel: must be an object/);
  });
});
