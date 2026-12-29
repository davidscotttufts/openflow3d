// openflow3d/cinema without a renderer: camera paths, vehicles, forklift runs, the sky, quality
// presets and cinema scripts are pure functions of time (same t, same state, whichever way it
// was reached), stay within their limits, and report bad input with a path to the field.
import { describe, expect, it } from 'vitest';
import {
  BOX_TRUCK,
  CINEMA_FIELDS,
  CameraPath,
  QUALITY_NAMES,
  QUALITY_PRESETS,
  RoadGraph,
  type Shot,
  TRACTOR_TRAILER,
  cinemaJsonSchema,
  forkRun,
  pickQuality,
  planDeparture,
  planDocking,
  qualityPixelRatio,
  recordTargets,
  scriptShots,
  shotIssues,
  shotTargets,
  skyAt,
  sunPosition,
  tour,
  validateCinema,
  vehiclePoseAt,
  weatherAt,
} from '../src/cinema/index.js';
import { validateScenario } from '../src/core/index.js';
import { filmCentreScript, filmCentreSpec } from '../examples/cinema/film.js';

// Through a variable: the project has no Node type declarations.
const { readFileSync } = await ((m: string) => import(m) as Promise<any>)('node:fs');
const read = (f: string) => JSON.parse(readFileSync(new URL(`../${f}`, import.meta.url), 'utf8'));
/** Times out of order, with repeats. */
const JUMPS = [40, 3, 77.7, 12.25, 99, 0, 55, 12.25, 3];
const gap = (a: { x: number; y?: number; z: number }, b: { x: number; y?: number; z: number }) => Math.hypot(a.x - b.x, (a.y ?? 0) - (b.y ?? 0), a.z - b.z);

const SHOTS: Shot[] = [
  { kind: 'orbit', start: 0, end: 20, around: [0, 0, 0], radius: 20, height: 8, from: 0, to: 90 },
  { kind: 'keys', start: 20, end: 40, keys: [{ at: 0, position: [10, 5, 0], target: [0, 0, 0] }, { at: 8, position: [5, 5, 5], target: [0, 1, 0] }, { at: 20, position: [0, 3, 12], target: [2, 1, 0] }], transition: { blend: 4, arc: 2 } },
  { kind: 'dolly', start: 40, end: 60, from: [0, 3, 12], to: [10, 3, 12], target: [5, 1, 0], transition: { blend: 3 } },
  { kind: 'crane', start: 60, end: 80, target: [5, 1, 0], distance: 12, azimuth: 45, fromHeight: 2, toHeight: 14, transition: { blend: 3 } },
  { kind: 'follow', start: 80, end: 100, target: 'cart', back: 8, up: 4, smooth: 2, transition: { blend: 3 } },
];
/** A target going round a circle at 2 m/s. */
const cart = (name: string, t: number) => (name === 'cart' ? { x: 10 * Math.cos(t / 5), y: 0, z: 10 * Math.sin(t / 5), yaw: t / 5 + Math.PI / 2 } : null);

