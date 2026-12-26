// The moving parts of equipment in a WorkerTimeline's snapshots: what FlowView's
// renderers (and its hover text) read from the nodes every frame. The worker
// writes them into a Float64 section of each snapshot; the main thread puts
// them, interpolated, on the nodes of the scenario it built for drawing. Both
// sides lay the section out from the same scenario, node by node in build
// order. Internal: not part of the API.
import type { FlowNode, Load } from '../core/load.js';
import { BusyTracker } from '../core/metrics.js';
import type { Simulation } from '../core/simulation.js';
import { Crew, type CrewMember, type CrewTask } from '../core/equipment/crew.js';
import { TruckDock } from '../core/equipment/dock.js';
import { Fleet, type Vehicle, type VehicleState } from '../core/equipment/fleet.js';
import { LoopSorter } from '../core/equipment/sorter.js';
import { StorageAisle } from '../core/equipment/storage.js';
import { WorkstationPort } from '../core/equipment/workstation.js';
import { nodeKinds } from '../scenario/kinds.js';

/** What the main thread offers the parts it puts state on. */
export interface EquipmentContext {
  /** The load on show with this id. */
  load(id: number): Load | undefined;
  /** The loads on show whose holder has this id, in record order. */
  held(id: string): readonly Load[];
  /** Changes whenever a different picture is shown (for caches). */
  readonly stamp: number;
}

/** Puts one part's state at `alpha` between snapshot sections `a` (null: `b` exactly) and `b`. */
type Apply = (a: Float64Array | null, b: Float64Array, o: number, alpha: number) => void;

interface Part {
  /** Float64 words. */
  size: number;
  write(node: FlowNode, sim: Simulation, f: Float64Array, o: number): void;
  bind(node: FlowNode, ctx: EquipmentContext, nodes: readonly FlowNode[]): Apply;
}

/** Positions and other quantities: a straight line from `a` to `b`. */
const mix = (a: Float64Array | null, b: Float64Array, i: number, t: number): number => (a ? a[i]! + (b[i]! - a[i]!) * t : b[i]!);
/** States, flags and counts: `a`'s until `b` is reached (they change at a step, not between). */
const pick = (a: Float64Array | null, b: Float64Array, i: number): number => (a ? a[i]! : b[i]!);
/** A heading, the short way round. */
function heading(a: Float64Array | null, b: Float64Array, i: number, t: number): number {
  if (!a) return b[i]!;
  const d = b[i]! - a[i]!;
  return a[i]! + (d - 2 * Math.PI * Math.round(d / (2 * Math.PI))) * t;
}

/** Give a node its own read-only value for `key`, in place of its field or getter. */
function shadow<T>(obj: object, key: string, get: () => T): void {
  Object.defineProperty(obj, key, { configurable: true, enumerable: true, get });
}

const VEHICLE_STATES: readonly VehicleState[] = ['idle', 'toPickup', 'loading', 'toDropoff', 'unloading', 'parking'];
const MEMBER_STATES: readonly CrewMember['state'][] = ['idle', 'walking', 'working', 'break', 'off'];
const LIFT_ROLES = ['both', 'in', 'out'] as const;
const FLAG_KEYS = ['open', 'blocked', 'running', 'docked'] as const;
const ARRAY_KEYS = ['loads', 'stack'] as const;

type Loose = Record<string, unknown>;

/** Loads held, and how many: a node's `loads` or `stack` (hover text, and which models animate, read their length). */
function heldPart(key: string): Part {
  return {
    size: 1,
    write: (node, _sim, f, o) => void (f[o] = ((node as unknown as Loose)[key] as unknown[]).length),
    bind(node, ctx) {
      let n = ((node as unknown as Loose)[key] as unknown[]).length;
      let list: Load[] = [];
      let stamp = NaN;
      let count = -1;
      shadow(node, key, () => {
        if (stamp !== ctx.stamp || count !== n) {
          stamp = ctx.stamp;
          count = n;
          // The loads on show it holds; as many places as the worker's node has (a load it holds without placing it has none on show).
          list = ctx.held(node.id).slice(0, n);
          list.length = n;
        }
        return list;
      });
      return (a, b, o) => void (n = pick(a, b, o));
    },
  };
}

const occupancyPart: Part = {
  size: 1,
  write: (node, _sim, f, o) => void (f[o] = (node as unknown as { occupancy: number }).occupancy),
  bind(node) {
    let v = (node as unknown as { occupancy: number }).occupancy;
    shadow(node, 'occupancy', () => v);
    return (a, b, o) => void (v = pick(a, b, o));
  },
};

