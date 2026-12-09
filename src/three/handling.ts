import { Box3, BufferGeometry, CylinderGeometry, DoubleSide, Euler, Float32BufferAttribute, Group, InstancedMesh, type Material, Matrix4, Mesh, MeshStandardMaterial, type Object3D, Quaternion, SphereGeometry, Vector3 } from 'three';
import { DOCK_HEIGHT, RAMP_FOOT, TruckDock } from '../core/equipment/dock.js';

import { Crew } from '../core/equipment/crew.js';
import { Fleet } from '../core/equipment/fleet.js';
import { LiveFleet } from '../core/live.js';
import { Depalletizer, Palletizer } from '../core/equipment/palletizer.js';
import { LoopSorter } from '../core/equipment/sorter.js';
import { WorkstationPort } from '../core/equipment/workstation.js';
import type { FlowNode } from '../core/load.js';
import { type Pose, pose } from '../core/math.js';
import type { Simulation } from '../core/simulation.js';
import type { BuildContext, EquipmentRenderer, Rider } from './equipment.js';
import { keyOf, ModelAnimator, place } from './models.js';
import { applyYawPitch, boxMatrix, rectProfile, sweep, unitBox } from './geometry.js';

const _p = new Vector3();
const _q = new Quaternion();
const _s = new Vector3();
const _e = new Euler();

/** Matrix for a unit box (base at 0) of size sx × sy × sz, centred on (x, z), base at y, turned by `yaw`. */
export function orientedBox(x: number, y: number, z: number, yaw: number, sx: number, sy: number, sz: number, out = new Matrix4()): Matrix4 {
  _p.set(x, y, z);
  _q.setFromEuler(_e.set(0, -yaw, 0));
  _s.set(sx || 1e-3, sy || 1e-3, sz || 1e-3);
  return out.compose(_p, _q, _s);
}

function shadow<T extends Object3D>(o: T): T {
  o.traverse((c) => {
    c.castShadow = true;
    c.receiveShadow = true;
  });
  return o;
}

function instanced(matrices: Matrix4[], material: Material): InstancedMesh {
  const mesh = new InstancedMesh(unitBox(), material, Math.max(1, matrices.length));
  matrices.forEach((m, i) => mesh.setMatrixAt(i, m));
  mesh.count = matrices.length;
  mesh.instanceMatrix.needsUpdate = true;
  mesh.computeBoundingSphere();
  return mesh;
}

/** A moving set of boxes, re-placed every frame. */
class Movers {
  readonly mesh: InstancedMesh;
  private readonly m = new Matrix4();
  constructor(count: number, material: Material, name: string) {
    this.mesh = new InstancedMesh(unitBox(), material, Math.max(1, count));
    this.mesh.count = count;
    this.mesh.frustumCulled = false;
    this.mesh.name = name;
  }
  set(i: number, x: number, y: number, z: number, yaw: number, sx: number, sy: number, sz: number): void {
    this.mesh.setMatrixAt(i, orientedBox(x, y, z, yaw, sx, sy, sz, this.m));
  }
  done(count = this.mesh.count): void {
    this.mesh.count = count;
    this.mesh.instanceMatrix.needsUpdate = true;
  }
}

// ---------------------------------------------------------------- loop sorter

