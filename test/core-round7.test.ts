// Core engine: bugs and gaps found by the seventh independent review (regrade 7).
// Every test here failed before its fix.
import { describe, expect, it } from 'vitest';
import { Path, Rng, Simulation, Sink, Source, Station, loadOverlaps, vec3 } from '../src/core/index.js';
import { pacer } from './helpers/yielding.js';

/** Samples (every `every` s for `seconds`) in which two loads on tracks overlap (stations hold loads at their own poses). */
const trackOverlaps = async (sim: Simulation, seconds: number, every = 0.1) => {
  const pace = pacer();
  const onTrack = (id: string) => 'path' in ((sim.getLoad(+id)?.holder ?? {}) as object);
  let n = 0;
  for (let t = every; t <= seconds + 1e-9; t += every) {
    sim.advanceTo(t);
    if (loadOverlaps(sim).some(([a, b]) => onTrack(a) && onTrack(b))) n++;
    await pace();
  }
  return n;
};

describe('diverts whose exits bend at once', () => {
  // A straight 5 m belt diverting into two arcs, each 2 m straight on into a 4 s station. A load turning onto
  // one exit swings its back corner over the end of the belt, into the next load bound for the other exit.
  const layout = (o: { ang: [number, number]; r: [number, number]; speed: [number, number]; main: number; size: { length: number; width: number } }) => {
    const sim = new Simulation({ seed: 1 });
    const warnings: string[] = [];
    sim.on('warning', (w) => warnings.push(w.message));
    const k = new Sink(sim, { id: 'k' });
    const main = sim.track({ id: 'main', speed: o.main, path: Path.line(vec3(0, 0.8, 0), vec3(5, 0.8, 0)) });
    const exits = [0, 1].map((j) => {
      const p = Path.from(vec3(5, 0.8, 0), 0).arc(o.r[j]!, o.ang[j]!).straight(2).build();
      const t = sim.track({ id: `d${j}`, path: p, speed: o.speed[j] });
      t.connect(new Station(sim, { id: `st${j}`, position: vec3(p.end.x, 0.8, p.end.z), processTime: 4, output: k }));
      return t;
    });
    main.connect(...exits);
    let n = 0;
    new Source(sim, { id: 'src', output: main, interval: 1, make: () => ({ ...o.size, dest: `st${1 - (n++ % 2)}` }) });
    return { sim, warnings };
  };

  it('wide loads, exits at different speeds: no overlap, and the loads keep moving', async () => {
    // Before the fix: overlapping in 29% of samples, more than 24 cm deep.
    const { sim, warnings } = layout({ ang: [-27, 17], r: [0.6, 0.8], speed: [1.165, 0.385], main: 0.544, size: { length: 0.36, width: 0.72 } });
    expect(await trackOverlaps(sim, 120, 0.02)).toBe(0);
    expect(sim.metrics.count('k.consumed')).toBeGreaterThan(40);
    expect(warnings).toEqual([]);
  }, 60_000);

  // The review's random layouts: a 5 m belt diverting into two or three arcs (30° to 70° apart, radius 0.6 to 2 m)
  // that run on 2 m into slow stations, every belt at its own speed, loads mixed (mode 1) or wider than long (mode 2).
  const fuzz = (i: number) => {
    const r = new Rng(1000 + i);
    const mode = i % 3;
    const sim = new Simulation({ seed: i });
    sim.on('warning', () => {});
    const sink = new Sink(sim, { id: 'k' });
    const spd = () => r.range(0.3, 1.5);
    const main = sim.track({ id: 'main', speed: spd(), path: Path.line(vec3(0, 0.8, 0), vec3(5, 0.8, 0)) });
    const n = 2 + (i % 2);
    const dests: string[] = [];
    for (let j = 0; j < n; j++) {
      const ang = (j - (n - 1) / 2) * r.range(30, 70);
      const p = Path.from(vec3(5, 0.8, 0), 0).arc(r.range(0.6, 2), ang || 0.0001).straight(2).build();
      const t = sim.track({ id: `d${j}`, speed: spd(), path: p });
      t.connect(new Station(sim, { id: `st${j}`, position: vec3(p.end.x, 0.8, p.end.z), processTime: r.range(2, 6), output: sink }));
      main.connect(t);
      dests.push(`st${j}`);
    }
    const gap = r.range(0.5, 2.5);
    new Source(sim, {
      id: 'src',
      output: main,
      interval: (_s, rng) => rng.exp(gap),
      make: (_s, _m, rng) => ({
        ...(mode === 1
          ? { length: rng.range(0.25, 0.9), width: rng.range(0.2, 0.8), height: rng.range(0.1, 0.6) }
          : mode === 2
            ? { length: rng.range(0.2, 0.4), width: rng.range(0.5, 0.9), height: 0.3 }
            : {}),
        dest: rng.pick(dests),
      }),
    });
    return sim;
  };
  // Layouts the fix was tuned on (0-209), then ones it wasn't (210-419). All but 6 and 21 (default loads, kept as a
  // guard against new lock-ups) overlapped before the fix; 116, 206, 236, 296 and 376 also all but locked up.
  for (const [i, least] of [[1, 150], [6, 120], [11, 200], [21, 120], [26, 200], [61, 150], [86, 150], [116, 150], [161, 200], [206, 120], [236, 150], [241, 140], [296, 170], [376, 110], [386, 150]] as const)
    it(`random layout ${i}: no overlap over 600 s, and no lock-up`, async () => {
      const sim = fuzz(i);
      expect(await trackOverlaps(sim, 600)).toBe(0);
      expect(sim.metrics.count('k.consumed')).toBeGreaterThan(least);
    }, 60_000);
});

