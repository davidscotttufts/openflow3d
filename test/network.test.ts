// openflow3d/network: capacity curves (against queueing theory, monotonic in
// staffing, deterministic, on workers), the facility capacity file in JSON and
// CSV and its schema, forecasts read back, and planCapacity.
import { describe, expect, it } from 'vitest';
import {
  CapacityCurveError,
  ForecastError,
  type CapacityCurveFile,
  type CapacityRow,
  type CurveWorker,
  capacityCurve,
  capacityCurveCsv,
  capacityCurveFile,
  capacityCurveJson,
  capacityCurveJsonSchema,
  capacityPlanCsv,
  curveWorkers,
  forecastArrivals,
  handleCurveJob,
  planCapacity,
  readCapacityCurve,
  readDemandForecast,
  shiftSeconds,
} from '../src/network/index.js';
import { schemaIssues } from '../src/network/schema.js';
import { scenarioDigest } from '../src/scenario/fingerprint.js';

const { readFileSync } = (await import('node:fs' as string)) as { readFileSync(p: URL, e: 'utf8'): string };

const read = (f: string) => JSON.parse(readFileSync(new URL(`../${f}`, import.meta.url), 'utf8'));

/** One queue in front of a station of `c` places: M/M/c with a 30 s walk to the queue's head. */
const mmc = (meanGap = 40, service = 60) => ({
  version: 1 as const,
  name: 'M/M/c',
  dt: 1,
  duration: 3600,
  nodes: [
    { type: 'source' as const, id: 'in', output: 'queue', interval: { exp: meanGap } },
    { type: 'track' as const, id: 'queue', path: { start: [0, 0.8, 0] as [number, number, number], segments: [{ straight: 60 }] }, speed: 2, exits: ['desk'] },
    { type: 'station' as const, id: 'desk', position: [62, 0.8, 0] as [number, number, number], capacity: 1, processTime: { exp: service }, output: 'out' },
    { type: 'sink' as const, id: 'out' },
  ],
});

/** Erlang C: mean wait in queue (s) of M/M/c with arrival rate λ and service rate μ (per second). */
function erlangWq(lambda: number, mu: number, c: number): number {
  const a = lambda / mu;
  const rho = a / c;
  let sum = 0;
  let term = 1;
  for (let k = 0; k < c; k++) {
    if (k) term *= a / k;
    sum += term;
  }
  const top = (term * a) / c / (1 - rho); // a^c / (c! (1 − ρ))
  const p0 = 1 / (sum + top);
  return (top * p0) / (c * mu - lambda);
}

const small = { duration: 2 * 3600, warmup: 600, seeds: [1, 2], targetTime: 300 };