describe('CameraPath', () => {
  const make = () => {
    const p = new CameraPath(SHOTS);
    p.setResolver(cart);
    return p;
  };

  it('gives the same pose at the same t, seeking either way', () => {
    const a = make();
    const b = make();
    const forward = new Map<number, unknown>();
    for (let t = 0; t <= 100; t += 0.25) forward.set(t, a.at(t));
    for (let t = 100; t >= 0; t -= 0.25) expect(b.at(t)).toEqual(forward.get(t));
    for (const t of JUMPS) expect(a.at(t)).toEqual(b.at(t));
  });

  it('moves continuously through blends (no jumps between frames)', () => {
    const p = make();
    let last = p.at(0);
    for (let t = 1 / 30; t < 100; t += 1 / 30) {
      const now = p.at(t);
      expect(gap(last.position, now.position), `position at ${t.toFixed(2)}`).toBeLessThan(0.6);
      expect(gap(last.target, now.target), `target at ${t.toFixed(2)}`).toBeLessThan(0.6);
      last = now;
    }
  });

  it('moves on smoothly when a shot begins before the blend into the one before it is over', () => {
    const orbit = (start: number, end: number, from: number, blend?: number): Shot => ({ kind: 'orbit', start, end, around: [0, 0, 0], radius: 10, height: 5, from, to: from + 10, ...(blend ? { transition: { blend } } : {}) });
    const jump = (shots: Shot[]) => {
      const p = new CameraPath(shots);
      let most = 0;
      for (let t = 0; t < 30; t += 0.01) most = Math.max(most, gap(p.at(t).position, p.at(t + 0.01).position), gap(p.at(t).target, p.at(t + 0.01).target));
      return most;
    };
    const apart = jump([orbit(0, 10, 0), orbit(10, 20, 90, 3), orbit(20, 30, 180, 3)]);
    expect(apart).toBeLessThan(0.1);
    // A shot of 1 s with a blend of 3 s, and two shots that overlap.
    expect(jump([orbit(0, 10, 0), orbit(10, 11, 90, 3), orbit(11, 30, 180, 3)])).toBeLessThan(2 * apart);
    expect(jump([orbit(0, 10, 0), orbit(10, 20, 90, 3), orbit(11, 30, 180, 3)])).toBeLessThan(2 * apart);
    // Three on top of each other, with a field of view.
    const p = new CameraPath([orbit(0, 10, 0), orbit(10, 11, 90, 3), orbit(11, 12, 180, 3), orbit(12, 30, 270, 3)].map((s, i) => ({ ...s, fov: 30 + 10 * i })));
    for (let t = 9; t < 16; t += 0.01) expect(Math.abs(p.at(t).fov! - p.at(t + 0.01).fov!)).toBeLessThan(0.2);
  });

  it('cuts exactly where a shot cuts, and passes through its keys', () => {
    const p = new CameraPath([
      { kind: 'hold', start: 0, end: 5, position: [0, 2, 0], target: [1, 0, 0] },
      { kind: 'keys', start: 5, end: 15, ease: 'linear', keys: [{ at: 0, position: [50, 2, 0], target: [0, 0, 0] }, { at: 3, position: [50, 9, 4], target: [0, 0, 0] }, { at: 10, position: [40, 2, 9], target: [0, 0, 0] }] },
    ]);
    expect(p.cuts()).toEqual([5]);
    expect(p.at(4.999).position).toEqual({ x: 0, y: 2, z: 0 });
    expect(p.at(5).position).toMatchObject({ x: 50, y: 2, z: 0 });
    expect(gap(p.at(8).position, { x: 50, y: 9, z: 4 })).toBeLessThan(1e-6);
    expect(gap(p.at(15).position, { x: 40, y: 2, z: 9 })).toBeLessThan(1e-6);
    // After the last shot it holds.
    expect(p.at(500)).toEqual(p.at(15));
  });

  it('with reduced motion, each shot is a still and shots cut', () => {
    const p = make();
    expect(p.at(1, { reduced: true })).toEqual(p.at(19, { reduced: true }));
    expect(p.at(20.1, { reduced: true }).position).toEqual(p.at(39, { reduced: true }).position);
    expect(p.at(85, { reduced: true })).toEqual(p.at(99, { reduced: true }));
  });

  it('a follow shot lags a moving target smoothly and needs no frame history', () => {
    const p = make();
    const one = p.at(95);
    const fresh = make().at(95);
    expect(one).toEqual(fresh);
    expect(gap(one.target, cart('cart', 95)!)).toBeLessThan(8);
  });

  it('a follow shot averages the last `smooth` seconds: a third of them behind at a steady speed', () => {
    const at = (smooth: number) => new CameraPath([{ kind: 'follow', start: 0, end: 100, target: 'x', back: 10, up: 5, ahead: 0, smooth }], { resolve: (_, t) => ({ x: 2 * t, y: 0, z: 0, yaw: 0 }) }).at(50);
    expect(at(0).position.x).toBeCloseTo(90, 6);
    expect(at(3).position.x).toBeGreaterThan(90 - 2.1);
    expect(at(3).position.x).toBeLessThan(90 - 1.9);
  });

  it('a tour visits each point in order, as plain shots', () => {
    const shots = tour([{ at: [0, 1, 0], title: 'A' }, { at: [30, 1, 0], title: 'B' }, { at: [30, 1, 40], title: 'C' }], { start: 10 });
    expect(shotIssues(shots, 'shots')).toEqual([]);
    const p = new CameraPath(shots);
    expect(p.start).toBe(10);
    const titles = shots.map((s) => s.title).filter(Boolean);
    expect(titles).toEqual(['A', 'B', 'C']);
    for (const s of shots) if (s.title === 'B') expect(gap(p.at(s.end - 0.01).target, { x: 30, y: 1, z: 0 })).toBeLessThan(0.6); // an orbit looks half a metre over its point
  });

  it('a blend with an arc lifts the camera by `arc` at its middle, and not at its ends', () => {
    const p = new CameraPath([
      { kind: 'hold', start: 0, end: 10, position: [0, 2, 0], target: [0, 0, 0] },
      { kind: 'hold', start: 10, end: 20, position: [10, 2, 0], target: [0, 0, 0], transition: { blend: 4, ease: 'linear', arc: 3 } },
    ]);
    expect(p.at(10).position).toEqual({ x: 0, y: 2, z: 0 });
    const mid = p.at(12).position;
    expect(mid.x).toBeCloseTo(5, 9);
    expect(mid.y).toBeCloseTo(5, 9); // 2 m, plus the 3 m arc
    expect(p.at(11).position.y).toBeCloseTo(2 + 3 * Math.SQRT1_2, 9);
    expect(p.at(14).position).toEqual({ x: 10, y: 2, z: 0 });
  });

  it('during a blend the caption changes halfway, with the picture', () => {
    const p = new CameraPath([
      { kind: 'hold', start: 0, end: 10, position: [0, 2, 0], target: [0, 0, 0], title: 'A', caption: 'first' },
      { kind: 'hold', start: 10, end: 20, position: [10, 2, 0], target: [0, 0, 0], title: 'B', transition: { blend: 4 } },
      { kind: 'hold', start: 20, end: 30, position: [10, 2, 9], target: [0, 0, 0], caption: 'cut in' },
    ]);
    expect(p.captionAt(9.9)).toEqual({ title: 'A', caption: 'first' });
    expect(p.captionAt(10)).toEqual({ title: 'A', caption: 'first' });
    expect(p.captionAt(11.99)).toEqual({ title: 'A', caption: 'first' });
    expect(p.captionAt(12)).toEqual({ title: 'B' });
    expect(p.captionAt(13.5)).toEqual({ title: 'B' });
    // A cut changes the words at once.
    expect(p.captionAt(20)).toEqual({ caption: 'cut in' });
  });

  it('reports bad shots with their paths', () => {
    const at = (s: unknown) => shotIssues([s], 'shots').map((i) => i.path);
    expect(at({ kind: 'orbit', start: 0, end: 5, around: [0, 0], radius: 5, height: 2, from: 0, to: 90 })).toEqual(['shots[0].around']);
    expect(at({ kind: 'zoom', start: 0, end: 5 })).toEqual(['shots[0].kind']);
    expect(at({ kind: 'hold', start: 5, end: 1, position: [0, 0, 0], target: [1, 0, 0] })).toEqual(['shots[0].end']);
    expect(at({ kind: 'hold', start: 0, end: 1, position: [0, 0, 0], target: [1, 0, 0], easing: 'linear' })[0]).toBe('shots[0].easing');
    expect(() => new CameraPath([{ kind: 'nope' } as never])).toThrow(/kind/);
    expect(() => new CameraPath(SHOTS).at(Number.NaN)).toThrow(/finite/);
  });
});