describe('Track.place', () => {
  const setup = () => {
    const sim = new Simulation({ seed: 1 });
    const a = sim.track({ id: 'a', path: Path.line(vec3(0, 0, 0), vec3(5, 0, 0)) });
    const b = sim.track({ id: 'b', path: Path.line(vec3(0, 0, 2), vec3(5, 0, 2)) });
    return { sim, a, b, l: sim.createLoad({}) };
  };

  it('moves a load from the track holding it to another', () => {
    const { a, b, l } = setup();
    a.place(l, 2);
    b.place(l, 2);
    expect([l.holder, a.loads.length, b.loads.length]).toEqual([b, 0, 1]);
  });

  it('moves a load along the track holding it, without counting it as in its own way', () => {
    const { a, l } = setup();
    a.place(l, 2);
    a.place(l, 2.2);
    expect(a.loads).toEqual([l]);
    expect(l.s).toBe(2.2);
  });

  it('refuses a load something other than a track holds', () => {
    const { sim, a, l } = setup();
    const st = new Station(sim, { id: 'st', position: vec3(6, 0, 0), processTime: 100 });
    a.connect(st);
    a.place(l, 5);
    sim.run(1);
    expect(l.holder).toBe(st);
    expect(() => a.place(l, 1)).toThrow(/held by "st"/);
    expect(a.loads).toEqual([]);
  });
});

describe('nits', () => {
  it('Rng.int over a range wider than 2^32 can give every value', () => {
    const r = new Rng(1);
    const low = new Set<number>();
    for (let i = 0; i < 1000; i++) low.add(r.int(0, 2 ** 40) % 256);
    // Before: 1 (only every 256th value could come out).
    expect(low.size).toBeGreaterThan(200);
    for (let i = 0; i < 1000; i++) {
      const v = r.int(-(2 ** 50), 2 ** 50);
      expect(Number.isSafeInteger(v) && Math.abs(v) <= 2 ** 50).toBe(true);
    }
  });

  it('Rng.int draws as before for ranges up to 2^32', () => {
    const a = new Rng(7);
    const b = new Rng(7);
    for (let i = 0; i < 100; i++) expect(a.int(0, 2 ** 32 - 1)).toBe(Math.floor(b.next() * 2 ** 32));
  });

  it('new Path([null, null]) says what is wrong', () => {
    expect(() => new Path([null, null] as never)).toThrow(/Path point 0 must have finite x, y, z/);
    expect(() => new Path(null as never)).toThrow(/at least two points/);
  });
});