/** Busy time and utilisation (model animations and hover text). */
const busyPart: Part = {
  size: 2,
  write(node, sim, f, o) {
    const busy = (node as unknown as { busy: BusyTracker }).busy;
    f[o] = busy.busyTime(sim.time);
    f[o + 1] = busy.utilisation(sim.time);
  },
  bind(node) {
    const busy = (node as unknown as { busy: BusyTracker }).busy;
    const at = (node as unknown as { sim?: Simulation }).sim?.time ?? 0;
    let time = busy.busyTime(at);
    let util = busy.utilisation(at);
    busy.busyTime = () => time;
    busy.utilisation = () => util;
    return (a, b, o, t) => {
      time = mix(a, b, o, t);
      util = mix(a, b, o + 1, t);
    };
  },
};

function flagsPart(keys: readonly string[]): Part {
  return {
    size: 1,
    write(node, _sim, f, o) {
      let bits = 0;
      keys.forEach((k, i) => {
        if ((node as unknown as Loose)[k]) bits |= 1 << i;
      });
      f[o] = bits;
    },
    bind(node) {
      // Fields or getters: either way the node gets its own getter.
      const values = keys.map((k) => (node as unknown as Loose)[k] as boolean);
      keys.forEach((k, i) => shadow(node, k, () => values[i]));
      return (a, b, o) => {
        const bits = pick(a, b, o);
        for (let i = 0; i < keys.length; i++) values[i] = (bits & (1 << i)) !== 0;
      };
    },
  };
}

/** Each vehicle: position, heading, state, down, waypoint and carried load. */
function fleetPart(f: Fleet): Part {
  const n = f.vehicles.length;
  const W = 8;
  return {
    size: n * W,
    write(node, _sim, out, o) {
      const vs = (node as Fleet).vehicles;
      for (let i = 0; i < n; i++) {
        const v = vs[i]!;
        const k = o + i * W;
        out[k] = v.pos.x;
        out[k + 1] = v.pos.y;
        out[k + 2] = v.pos.z;
        out[k + 3] = v.yaw;
        out[k + 4] = VEHICLE_STATES.indexOf(v.state);
        out[k + 5] = v.down ? 1 : 0;
        out[k + 6] = v.node;
        out[k + 7] = v.load ? v.load.id : -1;
      }
    },
    bind(node, ctx) {
      const vs = (node as Fleet).vehicles as (Vehicle & { pos: { x: number; y: number; z: number } })[];
      // The carried load is looked up only when asked for (nothing draws from it; a search per vehicle per frame would cost).
      const carried = vs.map(() => -1);
      vs.forEach((v, i) => shadow(v, 'load', () => (carried[i]! > 0 ? (ctx.load(carried[i]!) ?? null) : null)));
      return (a, b, o, t) => {
        for (let i = 0; i < n; i++) {
          const v = vs[i]!;
          const k = o + i * W;
          v.pos.x = mix(a, b, k, t);
          v.pos.y = mix(a, b, k + 1, t);
          v.pos.z = mix(a, b, k + 2, t);
          v.yaw = heading(a, b, k + 3, t);
          v.state = VEHICLE_STATES[pick(a, b, k + 4)] ?? 'idle';
          v.down = pick(a, b, k + 5) === 1;
          v.node = pick(a, b, k + 6);
          carried[i] = pick(a, b, k + 7);
        }
      };
    },
  };
}

/** Each person: position, heading, state, who asked for them (a node, by build order) and metres walked. */
function crewPart(c: Crew, index: Map<string, number>): Part {
  const n = c.members.length;
  const W = 7;
  return {
    size: n * W,
    write(node, _sim, out, o) {
      const ms = (node as Crew).members;
      for (let i = 0; i < n; i++) {
        const m = ms[i]!;
        const k = o + i * W;
        out[k] = m.pos.x;
        out[k + 1] = m.pos.y;
        out[k + 2] = m.pos.z;
        out[k + 3] = m.yaw;
        out[k + 4] = MEMBER_STATES.indexOf(m.state);
        // -1: no task; -2: a task for something that is not a node.
        out[k + 5] = m.task ? (m.task.from !== undefined ? (index.get(m.task.from) ?? -2) : -2) : -1;
        out[k + 6] = m.walked;
      }
    },
    bind(node, _ctx, nodes) {
      const ms = (node as Crew).members as CrewMember[];
      // A stand-in task per person: the view only asks who it is for.
      const tasks: CrewTask[] = ms.map((m) => ({ at: m.pos, work: 0 }));
      return (a, b, o, t) => {
        for (let i = 0; i < n; i++) {
          const m = ms[i]!;
          const k = o + i * W;
          m.pos.x = mix(a, b, k, t);
          m.pos.y = mix(a, b, k + 1, t);
          m.pos.z = mix(a, b, k + 2, t);
          m.yaw = heading(a, b, k + 3, t);
          m.state = MEMBER_STATES[pick(a, b, k + 4)] ?? 'idle';
          const from = pick(a, b, k + 5);
          if (from === -1) m.task = null;
          else {
            const task = tasks[i]!;
            task.from = from >= 0 ? nodes[from]?.id : undefined;
            m.task = task;
          }
          m.walked = mix(a, b, k + 6, t);
        }
      };
    },
  };
}

