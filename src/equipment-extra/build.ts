// How the openflow3d/equipment-extra nodes are built from scenario JSON, with
// no checks: the page scripts register these alone (the validator runs before
// a page is built). kinds.ts adds the checks.
import { DEG, vec3 } from '../core/math.js';
import { sample, type Dist } from '../core/dist.js';
import type { Simulation } from '../core/simulation.js';
import { loadInit } from '../scenario/assemble.js';
import type { NodeKind, NodeKindBuild } from '../scenario/kinds.js';
import type { LoadSpec } from '../scenario/spec.js';
import type { CubeGridSpec, StackerSpec, TuggerSpec } from './spec.js';
import { TuggerTrain } from './tugger.js';
import { StackerCrane } from './stacker.js';
import { CubeGrid } from './cubegrid.js';
import { cubeGridLive, stackerLive, tuggerLive } from './live.js';

/** What the core is told about a "stacker" besides its checks. */

/** Every node id an extra node names (`output`, `returnTo`, ports' and stops' `output`, `fill.load.dest`), rewritten by `f` (null drops it). */
export function extraRefs(n: Record<string, unknown>, f: (id: string) => string | null): Record<string, unknown> {
  let out = n;
  const put = (o: Record<string, unknown>, key: string): Record<string, unknown> => {
    const v = o[key];
    if (typeof v !== 'string') return o;
    const r = f(v);
    if (r === v) return o;
    const c = { ...o };
    if (r === null) delete c[key];
    else c[key] = r;
    return c;
  };
  for (const key of ['output', 'returnTo']) out = put(out, key);
  for (const list of ['ports', 'stops']) {
    const v = out[list];
    if (!Array.isArray(v)) continue;
    const items = v.map((x) => (x && typeof x === 'object' && !Array.isArray(x) ? put(x as Record<string, unknown>, 'output') : x));
    if (items.some((x, i) => x !== v[i])) out = { ...out, [list]: items };
  }
  const fill = out.fill as Record<string, unknown> | undefined;
  const load = fill && typeof fill === 'object' ? (fill.load as Record<string, unknown> | undefined) : undefined;
  if (load && typeof load === 'object') {
    const l = put(load, 'dest');
    if (l !== load) out = { ...out, fill: { ...fill, load: l } };
  }
  return out;
}

export const stackerMeta = {
  type: 'stacker',
  targets: ['stacker'],
  parts: () => ['crane', 1],
  records: { counters: ['stored', 'retrieved'], stats: ['cycle.single', 'cycle.dual', 'wait'] },
  live: stackerLive,
  refs: extraRefs,
} satisfies Omit<NodeKind, 'check' | 'build'>;

export function buildStacker(sim: Simulation, raw: Record<string, unknown>, b: NodeKindBuild): StackerCrane {
  const n = raw as unknown as StackerSpec;
  const iv = n.retrieveInterval;
  const crane = new StackerCrane(sim, {
    id: n.id,
    position: vec3(...n.position),
    yaw: (n.yaw ?? 0) * DEG,
    bays: n.bays,
    levels: n.levels,
    bayPitch: n.bayPitch,
    levelHeight: n.levelHeight,
    pdHeight: n.pdHeight,
    travelSpeed: n.travelSpeed,
    liftSpeed: n.liftSpeed,
    handlingTime: n.handlingTime,
    assignment: n.assignment,
    classShares: n.classShares,
    classDemand: n.classDemand,
    dual: n.dual,
    retrieveInterval: iv === undefined ? undefined : (rng) => sample(iv as Dist, rng),
    inputCapacity: n.inputCapacity,
    outputCapacity: n.outputCapacity,
  });
  b.later(() => {
    if (n.output) crane.output = b.node(n.output);
  });
  if (n.fill) {
    const count = Math.min(crane.slotCount, n.fill.count ?? Math.floor((n.fill.share ?? 0) * crane.slotCount));
    const base = loadInit(n.fill.load as LoadSpec | undefined);
    const [sa, sb] = n.classShares ?? [0.2, 0.3];
    crane.fill(count, (i) => (n.assignment === 'class' ? { ...base, data: { ...base.data, class: i < sa * count ? 'A' : i < (sa + sb) * count ? 'B' : 'C' } } : base));
  }
  return crane;
}

/** What the core is told about a "cubegrid" besides its checks. */
export const cubeGridMeta = {
  type: 'cubegrid',
  parts: (n: Record<string, unknown>) => ['robot', typeof n.robots === 'number' ? n.robots : 4],
  records: { counters: ['delivered', 'returned', 'picks'], stats: ['dig', 'stack', 'cycle', 'travel', 'wait'] },
  live: cubeGridLive,
  refs: extraRefs,
} satisfies Omit<NodeKind, 'check' | 'build'>;

export function buildCubeGrid(sim: Simulation, raw: Record<string, unknown>, b: NodeKindBuild): CubeGrid {
  const n = raw as unknown as CubeGridSpec;
  const iv = n.requestInterval;
  const grid = new CubeGrid(sim, {
    id: n.id,
    position: vec3(...n.position),
    yaw: (n.yaw ?? 0) * DEG,
    columns: n.columns,
    rows: n.rows,
    depth: n.depth,
    cellSize: n.cellSize,
    binHeight: n.binHeight,
    robots: n.robots,
    speed: n.speed,
    handleTime: n.handleTime,
    fill: n.fill,
    zipf: n.zipf,
    placement: n.placement,
    requestInterval: iv === undefined ? undefined : (rng) => sample(iv as Dist, rng),
    ports: n.ports?.map((p) => ({ at: p.at, capacity: p.capacity, pickTime: p.pickTime === undefined ? undefined : (rng) => sample(p.pickTime as Dist, rng) })),
  });
  b.later(() => {
    n.ports?.forEach((p, k) => {
      if (p.output) grid.setPortOutput(k, b.node(p.output));
    });
  });
  return grid;
}

/** What the core is told about a "tugger" besides its checks. */
export const tuggerMeta = {
  type: 'tugger',
  targets: ['tugger'],
  parts: (n: Record<string, unknown>) => ['train', typeof n.trains === 'number' ? n.trains : 1],
  records: { counters: ['departures', 'late', 'delivered', 'picked', 'returned'], stats: ['cycle', 'leadTime', 'depotWait', 'ride', 'load'] },
  live: tuggerLive,
  refs: extraRefs,
} satisfies Omit<NodeKind, 'check' | 'build'>;

export function buildTugger(sim: Simulation, raw: Record<string, unknown>, b: NodeKindBuild): TuggerTrain {
  const n = raw as unknown as TuggerSpec;
  const d = n.dwell;
  const t = new TuggerTrain(sim, {
    id: n.id,
    route: n.route,
    speed: n.speed,
    trains: n.trains,
    trailers: n.trailers,
    trailerCapacity: n.trailerCapacity,
    dwell: d === undefined ? undefined : (rng) => sample(d as Dist, rng),
    departure: n.departure,
    interval: n.interval,
    depotCapacity: n.depotCapacity,
    stops: n.stops.map((s) => ({ id: s.id, at: s.at, share: s.share, pickCapacity: s.pickCapacity, pickInterval: s.pickInterval === undefined ? undefined : (rng) => sample(s.pickInterval as Dist, rng) })),
  });
  b.later(() => {
    if (n.returnTo) t.returnTo = b.node(n.returnTo);
    n.stops.forEach((s) => {
      if (s.output) t.stops.find((x) => x.id === (s.id ?? `stop${n.stops.indexOf(s)}`))!.output = b.node(s.output);
    });
    sim.invalidateRoutes();
  });
  return t;
}