describe('capacityCurve', () => {
  it('agrees with M/M/c queueing theory: throughput, utilisation and mean time in the system', async () => {
    const c = await capacityCurve(mmc(), { volumes: [90], staffing: { target: 'desk', levels: [2, 3] }, targetTime: 300, duration: 24 * 3600, warmup: 3600, seeds: [1, 2, 3, 4] });
    const lambda = 90 / 3600;
    const mu = 1 / 60;
    for (const p of c.points) {
      const k = p.people.desk!;
      expect(p.throughput.mean).toBeGreaterThan(90 * 0.96);
      expect(p.throughput.mean).toBeLessThan(90 * 1.04);
      expect(p.utilisation.desk).toBeCloseTo(lambda / (k * mu), 1);
      expect(Math.abs(p.utilisation.desk! - lambda / (k * mu))).toBeLessThan(0.03);
      const theory = 30 + erlangWq(lambda, mu, k) + 60;
      // ρ = 0.75 is noisy even over 4 days; ρ = 0.5 is tight.
      expect(Math.abs(p.leadTime.mean - theory) / theory).toBeLessThan(k === 2 ? 0.15 : 0.06);
      expect(p.binding).toBe('desk');
      expect(p.labourHoursPerHour).toBeCloseTo(k, 9);
    }
  }, 60_000);

  it('throughput does not fall as staffing rises, up to the knee; the knee does not fall either', async () => {
    const c = await capacityCurve(mmc(), { ...small, volumes: [60, 120, 180], staffing: { target: 'desk', levels: [1, 2, 3, 4] } });
    for (const v of [60, 120, 180]) {
      const line = c.points.filter((p) => p.volume === v).sort((a, b) => a.headcount - b.headcount);
      const knee = line.findIndex((p) => p.keepsUp);
      const upTo = knee < 0 ? line : line.slice(0, knee + 1);
      for (let i = 1; i < upTo.length; i++) expect(upTo[i]!.throughput.mean).toBeGreaterThanOrEqual(upTo[i - 1]!.throughput.mean * 0.999);
      // Too few people is short of the volume; enough people keep up.
      expect(line[0]!.throughput.mean).toBeLessThan(v);
      expect(line[line.length - 1]!.keepsUp).toBe(true);
    }
    const knees = c.options.map((o) => o.knee ?? 0);
    for (let i = 1; i < knees.length; i++) expect(knees[i]).toBeGreaterThanOrEqual(knees[i - 1]!);
    expect(c.options.map((o) => o.option)).toEqual(['desk=1', 'desk=2', 'desk=3', 'desk=4']);
    expect(c.options[0]).toMatchObject({ knee: null, binding: 'desk', maxFeasible: null });
    // The fewest people that keep up and meet service, per volume.
    expect(c.byVolume).toEqual([
      { volume: 60, option: 'desk=2' },
      { volume: 120, option: 'desk=3' },
      { volume: 180, option: 'desk=4' },
    ]);
  }, 60_000);

  it('is deterministic, and the same on workers as in this thread', async () => {
    const opts = { ...small, volumes: [90, 150], staffing: { target: 'desk', levels: [2, 3] } };
    const a = await capacityCurve(mmc(), opts);
    expect(await capacityCurve(mmc(), opts)).toEqual(a);
    // A worker that runs handleCurveJob on a copy of each message, as a real one would.
    const fake = (): CurveWorker => {
      const fns: Record<string, ((e: { data?: unknown }) => void)[]> = { message: [], error: [] };
      return {
        postMessage: (m) => setTimeout(() => fns.message!.forEach((f) => f({ data: structuredClone(handleCurveJob(structuredClone(m))) })), 0),
        addEventListener: (t, f) => void fns[t]?.push(f),
        terminate: () => {},
      };
    };
    const pool = curveWorkers(fake, 3);
    const b = await capacityCurve(mmc(), { ...opts, run: pool.run });
    pool.close();
    expect(JSON.parse(JSON.stringify(b))).toEqual(JSON.parse(JSON.stringify(a)));
    // A failing job is the run's error.
    expect(handleCurveJob({ of3dCurve: 1, id: 1, job: { scenario: {} } })).toMatchObject({ id: 1, error: expect.stringMatching(/version/) });
    expect(handleCurveJob({ hello: 1 })).toBeUndefined();
  }, 60_000);

  it('works out labour hours from shifts, and costs per unit from the inputs', async () => {
    expect(shiftSeconds([[6 * 3600, 14 * 3600]], 0, 86400)).toBe(8 * 3600);
    expect(shiftSeconds([[22 * 3600, 6 * 3600]], 0, 86400)).toBe(8 * 3600);
    expect(shiftSeconds([[22 * 3600, 6 * 3600]], 3600, 2 * 3600)).toBe(3600);
    expect(shiftSeconds(undefined, 100, 400)).toBe(300);
    const scenario = read('examples/operations/person-to-goods.json');
    const operations = read('examples/operations/person-to-goods-operations.json');
    const c = await capacityCurve(
      { scenario, operations },
      {
        volumes: [80],
        staffing: { levels: [4] },
        shifts: [
          { name: 'all day', shifts: [[0, 86400]] },
          { name: 'first hour', shifts: [[0, 3600]] },
        ],
        targetTime: 900,
        duration: 7200,
        seeds: [1, 2],
        costs: { labourPerHour: 30, fixedPerHour: 100, currency: 'EUR' },
      },
    );
    const [all, first] = c.points;
    expect(all).toMatchObject({ option: 'pickers=4 @ all day', shift: 'all day', headcount: 4, labourHoursPerHour: 4 });
    // Paid one hour of two.
    expect(first).toMatchObject({ option: 'pickers=4 @ first hour', labourHoursPerHour: 2 });
    expect(all!.cost).toMatchObject({ labourPerHour: 120, fixedPerHour: 100, perHour: 220 });
    // Cost per unit: what the run cost over what it finished, averaged over the runs.
    const done = all!.throughput.mean * 2;
    expect(all!.cost!.perUnit.mean).toBeCloseTo(440 / done, 0);
    expect(first!.throughput.mean).toBeLessThan(all!.throughput.mean);
    expect(c.metadata).toMatchObject({ unit: 'order', leadTime: ['orders.cycleTime'], staff: [{ id: 'pickers', type: 'crew' }], costs: { labourPerHour: 30, source: 'input' } });
    expect(c.metadata.demand).toEqual([{ id: 'operations.orders[0]', kind: 'order', baseline: 110, scaled: true }]);
    expect(c.metadata.assumptions.join(' ')).toMatch(/Costs are inputs/);
  }, 60_000);

  it('checks its options, naming the problem', async () => {
    const s = mmc();
    const ok = { volumes: [60], staffing: { target: 'desk', levels: [1] }, targetTime: 300, duration: 600 };
    const bad = (o: object, re: RegExp) => expect(capacityCurve(s, { ...ok, ...o } as never)).rejects.toThrow(re);
    await bad({ volume: [1] }, /unknown option "volume" \(did you mean "volumes"\?\)/);
    await bad({ volumes: [] }, /volumes must be a non-empty list/);
    await bad({ volumes: [60, 60] }, /volume 60 is given twice/);
    await bad({ volumes: [-1] }, /volumes\[0\] must be a number per hour > 0/);
    await bad({ targetTime: undefined }, /targetTime must be the seconds/);
    await bad({ staffing: { target: 'nobody', levels: [1] } }, /staffing.target "nobody" is not in the scenario/);
    await bad({ staffing: { target: 'queue', levels: [1] } }, /"queue" is a track; staff a crew/);
    await bad({ staffing: { levels: [1] } }, /staffing.target is needed: the scenario has no crew/);
    await bad({ staffing: { target: 'desk', levels: [1.5] } }, /levels\[0\] must be a whole number of people/);
    await bad({ staffing: { target: 'desk', levels: [2, 2] } }, /desk=2 is given twice/);
    await bad({ shifts: [{ name: 'a', shifts: [[0, 3600]] }] }, /no crew is staffed/);
    await bad({ costs: { labourPerHour: -3 } }, /labourPerHour must be a cost per paid hour ≥ 0/);
    await bad({ costs: { labourPerHour: { desk: 20, x: 1 } } }, /unknown target "x"/);
    await bad({ mix: { load: 0.5 } }, /mix shares add up to 0.5, not 1/);
    await bad({ mix: { tote: 1 } }, /the mix has no share for "in" \(kind "load"\)/);
    await bad({ demand: ['nope'] }, /demand "nope" is no demand generator/);
    await bad({ serviceLevel: 1.5 }, /serviceLevel must be a share/);
    await bad({ measure: { leadTime: [] } }, /measure.leadTime must name statistics/);
    const two = { ...s, nodes: [...s.nodes, { type: 'station' as const, id: 'desk2', position: [70, 0.8, 0] as [number, number, number], processTime: 1 }] };
    await expect(capacityCurve(two, { ...ok, staffing: { target: ['desk', 'desk2'], levels: [2] } })).rejects.toThrow(/levels\[0\] is a number, but there are 2 targets; give \{ "desk": n, "desk2": n \}/);
    await expect(capacityCurve({ scenario: s, operation: {} }, ok)).rejects.toThrow(/unknown key "operation"/);
  });
});

