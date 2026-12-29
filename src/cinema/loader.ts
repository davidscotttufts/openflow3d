// Forklifts that load trailers at outbound dock doors. The simulation only
// says when each pallet reaches a dock and where in the trailer it goes; the
// loader gives each one a forklift run (`forkRun`): over to the pallet, lift,
// round, into the trailer, set down, back out. Runs are planned once from an
// undrawn run of the scenario, so a frame depends only on its time.
import { BoxGeometry, BufferGeometry, Euler, Group, Matrix4, Mesh, type Object3D, Quaternion, Vector3 } from 'three';
import { TruckDock } from '../core/equipment/dock.js';
import type { Pose } from '../core/math.js';
import { Simulation } from '../core/simulation.js';
import { assembleScenario } from '../scenario/assemble.js';
import type { ScenarioSpec } from '../scenario/spec.js';
import type { FlowView } from '../three/view.js';
import type { TargetPose } from './camera.js';
import { LoadMover } from './carry.js';
import { freeTree, paint } from './kit.js';
import { type FlatPose, type ForkPose, type ForkRun, forkRun, vehicleAt } from './forklift.js';

/** One pallet's loading: which load, when, its run, and where it stood and ends up. */
export interface DockRun {
  load: number;
  /** When the dock took it (it stands where it was until the forklift comes), and the run's start and end, s. */
  taken: number;
  start: number;
  end: number;
  run: ForkRun;
  from: Pose;
  slot: Pose;
  /** The load's turn relative to the forklift's heading. */
  twist: number;
}

interface Taken {
  load: number;
  at: number;
  from: Pose;
  slot: Pose | null;
  leaves: number;
}

/** When each outbound dock takes each load, where from and into which place, from an undrawn run of the scenario. */
function recordDocks(spec: ScenarioSpec, ids: readonly string[], until: number, build: DockLoaderOptions['build'] = assembleScenario): Map<string, { taken: Taken[]; dock: { x: number; z: number; yaw: number } }> {
  const sim = new Simulation({ seed: spec.seed, dt: spec.dt, streams: spec.streams });
  build(sim, spec);
  const out = new Map<string, { taken: Taken[]; dock: { x: number; z: number; yaw: number } }>();
  const docks = ids.map((id) => {
    const d = [...sim.nodes].find((n) => n.id === id);
    if (!(d instanceof TruckDock)) throw new RangeError(`dockLoader: no dock "${id}" in this scenario`);
    if (d.mode !== 'outbound') throw new RangeError(`dockLoader: dock "${id}" is inbound; only outbound docks are loaded`);
    const rec = { taken: [] as Taken[], dock: { x: d.frame.origin.x, z: d.frame.origin.z, yaw: d.frame.yaw } };
    out.set(id, rec);
    return { d, rec, seen: new Map<number, Taken>(), was: false };
  });
  const blank = (): Pose => ({ x: 0, y: 0, z: 0, yaw: 0, pitch: 0 });
  const dt = sim.dt;
  while (sim.time < until - dt / 2) {
    sim.advanceTo(sim.time + dt, Infinity);
    for (const k of docks) {
      for (const l of k.d.loads) {
        let e = k.seen.get(l.id);
        if (!e) {
          e = { load: l.id, at: sim.time, from: { ...k.d.poseOf(l, blank()) }, slot: null, leaves: Infinity };
          k.seen.set(l.id, e);
          k.rec.taken.push(e);
        }
        if (!e.slot && k.d.docked && !k.d.isMoving(l)) e.slot = { ...k.d.poseOf(l, blank()) };
      }
      if (k.was && !k.d.docked) for (const e of k.seen.values()) if (e.leaves === Infinity) e.leaves = sim.time;
      k.was = k.d.docked;
    }
  }
  return out;
}

const wrap = (a: number) => Math.atan2(Math.sin(a), Math.cos(a));

