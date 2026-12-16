import { describe, expect, it } from 'vitest';
import { type Load, Path, Simulation, Sink, Source, Station, type Track, vec3 } from '../src/core/index.js';

function assertNoOverlap(t: Track) {
  for (let i = 1; i < t.loads.length; i++) {
    const a = t.loads[i - 1]!;
    const b = t.loads[i]!;
    const gap = a.s - a.length / 2 - (b.s + b.length / 2);
    expect(gap).toBeGreaterThanOrEqual(t.spacing - 1e-6);
  }
}

describe('Track', () => {
  it('moves a load at conveyor speed and hands it on', () => {
    const sim = new Simulation({ dt: 0.01 });
    const sink = new Sink(sim, { id: 'out' });
    const t = sim.track({ id: 'c', path: Path.line(vec3(0, 0, 0), vec3(4, 0, 0)), speed: 1 }).connect(sink);
    t.accept(sim.createLoad());
    sim.run(2);
    expect(t.loads[0]!.s).toBeCloseTo(2, 1);
    sim.run(2.1);
    expect(t.loads.length).toBe(0);
    expect(sim.metrics.count('out.consumed')).toBe(1);
  });

  it('accumulates behind a blocked end without overlap', () => {
    const sim = new Simulation();
    const t = sim.track({ id: 'c', path: Path.line(vec3(), vec3(5, 0, 0)), speed: 1, spacing: 0.1 });
    new Source(sim, { id: 'src', output: t, interval: 0.5, limit: 20 });
    for (let i = 0; i < 40; i++) {
      sim.run(0.5);
      assertNoOverlap(t);
    }
    // Loads are placed by their centre: front at s = 5, then every 0.7 m (0.6 m load + 0.1 m gap)
    // down to s = 0.1 -> 8 loads. A source's load may stop with its back over the start: nothing else stands there.
    expect(t.loads.length).toBe(8);
    expect(t.blocked).toBe(true);
    expect(t.loads[0]!.s).toBeCloseTo(5, 5);
  });

  it('a full belt carries speed / (length + spacing), also through belts joined end to end', () => {
    for (const joints of [0, 3]) {
      const sim = new Simulation();
      const out = new Sink(sim, { id: 'out' });
      const n = joints + 1;
      const belts = Array.from({ length: n }, (_, i) => sim.track({ id: `b${i}`, path: Path.line(vec3((20 * i) / n, 0, 0), vec3((20 * (i + 1)) / n, 0, 0)), speed: 0.5, spacing: 0.1 }));
      belts.forEach((b, i) => b.connect(belts[i + 1] ?? out));
      new Source(sim, { id: 'src', output: belts[0]!, interval: 0.5 });
      sim.run(60);
      const n0 = sim.metrics.count('out.consumed');
      sim.run(900);
      const ideal = (900 * 0.5) / 0.7;
      expect((sim.metrics.count('out.consumed') - n0) / ideal, `${joints} joints`).toBeGreaterThan(0.97);
      expect((sim.metrics.count('out.consumed') - n0) / ideal, `${joints} joints`).toBeLessThanOrEqual(1.001);
    }
  });

  it('where equipment leads in, a load still needs room to move fully onto the belt', () => {
    // A station hands on to a blocked belt: the last load stops clear of the start, where the station's next one stands.
    const sim = new Simulation();
    const belt = sim.track({ id: 'b', path: Path.line(vec3(), vec3(5, 0, 0)), speed: 1, spacing: 0.1 });
    const st = new Station(sim, { id: 'st', position: vec3(-0.7, 0, 0), processTime: 0.1, output: belt });
    new Source(sim, { id: 'src', output: st, interval: 0.5 });
    sim.run(60);
    expect(belt.loads.length).toBe(7);
    expect(belt.loads.at(-1)!.s).toBeCloseTo(0.8, 5);
  });

  it('a stopped track holds everything still', () => {
    const sim = new Simulation();
    const t = sim.track({ id: 'c', path: Path.line(vec3(), vec3(5, 0, 0)) });
    const load = sim.createLoad();
    t.accept(load);
    sim.run(1);
    const s = load.s;
    t.running = false;
    sim.run(1);
    expect(load.s).toBe(s);
  });
});