/** A curve file by hand: two options at three volumes. */
function handmade(): CapacityCurveFile {
  const row = (option: string, headcount: number, volume: number, feasible: boolean, costPerUnit: number | null): CapacityRow => ({
    option, staffing: option, shift: null, headcount, volume, throughput: feasible ? volume : volume * 0.8, throughputLow: null, throughputHigh: null,
    serviceLevel: feasible ? 0.99 : 0.5, serviceLevelLow: null, serviceLevelHigh: null, leadTimeMean: 100, leadTimeP95: 200, bindingResource: 'desk', bindingUtilisation: 0.8,
    labourHoursPerHour: headcount, labourCostPerHour: headcount * 20, fixedCostPerHour: 10, costPerHour: headcount * 20 + 10, costPerUnit, costPerUnitLow: null, costPerUnitHigh: null,
    keepsUp: feasible, meetsService: feasible, feasible, envelope: false, knee: null, optionBinding: null,
  });
  const rows = [
    row('a=2', 2, 50, true, 1), row('a=2', 2, 100, false, 0.5), row('a=2', 2, 150, false, 0.4),
    row('a=3', 3, 50, true, 1.4), row('a=3', 3, 100, true, 0.7), row('a=3', 3, 150, false, 0.5),
    row('b=3', 3, 100, true, 0.6), row('a=4', 4, 150, true, 0.6),
  ];
  // Made from mmc(): planCapacity checks the digests.
  return { capacityCurve: 1, metadata: { mix: null, name: 'M/M/c', scenarioDigest: scenarioDigest(mmc()), operationsDigest: null } as never, rows, bands: [] };
}

