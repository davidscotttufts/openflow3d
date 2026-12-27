// Builds a scenario that has already been validated into a simulation. The
// checked entry points (buildScenario, scenarioTimeline, runScenario) are in
// build.ts; they validate and then call this. The page scripts import this
// module, not build.ts, so the validator stays out of them.
import { DEG, vec3 } from '../core/math.js';
import { type Order, OrderStream, PickRelease, RateProfile, skuName } from '../core/demand.js';
import { sample } from '../core/dist.js';
import { Sink } from '../core/equipment/sink.js';
import { Source } from '../core/equipment/source.js';
import { Station } from '../core/equipment/station.js';
import { Crew, type CrewOptions } from '../core/equipment/crew.js';
import { StorageAisle } from '../core/equipment/storage.js';
import { LoopSorter } from '../core/equipment/sorter.js';
import { Workstation } from '../core/equipment/workstation.js';
import { Fleet, type FleetOptions, type FleetPolicy } from '../core/equipment/fleet.js';
import { type PolicyKind, type PolicyRef, makePolicy } from '../core/policy.js';
import '../core/policies.js';
import { Depalletizer, Palletizer } from '../core/equipment/palletizer.js';
import { TruckDock, type TruckDockOptions } from '../core/equipment/dock.js';
import { VerticalLift } from '../core/equipment/lift.js';
import type { KpiDef } from '../core/export.js';
import { failures } from '../core/failures.js';
import type { BusySource, FlowNode, LoadInit } from '../core/load.js';
import { Path } from '../core/path.js';
import type { Rng } from '../core/rng.js';
import type { Simulation } from '../core/simulation.js';
import { Timeline, type TimelineOptions } from '../core/timeline.js';
import type { Track } from '../core/track.js';
import type { KpiSpec, LiftSpec, LoadSpec, PathSpec, ScenarioSpec } from './spec.js';
import { ScenarioError } from './error.js';
import { buildPath } from './build-path.js';
import { nodeKind } from './kinds.js';
import { LIFT_GROUPS } from './limits.js';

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
   * between the parts, through anything in the way). `buildScenario` fills
   * it; `assembleScenario` leaves it empty.
   */
  warnings: string[];
}

export function loadInit(l: LoadSpec | undefined, sim?: Simulation, rng?: Rng): LoadInit {
  if (!l) return {};
  const color = typeof l.color === 'string' ? Number.parseInt(l.color.slice(1), 16) : l.color;
  const one = (d: string | string[]) => (Array.isArray(d) ? (sim ? (rng ?? sim.rng).pick(d) : d[0]!) : d);
  const dest = l.dest && one(l.dest);
  const init: LoadInit = { kind: l.kind, length: l.length, width: l.width, height: l.height, dest, route: l.route?.map(one), color, data: l.data ? structuredClone(l.data) : undefined };
  // Leave out what the spec doesn't set, so equipment defaults (a palletizer's 1.2 × 0.8 m "pallet") still apply.
  for (const k of Object.keys(init) as (keyof LoadInit)[]) if (init[k] === undefined) delete init[k];
  return init;
}

/** Options for `buildScenario`. */
export interface BuildOptions {
  /**
   * A policy object for a piece of equipment, by its kind and id (order release:
   * `"<orders id>.release"`, or `"release"`). Takes precedence over the scenario's
   * `policy`; return undefined to keep it. For policies that can't be named in a
   * file, such as a `DecisionDriver`'s.
   */
  policy?: (kind: PolicyKind, id: string) => object | undefined;
  /** Makes a truck dock in place of the plain one, from the options it would get; return undefined for the plain one. */
  dock?: (sim: Simulation, options: TruckDockOptions) => TruckDock | undefined;
  /** More options for a crew, on top of what the scenario gives. */
  crew?: (id: string) => Pick<CrewOptions, 'away' | 'hours'> | undefined;
  /** Makes a fleet in place of the plain one, likewise. */
  fleet?: (sim: Simulation, options: FleetOptions) => Fleet | undefined;
}

/**
 * Build a scenario that has already passed `validateScenario` into a
 * simulation. It does not check the scenario: an invalid one can fail in any
 * way. Throws a ScenarioError for the layout problems only building shows.
 * Library code uses `buildScenario` (build.ts), which validates first; the
 * page scripts use this, for scenarios the page builder validated, so they
 * don't carry the validator.
 */
