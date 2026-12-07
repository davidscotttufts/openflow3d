import {
  CylinderGeometry,
  SphereGeometry,
  DoubleSide,
  Group,
  InstancedMesh,
  type Material,
  type Matrix4,
  Mesh,
  MeshStandardMaterial,
  type Object3D,
} from 'three';
import { Station } from '../core/equipment/station.js';
import { StorageAisle } from '../core/equipment/storage.js';
import type { FlowNode } from '../core/load.js';
import type { Simulation } from '../core/simulation.js';
import { Track } from '../core/track.js';
import { applyYawPitch, boxMatrix, rectProfile, sweep, unitBox } from './geometry.js';
import type { Theme } from './theme.js';

/** What an equipment renderer gives back: a static object, and optionally a per-frame update. */
export interface EquipmentVisual {
  object: Object3D;
  /** Called every frame with the node of the same id in the current simulation. */
  update?(node: FlowNode, sim: Simulation): void;
}

export interface BuildContext {
  theme: Theme;
  material(color: number, opts?: { side?: typeof DoubleSide; roughness?: number; metalness?: number }): Material;
}

/** Builds the visual for one node, or returns null if it does not handle that node. */
export type EquipmentRenderer = (node: FlowNode, ctx: BuildContext) => EquipmentVisual | null;

function shadow<T extends Object3D>(o: T, cast = true, receive = true): T {
  o.traverse((c) => {
    c.castShadow = cast;
    c.receiveShadow = receive;
  });
  return o;
}

function instanced(matrices: Matrix4[], material: Material, geometry = unitBox()): InstancedMesh {
  const mesh = new InstancedMesh(geometry, material, Math.max(1, matrices.length));
  matrices.forEach((m, i) => mesh.setMatrixAt(i, m));
  mesh.count = matrices.length;
  mesh.instanceMatrix.needsUpdate = true;
  mesh.computeBoundingSphere();
  return mesh;
}

// ---------------------------------------------------------------- conveyor

/** Conveyor bed width for a track: the widest load we expect, plus margin. */
export const DEFAULT_BELT_WIDTH = 0.56;

export const trackRenderer: EquipmentRenderer = (node, ctx) => {
  if (!(node instanceof Track)) return null;
  const width = node.width ?? DEFAULT_BELT_WIDTH;
  const g = new Group();
  g.name = `track:${node.id}`;
  const belt = new Mesh(sweep(node.path, rectProfile(width, -0.06, 0, 0)), ctx.material(ctx.theme.belt, { side: DoubleSide }));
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
  // Legs about every 1.5 m when the conveyor is off the floor.
  const legs: Matrix4[] = [];
  const p = { x: 0, y: 0, z: 0, yaw: 0, pitch: 0 };
  const count = Math.max(1, Math.round(node.length / 1.5));
  for (let i = 0; i <= count; i++) {
    node.path.pointAt((i / count) * node.length, p);
    if (p.y < 0.25) continue;
    const lx = Math.sin(p.yaw) * (width / 2);
    const lz = -Math.cos(p.yaw) * (width / 2);
    for (const k of [-1, 1]) {
      const x = p.x + lx * k;
      const z = p.z + lz * k;
      legs.push(boxMatrix(x - 0.025, 0, z - 0.025, x + 0.025, p.y - 0.14, z + 0.025));
    }
  }
  if (legs.length) g.add(instanced(legs, ctx.material(ctx.theme.frame, { metalness: 0.3 })));
  return { object: shadow(g) };
};

