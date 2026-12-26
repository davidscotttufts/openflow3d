// Motion timing options, on: each against a hand formula for its cycle time or throughput (an invented
// layout each), deterministic under seek and replay, part of what a run fingerprint and a scenario digest
// cover, and checked by the scenario validator. (Off, they change nothing: motion-timing-off.test.ts.)
import { describe, expect, it, vi } from 'vitest';
import { Path, Simulation, Sink, Source, Station, Timeline, VerticalLift, loadOverlaps, vec3, type Track } from '../src/core/index.js';
import { runScenario, runFingerprint, scenarioDigest, scenarioTimeline, validateScenario } from '../src/scenario/index.js';
import { staticChecks } from '../src/scenario/static-checks.js';

// Runs of half an hour or more each: allow for a busy machine.
vi.setConfig({ testTimeout: 120_000 });

const tote = { length: 0.6, width: 0.4, height: 0.3 };
const DT = 0.02;

/** Loads consumed by `sink` per hour between `from` and `to` seconds. */
function rate(sim: Simulation, times: number[], from: number, to: number): number {
  sim.run(to);
  return (times.filter((t) => t > from && t <= to).length / (to - from)) * 3600;
}

/** A saturated straight conveyor `a` (6 m along +x) into `b`, then a sink; `b` leaves at 90° unless `inline`. */
function line(aOpts: Record<string, unknown>, bSpeed: number, inline = false) {
  const sim = new Simulation({ seed: 1 });
  sim.on('warning', () => {});
  const times: number[] = [];
  const k = new Sink(sim, { id: 'k', onConsume: () => times.push(sim.time) });
  const b = sim.track({ id: 'b', path: inline ? Path.line(vec3(6, 0, 0), vec3(12, 0, 0)) : Path.line(vec3(6, 0, 0), vec3(6, 0, 6)), speed: bSpeed, spacing: 0.05 }).connect(k);
  const a = sim.track({ id: 'a', path: Path.line(vec3(0, 0, 0), vec3(6, 0, 0)), speed: 0.5, spacing: 0.05, ...aOpts }).connect(b);
  new Source(sim, { id: 'in', output: a, interval: 0.1, make: () => ({ ...tote }) });
  return { sim, a, b, times };
}

describe('right-angle transfer with a stopper (transferTime, transferAccel)', () => {
  it('throughput = 3600 / cycle, cycle = approach (L + gap) / v + braking v / 2a + transfer + speeding up w / 2a', () => {
    const { sim, times } = line({ transferTime: 2, transferAccel: 1 }, 2);
    // L 0.6 m, gap 0.05 m, v 0.5 m/s on a, w 2 m/s on b, a 1 m/s², transfer 2 s.
    const cycle = (0.6 + 0.05) / 0.5 + 0.5 / (2 * 1) + 2 + 2 / (2 * 1); // 4.55 s
    const got = rate(sim, times, 200, 2000);
    expect(Math.abs(got - 3600 / cycle) / (3600 / cycle)).toBeLessThan(0.01); // within 1%: each stop ends on a 0.02 s step
    // Each cycle is at most a step over the formula.
    expect(3600 / got - cycle).toBeGreaterThanOrEqual(-1e-9);
    expect(3600 / got - cycle).toBeLessThanOrEqual(DT + 1e-9);
  });

  it('without transferAccel: cycle = approach + transfer; off, loads run round the corner without stopping', () => {
    const on = line({ transferTime: 1.2 }, 2);
    const cycle = (0.6 + 0.05) / 0.5 + 1.2; // 2.5 s
    const got = rate(on.sim, on.times, 200, 2000);
    expect(Math.abs(got - 3600 / cycle) / (3600 / cycle)).toBeLessThan(0.01);
    const off = line({}, 2);
    // Close to the belt rate v / (L + gap) = 2769/h (a little less: the corner's clearance checks).
    expect(rate(off.sim, off.times, 200, 2000)).toBeGreaterThan(2600);
  });

  it('a recirculating loop pays the transfer on every lap: period = loop length / v + transferTime', () => {
    // a (with the transfer) → b → c → d → a, a 4 m square at 1 m/s: 16 s a lap off, 21 s with a 5 s transfer.
    const lap = (opts: Record<string, unknown>) => {
      const sim = new Simulation({ seed: 1 });
      sim.on('warning', () => {});
      const c = { x: [0, 4, 4, 0], z: [0, 0, 4, 4] };
      const p = (i: number) => vec3(c.x[i % 4]!, 0, c.z[i % 4]!);
      const ts = ['a', 'b', 'c', 'd'].map((id, i) => sim.track({ id, path: Path.line(p(i), p(i + 1)), speed: 1, ...(i === 0 ? opts : {}) }));
      for (let i = 0; i < 4; i++) ts[i]!.connect(ts[(i + 1) % 4]!);
      new Source(sim, { id: 'in', output: ts[0]!, interval: 1, limit: 1, make: () => ({ ...tote }) });
      const enters: number[] = [];
      let had = false;
      for (let t = DT; t <= 80; t += DT) {
        sim.advanceTo(t);
        const has = ts[1]!.loads.length > 0;
        if (has && !had) enters.push(sim.time);
        had = has;
      }
      return enters.slice(1).map((t, i) => t - enters[i]!);
    };
    for (const g of lap({})) expect(g).toBeCloseTo(16, 0);
    const on = lap({ transferTime: 5 });
    expect(on.length).toBeGreaterThanOrEqual(2);
    for (const g of on) {
      expect(g).toBeGreaterThanOrEqual(21 - DT - 1e-9);
      expect(g).toBeLessThanOrEqual(21 + DT + 1e-9);
    }
  });

  it('checks its values', () => {
    const sim = new Simulation();
    const p = Path.line(vec3(0, 0, 0), vec3(1, 0, 0));
    expect(() => sim.track({ id: 'x', path: p, transferTime: -1 })).toThrow(/transferTime/);
    expect(() => sim.track({ id: 'y', path: p, transferAccel: 0 })).toThrow(/transferAccel/);
    const t = sim.track({ id: 'z', path: p });
    expect([t.transferTime, t.transferAccel, t.handoverTime, t.mergeSweep]).toEqual([0, 0, 0, false]);
  });
});

