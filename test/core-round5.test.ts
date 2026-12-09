// Core engine: bugs and gaps found by the fifth independent review (regrade 5).
// Every test here failed before its fix.
import { describe, expect, it } from 'vitest';
import { KpiRecorder, Path, ProximityMonitor, Rng, Simulation, Sink, Source, loadOverlaps, sample, toCSV, vec3 } from '../src/core/index.js';
import { pacer } from './helpers/yielding.js';

const quiet = (opts: ConstructorParameters<typeof Simulation>[0] = {}) => {
  const sim = new Simulation(opts);
  sim.on('warning', () => {});
  return sim;
};

/** Samples (every `every` s for `seconds`) in which two loads overlap; lets the test worker answer as it runs (seconds of work under load). */
const overlapSamples = async (sim: Simulation, seconds: number, every = 0.25) => {
  const pace = pacer();
  let n = 0;
  for (let t = every; t <= seconds; t += every) {
    sim.advanceTo(t);
    if (loadOverlaps(sim).length) n++;
    await pace();
  }
  return n;
};

describe('merges: two narrow-angle approaches with loads wider than the belt', () => {
  // Two straight 6 m feeders 12° apart, 1.2 × 0.8 m loads on 0.56 m belts: the loads meet 6 m back, beyond the old 3 m merge zone.
  const run = async (policy: 'first-come' | 'alternate' | 'priority', deg = 12) => {
    const sim = new Simulation({ seed: 1 });
    const warnings: string[] = [];
    sim.on('warning', (w) => warnings.push(w.message));
    const out = sim.track({ id: 'out', path: Path.line(vec3(0, 0.8, 0), vec3(8, 0.8, 0)), mergePolicy: policy }).connect(new Sink(sim, { id: 'k' }));
    [0, deg].forEach((d, i) => {
      const a = (d * Math.PI) / 180;
      const t = sim.track({ id: `f${i}`, path: Path.line(vec3(-Math.cos(a) * 6, 0.8, -Math.sin(a) * 6), vec3(0, 0.8, 0)) }).connect(out);
      new Source(sim, { id: `s${i}`, output: t, interval: 1, make: () => ({ length: 1.2, width: 0.8, height: 0.4 }) });
    });
    return { overlaps: (await overlapSamples(sim, 60)), delivered: sim.loadsRemoved, warnings };
  };
  for (const policy of ['first-come', 'alternate', 'priority'] as const)
    it(`take turns from where the loads first meet (${policy})`, async () => {
      const r = await run(policy);
      expect(r.overlaps).toBe(0);
      expect(r.warnings).toEqual([]);
      expect(r.delivered).toBeGreaterThan(5);
    });
});

describe('merges: a load standing at an angle at the end of a curved approach', () => {
  it('a load ending a curved approach keeps clear of the load ahead as it moves off along the exit', async () => {
    // The approach ends in an arc then 0.6 m straight at -83°: a 1.2 × 0.8 m load on the arc stands at an angle, its front corner over the exit.
    const sim = quiet({ seed: 1 });
    const out = sim.track({ id: 'out', speed: 1.2, path: Path.line(vec3(0, 0.8, 0), vec3(8, 0.8, 0)) }).connect(new Sink(sim, { id: 'k' }));
    const b = Path.from(vec3(0, 0, 0), -83 - 60).straight(3).arc(1.2, 60).straight(0.6);
    const end = b.position;
    const f = sim.track({ id: 'f', speed: 0.9, path: new Path(b.build().points.map((p) => vec3(p.x - end.x, 0.8, p.z - end.z))) }).connect(out);
    const sizes = [
      { length: 0.3, width: 0.6, height: 0.4 },
      { length: 1.2, width: 0.8, height: 0.4 },
    ];
    new Source(sim, { id: 's', output: f, interval: 0.8, make: (_s, m) => sizes[m % 2]! });
    expect((await overlapSamples(sim, 120))).toBe(0);
    expect(sim.loadsRemoved).toBeGreaterThan(20);
  }, 60_000); // about a second alone, past the 5 s default under load
});

