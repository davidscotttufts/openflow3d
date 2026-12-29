// Stable codes beside the operations' messages (validateOperations, importOperations, delayImpact), and booked
// trucks in a capacity curve: said in the result, and scaled with the volume when asked.
import { describe, expect, it } from 'vitest';
import { capacityCurve, readCapacityCurve, capacityCurveJson, type CurveJob, type CurveSample } from '../src/network/index.js';
import { delayImpact, importOperations, validateOperations } from '../src/operations/index.js';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Loose = any;
const { readFileSync } = (await import('node:fs' as string)) as { readFileSync(p: URL, e: 'utf8'): string };
const read = (n: string) => JSON.parse(readFileSync(new URL(`../examples/operations/${n}.json`, import.meta.url), 'utf8')) as Loose;

const dock = (): [Loose, Loose] => [
  { version: 1, duration: 7200, nodes: [{ type: 'dock', id: 'd', position: [0, 0, 0], mode: 'inbound', interval: 3600, capacity: 24, handlingTime: 60, output: 'out' }, { type: 'sink', id: 'out' }] },
  { operations: 1, docks: { d: { appointments: [{ id: 'A', at: 600, loads: 10, leaveBy: 2400 }, { id: 'B', at: 1800, loads: 10, leaveBy: 2700 }] } } },
];

describe('codes beside the messages', () => {
  it('every finding of validateOperations has a code, and the values it names', () => {
    const [s] = dock();
    const issues = validateOperations(
      { operations: 1, bogus: 1, docks: { d: { appointments: [{ id: 'A', at: -5, leaveBy: 1 }, { id: 'A', at: 10, loads: 99 }] }, nope: {} }, crews: 3, kpis: [{ name: 'k' }] },
      s,
    );
    expect(issues.length).toBeGreaterThan(5);
    for (const i of issues) expect(i.code, `${i.path}: ${i.message}`).toMatch(/^[a-z][a-z-]*$/);
    const by = (path: string) => issues.find((i) => i.path === path)!;
    expect(by('bogus')).toMatchObject({ code: 'unknown-field', params: { field: 'bogus' } });
    expect(by('docks.d.appointments[0].at')).toMatchObject({ message: 'must be a number of seconds, 0 or more', code: 'bad-value', params: { field: 'at', rule: 'seconds' } });
    expect(by('docks.d.appointments[1].id')).toMatchObject({ code: 'duplicate', params: { name: 'A' } });
    expect(by('docks.d.appointments[1].loads')).toMatchObject({ code: 'over-capacity', params: { max: 24 } });
    expect(by('docks.nope')).toMatchObject({ code: 'no-such-id', params: { id: 'nope', expected: 'dock' } });
    expect(by('crews')).toMatchObject({ code: 'not-object' });
    expect(by('kpis[0]')).toMatchObject({ code: 'one-measure' });
    // A problem of the scenario itself.
    expect(validateOperations({ operations: 1 }, { version: 1, nodes: 5 })[0]).toMatchObject({ code: 'scenario' });
  });

  it('every issue of importOperations has a code, and so does what it throws', () => {
    const s = read('forklift-dock');
    const o = read('forklift-dock-operations');
    const r = importOperations(s, o, { trucks: 'truck,door,arrival,pallets\n,door-1,08:00,\nA,door-9,08:00,\nB,door-1,25:00,\nC,door-1,08:00,x\nC,door-1,08:00,\nC,door-1,09:00,\n' });
    expect(r.issues.map((i) => [i.line, i.code])).toEqual([
      [2, 'missing'],
      [3, 'no-dock'],
      [4, 'bad-clock'],
      [5, 'bad-count'],
      [7, 'duplicate'],
    ]);
    expect(r.issues[1]).toMatchObject({ message: 'there is no dock "door-9" in the scenario', params: { door: 'door-9' } });
    expect(r.issues[4]).toMatchObject({ params: { truck: 'C', line: 6 } });
    const thrown = (f: () => unknown) => {
      try {
        f();
      } catch (e) {
        return e as Error & { code?: string; params?: object };
      }
      throw new Error('did not throw');
    };
    expect(thrown(() => importOperations(s, o, { trucks: 'truck,door\nA,door-1\n' }))).toMatchObject({ code: 'missing-column', params: { field: 'at' } });
    expect(thrown(() => importOperations(s, o, { trucks: 'truck,at\nA,0\n', start: 'soon' }))).toMatchObject({ code: 'bad-start', params: { value: 'soon' } });
    expect(thrown(() => importOperations(s, o, {}))).toMatchObject({ code: 'no-files' });
  });

  it("delayImpact's summary lines each have a code, in the same order", () => {
    const [s, o] = dock();
    const r = delayImpact(s, o, { truck: 'A', delay: 900, seeds: [1, 2] });
    expect(r.summaryCodes!.length).toBe(r.summary.length);
    expect(r.summaryCodes![0]).toEqual({ code: 'delayed', params: { truck: 'A', delay: 900, booked: 600, leaveBy: 2400 } });
    for (const c of r.summaryCodes!) expect(c.code).toMatch(/^[a-z][a-z-]*$/);
  });
});

