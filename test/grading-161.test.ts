// Fixes from an independent grading of 1.6 main: CSV tracks (tags named like Object's own properties, time zones,
// option checks), copies of booked trucks named apart from every name in the file, explainBottleneck's bounds and
// error messages, cameraCoverage's 'auto' cell and maxCells, xrSupport's messages and recordPlan's `build`.
import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it } from 'vitest';
import { cameraCoverage, type CamerasFile } from '../src/cameras/index.js';
import { scaleBookings } from '../src/network/demand.js';
import { capacityCurve } from '../src/network/index.js';
import { explainBottleneck, validateOperations } from '../src/operations/index.js';
import { recordPlan } from '../src/plan/index.js';
import { ScenarioError } from '../src/scenario/index.js';
import { readTracksCsv } from '../src/tracks/index.js';
import { xrSupport } from '../src/xr/index.js';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Loose = any;
const example = (name: string): Loose => JSON.parse(readFileSync(new URL(`../examples/operations/${name}.json`, import.meta.url), 'utf8'));

describe('readTracksCsv', () => {
  const tz = process.env.TZ;
  afterEach(() => {
    if (tz === undefined) delete process.env.TZ;
    else process.env.TZ = tz;
  });

  it('reads tags named __proto__, constructor or toString as tags', () => {
    const { recording } = readTracksCsv('time,tag,x,y\n0,__proto__,1,2\n1,__proto__,2,3\n0,constructor,1,2\n0,toString,4,5\n');
    expect(Object.keys(recording.points)).toEqual(['__proto__', 'constructor', 'toString']);
    expect(Object.hasOwn(recording.points, '__proto__')).toBe(true);
    expect(recording.points['__proto__']).toEqual([
      [0, 1, 2],
      [1, 2, 3],
    ]);
    expect(recording.points.toString).toEqual([[0, 4, 5]]);
    expect(Object.getPrototypeOf(recording.points)).toBe(Object.prototype);
  });

  it('reads a date-time with no offset as UTC, the same in every time zone', () => {
    // 01:59 to 03:00 across the night the clocks go forward in New York: 61 minutes in UTC, 1 minute there.
    const csv = 'time,tag,x,y\n2026-03-08T01:59:00,a,0,0\n2026-03-08 03:00:00,a,1,0\n';
    const times = (zone: string) => {
      process.env.TZ = zone;
      return readTracksCsv(csv).recording.points.a!.map((p) => p[0]);
    };
    expect(times('America/New_York')).toEqual([0, 3660]);
    expect(times('UTC')).toEqual([0, 3660]);
    expect(times('Asia/Kolkata')).toEqual([0, 3660]);
    // An offset is kept: Z, ±hh:mm and ±hhmm.
    process.env.TZ = 'America/New_York';
    const withOffset = readTracksCsv('time,tag,x,y\n2026-03-08T01:59:00Z,a,0,0\n2026-03-08T03:00:00+01:00,a,1,0\n2026-03-08T00:00:00-0500,a,2,0\n');
    expect(withOffset.recording.points.a!.map((p) => p[0])).toEqual([0, 60, 10_860]);
  });

  it('checks maxRows, origin and the options object', () => {
    const csv = 'time,tag,x,y\n0,a,1,2\n';
    for (const maxRows of [-1, 1.5, NaN, 'x']) expect(() => readTracksCsv(csv, { maxRows } as Loose)).toThrow(/readTracksCsv: maxRows must be a whole number, 0 or more/);
    for (const origin of ['ab', 5, [1], [1, 2, 3], [1, 'x'], [1, Infinity]]) expect(() => readTracksCsv(csv, { origin } as Loose)).toThrow(/readTracksCsv: origin must be \[x, z\]/);
    for (const opts of [null, 'x', [1]]) expect(() => readTracksCsv(csv, opts as Loose)).toThrow(/readTracksCsv: options must be an object/);
    expect(readTracksCsv(csv, { maxRows: 0 }).skipped).toBe(1);
    expect(readTracksCsv(csv, { origin: [10, 20] }).recording.points.a).toEqual([[0, 11, 22]]);
  });
});