export function assembleScenario(sim: Simulation, spec: ScenarioSpec, options: BuildOptions = {}): BuiltScenario {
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
    const c = new Crew(sim, { id: n.id, home: vec3(...n.home), size: n.size, speed: n.speed, route: n.route, returnHome: n.returnHome, shifts: n.shifts, breaks: n.breaks, fatigue: n.fatigue, learning: n.learning, skills: n.skills, walkGraph: n.walkGraph ? { waypoints: Object.fromEntries(Object.entries(n.walkGraph.waypoints).map(([k, p]) => [k, vec3(...p)])), lanes: n.walkGraph.lanes } : undefined, policy: pol('crew', n.id, n.policy), ...options.crew?.(n.id) });
    crews.set(n.id, c);
    nodes.set(n.id, c);
  }

  // Pass 1: create every node.
  for (const [i, n] of spec.nodes.entries()) at(`nodes[${i}]`, () => {
    switch (n.type) {
      case 'crew':
        break;
      case 'track': {
        // Every other field of a track node is a TrackOptions field of the same name and meaning.
        const { type: _t, exits: _e, ...o } = n;
        const t = sim.track({ ...o, path: buildPath(n.path) });
        nodes.set(n.id, t);
        out.tracks.push(t);
        break;
      }
      case 'station': {
        const pt = n.processTime;
        // The other fields of a station node are StationOptions fields of the same name and meaning.
        const { type: _t, output: _o, ...o } = n;
        const st = new Station(sim, {
          ...o,
          position: vec3(...n.position),
          yaw: (n.yaw ?? 0) * DEG,
          // A literal 0 (or { const: 0 }) stays a number, so checks can tell a queue station from one doing work.
          processTime: pt === 0 || (typeof pt === 'object' && 'const' in pt && pt.const === 0) ? 0 : () => sample(pt, sim.rng),
          crew: n.crew ? crews.get(n.crew) : undefined,
        });
        nodes.set(n.id, st);
        out.stations.push(st);
        break;
      }
      case 'aisle': {
        // The other fields of an aisle node are StorageAisleOptions fields of the same name and meaning.
        const { type: _t, output: _o, fill: _f, ...o } = n;
        const a = new StorageAisle(sim, {
          ...o,
          position: vec3(...n.position),
          yaw: (n.yaw ?? 0) * DEG,
          front: n.front?.map(({ output: _o, ...f }) => f),
          policy: pol('storage', n.id, n.policy),
        });
        nodes.set(n.id, a);
        for (const l of a.front ?? []) if (l.port) nodes.set(l.port.id, l.port);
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
          passThrough: n.passThrough,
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
        const o: FleetOptions = { id: n.id, kind: n.kind, vehicles: n.vehicles, speed: n.speed, handlingTime: n.handlingTime, patience: n.patience, traffic: n.traffic, waypoints, lanes: n.lanes, homes: n.homes, carry: n.carry, policy: pol<FleetPolicy>('fleet', n.id, n.policy) };
        const f = options.fleet?.(sim, o) ?? new Fleet(sim, o);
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
        const o: TruckDockOptions = {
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
        };
        const dk = options.dock?.(sim, o) ?? new TruckDock(sim, o);
        nodes.set(n.id, dk);
        later.push(wherever(() => {
          if (n.output) dk.output = node(n.output);
        }));
        out.equipment.push(dk);
        break;
      }
      default: {
        if ((n as { type: string }).type === 'lift') {
          // Not in the NodeSpec union, which stays as released. Level k (from 0) is "L<k + 1>"; `to` sends loads without a dest to a set level.
          const l = n as unknown as LiftSpec;
          const to = l.levels.map((v) => (v.to === undefined ? null : Number(v.to.slice(1)) - 1));
          const lf = new VerticalLift(sim, {
            id: l.id,
            ...pos(l),
            levels: l.levels.map((v) => v.height),
            carriage: l.carriage,
            speed: l.speed,
            accel: l.accel,
            transferTime: l.transferTime,
            queueCapacity: l.queueCapacity,
            boardingWait: l.boardingWait,
            ...(to.some((k) => k !== null) && { route: (load, from) => (load.dest ? null : to[from]!) }),
          });
          nodes.set(l.id, lf);
          lf.inlets.forEach((inl, k) => nodes.set(`${l.id}.L${k + 1}.in`, inl));
          later.push(wherever(() => l.levels.forEach((v, k) => v.output && lf.setOutput(k, node(v.output)))));
          break;
        }
        // A type registered from outside the core (openflow3d/equipment-extra).
        const raw = n as unknown as Record<string, unknown>;
        const k = nodeKind(raw.type);
        if (!k) throw new Error(`unknown node type "${String(raw.type)}"`);
        nodes.set(raw.id as string, k.build(sim, raw, { node: (id) => nodes.get(id), set: (id, x) => nodes.set(id, x), later: (fn) => later.push(wherever(fn)) }));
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
      n.front?.forEach((f, k) => f.output && (a.front![k]!.output = nodes.get(f.output)));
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
      // A workstation is not a node (its ports are): find it among the equipment.
      stations: d.release.to.map((id) => (nodes.get(id) ?? out.equipment.find((e) => e.id === id)) as Station),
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

  // Lifts that share traffic (src/core/lift-groups.ts, when loaded).
  if (spec.liftGroups)
    at('liftGroups', () => {
      if (!LIFT_GROUPS.build) throw new Error('lift groups are not in this script');
      LIFT_GROUPS.build(sim, spec.liftGroups!, (id) => nodes.get(id));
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
      // A workstation is equipment, not a flow node (only its ports are): look it up among the failables.
      const n = nodes.get(id!) ?? (s.failable(id!) as object | undefined) ?? s.node(id!);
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

/** A seekable timeline for a scenario that has already passed `validateScenario` (see `assembleScenario`). */
export function assembledTimeline(spec: ScenarioSpec, opts: TimelineOptions = {}): Timeline<BuiltScenario> {
  return new Timeline((sim) => assembleScenario(sim, spec), { seed: spec.seed, dt: spec.dt, streams: spec.streams, ...opts });
}
