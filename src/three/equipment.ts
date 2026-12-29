import {
  CylinderGeometry,
  SphereGeometry,
  DoubleSide,
  FrontSide,
  Euler,
  Group,
  InstancedMesh,
  type BufferGeometry,
  type Material,
  type Side,
  Matrix4,
  Mesh,
  MeshStandardMaterial,
  type Object3D,
  Quaternion,
  Vector3,
} from 'three';
import { Station } from '../core/equipment/station.js';
import { type AisleFrontLane, StorageAisle } from '../core/equipment/storage.js';
import { VerticalLift } from '../core/equipment/lift.js';
import { WorkstationPort } from '../core/equipment/workstation.js';
import type { FlowNode } from '../core/load.js';
import { type Pose, toWorld } from '../core/math.js';
import type { Simulation } from '../core/simulation.js';
import { Track } from '../core/track.js';
import { animate, handlingRenderers, instanced, operatorFigure, orientedBox, seatedOperator, shadow } from './handling.js';
import { applyYawPitch, boxMatrix, rectProfile, sweep, unitBox } from './geometry.js';
import { ModelAnimator, type ModelLibrary, place, type PreparedModel } from './models.js';
import type { Theme } from './theme.js';
import { type Strings, defaultStrings } from './strings.js';

/** What an equipment renderer gives back: a static object, and optionally a per-frame update. */
export interface EquipmentVisual {
  object: Object3D;
  /** Called every frame with the node of the same id in the current simulation. */
  update?(node: FlowNode, sim: Simulation): void;
  /** Things in this equipment that move and can be ridden: vehicles, people, shuttles, lift carriages (`FlowView.ride`). */
  riders?: Rider[];
}

/**
 * Something that moves and that the ride view can look out of: a person, a
 * vehicle, a shuttle. `eye` gives where its eyes (or camera) are now and which
 * way they look, from the node of the same id in the current simulation.
 */
export interface Rider {
  /** Unique in the view, e.g. "forklifts/vehicle/2". */
  id: string;
  /** Shown and announced, e.g. "Forklift 3". */
  label: string;
  /** The eye now (world metres; yaw 0 looks along +x, π/2 along +z; pitch up +), or null when it isn't in the scene. */
  eye(node: FlowNode, out: Pose): Pose | null;
  /** Its own body, hidden from the camera while riding (it would block the view). */
  object?: Object3D;
}

export interface BuildContext {
  theme: Theme;
  material(color: number, opts?: { side?: Side; roughness?: number; metalness?: number }): Material;
  /** Models that replace built-in shapes, by slot. */
  models?: ModelLibrary | null;
  /** True when a floor support at (x, z) up to `top` would pass through other equipment. */
  blocked?: (x: number, z: number, top: number, self: string) => boolean;
  /** Height that conveyor hangers reach up to, in metres. Default 6. */
  ceiling?: number;
  /** The view's text, for the names of riders (`rider`). Default: English. */
  strings?: Pick<Strings, 'rider'>;
}

/** Builds the visual for one node, or returns null if it does not handle that node. */
export type EquipmentRenderer = (node: FlowNode, ctx: BuildContext) => EquipmentVisual | null;

/** Check the options FlowView and FlowScene share: `ceiling` (metres > 0) and `renderers` (a list of functions). */
export function checkViewParts(owner: string, ceiling: unknown, renderers: unknown): void {
  if (ceiling !== undefined && !(typeof ceiling === 'number' && ceiling > 0 && ceiling < Infinity))
    throw new RangeError(`${owner}: ceiling must be a height in metres > 0, got ${shown(ceiling)}`);
  if (renderers !== undefined && !(Array.isArray(renderers) && renderers.every((r) => typeof r === 'function')))
    throw new TypeError(`${owner}: renderers must be a list of functions (node, ctx) => visual | null, got ${shown(renderers)}`);
}

