// recordPlan: build a scenario, run it once from 0 and keep what a 2D plan draws (load positions, node states,
// busy time, the layout). Uses assembleScenario, not the validator: callers validate first (checkPlanScenario is
// only a structural check), so the plan script stays small. Only reads the run, so it is the same run as `run`'s.
import { Station } from '../core/equipment/station.js';
import { StorageAisle } from '../core/equipment/storage.js';
import { assertKnownKeys } from '../core/keys.js';
import type { BusyTracker } from '../core/metrics.js';
import { Simulation } from '../core/simulation.js';
import { footprint, tracePath } from '../editor/geometry.js';
import { type BuiltScenario, assembleScenario } from '../scenario/assemble.js';
import type { NodeSpec, Point, ScenarioSpec } from '../scenario/spec.js';
import type { PlanNode, PlanStyle, PlanTrack } from './track.js';

/** Options for `recordPlan`. */
export interface RecordPlanOptions {
  /** Seed of the run. Default the scenario's (or 1). */
  seed?: number;
  /** First sample, seconds of simulation time (the run starts at 0 regardless). */
  from: number;
  /** Last sample, seconds; above `from`. */
  to: number;
  /** Seconds between samples; at least the scenario's step (`dt`). */
  sampleEvery: number;
  /**
   * Most work allowed: the loads in the system added up over every step from 0 to `to`. Over it,
   * recordPlan throws instead of running on. Default 50,000,000.
   */
  maxLoadSteps?: number;
  /**
   * How the run is built, in place of the scenario alone: with an operations file, so the plan shows its booked
   * trucks and shifts, `(sim, s) => buildOperations(sim, s, operations)` (`openflow3d/operations`).
   */
  build?: (sim: Simulation, scenario: ScenarioSpec) => Pick<BuiltScenario, 'nodes' | 'equipment' | 'aisles' | 'stations'>;
}

/** Default `maxLoadSteps`. */
export const PLAN_MAX_LOAD_STEPS = 50_000_000;
/** Most samples one recording may have. */
export const PLAN_MAX_SAMPLES = 1_000_000;

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const isPoint = (v: unknown): boolean => Array.isArray(v) && v.length === 3 && v.every((x) => typeof x === 'number' && Number.isFinite(x));

/**
 * A light structural check of a scenario for `recordPlan`: an object with `version: 1` and a list of nodes, each
 * with its own id and a type, and positions where they are needed. It is not the validator: a scenario that passes
 * it can still fail to build. Returns the problems found (none: an empty list).
 */
export function checkPlanScenario(input: unknown): string[] {
  const out: string[] = [];
  if (!isObj(input)) return ['the scenario must be an object'];
  if (input.version !== 1) out.push('version must be 1');
  for (const k of ['seed', 'dt'] as const) if (input[k] !== undefined && !(typeof input[k] === 'number' && Number.isFinite(input[k]))) out.push(`${k} must be a number`);
  if (!Array.isArray(input.nodes)) return [...out, 'nodes must be a list'];
  const ids = new Set<string>();
  input.nodes.forEach((n: unknown, i) => {
    if (!isObj(n) || typeof n.id !== 'string' || !n.id || typeof n.type !== 'string') return void out.push(`nodes[${i}] needs an id and a type`);
    if (ids.has(n.id)) out.push(`nodes[${i}]: id "${n.id}" is used twice`);
    ids.add(n.id);
    if (n.position !== undefined && !isPoint(n.position)) out.push(`nodes[${i}] ("${n.id}"): position must be [x, y, z]`);
    if ((n.type === 'track' || n.type === 'sorter') && !(isObj(n.path) && isPoint(n.path.start) && Array.isArray(n.path.segments))) out.push(`nodes[${i}] ("${n.id}"): path needs a start and segments`);
  });
  return out;
}

/** How a node's state and busy time are read during the run. */
interface Probe {
  /** Busy seconds so far, summed over parts. */
  busy: (now: number) => number;
  parts: number;
  /** 0 idle, 1 busy, 2 blocked, 3 down, given whether it was busy over the last interval. */
  state: (busyNow: boolean) => number;
}

