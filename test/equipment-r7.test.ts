// Round 7 equipment fixes. Each test failed before its fix.
import { describe, expect, it } from 'vitest';
import { Fleet, LoopSorter, Path, Simulation, Sink, Source, Station, failures, layoutProblems, loadOverlaps, vec3 } from '../src/core/index.js';
import { buildScenario } from '../src/scenario/index.js';
import { pacer } from './helpers/yielding.js';

// Loaded by path, so the typecheck doesn't take in the bench script (it uses Node's globals).
const { fuzzCase } = (await import(['..', 'bench', 'lockup-fuzz.js'].join('/'))) as { fuzzCase: (n: number) => unknown };

describe('lockup watch with a failed vehicle', () => {
  // bench/lockup-fuzz.ts case 5, with one more vehicle on a waypoint of its own (no lanes) that fails at
  // the start for good. It is in no one's way. Before the fix, any failed vehicle switched the lockup
  // watch off for the whole fleet: 0 lockups seen, no rescue, and deliveries fell from 97 to 4 in 2 h.
  const run = (withDown: boolean) => {
    const spec = fuzzCase(5) as any;
    const fleet = spec.nodes.find((x: any) => x.type === 'fleet');
    if (withDown) {
      fleet.waypoints.iso = [-100, 0, -100];
      fleet.homes = [...fleet.homes, 'iso'];
      fleet.vehicles += 1;
    }
    const sim = new Simulation({ seed: 1, dt: 0.1 });
    sim.on('warning', () => {});
    buildScenario(sim, spec);
    if (withDown) failures(sim).set(`amr/vehicle/${fleet.vehicles - 1}`, true);
    sim.run(3600);
    return { delivered: sim.metrics.count('out.consumed'), lockups: sim.metrics.count('amr.deadlocks') };
  };

  it('a failed vehicle no route runs through does not hide lockups elsewhere', () => {
    const normal = run(false);
    expect(normal.lockups).toBeGreaterThan(0);
    expect(run(true)).toEqual(normal);
  });
});