/** A value for an error message: strings quoted, objects by kind. */
export const shown = (v: unknown): string =>
  typeof v === 'string' ? JSON.stringify(v) : v === null ? 'null' : Array.isArray(v) ? 'a list' : typeof v === 'object' ? 'an object' : typeof v === 'function' ? 'a function' : String(v);

/** A roller: a 1 × 1 × 1 cylinder with its axis along z, base at y = 0. One per conveyor: a module-wide one would be shared, and freed, by every view on the page. */
const rollerShape = () => new CylinderGeometry(0.5, 0.5, 1, 14, 1).rotateX(Math.PI / 2).translate(0, 0.5, 0);
const _tq = new Quaternion();
const _te = new Euler();
/** A part at a point on a path, following its yaw and pitch (rollers on an incline lie in it), `dy` below the point. */
function tilted(p: { x: number; y: number; z: number; yaw: number; pitch: number }, dy: number, sx: number, sy: number, sz: number): Matrix4 {
  _te.set(0, -p.yaw, p.pitch, 'YZX');
  _tq.setFromEuler(_te);
  return new Matrix4().compose(new Vector3(p.x, p.y + dy, p.z), _tq, new Vector3(sx || 1e-3, sy || 1e-3, sz || 1e-3));
}

/** Static copies of a model slot's model (or of a plain box when there is none), one per matrix. */
function parts(model: PreparedModel | undefined, matrices: Matrix4[], fallback: Material, name: string, shape: BufferGeometry = unitBox()): Group {
  if (!model) {
    const g = new Group();
    g.name = name;
    g.add(instanced(matrices, fallback, shape));
    return g;
  }
  const set = new PartSet(model, fallback, matrices.length, name);
  matrices.forEach((m, i) => set.set(i, m));
  set.done();
  for (const m of set.group.children) m.frustumCulled = true;
  return set.group;
}

// ---------------------------------------------------------------- conveyor

/** Conveyor bed width for a track: the widest load we expect, plus margin. */
export const DEFAULT_BELT_WIDTH = 0.56;