describe('vehicles', () => {
  const dock = { x: 0, z: 0, h: Math.PI };
  for (const [name, geom] of [['tractor and trailer', TRACTOR_TRAILER], ['box truck', BOX_TRUCK]] as const) {
    it(`${name}: docks exactly, within its steering and articulation limits`, () => {
      const tr = planDocking({ geom, dock, duration: 60, straight: 30 });
      const end = vehiclePoseAt(tr, 60);
      expect(Math.hypot(end.x, end.z)).toBeLessThan(0.05);
      expect(Math.abs(Math.sin((end.h - dock.h) / 2))).toBeLessThan(0.01);
      expect(Math.abs(end.phi)).toBeLessThan(0.05);
      let last = vehiclePoseAt(tr, 0);
      let reversed = false;
      for (let t = 0.05; t <= 60; t += 0.05) {
        const p = vehiclePoseAt(tr, t);
        expect(Math.abs(p.steer)).toBeLessThanOrEqual(geom.deltaMax + 1e-9);
        expect(Math.abs(p.phi)).toBeLessThan((50 * Math.PI) / 180);
        // No teleporting: at most 10 m/s, and distance never runs backwards.
        expect(gap(last, p)).toBeLessThan(0.5);
        expect(p.s).toBeGreaterThanOrEqual(last.s - 1e-9);
        reversed ||= p.gear < 0;
        last = p;
      }
      expect(reversed).toBe(true);
      // In the last metres (the dock well) it is in line with the door.
      for (let t = 50; t <= 60; t += 0.5) {
        const p = vehiclePoseAt(tr, t);
        if (Math.abs(p.x) < 12) expect(Math.abs(p.z)).toBeLessThan(0.6);
      }
    });
  }

  it('reads the same pose at the same time in any order, and a plan is the same every time', () => {
    const a = planDocking({ dock, duration: 60 });
    const b = planDocking({ dock, duration: 60 });
    for (const t of JUMPS) expect(vehiclePoseAt(a, t)).toEqual(vehiclePoseAt(b, t));
    expect(Array.from(a.x)).toEqual(Array.from(b.x));
  });

  it('a departure starts docked and reaches its exit', () => {
    const tr = planDeparture({ dock, exit: { x: -70, z: -90, h: Math.PI / 2 }, duration: 40, straight: 30 });
    expect(gap(vehiclePoseAt(tr, 0), { x: 0, z: 0 })).toBeLessThan(0.05);
    expect(gap(vehiclePoseAt(tr, 40), { x: -70, z: -90 })).toBeLessThan(3);
  });

  it('routes over a road graph by the shortest way', () => {
    const g = new RoadGraph();
    g.node('a', { x: 0, z: 0 });
    g.node('b', { x: 10, z: 0 });
    g.node('c', { x: 0, z: 40 });
    g.node('d', { x: 10, z: 5 });
    g.road('a', 'b');
    g.road('a', 'c');
    g.road('c', 'd');
    g.road('b', 'd');
    expect(g.route('a', 'd')).toEqual(['a', 'b', 'd']);
  });

  it('rejects bad input by name', () => {
    expect(() => planDocking({ dock: { x: Number.NaN, z: 0, h: 0 }, duration: 10 })).toThrow(RangeError);
    expect(() => planDocking({ dock, duration: 0 })).toThrow(/duration/);
  });
});