/** Plan every run at a dock: one forklift, one pallet after another, each done before its truck leaves. */
function planRuns(taken: readonly Taken[], dock: { x: number; z: number; yaw: number }): DockRun[] {
  // Into the hall is the dock's +x; three.js headings turn the other way.
  const into = { x: Math.cos(dock.yaw), z: Math.sin(dock.yaw) };
  const hIn = wrap(-dock.yaw + Math.PI); // driving into the trailer
  const sill = { x: dock.x + into.x * 1.6, z: dock.z + into.z * 1.6 };
  let at: FlatPose = { ...sill, h: hIn };
  let free = 0;
  const out: DockRun[] = [];
  const all = taken.filter((e) => e.slot);
  all.forEach((e, i) => {
    const slot = e.slot!;
    // The pallet keeps its turn on the forks: what it is in the trailer, a pallet being the same either way round.
    const twist = wrap(-slot.yaw - hIn);
    let pick = wrap(-e.from.yaw - twist);
    if (Math.cos(pick + dock.yaw) < 0) pick = wrap(pick + Math.PI);
    const start = Math.max(e.at, free);
    const input = { start: at, pick: { x: e.from.x, z: e.from.z, h: wrap(pick + Math.PI) }, dock: sill, slot: { x: slot.x, z: slot.z, h: wrap(hIn + Math.PI) }, rise: 0.14 };
    const natural = forkRun({ ...input, duration: 1e6 }).duration;
    const left = all.slice(i).filter((x) => x.leaves === e.leaves).length;
    const room = e.leaves === Infinity ? natural : Math.max(2, (e.leaves - 0.5 - start) / left);
    const run = forkRun({ ...input, duration: Math.min(natural, room) });
    out.push({ load: e.load, taken: e.at, start, end: start + run.duration, run, from: e.from, slot, twist });
    free = start + run.duration;
    const p = run(run.duration);
    at = { x: p.x, z: p.z, h: p.h };
  });
  return out;
}

export interface DockLoaderOptions {
  /** The outbound docks to give a forklift each. */
  docks: readonly string[];
  /** The scenario the view's simulation was built from. */
  scenario: ScenarioSpec;
  /** Plan up to this time, s. Default the scenario's duration. */
  until?: number;
  /** How the run is built, as the view's was: `(sim, s) => buildOperations(sim, s, operations)` with an operations file. Default the scenario alone. */
  build?: (sim: Simulation, scenario: ScenarioSpec) => unknown;
  /** A forklift: front along +X, wheels on y = 0, the middle of a load on its forks at x = `reach`. One copy per dock. */
  vehicle: () => Object3D;
  /** Default 0.6. */
  reach?: number;
  /**
   * What goes up and down with the load: the name of a part, or, for a vehicle modelled in one piece, how many
   * metres forward of its origin its forks and their plate begin. Default 'carriage'; without such a part nothing moves.
   */
  forks?: string | number;
  /** Colour of the stands pallets wait on where an automated vehicle leaves them. */
  color?: number;
}

/** Forklifts loading trailers: an actor for `attachCinema`, and camera targets `loader:<dock id>`. */
export interface DockLoader {
  update(t: number): void;
  /** The runs at each dock, in order. */
  runs: ReadonlyMap<string, readonly DockRun[]>;
  /** How far a load is drawn from where the simulation has it now, or null. */
  offsetOf(id: number): Matrix4 | null;
  /** Where the forklift of `loader:<dock id>` is at t, or null. */
  resolve(name: string, t: number): TargetPose | null;
  dispose(): void;
}

const STAND = 0.3;
const smooth = (k: number) => {
  const x = Math.min(1, Math.max(0, k));
  return x * x * (3 - 2 * x);
};
/** Where a pallet stands until it is fetched: on the stand an automated vehicle left it on, or let down to the floor. */
const standHeight = (r: DockRun, t: number) => (r.from.y > STAND ? r.from.y : r.from.y * (1 - smooth((t - r.taken) / 1.2)));
/** The forks' height: up to the pallet, low while driving, up to its place in the trailer. */
function carryHeight(r: DockRun, p: ForkPose): number {
  const stand = r.from.y > STAND ? r.from.y : 0;
  if (p.carried) return Math.max(0, stand * (1 - smooth(p.along / 0.2)) + r.slot.y * smooth((p.along - 0.8) / 0.2)) + p.lift;
  const at = p.along < 0.5 ? { ...r.from, y: stand } : r.slot;
  return at.y * (1 - smooth((Math.hypot(p.x - at.x, p.z - at.z) - 1.4) / 1.6));
}