describe('swept-corner merge clearance (mergeSweep)', () => {
  /** Two approaches into `out` at (0, 0): `main` in line along +x, `side` from −z at a right angle. */
  const merge = (opts: { mergeSweep?: boolean; mergeClearance?: number } = {}) => {
    const sim = new Simulation({ seed: 3 });
    sim.on('warning', () => {});
    const k = new Sink(sim, { id: 'k' });
    const out = sim.track({ id: 'out', path: Path.line(vec3(0, 0, 0), vec3(8, 0, 0)), spacing: 0.2, ...opts }).connect(k);
    const main = sim.track({ id: 'main', path: Path.line(vec3(-4, 0, 0), vec3(0, 0, 0)), spacing: 0.2 }).connect(out);
    const side = sim.track({ id: 'side', path: Path.line(vec3(0, 0, -4), vec3(0, 0, 0)), spacing: 0.2 }).connect(out);
    new Source(sim, { id: 'a', output: main, interval: 0.9, make: () => ({ ...tote }) });
    new Source(sim, { id: 'b', output: side, interval: 0.9, make: () => ({ ...tote }) });
    sim.advanceTo(1);
    return { sim, out, side };
  };

  it('a side load enters the merge zone where its swept square first meets a load landing on the exit: (D + W) / 2 before the junction', () => {
    // The landing load lies along the exit: W / 2 = 0.2 m of it reaches towards the side approach. A side load
    // reaches L / 2 = 0.3 m ahead of its centre; turning on the spot, D / 2 = √(0.6² + 0.4²) / 2 = 0.3606 m.
    const L = 0.6, W = 0.4, D = Math.hypot(L, W), len = 4;
    const plain = merge().side.mergeEntry(merge().out, tote);
    const a = merge(), b = merge({ mergeSweep: true });
    const without = a.side.mergeEntry(a.out, tote), swept = b.side.mergeEntry(b.out, tote);
    void plain;
    // Entries are found on a 5 cm grid, one step before the first overlap.
    const near = (got: number, formula: number) => got <= formula + 1e-9 && got >= formula - 0.1 - 1e-9;
    expect(near(without, len - (L + W) / 2)).toBe(true); // 3.5 m
    expect(near(swept, len - (D + W) / 2)).toBe(true); // 3.439 m
    expect(without - swept).toBeGreaterThanOrEqual((D - L) / 2 - 0.05);
    expect(without - swept).toBeLessThanOrEqual((D - L) / 2 + 0.05);
    // mergeClearance adds to it on every side.
    const c = merge({ mergeSweep: true, mergeClearance: 0.1 });
    expect(near(c.side.mergeEntry(c.out, tote), len - (D + W) / 2 - 0.1)).toBe(true);
  });

  it('keeps loads on different approaches clear by the swept corners in a saturated run', async () => {
    const close = (sweep: boolean, gap: number) => {
      const { sim } = merge(sweep ? { mergeSweep: true } : {});
      let n = 0;
      for (let t = 1; t < 200; t += 0.1) {
        sim.advanceTo(t);
        if (loadOverlaps(sim, -gap / 2).length) n++;
      }
      return n;
    };
    expect(close(false, 0.04)).toBeGreaterThan(0);
    expect(close(true, 0.04)).toBe(0);
  }, 120_000);
});