/** Where the carriers are round the loop. */
function sorterPart(s: LoopSorter): Part {
  const len = s.length;
  return {
    size: 1,
    write: (node, _sim, f, o) => void (f[o] = (node as unknown as { offset: number }).offset),
    bind(node) {
      const n = node as unknown as { offset: number };
      return (a, b, o, t) => {
        if (!a) n.offset = b[o]!;
        else {
          // Forward round the loop, past its end if need be.
          const d = (((b[o]! - a[o]!) % len) + len) % len;
          n.offset = (a[o]! + d * t) % len;
        }
      };
    },
  };
}

/**
 * Each level's shuttle, each lift (height, role, down, utilisation) and the stock count; with shuttles that serve
 * several levels also each shuttle (x, height, z, level) and the shuttle lift's height (`shuttleStates`, `shuttleLiftState`).
 */
function aislePart(s: StorageAisle): Part {
  const shuttles = s.shuttlePositions().length;
  const lifts = s.liftStates().length;
  // (both sides build the aisle from the same scenario, so they agree on these)
  const units = s.shuttleBands ? s.shuttleStates().length : 0;
  const cl = s.shuttleLiftState() ? 1 : 0;
  const base = shuttles + lifts * 4 + 1;
  return {
    size: base + units * 4 + cl,
    write(node, _sim, f, o) {
      const aisle = node as StorageAisle;
      const xs = aisle.shuttlePositions();
      for (let i = 0; i < shuttles; i++) f[o + i] = xs[i]!;
      const ls = aisle.liftStates();
      for (let i = 0; i < lifts; i++) {
        const k = o + shuttles + i * 4;
        f[k] = ls[i]!.y;
        f[k + 1] = LIFT_ROLES.indexOf(ls[i]!.role as (typeof LIFT_ROLES)[number]);
        f[k + 2] = ls[i]!.down ? 1 : 0;
        f[k + 3] = aisle.liftUtilisation(i);
      }
      f[o + shuttles + lifts * 4] = aisle.stored;
      if (!units) return;
      const ss = aisle.shuttleStates();
      for (let i = 0; i < units; i++) {
        const k = o + base + i * 4, u = ss[i]!;
        f[k] = u.x;
        f[k + 1] = u.y;
        f[k + 2] = u.z;
        f[k + 3] = u.level;
      }
      if (cl) f[o + base + units * 4] = aisle.shuttleLiftState()!.y;
    },
    bind(node) {
      const aisle = node as StorageAisle;
      const xs = aisle.shuttlePositions().slice();
      const ls = aisle.liftStates().map((l) => ({ ...l }));
      const util = ls.map((_, i) => aisle.liftUtilisation(i));
      let stored = aisle.stored;
      const self = aisle as unknown as Loose;
      // The view asks for fresh arrays each frame; it gets the same ones, refilled.
      self.shuttlePositions = () => xs;
      self.liftStates = () => ls;
      self.liftUtilisation = (i: number) => util[i] ?? 0;
      shadow(aisle, 'stored', () => stored);
      const ss = aisle.shuttleStates().map((u) => ({ ...u }));
      const sl = aisle.shuttleLiftState();
      const lift = sl && { ...sl };
      if (units) self.shuttleStates = () => ss;
      if (cl) self.shuttleLiftState = () => lift;
      return (a, b, o, t) => {
        for (let i = 0; i < units; i++) {
          const k = o + base + i * 4, u = ss[i]!;
          u.x = mix(a, b, k, t);
          u.y = mix(a, b, k + 1, t);
          u.z = mix(a, b, k + 2, t);
          u.level = pick(a, b, k + 3);
        }
        if (lift) lift.y = mix(a, b, o + base + units * 4, t);
        for (let i = 0; i < shuttles; i++) xs[i] = mix(a, b, o + i, t);
        for (let i = 0; i < lifts; i++) {
          const k = o + shuttles + i * 4;
          const l = ls[i]!;
          l.y = mix(a, b, k, t);
          l.role = LIFT_ROLES[pick(a, b, k + 1)] ?? 'both';
          l.down = pick(a, b, k + 2) === 1;
          util[i] = mix(a, b, k + 3, t);
        }
        stored = pick(a, b, o + shuttles + lifts * 4);
      };
    },
  };
}