describe('forkRun', () => {
  const input = { start: { x: 6, z: 2, h: Math.PI }, pick: { x: 4, z: -3, h: 0 }, dock: { x: -0.5, z: 0 }, slot: { x: -8, z: 0.6, h: 0 }, duration: 60 };
  it('picks up, carries and sets the pallet in its slot, the same however it is read', () => {
    const run = forkRun(input);
    const again = forkRun(input);
    for (const s of JUMPS) expect(run(s)).toEqual(again(s));
    let last = run(0);
    let carrying = false;
    let setAt: { x: number; z: number } | null = null;
    for (let s = 0.02; s <= run.duration; s += 0.02) {
      const p = run(s);
      expect(gap(last, p)).toBeLessThan(0.2);
      expect(p.lift).toBeGreaterThanOrEqual(0);
      if (p.carried && !carrying) expect(gap(p, input.pick)).toBeLessThan(0.05);
      if (!p.carried && carrying) setAt = last;
      carrying = p.carried;
      last = p;
    }
    expect(setAt ?? last).toBeTruthy();
    expect(run.leave).toBeGreaterThan(0);
    expect(run.duration).toBeLessThanOrEqual(60);
  });
  it('hurries a run that has too little time', () => {
    expect(forkRun({ ...input, duration: 12 }).duration).toBeCloseTo(12, 6);
    expect(() => forkRun({ ...input, duration: 0 })).toThrow(/duration/);
  });
});

