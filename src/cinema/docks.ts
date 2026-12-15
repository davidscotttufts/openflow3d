// Cinematic trucks at a scenario's dock doors. A `TruckDock` says when a truck
// is on its way in, at the door or leaving (`truckPosition`); this draws a
// procedural truck that really drives there: along the yard, past the door,
// reversing onto it down the dock well, and away again, with the trailer's
// load riding inside. The pose is a function of the dock's state at the
// simulation time, so it is the same however the time was reached.
import { Group, Matrix4, type Object3D } from 'three';
import { DOCK_HEIGHT, TruckDock } from '../core/equipment/dock.js';
import { toWorld } from '../core/math.js';
import type { Simulation } from '../core/simulation.js';
import type { FlowView } from '../three/view.js';
import { TRUCK_WELL } from '../three/handling.js';
import type { TargetPose, TargetResolver } from './camera.js';
import { LoadMover } from './carry.js';
import { type Keyed, keyedAt } from './math.js';
import { type TruckModel, type TruckOptions, makeTruck } from './truck.js';
import { type BodyPose, type VehiclePose, type VehicleTrajectory, headingOf, planDeparture, planDocking, vehiclePoseAt } from './vehicles.js';

export interface DockTrucksOptions {
  /** Dock ids to give a cinematic truck. Default: every dock in the scenario. */
  docks?: string[];
  /** How the trucks look (see `makeTruck`); the length follows each dock's trailer. */
  truck?: Omit<TruckOptions, 'length' | 'floor'>;
  /**
   * 'wells' (default): the yard is at hall level and slopes down to each dock
   * in the view's own truck well. 'level': the whole yard lies at dock height
   * below the hall (as `makeYard` draws it), so trucks stay level and the
   * view's wells are hidden.
   */
  ground?: 'wells' | 'level';
  /** How see-through the trailers are, 0 to 1, by time. Default 1. */
  xray?: Keyed;
  /** Seconds before a truck is at the door when it starts to back on, as metres of straight run-in. Default: from the well. */
  straight?: number;
}

interface DockTruck {
  dock: TruckDock;
  model: TruckModel;
  arrival: VehicleTrajectory;
  departure: VehicleTrajectory;
  docked: BodyPose;
  group: Object3D | null;
  last: VehiclePose | null;
}

/** Cinematic trucks at dock doors: an actor for `attachCinema`, and camera targets named `truck:<dock id>`. */
export interface DockTrucks {
  /** How far a load is drawn from where the simulation has it now (it is in a moving trailer), or null. */
  offsetOf(id: number): Matrix4 | null;
  /** Draw every truck for the view's current simulation state (`t` sets the see-through amount; default the view's time). */
  update(t?: number): void;
  /** Resolves `truck:<dock id>` to the truck's pose now (null while there is none). */
  resolve: TargetResolver;
  /** The same in another run of the scenario (for `recordTargets`). */
  targetIn(sim: Simulation, name: string): TargetPose | null;
  dispose(): void;
}

/** The truck's phase at a dock: the dock's own, or worked out from its position and load. */
function phaseOf(d: TruckDock): 'empty' | 'arriving' | 'docked' | 'leaving' {
  if (d.docked) return 'docked';
  if (d.truckPosition <= 0) return 'empty';
  const p = (d as unknown as { phase?: string }).phase;
  if (p === 'arriving' || p === 'leaving') return p;
  // An inbound truck comes full and goes empty; an outbound one the other way round.
  return (d.mode === 'inbound') === d.loads.length > 0 ? 'arriving' : 'leaving';
}

/** Height of the ground at a point in a dock's own frame: the truck well in front of the door, else the yard (0). */
function groundAt(x: number, z: number, pad: number): number {
  if (x > 0.5 || Math.abs(z) > TRUCK_WELL.halfWidth + 0.5) return 0;
  return Math.min(0, -DOCK_HEIGHT + Math.max(0, -x - pad) * TRUCK_WELL.grade);
}