describe('a track into a station keeps clear of every load the station holds', () => {
  function station(o: { capacity?: number; columns?: number; sizes: [number, number][]; end?: number; outAt?: number }) {
    const sim = new Simulation({ seed: 1 });
    sim.on('warning', () => {});
    const out = sim.track({ id: 'out', path: Path.line(vec3(o.outAt ?? 0.8, 0.8, 0), vec3(8, 0.8, 0)), speed: 1 }).connect(new Sink(sim, { id: 'sink' }));
    const st = new Station(sim, { id: 'st', position: vec3(0, 0.8, 0), processTime: 6, output: out, capacity: o.capacity, columns: o.columns });
    const feed = sim.track({ id: 'feed', path: Path.line(vec3(-10, 0.8, 0), vec3(o.end ?? 0, 0.8, 0)), speed: 1 }).connect(st);
    let k = 0;
    new Source(sim, {
      id: 'src',
      output: feed,
      interval: 1,
      make: () => {
        const [length, width] = o.sizes[k++ % o.sizes.length]!;
        return { length, width };
      },
    });
    return { sim, st };
  }
  // Overlaps between a load on the feed and one at the station (an output that starts among the places
  // is a layout matter), sampled every 0.1 s. `lasting`: only those also there 0.1 s before.
  async function overlaps(sim: Simulation, st: Station, until: number, lasting = false): Promise<number> {
    let n = 0;
    let before = new Set<string>();
    const pace = pacer();
    for (let t = 0.1; t <= until; t += 0.1) {
      await pace();
      sim.advanceTo(t);
      const on = new Map([...sim.loads].map((l) => [String(l.id), l.holder?.id]));
      const now = new Set(loadOverlaps(sim).filter((pair) => pair.map((id) => on.get(id)).sort().join() === 'feed,st').map((pair) => pair.join()));
      for (const k of now) if (!lasting || (before.has(k) && st.occupancy === st.capacity)) n++;
      before = now;
    }
    return n;
  }

  it('a pallet at the station holds back a tote fed at the station position (mixed sizes)', async () => {
    // Before: the guard took the held load to be the waiting load's size, so a tote drove into a pallet (5474 of 6000 samples).
    const { sim, st } = station({ sizes: [[1.2, 0.8], [0.4, 0.3]] });
    expect(await overlaps(sim, st, 600)).toBe(0);
    expect(sim.metrics.count('st.processed')).toBeGreaterThan(80);
  });

  it('with capacity 2 in two columns, the next load waits clear of both loads while the station is full', async () => {
    // Before: only the first position was checked, and the load behind the arriving one came up into the station
    // and stayed there (5845 of 6000 samples). The feed here ends among the places, so a load still brushes one
    // for a moment: crossing a held load as it arrives, or as the load ahead is taken back into a place behind the
    // feed's end. None of that lasts while the station is full; the next test ends the feed clear of the places.
    const { sim, st } = station({ capacity: 2, columns: 2, sizes: [[0.6, 0.4]] });
    expect(await overlaps(sim, st, 600, true)).toBe(0);
    expect(sim.metrics.count('st.processed')).toBeGreaterThan(160);
  });

  it('with the feed ending at the edge of the places and the output past them: no overlaps at all', async () => {
    const two = station({ capacity: 2, columns: 2, sizes: [[0.6, 0.4]], end: -1, outAt: 1 });
    expect(await overlaps(two.sim, two.st, 600)).toBe(0);
    expect(two.sim.metrics.count('st.processed')).toBeGreaterThan(190);
  });

  it('a 6 s station fed at 1 m/s: 598 loads an hour with the feed ending a load short, 545 ending at the station (docs/equipment.md)', () => {
    const perHour = (end: number) => {
      const sim = new Simulation({ seed: 1 });
      const out = sim.track({ id: 'out', path: Path.line(vec3(0.6, 0.8, 0), vec3(5, 0.8, 0)), speed: 1 }).connect(new Sink(sim, { id: 'sink' }));
      new Source(sim, { id: 'src', output: sim.track({ id: 'feed', path: Path.line(vec3(-10, 0.8, 0), vec3(end, 0.8, 0)), speed: 1 }).connect(new Station(sim, { id: 'st', position: vec3(0, 0.8, 0), processTime: 6, output: out })), interval: 1 });
      sim.run(3600);
      return sim.metrics.count('st.processed');
    };
    expect([perHour(-0.6), perHour(0)]).toEqual([598, 545]);
  });
});

describe('loop sorter', () => {
  const loop = () => Path.from(vec3(0, 0.8, 0)).straight(10).arc(2, 180).straight(10).arc(2, 180).build();

  it('a carrier that reaches its chute within rounding error of it still discharges there', () => {
    // Before: at chute 5 one load in 200 was 3.6e-15 m past the chute on one step and short of it on the one before, and rode a whole extra lap.
    for (const at of [5, 7]) {
      const sim = new Simulation({ seed: 1, dt: 0.02 });
      const s = new LoopSorter(sim, { id: 's', speed: 2, pitch: 1.2, path: loop() });
      const ind = s.addInduct({ id: 'ind', at: 1, capacity: 2 });
      let late = 0;
      s.addChute({
        at,
        node: new Sink(sim, {
          id: 'out',
          onConsume: (l) => {
            const t = (e: string) => l.history.find((h) => h.event === e)!.t;
            if (t('sorted') - t('inducted') > (at - 1) / 2 + 0.1) late++;
          },
        }),
      });
      new Source(sim, { id: 'src', output: ind, interval: 3, make: () => ({ dest: 'out' }) });
      sim.run(600);
      expect(sim.metrics.count('out.consumed')).toBeGreaterThan(190);
      expect(late).toBe(0);
    }
  });

  it('`recirculated` counts the times a load goes round again: maxLaps of them, then the reject chute', () => {
    for (const maxLaps of [1, 2, 3]) {
      const sim = new Simulation({ seed: 1 });
      const full = new Sink(sim, { id: 'full' });
      full.canAccept = () => false;
      const s = new LoopSorter(sim, { id: 's', speed: 2, pitch: 1.2, maxLaps, path: loop() });
      const ind = s.addInduct({ id: 'ind', at: 1, capacity: 2 });
      s.addChute({ at: 5, node: full }).addChute({ at: 20, node: new Sink(sim, { id: 'rej' }), reject: true });
      new Source(sim, { id: 'src', output: ind, interval: Infinity, make: () => ({ dest: 'full' }) });
      sim.run(200);
      // It passes its full chute maxLaps + 1 times; after the last pass it leaves at the reject chute on the same lap.
      expect([sim.metrics.count('s.recirculated'), sim.metrics.count('s.rejected')]).toEqual([maxLaps, 1]);
    }
  });
});