describe('merges: layouts the merge cannot keep apart now warn', () => {
  it("a feeder whose start lies beside its exit, within reach of the exit's loads", () => {
    const sim = new Simulation({ seed: 1 });
    const warnings: string[] = [];
    sim.on('warning', (w) => warnings.push(w.message));
    const out = sim.track({ id: 'out', path: Path.line(vec3(0, 0.8, 0), vec3(8, 0.8, 0)) }).connect(new Sink(sim, { id: 'k' }));
    const a = (146 * Math.PI) / 180;
    const back = sim.track({ id: 'back', path: Path.line(vec3(-Math.cos(a) * 1.6, 0.8, -Math.sin(a) * 1.6), vec3(0, 0.8, 0)) }).connect(out);
    const main = sim.track({ id: 'main', path: Path.line(vec3(-5, 0.8, 0), vec3(0, 0.8, 0)) }).connect(out);
    for (const [id, t] of [['s1', back], ['s2', main]] as const) new Source(sim, { id, output: t, interval: 2, make: () => ({ length: 1.2, width: 0.8, height: 0.4 }) });
    sim.run(60);
    expect(warnings.join('\n')).toMatch(/Track "back" starts so close beside its exit "out"/);
  });

  it('a feeder that passes close to its exit away from the junction, for loads wider than the belt', () => {
    const sim = new Simulation({ seed: 1 });
    const warnings: string[] = [];
    sim.on('warning', (w) => warnings.push(w.message));
    // The exit runs 8 m along x; the feeder runs parallel 0.75 m beside it (belts clear: 0.56 m wide), then turns in.
    const out = sim.track({ id: 'out', path: Path.line(vec3(0, 0.8, 0), vec3(8, 0.8, 0)) }).connect(new Sink(sim, { id: 'k' }));
    const f = sim.track({ id: 'f', path: Path.from(vec3(8, 0.8, 0.75), 180).straight(6).arc(0.75, -90).straight(0.01).build() });
    expect(sim.warnings.filter((w) => /runs over the belt/.test(w))).toEqual([]);
    f.connect(out);
    new Source(sim, { id: 's', output: f, interval: 3, make: () => ({ length: 0.6, width: 1.0, height: 0.4 }) });
    sim.run(10);
    expect(warnings.join('\n')).toMatch(/Loads 0\.6 × 1 m on track "f" can touch loads on its exit "out" [\d.]+ m before they join/);
  });

  it("a feeder crossing the far end of its exit is not taken for a ring's joint", () => {
    const sim = quiet();
    // The exit turns round and ends 0.3 m past the feeder's start, running over it: not a ring, so it warns.
    const out = sim.track({ id: 'out', path: Path.from(vec3(0, 0.8, 0), 0).straight(2).arc(1, 180).straight(4.3).build() });
    sim.track({ id: 'f', path: Path.line(vec3(-2, 0.8, 2), vec3(0, 0.8, 0)) }).connect(out);
    expect(sim.warnings.join('\n')).toMatch(/Track "f" runs over the belt of its exit "out"/);
  });
});

describe('a short approach lying wholly in the merge zone', () => {
  it('a load waiting at its start holds the merge: another approach does not run into it', async () => {
    // f1 is 1.95 m long at 35°; f0 is 6 m at 5°: f0's loads pass f1's start.
    const sim = quiet({ seed: 2 });
    const out = sim.track({ id: 'out', path: Path.line(vec3(0, 0.8, 0), vec3(8, 0.8, 0)), mergePolicy: 'alternate' }).connect(new Sink(sim, { id: 'k' }));
    const make = (deg: number, len: number, id: string) => {
      const a = (deg * Math.PI) / 180;
      return sim.track({ id, path: Path.line(vec3(-Math.cos(a) * len, 0.8, -Math.sin(a) * len), vec3(0, 0.8, 0)) }).connect(out);
    };
    const f0 = make(5, 6, 'f0');
    const f1 = make(35, 1.95, 'f1');
    const big = () => ({ length: 1.2, width: 0.8, height: 0.4 });
    new Source(sim, { id: 's0', output: f0, interval: (_s, r) => r.exp(2), make: big });
    new Source(sim, { id: 's1', output: f1, interval: (_s, r) => r.exp(3), make: big });
    expect((await overlapSamples(sim, 300))).toBe(0);
    const before = sim.loadsRemoved;
    sim.run(100);
    expect(sim.loadsRemoved - before).toBeGreaterThan(5);
  }, 60_000);
});