export const sorterRenderer: EquipmentRenderer = (node, ctx) => {
  if (!(node instanceof LoopSorter)) return null;
  const s = node;
  const t = ctx.theme;
  const g = new Group();
  g.name = `sorter:${s.id}`;
  const top = -0.07; // carriers ride just below the load base
  // Frame: a skirt under the carriers and a centre spine.
  g.add(new Mesh(sweep(s.path, rectProfile(1.25, top - 0.4, top - 0.12, 0)), ctx.material(t.frame, { side: DoubleSide, metalness: 0.3 })));
  const legs: Matrix4[] = [];
  const p = pose();
  const n = Math.max(4, Math.round(s.length / 2.5));
  for (let i = 0; i < n; i++) {
    s.path.pointAt((i / n) * s.length, p);
    legs.push(boxMatrix(p.x - 0.05, 0, p.z - 0.05, p.x + 0.05, p.y + top - 0.4, p.z + 0.05));
  }
  g.add(instanced(legs, ctx.material(t.frame, { metalness: 0.3 })));
  // Carriers.
  const tray = s.style === 'cross-belt' ? ctx.material(t.belt, { roughness: 0.8 }) : ctx.material(0x6c8fb5, { metalness: 0.2, roughness: 0.5 });
  const carriers = new Movers(s.carrierCount, tray, `sorter:${s.id}:carriers`);
  g.add(carriers.mesh);
  const cp: Pose = pose();
  const len = Math.min(1.1, s.pitch * 0.9);
  const update = (nn: FlowNode) => {
    const so = nn as LoopSorter;
    for (let i = 0; i < so.carrierCount; i++) {
      so.carrierPose(i, cp);
      carriers.set(i, cp.x, cp.y + top - 0.06, cp.z, cp.yaw, len, 0.06, 1.05);
    }
    carriers.done();
  };
  update(s);
  return { object: shadow(g), update };
};

/** A simple standing figure at (x, z). */
export function operatorFigure(ctx: BuildContext, x: number, z: number): Group {
  const f = new Group();
  f.position.set(x, 0, z);
  const mat = ctx.material(ctx.theme.operator);
  const legs = new Mesh(new CylinderGeometry(0.13, 0.11, 0.85, 14), mat);
  legs.position.set(0, 0.425, 0);
  const torso = new Mesh(new CylinderGeometry(0.2, 0.16, 0.62, 16), mat);
  torso.position.set(0, 1.16, 0);
  const head = new Mesh(new SphereGeometry(0.12, 16, 12), ctx.material(0xe2c4a8));
  head.position.set(0, 1.62, 0);
  f.add(legs, torso, head);
  return f;
}

// ---------------------------------------------------------------- workstation (drawn once, on its source port)

export const workstationRenderer: EquipmentRenderer = (node, ctx) => {
  if (!(node instanceof WorkstationPort) || node.role !== 'source') return null;
  const ws = node.station;
  const t = ctx.theme;
  const g = new Group();
  g.name = `workstation:${ws.id}`;
  g.position.set(ws.frame.origin.x, 0, ws.frame.origin.z);
  applyYawPitch(g, ws.frame.yaw);
  const h = ws.frame.origin.y;
  const orders = node.station.orderPort.capacity;
  // Tables under the source side (−z) and the order side (+z).
  g.add(
    instanced(
      [boxMatrix(-0.45, 0, -0.8 - node.capacity * 0.7 + 0.35, 0.45, Math.max(0.05, h - 0.02), -0.45), boxMatrix(-0.45, 0, 0.45, 0.45, Math.max(0.05, h - 0.02), 0.8 + orders * 0.7 - 0.35)],
      ctx.material(t.station),
    ),
  );
  if (ws.operator === 'robot') {
    // A robot arm on a pedestal between the two sides; it swings while picking.
    const base = new Mesh(new CylinderGeometry(0.22, 0.28, h + 0.1, 20), ctx.material(t.lift, { metalness: 0.4 }));
    base.position.set(ws.operatorAt[0], (h + 0.1) / 2, ws.operatorAt[1]);
    const arm = new Group();
    arm.position.set(ws.operatorAt[0], h + 0.1, ws.operatorAt[1]);
    const link = ctx.material(0xe0882f, { metalness: 0.2, roughness: 0.45 });
    const upper = new Mesh(unitBox(), link);
    upper.scale.set(0.14, 0.7, 0.14);
    const fore = new Mesh(unitBox(), link);
    fore.scale.set(0.9, 0.12, 0.12);
    fore.position.set(-0.4, 0.62, 0);
    arm.add(upper, fore);
    g.add(base, arm);
    const update = (n: FlowNode, sim: Simulation) => {
      const st = (n as WorkstationPort).station;
      arm.rotation.y = st.picking ? Math.sin(sim.time * 2.4) * 1.3 : arm.rotation.y * 0.9;
    };
    return { object: shadow(g), update };
  }
  const op = ctx.models?.get('operator');
  if (op) {
    const animators: ModelAnimator[] = [];
    const o = place(op, animators, keyOf(node.id));
    o.position.x += ws.operatorAt[0];
    o.position.z += ws.operatorAt[1];
    // Face the work position (models face +x).
    o.rotation.y += Math.atan2(ws.operatorAt[1], -ws.operatorAt[0]);
    g.add(o);
    return {
      object: shadow(g),
      update: animators.length ? (n, sim) => animators.forEach((x) => x.update(n, sim)) : undefined,
      riders: [figureRider(`${ws.id}/operator`, `${ws.id} operator`, o, !animators.length)],
    };
  }
  const fig = operatorFigure(ctx, ws.operatorAt[0], ws.operatorAt[1]);
  fig.rotation.y = Math.atan2(ws.operatorAt[1], -ws.operatorAt[0]); // facing the ports
  g.add(fig);
  return { object: shadow(g), riders: [figureRider(`${ws.id}/operator`, `${ws.id} operator`, fig, true)] };
};