const dockPart: Part = {
  size: 1,
  write: (node, _sim, f, o) => void (f[o] = (node as TruckDock).truckPosition),
  bind: (node) => (a, b, o, t) => void ((node as TruckDock).truckPosition = mix(a, b, o, t)),
};

/** A workstation's operator (or robot arm) is picking: drawn on its source port. */
const pickingPart: Part = {
  size: 1,
  write: (node, _sim, f, o) => void (f[o] = (node as WorkstationPort).station.picking ? 1 : 0),
  bind(node) {
    let v = (node as WorkstationPort).station.picking;
    shadow((node as WorkstationPort).station, 'picking', () => v);
    return (a, b, o) => void (v = pick(a, b, o) === 1);
  },
};

/** The parts of one node, by what it has. */
function partsOf(node: FlowNode, index: Map<string, number>): Part[] {
  const n = node as unknown as Loose;
  const parts: Part[] = [];
  for (const k of ARRAY_KEYS) if (Array.isArray(n[k])) parts.push(heldPart(k));
  if (typeof n.occupancy === 'number') parts.push(occupancyPart);
  if (n.busy instanceof BusyTracker) parts.push(busyPart);
  const flags = FLAG_KEYS.filter((k) => typeof n[k] === 'boolean');
  if (flags.length) parts.push(flagsPart(flags));
  if (node instanceof Fleet) parts.push(fleetPart(node));
  if (node instanceof Crew) parts.push(crewPart(node, index));
  if (node instanceof LoopSorter) parts.push(sorterPart(node));
  if (node instanceof StorageAisle) parts.push(aislePart(node));
  if (node instanceof TruckDock) parts.push(dockPart);
  if (node instanceof WorkstationPort && node.role === 'source') parts.push(pickingPart);
  // Registered node types (openflow3d/equipment-extra) say what moves themselves.
  for (const k of nodeKinds()) {
    const p = k.live?.(node);
    if (p) parts.push({ size: p.size, write: (nd, _sim, f, o) => p.write(nd, f, o), bind: (nd) => p.bind(nd) });
  }
  // Tracks have only the generic parts (held loads, blocked, running): their belts are drawn still.
  return parts;
}

interface Entry {
  index: number;
  id: string;
  part: Part;
  offset: number;
}

/**
 * Where each node's moving parts go in a snapshot's Float64 section. Laid out
 * from one run of the scenario; any run of the same scenario has the same
 * layout (nodes are built in the same order).
 */
export class EquipmentLayout {
  /** Float64 words per snapshot. */
  readonly words: number;
  private readonly entries: Entry[] = [];
  private readonly ids: string[];
  private nodesOf = new WeakMap<Simulation, FlowNode[]>();

  constructor(sim: Simulation) {
    const nodes = [...sim.nodes];
    this.ids = nodes.map((n) => n.id);
    const index = new Map(this.ids.map((id, i) => [id, i]));
    let offset = 0;
    nodes.forEach((node, i) => {
      for (const part of partsOf(node, index)) {
        this.entries.push({ index: i, id: node.id, part, offset });
        offset += part.size;
      }
    });
    this.words = offset;
  }

  private nodes(sim: Simulation): FlowNode[] {
    let nodes = this.nodesOf.get(sim);
    if (!nodes) {
      nodes = [...sim.nodes];
      if (nodes.length !== this.ids.length || nodes.some((n, i) => n.id !== this.ids[i])) throw new Error('WorkerTimeline: the rebuilt run has other nodes than the first; the scenario must build the same nodes every time');
      this.nodesOf.set(sim, nodes);
    }
    return nodes;
  }

  /** Write `sim`'s state (worker side). `f` holds at least `words`. */
  write(sim: Simulation, f: Float64Array): void {
    const nodes = this.nodes(sim);
    for (const e of this.entries) e.part.write(nodes[e.index]!, sim, f, e.offset);
  }

  /**
   * Make `sim`'s nodes (built for drawing, never stepped) show the state in
   * snapshot sections: call the result with `a` (null: `b` exactly), `b` and
   * how far between them.
   */
  bind(sim: Simulation, ctx: EquipmentContext): (a: Float64Array | null, b: Float64Array, alpha: number) => void {
    const nodes = this.nodes(sim);
    const applies = this.entries.map((e) => ({ apply: e.part.bind(nodes[e.index]!, ctx, nodes), offset: e.offset }));
    return (a, b, alpha) => {
      for (const x of applies) x.apply(a, b, x.offset, alpha);
    };
  }
}