const working = (b: BusyTracker): boolean => b.busyTime(1) !== b.busyTime(0);
const isDown = (o: unknown): boolean => (o as { down?: unknown }).down === true;

function probeFor(o: object, now: () => number): Probe | null {
  if (o instanceof Station) return { busy: (t) => o.busy.busyTime(t), parts: 1, state: () => (o.down ? 3 : working(o.busy) ? 1 : o.open && o.occupancy ? 2 : 0) };
  if (o instanceof StorageAisle) {
    const p = o as unknown as { shuttleList: { busy: BusyTracker; down: boolean }[]; liftList: { busy: BusyTracker; down: boolean }[] };
    const all = [...p.shuttleList, ...p.liftList];
    return { busy: (t) => all.reduce((s, x) => s + x.busy.busyTime(t), 0), parts: Math.max(1, all.length), state: () => (o.down ? 3 : all.some((x) => working(x.busy)) ? 1 : 0) };
  }
  const src = o as { busyTimes?: (now: number) => Iterable<[string, number]> };
  if (typeof src.busyTimes !== 'function') return null;
  const sum = (t: number) => {
    let s = 0;
    for (const [, v] of src.busyTimes!(t)) s += v;
    return s;
  };
  let parts = 0;
  for (const _ of src.busyTimes(now())) parts++;
  return { busy: sum, parts: Math.max(1, parts), state: (busyNow) => (isDown(o) ? 3 : busyNow ? 1 : 0) };
}

const xz = (p: Point): [number, number] => [p[0], p[2]];

/** The static part of a node: its box, point or lines. */
function shapeOf(n: NodeSpec): Pick<PlanNode, 'box' | 'at' | 'lines'> | null {
  const f = footprint(n);
  if (f) return { box: [f.centre[0], f.centre[1], f.length, f.width, f.heading] };
  const o = n as unknown as { type: string; position?: Point; home?: Point; path?: Parameters<typeof tracePath>[0]; waypoints?: Record<string, Point>; lanes?: [string, string, string?][] };
  if (o.type === 'sorter') {
    const p = tracePath(o.path);
    return p ? { lines: [p.points.flat()] } : null;
  }
  if (o.type === 'fleet' && o.waypoints && Array.isArray(o.lanes)) {
    const w = o.waypoints;
    return { lines: o.lanes.filter((l) => w[l[0]] && w[l[1]]).map((l) => [...xz(w[l[0]]!), ...xz(w[l[1]]!)]) };
  }
  if (o.type === 'crew' && Array.isArray(o.home)) return { at: xz(o.home) };
  if (Array.isArray(o.position)) return { at: xz(o.position) };
  return null;
}

/**
 * Build `scenario`, run it once from time 0 and record a plan of it from `from` to `to`, a sample every
 * `sampleEvery` seconds: where each load is, how it looks, and each node's state and busy time, plus the layout.
 * Deterministic: the same scenario and options give an identical track (and identical bytes from encodePlanTrack).
 * Does not validate the scenario: validate it first (validateScenario in `openflow3d`); this only runs
 * checkPlanScenario. Throws when the run would take more than `maxLoadSteps` (see RecordPlanOptions).
 */
export function recordPlan(scenario: ScenarioSpec | unknown, opts: RecordPlanOptions): PlanTrack {
  return run(scenario, opts, 'recordPlan') as PlanTrack;
}

/** What `estimatePlan` found: what `recordPlan` with the same options would hold and cost. */
export interface PlanEstimate {
  /** Samples the recording would have. */
  samples: number;
  /** Load positions it would keep: the placed loads added up over every sample. */
  loadSamples: number;
  /** The most loads in one sample. */
  peakLoads: number;
  /** The work `maxLoadSteps` counts: the loads in the system added up over every step from 0 to `to`. */
  loadSteps: number;
  /** The `maxLoadSteps` that applies (the option, else PLAN_MAX_LOAD_STEPS). */
  maxLoadSteps: number;
  /** Whether recordPlan with these options would throw at the cap (raise maxLoadSteps to at least loadSteps). */
  overLimit: boolean;
  /** About the track's size in bytes: its typed arrays, close to what encodePlanTrack writes. 15 bytes a load position. */
  bytes: number;
}