export const trackRenderer: EquipmentRenderer = (node, ctx) => {
  if (!(node instanceof Track)) return null;
  const width = node.width ?? DEFAULT_BELT_WIDTH;
  const g = new Group();
  g.name = `track:${node.id}`;
  // On a roller conveyor the rollers are the running surface; the bed sits below them.
  const roller = node.style === 'roller';
  const belt = new Mesh(sweep(node.path, roller ? rectProfile(width, -0.075, -0.06, 0) : rectProfile(width, -0.06, 0, 0)), ctx.material(ctx.theme.belt, { side: DoubleSide }));
  const sideW = 0.04;
  const sides = new Mesh(
    sweep(node.path, rectProfile(sideW, -0.14, 0.05, width / 2 + sideW / 2)),
    ctx.material(ctx.theme.frame, { side: DoubleSide, metalness: 0.3 }),
  );
  const sides2 = new Mesh(
    sweep(node.path, rectProfile(sideW, -0.14, 0.05, -width / 2 - sideW / 2)),
    sides.material,
  );
  g.add(belt, sides, sides2);
  if (node.style === 'roller') {
    // Rollers across the bed every 0.15 m, standing just proud of it.
    const rollers: Matrix4[] = [];
    const rp = { x: 0, y: 0, z: 0, yaw: 0, pitch: 0 };
    const model = ctx.models?.get('track.roller');
    // A roller model keeps its size along the belt and its height; only its length is fitted across.
    const across = model ? (width - 0.02) / (model.size.z || 1) : 0;
    for (let s = 0.075; s < node.length; s += 0.15) {
      node.path.pointAt(s, rp);
      rollers.push(model ? tilted(rp, 0, 1, 1, across) : tilted(rp, -0.05, 0.05, 0.05, width - 0.02));
    }
    if (rollers.length) g.add(parts(model, rollers, ctx.material(ctx.theme.frame, { metalness: 0.6, roughness: 0.35 }), `track:${node.id}:rollers`, rollerShape()));
  }
  // Supports about every 1.5 m when the conveyor is off the floor: legs down
  // to the floor (moved along the belt, or left out, where they would hit
  // something below), or hangers up to the ceiling.
  const legs: Matrix4[] = [];
  const frames: Matrix4[] = [];
  const braces: Matrix4[] = [];
  const support = ctx.models?.get('track.support');
  const p = { x: 0, y: 0, z: 0, yaw: 0, pitch: 0 };
  const q = { x: 0, y: 0, z: 0, yaw: 0, pitch: 0 };
  const count = Math.max(1, Math.round(node.length / 1.5));
  const ceiling = ctx.ceiling ?? 6;
  const pair = (s: number): [number, number][] => {
    node.path.pointAt(Math.max(0, Math.min(node.length, s)), p);
    const lx = Math.sin(p.yaw) * (width / 2);
    const lz = -Math.cos(p.yaw) * (width / 2);
    return [-1, 1].map((k) => [p.x + lx * k, p.z + lz * k]);
  };
  let high = false;
  for (let i = 0; node.supports !== 'none' && i <= count; i++) {
    const s0 = (i / count) * node.length;
    node.path.pointAt(s0, p);
    if (p.y < 0.25) continue;
    if (node.supports === 'hangers') {
      if (p.y + 0.05 >= ceiling) {
        high = true;
        continue;
      }
      for (const [x, z] of pair(s0)) legs.push(boxMatrix(x - 0.015, p.y + 0.05, z - 0.015, x + 0.015, ceiling, z + 0.015));
      continue;
    }
    for (const ds of [0, 0.3, -0.3, 0.6, -0.6]) {
      const at = pair(s0 + ds);
      const top = p.y - 0.14;
      if (ctx.blocked && at.some(([x, z]) => ctx.blocked!(x, z, p.y, node.id))) continue;
      if (support) {
        node.path.pointAt(Math.max(0, Math.min(node.length, s0 + ds)), q);
        frames.push(orientedBox(q.x, 0, q.z, q.yaw, 0.08, top, width + 2 * sideW));
      } else {
        // An H-frame: two legs with foot plates, a cross brace low down and one under the bed.
        for (const [x, z] of at) {
          legs.push(boxMatrix(x - 0.025, 0, z - 0.025, x + 0.025, top, z + 0.025));
          legs.push(boxMatrix(x - 0.06, 0, z - 0.06, x + 0.06, 0.008, z + 0.06));
        }
        node.path.pointAt(Math.max(0, Math.min(node.length, s0 + ds)), q);
        const span = width + 2 * sideW;
        if (top > 0.45) braces.push(orientedBox(q.x, Math.min(0.25, top * 0.3), q.z, q.yaw, 0.03, 0.03, span));
        braces.push(orientedBox(q.x, top - 0.04, q.z, q.yaw, 0.04, 0.04, span));
      }
      break;
    }
  }
  if (high) console.warn(`openflow3d: conveyor "${node.id}" is at or above the ceiling (${ceiling} m) in places; no hangers there`);
  if (legs.length) g.add(instanced(legs, ctx.material(ctx.theme.frame, { metalness: 0.3 })));
  if (braces.length) g.add(instanced(braces, ctx.material(ctx.theme.frame, { metalness: 0.3 })));
  if (frames.length) g.add(parts(support, frames, ctx.material(ctx.theme.frame, { metalness: 0.3 }), `track:${node.id}:supports`));
  return { object: shadow(g) };
};

// ---------------------------------------------------------------- storage aisle

/** A front lane as storage-front.ts keeps it: its first place's x, the z of its in and out places, and its places. */
type LaneGeometry = AisleFrontLane & { readonly x: number; readonly inZ: number; readonly outZ: number; readonly cap: number };