describe('routing', () => {
  function divert(policy: 'wait' | 'recirculate' = 'wait') {
    const sim = new Simulation();
    const A = new Sink(sim, { id: 'A' });
    const B = new Sink(sim, { id: 'B' });
    const toA = sim.track({ id: 'toA', path: Path.line(vec3(2, 0, 0), vec3(4, 0, 0)) }).connect(A);
    const toB = sim.track({ id: 'toB', path: Path.line(vec3(2, 0, 0), vec3(2, 0, 2)) }).connect(B);
    const main = sim.track({ id: 'main', path: Path.line(vec3(), vec3(2, 0, 0)), policy }).connect(toA, toB);
    return { sim, main, toA, toB };
  }

  it('sends loads to their destination', () => {
    const { sim, main } = divert();
    let n = 0;
    new Source(sim, {
      id: 'src',
      output: main,
      interval: 1,
      limit: 10,
      make: () => ({ dest: n++ % 2 ? 'A' : 'B' }),
    });
    sim.run(30);
    expect(sim.metrics.count('A.consumed')).toBe(5);
    expect(sim.metrics.count('B.consumed')).toBe(5);
  });

  it('loads with no destination take the first exit', () => {
    const { sim, main } = divert();
    new Source(sim, { id: 'src', output: main, interval: 1, limit: 3 });
    sim.run(20);
    expect(sim.metrics.count('A.consumed')).toBe(3);
  });

  it('recirculates around a loop until the station has room', () => {
    // A loop with a spur to a slow station; loads that find the spur full go round again.
    const sim = new Simulation();
    const out = new Sink(sim, { id: 'out' });
    const station = new Station(sim, { id: 'st', position: vec3(5, 0, 2), processTime: 5, output: out });
    const spur = sim.track({ id: 'spur', path: Path.line(vec3(5, 0, 0), vec3(5, 0, 2)) }).connect(station);
    const loopBack = sim.track({
      id: 'back',
      path: Path.from(vec3(5, 0, 0)).straight(2).arc(1, 180).straight(7).arc(1, 180).straight(5).build(),
    });
    const head = sim.track({ id: 'head', path: Path.line(vec3(), vec3(5, 0, 0)), policy: 'recirculate' }).connect(
      spur,
      loopBack,
    );
    loopBack.connect(head);
    new Source(sim, { id: 'src', output: head, interval: 1, limit: 6, make: () => ({ dest: 'st' }) });
    sim.run(200);
    expect(sim.metrics.count('out.consumed')).toBe(6);
    expect(sim.metrics.count('route.recirculated')).toBeGreaterThan(0);
  });
});

describe('Station', () => {
  it('throughput matches processing time when fed continuously', () => {
    const sim = new Simulation({ seed: 3 });
    const sink = new Sink(sim, { id: 'sink' });
    const out = sim.track({ id: 'out', path: Path.line(vec3(1, 0, 0), vec3(3, 0, 0)), speed: 2 }).connect(sink);
    const st = new Station(sim, { id: 'st', position: vec3(1, 0, 0), processTime: 6, output: out });
    // The feed ends a load length (0.6 m) short of the station, so the next load waits right behind the one there.
    const feed = sim.track({ id: 'feed', path: Path.line(vec3(-5, 0, 0), vec3(0.4, 0, 0)), speed: 1 }).connect(st);
    new Source(sim, { id: 'src', output: feed, interval: 2 });
    sim.run(3600);
    // 3600 s / 6 s = 600 per hour, minus the start-up time.
    const done = sim.metrics.count('st.processed');
    expect(done).toBeGreaterThan(590);
    expect(done).toBeLessThanOrEqual(600);
    expect(st.utilisation()).toBeGreaterThan(0.98);
    expect(sim.metrics.ratePerHour('st.processed', sim.time, 600)).toBeCloseTo(600, -1);
  }, 60_000); // about a second alone, past the 5 s default under load

  it('records a history for each load', () => {
    const sim = new Simulation();
    const sink = new Sink(sim, { id: 'sink' });
    const st = new Station(sim, { id: 'st', position: vec3(), processTime: 1, output: sink });
    let seen: Load | null = null;
    const t = sim.track({ id: 't', path: Path.line(vec3(-1, 0, 0), vec3()) }).connect(st);
    const load = sim.createLoad();
    t.accept(load);
    seen = load;
    sim.run(10);
    expect(seen.history.map((h) => `${h.at}:${h.event}`)).toEqual([
      'sim:created',
      't:enter',
      'st:enter',
      'st:processed',
      'sink:consumed',
    ]);
  });
});
