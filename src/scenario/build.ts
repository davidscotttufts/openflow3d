import { DEG, vec3 } from '../core/math.js';
import { type Order, OrderStream, PickRelease, RateProfile, skuName } from '../core/demand.js';
import { sample } from '../core/dist.js';
import { Sink } from '../core/equipment/sink.js';
import { Source } from '../core/equipment/source.js';
import { Station } from '../core/equipment/station.js';
import { StorageAisle } from '../core/equipment/storage.js';
import type { KpiDef } from '../core/export.js';
import { failures } from '../core/failures.js';
import type { FlowNode, LoadInit } from '../core/load.js';
import { Path } from '../core/path.js';
import { Simulation, type SimulationOptions } from '../core/simulation.js';
import { Timeline, type TimelineOptions } from '../core/timeline.js';
import type { Track } from '../core/track.js';
import type { KpiSpec, LoadSpec, PathSpec, ScenarioSpec } from './spec.js';
import { assertScenario } from './validate.js';

/** What building a scenario gives back. */
export interface BuiltScenario {
  spec: ScenarioSpec;
  nodes: Map<string, FlowNode>;
  tracks: Track[];
  stations: Station[];
  aisles: StorageAisle[];
  releases: PickRelease[];
  orders: OrderStream[];
  /** The scenario's KPIs, ready to evaluate or record. */
  kpis: KpiDef[];
}

export function buildPath(p: PathSpec): Path {
  const b = Path.from(vec3(...p.start), p.heading ?? 0);
  for (const seg of p.segments) {
    if ('straight' in seg) b.straight(seg.straight);
    else if ('arc' in seg) b.arc(seg.arc[0], seg.arc[1]);
    else if ('climb' in seg) b.climb(seg.climb[0], seg.climb[1]);
    else b.to(vec3(...seg.to));
  }
  return b.build();
}

function loadInit(l: LoadSpec | undefined): LoadInit {
  if (!l) return {};
  const color = typeof l.color === 'string' ? Number.parseInt(l.color.slice(1), 16) : l.color;
  return { kind: l.kind, length: l.length, width: l.width, height: l.height, dest: l.dest, color, data: l.data ? { ...l.data } : undefined };
}

/** Build a validated scenario into a simulation. Throws a ScenarioError if it is invalid. */
export function buildScenario(sim: Simulation, input: unknown): BuiltScenario {
  const spec = assertScenario(input);
  const nodes = new Map<string, FlowNode>();
  const out: BuiltScenario = { spec, nodes, tracks: [], stations: [], aisles: [], releases: [], orders: [], kpis: [] };

  // Pass 1: create every node.
  for (const n of spec.nodes) {
    switch (n.type) {
      case 'track': {
        const t = sim.track({ id: n.id, path: buildPath(n.path), speed: n.speed, spacing: n.spacing, width: n.width, policy: n.policy });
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
          bayPitch: n.bayPitch,
          levelHeight: n.levelHeight,
          firstLevel: n.firstLevel,
          transferHeight: n.transferHeight,
          shuttle: n.shuttle,
          lift: n.lift,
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
    }
  }

  // Pass 2: connections, sources, stock.
  for (const n of spec.nodes) {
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
        interval: profile ? (s) => profile.next(s.time, s.rng) - s.time : (s) => sample(interval!, s.rng),
        make: () => loadInit(n.load),
      });
      nodes.set(n.id, src as unknown as FlowNode);
    }
  }

  // Demand.
  for (const d of spec.demand ?? []) {
    const release = new PickRelease(sim, {
      id: d.id ? `${d.id}.release` : 'release',
      storage: d.release.from.map((id) => nodes.get(id) as StorageAisle),
      stations: d.release.to.map((id) => nodes.get(id) as Station),
      wip: d.release.wip,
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
  }

  // Failures.
  const f = failures(sim);
  for (const x of spec.failures ?? []) {
    if (x.at !== undefined) f.schedule(x.target, x.at, x.duration);
    else f.random(x.target, { mtbf: x.mtbf!, mttr: x.mttr! });
  }

  out.kpis = (spec.kpis ?? []).map((k) => kpiDef(k, nodes));
  return out;
}

/** Turn a KPI spec into a function of the simulation. */
export function kpiDef(k: KpiSpec, nodes: Map<string, FlowNode>): KpiDef {
  if (k.count !== undefined) return { name: k.name, value: (s) => s.metrics.count(k.count!) };
  if (k.rate !== undefined) return { name: k.name, value: (s) => (s.time > 0 ? (s.metrics.count(k.rate!) * 3600) / s.time : 0) };
  if (k.mean !== undefined) return { name: k.name, value: (s) => s.metrics.stat(k.mean!).mean };
  const [id, part, idx] = k.utilisation!.split('/');
  return {
    name: k.name,
    value: (s) => {
      const n = nodes.get(id!) ?? s.node(id!);
      if (n instanceof Station) return n.utilisation();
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
  return new Timeline((sim) => buildScenario(sim, spec), { seed: spec.seed, dt: spec.dt, ...opts });
}

/** Build and run a scenario headless. */
export function runScenario(input: unknown, opts: SimulationOptions & { duration?: number } = {}): { sim: Simulation; built: BuiltScenario } {
  const spec = assertScenario(input);
  const sim = new Simulation({ seed: spec.seed, dt: spec.dt, ...opts });
  const built = buildScenario(sim, spec);
  sim.run(opts.duration ?? spec.duration ?? 3600);
  return { sim, built };
}