// ---------------------------------------------------------------- fleet

export const fleetRenderer: EquipmentRenderer = (node, ctx) => {
  if (!(node instanceof Fleet)) return null;
  const f = node;
  const t = ctx.theme;
  const g = new Group();
  g.name = `fleet:${f.id}`;
  // Lanes as floor markings.
  const marks: Matrix4[] = [];
  for (const [a, b] of f.lanes) {
    const A = f.waypoints[a]!;
    const B = f.waypoints[b]!;
    const len = Math.hypot(B.x - A.x, B.z - A.z);
    marks.push(orientedBox((A.x + B.x) / 2, Math.min(A.y, B.y) + 0.003, (A.z + B.z) / 2, Math.atan2(B.z - A.z, B.x - A.x), len, 0.004, 0.08));
  }
  g.add(instanced(marks, ctx.material(0xf2c230, { roughness: 0.9 })));
  const v = f.vehicles.length;
  const model = ctx.models?.get(`vehicle:${f.kind}`) ?? ctx.models?.get('vehicle');
  if (model) {
    // One placed copy per vehicle, moved every frame.
    const copies = f.vehicles.map(() => {
      const o = model.instantiate();
      g.add(o);
      return o;
    });
    const update = (n: FlowNode) => {
      (n as Fleet).vehicles.forEach((x, i) => {
        const o = copies[i]!;
        o.position.set(x.pos.x, x.pos.y, x.pos.z);
        applyYawPitch(o, x.yaw);
      });
    };
    update(f);
    return { object: shadow(g), update, riders: vehicleRiders(f, copies) };
  }
  const bodyColor = f.kind === 'forklift' ? 0xe0882f : f.kind === 'agv' ? 0x4f6d8f : 0x2f3640;
  const bodies = new Movers(v, ctx.material(bodyColor, { roughness: 0.5, metalness: 0.2 }), `fleet:${f.id}:bodies`);
  const extra = new Movers(f.kind === 'forklift' ? 2 * v : v, ctx.material(f.kind === 'forklift' ? t.frame : 0xf2c230, { metalness: 0.4 }), `fleet:${f.id}:parts`);
  g.add(bodies.mesh, extra.mesh);
  const update = (n: FlowNode) => {
    const fl = n as Fleet;
    fl.vehicles.forEach((x, i) => {
      const c = Math.cos(x.yaw);
      const s = Math.sin(x.yaw);
      if (fl.kind === 'forklift') {
        bodies.set(i, x.pos.x - c * 0.2, x.pos.y, x.pos.z - s * 0.2, x.yaw, 1.6, 1.2, 1.0);
        // Mast at the front and the forks below the load.
        // The forks reach from the mast to 0.5 m past the load's centre.
        const fork = fl.carry.ahead + 0.05;
        const mast = Math.max(0.65, fl.carry.ahead - 0.5);
        extra.set(2 * i, x.pos.x + c * mast, x.pos.y, x.pos.z + s * mast, x.yaw, 0.1, 2.1, 0.9);
        extra.set(2 * i + 1, x.pos.x + c * fork, x.pos.y + fl.carry.height - 0.07, x.pos.z + s * fork, x.yaw, Math.max(0.2, 2 * (fork - mast) - 0.1), 0.05, 0.8);
      } else {
        bodies.set(i, x.pos.x, x.pos.y, x.pos.z, x.yaw, 0.95, 0.3, 0.7);
        // A status strip: yellow while working, grey while idle or down.
        extra.set(i, x.pos.x, x.pos.y + 0.3, x.pos.z, x.yaw, 0.9, 0.05, x.state === 'idle' || x.down ? 0.02 : 0.66);
      }
    });
    bodies.done();
    extra.done();
  };
  update(f);
  return { object: shadow(g), update, riders: vehicleRiders(f) };
};