export const storageRenderer: EquipmentRenderer = (node, ctx) => {
  if (!(node instanceof StorageAisle)) return null;
  const a = node;
  const t = ctx.theme;
  const root = new Group();
  root.name = `aisle:${a.id}`;
  root.position.set(a.frame.origin.x, a.frame.origin.y, a.frame.origin.z);
  applyYawPitch(root, a.frame.yaw);

  const x0 = a.frontLength;
  const x1 = a.frontLength + a.rackLength;
  const top = a.levelY(a.levels - 1) + a.levelHeight;
  const inner = a.aisleWidth / 2;
  const outer = inner + a.depth * a.slotDepth;
  const post = 0.06;

  // Uprights at every bay boundary, front and back of each rack.
  const uprights: Matrix4[] = [];
  // Where a rack section ends (bayGroup, uprightGap), the next one starts past the gap on its own upright.
  const posts: number[] = [];
  for (let b = 0; b < a.bays; b++) {
    const lo = a.bayX(b) - a.bayPitch / 2;
    if (b === 0 || Math.abs(lo - (a.bayX(b - 1) + a.bayPitch / 2)) > 1e-6) posts.push(lo);
    if (b > 0 && Math.abs(lo - (a.bayX(b - 1) + a.bayPitch / 2)) > 1e-6) posts.push(a.bayX(b - 1) + a.bayPitch / 2);
    else if (b > 0) posts.push(lo);
  }
  posts.push(a.bayX(a.bays - 1) + a.bayPitch / 2);
  for (const x of posts) {
    for (const z of [-outer, -inner, inner, outer]) {
      uprights.push(boxMatrix(x - post / 2, 0, z - post / 2, x + post / 2, top, z + post / 2));
    }
  }
  root.add(instanced(uprights, ctx.material(t.upright, { metalness: 0.4, roughness: 0.5 })));

  // Beams under every level on each rack line, plus shuttle rails.
  const beams: Matrix4[] = [];
  const rails: Matrix4[] = [];
  for (let l = 0; l < a.levels; l++) {
    const y = a.levelY(l);
    for (let k = 0; k < a.tiers; k++) for (const z of [-outer, -inner, inner, outer]) beams.push(boxMatrix(x0, y + k * a.tierHeight - 0.09, z - 0.03, x1, y + k * a.tierHeight - 0.02, z + 0.03));
    for (const z of [-0.42, 0.42]) rails.push(boxMatrix(0.5, y - 0.1, z - 0.025, x1, y - 0.07, z + 0.025));
  }
  root.add(instanced(beams, ctx.material(t.beam, { roughness: 0.6 })));
  root.add(instanced(rails, ctx.material(t.frame, { metalness: 0.5 })));

  // In-rack buffer conveyors (inbound on -z, outbound on +z) and front infeed/outfeed queues.
  const buffers: Matrix4[] = [];
  // (bufferBeside moves them out into the rack line, from the lifts to opposite the shuttle's stop)
  const bz = a.bufferZ, bufEnd = a.inBufferPlace(0)[0] + 0.35, bufStart = a.beside ? a.liftX - a.liftHalf : a.outBufferPlace(0)[0] - 0.35;
  for (let l = 0; l < a.levels; l++) {
    const y = a.levelY(l);
    for (const z of [-bz, bz]) buffers.push(boxMatrix(bufStart, y - 0.06, z - 0.28, bufEnd, y, z + 0.28));
  }
  if (a.front) {
    // Front lanes (since 1.4) in place of the one infeed and outfeed: each lane's places at its height, on its in side
    // and (out and both lanes) its out side, from its first place (by the lift) back, 0.7 m apart (storage-front.ts).
    for (const L of a.front as readonly LaneGeometry[]) {
      const lo = L.x - (L.cap - 1) * 0.7 - 0.35;
      for (const z of new Set([...(L.role !== 'out' ? [L.inZ] : []), ...(L.role !== 'in' ? [L.outZ] : [])])) buffers.push(boxMatrix(lo, L.height - 0.06, z - 0.28, L.x + 0.35, L.height, z + 0.28));
    }
  } else {
    const qLen = 0.8 + (a.queueCapacity - 1) * 0.7 + 0.35;
    const fz = a.feedBeside ? a.bufferZ : 0.4; // (feedBeside: in the rack line, in line with the buffers)
    for (const z of [-fz, fz]) buffers.push(boxMatrix(-qLen, a.transferHeight - 0.06, z - 0.28, -0.45, a.transferHeight, z + 0.28));
  }
  root.add(instanced(buffers, ctx.material(t.belt, { roughness: 0.8 })));

  // Lift masts.
  const lifts = a.liftStates();
  const masts: Matrix4[] = [];
  for (const l of lifts) {
    for (const k of [-1, 1]) {
      const dx = a.liftX + k * (a.liftHalf + 0.02);
      masts.push(boxMatrix(dx - 0.04, 0, l.z - 0.3, dx + 0.04, top + 0.3, l.z - 0.24));
    }
  }
  // The lift for shuttles only (shuttle.changeLift, since 1.4): masts by the rack's inner faces, either side of where it stands.
  const sl = a.shuttleLiftState();
  if (sl) for (const k of [-1, 1]) for (const z of [inner - 0.07, 0.07 - inner]) masts.push(boxMatrix(sl.x + k * 0.5 - 0.04, 0, z - 0.03, sl.x + k * 0.5 + 0.04, top + 0.3, z + 0.03));
  root.add(instanced(masts, ctx.material(t.lift, { metalness: 0.5 })));

  // Moving parts: each shuttle (one per level, or per shuttle in its band), one carriage per lift and the shuttle lift's.
  const count = a.shuttleStates().length;
  const shuttles = new PartSet(ctx.models?.get('aisle.shuttle'), ctx.material(t.shuttle, { metalness: 0.3, roughness: 0.4 }), count, `aisle:${a.id}:shuttles`);
  const carriages = new PartSet(ctx.models?.get('aisle.lift'), ctx.material(t.lift, { metalness: 0.4 }), lifts.length + (sl ? 1 : 0), `aisle:${a.id}:lifts`);
  root.add(shuttles.group, carriages.group);

  const update = (n: FlowNode) => {
    const aisle = n as StorageAisle;
    const ss = aisle.shuttleStates();
    for (let i = 0; i < ss.length; i++) {
      const { x, y, z } = ss[i]!;
      shuttles.set(i, boxMatrix(x - 0.42, y - 0.14, z - 0.38, x + 0.42, y - 0.01, z + 0.38));
    }
    shuttles.done();
    const ls = aisle.liftStates();
    for (let i = 0; i < ls.length; i++) {
      const s = ls[i]!;
      carriages.set(i, boxMatrix(aisle.liftX - aisle.liftHalf, s.y - 0.1, s.z - 0.33, aisle.liftX + aisle.liftHalf, s.y - 0.01, s.z + 0.33));
    }
    const c = aisle.shuttleLiftState();
    // its deck just under a shuttle riding it
    if (c) carriages.set(ls.length, boxMatrix(c.x - 0.46, c.y - 0.2, -0.46, c.x + 0.46, c.y - 0.15, 0.46));
    carriages.done();
  };
  update(a);
  // Ride a shuttle (facing the way it last moved) or a lift carriage (facing the conveyors).
  const lastX: number[] = a.shuttleStates().map((s) => s.x);
  const facing: number[] = lastX.map(() => 0);
  const riders: Rider[] = [];
  for (let l = 0; l < count; l++) {
    riders.push({
      id: `${a.id}/shuttle/${l}`,
      label: (ctx.strings ?? defaultStrings).rider('shuttle', a.id, l + 1),
      eye: (n, out) => {
        const aisle = n as StorageAisle;
        const s = aisle.shuttleStates()[l];
        if (s === undefined) return null;
        const x = s.x;
        if (Math.abs(x - lastX[l]!) > 1e-4) facing[l] = x < lastX[l]! ? Math.PI : 0;
        lastX[l] = x;
        toWorld(aisle.frame, x + (facing[l] ? -0.3 : 0.3), s.y + 0.22, s.z, out, facing[l]);
        out.pitch = -0.08;
        return out;
      },
    });
  }
  lifts.forEach((_, i) =>
    riders.push({
      id: `${a.id}/lift/${i}`,
      label: (ctx.strings ?? defaultStrings).rider('lift', a.id, i + 1),
      eye: (n, out) => {
        const aisle = n as StorageAisle;
        const st = aisle.liftStates()[i];
        if (!st) return null;
        toWorld(aisle.frame, aisle.liftX + 0.2, st.y + 0.5, st.z, out, Math.PI);
        out.pitch = -0.1;
        return out;
      },
    }),
  );
  return { object: shadow(root), update, riders };
};