describe('timed roll-on / roll-off hand-overs (handoverTime)', () => {
  it('a fixed time: throughput = 3600 / ((L + gap) / v + h)', () => {
    const { sim, times } = line({ speed: 0.4, handoverTime: 1 }, 0.5, true);
    const cycle = (0.6 + 0.05) / 0.4 + 1; // 2.625 s
    const got = rate(sim, times, 200, 2000);
    expect(Math.abs(got - 3600 / cycle) / (3600 / cycle)).toBeLessThan(0.01);
  });

  it('"length": h = L / min(v, w), the time the load straddles both belts at the slower speed', () => {
    const { sim, times } = line({ speed: 0.4, handoverTime: 'length' }, 0.5, true);
    const cycle = (0.6 + 0.05) / 0.4 + 0.6 / Math.min(0.4, 0.5); // 1.625 + 1.5 = 3.125 s
    const got = rate(sim, times, 200, 2000);
    expect(Math.abs(got - 3600 / cycle) / (3600 / cycle)).toBeLessThan(0.01);
  });

  it('into a station: the station takes a load once it has rolled on, so its rate is 3600 / (process + h)', () => {
    const sim = new Simulation({ seed: 1 });
    sim.on('warning', () => {});
    const done: number[] = [];
    sim.on('processed', () => done.push(sim.time));
    const st = new Station(sim, { id: 'st', position: vec3(8, 0, 0), processTime: 2, operator: 'none' });
    const a = sim.track({ id: 'a', path: Path.line(vec3(0, 0, 0), vec3(6, 0, 0)), speed: 0.5, handoverTime: 1 }).connect(st);
    new Source(sim, { id: 'in', output: a, interval: 0.1, make: () => ({ ...tote }) });
    const cycle = 2 + 1; // the next load is at the end long before (1.3 s after a hand-over)
    const got = rate(sim, done, 200, 2000);
    expect(Math.abs(got - 3600 / cycle) / (3600 / cycle)).toBeLessThan(0.01);
  });

  it('two feeders into a capacity-1 station: one hand-over at a time, each paid: completions every process + h', () => {
    const sim = new Simulation({ seed: 1 });
    sim.on('warning', () => {});
    const done: number[] = [];
    sim.on('processed', () => done.push(sim.time));
    const st = new Station(sim, { id: 'st', position: vec3(3, 0, 0), processTime: 10, operator: 'none' });
    const a = sim.track({ id: 'a', path: Path.line(vec3(0, 0, -1), vec3(2, 0, -1)), speed: 1, handoverTime: 5 }).connect(st);
    const b = sim.track({ id: 'b', path: Path.line(vec3(0, 0, 1), vec3(2, 0, 1)), speed: 1, handoverTime: 5 }).connect(st);
    new Source(sim, { id: 'ia', output: a, interval: 0.1, limit: 2, make: () => ({ ...tote }) });
    new Source(sim, { id: 'ib', output: b, interval: 0.1, limit: 1, make: () => ({ ...tote }) });
    sim.run(120);
    expect(done.length).toBe(3);
    // The station is empty only during a hand-over (5 s), then works for 10 s: each completion 15 s after the last.
    const gaps = done.slice(1).map((t, i) => t - done[i]!);
    for (const g of gaps) {
      expect(g).toBeGreaterThanOrEqual(15 - 1e-9);
      expect(g).toBeLessThanOrEqual(15 + 2 * DT + 1e-9);
    }
  });

  it('the receiver is reserved for the load being handed over: no other feeder hands it a load meanwhile', () => {
    const sim = new Simulation({ seed: 1 });
    sim.on('warning', () => {});
    const st = new Station(sim, { id: 'st', position: vec3(3, 0, 0), processTime: 10, operator: 'none' });
    const a = sim.track({ id: 'a', path: Path.line(vec3(0, 0, -1), vec3(2, 0, -1)), speed: 1, handoverTime: 5 }).connect(st);
    const b = sim.track({ id: 'b', path: Path.line(vec3(0, 0, 1), vec3(2, 0, 1)), speed: 1 }).connect(st);
    new Source(sim, { id: 'ia', output: a, interval: 0.1, limit: 1, make: () => ({ ...tote }) });
    // b's load reaches the end 0.5 s after a's hand-over begins and waits for it: a's load is the one processed first.
    new Source(sim, { id: 'ib', output: b, interval: 0.1, limit: 1, startAt: 0.5, make: () => ({ ...tote }) });
    sim.run(3);
    expect(b.loads.length).toBe(1);
    expect(b.blocked).toBe(true);
    sim.run(7);
    expect(a.loads.length).toBe(0);
    expect(st.occupancy).toBe(1);
    expect(b.loads.length).toBe(1);
  });

  it('checks its values', () => {
    const sim = new Simulation();
    const p = Path.line(vec3(0, 0, 0), vec3(1, 0, 0));
    expect(() => sim.track({ id: 'x', path: p, handoverTime: -1 })).toThrow(/handoverTime/);
    expect(() => sim.track({ id: 'y', path: p, handoverTime: 'long' as never })).toThrow(/handoverTime/);
  });
});