/** A stand an automated vehicle can drive into and leave a pallet on: two low frames with ledges. */
function palletStand(y: number, color: number): Group {
  const g = new Group();
  g.name = 'pallet-stand';
  const m = paint(color, 0.5, 0.2);
  const box = new BoxGeometry(1, 1, 1);
  const add = (w: number, h: number, d: number, x: number, at: number, z: number) => {
    const b = new Mesh(box, m);
    b.scale.set(w, h, d);
    b.position.set(x, at, z);
    b.castShadow = b.receiveShadow = true;
    g.add(b);
  };
  for (const s of [-1, 1]) {
    add(1.3, 0.05, 0.05, 0, y - 0.03, s * 0.46);
    add(1.2, 0.02, 0.1, 0, y - 0.012, s * 0.4);
    for (const x of [-0.62, 0.62]) add(0.06, y, 0.06, x, y / 2, s * 0.46);
  }
  return g;
}

/**
 * Take the forks off a vehicle modelled in one piece, as a part of their own: every separate piece of its meshes that
 * lies wholly forward of `from` and below `below`, m. The new meshes share the model's vertices. Null if nothing does.
 */
function splitForks(vehicle: Object3D, from: number, below = 1): Group | null {
  vehicle.updateMatrixWorld(true);
  const inverse = vehicle.matrixWorld.clone().invert();
  const part = new Group();
  part.name = 'carriage';
  const meshes: Mesh[] = [];
  vehicle.traverse((o) => void ((o as Mesh).isMesh && !Array.isArray((o as Mesh).material) && meshes.push(o as Mesh)));
  const v = new Vector3();
  for (const m of meshes) {
    const pos = m.geometry.getAttribute('position');
    const ix = m.geometry.index;
    if (!pos || !ix) continue;
    const at = new Matrix4().multiplyMatrices(inverse, m.matrixWorld);
    // Pieces: triangles joined through vertices in the same place.
    const same = new Map<string, number>();
    const up = new Int32Array(pos.count);
    for (let i = 0; i < pos.count; i++) {
      const key = `${pos.getX(i).toFixed(5)},${pos.getY(i).toFixed(5)},${pos.getZ(i).toFixed(5)}`;
      up[i] = same.get(key) ?? i;
      if (up[i] === i) same.set(key, i);
    }
    const root = (i: number) => {
      while (up[i] !== i) i = up[i] = up[up[i]!]!;
      return i;
    };
    for (let i = 0; i < ix.count; i += 3) {
      const a = root(ix.getX(i));
      up[root(ix.getX(i + 1))] = a;
      up[root(ix.getX(i + 2))] = a;
    }
    const body = new Set<number>();
    for (let i = 0; i < pos.count; i++) {
      v.fromBufferAttribute(pos, i).applyMatrix4(at);
      if (v.x < from || v.y > below) body.add(root(i));
    }
    const rest: number[] = [];
    const forks: number[] = [];
    for (let i = 0; i < ix.count; i += 3) (body.has(root(ix.getX(i))) ? rest : forks).push(ix.getX(i), ix.getX(i + 1), ix.getX(i + 2));
    if (!forks.length) continue;
    const cut = (index: number[]) => {
      const g = new BufferGeometry();
      for (const [n, a] of Object.entries(m.geometry.attributes)) g.setAttribute(n, a);
      g.setIndex(index);
      return g;
    };
    const f = new Mesh(cut(forks), m.material);
    at.decompose(f.position, f.quaternion, f.scale);
    f.castShadow = m.castShadow;
    f.receiveShadow = m.receiveShadow;
    part.add(f);
    m.geometry = cut(rest);
  }
  if (!part.children.length) return null;
  vehicle.add(part);
  return part;
}