// ---------------------------------------------------------------- station

/** A station lower than this (in metres) stands on the floor: a marked area, no table. */
const FLOOR_LEVEL = 0.1;

export const stationRenderer: EquipmentRenderer = (node, ctx) => {
  if (!(node instanceof Station)) return null;
  const s = node;
  const t = ctx.theme;
  const g = new Group();
  g.name = `station:${s.id}`;
  g.position.set(s.frame.origin.x, 0, s.frame.origin.z);
  applyYawPitch(g, s.frame.yaw);
  const animators: ModelAnimator[] = [];
  const whole = ctx.models?.get('station');
  if (whole) {
    g.add(place(whole, animators));
    return { object: shadow(g), update: animate(animators) };
  }
  const h = s.frame.origin.y;
  const span = s.rows * s.slotPitch + 0.3;
  const half = Math.max(0.45, (s.columns * s.slotPitch) / 2 + 0.1);
  if (h < FLOOR_LEVEL) {
    // On the floor: a marked area (e.g. a pallet buffer), with a mark for each position.
    const marks: Matrix4[] = [];
    const line = 0.06;
    const y1 = 0.012;
    marks.push(boxMatrix(-half, 0, -span / 2, half, y1, -span / 2 + line), boxMatrix(-half, 0, span / 2 - line, half, y1, span / 2));
    marks.push(boxMatrix(-half, 0, -span / 2, -half + line, y1, span / 2), boxMatrix(half - line, 0, -span / 2, half, y1, span / 2));
    const p = s.slotPitch;
    for (let r = 0; r < s.rows; r++)
      for (let c = 0; c < s.columns; c++) {
        const x = (c - (s.columns - 1) / 2) * p;
        const z = (r - (s.rows - 1) / 2) * p;
        // Corner ticks of each position.
        for (const [dx, dz] of [[-1, -1], [1, -1], [-1, 1], [1, 1]] as const) {
          const cx = x + dx * (p / 2 - 0.12);
          const cz = z + dz * (p / 2 - 0.12);
          marks.push(boxMatrix(cx - 0.1, 0, cz - 0.02, cx + 0.1, y1 - 0.002, cz + 0.02), boxMatrix(cx - 0.02, 0, cz - 0.1, cx + 0.02, y1 - 0.002, cz + 0.1));
        }
      }
    g.add(instanced(marks, ctx.material(0xf2c230, { roughness: 0.9 })));
    if (s.operator === 'human' && !s.crew) g.add(operatorFigure(ctx, s.operatorAt[0], s.operatorAt[1]));
    return { object: g };
  }
  const table = instanced([boxMatrix(-half, 0, -span / 2, half, Math.max(0.05, h), span / 2)], ctx.material(t.station));
  g.add(table);
  if (s.operator === 'none') {
    // A machine: the base, closed end walls and a roof over the load area; open on the ±x sides.
    const top = Math.max(0.05, h) + 0.9;
    g.add(
      instanced(
        [
          boxMatrix(-half, 0, -span / 2 - 0.06, half, top, -span / 2),
          boxMatrix(-half, 0, span / 2, half, top, span / 2 + 0.06),
          boxMatrix(-half, top - 0.06, -span / 2 - 0.06, half, top, span / 2 + 0.06),
        ],
        ctx.material(t.frame, { metalness: 0.3 }),
      ),
    );
    return { object: shadow(g) };
  }
  if (s.crew) return { object: shadow(g) }; // the crew's people are drawn by the crew
  // The operator, facing the load area.
  return seatedOperator(ctx, g, s.id, s.id, s.operatorAt);
};