describe('curveSpacing at sharp corners (polyline `to` segments) and with spacing 0', () => {
  const sizes = [{}, { length: 0.3, width: 0.8 }, { length: 1.2, width: 0.3 }, { length: 0.8, width: 0.6, height: 0.5 }, { length: 0.4, width: 0.4 }];
  it('mixed loads queueing through 90° corners never overlap, moving or stopped', async () => {
    for (const spacing of [0.05, 0]) {
      const sim = quiet({ seed: 1 });
      const path = Path.from(vec3(0, 0.8, 0), 0).to(vec3(3, 0.8, 0)).to(vec3(3, 0.8, 3)).to(vec3(6, 0.8, 3)).to(vec3(6, 0.8, 0)).to(vec3(9, 0.8, 0)).build();
      // A sink that opens for 0.05 s every 3 s, so loads queue and restart round the corners.
      const k = new Sink(sim, { id: 'k' });
      let open = false;
      const can = k.canAccept.bind(k);
      k.canAccept = (l) => open && can(l);
      const tick = () => {
        open = true;
        sim.schedule(0.05, () => (open = false));
        sim.schedule(3, tick);
      };
      sim.schedule(3, tick);
      const t = sim.track({ id: 't', path, spacing }).connect(k);
      new Source(sim, { id: 's', output: t, interval: (_s, r) => r.exp(2), make: (_s, _m, r) => sizes[r.int(0, sizes.length - 1)]! });
      expect((await overlapSamples(sim, 300, 0.1)), `spacing ${spacing}`).toBe(0);
      expect(sim.loadsRemoved).toBeGreaterThan(60);
    }
  }, 60_000);

  it('a wide load reaching round a corner keeps clear of a load two ahead, and of the one ahead swinging round', async () => {
    const sim = quiet({ seed: 3 });
    const path = Path.from(vec3(0, 0.8, 0), 0).to(vec3(2, 0.8, 0)).to(vec3(2, 0.8, 2)).to(vec3(4, 0.8, 2)).to(vec3(4, 0.8, 4)).to(vec3(1, 0.8, 4)).build();
    const t = sim.track({ id: 't', path, speed: 1 });
    new Source(sim, { id: 's', output: t, interval: 0.5, make: (_s, m) => sizes.slice(0, 4)[m % 4]! });
    expect((await overlapSamples(sim, 120))).toBe(0);
  }, 60_000); // about a second alone, past the 5 s default under load

  it('spacing 0 on a spiral: loads touch, never overlap', async () => {
    const sim = quiet({ seed: 3 });
    const path = Path.from(vec3(0, 0.8, 0), 0).straight(1).arc(1, 720, 2).straight(2).build();
    const t = sim.track({ id: 't', path, spacing: 0, speed: 1 });
    new Source(sim, { id: 's', output: t, interval: 0.5, make: () => ({ length: 0.3, width: 0.8, height: 0.3 }) });
    expect((await overlapSamples(sim, 120))).toBe(0);
    expect(t.loads.length).toBeGreaterThan(25);
  }, 60_000); // about a second alone, past the 5 s default under load
});