const _wp = new Vector3();
const _wq = new Quaternion();
const _fwd = new Vector3();
const _box = new Box3();

/**
 * Ride along with a person (or a humanoid robot): their eyes, a little in front
 * of the face, looking the way the figure faces (figures face their local +x).
 */
export function figureRider(id: string, label: string, o: Object3D, still = false): Rider {
  let h: number | undefined;
  const r: Rider = {
    id,
    label,
    object: o,
    eye: (_n: FlowNode, out: Pose) => {
      o.updateWorldMatrix(true, false);
      o.getWorldPosition(_wp);
      if (h === undefined) {
        o.updateWorldMatrix(true, true);
        _box.setFromObject(o);
        h = _box.isEmpty() ? 1.62 : Math.max(0.5, (_box.max.y - _wp.y) * 0.93);
      }
      _fwd.set(1, 0, 0).applyQuaternion(o.getWorldQuaternion(_wq));
      const yaw = Math.atan2(_fwd.z, _fwd.x);
      return setEye(out, _wp.x + Math.cos(yaw) * 0.15, _wp.y + h, _wp.z + Math.sin(yaw) * 0.15, yaw, -0.15);
    },
  };
  if (!still) return r;
  // Someone who stays put (a station's operator): measured once, now, as static equipment may be
  // merged into batches later and leave its own objects out of the scene.
  const at = r.eye(null as unknown as FlowNode, pose());
  return { ...r, eye: (_n, out) => (at ? setEye(out, at.x, at.y, at.z, at.yaw, at.pitch) : null) };
}

const KIND_NAMES = { forklift: 'Forklift', amr: 'AMR', agv: 'AGV' } as const;

/** A driver's eye on a forklift (seated behind the mast); a camera on the front of an AMR or AGV. */
function vehicleRiders(f: Fleet, bodies?: Object3D[]): Rider[] {
  const many = f.vehicles.length > 1;
  return f.vehicles.map((_, i) => ({
    id: `${f.id}/vehicle/${i}`,
    label: `${KIND_NAMES[f.kind]}${many ? ` ${i + 1}` : ''} (${f.id})`,
    object: bodies?.[i],
    eye: (n: FlowNode, out: Pose) => {
      const v = (n as Fleet).vehicles[i];
      if (!v) return null;
      const fork = f.kind === 'forklift';
      const ahead = fork ? -0.35 : 0.4;
      return setEye(out, v.pos.x + Math.cos(v.yaw) * ahead, v.pos.y + (fork ? 1.9 : 0.55), v.pos.z + Math.sin(v.yaw) * ahead, v.yaw, fork ? -0.12 : -0.08);
    },
  }));
}

function setEye(out: Pose, x: number, y: number, z: number, yaw: number, pitch: number): Pose {
  out.x = x;
  out.y = y;
  out.z = z;
  out.yaw = yaw;
  out.pitch = pitch;
  return out;
}

// ---------------------------------------------------------------- palletizer and depalletizer