// ---------------------------------------------------------------- whole-node models

/**
 * Uses the `node:<id>` model slot, if there is one, in place of the built-in
 * visual. A workstation is two nodes in the simulation, its ports; the model
 * of `node:<workstation id>` stands at the workstation, in place of its tables
 * and operator.
 */
export const modelRenderer: EquipmentRenderer = (node, ctx) => {
  let model = ctx.models?.get(`node:${node.id}`);
  let placed: object = node;
  let id = node.id;
  if (!model && node instanceof WorkstationPort && node.role === 'source') {
    placed = node.station;
    id = node.station.id;
    model = ctx.models?.get(`node:${id}`);
  }
  if (!model) return null;
  const g = new Group();
  g.name = `model:${id}`;
  const frame = (placed as { frame?: { origin: { x: number; y: number; z: number }; yaw: number } }).frame;
  if (frame) {
    g.position.set(frame.origin.x, frame.origin.y, frame.origin.z);
    applyYawPitch(g, frame.yaw);
  } else if (node instanceof Track) {
    const p = { x: 0, y: 0, z: 0, yaw: 0, pitch: 0 };
    node.path.pointAt(0, p);
    g.position.set(p.x, p.y, p.z);
    applyYawPitch(g, p.yaw);
  }
  const animators: ModelAnimator[] = [];
  g.add(place(model, animators));
  return { object: shadow(g), update: animate(animators) };
};