describe('a divert: a load going straight on keeps clear of one that turned off', () => {
  it("a faster main line does not run into the back of a spur's load still over it", async () => {
    const sim = quiet({ seed: 1 });
    const k1 = new Sink(sim, { id: 'k1' });
    const k2 = new Sink(sim, { id: 'k2' });
    const spur = sim.track({ id: 'spur', speed: 0.5, path: Path.from(vec3(10, 0.8, 0), 0).to(vec3(11, 0.8, 1)).to(vec3(11, 0.8, 4)).build() }).connect(k1);
    const main2 = sim.track({ id: 'main2', speed: 1, path: Path.line(vec3(10, 0.8, 0), vec3(20, 0.8, 0)) }).connect(k2);
    const main1 = sim.track({ id: 'main1', speed: 1, path: Path.line(vec3(0, 0.8, 0), vec3(10, 0.8, 0)) }).connect(spur, main2);
    new Source(sim, { id: 's', output: main1, interval: 0.9, make: (_s, m) => ({ dest: m % 2 ? 'k1' : 'k2', length: 0.6, width: 0.5 }) });
    expect((await overlapSamples(sim, 200))).toBe(0);
    expect(sim.metrics.count('k1.consumed')).toBeGreaterThan(40);
  }, 60_000); // about a second alone, past the 5 s default under load
});

describe('routing: an unknown destination on a line of single-exit tracks', () => {
  it('warns, as a choice of exits does', () => {
    const sim = new Simulation();
    const seen: string[] = [];
    sim.on('warning', (w) => seen.push(w.message));
    const k = new Sink(sim, { id: 'k' });
    const b = sim.track({ id: 'b', path: Path.line(vec3(0, 0.8, 0), vec3(3, 0.8, 0)) }).connect(k);
    const a = sim.track({ id: 'a', path: Path.line(vec3(-3, 0.8, 0), vec3(0, 0.8, 0)) }).connect(b);
    a.accept(sim.createLoad({ dest: 'kk' }));
    sim.run(30);
    expect(sim.metrics.count('k.consumed')).toBe(1);
    expect(seen).toEqual(['a load\'s destination "kk" is not the id of any node, so it can\'t be routed there (a typo?)']);
  });
});

describe('Track spacing has an upper bound, as in scenario files', () => {
  it('a spacing of 1e9 m throws, naming the track', () => {
    expect(() => quiet().track({ id: 't', path: Path.line(vec3(0, 0, 0), vec3(1, 0, 0)), spacing: 1e9 })).toThrow('Track "t": spacing must be at most 100 m, got 1000000000');
    expect(quiet().track({ id: 't', path: Path.line(vec3(0, 0, 0), vec3(1, 0, 0)), spacing: 100 }).spacing).toBe(100);
  });
});

describe('RNG and distributions: bad values throw instead of passing silently', () => {
  it('Rng.range needs min ≤ max, and stays finite over the widest range', () => {
    const r = new Rng(1);
    expect(() => r.range(5, 1)).toThrow('Rng.range: max (1) must be ≥ min (5)');
    expect(r.range(2, 2)).toBe(2);
    for (let i = 0; i < 100; i++) expect(Number.isFinite(r.range(-1.7e308, 1.7e308))).toBe(true);
    expect(Number.isFinite(sample({ uniform: [-1.7e308, 1.7e308] }, r))).toBe(true);
  });
  it('sample throws, naming the distribution, when a draw overflows', () => {
    expect(() => {
      const r = new Rng(1);
      for (let i = 0; i < 50; i++) sample({ normal: [0, 1.7e308] }, r);
    }).toThrow(/sample: distribution \{"normal":\[0,1\.7e\+308\]\} gave Infinity/);
  });
});

describe('metrics and export: errors that name the argument', () => {
  it('toCSV refuses rows or columns that are not arrays', () => {
    expect(() => toCSV(null as unknown as object[])).toThrow('toCSV: rows must be an array, got null');
    expect(() => toCSV([{ a: 1 }], 'a' as unknown as string[])).toThrow('toCSV: columns must be an array, got a');
  });
  it('toCSV writes text a spreadsheet would run as a formula with a leading quote', () => {
    expect(toCSV([{ a: '=1+1', b: '+cmd', c: '@x', d: '-2', e: -2, f: 'ok' }])).toBe("a,b,c,d,e,f\n'=1+1,'+cmd,'@x,-2,-2,ok\n");
  });
  it('KpiRecorder refuses kpis that are not a list, and names a KPI whose value function throws', () => {
    const sim = quiet();
    expect(() => new KpiRecorder(sim, null as unknown as [], 1)).toThrow('KpiRecorder: kpis must be an array, got null');
    new KpiRecorder(sim, [{ name: 'boom', value: () => { throw new Error('boom'); } }], 1);
    expect(() => sim.run(2)).toThrow('KpiRecorder: KPI "boom" threw at t=1 s: boom');
  });
});

