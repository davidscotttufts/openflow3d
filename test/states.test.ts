// The resource-state recorder (src/core/state-recorder.ts): exact segments on a known
// schedule, failures as down segments, shares adding up, the segment cap, CSV,
// and results unchanged with the recorder on.
import { describe, expect, it } from 'vitest';
import { Crew, RESOURCE_STATES, Simulation, Station, assertScenario, buildScenario, failures, recordStates, stateSummaryCSV, statesCSV, summarizeStates, vec3, type StateLog } from '../src/core/index.js';
import { runYielding } from './helpers/yielding.js';

const mod = (m: string) => import(m) as Promise<any>;
const { readFileSync, readdirSync } = await mod('node:fs');

const dt = 0.25; // a binary fraction, so step ends land exactly on whole seconds

/** A single-server station with a fixed 10 s process time, fed by hand at the given times. */
function single(times: number[], output?: Station) {
  const sim = new Simulation({ seed: 1, dt });
  const st = new Station(sim, {
    id: 'st',
    position: vec3(0, 0, 0),
    processTime: 10,
    output,
  });
  for (const t of times)
    sim.at(t, () => {
      const l = sim.createLoad();
      st.accept(l);
    });
  return { sim, st };
}

const plain = (log: StateLog, resource?: string) => log.segments.filter((s) => !resource || s.resource === resource).map((s) => [s.state, s.from, s.to]);

