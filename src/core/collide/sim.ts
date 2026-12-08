import { Fleet } from '../equipment/fleet.js';
import { Depalletizer, Palletizer } from '../equipment/palletizer.js';
import { Station } from '../equipment/station.js';
import { Workstation, WorkstationPort } from '../equipment/workstation.js';
import type { Load } from '../load.js';
import { type Pose, pose, toWorld } from '../math.js';
import type { Simulation } from '../simulation.js';
import { Track } from '../track.js';
import { box, cylinder } from './shapes.js';
import { CollisionWorld } from './world.js';

export interface SimulationWorldOptions {
  /** Length of the boxes a conveyor bed is cut into, in metres. Default 0.3. */
  beltStep?: number;
  /** Width of the strip kept clear along a vehicle lane, in metres. Default 1.4. */
  laneWidth?: number;
  /**
   * Vehicle sizes by fleet id, in metres. A fleet listed here gets lane strips
   * as wide as its vehicles and reaching half a vehicle past each waypoint,
   * as high as `height` (default 2), in place of `laneWidth`.
   */
  vehicles?: Record<string, { length: number; width: number; height?: number }>;
}

/**
 * The fixed equipment of a simulation as collision bodies, each tagged with
 * its node's id: conveyor beds, station and workstation tables, operators
 * (upright cylinders), palletizer and depalletizer frame posts, and vehicle
 * lanes (a strip 2 m high along each lane).
 * Use it to place things clear of equipment, e.g. conveyor legs.
 */
export function simulationWorld(sim: Simulation, opts: SimulationWorldOptions = {}): CollisionWorld {
  const world = new CollisionWorld();
  const step = opts.beltStep ?? 0.3;
  const p = pose();
  const q = pose();
  for (const n of sim.nodes) {
    if (n instanceof Track) {
      const len = n.length;
      const k = Math.max(1, Math.ceil(len / step));
      for (let i = 0; i < k; i++) {
        const s0 = (i / k) * len;
        const s1 = ((i + 1) / k) * len;
        n.path.pointAt(s0, p);
        n.path.pointAt(s1, q);
        const dx = q.x - p.x;
        const dz = q.z - p.z;
        const run = Math.hypot(dx, dz);
        const yaw = run > 1e-9 ? Math.atan2(dz, dx) : p.yaw;
        const pitch = Math.atan2(q.y - p.y, Math.max(run, 1e-9));
        // The bed: 0.14 m deep under the running surface.
        world.add(`${n.id}#${i}`, box(Math.hypot(run, q.y - p.y) + 0.02, n.width + 0.08, 0.14), { x: (p.x + q.x) / 2, y: (p.y + q.y) / 2 - 0.14, z: (p.z + q.z) / 2, yaw, pitch }, n.id);
      }
    } else if (n instanceof Station) {
      const f = n.frame;
      const half = Math.max(0.45, (n.columns * n.slotPitch) / 2 + 0.1);
      const span = n.rows * n.slotPitch + 0.3;
      // A station on the floor (a marked area) has no table.
      if (f.origin.y >= 0.1) world.add(`${n.id}#table`, box(half * 2, span, f.origin.y), { x: f.origin.x, y: 0, z: f.origin.z, yaw: f.yaw }, n.id);
      if (n.operator === 'human') {
        toWorld(f, n.operatorAt[0], 0, n.operatorAt[1], p);
        world.add(`${n.id}#operator`, cylinder(0.3, 1.75), { x: p.x, y: 0, z: p.z }, n.id);
      }
    } else if (n instanceof WorkstationPort && n.role === 'source') {
      const ws: Workstation = n.station;
      const f = ws.frame;
      const h = Math.max(0.05, f.origin.y - 0.02);
      const a0 = -0.8 - ws.sourcePort.capacity * 0.7 + 0.35;
      const b1 = 0.8 + ws.orderPort.capacity * 0.7 - 0.35;
      for (const [id, z0, z1] of [
        ['source', a0, -0.45],
        ['order', 0.45, b1],
      ] as const) {
        toWorld(f, 0, 0, (z0 + z1) / 2, p);
        world.add(`${ws.id}#${id}-table`, box(0.9, z1 - z0, h), { x: p.x, y: 0, z: p.z, yaw: f.yaw }, ws.id);
      }
      toWorld(f, ws.operatorAt[0], 0, ws.operatorAt[1], p);
      world.add(`${ws.id}#operator`, cylinder(ws.operator === 'robot' ? 0.3 : 0.3, 1.75), { x: p.x, y: 0, z: p.z }, ws.id);
    } else if (n instanceof Fleet) {
      const size = opts.vehicles?.[n.id];
      const w = size ? size.width : (opts.laneWidth ?? 1.4);
      const extra = size ? size.length : 0;
      const h = size?.height ?? 2;
      n.lanes.forEach(([a, b], i) => {
        const A = n.waypoints[a]!;
        const B = n.waypoints[b]!;
        const len = Math.hypot(B.x - A.x, B.z - A.z);
        if (len < 1e-9) return;
        world.add(`${n.id}#lane${i}`, box(len + extra, w, h), { x: (A.x + B.x) / 2, y: Math.min(A.y, B.y), z: (A.z + B.z) / 2, yaw: Math.atan2(B.z - A.z, B.x - A.x) }, n.id);
      });
    } else if (n instanceof Palletizer || n instanceof Depalletizer) {
      // The cell's four frame posts.
      const f = n.frame;
      let k = 0;
      for (const x of [-0.95, 0.95])
        for (const z of [-0.75, 0.75]) {
          toWorld(f, x, 0, z, p);
          world.add(`${n.id}#post${k++}`, box(0.1, 0.1, 2.7), { x: p.x, y: f.origin.y, z: p.z, yaw: f.yaw }, n.id);
        }
    }
  }
  return world;
}

/**
 * Loads in the simulation that overlap each other right now, as id pairs.
 * Each load is its box at the pose its holder gives it, shrunk by `margin`
 * on every side so loads that only touch don't count.
 */
export function loadOverlaps(sim: Simulation, margin = 0.005): [string, string][] {
  const world = new CollisionWorld();
  const p: Pose = pose();
  for (const l of sim.loads as Iterable<Load>) {
    const h = l.holder;
    if (!h) continue;
    h.poseOf(l, p);
    const m = 2 * margin;
    world.add(String(l.id), box(Math.max(0.001, l.length - m), Math.max(0.001, l.width - m), Math.max(0.001, l.height - m)), { x: p.x, y: p.y + margin, z: p.z, yaw: p.yaw, pitch: p.pitch });
  }
  return world.pairs();
}