/**
 * Give a view's dock doors cinematic trucks. The view's own box trailers are
 * hidden; each door gets a procedural truck that arrives, reverses on, stands
 * with its doors open, and pulls away when the dock's truck does, with the
 * loads in its trailer carried along.
 */
export function dockTrucks(view: FlowView, opts: DockTrucksOptions = {}): DockTrucks {
  const level = opts.ground === 'level';
  const mover = new LoadMover(view);
  const want = opts.docks ? new Set(opts.docks) : null;
  const trucks = new Map<string, DockTruck>();
  for (const n of view.sim.nodes) {
    if (!(n instanceof TruckDock) || (want && !want.has(n.id))) continue;
    const model = makeTruck({ cabColor: n.mode === 'inbound' ? 0x2f6fb5 : 0xb5402f, ...opts.truck, length: n.trailer.length + 0.3, floor: DOCK_HEIGHT });
    model.group.visible = false;
    // The dock's own frame: the door at the origin, the yard along −x, the truck backed on facing −x.
    const docked: BodyPose = { x: -0.1, z: 0, h: Math.PI };
    const straight = opts.straight ?? (level ? 17 : n.trailer.length + 8 + DOCK_HEIGHT / TRUCK_WELL.grade + 2);
    const arrival = planDocking({ geom: model.geom, dock: docked, duration: 1, straight });
    const ax = -(straight + (model.geom.L2 ?? 0) + model.geom.L1 + 24);
    const departure = planDeparture({ geom: model.geom, dock: docked, exit: { x: ax, z: -90, h: headingOf(0, -1) }, duration: 1, straight });
    trucks.set(n.id, { dock: n, model, arrival, departure, docked, group: null, last: null });
  }
  if (want) for (const id of want) if (!trucks.has(id)) throw new RangeError(`dockTrucks: no dock "${id}" in this scenario`);

  const m = new Matrix4();
  const inv = new Matrix4();

  const poseOf = (tr: DockTruck, sim = view.sim): VehiclePose | null => {
    const d = sim.node(tr.dock.id) as TruckDock;
    const phase = phaseOf(d);
    if (phase === 'empty') return null;
    const still: VehiclePose = { ...tr.docked, phi: 0, steer: 0, s: 0, gear: 1 };
    if (phase === 'docked') return still;
    return phase === 'arriving' ? vehiclePoseAt(tr.arrival, d.truckPosition) : vehiclePoseAt(tr.departure, 1 - d.truckPosition);
  };

  /** Height and pitch of the rig on the ground (the well, or the yard) for a pose in the dock's frame. */
  const ride = (tr: DockTruck, p: VehiclePose): { y: number; pitch: number } => {
    if (level) return { y: -DOCK_HEIGHT, pitch: 0 };
    const pad = tr.dock.trailer.length + 8;
    const f = { x: Math.cos(p.h), z: -Math.sin(p.h) };
    const rear = { x: p.x + f.x * tr.model.geom.rearOverhang, z: p.z + f.z * tr.model.geom.rearOverhang };
    const base = (tr.model.geom.L2 ?? tr.model.geom.L1) || 1;
    const front = { x: rear.x + f.x * base, z: rear.z + f.z * base };
    const yr = groundAt(rear.x, rear.z, pad);
    const yf = groundAt(front.x, front.z, pad);
    const pitch = Math.atan2(yf - yr, base);
    return { y: yr - Math.sin(pitch) * tr.model.geom.rearOverhang, pitch };
  };

  const update = (t = view.time) => {
    const sim = view.sim;
    mover.restore();
    const xray = Math.min(1, Math.max(0, keyedAt(opts.xray ?? 1, t)));
    for (const tr of trucks.values()) {
      tr.model.setXray(xray);
      // The dock's group: rebuilt when models load, so find it again if it left the scene.
      if (!tr.group || !inScene(tr.group, view.scene)) {
        tr.group = view.scene.getObjectByName(`dock:${tr.dock.id}`) ?? null;
        if (tr.group) tr.group.add(tr.model.group);
      }
      const g = tr.group;
      if (!g) continue;
      const old = g.children.find((c) => c.name === 'truck');
      if (old) for (const c of old.children) c.visible = false;
      if (level) hideWell(g, false);
      const p = poseOf(tr, sim);
      tr.last = p;
      tr.model.group.visible = !!p;
      if (!p) continue;
      const d = sim.node(tr.dock.id) as TruckDock;
      const { y, pitch } = ride(tr, p);
      tr.model.pose(p, y, pitch);
      // Trucks back on with their doors already open: they open while reversing, and close once clear.
      const open = p.gear < 0 || d.docked ? 1 : Math.max(0, 1 - Math.abs(p.s) / 6);
      tr.model.setRearDoors(d.docked || phaseOf(d) === 'leaving' || p.gear < 0 ? open : 0);
      // The loads inside: the view draws them where a truck going straight back from the door would be.
      const loads = d.loads;
      if (!loads.length || d.docked) continue;
      const ids = new Set(loads.map((l) => l.id));
      g.updateMatrixWorld(true);
      // W · (pose · docked⁻¹) · T(away) · W⁻¹, applied to each load's drawn matrix.
      const away = (1 - d.truckPosition) * (d.trailer.length + 4);
      const now = new Matrix4().compose(tr.model.group.position, tr.model.group.quaternion, tr.model.group.scale);
      const at = new Group();
      at.position.set(tr.docked.x, -DOCK_HEIGHT, tr.docked.z);
      at.rotation.set(0, tr.docked.h, 0);
      at.updateMatrix();
      const move = new Matrix4()
        .copy(g.matrixWorld)
        .multiply(now)
        .multiply(inv.copy(at.matrix).invert())
        .multiply(new Matrix4().makeTranslation(away, 0, 0))
        .multiply(inv.copy(g.matrixWorld).invert());
      mover.move((id) => (ids.has(id) ? move : null));
    }
  };

  const targetIn = (sim: Simulation, name: string): TargetPose | null => {
    if (!name.startsWith('truck:')) return null;
    const tr = trucks.get(name.slice(6));
    const p = tr && poseOf(tr, sim);
    if (!tr || !p) return null;
    // The middle of the body, in the dock's frame, then the world (the frame's yaw turns +x towards +z; h turns it towards −z).
    const half = tr.model.bodyLength / 2;
    const w = toWorld(tr.dock.frame, p.x + Math.cos(p.h) * half, ride(tr, p).y + 2, p.z - Math.sin(p.h) * half, { x: 0, y: 0, z: 0, yaw: 0, pitch: 0 }, -p.h);
    return { x: w.x, y: w.y, z: w.z, yaw: w.yaw };
  };

  return {
    update,
    offsetOf: (id) => mover.offsetOf(id),
    resolve: (name) => targetIn(view.sim, name),
    targetIn,
    dispose() {
      mover.restore();
      for (const tr of trucks.values()) {
        if (level && tr.group) hideWell(tr.group, true);
        tr.model.group.removeFromParent();
        tr.model.dispose();
        const old = tr.group?.children.find((c) => c.name === 'truck');
        if (old) for (const c of old.children) c.visible = true;
      }
      trucks.clear();
    },
  };
}

function inScene(o: Object3D, scene: Object3D): boolean {
  let p: Object3D | null = o;
  while (p) {
    if (p === scene) return true;
    p = p.parent;
  }
  return false;
}

/** Show or hide the sunken approach the view draws at a dock: its ground, and the walls drawn next after it. */
function hideWell(g: Object3D, show: boolean): void {
  const i = g.children.findIndex((c) => c.name === 'dock-well');
  if (i < 0) return;
  g.children[i]!.visible = show;
  const walls = g.children[i + 1];
  if (walls) walls.visible = show;
}