describe('lift boarding (VerticalLift boardingWait)', () => {
  /** Levels 0 and 1 m; speed 1 m/s, accel 1 m/s², 0.5 s to move a load on or off; loads every `every` s at level 0. */
  const lift = (loads: number, every: number, boardingWait?: number, height = 1) => {
    const sim = new Simulation({ seed: 1 });
    sim.on('warning', () => {});
    const times: number[] = [];
    const k = new Sink(sim, { id: 'k', onConsume: () => times.push(sim.time) });
    const l = new VerticalLift(sim, { id: 'l', position: vec3(), levels: [0, height], carriage: { loads }, speed: 1, accel: 1, transferTime: 0.5, ...(boardingWait === undefined ? {} : { boardingWait }) });
    l.setOutput(1, k);
    new Source(sim, { id: 'in', output: l.inlet(0), interval: every, make: () => ({ ...tote }) });
    return { sim, l, times };
  };
  /** Trapezoid travel time over h metres: h / v + v / a when it reaches full speed, else 2 √(h / a). */
  const travel = (h: number, v: number, a: number) => (h >= (v * v) / a ? h / v + v / a : 2 * Math.sqrt(h / a));

  for (const n of [1, 2, 3])
    it(`saturated, ${n} per trip: throughput = n × 3600 / (2 × travel + n × board + n × unload)`, () => {
      for (const wait of [undefined, 3]) {
        const { sim, times } = lift(n, 0.5, wait, 3);
        const T = travel(3, 1, 1); // 4 s each way
        const formula = (n * 3600) / (2 * T + 2 * n * 0.5);
        const got = rate(sim, times, 300, 3900);
        // Event-timed (no step rounding) bar the first boarding of a trip, which waits for the next step.
        expect(Math.abs(got - formula) / formula).toBeLessThan(0.01);
      }
    });

  it('paced arrivals every 8 s with a 5 s trip: one load a trip at once; waiting 10 s to board, two (and the same throughput)', () => {
    const T = travel(1, 1, 1); // 2 s
    expect(0.5 + T + 0.5 + T).toBe(5); // a one-load trip is back before the next load comes
    const a = lift(2, 8);
    a.sim.run(8000);
    const b = lift(2, 8, 10);
    b.sim.run(8000);
    const c = lift(2, 8, 1); // gives up 1 s after the first is on, long before the next comes
    c.sim.run(8000);
    const perTrip = (x: ReturnType<typeof lift>) => x.times.length / x.l.tripCount;
    expect(perTrip(a)).toBeCloseTo(1, 2);
    expect(perTrip(b)).toBeGreaterThan(1.99);
    expect(perTrip(c)).toBeCloseTo(1, 2);
    // Waiting changes when loads arrive, not how many: 450 an hour either way.
    expect(Math.abs(a.times.length - b.times.length)).toBeLessThanOrEqual(2);
    expect(a.times.length).toBeGreaterThanOrEqual(995);
  });

  it('checks its value', () => {
    expect(() => new VerticalLift(new Simulation(), { id: 'l', position: vec3(), levels: [0, 1], boardingWait: -1 })).toThrow(/boardingWait/);
    expect(() => new VerticalLift(new Simulation(), { id: 'l', position: vec3(), levels: [0, 1], boardingWait: 86401 })).toThrow(/boardingWait must be at most 86400/);
    expect(() => new VerticalLift(new Simulation(), { id: 'l', position: vec3(), levels: [0, 1], boardingWait: 86400 })).not.toThrow();
  });
});