describe('ProximityMonitor names a list element that is not a crew or fleet', () => {
  it('crews[0] and fleets[0]', () => {
    const sim = quiet();
    expect(() => new ProximityMonitor(sim, { crews: [5 as never], fleets: [] })).toThrow('ProximityMonitor "safety": crews[0] must be a Crew, got 5');
    expect(() => new ProximityMonitor(sim, { crews: [], fleets: ['x' as never] })).toThrow('ProximityMonitor "safety": fleets[0] must be a Fleet, got x');
  });
});

describe('a track leading back into itself is a loop, not a merge', () => {
  const layoutWarnings = (sim: Simulation) => sim.warnings.filter((w) => /runs over the belt|starts so close beside|can touch loads on its exit/.test(w));
  const feed = (sim: Simulation, t: ReturnType<Simulation['track']>, size = { length: 0.6, width: 0.4, height: 0.3 }) =>
    new Source(sim, { id: `s-${t.id}`, output: t, interval: 1, limit: 20, make: () => size });

  it('a closed loop connected to itself warns nothing, for loads narrower or wider than the belt', () => {
    for (const size of [{ length: 0.6, width: 0.4, height: 0.3 }, { length: 0.6, width: 1.0, height: 0.3 }]) {
      const sim = quiet({ seed: 1 });
      // The loop bench/big.ts builds: two 95 m straights 4 m apart, joined by half circles.
      const loop = sim.track({ id: 'loop', path: Path.from(vec3(0, 0.8, 0)).straight(95).arc(2, 180).straight(95).arc(2, 180).build(), speed: 1, spacing: 0.02, policy: 'recirculate' });
      loop.connect(loop);
      feed(sim, loop, size);
      sim.run(60);
      expect(layoutWarnings(sim)).toEqual([]);
    }
  });

  it('a loop connected to itself at a sharp corner does not warn it starts beside itself', () => {
    const sim = quiet({ seed: 1 });
    const loop = sim.track({ id: 'tri', path: Path.from(vec3(0, 0.8, 0)).straight(10).arc(0.5, 120).straight(10).arc(0.5, 120).straight(10).build(), speed: 1, policy: 'recirculate' });
    loop.connect(loop);
    feed(sim, loop);
    sim.run(60);
    expect(layoutWarnings(sim)).toEqual([]);
  });

  it('a two-track ring warns nothing where the belts stay clear, and still warns where they cross', () => {
    const sim = quiet({ seed: 1 });
    const a = sim.track({ id: 'a', path: Path.from(vec3(0, 0.8, 0)).straight(20).arc(2, 180).build(), speed: 1, policy: 'recirculate' });
    const b = sim.track({ id: 'b', path: Path.from(vec3(20, 0.8, 4), 180).straight(20).arc(2, 180).build(), speed: 1, policy: 'recirculate' });
    a.connect(b);
    b.connect(a);
    feed(sim, a);
    sim.run(60);
    expect(layoutWarnings(sim)).toEqual([]);

    // The same ring, but "d" turns back down across the middle of "c" before it joins it.
    const sim2 = quiet({ seed: 1 });
    const c = sim2.track({ id: 'c', path: Path.from(vec3(0, 0.8, 0)).straight(10).arc(2, 180).build() });
    const d = sim2.track({ id: 'd', path: Path.from(vec3(10, 0.8, 4), 180).straight(3).arc(1, 90).straight(6).build() });
    c.connect(d);
    d.connect(c);
    expect(sim2.warnings.join('\n')).toMatch(/Track "d" runs over the belt of its exit "c" [\d.]+ m before it joins/);
  });
});