function palletCell(node: Palletizer | Depalletizer, ctx: BuildContext, robot: boolean) {
  const t = ctx.theme;
  const g = new Group();
  g.position.set(node.frame.origin.x, node.frame.origin.y, node.frame.origin.z);
  applyYawPitch(g, node.frame.yaw);
  // Pallet station and a gantry frame over it.
  const parts: Matrix4[] = [boxMatrix(-0.75, 0, -0.55, 0.75, 0.12, 0.55)];
  for (const x of [-0.95, 0.95]) for (const z of [-0.75, 0.75]) parts.push(boxMatrix(x - 0.05, 0, z - 0.05, x + 0.05, 2.6, z + 0.05));
  parts.push(boxMatrix(-1, 2.6, -0.8, 1, 2.7, -0.7), boxMatrix(-1, 2.6, 0.7, 1, 2.7, 0.8));
  g.add(instanced(parts, ctx.material(t.frame, { metalness: 0.4 })));
  g.add(instanced([boxMatrix(-0.6, 0.12, -0.4, 0.6, 0.15, 0.4)], ctx.material(0xb08a5a, { roughness: 0.9 })));
  if (!robot) return { g, update: undefined };
  // The gripper rides the gantry beam while the cell is busy.
  const head = new Mesh(unitBox(), ctx.material(0xe0882f, { metalness: 0.2 }));
  head.scale.set(0.5, 0.35, 1.4);
  head.position.set(0, 2.2, 0);
  g.add(head);
  return {
    g,
    update: (n: FlowNode, sim: Simulation) => {
      const busy = (n as Palletizer).stack.length > 0;
      head.position.x = busy ? Math.sin(sim.time * 1.6) * 0.5 : 0;
    },
  };
}

export const palletizerRenderer: EquipmentRenderer = (node, ctx) => {
  if (!(node instanceof Palletizer) && !(node instanceof Depalletizer)) return null;
  const { g, update } = palletCell(node, ctx, node instanceof Palletizer);
  g.name = `${node instanceof Palletizer ? 'palletizer' : 'depalletizer'}:${node.id}`;
  return { object: shadow(g), update };
};

// ---------------------------------------------------------------- truck dock

/**
 * The truck well `dockRenderer` draws in front of each dock: `halfWidth` either side of the
 * door's centre line, a level pad as long as the rig, then an approach climbing at `grade`
 * (8%; 10% is the usual maximum) back up to floor level. For drawing yards around it.
 */
export const TRUCK_WELL = { halfWidth: 2.2, grade: 0.08 } as const;
const WELL_HALF = TRUCK_WELL.halfWidth;
const WELL_GRADE = TRUCK_WELL.grade;

/**
 * Height of the yard at local x (≤ 0) in front of a dock: a level pad as long as the rig,
 * then the approach climbing at `WELL_GRADE` back up to the hall floor's level.
 */
function wellGround(x: number, pad: number): number {
  return Math.min(0, -DOCK_HEIGHT + Math.max(0, -x - pad) * WELL_GRADE);
}

/** Quads (four corners each, in order) as one geometry, drawn from both sides. */
function quads(qs: number[][][]): BufferGeometry {
  const pos: number[] = [];
  for (const [a, b, c, d] of qs) pos.push(...a!, ...b!, ...c!, ...a!, ...c!, ...d!);
  const g = new BufferGeometry();
  g.setAttribute('position', new Float32BufferAttribute(pos, 3));
  g.computeVertexNormals();
  return g;
}