describe('station entry motion timing (entryTime, entrySpeed)', () => {
  it('rate = 3600 / (process + entryTime + L / entrySpeed): work starts once the load is in its place', () => {
    const sim = new Simulation({ seed: 1 });
    sim.on('warning', () => {});
    const done: number[] = [];
    sim.on('processed', () => done.push(sim.time));
    const st = new Station(sim, { id: 'st', position: vec3(8, 0, 0), processTime: 2, operator: 'none', entryTime: 0.5, entrySpeed: 0.6 });
    const a = sim.track({ id: 'a', path: Path.line(vec3(0, 0, 0), vec3(6, 0, 0)), speed: 0.5 }).connect(st);
    new Source(sim, { id: 'in', output: a, interval: 0.1, make: () => ({ ...tote }) });
    const cycle = 2 + 0.5 + 0.6 / 0.6; // 3.5 s
    const got = rate(sim, done, 200, 2000);
    expect(Math.abs(got - 3600 / cycle) / (3600 / cycle)).toBeLessThan(0.01);
    // The station is busy only while it works: 2 s of every 3.5 s.
    expect(st.utilisation()).toBeCloseTo(2 / cycle, 2);
  });

  it('holds the place while a load moves in (capacity counts it)', () => {
    const sim = new Simulation();
    const st = new Station(sim, { id: 'st', position: vec3(), processTime: 1, entryTime: 2 });
    const l = sim.createLoad({});
    st.accept(l);
    expect(st.occupancy).toBe(1);
    expect(st.canAccept(l)).toBe(false);
    expect(st.utilisation()).toBe(0);
    expect(() => new Station(sim, { id: 'x', position: vec3(), processTime: 1, entrySpeed: 0 })).toThrow(/entrySpeed/);
    // Removed while it moves in: work never starts on it, and its place is free again.
    sim.removeLoad(l);
    let started = 0;
    sim.on('processed', () => started++);
    sim.run(5);
    expect(started).toBe(0);
    expect(st.occupancy).toBe(0);
    expect(st.canAccept(l)).toBe(true);
    expect(() => new Station(sim, { id: 'y', position: vec3(), processTime: 1, entryTime: -1 })).toThrow(/entryTime/);
  });
});

/** An invented line using every scenario field: a transfer, a timed hand-over, a swept merge and a station entry. */
const spec = (on: boolean) => ({
  version: 1,
  name: 'Motion timing (invented line)',
  seed: 4,
  duration: 900,
  nodes: [
    { type: 'source', id: 'in', output: 'infeed', rate: 1200, load: { length: 0.6, width: 0.4, height: 0.3 } },
    { type: 'source', id: 'in2', output: 'side', rate: 400, load: { length: 0.6, width: 0.4, height: 0.3 } },
    { type: 'track', id: 'infeed', path: { start: [0, 0.8, 0], segments: [{ to: [6, 0.8, 0] }] }, speed: 0.6, exits: ['cross'], ...(on && { transferTime: 1.5, transferAccel: 1.2 }) },
    { type: 'track', id: 'cross', path: { start: [6, 0.8, 0], segments: [{ to: [6, 0.8, 6] }] }, speed: 1, exits: ['main'], ...(on && { handoverTime: 'length' }) },
    { type: 'track', id: 'side', path: { start: [2, 0.8, 6], segments: [{ to: [6, 0.8, 6] }] }, speed: 1, exits: ['main'] },
    { type: 'track', id: 'main', path: { start: [6, 0.8, 6], segments: [{ to: [6, 0.8, 12] }] }, speed: 1, exits: ['pack'], ...(on && { mergeSweep: true, mergeClearance: 0.02 }) },
    { type: 'station', id: 'pack', position: [6, 0.8, 13], processTime: { uniform: [1, 3] }, capacity: 2, output: 'out', ...(on && { entryTime: 0.3, entrySpeed: 0.5 }) },
    { type: 'sink', id: 'out' },
  ],
  kpis: [{ name: 'Packed / h', rate: 'out.consumed' }],
});