describe('fleet pickups', () => {
  const fleet = (sim: Simulation, homes: string[]) =>
    new Fleet(sim, {
      id: 'f',
      vehicles: 2,
      homes,
      waypoints: { a: vec3(0, 0, 0), b: vec3(20, 0, 0), h: vec3(10, 0, 3), h2: vec3(10, 0, -3), iso: vec3(-50, 0, -50) },
      lanes: [
        ['a', 'h'],
        ['h', 'b'],
        ['a', 'h2'],
        ['h2', 'b'],
      ],
    });

  it('two pickups that queue loads in one place are reported by layoutProblems', () => {
    const sim = new Simulation({ seed: 1 });
    const f = fleet(sim, ['h', 'h2']);
    f.addPickup({ id: 'p', at: 'a' });
    f.addPickup({ id: 'q', at: 'a' });
    f.addPickup({ id: 'r', at: 'a', place: [0, 1.5] });
    f.addDropoff({ id: 'd', at: 'b', output: new Sink(sim, { id: 'k' }) });
    expect(layoutProblems(sim)).toEqual(['q: waiting loads stand inside those of p (same waypoint and place)']);
  });

  it('a load a busy vehicle collects later is not counted unreachable because a free one cannot reach it', () => {
    // Before: 51 loads counted unreachable (with a warning), and 50 of them delivered.
    const sim = new Simulation({ seed: 1 });
    const warnings: string[] = [];
    sim.on('warning', (w) => warnings.push(String(w)));
    const f = fleet(sim, ['h', 'iso']);
    const p = f.addPickup({ id: 'p', at: 'a', capacity: 10 });
    f.addDropoff({ id: 'd', at: 'b', output: new Sink(sim, { id: 'k' }) });
    new Source(sim, { id: 's', output: p, interval: 10 });
    sim.run(1800);
    expect(sim.metrics.count('k.consumed')).toBeGreaterThan(40);
    expect(sim.metrics.count('f.unreachable')).toBe(0);
    expect(warnings.filter((w) => /unreachable/.test(w))).toEqual([]);
  });
});

describe('source', () => {
  it('an interval function that keeps returning 0 throws', () => {
    // Before: it ran the source every microsecond (about 3.6e9 events an hour).
    const sim = new Simulation({ seed: 1 });
    new Source(sim, { id: 'src', output: new Sink(sim, { id: 'k' }), interval: () => 0 });
    expect(() => sim.run(1)).toThrow(/Source "src": interval returned 0 1000 times in a row/);
  });

  it('a few zero gaps in a row (loads that arrive together) are fine', () => {
    const sim = new Simulation({ seed: 1 });
    let i = 0;
    new Source(sim, { id: 'src', output: new Sink(sim, { id: 'k' }), interval: () => (i++ % 5 ? 0 : 10) });
    sim.run(100);
    expect(sim.metrics.count('k.consumed')).toBeGreaterThan(40);
  });
});