export const dockRenderer: EquipmentRenderer = (node, ctx) => {
  if (!(node instanceof TruckDock)) return null;
  const d = node;
  const t = ctx.theme;
  const H = DOCK_HEIGHT;
  const g = new Group();
  g.name = `dock:${d.id}`;
  g.position.set(d.frame.origin.x, d.frame.origin.y, d.frame.origin.z);
  applyYawPitch(g, d.frame.yaw);
  const L = d.trailer.length;
  const w = d.trailer.width / 2;

  // The truck (added first: callers that swap in their own model look for the first group).
  // Its own frame has the yard at y = 0 and the trailer floor at y = H, the rear at x = 0.
  const trailer = new Group();
  trailer.name = 'truck';
  const glass = new MeshStandardMaterial({ color: 0xdfe6ee, transparent: true, opacity: 0.28, roughness: 0.4, depthWrite: false, side: DoubleSide });
  const top = H + d.trailer.height;
  trailer.add(
    instanced([boxMatrix(-L, H - 0.2, -w - 0.05, 0, H, w + 0.05)], ctx.material(0x5b6673, { metalness: 0.3 })),
    instanced([boxMatrix(-L, 0, -1.1, -L + 0.3, 1.0, 1.1), boxMatrix(-1.6, 0, -1.1, -1.3, 1.0, 1.1)], ctx.material(0x23272d)),
    instanced([boxMatrix(-L - 2.4, 0.4, -1.25, -L - 0.2, 3.3, 1.25)], ctx.material(d.mode === 'inbound' ? 0x3d7cc9 : 0xc0392b, { roughness: 0.5 })),
    // Rear impact guard (the "ICC bar"), which the dock's vehicle restraint hooks.
    instanced([boxMatrix(-0.32, 0.42, -1.0, -0.2, 0.56, 1.0), boxMatrix(-0.32, 0.56, -0.75, -0.24, H - 0.2, -0.65), boxMatrix(-0.32, 0.56, 0.65, -0.24, H - 0.2, 0.75)], ctx.material(0x3a3f45, { metalness: 0.4 })),
  );
  const walls = new InstancedMesh(unitBox(), glass, 3);
  [boxMatrix(-L, H, -w - 0.07, 0, top + 0.1, -w - 0.03), boxMatrix(-L, H, w + 0.03, 0, top + 0.1, w + 0.07), boxMatrix(-L, top + 0.08, -w - 0.05, 0, top + 0.12, w + 0.05)].forEach((m, i) => walls.setMatrixAt(i, m));
  trailer.add(walls);
  g.add(trailer);

  // The truck well: a level pad as long as the rig, the approach up to the yard, retaining
  // walls either side and the dock face. The view leaves its floor open above it.
  const pad = L + 8;
  const run = pad + H / WELL_GRADE;
  const W = WELL_HALF;
  const ground: number[][][] = [
    [[0, -H, -W], [-pad, -H, -W], [-pad, -H, W], [0, -H, W]],
    [[-pad, -H, -W], [-run, 0, -W], [-run, 0, W], [-pad, -H, W]],
  ];
  const sides: number[][][] = [];
  for (const z of [-W, W]) {
    sides.push([[0, 0, z], [0, -H, z], [-pad, -H, z], [-pad, 0, z]], [[-pad, 0, z], [-pad, -H, z], [-run, 0, z], [-run, 0, z]]);
  }
  sides.push([[0, 0, -W], [0, -H, -W], [0, -H, W], [0, 0, W]]);
  const asphalt = new Mesh(quads(ground), ctx.material(0x55595e, { roughness: 0.95 }));
  asphalt.material = (asphalt.material as Material).clone();
  (asphalt.material as Material).side = DoubleSide;
  asphalt.receiveShadow = true;
  const concrete = new Mesh(quads(sides), ctx.material(0xb9bcbf, { roughness: 0.9 }));
  concrete.material = (concrete.material as Material).clone();
  (concrete.material as Material).side = DoubleSide;
  concrete.receiveShadow = true;
  asphalt.name = 'dock-well';
  g.add(asphalt, concrete);
  g.userData.floorCut = [[0, -W], [-run, -W], [-run, W], [0, W]];

  // Bumpers on the dock face, just below floor level, and the vehicle restraint below them:
  // its hook rises to catch the trailer's rear impact guard while a truck is docked.
  g.add(instanced([boxMatrix(-0.1, -0.32, -1.45, 0, -0.02, -1.15), boxMatrix(-0.1, -0.32, 1.15, 0, -0.02, 1.45)], ctx.material(0x23262b, { roughness: 0.9 })));
  g.add(instanced([boxMatrix(-0.22, -H, -0.35, 0, -H + 0.35, 0.35)], ctx.material(0xf2c230, { roughness: 0.6 })));
  const hook = instanced([boxMatrix(-0.36, -H + 0.3, -0.12, -0.16, -H + 0.62, 0.12)], ctx.material(0x2d3137, { metalness: 0.4 }));
  g.add(hook);

  // Door frame, tall enough for the trailer.
  const doorTop = Math.max(3.4, d.trailer.height + 0.35);
  g.add(
    instanced(
      [boxMatrix(-0.15, 0, -1.6, 0.05, doorTop, -1.45), boxMatrix(-0.15, 0, 1.45, 0.05, doorTop, 1.6), boxMatrix(-0.15, doorTop - 0.2, -1.6, 0.05, doorTop, 1.6)],
      ctx.material(t.frame, { metalness: 0.3 }),
    ),
  );
  // A shutter that is closed while no truck is docked.
  const shutter = instanced([boxMatrix(-0.1, 0, -1.45, -0.04, doorTop - 0.2, 1.45)], ctx.material(0x9aa3ad, { roughness: 0.7 }));
  // The dock leveler: a plate set flush in the floor inside the door, and its lip, which rests
  // on the trailer floor while a truck is docked and hangs down at the dock face otherwise.
  const plateMat = ctx.material(0x7d858e, { metalness: 0.5, roughness: 0.6 });
  g.add(instanced([boxMatrix(0, 0.004, -1.0, RAMP_FOOT - 0.1, 0.016, 1.0)], plateMat));
  g.add(instanced([boxMatrix(0, 0.006, -1.05, RAMP_FOOT - 0.1, 0.018, -1.0), boxMatrix(0, 0.006, 1.0, RAMP_FOOT - 0.1, 0.018, 1.05)], ctx.material(0xf2c230, { roughness: 0.7 })));
  const lipUp = instanced([boxMatrix(-0.42, 0.006, -1.0, 0, 0.018, 1.0)], plateMat);
  const lipDown = instanced([boxMatrix(-0.03, -0.42, -1.0, 0, 0.0, 1.0)], plateMat);
  g.add(shutter, lipUp, lipDown);

  const update = (n: FlowNode) => {
    const dock = n as TruckDock;
    const p = dock.truckPosition;
    trailer.visible = p > 0;
    shutter.visible = !dock.docked;
    lipUp.visible = dock.docked;
    lipDown.visible = !dock.docked;
    hook.visible = dock.docked;
    // Back the rig down the approach: the rear wheels follow the ground and the front wheels
    // tip it while they are on the slope. Docked, the rear sits against the bumpers.
    const ox = -(1 - p) * (L + 4) - 0.1;
    const xr = ox - 1.45;
    const xf = ox - L - 1.3;
    const yr = wellGround(xr, pad);
    const yf = wellGround(xf, pad);
    const a = -Math.atan2(yf - yr, xr - xf);
    trailer.rotation.z = a;
    trailer.position.set(xr + 1.45 * Math.cos(a), yr + 1.45 * Math.sin(a), 0);
  };
  update(d);
  return { object: shadow(g), update };
};

