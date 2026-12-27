import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { Path, Simulation, Sink, Source, Station, Timeline, pose, vec3, type Load, type Pose } from '../src/core/index.js';
import { buildScenario, runFingerprint } from '../src/scenario/index.js';
import { LoadLayer, defaultTheme, loadMotion, writeMatrix } from '../src/three/index.js';
import { chordHeading, easeFrom, smoothstep, wrapAngle } from '../src/three/motion-math.js';
import { Matrix4 } from 'three';

const DEG = 180 / Math.PI;
const gtp = JSON.parse(readFileSync(new URL('../examples/scenarios/goods-to-person.json', import.meta.url), 'utf8'));
const turn = (a: number, b: number) => Math.abs(wrapAngle(a - b)) * DEG;
const gap = (a: Pose, b: Pose) => Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);

describe('motion math (no three.js)', () => {
  it('smoothstep, wrapAngle and chordHeading', () => {
    expect([smoothstep(-1), smoothstep(0), smoothstep(0.5), smoothstep(1), smoothstep(2)]).toEqual([0, 0, 0.5, 1, 1]);
    expect(wrapAngle(Math.PI * 3)).toBeCloseTo(Math.PI);
    expect(wrapAngle(-Math.PI / 2 - Math.PI * 4)).toBeCloseTo(-Math.PI / 2);
    const p = chordHeading(vec3(0, 0, 0), vec3(1, 0, 1), pose());
    expect(p.yaw * DEG).toBeCloseTo(45);
    const same = chordHeading(vec3(1, 1, 1), vec3(1, 1, 1), { ...pose(), yaw: 0.3 });
    expect(same.yaw).toBe(0.3);
  });

  it('easeFrom starts at from, ends at to, and takes the short way round', () => {
    const from = { x: 1, y: 0, z: 0, yaw: Math.PI - 0.1, pitch: 0 };
    const start = { x: 0, y: 0, z: 0, yaw: -Math.PI + 0.1, pitch: 0 };
    const begin = easeFrom(from, start, { ...start }, 0, pose());
    expect(gap(begin, from)).toBe(0);
    expect(turn(begin.yaw, from.yaw)).toBeLessThan(1e-9);
    expect(easeFrom(from, start, { ...start, x: 2 }, 1, pose())).toEqual({ ...start, x: 2 });
    const mid = easeFrom(from, start, { ...start }, 0.5, pose());
    expect(turn(mid.yaw, Math.PI)).toBeLessThan(1e-9); // halfway across ±180°, not through 0
  });
});

/** A load's drawn poses on a track every `ds` metres, by setting its centre. */
function sweepTrack(path: Path, ds: number, motion: ReturnType<typeof loadMotion> | null): Pose[] {
  const sim = new Simulation();
  const t = sim.track({ id: 't', path });
  const load = sim.createLoad({ length: 0.6 });
  t.place(load, 0);
  const out: Pose[] = [];
  for (let s = 0; s <= path.length + 1e-9; s += ds) {
    load.s = s;
    const p = sim.poseOf(load)!;
    out.push({ ...(motion ? motion(load, p, sim) : p) });
  }
  return out;
}

describe('chordHeadings', () => {
  const corner = new Path([vec3(0, 0, 0), vec3(3, 0, 0), vec3(3, 0, 3)]);
  it('a load rounding a sharp 90° polyline corner turns continuously, under 2.5° per cm', () => {
    const on = sweepTrack(corner, 0.01, loadMotion({ chordHeadings: true }));
    let worst = 0;
    for (let i = 1; i < on.length; i++) worst = Math.max(worst, turn(on[i]!.yaw, on[i - 1]!.yaw));
    expect(worst).toBeLessThan(2.5);
    expect(on[0]!.yaw).toBe(0);
    expect(on.at(-1)!.yaw * DEG).toBeCloseTo(90);
    // Positions are the simulated ones: only the heading changes.
    const off = sweepTrack(corner, 0.01, null);
    for (let i = 0; i < on.length; i++) expect(gap(on[i]!, off[i]!)).toBe(0);
    // As simulated, the heading snaps 90° within one centimetre.
    let snap = 0;
    for (let i = 1; i < off.length; i++) snap = Math.max(snap, turn(off[i]!.yaw, off[i - 1]!.yaw));
    expect(snap).toBeCloseTo(90);
  });

  it('turns onto the next belt across a join, with no jump at the handoff', () => {
    const sim = new Simulation();
    const sink = new Sink(sim, { id: 'sink' });
    const b = sim.track({ id: 'b', path: Path.line(vec3(3, 0, 0), vec3(3, 0, 3)) }).connect(sink);
    const a = sim.track({ id: 'a', path: Path.line(vec3(0, 0, 0), vec3(3, 0, 0)) }).connect(b);
    const m = loadMotion({ chordHeadings: true });
    a.accept(sim.createLoad({ length: 0.6 }));
    const yaws: number[] = [];
    for (let i = 0; i < 500 && sim.loadCount; i++) {
      sim.step();
      sim.forEachLoad((l, p) => yaws.push(m(l, p, sim).yaw));
    }
    let worst = 0;
    for (let i = 1; i < yaws.length; i++) worst = Math.max(worst, turn(yaws[i]!, yaws[i - 1]!));
    expect(yaws.at(-1)! * DEG).toBeCloseTo(90);
    expect(worst).toBeLessThan(2.5 * 1.6); // 1.6 cm a step at the default 0.8 m/s
  });
});

