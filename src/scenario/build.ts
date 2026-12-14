import { DEG, vec3 } from '../core/math.js';
import { type Order, OrderStream, PickRelease, RateProfile, skuName } from '../core/demand.js';
import { sample } from '../core/dist.js';
import { Sink } from '../core/equipment/sink.js';
import { Source } from '../core/equipment/source.js';
import { Station } from '../core/equipment/station.js';
import { Crew } from '../core/equipment/crew.js';
import { StorageAisle } from '../core/equipment/storage.js';
import { LoopSorter } from '../core/equipment/sorter.js';
import { Workstation } from '../core/equipment/workstation.js';
import { Fleet, type FleetPolicy } from '../core/equipment/fleet.js';
import { type PolicyKind, type PolicyRef, makePolicy } from '../core/policy.js';
import '../core/policies.js';
import { Depalletizer, Palletizer } from '../core/equipment/palletizer.js';
import { TruckDock } from '../core/equipment/dock.js';
import type { KpiDef } from '../core/export.js';
import { failures } from '../core/failures.js';
import type { BusySource, FlowNode, LoadInit } from '../core/load.js';
import { Path } from '../core/path.js';
import type { Rng } from '../core/rng.js';
import { SIM_OPTIONS, Simulation, type SimulationOptions } from '../core/simulation.js';
import { assertKnownKeys } from '../core/keys.js';
import { checkDuration } from './options.js';
import { Timeline, type TimelineOptions } from '../core/timeline.js';
import type { Track } from '../core/track.js';
import type { KpiSpec, LoadSpec, PathSpec, ScenarioSpec } from './spec.js';
import { ScenarioError, assertScenario, buildPath } from './validate.js';

export { buildPath };

/** What building a scenario gives back. */
export interface BuiltScenario {
  spec: ScenarioSpec;
  nodes: Map<string, FlowNode>;
  tracks: Track[];
  stations: Station[];
  aisles: StorageAisle[];
  releases: PickRelease[];
  /** Sorters, workstations, fleets, palletizers and docks. */
  equipment: (LoopSorter | Workstation | Fleet | Palletizer | Depalletizer | TruckDock)[];
  orders: OrderStream[];
  /** The scenario's KPIs, ready to evaluate or record. */
  kpis: KpiDef[];
  /**
   * Things that are allowed but probably not meant, in sentences: for example
   * a crew walk graph in several unconnected parts (people then walk straight
   * between the parts, through anything in the way).
   */
  warnings: string[];
}

/** The connected parts of a graph, as lists of waypoint ids (largest first). */
function graphParts(ids: string[], lanes: readonly (readonly [string, string])[]): string[][] {
  const parent = new Map(ids.map((k) => [k, k]));
  const find = (k: string): string => {
    let r = k;
    while (parent.get(r) !== r) r = parent.get(r)!;
    parent.set(k, r);
    return r;
  };
  for (const [a, b] of lanes) if (parent.has(a) && parent.has(b)) parent.set(find(a), find(b));
  const groups = new Map<string, string[]>();
  for (const k of ids) {
    const r = find(k);
    if (!groups.has(r)) groups.set(r, []);
    groups.get(r)!.push(k);
  }
  return [...groups.values()].sort((x, y) => y.length - x.length);
}

function loadInit(l: LoadSpec | undefined, sim?: Simulation, rng?: Rng): LoadInit {
  if (!l) return {};
  const color = typeof l.color === 'string' ? Number.parseInt(l.color.slice(1), 16) : l.color;
  const dest = Array.isArray(l.dest) ? (sim ? (rng ?? sim.rng).pick(l.dest) : l.dest[0]) : l.dest;
  const init: LoadInit = { kind: l.kind, length: l.length, width: l.width, height: l.height, dest, color, data: l.data ? structuredClone(l.data) : undefined };
  // Leave out what the spec doesn't set, so equipment defaults (a palletizer's 1.2 × 0.8 m "pallet") still apply.
  for (const k of Object.keys(init) as (keyof LoadInit)[]) if (init[k] === undefined) delete init[k];
  return init;
}