/** A crew: one person per member, moved every frame (the `operator` model slot if there is one). */
export const crewRenderer: EquipmentRenderer = (node, ctx) => {
  if (!(node instanceof Crew)) return null;
  const g = new Group();
  g.name = `crew:${node.id}`;
  const model = ctx.models?.get('operator');
  // Each member a different person (the model's variants and `vary`), the same every run.
  const base = keyOf(node.id);
  const animators: (ModelAnimator | null)[] = [];
  const figures = node.members.map((_, i) => {
    let o: Object3D;
    if (model) {
      const { object, model: m } = model.copyFor((base + Math.imul(i + 1, 0x9e3779b1)) >>> 0);
      o = object;
      animators.push(m.animations.length && model.spec.animation ? new ModelAnimator(o, m) : null);
    } else o = operatorFigure(ctx, 0, 0);
    o.traverse((c) => {
      c.castShadow = true;
    });
    g.add(o);
    return o;
  });
  // Where each asking node is, to face it while working there.
  let where: Map<string, { x: number; z: number }> | null = null;
  const centreOf = (sim: Simulation | undefined, id: string | undefined) => {
    if (!sim || !id) return null;
    if (!where) {
      where = new Map();
      for (const nd of sim.nodes) {
        const o = (nd as Partial<{ frame: { origin: { x: number; z: number } } }>).frame?.origin;
        if (o) where.set(nd.id, { x: o.x, z: o.z });
      }
    }
    return where.get(id) ?? null;
  };
  const update = (n: FlowNode, sim?: Simulation) => {
    (n as Crew).members.forEach((m, i) => {
      const o = figures[i]!;
      o.position.set(m.pos.x, m.pos.y, m.pos.z);
      // Walking: face along the walk. Working: face what they work on (the node that asked
      // for them), unless they stand on it. The figure's front is +x.
      let yaw = -m.yaw; // rotation about y
      if (m.state === 'working') {
        const c = centreOf(sim, m.task?.from);
        if (c && Math.hypot(c.x - m.pos.x, c.z - m.pos.z) > 0.3) yaw = Math.atan2(-(c.z - m.pos.z), c.x - m.pos.x);
      }
      o.rotation.y = yaw;
      // Walking, working or waiting, each out of step with the others.
      if (sim) animators[i]?.poseState(m.state, sim.time + i * 0.37);
    });
  };
  update(node);
  const riders = figures.map((o, i) => figureRider(`${node.id}/member/${i}`, `${node.id}, person ${i + 1}`, o));
  return { object: g, update, riders };
};