/**
 * What `recordPlan(scenario, opts)` would make, before making it: the samples, the load positions and bytes it would
 * keep, and the load-steps its `maxLoadSteps` cap counts, with whether they pass it. It runs the same run without
 * keeping the samples and without the cap, so it takes about as long but needs little memory (as estimateAnimatedUSD).
 */
export function estimatePlan(scenario: ScenarioSpec | unknown, opts: RecordPlanOptions): PlanEstimate {
  return run(scenario, opts, 'estimatePlan') as PlanEstimate;
}

function run(scenario: ScenarioSpec | unknown, opts: RecordPlanOptions, who: 'recordPlan' | 'estimatePlan'): PlanTrack | PlanEstimate {
  const keep = who === 'recordPlan';
  const problems = checkPlanScenario(scenario);
  if (problems.length) throw new TypeError(`${who}: ${problems.slice(0, 5).join('; ')}`);
  if (!isObj(opts)) throw new TypeError(`${who}: options must be an object, { from, to, sampleEvery, seed?, maxLoadSteps? }`);
  assertKnownKeys(opts, ['seed', 'from', 'to', 'sampleEvery', 'maxLoadSteps', 'build'], who);
  const spec = scenario as ScenarioSpec;
  const { from, to, sampleEvery } = opts;
  const seed = opts.seed ?? spec.seed ?? 1;
  const max = opts.maxLoadSteps ?? PLAN_MAX_LOAD_STEPS;
  const dt = spec.dt ?? 0.02;
  if (!(typeof from === 'number' && Number.isFinite(from) && from >= 0)) throw new RangeError(`${who}: from must be a time in seconds, 0 or more, got ${from}`);
  if (!(typeof to === 'number' && Number.isFinite(to) && to > from)) throw new RangeError(`${who}: to must be a time in seconds after from (${from}), got ${to}`);
  if (!(typeof sampleEvery === 'number' && Number.isFinite(sampleEvery) && sampleEvery >= dt)) throw new RangeError(`${who}: sampleEvery must be seconds, at least the scenario's step (${dt}), got ${sampleEvery}`);
  if (!Number.isSafeInteger(seed)) throw new RangeError(`${who}: seed must be a whole number, got ${seed}`);
  if (opts.build !== undefined && typeof opts.build !== 'function') throw new TypeError(`${who}: build must be a function (sim, scenario) => built`);
  if (!(typeof max === 'number' && max > 0)) throw new RangeError(`${who}: maxLoadSteps must be a number above 0, got ${max}`);
  const K = Math.floor((to - from) / sampleEvery + 1e-9) + 1;
  if (K > PLAN_MAX_SAMPLES) throw new RangeError(`${who}: ${K} samples is more than ${PLAN_MAX_SAMPLES}; sample less often`);
  const steps = Math.round(to / dt);
  if (keep && steps > max) throw new RangeError(`${who}: running to ${to} s is ${steps} steps, more than maxLoadSteps (${max}) even with one load; record a shorter stretch or raise maxLoadSteps`);

  const sim = new Simulation({ seed, dt, streams: spec.streams });
  const built = (opts.build ?? assembleScenario)(sim, spec);
  const it = (v: unknown) => typeof (v as { [Symbol.iterator]?: unknown } | null)?.[Symbol.iterator] === 'function';
  if (!(isObj(built) && built.nodes instanceof Map && it(built.equipment) && it(built.aisles) && it(built.stations)))
    throw new TypeError(`${who}: build must return what buildScenario or buildOperations does: { nodes (a Map), equipment, aisles, stations }`);
  const byId = new Map<string, object>();
  for (const o of [...built.nodes.values(), ...built.equipment, ...built.aisles, ...built.stations, ...sim.busySources]) {
    const id = (o as { id?: unknown }).id;
    if (typeof id === 'string' && !byId.has(id)) byId.set(id, o);
  }

  // The layout.
  const nodes: PlanNode[] = [];
  const probes: Probe[] = [];
  for (const n of spec.nodes) {
    if (n.type === 'track' || n.type === 'source' || (n.type as string) === 'orders') continue;
    const o = byId.get(n.id);
    const probe = o ? probeFor(o, () => sim.time) : null;
    const shape = shapeOf(n);
    if (!shape && !probe) continue;
    nodes.push({ id: n.id, type: n.type, ...shape, live: !!probe });
    if (probe) probes.push(probe);
  }
  const tracks: Float32Array[] = [];
  const trackIds: string[] = [];
  for (const t of sim.tracks) {
    const a = new Float32Array(t.path.points.length * 2);
    t.path.points.forEach((p, i) => ((a[2 * i] = p.x), (a[2 * i + 1] = p.z)));
    tracks.push(a);
    trackIds.push(t.id);
  }

  // The run.
  const N = probes.length;
  const times = new Float64Array(K);
  const offsets = new Uint32Array(K + 1);
  const states = new Uint8Array(K * N);
  const busy = new Float32Array(K * N);
  const done = new Uint32Array(K);
  let ids: number[] = [];
  let pos: number[] = [];
  let yaw: number[] = [];
  let sty: number[] = [];
  const styles: PlanStyle[] = [];
  const kinds: string[] = [];
  const styleIx = new Map<string, number>();
  const last = new Float64Array(N).fill(-1);
  let cost = 0;
  let kept = 0;
  let peak = 0;
  const TURN = 128 / Math.PI;
  for (let k = 0; k < K; k++) {
    const target = from + k * sampleEvery;
    while (sim.time + dt / 2 < target) {
      sim.step();
      cost += sim.loadCount;
      if (keep && cost > max) throw new RangeError(`${who}: the run passed maxLoadSteps (${max} load-steps) at ${Math.round(sim.time)} s, before ${to} s; record a shorter stretch, sample from an earlier time or raise maxLoadSteps`);
    }
    times[k] = sim.time;
    offsets[k] = ids.length;
    if (!keep) {
      let n = 0;
      sim.forEachLoad(() => n++);
      kept += n;
      peak = Math.max(peak, n);
      continue;
    }
    sim.forEachLoad((load, p) => {
      const key = `${load.kind}\u0000${load.color ?? ''}\u0000${load.length}\u0000${load.width}`;
      let s = styleIx.get(key);
      if (s === undefined) {
        if (styles.length >= 65535) throw new RangeError(`${who}: more than 65,535 different load looks`);
        s = styles.length;
        styleIx.set(key, s);
        styles.push({ kind: load.kind, color: load.color ?? null, length: load.length, width: load.width });
        if (!kinds.includes(load.kind)) kinds.push(load.kind);
      }
      ids.push(load.id);
      pos.push(p.x, p.z);
      yaw.push(Math.round(p.yaw * TURN) & 255);
      sty.push(s);
    });
    done[k] = sim.loadsRemoved;
    const now = sim.time;
    for (let i = 0; i < N; i++) {
      const b = probes[i]!.busy(now);
      const grew = (last[i]! >= 0 && b > last[i]! + 1e-9) || probes[i]!.busy(now + 1) > b + 1e-9;
      last[i] = b;
      busy[k * N + i] = b / probes[i]!.parts;
      states[k * N + i] = probes[i]!.state(grew);
    }
  }
  if (!keep) {
    // The typed arrays of the track: times 8 + offsets 4 + done 4 a sample, a state and busy share (5) a live node a sample, 15 a load position, 8 a track point.
    const bytes = K * 16 + 4 + K * N * 5 + kept * 15 + tracks.reduce((a, t) => a + t.byteLength, 0);
    return { samples: K, loadSamples: kept, peakLoads: peak, loadSteps: cost, maxLoadSteps: max, overLimit: cost > max, bytes };
  }
  offsets[K] = ids.length;
  const track: PlanTrack = {
    planTrack: 1,
    name: typeof spec.name === 'string' ? spec.name : '',
    seed,
    from,
    to,
    sampleEvery,
    times,
    offsets,
    ids: Uint32Array.from(ids),
    xz: Float32Array.from(pos),
    yaw: Uint8Array.from(yaw),
    style: Uint16Array.from(sty),
    styles,
    kinds,
    tracks,
    trackIds,
    nodes,
    states,
    busy,
    done,
  };
  ids = pos = yaw = sty = [];
  return track;
}