/** Build a validated scenario into a simulation. Throws a ScenarioError if it is invalid. */
/** Options for `buildScenario`. */
export interface BuildOptions {
  /**
   * A policy object for a piece of equipment, by its kind and id (order release:
   * `"<orders id>.release"`, or `"release"`). Takes precedence over the scenario's
   * `policy`; return undefined to keep it. For policies that can't be named in a
   * file, such as a `DecisionDriver`'s.
   */
  policy?: (kind: PolicyKind, id: string) => object | undefined;
}

export function buildScenario(sim: Simulation, input: unknown, options: BuildOptions = {}): BuiltScenario {
  const spec = assertScenario(input);
  const pol = <T extends object>(kind: PolicyKind, id: string, ref: string | PolicyRef | undefined): T | undefined => (options.policy?.(kind, id) as T | undefined) ?? (ref !== undefined ? makePolicy<T>(kind, ref) : undefined);
  const nodes = new Map<string, FlowNode>();
  const out: BuiltScenario = { spec, nodes, tracks: [], stations: [], aisles: [], releases: [], equipment: [], orders: [], kpis: [], warnings: [] };
  const later: ((() => void) & { where: string })[] = [];
  const node = (id: string) => nodes.get(id) as FlowNode;
  const pos = (n: { position: [number, number, number]; yaw?: number }) => ({ position: vec3(...n.position), yaw: (n.yaw ?? 0) * DEG });
  // An input the validator passes can still be refused while building (a chute beyond the loop): report it as a
  // ScenarioError with the path to the part, as the validator would.
  let where = '$';
  const at = (path: string, fn: () => void) => {
    where = path;
    try {
      fn();
    } catch (e) {
      if (e instanceof ScenarioError) throw e;
      throw new ScenarioError([{ path, message: e instanceof Error ? e.message : String(e) }]);
    }
  };
  /** Work for pass 2 that belongs to the node being built. */
  const wherever = (fn: () => void) => Object.assign(fn, { where });

  // Crews first, so stations can name them wherever they are listed.
  const crews = new Map<string, Crew>();
  for (const n of spec.nodes) {
    if (n.type !== 'crew') continue;
    const c = new Crew(sim, { id: n.id, home: vec3(...n.home), size: n.size, speed: n.speed, route: n.route, returnHome: n.returnHome, shifts: n.shifts, breaks: n.breaks, fatigue: n.fatigue, learning: n.learning, skills: n.skills, walkGraph: n.walkGraph ? { waypoints: Object.fromEntries(Object.entries(n.walkGraph.waypoints).map(([k, p]) => [k, vec3(...p)])), lanes: n.walkGraph.lanes } : undefined, policy: pol('crew', n.id, n.policy) });
    crews.set(n.id, c);
    nodes.set(n.id, c);
    // Human-factor settings that are allowed but almost always a mistake.
    if (n.breaks && n.breaks.length >= n.breaks.after)
      out.warnings.push(`${n.id}: breaks of ${n.breaks.length} s after every ${n.breaks.after} s of work leave people on break at least half the time; both are in seconds.`);
    if (n.skills && n.skills.length !== (n.size ?? 1))
      out.warnings.push(`${n.id}: skills lists ${n.skills.length} ${n.skills.length === 1 ? 'person' : 'people'} but the crew has ${n.size ?? 1}; the lists repeat in order${n.skills.length > (n.size ?? 1) ? ' and the extra ones are unused' : ''}.`);
    if (n.learning && n.learning.first > 3)
      out.warnings.push(`${n.id}: learning.first ${n.learning.first} makes new people ${n.learning.first} times slower at first; typical values are 1.2 to 2.`);
    if (n.walkGraph) {
      const parts = graphParts(Object.keys(n.walkGraph.waypoints), n.walkGraph.lanes);
      if (parts.length > 1)
        out.warnings.push(
          `${n.id}: the walk graph is in ${parts.length} unconnected parts (${parts.map((p) => `{${p.slice(0, 4).join(', ')}${p.length > 4 ? ', …' : ''}}`).join(' ')}); a walk between parts goes in a straight line, ignoring the graph. Add lanes to connect them.`,
        );
    }
  }

  // Pass 1: create every node.
  for (const [i, n] of spec.nodes.entries()) at(`nodes[${i}]`, () => {
    switch (n.type) {
      case 'crew':
        break;
      case 'track': {
        const t = sim.track({ id: n.id, path: buildPath(n.path), speed: n.speed, spacing: n.spacing, curveSpacing: n.curveSpacing, width: n.width, policy: n.policy, style: n.style, supports: n.supports, mergePolicy: n.mergePolicy, mergeWeight: n.mergeWeight, mergePriority: n.mergePriority });
        nodes.set(n.id, t);
        out.tracks.push(t);
        break;
      }
      case 'station': {
        const pt = n.processTime;
        const st = new Station(sim, {
          id: n.id,
          position: vec3(...n.position),
          yaw: (n.yaw ?? 0) * DEG,
          capacity: n.capacity,
          processTime: () => sample(pt, sim.rng),
          slotPitch: n.slotPitch,
          columns: n.columns,
          operator: n.operator,
          operatorAt: n.operatorAt,
          crew: n.crew ? crews.get(n.crew) : undefined,
          crewPriority: n.crewPriority,
          crewSkill: n.crewSkill,
        });
        nodes.set(n.id, st);
        out.stations.push(st);
        break;
      }
      case 'aisle': {
        const a = new StorageAisle(sim, {
          id: n.id,
          position: vec3(...n.position),
          yaw: (n.yaw ?? 0) * DEG,
          levels: n.levels,
          bays: n.bays,
          depth: n.depth,
          lifts: n.lifts,
          liftLoads: n.liftLoads,
          bayPitch: n.bayPitch,
          levelHeight: n.levelHeight,
          firstLevel: n.firstLevel,
          transferHeight: n.transferHeight,
          slotDepth: n.slotDepth,
          frontLength: n.frontLength,
          bufferCapacity: n.bufferCapacity,
          queueCapacity: n.queueCapacity,
          shuttle: n.shuttle,
          lift: n.lift,
          policy: pol('storage', n.id, n.policy),
        });
        nodes.set(n.id, a);
        out.aisles.push(a);
        break;
      }
      case 'sink':
        nodes.set(n.id, new Sink(sim, { id: n.id, position: n.position ? vec3(...n.position) : undefined }));
        break;
      case 'source':
        break; // after outputs exist
      case 'sorter': {
        const so = new LoopSorter(sim, { id: n.id, path: buildPath(n.path), carriers: n.carriers, pitch: n.pitch, speed: n.speed, style: n.style, maxLaps: n.maxLaps, policy: pol('sorter', n.id, n.policy) });
        nodes.set(n.id, so);
        for (const i of n.inducts) nodes.set(i.id, so.addInduct(i));
        later.push(wherever(() => {
          for (const c of n.chutes) so.addChute({ at: c.at, node: node(c.to), reject: c.reject });
        }));
        out.equipment.push(so);
        break;
      }
      case 'workstation': {
        const pt = n.pickTime;
        const ws = new Workstation(sim, {
          id: n.id,
          ...pos(n),
          orderPorts: n.orderPorts,
          holdSource: n.holdSource,
          maxHold: n.maxHold,
          sourcePorts: n.sourcePorts,
          pickTime: pt === undefined ? undefined : () => sample(pt, sim.rng),
          operator: n.operator,
          operatorAt: n.operatorAt,
        });
        nodes.set(ws.sourcePort.id, ws.sourcePort);
        nodes.set(ws.orderPort.id, ws.orderPort);
        later.push(wherever(() => {
          if (n.sourceOutput) ws.sourceOutput = node(n.sourceOutput);
          if (n.orderOutput) ws.orderOutput = node(n.orderOutput);
        }));
        out.equipment.push(ws);
        break;
      }
      case 'fleet': {
        const waypoints = Object.fromEntries(Object.entries(n.waypoints).map(([k, v]) => [k, vec3(...v)]));
        const f = new Fleet(sim, { id: n.id, kind: n.kind, vehicles: n.vehicles, speed: n.speed, handlingTime: n.handlingTime, patience: n.patience, traffic: n.traffic, waypoints, lanes: n.lanes, homes: n.homes, carry: n.carry, policy: pol<FleetPolicy>('fleet', n.id, n.policy) });
        nodes.set(n.id, f);
        for (const pk of n.pickups) nodes.set(pk.id, f.addPickup(pk));
        later.push(wherever(() => {
          for (const d of n.dropoffs) nodes.set(d.id, f.addDropoff({ id: d.id, at: d.at, output: node(d.output), place: d.place }));
        }));
        out.equipment.push(f);
        break;
      }
      case 'palletizer': {
        const pz = new Palletizer(sim, { id: n.id, ...pos(n), perLayer: n.perLayer, layers: n.layers, cycleTime: n.cycleTime, pallet: n.pallet ? loadInit(n.pallet) : undefined, overhang: n.overhang });
        nodes.set(n.id, pz);
        later.push(wherever(() => {
          if (n.output) pz.output = node(n.output);
        }));
        out.equipment.push(pz);
        break;
      }
      case 'depalletizer': {
        const cs = n.case;
        const dz = new Depalletizer(sim, { id: n.id, ...pos(n), cycleTime: n.cycleTime, cases: n.cases, make: cs ? () => loadInit(cs, sim) : undefined });
        nodes.set(n.id, dz);
        later.push(wherever(() => {
          if (n.output) dz.output = node(n.output);
          if (n.palletOutput) dz.palletOutput = node(n.palletOutput);
        }));
        out.equipment.push(dz);
        break;
      }
      case 'dock': {
        const iv = n.interval;
        const dk = new TruckDock(sim, {
          id: n.id,
          ...pos(n),
          mode: n.mode,
          interval: iv,
          firstAt: n.firstAt,
          capacity: n.capacity,
          handlingTime: n.handlingTime,
          make: n.load ? () => loadInit(n.load, sim) : undefined,
          maxDwell: n.maxDwell,
          maneuverTime: n.maneuverTime,
          unloadTo: n.unloadTo,
          trailer: n.trailer,
        });
        nodes.set(n.id, dk);
        later.push(wherever(() => {
          if (n.output) dk.output = node(n.output);
        }));
        out.equipment.push(dk);
        break;
      }
    }
  });

  // Pass 2: connections, sources, stock.
  for (const f of later) at(f.where, f);
  for (const [i, n] of spec.nodes.entries()) at(`nodes[${i}]`, () => {
    if (n.type === 'track' && n.exits) (nodes.get(n.id) as Track).connect(...n.exits.map((e) => nodes.get(e)!));
    if (n.type === 'station' && n.output) (nodes.get(n.id) as Station).output = nodes.get(n.output);
    if (n.type === 'aisle') {
      const a = nodes.get(n.id) as StorageAisle;
      if (n.output) a.output = nodes.get(n.output);
      if (n.fill) {
        const count = n.fill.count ?? Math.floor((n.fill.share ?? 0) * a.slotCount);
        const skus = n.fill.skus ?? Math.max(1, count);
        const base = loadInit(n.fill.load);
        // Every SKU gets at least one tote before any gets a second.
        a.fill(Math.min(count, a.slotCount), (i) => ({ kind: 'tote', ...base, data: { ...base.data, sku: skuName(i % skus) } }));
      }
    }
    if (n.type === 'source') {
      const profile = n.rate !== undefined ? new RateProfile(n.rate) : null;
      const interval = n.interval;
      const src = new Source(sim, {
        id: n.id,
        output: nodes.get(n.output)!,
        limit: n.limit,
        interval: profile ? (s, rng) => profile.next(s.time, rng) - s.time : (_s, rng) => sample(interval!, rng),
        make: (_s, _i, rng) => loadInit(n.load, sim, rng),
      });
      nodes.set(n.id, src as unknown as FlowNode);
    }
  });

  // Demand.
  for (const [i, d] of (spec.demand ?? []).entries()) at(`demand[${i}]`, () => {
    const releaseId = d.id ? `${d.id}.release` : 'release';
    const release = new PickRelease(sim, {
      id: releaseId,
      storage: d.release.from.map((id) => nodes.get(id) as StorageAisle),
      stations: d.release.to.map((id) => nodes.get(id) as Station),
      wip: d.release.wip,
      returnTo: d.release.returnTo,
      ...(d.release.aisleChoice !== undefined ? { aisleChoice: d.release.aisleChoice } : {}),
      policy: pol('release', releaseId, d.release.policy),
    });
    const stream = new OrderStream(sim, {
      id: d.id ?? 'orders',
      rate: d.rate,
      lines: d.lines,
      skus: d.skus,
      onOrder: (o: Order) => release.add(o),
    });
    out.releases.push(release);
    out.orders.push(stream);
  });

  // Failures.
  const f = failures(sim);
  for (const [i, x] of (spec.failures ?? []).entries())
    at(`failures[${i}]`, () => {
      if (x.at !== undefined) f.schedule(x.target, x.at, x.duration);
      else f.random(x.target, { mtbf: x.mtbf!, mttr: x.mttr! });
    });

  out.kpis = (spec.kpis ?? []).map((k) => kpiDef(k, nodes));
  return out;
}

