import { describe, expect, it, vi } from 'vitest';
import { Path, Simulation, Sink, Source, Station, StorageAisle, Timeline, vec3 } from '../src/core/index.js';
import { seekYielding, warmAllYielding } from './helpers/yielding.js';

/** A small but complete system: storage → loop → two stations → back to storage. */
function scenario(seed: number) {
  const sim = new Simulation({ seed });
  const sink = new Sink(sim, { id: 'done' });
  const back = sim.track({ id: 'back', path: Path.line(vec3(6, 0.8, 4), vec3(-4, 0.8, -0.4)), speed: 1.5 });
  const aisle = new StorageAisle(sim, { id: 'aisle', position: vec3(), levels: 4, bays: 12, lifts: 2 });
  back.connect(aisle);
  const stations = [0, 1].map(
    (i) =>
      new Station(sim, {
        id: `st${i}`,
        position: vec3(6 + i * 2, 0.8, 2),
        processTime: () => sim.rng.range(4, 9),
        output: back,
        onDone: (l) => {
          l.dest = null;
          sim.metrics.inc('picks');
        },
      }),
  );
  const spurs = stations.map((s, i) =>
    sim.track({ id: `spur${i}`, path: Path.line(vec3(6 + i * 2, 0.8, 0.4), vec3(6 + i * 2, 0.8, 2)) }).connect(s),
  );
  const out = sim
    .track({ id: 'out', path: Path.line(vec3(-1, 0.8, 0.4), vec3(6, 0.8, 0.4)), speed: 1.5 })
    .connect(spurs[0]!);
  const out2 = sim.track({ id: 'out2', path: Path.line(vec3(6, 0.8, 0.4), vec3(8, 0.8, 0.4)), speed: 1.5 }).connect(spurs[1]!, sink);
  out.connect(out2);
  aisle.output = out;
  aisle.fill(60);
  new Source(sim, {
    id: 'orders',
    output: { id: 'noop', canAccept: () => true, accept: () => {}, poseOf: (_l, o) => o },
    interval: (s) => s.rng.exp(8),
    make: (s) => {
      const st = s.rng.pick(['st0', 'st1']);
      aisle.retrieveWhere(() => true, st);
      return null;
    },
  });
  sim.run(1800);
  return sim;
}

describe('determinism', () => {
  it('the same seed gives identical results', () => {
    const a = scenario(5);
    const b = scenario(5);
    expect(a.metrics.snapshot()).toEqual(b.metrics.snapshot());
    const posA: number[] = [];
    const posB: number[] = [];
    a.forEachLoad((l, p) => posA.push(l.id, p.x, p.y, p.z));
    b.forEachLoad((l, p) => posB.push(l.id, p.x, p.y, p.z));
    expect(posA).toEqual(posB);
    expect(a.metrics.count('picks')).toBeGreaterThan(50);
  }, 60_000); // about a second alone, past the 5 s default under load

  it('a different seed gives different results', () => {
    expect(scenario(5).metrics.snapshot()).not.toEqual(scenario(6).metrics.snapshot());
  });
});

describe('Timeline', () => {
  const build = (sim: Simulation) => {
    const sink = new Sink(sim, { id: 'sink' });
    const t = sim.track({ id: 't', path: Path.line(vec3(), vec3(20, 0, 0)), speed: 0.5 }).connect(sink);
    new Source(sim, { id: 'src', output: t, interval: (s) => s.rng.range(1, 4) });
    return { t };
  };
  const positions = (sim: Simulation) => {
    const out: number[] = [];
    sim.forEachLoad((l, p) => out.push(l.id, p.x));
    return out;
  };

  it('seeking backward reproduces the same state', () => {
    const tl = new Timeline(build, { seed: 9 });
    tl.seek(30);
    const at30 = positions(tl.sim);
    tl.seek(60);
    tl.seek(30);
    expect(tl.rebuilds).toBe(2);
    expect(positions(tl.sim)).toEqual(at30);
  });

  it('frame-by-frame seeking matches one continuous run', () => {
    const tl = new Timeline(build, { seed: 9 });
    for (let f = 0; f <= 30 * 40; f++) tl.seek(f / 30);
    const fresh = new Timeline(build, { seed: 9 });
    fresh.seek(40);
    expect(positions(tl.sim)).toEqual(positions(fresh.sim));
    expect(tl.rebuilds).toBe(1);
  });
});

describe('timeline checkpoints', async () => {
  const { goodsToPersonSpec } = await import('../examples/scenarios/goods-to-person.js');
  const { buildScenario } = await import('../src/core/index.js');
  const spec = goodsToPersonSpec();

  it('backward seeks continue from a checkpoint and give the same state as a fresh run', async () => {
    // Seeks and warms in pieces, letting the test worker answer: whole, they held it for seconds under load.
    const tl = new Timeline((sim) => buildScenario(sim, spec), { seed: 7, checkpoints: { every: 600, keep: 8 } });
    await seekYielding(tl, 3000);
    await warmAllYielding(tl);
    expect(tl.checkpoints).toEqual([600, 1200, 1800, 2400, 3000]);
    tl.seek(2500);
    expect(tl.rebuilds).toBe(1); // no replay from zero
    expect(tl.restores).toBe(1);
    const fresh = new Timeline((sim) => buildScenario(sim, spec), { seed: 7 });
    await seekYielding(fresh, 2500);
    expect(tl.sim.metrics.snapshot()).toEqual(fresh.sim.metrics.snapshot());
    expect(tl.sim.loadCount).toBe(fresh.sim.loadCount);
    // The used checkpoint is rebuilt by the next warm.
    expect(tl.checkpoints).not.toContain(2400);
    await warmAllYielding(tl);
    expect(tl.checkpoints).toContain(2400);
  }, 30_000);

  it('spaces checkpoints further apart to stay within keep', () => {
    const tl = new Timeline((sim) => buildScenario(sim, spec), { seed: 7, checkpoints: { every: 60, keep: 4, horizon: 1200 } });
    tl.warmAll();
    expect(tl.checkpoints.length).toBeLessThanOrEqual(4);
    expect(tl.checkpoints).toEqual([480, 960]);
  }, 60_000); // about a second alone, past the 5 s default under load

  it('warm respects its time budget', () => {
    const tl = new Timeline((sim) => buildScenario(sim, spec), { seed: 7, checkpoints: { every: 900, horizon: 7200 } });
    // Counted, not timed (a 250 ms wall-clock limit is not safe under load): on a clock that
    // moves 1 ms each time it is read, a 5 ms budget leaves room to start only a few runs.
    let clock = 0;
    const tick = vi.spyOn(performance, 'now').mockImplementation(() => ++clock);
    const fresh = vi.spyOn(tl as unknown as { fresh: () => unknown }, 'fresh');
    const advance = vi.spyOn(Simulation.prototype, 'advanceTo');
    try {
      tl.warm(5);
    } finally {
      tick.mockRestore();
    }
    expect(fresh.mock.calls.length).toBeLessThanOrEqual(5);
    expect(advance.mock.calls.length).toBeLessThanOrEqual(5);
    expect(fresh.mock.calls.length + advance.mock.calls.length).toBeGreaterThan(0);
    fresh.mockRestore();
    advance.mockRestore();
  });
});