// ---------------------------------------------------------------- storage aisle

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
  const inner = 0.5;
  const outer = 0.5 + a.depth * a.slotDepth;
  const post = 0.06;

  // Uprights at every bay boundary, front and back of each rack.
  const uprights: Matrix4[] = [];
  for (let b = 0; b <= a.bays; b++) {
    const x = x0 + b * a.bayPitch;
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
    for (const z of [-outer, -inner, inner, outer]) beams.push(boxMatrix(x0, y - 0.09, z - 0.03, x1, y - 0.02, z + 0.03));
    for (const z of [-0.42, 0.42]) rails.push(boxMatrix(0.5, y - 0.1, z - 0.025, x1, y - 0.07, z + 0.025));
  }
  root.add(instanced(beams, ctx.material(t.beam, { roughness: 0.6 })));
  root.add(instanced(rails, ctx.material(t.frame, { metalness: 0.5 })));

  // In-rack buffer conveyors (inbound on -z, outbound on +z) and front infeed/outfeed queues.
  const buffers: Matrix4[] = [];
  const bufEnd = a.handoverX - 0.35;
  for (let l = 0; l < a.levels; l++) {
    const y = a.levelY(l);
    for (const z of [-0.4, 0.4]) buffers.push(boxMatrix(0.45, y - 0.06, z - 0.28, bufEnd, y, z + 0.28));
  }
  const qLen = 0.8 + (a.queueCapacity - 1) * 0.7 + 0.35;
  for (const z of [-0.4, 0.4]) buffers.push(boxMatrix(-qLen, a.transferHeight - 0.06, z - 0.28, -0.45, a.transferHeight, z + 0.28));
  root.add(instanced(buffers, ctx.material(t.belt, { roughness: 0.8 })));

  // Lift masts.
  const lifts = a.liftStates();
  const masts: Matrix4[] = [];
  for (const l of lifts) {
    for (const dx of [-0.42, 0.42]) masts.push(boxMatrix(dx - 0.04, 0, l.z - 0.3, dx + 0.04, top + 0.3, l.z - 0.24));
  }
  root.add(instanced(masts, ctx.material(t.lift, { metalness: 0.5 })));

  // Moving parts: one shuttle per level and one carriage per lift.
  const shuttleMat = ctx.material(t.shuttle, { metalness: 0.3, roughness: 0.4 });
  const shuttles = new InstancedMesh(unitBox(), shuttleMat, a.levels);
  shuttles.name = `aisle:${a.id}:shuttles`;
  const carriages = new InstancedMesh(unitBox(), ctx.material(t.lift, { metalness: 0.4 }), lifts.length);
  carriages.name = `aisle:${a.id}:lifts`;
  root.add(shuttles, carriages);

  const update = (n: FlowNode) => {
    const aisle = n as StorageAisle;
    const xs = aisle.shuttlePositions();
    for (let l = 0; l < xs.length; l++) {
      const x = xs[l]!;
      const y = aisle.levelY(l);
      shuttles.setMatrixAt(l, boxMatrix(x - 0.42, y - 0.14, -0.38, x + 0.42, y - 0.01, 0.38));
    }
    shuttles.instanceMatrix.needsUpdate = true;
    const ls = aisle.liftStates();
    for (let i = 0; i < ls.length; i++) {
      const s = ls[i]!;
      carriages.setMatrixAt(i, boxMatrix(-0.4, s.y - 0.1, s.z - 0.33, 0.4, s.y - 0.01, s.z + 0.33));
    }
    carriages.instanceMatrix.needsUpdate = true;
    shuttles.computeBoundingSphere();
    carriages.computeBoundingSphere();
  };
  update(a);
  return { object: shadow(root), update };
};

// ---------------------------------------------------------------- station

export const stationRenderer: EquipmentRenderer = (node, ctx) => {
  if (!(node instanceof Station)) return null;
  const s = node;
  const t = ctx.theme;
  const g = new Group();
  g.name = `station:${s.id}`;
  g.position.set(s.frame.origin.x, 0, s.frame.origin.z);
  applyYawPitch(g, s.frame.yaw);
  const h = s.frame.origin.y;
  const span = Math.max(1, s.capacity) * 0.7 + 0.3;
  const table = instanced([boxMatrix(-0.45, 0, -span / 2, 0.45, Math.max(0.05, h), span / 2)], ctx.material(t.station));
  g.add(table);
  // A simple operator figure on the far side.
  const mat = ctx.material(t.operator);
  const legs = new Mesh(new CylinderGeometry(0.13, 0.11, 0.85, 14), mat);
  legs.position.set(0.95, 0.425, 0);
  const torso = new Mesh(new CylinderGeometry(0.2, 0.16, 0.62, 16), mat);
  torso.position.set(0.95, 1.16, 0);
  const head = new Mesh(new SphereGeometry(0.12, 16, 12), ctx.material(0xe2c4a8));
  head.position.set(0.95, 1.62, 0);
  g.add(legs, torso, head);
  return { object: shadow(g) };
};

export const defaultRenderers: EquipmentRenderer[] = [trackRenderer, storageRenderer, stationRenderer];

/** A cache of standard materials keyed by colour and options. */
export function materialCache(): BuildContext['material'] & { dispose(): void } {
  const cache = new Map<string, Material>();
  const fn = ((color: number, opts: Parameters<BuildContext['material']>[1] = {}) => {
    const key = `${color}|${opts.side ?? 0}|${opts.roughness ?? 0.7}|${opts.metalness ?? 0.05}`;
    let m = cache.get(key);
    if (!m) {
      m = new MeshStandardMaterial({
        color,
        roughness: opts.roughness ?? 0.7,
        metalness: opts.metalness ?? 0.05,
        side: opts.side,
      });
      cache.set(key, m);
    }
    return m;
  }) as BuildContext['material'] & { dispose(): void };
  fn.dispose = () => {
    for (const m of cache.values()) m.dispose();
    cache.clear();
  };
  return fn;
}