/** Turn a KPI spec into a function of the simulation. */
export function kpiDef(k: KpiSpec, nodes: Map<string, FlowNode>): KpiDef {
  if (k.count !== undefined) return { name: k.name, unit: 'count', value: (s) => s.metrics.count(k.count!) };
  if (k.rate !== undefined) return { name: k.name, unit: 'perHour', value: (s) => (s.time > 0 ? (s.metrics.count(k.rate!) * 3600) / s.time : 0) };
  if (k.mean !== undefined) return { name: k.name, value: (s) => s.metrics.stat(k.mean!).mean };
  const [id, part, idx] = k.utilisation!.split('/');
  return {
    name: k.name,
    unit: 'percent',
    value: (s) => {
      const n = nodes.get(id!) ?? s.node(id!);
      if (n instanceof Station) return n.utilisation();
      const busy = n as Partial<BusySource> | undefined;
      if (busy?.busyTimes && s.time > 0) {
        // One part ("<fleet>/vehicle/<i>") or, for the whole node, the mean over its parts.
        let total = 0;
        let count = 0;
        for (const [key, t] of busy.busyTimes(s.time)) {
          if (part === undefined || key === k.utilisation) {
            total += t;
            count++;
          }
        }
        return count ? total / count / s.time : 0;
      }
      if (n instanceof StorageAisle) {
        if (part === 'shuttle') return n.shuttleUtilisation(Number(idx));
        if (part === 'lift') return n.liftUtilisation(Number(idx));
        let t = 0;
        for (let i = 0; i < n.liftCount; i++) t += n.liftUtilisation(i);
        return t / n.liftCount;
      }
      return 0;
    },
  };
}

