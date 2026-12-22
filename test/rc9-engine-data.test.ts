// rc.9 regrade: engine checks (connected, time step, aisle errors, proof text)
// and data import (readEventLog columns and times, AAS text, calibrate,
// kinematics and energy input checks).
import { readFileSync, readdirSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { FlowMonitor, sanityChecks } from '../src/ai/checks.js';
import { proofReport, type Proof } from '../src/ai/proof.js';
import { Simulation } from '../src/core/simulation.js';
import { StorageAisle } from '../src/core/equipment/storage.js';
import { calibrate } from '../src/data/calibrate.js';
import { readEventLog } from '../src/data/eventlog.js';
import { energyOptionsFromFile } from '../src/energy/index.js';
import { toAas, validateAas } from '../src/interop/index.js';
import { Profile } from '../src/kinematics/profile.js';
import { buildScenario } from '../src/scenario/build.js';
import { staticChecks } from '../src/scenario/static-checks.js';
import { TASKS } from '../bench/agents/tasks.js';

type Obj = Record<string, any>;
const json = (p: string) => JSON.parse(readFileSync(new URL(`../${p}`, import.meta.url), 'utf8')) as Obj;

function connected(spec: unknown, seconds = 30) {
  const sim = new Simulation({ seed: 1 });
  buildScenario(sim, spec as never);
  const mon = new FlowMonitor(sim);
  sim.run(seconds);
  return sanityChecks(sim, mon).find((c) => c.name === 'connected');
}

describe('sanity check "connected": output tracks of stations, aisles and docks', () => {
  const line = (belt2Start: [number, number, number]) => ({
    version: 1,
    nodes: [
      { type: 'source', id: 'src', output: 'belt', interval: 20 },
      { type: 'track', id: 'belt', speed: 1, path: { start: [0, 0.8, 0], segments: [{ straight: 5 }] }, exits: ['st'] },
      { type: 'station', id: 'st', position: [5.5, 0.8, 0], processTime: 8, output: 'belt2' },
      { type: 'track', id: 'belt2', speed: 1, path: { start: belt2Start, segments: [{ straight: 5 }] }, exits: ['out'] },
      { type: 'sink', id: 'out' },
    ],
  });

  it('warns when a station puts its loads on a track that starts far from it', () => {
    const c = connected(line([60, 0.8, 0]));
    expect(c?.status).toBe('warn');
    expect(c?.detail).toMatch(/^belt2 starts 54\.5 m from st, which puts loads on it: loads jump the gap/);
    const ok = connected(line([6, 0.8, 0]));
    expect(ok?.status).toBe('pass');
    expect(ok?.detail).toBe("Every track and station a conveyor feeds starts at that conveyor's end. Every track a station, aisle or dock puts loads on starts where it hands them over.");
  });

  it('shows a gap just over the limit to the mm (3.01 m, not 3 m)', () => {
    expect(connected(line([8.5, 0.8, 0]))?.status).toBe('pass');
    expect(connected(line([8.51, 0.8, 0]))?.detail).toMatch(/^belt2 starts 3\.01 m from st, which puts loads on it/);
    expect(connected(line([8.5001, 0.8, 0]))?.detail).toMatch(/^belt2 starts 3\.001 m from st/);
    expect(connected(line([8.66, 0.8, 0]))?.detail).toMatch(/^belt2 starts 3\.2 m from st/);
  });

  it('measures an aisle from the end of its outfeed queue, and a dock from its unload point', () => {
    const aisle = json('docs/cookbook/storage-aisle.json');
    expect(connected(aisle)?.status).toBe('pass');
    // Six outfeed places: the queue ends at x = -(1.2 + 0.7 × 5) = -4.7, where the docs say to start the track.
    const longer = structuredClone(aisle);
    longer.nodes[0].queueCapacity = 6;
    longer.nodes[1].path.start = [-4.7, 0.8, 0.4];
    expect(connected(longer)?.status).toBe('pass');
    const far = structuredClone(aisle);
    far.nodes[1].path.start = [-12, 0.8, 0.4];
    expect(connected(far)?.detail).toMatch(/out starts 9\.4 m from aisle, which puts loads on it/);

    const dock = json('docs/cookbook/dock.json');
    expect(connected(dock)?.status).toBe('pass');
    const away = structuredClone(dock);
    away.nodes[1].path.start = [9, 0.15, 0];
    expect(connected(away)?.detail).toMatch(/^belt starts 7\.6 m from in-dock/);
    // With unloadTo the unload point moves, and the check with it.
    away.nodes[0].unloadTo = [8, 0];
    expect(connected(away)?.status).toBe('pass');
  });

  it('does not fire on any bundled example, cookbook scenario or benchmark reference', () => {
    const files: string[] = [];
    for (const dir of ['examples/scenarios', 'examples/cinema', 'examples/operations', 'docs/cookbook'])
      for (const f of readdirSync(new URL(`../${dir}`, import.meta.url))) if (f.endsWith('.json')) files.push(`${dir}/${f}`);
    const specs: [string, unknown][] = files.map((f) => [f, json(f)] as [string, unknown]).filter(([, s]) => Array.isArray((s as Obj).nodes) && (s as Obj).version === 1);
    for (const t of TASKS) if (t.reference) specs.push([`bench ${t.id}`, t.reference]);
    expect(specs.length).toBeGreaterThan(20);
    let checked = 0;
    for (const [name, spec] of specs) {
      let c;
      try {
        c = connected(spec, 1);
      } catch {
        continue; // not a scenario on its own (an operations file's scenario needs its site)
      }
      expect(c?.status === 'warn' ? [name, c.detail] : null).toBeNull();
      if (c) checked++;
    }
    expect(checked).toBeGreaterThan(20);
  });
});

describe('static check "time step": what is quantised', () => {
  it('says the process times are exact and only the handover onto a track waits for a step', () => {
    const spec = {
      version: 1,
      dt: 2,
      nodes: [
        { type: 'source', id: 'src', output: 'st', interval: 20 },
        { type: 'station', id: 'st', position: [0, 0.8, 0], processTime: 3, output: 'out' },
        { type: 'sink', id: 'out' },
      ],
    };
    const c = staticChecks(spec as never).find((x) => x.name === 'time step')!;
    expect(c.status).toBe('warn');
    expect(c.detail).toMatch(/its process times are exact, but a load is put on a track only at the next step \(up to 2 s late each time\)/);
    expect(c.detail).not.toMatch(/every time is rounded/);
  });
});

describe('StorageAisle.canAccept with no load', () => {
  it('names canAccept and says nothing was given', () => {
    const sim = new Simulation({ seed: 1 });
    const a = new StorageAisle(sim, { id: 'a', position: { x: 0, y: 0, z: 0 } });
    expect(() => a.canAccept(undefined as never)).toThrow(/"a": canAccept: load must be a load description \(an object\) \(got nothing\)/);
    expect(() => a.fits(undefined as never)).toThrow(/"a": fits: load must be a load description \(an object\) \(got nothing\)/);
    expect(() => a.canAccept({ length: -1 })).toThrow(/"a": canAccept: load\.length must be a finite number above 0/);
  });
});

describe('proofReport: intervals wider than the precision asked for', () => {
  const proof = (kpis: Obj[]) =>
    ({
      verdict: 'warn',
      scenario: { name: 's', digest: '0'.repeat(64), nodes: 1 },
      engine: 'x',
      settings: { seeds: [1, 2], duration: 900, warmup: 0, level: 0.95, precision: 0.05, dt: 0.02, streams: 'shared', selfTest: false },
      determinism: { status: 'pass', detail: 'same' },
      checks: [],
      kpis,
      selfTest: [],
      digest: '0'.repeat(64),
    }) as unknown as Proof;
  it('marks them and notes they can pass the possible range; the figures themselves are unchanged', () => {
    const lines = proofReport(
      proof([
        { name: 'Order cycle time (s)', n: 2, mean: 166.2, sd: 76.5, half: 687.8, low: -521.6, high: 854, relative: 4.138 },
        { name: 'Tight', n: 2, mean: 100, sd: 0.1, half: 1, low: 99, high: 101, relative: 0.01 },
      ]),
    );
    expect(lines).toContain('    Order cycle time (s)  166.2 ± 687.8  (95% interval -521.6 to 854) *');
    expect(lines).toContain('    Tight                 100 ± 1  (95% interval 99 to 101)');
    expect(lines.some((l) => /^ {4}\* wider than ±5% \(see "precision"\).*below 0, a busy share above 1/.test(l))).toBe(true);
    expect(proofReport(proof([{ name: 'Tight', n: 2, mean: 100, sd: 0.1, half: 1, low: 99, high: 101, relative: 0.01 }])).some((l) => l.includes('wider than'))).toBe(false);
  });
});

describe('readEventLog: which column is which', () => {
  it('takes the case column over a generic id column', () => {
    const ev = readEventLog('id,case,activity,timestamp\n9,1,a,0\n8,1,b,3\n');
    expect(ev.map((e) => e.load)).toEqual(['1', '1']);
    expect(readEventLog('id,activity,timestamp\n9,a,0\n').map((e) => e.load)).toEqual(['9']);
    expect(readEventLog('case,type,kind,activity,timestamp\n1,x,tote,a,0\n')[0]!.kind).toBe('tote');
  });

  it('refuses two columns that could each be the time, naming them, and reads the one named in columns', () => {
    const csv = 'time,timestamp,case,activity\n07:00,0,1,a\n07:05,300,1,b\n';
    expect(() => readEventLog(csv)).toThrow(/columns "time" and "timestamp" could each be the time \(t\); say which to read with readEventLog\(text, \{ columns: \{ t: "time" or "timestamp" \} \}\)/);
    expect(readEventLog(csv, { columns: { t: 'timestamp' } }).map((e) => e.t)).toEqual([0, 300]);
    expect(readEventLog(csv, { columns: { t: 'TIMESTAMP' } }).map((e) => e.t)).toEqual([0, 300]);
    expect(() => readEventLog('case,case,activity,timestamp\n1,2,a,0\n')).toThrow(/two columns named "case"; rename one/);
    expect(() => readEventLog('activity,resource,station,case,t\na,r,s,1,0\n')).toThrow(/"resource" and "station" could each be the place \(at\)/);
  });

  it('reads columns with names it does not know, and checks the option', () => {
    const csv = 'Order,Step,When\n1,a,0\n1,b,5\n';
    expect(() => readEventLog(csv)).toThrow(/no t column .*or name it with columns: \{ t: "…" \}/);
    expect(readEventLog(csv, { columns: { load: 'order', event: 'Step', t: 'When' } })).toEqual([
      { t: 0, load: '1', kind: 'load', at: '', event: 'a' },
      { t: 5, load: '1', kind: 'load', at: '', event: 'b' },
    ]);
    expect(() => readEventLog(csv, { columns: { load: 'Customer' } })).toThrow(/columns\.load is "Customer", but the header has no such column \(it has "Order", "Step", "When"\)/);
    expect(() => readEventLog(csv, { columns: { lod: 'Order' } } as never)).toThrow(/unknown field "lod" \(did you mean "load"\?\)/);
    expect(() => readEventLog(csv, { columns: { load: 3 } } as never)).toThrow(/columns\.load must be a column name/);
    expect(() => readEventLog(csv, { colums: {} } as never)).toThrow(/unknown option "colums"/);
    expect(() => readEventLog('{"events":[]}', { columns: { load: 'x' } })).toThrow(/columns is for CSV; this is OCEL JSON/);
    // A column named for one field is not also read as another.
    expect(readEventLog('id,case,activity,timestamp\n9,1,a,0\n', { columns: { load: 'id' } })[0]!.load).toBe('9');
    // One column is not read as two fields.
    expect(() => readEventLog(csv, { columns: { load: 'Order', event: 'Step', t: 'When', at: ' step ' } })).toThrow(/columns\.event and columns\.at both name the column "step"; a column can be read as one field only/);
  });
});

describe('readEventLog: numeric times', () => {
  it('reads Unix epoch milliseconds as milliseconds', () => {
    expect(readEventLog('case,activity,timestamp\n1,a,1767225600000\n1,b,1767225605000\n').map((e) => e.t)).toEqual([0, 5]);
    expect(readEventLog('case,activity,timestamp\n1,a,1767225610\n1,b,1767225670\n').map((e) => e.t)).toEqual([0, 60]);
    expect(readEventLog('case,activity,timestamp\n1,a,5\n1,b,12.5\n').map((e) => e.t)).toEqual([5, 12.5]);
  });
  it('refuses a column that mixes simulated seconds, epoch seconds and epoch milliseconds', () => {
    expect(() => readEventLog('case,activity,timestamp\n1,a,5\n1,b,1767225605\n')).toThrow(/mix seconds of simulated time \(under 1e9\) \(line 2\) and Unix epoch seconds \(1e9 or more\) \(line 3\)/);
    expect(() => readEventLog('case,activity,timestamp\n1,a,1767225605\n1,b,1767225605000\n')).toThrow(/Unix epoch seconds .* and Unix epoch milliseconds/);
  });
  it('refuses every numeric OCEL time alike, not some read as dates', () => {
    const ocel = (times: unknown[]) =>
      JSON.stringify({ objects: [{ id: 'o1', type: 'x' }], events: times.map((time, i) => ({ id: `e${i + 1}`, type: 'a', time, relationships: [{ objectId: 'o1', qualifier: '' }] })) });
    expect(() => readEventLog(ocel([12, 30]))).toThrow(/events\[0\] \(e1\): time 12 is a number; OCEL times are dates/);
    expect(() => readEventLog(ocel(['30']))).toThrow(/events\[0\] \(e1\): time "30" is a number/);
    expect(() => readEventLog(ocel(['2026-01-01T00:00:00Z', 30]))).toThrow(/events\[1\] \(e2\): time 30 is a number/);
    expect(() => readEventLog(ocel([undefined]))).toThrow(/events\[0\] \(e1\) has no "time"/);
    expect(readEventLog(ocel(['2026-01-01T00:00:00Z', '2026-01-01T00:00:30Z'])).map((e) => e.t)).toEqual([0, 30]);
  });
});

describe('toAas and validateAas: characters AAS 3.0 does not allow', () => {
  it('writes them as U+FFFD, and the validator reports them', () => {
    const rec = structuredClone(json('equipment/generic.json').records[0]) as Obj;
    rec.name = 'Belt\u0000\u0007';
    const env = toAas([rec]);
    expect(JSON.stringify(env)).not.toMatch(/\\u0000|\\u0007/);
    expect(JSON.stringify(env)).toContain('Belt��');
    expect(validateAas(env)).toEqual([]);
    const bad = structuredClone(env) as Obj;
    bad.submodels[0].idShort = 'Identification';
    bad.submodels[0].submodelElements[0].value = 'a\u0001b';
    expect(validateAas(bad)).toEqual([{ path: '$.submodels[0].submodelElements[0].value', message: expect.stringMatching(/a character AAS 3\.0 does not allow in a string/) }]);
    // Tab, newline and carriage return are allowed.
    bad.submodels[0].submodelElements[0].value = 'a\tb\nc\rd';
    expect(validateAas(bad)).toEqual([]);
  });
});

describe('Profile.minTime checks its input as Profile.make does', () => {
  it('refuses a missing jerk, an unknown kind and a negative limit', () => {
    expect(() => Profile.minTime('s-curve', 1, { velocity: 1, acceleration: 2 })).toThrow(/Profile\.minTime: an S-curve needs a jerk limit above 0/);
    expect(() => Profile.minTime('trapzoid' as never, 1, { velocity: 1, acceleration: 2 })).toThrow(/Profile\.minTime: kind must be "trapezoid" or "s-curve", got "trapzoid"/);
    expect(() => Profile.minTime('trapezoid', 1, { velocity: -1, acceleration: 2 })).toThrow(/Profile\.minTime: velocity limit must be a number above 0, got -1/);
    expect(() => Profile.minTime('trapezoid', Number.NaN, { velocity: 1, acceleration: 2 })).toThrow(/Profile\.minTime: distance/);
    expect(Profile.minTime('trapezoid', 1, { velocity: 1, acceleration: 2 })).toBeCloseTo(1.5, 12);
    expect(() => Profile.make('s-curve', 1, { velocity: 1, acceleration: 2 })).toThrow(/^Profile: an S-curve needs a jerk limit/);
  });
});

describe('energy: did-you-mean for a vehicle kind', () => {
  it('suggests the nearest kind, not the first close one', () => {
    expect(() => energyOptionsFromFile({ fleetKinds: { forklifts: 'vehicle.forklft' } })).toThrow(/got "vehicle\.forklft" \(did you mean "vehicle\.forklift"\?\)/);
    expect(() => energyOptionsFromFile({ fleetKinds: { amrs: 'vehicle.robt' } })).toThrow(/\(did you mean "vehicle\.robot"\?\)/);
  });
});

describe('calibrate: errors in its own name', () => {
  const spec = {
    version: 1,
    nodes: [
      { type: 'source', id: 'src', output: 'st', interval: 30 },
      { type: 'station', id: 'st', position: [0, 0.8, 0], processTime: 10, output: 'out' },
      { type: 'sink', id: 'out' },
    ],
    kpis: [{ name: 'Throughput', rate: 'out.consumed' }],
  };
  const vars = [{ name: 'p', path: 'nodes[id=st].processTime', min: 5, max: 20 }];
  it('lists the KPIs there are when a target names another', () => {
    expect(() => calibrate(spec, vars, [{ kpi: 'Units / h', observed: 100 }], { budget: 4, duration: 60, seeds: [1], holdoutSeeds: [2] })).toThrow(/^calibrate: no KPI "Units \/ h" \(the KPIs are "Throughput"\)/);
  });
  it('names itself for no variables and for a bad run setting', () => {
    expect(() => calibrate(spec, [], [{ kpi: 'Throughput', observed: 100 }])).toThrow(/^calibrate: no variables to fit/);
    expect(() => calibrate(spec, vars, [{ kpi: 'Throughput', observed: 100 }], { budget: 0 })).toThrow(/^calibrate: budget/);
    expect(() => calibrate(spec, vars, [{ kpi: 'Throughput', observed: 100 }], { budget: 4, duration: -1 })).toThrow(/^calibrate: duration/);
  });
});