/**
 * Instanced copies of a part (a model's meshes, or a plain box), each placed
 * by a unit-box matrix.
 */
class PartSet {
  readonly group = new Group();
  private readonly meshes: InstancedMesh[];
  private readonly parts: { matrix: Matrix4 | null }[];
  private readonly tmp: Matrix4 | null;

  constructor(model: PreparedModel | undefined, fallback: Material, count: number, name: string) {
    this.group.name = name;
    if (model) {
      this.parts = model.parts.map((p) => ({ matrix: p.matrix }));
      this.meshes = model.parts.map((p) => new InstancedMesh(p.geometry, p.material, Math.max(1, count)));
      this.tmp = model.parts[0]!.matrix.clone();
    } else {
      this.parts = [{ matrix: null }];
      this.meshes = [new InstancedMesh(unitBox(), fallback, Math.max(1, count))];
      this.tmp = null;
    }
    for (const m of this.meshes) {
      m.count = count;
      m.frustumCulled = false;
      this.group.add(m);
    }
  }

  set(i: number, m: Matrix4): void {
    for (let k = 0; k < this.meshes.length; k++) {
      const pm = this.parts[k]!.matrix;
      this.meshes[k]!.setMatrixAt(i, pm && this.tmp ? this.tmp.multiplyMatrices(m, pm) : m);
    }
  }

  done(): void {
    for (const m of this.meshes) {
      m.instanceMatrix.needsUpdate = true;
      m.computeBoundingSphere();
    }
  }
}

// ---------------------------------------------------------------- vertical lift

/**
 * A vertical lift: four mast posts with a top frame round the shaft, and the
 * carriage (a deck with side rails) that follows the simulation. The slot
 * `lift.vertical` replaces the mast, placed at the lift's foot in its frame.
 */