/** Every step's drawn pose of the one load in `sim` until it leaves (or `steps`). */
function trace(sim: Simulation, m: ReturnType<typeof loadMotion> | null, steps = 3000): Pose[] {
  const out: Pose[] = [];
  for (let i = 0; i < steps && sim.loadCount; i++) {
    sim.step();
    sim.forEachLoad((l, p) => out.push({ ...(m ? m(l, p, sim) : p) }));
  }
  return out;
}
const worstStep = (ps: Pose[]) => {
  let d = 0;
  let a = 0;
  for (let i = 1; i < ps.length; i++) {
    d = Math.max(d, gap(ps[i]!, ps[i - 1]!));
    a = Math.max(a, turn(ps[i]!.yaw, ps[i - 1]!.yaw));
  }
  return { d, a };
};

describe('easedJoins', () => {
  /** A transfer: belt b starts 0.3 m to the side of where a ends, at right angles. */
  const transfer = () => {
    const sim = new Simulation();
    const sink = new Sink(sim, { id: 'sink' });
    const b = sim.track({ id: 'b', path: Path.line(vec3(3, 0, 0.3), vec3(3, 0, 3)) }).connect(sink);
    const a = sim.track({ id: 'a', path: Path.line(vec3(0, 0, 0), vec3(3, 0, 0)) }).connect(b);
    a.accept(sim.createLoad({ length: 0.6 }));
    return sim;
  };
  it('position and heading carry on across a gap between belts instead of jumping', () => {
    const off = worstStep(trace(transfer(), null));
    expect(off.d).toBeGreaterThan(0.25);
    expect(off.a).toBeCloseTo(90);
    const on = worstStep(trace(transfer(), loadMotion({ easedJoins: true, chordHeadings: true })));
    expect(on.d).toBeLessThan(0.03);
    expect(on.a).toBeLessThan(4);
  });
  it('easeDistance stretches the ease; past it the pose is the simulated one', () => {
    const sim = transfer();
    const m = loadMotion({ easedJoins: true, easeDistance: 1.2 });
    let checked = 0;
    for (let i = 0; i < 3000 && sim.loadCount; i++) {
      sim.step();
      sim.forEachLoad((l, p) => {
        const raw = { ...p };
        const drawn = m(l, p, sim);
        if (l.holder?.id === 'b' && l.s >= 1.2) (expect(drawn).toEqual(raw), checked++);
        if (l.holder?.id === 'b' && l.s > 0 && l.s < 1.2) expect(gap(drawn, raw)).toBeGreaterThan(0);
      });
    }
    expect(checked).toBeGreaterThan(10);
  });
});

describe('stationEntry', () => {
  const line = () => {
    const sim = new Simulation();
    const sink = new Sink(sim, { id: 'sink' });
    const out = sim.track({ id: 'out', path: Path.line(vec3(5, 0, 1), vec3(8, 0, 1)) }).connect(sink);
    const st = new Station(sim, { id: 'st', position: vec3(4, 0, 0.5), processTime: 2, output: out });
    sim.track({ id: 'in', path: Path.line(vec3(0, 0, 0), vec3(3.4, 0, 0)) }).connect(st).accept(sim.createLoad({ length: 0.6 }));
    return sim;
  };
  it('a load eases into its station slot and out onto the next belt', () => {
    const off = worstStep(trace(line(), null));
    expect(off.d).toBeGreaterThan(0.5);
    const on = worstStep(trace(line(), loadMotion({ stationEntry: true })));
    // Belt travel (1.6 cm a step) plus the ease, which peaks at 1.5× that: never a jump.
    expect(on.d).toBeLessThan(0.05);
  });
  it('easing never changes when the load is at the station', () => {
    const sim = line();
    const m = loadMotion({ stationEntry: true });
    let entered = NaN;
    let left = NaN;
    for (let i = 0; i < 3000 && sim.loadCount; i++) {
      sim.step();
      sim.forEachLoad((l) => {
        if (l.holder?.id === 'st' && Number.isNaN(entered)) entered = sim.time;
        if (l.holder?.id === 'out' && Number.isNaN(left)) left = sim.time;
      });
    }
    const plain = line();
    for (let i = 0; i < 3000 && plain.loadCount; i++) {
      plain.step();
      plain.forEachLoad((l, p) => void m(l, p, plain));
    }
    expect(left - entered).toBeCloseTo(2, 1);
    expect(plain.time).toBe(sim.time);
  });
});