describe('booked trucks in a capacity curve', () => {
  const site = () => {
    const scenario = read('ship-waves');
    const operations = read('ship-waves-operations');
    return { scenario, operations };
  };
  const trucksIn = (ops: Loose) => Object.values(ops.docks ?? {}).reduce((n: number, d: Loose) => n + (d.appointments?.length ?? 0), 0) + (ops.yards ?? []).reduce((n: number, y: Loose) => n + (y.appointments?.length ?? 0), 0);
  const listed = (ops: Loose) => (ops.orders ?? []).reduce((n: number, o: Loose) => n + (o.list?.length ?? 0), 0);
  const fake = (jobs: CurveJob[]) => (job: CurveJob): CurveSample => (jobs.push(job), { completed: 10, hours: 1, withinTarget: 10, leadMean: 60, leadP95: 90, utilisation: {}, labourHours: {} });
  const opts = { staffing: { levels: [4] }, targetTime: 3600, seeds: [1], duration: 1800 };

  it('says that they stay as they are, by default', async () => {
    const { scenario, operations } = site();
    const n = trucksIn(operations);
    expect(n).toBeGreaterThan(0);
    const jobs: CurveJob[] = [];
    const c = await capacityCurve({ scenario, operations }, { ...opts, volumes: [70, 140], run: fake(jobs) });
    expect(c.metadata.bookings).toEqual({ trucks: n, orders: listed(operations), scaled: false });
    expect(c.metadata.assumptions[1]).toMatch(/booked trucks .* stay as they are at every volume/);
    for (const j of jobs) expect(trucksIn(j.operations)).toBe(n);
    // The file with it is read back.
    expect(readCapacityCurve(capacityCurveJson(c)).metadata.bookings).toEqual(c.metadata.bookings);
  });

  it('scales them with the volume with scaleBookings', async () => {
    const { scenario, operations } = site();
    const n = trucksIn(operations);
    const jobs: CurveJob[] = [];
    const c = await capacityCurve({ scenario, operations }, { ...opts, volumes: [35, 140], run: fake(jobs), scaleBookings: true });
    expect(c.metadata.bookings!.scaled).toBe(true);
    expect(trucksIn(jobs[0]!.operations)).toBe(Math.max(1, Math.round(n / 2)));
    expect(trucksIn(jobs[1]!.operations)).toBe(2 * n);
    // Each a valid file, its trucks named once.
    for (const j of jobs) expect(validateOperations(j.operations, j.scenario)).toEqual([]);
    await expect(capacityCurve({ scenario, operations }, { ...opts, volumes: [70], scaleBookings: 'yes' as Loose })).rejects.toThrow(/scaleBookings must be true or false/);
  });

  it('says nothing of bookings for a site without any', async () => {
    const { scenario, operations } = site();
    const c = await capacityCurve({ scenario, operations: { ...operations, docks: {}, shipping: undefined, orders: operations.orders.map(({ shipping: _, ...o }: Loose) => o) } }, { ...opts, volumes: [70], run: fake([]) });
    expect(c.metadata.bookings).toBeUndefined();
    expect(c.metadata.assumptions.join(' ')).not.toMatch(/booked trucks/);
  });
});