describe('the facility capacity file', () => {
  it('round-trips through JSON and CSV, matches its schema, and has the envelope and bands', async () => {
    const c = await capacityCurve(mmc(), { ...small, volumes: [60, 120], staffing: { target: 'desk', levels: [1, 2, 3] }, costs: { labourPerHour: 25, currency: 'EUR' } });
    const file = capacityCurveFile(c);
    expect(schemaIssues(capacityCurveJsonSchema as never, JSON.parse(capacityCurveJson(c)))).toEqual([]);
    expect(read('schema/capacity-curve-v1.json')).toEqual(JSON.parse(JSON.stringify(capacityCurveJsonSchema)));
    expect(readCapacityCurve(capacityCurveJson(c))).toEqual(JSON.parse(JSON.stringify(file)));
    const csv = capacityCurveCsv(c);
    expect(csv).toMatch(/^# capacity_curve: 1\n# engine: "openflow3d"\n# engine_version: "[^"]+"\n# scenario_digest: "[0-9a-f]{64}"/);
    expect(csv).toContain('\noption,staffing,shift,headcount,volume,throughput,throughput_low,throughput_high,service_level,');
    const back = readCapacityCurve(csv);
    expect(back.rows).toEqual(file.rows);
    expect(back.bands).toEqual(file.bands);
    expect(JSON.parse(JSON.stringify(back.metadata))).toEqual(JSON.parse(JSON.stringify(file.metadata)));
    // The envelope: one row per volume, the fewest people that can.
    expect(file.rows.filter((r) => r.envelope).map((r) => [r.volume, r.option])).toEqual([[60, 'desk=2'], [120, 'desk=3']]);
    expect(file.bands.map((b) => [b.volumeFrom, b.volumeTo, b.option])).toEqual([[0, 60, 'desk=2'], [60, 120, 'desk=3']]);
    expect(file.bands[1]!.costPerUnitTo).toBe(file.rows.find((r) => r.envelope && r.volume === 120)!.costPerUnit);
    expect(file.rows.every((r) => r.costPerUnit !== null && r.labourCostPerHour === r.labourHoursPerHour * 25)).toBe(true);
    // Without metadata it can't be read back.
    expect(() => readCapacityCurve(capacityCurveCsv(c, { metadata: false }))).toThrow(/no "# capacity_curve: 1" line/);
  }, 60_000);

  it('says what is wrong with a file', () => {
    const f = JSON.parse(JSON.stringify(handmade())) as CapacityCurveFile & Record<string, unknown>;
    expect(() => readCapacityCurve(f)).toThrow(CapacityCurveError);
    f.rows[0]!.volume = -1;
    (f.rows[1] as unknown as Record<string, unknown>).extra = 1;
    try {
      readCapacityCurve(f);
    } catch (e) {
      expect((e as CapacityCurveError).issues).toEqual(expect.arrayContaining(['$.rows[0].volume: must be more than 0, not -1', '$.rows[1]: unknown key "extra"', '$.metadata: engine is missing']));
    }
    expect(() => readCapacityCurve('{ nope')).toThrow(/not valid JSON/);
    expect(() => readCapacityCurve('# capacity_curve: 1\noption,staffing\nx,y\n')).toThrow(/no shift column/);
  });
});

describe('readDemandForecast', () => {
  it('reads CSV with hours and a mix (counts made into shares), and JSON', () => {
    const f = readDemandForecast('Week;Orders;Hours;mix:tote;mix:case\n2027-W01;8000;80;6000;2000\n2027-W02;"9,000";80;;\n');
    expect(f.periods).toEqual([
      { period: '2027-W01', volume: 8000, hours: 80, mix: { tote: 0.75, case: 0.25 } },
      { period: '2027-W02', volume: 9000, hours: 80 },
    ]);
    expect(readDemandForecast('period,volume\nMon,1200\n', { hours: 16 }).periods).toEqual([{ period: 'Mon', volume: 1200, hours: 16 }]);
    expect(readDemandForecast({ periods: [{ period: 1, volume: 5, hours: 2, mix: { a: 1 } }] }).periods).toEqual([{ period: '1', volume: 5, hours: 2, mix: { a: 1 } }]);
    expect(readDemandForecast('[{"period":"a","volume":0,"hours":8}]').periods[0]!.volume).toBe(0);
  });

  it('lists every problem with its line', () => {
    const issues = (input: string | object, opts = {}) => {
      try {
        readDemandForecast(input, opts);
      } catch (e) {
        expect(e).toBeInstanceOf(ForecastError);
        return (e as ForecastError).issues;
      }
      throw new Error('no error');
    };
    expect(issues('period,qty,hours\nMon,12x,8\nTue,,8\nMon,4,0\n')).toEqual(['line 2: volume "12x" is not a number', 'line 3: the volume is missing', 'line 4: hours must be a number > 0, not 0']);
    expect(issues('period,volume\nMon,4\n')).toEqual(['line 2: no operating hours: give an hours column, or readDemandForecast(text, { hours })']);
    expect(issues('day,stuff\nMon,4\n')[0]).toMatch(/^no volume column \(one of volume, units/);
    expect(issues('period,volume,colour\nMon,4,red\n', { hours: 8 })).toEqual(['unknown column "colour" (period, volume, hours and mix:<kind> are read)']);
    expect(issues('period,volume,hours\nA,1,8\nA,2,8\n')).toEqual(['period "A" is given twice']);
    expect(issues({ periods: [{ period: 'A', volume: 1, hours: 8, mix: { a: 0.5, b: 0.4 } }, { period: 'B', volume: 1, hours: 8, size: 1 }] })).toEqual([
      'periods[0]: the mix shares add up to 0.9, not 1',
      'periods[1]: unknown key "size" (known: period, volume, hours, mix)',
    ]);
    // A negative volume is a number, just not one allowed.
    expect(issues('period,volume,hours\nMon,-5,8\n')).toEqual(['line 2: the volume must be a number ≥ 0, not -5']);
    // Fractions in mix columns are shares, checked as in JSON; whole numbers are counts.
    expect(issues('date,orders,hours,mix:a,mix:b\nMon,100,8,0.5,0.6\n')).toEqual(['line 2: the mix shares add up to 1.1, not 1 (whole numbers are read as counts and made into shares; fractions must add up to 1)']);
    expect(readDemandForecast('date,orders,hours,mix:a,mix:b\nMon,100,8,1,1\nTue,100,8,0.25,0.75\n').periods.map((p) => p.mix)).toEqual([{ a: 0.5, b: 0.5 }, { a: 0.25, b: 0.75 }]);
    expect(issues('date,orders,hours,mix:a,mix:b\nMon,100,8,-1,3\n')).toEqual(['line 2: mix:a must be 0 or more, not -1']);
    expect(issues('period,volume,hours\n')).toEqual(['the forecast has a header but no periods']);
    expect(issues('')).toEqual(['the forecast is empty']);
    expect(issues('{"periods": 3}')).toEqual(['must be { periods: [{ period, volume, hours?, mix? }] } or that list']);
    expect(() => readDemandForecast('a', { hours: -1 })).toThrow(/hours must be the operating hours of a period/);
  });

  it('turns a period into arrival rates, shared by its mix', () => {
    const s = mmc();
    const two = { ...s, nodes: [...s.nodes, { type: 'source' as const, id: 'cases', output: 'queue', rate: [[0, 10], [12, 30], [24, 10]] as [number, number][], load: { kind: 'case' } }] };
    const p = { period: 'W1', volume: 3520, hours: 16 };
    // 220 per hour, in the proportions the file has over the day: 90 (a gap of 40 s) and a profile with a mean of 20.
    const a = forecastArrivals(two, p, { duration: 86400 }).scenario.nodes;
    expect((a[0] as { interval: { exp: number } }).interval.exp).toBeCloseTo(20, 9);
    expect((a[4] as { rate: [number, number][] }).rate).toEqual([[0, 20], [12, 60], [24, 20]]);
    // Half each.
    const b = forecastArrivals(two, { ...p, mix: { load: 0.5, case: 0.5 } }, { duration: 86400 }).scenario.nodes;
    expect((b[0] as { interval: { exp: number } }).interval.exp).toBeCloseTo((40 * 90) / 110, 9);
    expect((b[4] as { rate: [number, number][] }).rate.map(([h, r]) => [h, Number(r.toFixed(9))])).toEqual([[0, 55], [12, 165], [24, 55]]);
    expect(() => forecastArrivals(two, { ...p, mix: { pallet: 1 } })).toThrow(/period "W1": the mix has no share for "in"/);
    // The original is left as it is.
    expect(two.nodes[0]).toEqual(s.nodes[0]);
  });
});

describe('planCapacity', () => {
  it('picks the fewest people that are feasible at the next volume up, then the lowest cost', async () => {
    const forecast = readDemandForecast('period,volume,hours\nquiet,400,8\nbusy,800,8\npeak,1200,8\ntoo much,1600,8\nshut,0,8\n');
    const plan = await planCapacity(mmc(), forecast, { curve: handmade() });
    expect(plan.periods.map((p) => [p.period, p.perHour, p.curveVolume, p.option])).toEqual([
      ['quiet', 50, 50, 'a=2'],
      // a=2 isn't feasible at 100; a=3 and b=3 are: b=3 costs less per unit.
      ['busy', 100, 100, 'b=3'],
      ['peak', 150, 150, 'a=4'],
      ['too much', 200, null, null],
      ['shut', 0, null, null],
    ]);
    expect(plan.periods[1]).toMatchObject({ headcount: 3, labourHours: 24, cost: 70 * 8, serviceLevel: 0.99 });
    expect(plan.periods[3]!.note).toMatch(/past the curve: 200.0 per hour is more than its highest volume \(150\)/);
    expect(plan.periods[4]).toMatchObject({ headcount: 0, labourHours: 0, note: 'no volume: nobody is needed' });
    // Between two volumes: judged at the one above.
    expect((await planCapacity(mmc(), readDemandForecast('period,volume,hours\nx,404,8\n'), { curve: handmade() })).periods[0]).toMatchObject({ curveVolume: 100, option: 'b=3' });
    const csv = capacityPlanCsv(plan);
    expect(csv.split('\n')[0]).toBe('period,volume,hours,per_hour,curve_volume,option,headcount,staffing,shift,service_level,throughput,cost_per_unit,labour_hours,cost,note');
    expect(csv).toContain('\nbusy,800,8,100,100,b=3,3,b=3,,0.99,100,0.6,24,560,\n');
    await expect(planCapacity(mmc(), forecast, { curve: handmade(), targetTime: 3 })).rejects.toThrow(/give a curve, or the options to make one/);
    await expect(planCapacity(mmc(), forecast, {})).rejects.toThrow(/give a curve, or staffing and targetTime/);
  });

  it("refuses a curve made from another scenario or operations file, unless allowMismatch, and then says so", async () => {
    const forecast = readDemandForecast('period,volume,hours\nquiet,400,8\n');
    // Another scenario (an edited one: a slower desk).
    await expect(planCapacity(mmc(40, 90), forecast, { curve: handmade() })).rejects.toThrow(/^planCapacity: the curve was made from another scenario \(digest [0-9a-f]{12}…, "M\/M\/c"\) than this one \([0-9a-f]{12}….*make the curve again from this one, or pass allowMismatch: true/);
    // The same scenario with an operations file the curve was made without.
    await expect(planCapacity({ scenario: mmc(), operations: { operations: 1 } as never }, forecast, { curve: handmade() })).rejects.toThrow(/the curve was made without an operations file, and this site has one/);
    const used = await planCapacity(mmc(40, 90), forecast, { curve: handmade(), allowMismatch: true });
    expect(used.periods[0]!.option).toBe('a=2');
    expect(used.warnings).toEqual([expect.stringMatching(/^the curve was made from another scenario/)]);
    // A matching curve has no warnings.
    expect('warnings' in (await planCapacity(mmc(), forecast, { curve: handmade() }))).toBe(false);
    await expect(planCapacity(mmc(), forecast, { curve: handmade(), allowMismatch: 'yes' as never })).rejects.toThrow(/allowMismatch must be true or false/);
    await expect(planCapacity(mmc(), forecast, { ...small, staffing: { target: 'desk', levels: [1] }, allowMismatch: true })).rejects.toThrow(/allowMismatch is for a curve given as curve/);
  });

  it('the shipped example curve is the person-to-goods example\'s, as it is now', () => {
    const curve = read('examples/network/person-to-goods-curve.json');
    expect(curve.metadata.scenarioDigest).toBe(scenarioDigest(read('examples/operations/person-to-goods.json')));
    expect(curve.metadata.operationsDigest).toBe(scenarioDigest(read('examples/operations/person-to-goods-operations.json')));
  });

  it('makes the curve at the forecast volumes when none is given', async () => {
    const forecast = readDemandForecast('period,volume,hours\nMon,480,8\nTue,960,8\n');
    const plan = await planCapacity(mmc(), forecast, { ...small, staffing: { target: 'desk', levels: [1, 2, 3, 4] } });
    expect(plan.curve.rows.map((r) => r.volume).filter((v, i, a) => a.indexOf(v) === i)).toEqual([60, 120]);
    expect(plan.periods.map((p) => p.option)).toEqual(['desk=2', 'desk=3']);
  }, 60_000);
});