describe('sky and weather', () => {
  it('puts the sun where the hour says: up at noon, down at midnight, east in the morning', () => {
    const noon = sunPosition(12, 48, 172);
    const night = sunPosition(0, 48, 172);
    expect(noon.direction.y).toBeGreaterThan(0.8);
    expect(night.direction.y).toBeLessThan(0);
    // North is −Z by default, so east is +X.
    expect(sunPosition(7, 48, 80).direction.x).toBeGreaterThan(0.5);
    expect(sunPosition(17, 48, 80).direction.x).toBeLessThan(-0.5);
  });
  it('is a pure function of t and the seed, within its range', () => {
    const spec = { hour: [[0, 5], [100, 21]] as [number, number][], seed: 4, weather: { cloud: 0.5, rain: [[0, 0], [100, 1]] as [number, number][], lightning: true } };
    for (const t of JUMPS) expect(skyAt(spec, t)).toEqual(skyAt({ ...spec }, t));
    let differs = false;
    for (let t = 0; t <= 100; t += 0.5) {
      const w = weatherAt(spec.weather, t, 4);
      for (const v of [w.cloud, w.rain, w.fog]) expect(v >= 0 && v <= 1).toBe(true);
      if (JSON.stringify(w) !== JSON.stringify(weatherAt(spec.weather, t, 5))) differs = true;
    }
    expect(differs).toBe(true);
  });
});

describe('quality presets', () => {
  it('go from draft to final, up to 8K shadows and supersampling', () => {
    expect(QUALITY_PRESETS.draft.shadowMapSize).toBe(1024);
    expect(QUALITY_PRESETS.final.shadowMapSize).toBe(8192);
    expect(QUALITY_PRESETS.phone.shadows).toBe(false);
    expect(qualityPixelRatio('final', 1)).toBe(2);
    expect(qualityPixelRatio('final', 3)).toBe(4);
    expect(qualityPixelRatio('phone', 3)).toBe(1);
    expect(() => qualityPixelRatio('ultra' as never)).toThrow(/draft, standard, final, phone/);
  });
  it('?quality= picks one', () => {
    for (const n of QUALITY_NAMES) expect(pickQuality(`?quality=${n}`)).toBe(n);
    expect(pickQuality('?quality=nope')).toBe('standard');
  });
});

describe('recordTargets', () => {
  it('records the run `build` gives: with an operations file, loads its booked trucks bring', async () => {
    const { readFileSync } = await import('node:fs');
    const read = (f: string) => JSON.parse(readFileSync(new URL(`../examples/operations/${f}`, import.meta.url), 'utf8'));
    const { buildOperations, runOperations } = await import('../src/operations/index.js');
    const sc = read('forklift-dock.json');
    const ops = read('forklift-dock-operations.json');
    const { sim } = runOperations(sc, ops, { duration: 2400 });
    let id = -1;
    let p = { x: 0, y: 0, z: 0, yaw: 0 };
    sim.forEachLoad((l, at) => void (id < 0 && ((id = l.id), (p = { x: at.x, y: at.y, z: at.z, yaw: at.yaw }))));
    expect(id).toBeGreaterThanOrEqual(0);
    const name = `load:${id}`;
    const r = recordTargets(sc, [name], { until: 2400, build: (s, spec) => buildOperations(s, spec, ops) });
    expect(r(name, 2400)).toEqual(p);
    expect(recordTargets(sc, [name], { until: 2400 })(name, 2400)).not.toEqual(r(name, 2400));
  });

  it('gives a moving vehicle the same path in any order, and nothing for a name it never saw', () => {
    const spec = filmCentreSpec();
    const a = recordTargets(spec, ['vehicle:agvs/0', 'node:nowhere'], { until: 160 });
    const b = recordTargets(spec, ['vehicle:agvs/0'], { until: 160 });
    for (const t of JUMPS) expect(a('vehicle:agvs/0', t)).toEqual(b('vehicle:agvs/0', t));
    expect(a('node:nowhere', 5)).toBeNull();
    // It does move, and between samples it goes smoothly.
    expect(gap(a('vehicle:agvs/0', 100)!, a('vehicle:agvs/0', 145)!)).toBeGreaterThan(1);
    for (let t = 100; t < 160; t += 1 / 30) expect(gap(a('vehicle:agvs/0', t)!, a('vehicle:agvs/0', t + 1 / 30)!)).toBeLessThan(0.1);
  });
});