describe('in the scenario format', () => {
  it('validates the fields, their ranges and "length"', () => {
    expect(validateScenario(spec(true))).toEqual([]);
    const bad = spec(true) as { nodes: Record<string, unknown>[] };
    Object.assign(bad.nodes[2]!, { transferTime: 601, transferAccel: 0 });
    Object.assign(bad.nodes[3]!, { handoverTime: 'long' });
    Object.assign(bad.nodes[5]!, { mergeSweep: 'yes', mergeClearance: 2 });
    Object.assign(bad.nodes[6]!, { entryTime: -1, entrySpeed: 11 });
    const paths = validateScenario(bad).map((i) => i.path);
    for (const p of ['nodes[2].transferTime', 'nodes[2].transferAccel', 'nodes[3].handoverTime', 'nodes[5].mergeSweep', 'nodes[5].mergeClearance', 'nodes[6].entryTime', 'nodes[6].entrySpeed']) expect(paths).toContain(p);
  });

  it('builds them onto the equipment', () => {
    const { built } = runScenario(spec(true), { duration: 1 });
    const t = (id: string) => built.nodes.get(id) as Track;
    expect([t('infeed').transferTime, t('infeed').transferAccel, t('cross').handoverTime, t('main').mergeSweep, t('main').mergeClearance]).toEqual([1.5, 1.2, 'length', true, 0.02]);
  });

  it('changes the result, and so the run fingerprint and the scenario digest', () => {
    const off = runScenario(spec(false)), on = runScenario(spec(true));
    const kpi = (r: typeof off) => Object.fromEntries(r.built.kpis.map((k) => [k.name, k.value(r.sim)]));
    expect(kpi(on)['Packed / h']).toBeLessThan(kpi(off)['Packed / h']!);
    expect(runFingerprint(on.sim, kpi(on))).not.toBe(runFingerprint(off.sim, kpi(off)));
    expect(scenarioDigest(spec(true))).not.toBe(scenarioDigest(spec(false)));
    // Each field on its own changes the digest a proof is tied to.
    const one = spec(false) as { nodes: Record<string, unknown>[] };
    const digests = new Set([scenarioDigest(one)]);
    for (const [i, f, v] of [[2, 'transferTime', 1], [2, 'transferAccel', 1], [3, 'handoverTime', 1], [5, 'mergeSweep', true], [5, 'mergeClearance', 0.1], [6, 'entryTime', 1], [6, 'entrySpeed', 1]] as const) {
      const s = structuredClone(one);
      s.nodes[i]![f] = v;
      digests.add(scenarioDigest(s));
    }
    expect(digests.size).toBe(8);
  }, 120_000);

  it('is deterministic: the same state at the same time, run again or seeking forward and back', () => {
    const fresh = () => {
      const sim = runScenario(spec(true), { duration: 300 }).sim;
      return runFingerprint(sim);
    };
    const want = fresh();
    expect(fresh()).toBe(want);
    const tl = scenarioTimeline(spec(true));
    tl.seek(600);
    tl.seek(300);
    expect(runFingerprint(tl.sim)).toBe(want);
  }, 120_000);

  it('the lift (JavaScript API only): seeking forward and back gives the same state', () => {
    const build = (sim: Simulation) => {
      const k = new Sink(sim, { id: 'k' });
      const l = new VerticalLift(sim, { id: 'l', position: vec3(), levels: [0, 2], carriage: { loads: 2 }, boardingWait: 4 });
      l.setOutput(1, k);
      new Source(sim, { id: 'in', output: l.inlet(0), interval: (_s, rng) => rng.exp(6) });
    };
    const sim = new Simulation({ seed: 9 });
    build(sim);
    sim.run(500);
    const tl = new Timeline(build, { seed: 9 });
    tl.seek(900);
    tl.seek(500);
    expect(runFingerprint(tl.sim)).toBe(runFingerprint(sim));
  });

  it('the time-step check counts a transfer and a hand-over as short tasks', () => {
    const s = spec(true) as { dt?: number; nodes: Record<string, unknown>[] };
    s.dt = 0.5;
    Object.assign(s.nodes[2]!, { transferTime: 0.2 });
    const ts = staticChecks(s as never).find((c) => c.name === 'time step')!;
    expect(ts.status).toBe('warn');
    expect(ts.detail).toMatch(/infeed/);
  });
});