/** A seekable timeline for a scenario (seed and dt from the scenario unless overridden). */
export function scenarioTimeline(input: unknown, opts: TimelineOptions = {}): Timeline<BuiltScenario> {
  const spec = assertScenario(input);
  return new Timeline((sim) => buildScenario(sim, spec), { seed: spec.seed, dt: spec.dt, streams: spec.streams, ...opts });
}

/**
 * Build and run a scenario headless. Like the other entry points, a misspelt
 * option (`durration`) is an error, and the duration must be > 0 and at most
 * SCENARIO_LIMITS.maxDuration (30 days). To build without running, use
 * `buildScenario(new Simulation(...), spec)`.
 */
export function runScenario(input: unknown, opts: SimulationOptions & { duration?: number } = {}): { sim: Simulation; built: BuiltScenario } {
  assertKnownKeys(opts, [...SIM_OPTIONS, 'duration'], 'runScenario');
  checkDuration(opts?.duration, 'runScenario');
  const spec = assertScenario(input);
  const { duration, ...simOpts } = opts;
  const sim = new Simulation({ seed: spec.seed, dt: spec.dt, streams: spec.streams, ...simOpts });
  const built = buildScenario(sim, spec);
  sim.run(duration ?? spec.duration ?? 3600);
  return { sim, built };
}