describe('cinema scripts', () => {
  const ok = { cinema: 1 };
  const paths = (s: unknown, scenario?: unknown) => validateCinema(s, { scenario: scenario as never }).map((i) => i.path);

  it('the demo: its scenario and film are valid, and the generated files are current', () => {
    const spec = filmCentreSpec();
    expect(validateScenario(spec)).toEqual([]);
    expect(validateCinema(filmCentreScript(), { scenario: spec })).toEqual([]);
    const { $schema, ...film } = read('examples/cinema/distribution-centre-film.json');
    expect($schema).toBe('../../schema/cinema-v1.json');
    expect(film).toEqual(JSON.parse(JSON.stringify(filmCentreScript())));
    expect(read('schema/cinema-v1.json')).toEqual(JSON.parse(JSON.stringify(cinemaJsonSchema)));
  });

  it('the demo film moves smoothly within each shot, and every shot of its cut has its own caption', () => {
    const spec = filmCentreSpec();
    const script = filmCentreScript();
    const shots = scriptShots(script);
    const p = new CameraPath(shots);
    // The truck's path and the loader's need a view; their fallback does here.
    p.setResolver(recordTargets(spec, shotTargets(shots).filter((n) => !n.startsWith('loader:')), { until: p.end }));
    for (const s of shots) {
      let last = p.at(s.start);
      for (let t = s.start + 1 / 30; t < s.end; t += 1 / 30) {
        const now = p.at(t);
        expect(gap(last.position, now.position), `${s.title} at ${t.toFixed(2)}`).toBeLessThan(0.5);
        last = now;
      }
    }
    // Every clip of the cut lies inside one shot, so a caption never runs over another shot's picture.
    for (const c of script.edit!) {
      const i = p.shotIndex(c.from);
      expect(c.to).toBeLessThanOrEqual(shots[i]!.end);
      expect(c.from).toBeGreaterThanOrEqual(shots[i]!.start);
      expect(shots[i]!.caption).toBeTruthy();
    }
  });

  it('names every problem by its path', () => {
    expect(validateCinema(ok)).toEqual([]);
    expect(paths({})).toEqual(['cinema']);
    expect(paths('film')).toEqual(['']);
    expect(paths({ ...ok, colour: 1 })).toEqual(['colour']);
    expect(paths({ ...ok, quality: 'ultra' })).toEqual(['quality']);
    expect(paths({ ...ok, sky: { hour: [[5, 8], [1, 9]] } })).toEqual(['sky.hour[1]']);
    expect(paths({ ...ok, sky: { weather: { rain: 2 } } })).toEqual(['sky.weather.rain']);
    expect(paths({ ...ok, cutaway: { open: 1 } })).toEqual(['cutaway']);
    expect(paths({ ...ok, building: { x0: 0, x1: -5, z0: 0, z1: 5 } })).toEqual(['building.x1']);
    expect(paths({ ...ok, camera: { shots: [], tour: [] } })).toEqual(['camera']);
    expect(paths({ ...ok, camera: { tour: [{ at: [0, 0, 0], stop: 0 }] } })).toEqual(['camera.tour[0].stop']);
    expect(paths({ ...ok, look: { preset: 'noir', bloom: 3, shine: 1 } })).toEqual(['look.shine', 'look.preset', 'look.bloom']);
    expect(paths({ ...ok, theme: { colors: { wall: 'red', walls: 1 }, logo: {}, surfaces: { floor: { roughness: 2 } } } })).toEqual(['theme.colors.walls', 'theme.colors.wall', 'theme.surfaces.floor.roughness', 'theme.logo.src']);
    expect(paths({ ...ok, models: { tractor: '', agv: 'folder/', person: 'people/', forklift: { file: 'x.glb' } } })).toEqual(['models.tractor', 'models.agv', 'models.forklift.file', 'models.forklift.src']);
    expect(paths({ ...ok, yard: true, interior: { racks: [{ x0: 1, x1: 0, z0: 0, z1: 1 }], zones: [{ kind: 'lawn', x0: 0, x1: 1, z0: 0, z1: 1 }] } })).toEqual(['yard', 'interior', 'interior.racks[0].x1', 'interior.zones[0].kind']);
    expect(paths({ ...ok, people: [{ action: 'dance', path: [[0, 0]] }, { path: [] }] })).toEqual(['people[0].action', 'people[1].path']);
    expect(paths({ ...ok, edit: [{ from: 5, to: 1 }] })).toEqual(['edit[0].to']);
  });

  it('checks names against the scenario', () => {
    const sc = filmCentreSpec();
    const follow = (target: string) => ({ ...ok, trucks: true, camera: { shots: [{ kind: 'follow', start: 0, end: 5, target }] } });
    expect(paths(follow('truck:out-1'), sc)).toEqual([]);
    expect(paths(follow('truck:out-9'), sc)).toEqual(['camera.shots[0].target']);
    expect(paths(follow('node:pick-9'), sc)).toEqual(['camera.shots[0].target']);
    expect(paths(follow('vehicle:carts/0'), sc)).toEqual(['camera.shots[0].target']);
    expect(paths({ ...follow('truck:out-1'), trucks: undefined }, sc)).toEqual(['camera.shots[0].target']);
    expect(paths({ ...ok, trucks: ['wrapper'] }, sc)).toEqual(['trucks[0]']);
    expect(paths({ ...ok, wrappers: ['out-1'] }, sc)).toEqual(['wrappers[0]']);
    expect(paths({ ...ok, loaders: ['out-1', 'wrapper'] }, sc)).toEqual(['loaders[1]']);
    expect(paths({ ...follow('loader:out-1'), loaders: ['out-1'] }, sc)).toEqual([]);
    expect(paths(follow('loader:out-1'), sc)).toEqual(['camera.shots[0].target']);
  });

  it('the JSON Schema lists the same fields as the validator', () => {
    type S = { properties: Record<string, S>; oneOf: S[]; anyOf: S[]; items: S };
    const p = (cinemaJsonSchema as unknown as S).properties;
    const same = (s: S, fields: readonly string[]) => expect(Object.keys(s.properties).sort()).toEqual([...fields].sort());
    same(cinemaJsonSchema as unknown as S, CINEMA_FIELDS.script);
    same(p.camera!.oneOf[1]!, CINEMA_FIELDS.tour);
    same(p.camera!.oneOf[1]!.properties.tour!.items, CINEMA_FIELDS.poi);
    same(p.sky!, [...CINEMA_FIELDS.sky, 'lamps']);
    same(p.sky!.properties.lamps!.anyOf[1]!, CINEMA_FIELDS.lamps);
    same(p.sky!.properties.weather!, CINEMA_FIELDS.weather);
    same(p.building!, CINEMA_FIELDS.building);
    same(p.building!.properties.openings!.items, CINEMA_FIELDS.opening);
    same(p.cutaway!, CINEMA_FIELDS.cutaway);
    same(p.fadeWalls!.anyOf[1]!, CINEMA_FIELDS.fadeWalls);
    same(p.look!.anyOf[1]!, CINEMA_FIELDS.look);
    same(p.theme!, CINEMA_FIELDS.theme);
    same(p.theme!.properties.surfaces!.properties.floor!, CINEMA_FIELDS.surface);
    same(p.theme!.properties.logo!, CINEMA_FIELDS.logo);
    same((p.models as unknown as { additionalProperties: S }).additionalProperties.anyOf[1]!, CINEMA_FIELDS.model);
    same(p.yard!.anyOf[1]!, CINEMA_FIELDS.yard);
    same(p.interior!, CINEMA_FIELDS.interior);
    for (const [k, f] of [['racks', 'racks'], ['zones', 'zone'], ['stock', 'stock'], ['rails', 'rail']] as const) same(p.interior!.properties[k]!.items, CINEMA_FIELDS[f]);
    same(p.people!.items, CINEMA_FIELDS.person);
    same(p.edit!.items, CINEMA_FIELDS.clip);
    // Every shot kind's schema takes exactly the fields the shot checker takes.
    for (const s of p.camera!.oneOf[0]!.properties.shots!.items.oneOf) {
      const kind = (s.properties.kind as unknown as { const: string }).const;
      const unknown = shotIssues([Object.fromEntries(Object.keys(s.properties).map((k) => [k, k === 'kind' ? kind : null]))], 's').filter((i) => /unknown/.test(i.message));
      expect(unknown, kind).toEqual([]);
    }
  });
});