describe('recordStates', () => {
  it('gives exact segments for a single-server station with a fixed process time', () => {
    const { sim } = single([5, 30, 41.1]);
    const rec = recordStates(sim);
    sim.run(60);
    const log = rec.log();
    expect(log.resources).toEqual(['st']);
    expect(plain(log)).toEqual([
      ['starved', 0, 5],
      ['busy', 5, 15],
      ['starved', 15, 30],
      ['busy', 30, 40],
      ['starved', 40, 41.1],
      ['busy', 41.1, 51.1],
      ['starved', 51.1, 60],
    ]);
    expect(log.from).toBe(0);
    expect(log.to).toBe(60);
    expect(log.dropped).toBe(0);
  });

  it('shows a station that cannot hand its load on as blocked', () => {
    const sim = new Simulation({ seed: 1, dt });
    const b = new Station(sim, {
      id: 'b',
      position: vec3(5, 0, 0),
      processTime: 30,
    });
    const a = new Station(sim, {
      id: 'a',
      position: vec3(0, 0, 0),
      processTime: 10,
      output: b,
    });
    for (const t of [0, 12]) sim.at(t, () => a.accept(sim.createLoad()));
    const rec = recordStates(sim);
    sim.run(80);
    const log = rec.log();
    // a: busy 0–10, hands over; busy 12–22, then b is still busy until 40.
    expect(plain(log, 'a')).toEqual([
      ['busy', 0, 10],
      ['starved', 10, 12],
      ['busy', 12, 22],
      ['blocked', 22, 40],
      ['starved', 40, 80],
    ]);
    // b takes the second load the moment it frees up: one busy stretch, merged.
    expect(plain(log, 'b')).toEqual([
      ['starved', 0, 10],
      ['busy', 10, 70],
      ['starved', 70, 80],
    ]);
  });

  it('records a failure as a down segment, at the exact times', () => {
    const { sim } = single([5]);
    // Off the step grid (dt 0.25): the times come from the failure itself, not the step.
    failures(sim).schedule('st', 20.1, 15.3);
    const rec = recordStates(sim);
    sim.run(50);
    expect(plain(rec.log())).toEqual([
      ['starved', 0, 5],
      ['busy', 5, 15],
      ['starved', 15, 20.1],
      ['down', 20.1, 20.1 + 15.3],
      ['starved', 20.1 + 15.3, 50],
    ]);
  });

  it('merges adjacent segments of the same state, also across a momentary change', () => {
    // The next load arrives in the same instant the last one finishes, after the
    // recorder has looked (a stepper added after it): for no time the station was
    // starved, and that must not split the busy stretch.
    const sim = new Simulation({ seed: 1, dt });
    const st = new Station(sim, { id: 'st', position: vec3(0, 0, 0), processTime: 10 });
    sim.at(0, () => st.accept(sim.createLoad()));
    const rec = recordStates(sim);
    let fed = 0;
    sim.add({
      step() {
        if (fed < 2 && st.occupancy === 0) {
          fed++;
          st.accept(sim.createLoad());
        }
      },
    });
    sim.run(40);
    expect(plain(rec.log())).toEqual([
      ['busy', 0, 30],
      ['starved', 30, 40],
    ]);
    const segs = rec.log().segments;
    for (let i = 1; i < segs.length; i++) if (segs[i]!.resource === segs[i - 1]!.resource) expect(segs[i]!.state).not.toBe(segs[i - 1]!.state);
  });

  it('clips to `since` and covers the period without gaps', () => {
    const { sim } = single([5, 30]);
    const rec = recordStates(sim, { since: 10 });
    sim.run(45);
    const log = rec.log();
    expect(log.from).toBe(10);
    expect(plain(log)).toEqual([
      ['busy', 10, 15],
      ['starved', 15, 30],
      ['busy', 30, 40],
      ['starved', 40, 45],
    ]);
  });

  it('gives shares that add up to the run time, from totals and from segments', () => {
    const { sim } = single([5, 30, 41.1, 55]);
    failures(sim).schedule('st', 70, 12);
    const rec = recordStates(sim);
    sim.run(100);
    const log = rec.log();
    for (const sum of [log.summary, summarizeStates(log)]) {
      const r = sum[0]!;
      const total = RESOURCE_STATES.reduce((a, s) => a + r.time[s], 0);
      expect(total).toBeCloseTo(100, 9);
      expect(RESOURCE_STATES.reduce((a, s) => a + r.share[s], 0)).toBeCloseTo(1, 12);
      expect(r.time.busy).toBeCloseTo(40, 9);
      expect(r.time.down).toBeCloseTo(12, 9);
    }
  });

  it('caps the log at maxSegments, drops the oldest, and keeps the summary whole', () => {
    const times = Array.from({ length: 20 }, (_, i) => 1 + i * 20);
    const { sim } = single(times);
    const rec = recordStates(sim, { maxSegments: 5 });
    sim.run(400);
    const log = rec.log();
    expect(log.dropped).toBeGreaterThan(0);
    // Kept: the newest 5 closed ones plus the open tail.
    expect(log.segments.length).toBeLessThanOrEqual(5 + 2);
    expect(log.segments.at(-1)!.to).toBe(400);
    expect(log.segments[0]!.from).toBeGreaterThan(300);
    const r = log.summary[0]!;
    expect(r.time.busy).toBeCloseTo(200, 9);
    expect(RESOURCE_STATES.reduce((a, s) => a + r.time[s], 0)).toBeCloseTo(400, 9);
    // From segments alone the dropped time is missing: that is why `dropped` is there.
    expect(summarizeStates(log)[0]!.time.busy).toBeLessThan(200);
  });

  it('records crew members walking, working and off shift', () => {
    const sim = new Simulation({ seed: 1, dt });
    const crew = new Crew(sim, {
      id: 'crew',
      home: vec3(0, 0, 0),
      size: 1,
      speed: 1,
      shifts: [[0, 60]],
    });
    const st = new Station(sim, {
      id: 'st',
      position: vec3(10, 0, 0),
      processTime: 5,
      crew,
    });
    sim.at(1, () => st.accept(sim.createLoad()));
    const rec = recordStates(sim);
    sim.run(100);
    const states = rec
      .log()
      .segments.filter((s) => s.resource === 'crew/person/0')
      .map((s) => s.state);
    expect(states).toContain('travel');
    expect(states).toContain('busy');
    expect(states.at(-1)).toBe('off');
  });

  it('limits to the given nodes and checks its options', () => {
    const { sim } = single([5]);
    new Station(sim, { id: 'other', position: vec3(3, 0, 0), processTime: 1 });
    expect(recordStates(sim, { nodes: ['other'] }).log().resources).toEqual(['other']);
    expect(() => recordStates(sim, { nodes: ['nope'] })).toThrow(/unknown node "nope"/);
    expect(() => recordStates(sim, { maxSegments: 0 })).toThrow(RangeError);
    expect(() => recordStates(sim, { since: Number.NaN })).toThrow(RangeError);
    expect(() => recordStates(sim, { maxSegment: 3 } as never)).toThrow(/maxSegment/);
  });

  it('stops: the log ends at the stop time and the trackers are left as they were', () => {
    const { sim, st } = single([5, 30]);
    const rec = recordStates(sim);
    expect(Object.prototype.hasOwnProperty.call(st.busy, 'set')).toBe(true);
    sim.run(20);
    rec.stop();
    sim.run(30);
    const log = rec.log();
    expect(log.to).toBe(20);
    expect(plain(log)).toEqual([
      ['starved', 0, 5],
      ['busy', 5, 15],
      ['starved', 15, 20],
    ]);
    expect(Object.prototype.hasOwnProperty.call(st.busy, 'set')).toBe(false);
    expect(rec.stopped).toBe(true);
  });

  it('writes CSV for segments and the summary', () => {
    const { sim } = single([5]);
    const rec = recordStates(sim);
    sim.run(20);
    const log = rec.log();
    expect(statesCSV(log)).toBe('resource,state,from,to,duration\nst,starved,0,5,5\nst,busy,5,15,10\nst,starved,15,20,5\n');
    const lines = stateSummaryCSV(log).trim().split('\n');
    expect(lines[0]).toBe(`resource,${RESOURCE_STATES.map((s) => `${s}_s`).join(',')},${RESOURCE_STATES.map((s) => `${s}_share`).join(',')}`);
    expect(lines[1]).toBe('st,10,0,0,10,0,0,0,0.5,0,0,0.5,0,0,0');
    expect(JSON.parse(JSON.stringify(log))).toEqual(log);
  });

  it('leaves every example scenario’s results byte-identical', async () => {
    const dir = new URL('../examples/scenarios/', import.meta.url);
    const files = readdirSync(dir)
      .filter((f: string) => f.endsWith('.json'))
      .sort();
    expect(files.length).toBeGreaterThan(3);
    for (const f of files) {
      const spec = assertScenario(JSON.parse(readFileSync(new URL(f, dir), 'utf8')));
      const once = async (record: boolean) => {
        const sim = new Simulation({ seed: spec.seed ?? 1, dt: spec.dt });
        const built = buildScenario(sim, spec);
        const rec = record ? recordStates(sim, { maxSegments: 1000 }) : null;
        await runYielding(sim, Math.min(spec.duration ?? 3600, 900));
        const out = JSON.stringify([built.kpis.map((k) => [k.name, k.value(sim)]), sim.metrics.snapshot(), sim.time, sim.loadsCreated]);
        return { out, log: rec?.log() };
      };
      const off = await once(false);
      const on = await once(true);
      expect(on.out, f).toBe(off.out);
      expect(on.log!.resources.length, f).toBeGreaterThan(0);
    }
  }, 120_000);
});