export const verticalLiftRenderer: EquipmentRenderer = (node, ctx) => {
  if (!(node instanceof VerticalLift)) return null;
  const l = node;
  const t = ctx.theme;
  const g = new Group();
  g.name = `lift:${l.id}`;
  g.position.set(l.frame.origin.x, l.frame.origin.y, l.frame.origin.z);
  applyYawPitch(g, l.frame.yaw);
  const half = (l.carriageLoads * l.pitch) / 2 + 0.05;
  const w = 0.45;
  const top = Math.max(...l.levels) - l.frame.origin.y + 1.2;
  const animators: ModelAnimator[] = [];
  const mast = ctx.models?.get('lift.vertical');
  if (mast) g.add(place(mast, animators));
  else {
    const p = 0.06;
    const posts: Matrix4[] = [];
    for (const x of [-half - p, half]) for (const z of [-w - p, w]) posts.push(boxMatrix(x, 0, z, x + p, top, z + p));
    // Top frame and a cross brace every 2 m on the two closed sides (±z).
    for (const z of [-w - p, w]) {
      posts.push(boxMatrix(-half - p, top - 0.08, z, half + p, top, z + p));
      for (let y = 2; y < top - 0.5; y += 2) posts.push(boxMatrix(-half - p, y, z, half + p, y + 0.05, z + p));
    }
    g.add(instanced(posts, ctx.material(t.frame, { metalness: 0.4 })));
  }
  const car = new Group();
  car.name = 'carriage';
  car.add(
    instanced(
      [
        boxMatrix(-half, -0.1, -w + 0.02, half, -0.02, w - 0.02), // deck under the load's running surface
        boxMatrix(-half, -0.02, -w + 0.02, half, 0.12, -w + 0.06), // side rails
        boxMatrix(-half, -0.02, w - 0.06, half, 0.12, w - 0.02),
      ],
      ctx.material(t.lift, { metalness: 0.3 }),
    ),
  );
  g.add(car);
  const update = (n: FlowNode, sim: Simulation) => {
    const lift = n as VerticalLift;
    car.position.y = lift.carriageY(sim.time) - lift.frame.origin.y;
    for (const a of animators) a.update(n, sim);
  };
  update(l, l.sim);
  return { object: shadow(g), update };
};

export const defaultRenderers: EquipmentRenderer[] = [modelRenderer, trackRenderer, storageRenderer, stationRenderer, verticalLiftRenderer, ...handlingRenderers];

/**
 * Add a renderer to `defaultRenderers`, after the model-slot one, so every view draws with it
 * (experimental; `openflow3d/equipment-extra/three` registers its own on import). Adding one twice does nothing.
 */
export function registerRenderer(r: EquipmentRenderer): void {
  if (!defaultRenderers.includes(r)) defaultRenderers.splice(1, 0, r);
}

/** A cache of standard materials keyed by colour and options. */
export function materialCache(): BuildContext['material'] & { dispose(): void; owns(m: unknown): boolean } {
  const cache = new Map<string, Material>();
  const fn = ((color: number, opts: Parameters<BuildContext['material']>[1] = {}) => {
    const key = `${color}|${opts.side ?? FrontSide}|${opts.roughness ?? 0.7}|${opts.metalness ?? 0.05}`;
    let m = cache.get(key);
    if (!m) {
      m = new MeshStandardMaterial({
        color,
        roughness: opts.roughness ?? 0.7,
        metalness: opts.metalness ?? 0.05,
        side: opts.side ?? FrontSide,
      });
      cache.set(key, m);
    }
    return m;
  }) as BuildContext['material'] & { dispose(): void; owns(m: unknown): boolean };
  fn.owns = (m) => [...cache.values()].includes(m as Material);
  fn.dispose = () => {
    for (const m of cache.values()) m.dispose();
    cache.clear();
  };
  return fn;
}