/** Give outbound docks a forklift each that loads their trailers, pallet by pallet. */
export function dockLoader(view: FlowView, o: DockLoaderOptions): DockLoader {
  const until = o.until ?? o.scenario.duration ?? 600;
  const reach = o.reach ?? 0.6;
  const rec = recordDocks(o.scenario, o.docks, until, o.build);
  const runs = new Map([...rec].map(([id, r]) => [id, planRuns(r.taken, r.dock)]));
  const vehicles = new Map([...rec].map(([id]) => {
    const v = o.vehicle();
    if (typeof o.forks === 'number') splitForks(v, o.forks);
    v.name = `loader:${id}`;
    view.scene.add(v);
    return [id, v];
  }));
  const forks = new Map<string, { part: Object3D; y: number; scale: number }>();
  for (const [id, v] of vehicles) {
    const part = v.getObjectByName(typeof o.forks === 'string' ? o.forks : 'carriage');
    v.updateMatrixWorld(true);
    // The part moves in its own parent's units; only upright parents are supported.
    if (part) forks.set(id, { part, y: part.position.y, scale: Math.max(1e-6, part.parent!.getWorldScale(new Vector3()).y) });
  }
  const stands = new Map<string, Group>();
  for (const r of [...runs.values()].flat()) {
    if (r.from.y <= STAND) continue;
    const key = `${r.from.x.toFixed(1)}:${r.from.z.toFixed(1)}`;
    if (stands.has(key)) continue;
    const s = palletStand(r.from.y, o.color ?? 0xe9b417);
    s.position.set(r.from.x, 0, r.from.z);
    s.rotation.y = -r.from.yaw;
    view.scene.add(s);
    stands.set(key, s);
  }
  const mover = new LoadMover(view);
  const euler = new Euler();
  const one = new Vector3(1, 1, 1);
  const matrix = (p: { x: number; y: number; z: number }, yaw: number) => new Matrix4().compose(new Vector3(p.x, p.y, p.z), new Quaternion().setFromEuler(euler.set(0, -yaw, 0)), one);

  const poseAt = (id: string, t: number): { p: ForkPose; run: DockRun | null } | null => {
    const list = runs.get(id);
    const dock = rec.get(id)?.dock;
    if (!list || !dock) return null;
    if (!list.length) return { p: { x: dock.x + Math.cos(dock.yaw) * 1.6, z: dock.z + Math.sin(dock.yaw) * 1.6, h: wrap(-dock.yaw + Math.PI), lift: 0, carried: false, along: 0, moving: false }, run: null };
    let k = 0;
    while (k < list.length - 1 && list[k + 1]!.start <= t) k++;
    const r = list[k]!;
    return { p: r.run(t - r.start), run: r };
  };

  return {
    runs,
    offsetOf: (id) => mover.offsetOf(id),
    resolve(name, t) {
      if (!name.startsWith('loader:')) return null;
      const at = poseAt(name.slice(7), t);
      return at && { x: at.p.x, y: 1, z: at.p.z, yaw: -at.p.h };
    },
    update(t) {
      mover.restore();
      const moves = new Map<number, { at: { x: number; y: number; z: number }; yaw: number }>();
      for (const [id, v] of vehicles) {
        const at = poseAt(id, t);
        if (!at) continue;
        const height = at.run ? carryHeight(at.run, at.p) : 0;
        const o2 = vehicleAt(at.p, reach);
        v.position.set(o2.x, 0, o2.z);
        v.rotation.set(0, at.p.h, 0);
        const f = forks.get(id);
        if (f) f.part.position.y = f.y + height / f.scale;
        for (const r of runs.get(id)!) {
          if (t < r.taken || t >= r.end) continue;
          const p = t < r.start ? null : r.run(t - r.start);
          if (!p || (!p.carried && p.along < 0.5)) moves.set(r.load, { at: { ...r.from, y: standHeight(r, t) }, yaw: r.from.yaw });
          else if (!p.carried) moves.set(r.load, { at: r.slot, yaw: r.slot.yaw });
          else moves.set(r.load, { at: { x: p.x, y: carryHeight(r, p), z: p.z }, yaw: -(p.h + r.twist) });
        }
      }
      if (!moves.size) return;
      const sim = view.sim;
      const by = new Map<number, Matrix4>();
      for (const [id, to] of moves) {
        const l = sim.getLoad(id);
        const now = l && sim.poseOf(l);
        if (now) by.set(id, matrix(to.at, to.yaw).multiply(matrix(now, now.yaw).invert()));
      }
      mover.move((id) => by.get(id) ?? null);
    },
    dispose() {
      mover.restore();
      for (const v of vehicles.values()) v.removeFromParent();
      for (const s of stands.values()) s.removeFromParent(), freeTree(s);
    },
  };
}