/**
 * Live vehicles: bodies at their reported positions, a tote on loaded ones, a
 * red beacon on faulted ones; stale vehicles (not heard from lately) are drawn
 * low and grey. The `vehicle:<kind>` / `vehicle` model slot replaces the body.
 */
export const liveFleetRenderer: EquipmentRenderer = (node, ctx) => {
  if (!(node instanceof LiveFleet)) return null;
  const f = node;
  const g = new Group();
  g.name = `live:${f.id}`;
  const n = f.max;
  const body = f.kind === 'forklift' ? 0xe0882f : f.kind === 'agv' ? 0x4f6d8f : 0x2f3640;
  const bodies = new Movers(n, ctx.material(body, { roughness: 0.5, metalness: 0.2 }), `live:${f.id}:bodies`);
  const stale = new Movers(n, ctx.material(0x9aa0a6, { roughness: 0.8 }), `live:${f.id}:stale`);
  const totes = new Movers(n, ctx.material(ctx.theme.load, { roughness: 0.6 }), `live:${f.id}:loads`);
  const beacons = new Movers(n, ctx.material(0xd93025, { roughness: 0.3 }), `live:${f.id}:faults`);
  g.add(bodies.mesh, stale.mesh, totes.mesh, beacons.mesh);
  const L = f.kind === 'forklift' ? 1.6 : 1.0;
  const W = f.kind === 'forklift' ? 1.0 : 0.7;
  const update = (nd: FlowNode) => {
    let b = 0;
    let s = 0;
    let t = 0;
    let e = 0;
    for (const v of (nd as LiveFleet).vehicles) {
      const { x, y, z } = v.pos;
      if (v.stale) stale.set(s++, x, y, z, v.yaw, L, 0.2, W);
      else bodies.set(b++, x, y, z, v.yaw, L, 0.3, W);
      if (v.loaded) totes.set(t++, x, y + 0.3, z, v.yaw, 0.6, 0.35, 0.4);
      if (v.error) beacons.set(e++, x, y + (v.loaded ? 0.7 : 0.35), z, v.yaw, 0.12, 0.12, 0.12);
    }
    bodies.done(b);
    stale.done(s);
    totes.done(t);
    beacons.done(e);
  };
  update(f);
  return { object: shadow(g), update };
};

export const handlingRenderers: EquipmentRenderer[] = [sorterRenderer, workstationRenderer, fleetRenderer, palletizerRenderer, dockRenderer, crewRenderer, liveFleetRenderer];
