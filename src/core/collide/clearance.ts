/**
 * Vehicles against what is around them: the bodies of moving vehicles against loads,
 * equipment and each other at an instant (`vehicleClashes`), and layout mistakes that make
 * clashes certain (`layoutProblems`). Both only read the simulation, so they never change a run.
 */
import { TruckDock } from '../equipment/dock.js';
import { Fleet, FleetPickup } from '../equipment/fleet.js';
import type { Load } from '../load.js';
import { type Pose, pose } from '../math.js';
import type { Simulation } from '../simulation.js';
import { type Placement, type Shape, box } from './shapes.js';
import { simulationWorld } from './sim.js';
import { CollisionWorld } from './world.js';

/**
 * A vehicle's body, from its position (`Vehicle.pos`) along its heading: `front` metres ahead
 * and `rear` metres behind, `width` across, `height` up. Forks and the carried load are not
 * part of it: they are meant to go under and into loads.
 */
export interface VehicleBody {
  front: number;
  rear: number;
  width: number;
  height?: number;
}

/** Counterbalance forklift: the mast 0.45 m ahead of its position, the counterweight 1.45 m behind. */
export const FORKLIFT_BODY: VehicleBody = { front: 0.45, rear: 1.45, width: 1.1, height: 2.1 };
/** A typical AMR or AGV that carries loads on its deck (centred). */
export const AMR_BODY: VehicleBody = { front: 0.5, rear: 0.5, width: 0.7, height: 0.4 };

/** Bodies by fleet kind, for fleets not given their own. */
const BY_KIND: Record<string, VehicleBody> = { forklift: FORKLIFT_BODY, amr: AMR_BODY, agv: AMR_BODY };

/** A vehicle body overlapping something, at one instant. */
export interface Clash {
  /** `<fleet>/<index>`. */
  vehicle: string;
  /** What it overlaps: `load:<id>`, `<fleet>/<index>` or an equipment body id (`<node>#<part>`). */
  with: string;
  at: { x: number; z: number };
}

export interface ClearanceOptions {
  /** Bodies by fleet id; others use their kind's (`FORKLIFT_BODY`, `AMR_BODY`). */
  bodies?: Record<string, VehicleBody>;
  /** Allowed overlap before it counts, in metres on every side. Default 0.02. */
  margin?: number;
  /**
   * The building's structure (columns, walls, racking uprights), for `layoutProblems`: none of
   * it may stand in a truck bay (the doorway, the trailer's place and the leveler inside) or a
   * vehicle lane.
   */
  structure?: { id: string; shape: Shape; at: Placement }[];
}

const bodyOf = (f: Fleet, opts: ClearanceOptions): VehicleBody => opts.bodies?.[f.id] ?? BY_KIND[f.kind] ?? AMR_BODY;

/**
 * Vehicle bodies overlapping loads (not their own), fixed equipment, or each other, right
 * now. Equipment is `simulationWorld` without the vehicle lanes; build it once with
 * `clearanceWorld(sim)` and pass it in when calling this every step.
 */
export function vehicleClashes(sim: Simulation, opts: ClearanceOptions = {}, fixed: CollisionWorld = clearanceWorld(sim)): Clash[] {
  const m = opts.margin ?? 0.02;
  const world = new CollisionWorld();
  const p: Pose = pose();
  // Loads where their holders put them, except those on a vehicle.
  for (const l of sim.loads as Iterable<Load>) {
    const h = l.holder;
    if (!h || h instanceof Fleet) continue;
    h.poseOf(l, p);
    world.add(`load:${l.id}`, box(Math.max(0.001, l.length - 2 * m), Math.max(0.001, l.width - 2 * m), Math.max(0.001, l.height - 2 * m)), { x: p.x, y: p.y + m, z: p.z, yaw: p.yaw, pitch: p.pitch }, 'load');
  }
  const out: Clash[] = [];
  const bodies: { id: string; fleet: Fleet; shape: ReturnType<typeof box>; at: { x: number; y: number; z: number; yaw: number } }[] = [];
  for (const n of sim.nodes) {
    if (!(n instanceof Fleet)) continue;
    const b = bodyOf(n, opts);
    for (const v of n.vehicles) {
      const c = (b.front - b.rear) / 2;
      const shape = box(b.front + b.rear - 2 * m, b.width - 2 * m, (b.height ?? 2) - 2 * m);
      bodies.push({ id: `${n.id}/${v.index}`, fleet: n, shape, at: { x: v.pos.x + Math.cos(v.yaw) * c, y: v.pos.y + m, z: v.pos.z + Math.sin(v.yaw) * c, yaw: v.yaw } });
    }
  }
  for (const v of bodies) {
    for (const id of world.overlaps(v.shape, v.at)) out.push({ vehicle: v.id, with: id, at: { x: v.at.x, z: v.at.z } });
    for (const id of fixed.overlaps(v.shape, v.at, notLane)) out.push({ vehicle: v.id, with: id, at: { x: v.at.x, z: v.at.z } });
  }
  // Vehicles against each other.
  const vw = new CollisionWorld();
  for (const v of bodies) vw.add(v.id, v.shape, v.at);
  for (const [a, b] of vw.pairs()) {
    const v = bodies.find((x) => x.id === a)!;
    out.push({ vehicle: a, with: b, at: { x: v.at.x, z: v.at.z } });
  }
  return out;
}