describe('scaleBookings', () => {
  it('names each copy apart from every truck in the file', async () => {
    const scenario = example('ship-waves');
    const operations = example('ship-waves-operations');
    const dock = Object.keys(operations.docks)[0]!;
    const ap = operations.docks[dock].appointments;
    const old = ap[1].id;
    ap[0].id = 'T';
    ap[1].id = 'T~2';
    for (const o of operations.orders ?? []) for (const l of o.list ?? []) if (l.truck === old) l.truck = 'T~2';
    expect(validateOperations(operations, scenario)).toEqual([]);
    const jobs: Loose[] = [];
    const fake = (job: Loose) => (jobs.push(job), { completed: 10, hours: 1, withinTarget: 10, leadMean: 60, leadP95: 90, utilisation: {}, labourHours: {} });
    await capacityCurve({ scenario, operations }, { staffing: { levels: [4] }, targetTime: 3600, seeds: [1], volumes: [140], run: fake, duration: 600, scaleBookings: true } as Loose);
    expect(jobs.length).toBeGreaterThan(0);
    for (const j of jobs) {
      const ids: string[] = j.operations.docks[dock].appointments.map((a: Loose) => a.id);
      expect(new Set(ids).size).toBe(ids.length);
      expect(ids.slice(0, 4)).toEqual(['T', 'T~3', 'T~2', 'T~2~2']);
      expect(validateOperations(j.operations, j.scenario)).toEqual([]);
    }
  });

  it('names copies of listed orders apart from every order in their list, and of trucks across docks and yards', () => {
    const out = scaleBookings(
      {
        docks: { d1: { appointments: [{ id: 'T', at: 0 }] }, d2: { appointments: [{ id: 'T~2', at: 0 }] } },
        orders: [{ id: 'o', list: [{ id: 'O', at: 0, skus: ['a'] }, { id: 'O~2', at: 0, skus: ['a'] }] }],
      } as Loose,
      2,
    ) as Loose;
    expect(out.docks.d1.appointments.map((a: Loose) => a.id)).toEqual(['T', 'T~3']);
    expect(out.docks.d2.appointments.map((a: Loose) => a.id)).toEqual(['T~2', 'T~2~2']);
    expect(out.orders[0].list.map((l: Loose) => l.id)).toEqual(['O', 'O~3', 'O~2', 'O~2~2']);
  });
});

describe('explainBottleneck', () => {
  const s = example('forklift-dock');
  const ops = example('forklift-dock-operations');

  it('refuses a duration over 30 days, as a scenario does, before running', () => {
    const t0 = Date.now();
    expect(() => explainBottleneck(s, ops, { duration: 1e12 })).toThrow(RangeError);
    expect(() => explainBottleneck(s, ops, { duration: 2_592_001 })).toThrow(/explainBottleneck: duration must be at most 2592000 s/);
    expect(Date.now() - t0).toBeLessThan(2000);
  });

  it('names itself and the file that is invalid, and checks the options object', () => {
    expect(() => explainBottleneck(s, ops, { duration: -5 })).toThrow(/^Invalid arguments for explainBottleneck:\nduration must be more than 0/);
    expect(() => explainBottleneck(s, ops, { seed: 1.5 })).toThrow(/explainBottleneck/);
    expect(() => explainBottleneck(s, ops, null as Loose)).toThrow(/explainBottleneck: options must be an object/);
    expect(() => explainBottleneck(s, null)).toThrow(/^explainBottleneck: invalid operations file:\n {2}\$: an operations file must be a JSON object/);
    expect(() => explainBottleneck(null)).toThrow(/^explainBottleneck: invalid scenario:/);
    expect(() => explainBottleneck(null, ops)).toThrow(/^explainBottleneck: invalid scenario:/);
    let err: unknown;
    try {
      explainBottleneck(s, { docks: { nope: {} } });
    } catch (e) {
      err = e;
    }
    expect(err).toBeInstanceOf(ScenarioError);
    expect((err as ScenarioError).message).toMatch(/^explainBottleneck: invalid operations file:/);
    expect((err as ScenarioError).issues.some((i) => i.path === 'docks.nope')).toBe(true);
  });
});

describe("cameraCoverage with cell: 'auto'", () => {
  const file: CamerasFile = { cameras: 1, list: [{ id: 'c', kind: 'inspection', position: [0, 4, 0], target: [1, 0, 1] }] };

  it('checks maxCells', () => {
    for (const maxCells of [-5, 0, NaN, 1.5, Infinity, '10'])
      expect(() => cameraCoverage(file, { bounds: [0, 0, 20, 10], cell: 'auto', maxCells } as Loose)).toThrow(/cameraCoverage: maxCells must be a whole number, 1 or more/);
    expect(() => cameraCoverage(file, { bounds: [0, 0, 20, 10], maxCells: -5 } as Loose)).toThrow(/maxCells must be a whole number/);
  });

  it('never goes over a 100 m cell, and says so when the floor is too big for that', () => {
    expect(() => cameraCoverage(file, { bounds: [0, 0, 1e6, 1e6], cell: 'auto' })).toThrow(/even the largest cell \(100 m\) gives more than maxCells \(400000\)/);
    expect(cameraCoverage(file, { bounds: [0, 0, 1000, 1000], cell: 'auto', maxCells: 100 }).cell).toBe(100);
  });
});

describe('xrSupport', () => {
  it('names xrSupport in the reason for bad strings', async () => {
    const r = await xrSupport(undefined, { strings: { nope: 'x' } as Loose });
    expect(r.code).toBe('bad-xr');
    expect(r.reason).toMatch(/^xrSupport: strings\.nope/);
    expect(r.reason).not.toMatch(/enterXR/);
    expect((await xrSupport(undefined, { strings: 5 as Loose })).reason).toMatch(/^xrSupport: strings must be an object/);
  });
});

describe('recordPlan', () => {
  it('checks what build returns', () => {
    const s = example('forklift-dock');
    for (const out of [{}, null, 5, { nodes: new Map(), equipment: [], aisles: [] }, { nodes: [], equipment: [], aisles: [], stations: [] }])
      expect(() => recordPlan(s, { from: 0, to: 10, sampleEvery: 1, build: () => out as Loose })).toThrow(/recordPlan: build must return what buildScenario or buildOperations does/);
  });
});