describe('stationEntry from a slot other than the first (round 17)', () => {
  /** Four loads in a 4-column station 1.5 m apart, handed on one by one: each eases out from its own slot. */
  const grid = () => {
    const sim = new Simulation();
    const sink = new Sink(sim, { id: 'sink' });
    const out = sim.track({ id: 'out', path: Path.line(vec3(5, 0, 2), vec3(15, 0, 2)) }).connect(sink);
    const st = new Station(sim, { id: 'st', position: vec3(4, 0, 0), processTime: (l: Load) => 6 + l.id, capacity: 4, columns: 4, slotPitch: 1.5, output: out });
    const t = sim.track({ id: 'in', path: Path.line(vec3(0, 0, 0), vec3(2, 0, 0)) }).connect(st);
    new Source(sim, { id: 'src', output: t, interval: 1, limit: 4, make: () => ({ length: 0.6 }) });
    return sim;
  };
  it('a load leaving slot 3 eases out from slot 3, not from slot 0', () => {
    const sim = grid();
    const m = loadMotion({ stationEntry: true });
    const last = new Map<number, Pose>();
    let worst = 0;
    const slots = new Set<number>();
    for (let i = 0; i < 4000 && (sim.loadCount || !last.size); i++) {
      sim.step();
      sim.forEachLoad((l, p) => {
        if (l.holder?.id === 'st') slots.add(Math.round(p.x * 10));
        const d = { ...m(l, p, sim) };
        const prev = last.get(l.id);
        if (prev) worst = Math.max(worst, gap(prev, d));
        last.set(l.id, d);
      });
    }
    expect(slots.size).toBe(4); // all four slots were used
    expect(worst).toBeLessThan(0.1);
  });
});

describe('a custom LoadMotion (round 17)', () => {
  it('LoadLayer draws the pose it returns, as the ring and camera do, even when it is a new object', () => {
    const sim = new Simulation();
    sim.track({ id: 'a', path: Path.line(vec3(0, 0, 0), vec3(5, 0, 0)) }).accept(sim.createLoad({ length: 0.6 }));
    sim.step();
    const layer = new LoadLayer(defaultTheme, 16, null);
    layer.motion = (_l, p) => ({ ...p, y: p.y + 7 });
    const ys = matrices(sim, layer);
    expect(ys[13]).toBeCloseTo(7, 6);
  });
});

/** Every load's instance matrix, as a LoadLayer draws them. */
function matrices(sim: Simulation, layer: LoadLayer): number[] {
  layer.sync(sim);
  return Array.from(layer.mesh.instanceMatrix.array.slice(0, layer.count * 16));
}

describe('off by default, visual only, deterministic', () => {
  const build = (sim: Simulation) => buildScenario(sim, gtp);
  const run = (t: number, onStep?: (sim: Simulation) => void) => {
    const sim = new Simulation({ seed: gtp.seed, dt: gtp.dt });
    const built = build(sim);
    while (sim.time < t - 1e-9) {
      sim.step();
      onStep?.(sim);
    }
    return { sim, built };
  };
  const all = loadMotion({ chordHeadings: true, easedJoins: true, stationEntry: true });

  it('with no motion (or every option off) loads are drawn exactly at their simulated poses', () => {
    const { sim } = run(120);
    expect(sim.loadCount).toBeGreaterThan(5);
    const plain = new LoadLayer(defaultTheme, 4096);
    const none = new LoadLayer(defaultTheme, 4096);
    none.motion = loadMotion({});
    const want: number[] = [];
    const m = new Matrix4();
    sim.forEachLoad((l: Load, p) => want.push(...Float32Array.from(writeMatrix(l, p, m).elements)));
    expect(matrices(sim, plain)).toEqual(want);
    expect(matrices(sim, none)).toEqual(want);
    const on = new LoadLayer(defaultTheme, 4096);
    on.motion = all;
    expect(matrices(sim, on)).not.toEqual(want);
  });

  it('drawing with every option on leaves KPIs, events and the run fingerprint unchanged', () => {
    const a = run(300);
    const drawn = new LoadLayer(defaultTheme, 4096);
    drawn.motion = all;
    let n = 0;
    const b = run(300, (sim) => {
      if (n++ % 10) return;
      drawn.sync(sim);
      for (const l of sim.loads) {
        const p = sim.poseOf(l);
        if (p) all(l, p, sim);
      }
    });
    const kpis = (r: typeof a) => Object.fromEntries(r.built.kpis.map((k) => [k.name, k.value(r.sim)]));
    expect(kpis(b)).toEqual(kpis(a));
    expect(runFingerprint(b.sim, kpis(b))).toBe(runFingerprint(a.sim, kpis(a)));
    expect([...b.sim.loads].map((l) => l.history)).toEqual([...a.sim.loads].map((l) => l.history));
    expect(b.sim.metrics.snapshot()).toEqual(a.sim.metrics.snapshot());
  }, 60_000);

  it('seeking to the same time twice draws the same poses', () => {
    const tl = new Timeline((sim) => void build(sim), { seed: gtp.seed, dt: gtp.dt });
    const layer = new LoadLayer(defaultTheme, 4096);
    layer.motion = all;
    const first = matrices(tl.seek(150), layer);
    tl.seek(240);
    const again = matrices(tl.seek(150), layer);
    expect(first.length).toBeGreaterThan(0);
    expect(again).toEqual(first);
    expect(matrices(run(150).sim, layer)).toEqual(first);
  });
});