/** Fixed equipment as collision bodies (`simulationWorld`). Queries here skip its vehicle lanes. */
export function clearanceWorld(sim: Simulation): CollisionWorld {
  return simulationWorld(sim);
}

/** Skips vehicle lane strips: vehicles drive in those. */
const notLane = (id: string): boolean => /#lane\d+$/.test(id);

/**
 * Layout mistakes that make vehicles drive into things:
 * - a forklift pickup whose waiting load stands under the stopped forklift (its `place`
 *   should be about `carry.ahead` in front of the waypoint);
 * - two pickups whose waiting loads stand in one place (one waypoint, `place` under 0.5 m apart);
 * - a vehicle lane running through fixed equipment (conveyors, tables, cell posts) or the
 *   building's structure (`opts.structure`);
 * - structure standing in a truck bay: the doorway, the trailer's place outside, or the
 *   leveler and the space to work it inside.
 * Each is one sentence naming the node.
 */
export function layoutProblems(sim: Simulation, opts: ClearanceOptions = {}): string[] {
  const out: string[] = [];
  const fixed = clearanceWorld(sim);
  for (const s of opts.structure ?? []) fixed.add(s.id, s.shape, s.at, 'structure');
  const structure = new CollisionWorld();
  for (const s of opts.structure ?? []) structure.add(s.id, s.shape, s.at);
  for (const n of sim.nodes) {
    if (!(n instanceof TruckDock)) continue;
    // The bay in the dock's frame: the trailer outside (−x), the door at x = 0, 3 m inside.
    const f = n.frame;
    const x0 = -n.trailer.length - 1;
    const x1 = 3;
    const c = (x0 + x1) / 2;
    const hits = structure.overlaps(box(x1 - x0, Math.max(3.4, n.trailer.width + 0.8), 4.2), { x: f.origin.x + Math.cos(f.yaw) * c, y: f.origin.y - 1.5, z: f.origin.z + Math.sin(f.yaw) * c, yaw: f.yaw });
    if (hits.length) out.push(`${n.id}: ${hits.join(', ')} ${hits.length > 1 ? 'stand' : 'stands'} in the truck bay (doorway, trailer or leveler)`);
  }
  for (const n of sim.nodes) {
    if (!(n instanceof Fleet)) continue;
    const b = bodyOf(n, opts);
    for (const pk of n.pickups) {
      if (!(pk instanceof FleetPickup)) continue;
      const reach = Math.hypot(pk.place[0], pk.place[1]);
      if (n.kind === 'forklift' && reach < b.front + 0.2)
        out.push(`${pk.id}: waiting loads stand ${reach.toFixed(2)} m from the stop of ${n.id}, under the forklift; set place about ${n.carry.ahead} m ahead of waypoint ${n.waypointIds[pk.waypoint]}`);
      const o = n.pickups.find((q) => q instanceof FleetPickup && q.waypoint === pk.waypoint && Math.hypot(q.place[0] - pk.place[0], q.place[1] - pk.place[1]) < 0.5);
      if (o !== pk) out.push(`${pk.id}: waiting loads stand inside those of ${o!.id} (same waypoint and place)`);
    }
    n.lanes.forEach(([a, c]) => {
      const A = n.waypoints[a]!;
      const B = n.waypoints[c]!;
      const len = Math.hypot(B.x - A.x, B.z - A.z);
      if (len < 1e-9) return;
      const hits = fixed.overlaps(box(len, b.width, b.height ?? 2), { x: (A.x + B.x) / 2, y: Math.min(A.y, B.y) + 0.02, z: (A.z + B.z) / 2, yaw: Math.atan2(B.z - A.z, B.x - A.x) }, notLane);
      const nodes = [...new Set(hits.map((h) => (structure.has(h) ? h : h.split('#')[0])))];
      if (nodes.length) out.push(`${n.id}: lane ${n.waypointIds[a]}–${n.waypointIds[c]} runs through ${nodes.join(', ')}`);
    });
  }
  return out;
}
