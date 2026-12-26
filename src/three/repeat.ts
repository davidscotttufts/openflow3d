// Repeat and mirror for imported models (`openflow3d/three/repeat`,
// experimental): a module repeated along a path as instances, and a model's
// mirror image with its faces still the right way out. View only: nothing
// here reads or changes a simulation. Opt-in: no page script imports this file.
import {
  type Material,
  type Object3D,
  Box3,
  BufferAttribute,
  BufferGeometry,
  Group,
  InstancedMesh,
  InterleavedBufferAttribute,
  Matrix4,
  Mesh,
  Quaternion,
  Vector3,
} from 'three';
import { type RepeatLayout, type RepeatOptions, type RepeatPlacement, type RepeatPoint, repeatAlong } from './repeat-layout.js';

export { REPEAT_LIMITS, REPEAT_REMAINDERS, repeatAlong, type RepeatLayout, type RepeatOptions, type RepeatPlacement, type RepeatPoint, type RepeatRemainder } from './repeat-layout.js';

/** Options for `repeatModel`. */
export interface RepeatModelOptions extends Omit<RepeatOptions, 'every'> {
  /** Distance along the path from one copy to the next, metres. Default: the model's own length along +X, so copies join end to end. */
  every?: number;
  /**
   * The x of the model's start: this point of the model is put on the path.
   * Default: the lowest x of the model, so a model drawn from 0 to its length,
   * or centred on its origin, both start where the path starts.
   */
  origin?: number;
}

/** A model repeated along a path. Add `object` to a scene; call `dispose()` when done. */
export interface RepeatedModel {
  /** The copies: one instanced mesh per mesh of the model, and a cut last copy as its own meshes. */
  object: Group;
  /** Where each copy is. */
  layout: RepeatLayout;
  /** Whole copies, drawn as instances. */
  instances: number;
  /** Draw calls for all the copies: the model's meshes, plus those of a cut last copy. */
  drawCalls: number;
  /** Objects of the model that are not repeated: skinned meshes, lines, points. */
  skipped: number;
  /**
   * Free what the repeat made: the instance buffers and a cut copy's
   * geometry. The model's own geometry and materials are yours and are left.
   */
  dispose(): void;
}

const isMesh = (o: Object3D): o is Mesh => (o as Mesh).isMesh === true;
const isPlainMesh = (o: Object3D): o is Mesh => isMesh(o) && !(o as { isSkinnedMesh?: boolean }).isSkinnedMesh && !(o as { isInstancedMesh?: boolean }).isInstancedMesh;

/** The meshes under `root` with their matrices in the root's own coordinates. */
function meshesOf(root: Object3D): { meshes: { mesh: Mesh; rel: Matrix4 }[]; skipped: number } {
  root.updateWorldMatrix(true, true);
  const inv = new Matrix4().copy(root.matrixWorld).invert();
  const meshes: { mesh: Mesh; rel: Matrix4 }[] = [];
  let skipped = 0;
  root.traverse((o) => {
    if (isPlainMesh(o)) meshes.push({ mesh: o, rel: new Matrix4().multiplyMatrices(inv, o.matrixWorld) });
    else if (isMesh(o) || (o as { isLine?: boolean }).isLine || (o as { isPoints?: boolean }).isPoints) skipped++;
  });
  return { meshes, skipped };
}

/** The matrix that puts a model drawn along +X from `origin` at a placement. */
function placementMatrix(p: RepeatPlacement, origin: number, out: Matrix4): Matrix4 {
  const yaw = new Quaternion().setFromAxisAngle(new Vector3(0, 1, 0), p.yaw);
  const pitch = new Quaternion().setFromAxisAngle(new Vector3(0, 0, 1), p.pitch);
  out.compose(new Vector3(p.position[0], p.position[1], p.position[2]), yaw.multiply(pitch), new Vector3(p.scale, 1, 1));
  return out.multiply(new Matrix4().makeTranslation(-origin, 0, 0));
}

/**
 * A copy of `geometry` with everything beyond `x = max` cut away. Triangles
 * that cross the plane are cut along it; every attribute is carried over to
 * the new corners. Material groups are kept. The geometry given is not changed.
 */
export function cutGeometry(geometry: BufferGeometry, max: number): BufferGeometry {
  if (typeof max !== 'number' || !Number.isFinite(max)) throw new RangeError('cutGeometry: max must be a finite number');
  const src = geometry.index ? geometry.toNonIndexed() : geometry;
  const names = Object.keys(src.attributes);
  const pos = src.attributes.position;
  if (!pos) throw new TypeError('cutGeometry: the geometry has no positions');
  const out: Record<string, number[]> = {};
  for (const n of names) out[n] = [];
  const push = (a: number, b: number, t: number) => {
    for (const n of names) {
      const at = src.attributes[n]!;
      const o = out[n]!;
      for (let k = 0; k < at.itemSize; k++) {
        const va = at.getComponent(a, k);
        o.push(t === 0 ? va : va + (at.getComponent(b, k) - va) * t);
      }
    }
  };
  const groups: { start: number; count: number; materialIndex?: number }[] = [];
  const ranges = src.groups.length ? src.groups : [{ start: 0, count: pos.count, materialIndex: undefined }];
  for (const g of ranges) {
    const start = out.position!.length / 3;
    const last = Math.min(pos.count, g.start + g.count);
    for (let i = g.start; i + 2 < last; i += 3) {
      // One triangle against the plane (Sutherland and Hodgman): the corners kept, and the two new ones on the plane.
      const kept: [number, number, number][] = [];
      for (let e = 0; e < 3; e++) {
        const a = i + e;
        const b = i + ((e + 1) % 3);
        const xa = pos.getX(a);
        const xb = pos.getX(b);
        if (xa <= max) kept.push([a, a, 0]);
        if (xa <= max !== xb <= max) kept.push([a, b, (max - xa) / (xb - xa)]);
      }
      for (let k = 1; k + 1 < kept.length; k++) for (const c of [kept[0]!, kept[k]!, kept[k + 1]!]) push(c[0], c[1], c[2]);
    }
    const count = out.position!.length / 3 - start;
    if (src.groups.length) groups.push({ start, count, materialIndex: g.materialIndex });
  }
  const cut = new BufferGeometry();
  for (const n of names) {
    const at = src.attributes[n]!;
    const values = new Float32Array(out[n]!);
    if (n === 'normal') {
      // A corner between two normals is not of length 1.
      for (let i = 0; i < values.length; i += 3) {
        const l = Math.hypot(values[i]!, values[i + 1]!, values[i + 2]!) || 1;
        values[i]! /= l;
        values[i + 1]! /= l;
        values[i + 2]! /= l;
      }
    }
    cut.setAttribute(n, new BufferAttribute(values, at.itemSize));
  }
  for (const g of groups) cut.addGroup(g.start, g.count, g.materialIndex);
  cut.computeBoundingBox();
  cut.computeBoundingSphere();
  if (src !== geometry) src.dispose();
  return cut;
}

/** The lowest and highest x of a model's meshes, in the model's own coordinates. */
function extentX(meshes: { mesh: Mesh; rel: Matrix4 }[]): [number, number] {
  let lo = Infinity;
  let hi = -Infinity;
  const v = new Vector3();
  for (const { mesh, rel } of meshes) {
    const pos = mesh.geometry.attributes.position;
    if (!pos) continue;
    for (let i = 0; i < pos.count; i++) {
      const x = v.fromBufferAttribute(pos, i).applyMatrix4(rel).x;
      if (x < lo) lo = x;
      if (x > hi) hi = x;
    }
  }
  return [lo, hi];
}

/**
 * Repeat a model along a path: conveyor modules, rack bays, legs. The model
 * is one module, drawn along +X and standing on y = 0 (the library's
 * convention). Copies follow the path's bends and slopes; see `repeatAlong`
 * for where they go and what happens to the remainder at the end (default:
 * a whole number of copies, each stretched or squeezed by at most 10%).
 *
 * The whole copies are drawn as instances: one `InstancedMesh` per mesh of
 * the model, whatever the number of copies, sharing the model's own geometry
 * and materials. Nothing of the model is changed. A last copy that is cut off
 * ("cut") gets its own cut geometry.
 *
 * It draws only: no simulation result changes. Skinned meshes, lines and
 * points are not repeated (`skipped` counts them).
 */
export function repeatModel(model: Object3D, points: readonly RepeatPoint[], opts: RepeatModelOptions = {}): RepeatedModel {
  if (!model || !(model as Object3D).isObject3D) throw new TypeError('repeatModel: model must be a three.js object');
  if (!opts || typeof opts !== 'object') throw new TypeError('repeatModel: options must be an object');
  const { meshes, skipped } = meshesOf(model);
  const [lo, hi] = extentX(meshes);
  if (!meshes.length || !(hi > lo)) throw new RangeError('repeatModel: the model has no mesh with a length along x to repeat');
  if (opts.origin !== undefined && !Number.isFinite(opts.origin)) throw new RangeError('repeatModel: origin must be a finite number');
  const origin = opts.origin ?? lo;
  const own = hi - origin;
  if (!(own > 0)) throw new RangeError('repeatModel: origin is beyond the end of the model');
  const { origin: _o, ...rest } = opts;
  const layout = repeatAlong(points, { ...rest, every: opts.every ?? own, length: opts.length ?? own });
  const length = opts.length ?? own;

  const object = new Group();
  object.name = 'repeated';
  const whole = layout.placements.filter((p) => p.cut >= 1);
  const partial = layout.placements.filter((p) => p.cut < 1 && p.cut > 0);
  const made: { dispose(): void }[] = [];
  const at = new Matrix4();
  const m = new Matrix4();
  let drawCalls = 0;
  if (whole.length) {
    for (const { mesh, rel } of meshes) {
      const inst = new InstancedMesh(mesh.geometry, mesh.material, whole.length);
      inst.name = mesh.name;
      inst.castShadow = mesh.castShadow;
      inst.receiveShadow = mesh.receiveShadow;
      whole.forEach((p, i) => inst.setMatrixAt(i, m.multiplyMatrices(placementMatrix(p, origin, at), rel)));
      inst.instanceMatrix.needsUpdate = true;
      inst.computeBoundingBox();
      inst.computeBoundingSphere();
      object.add(inst);
      made.push(inst);
      drawCalls++;
    }
  }
  for (const p of partial) {
    for (const { mesh, rel } of meshes) {
      // In the module's own coordinates, so the cut is square to its length.
      const baked = mesh.geometry.clone().applyMatrix4(rel);
      const cut = cutGeometry(baked, origin + p.cut * length);
      baked.dispose();
      if (!cut.attributes.position || cut.attributes.position.count === 0) {
        cut.dispose();
        continue;
      }
      const part = new Mesh(cut, mesh.material as Material | Material[]);
      part.name = mesh.name;
      part.castShadow = mesh.castShadow;
      part.receiveShadow = mesh.receiveShadow;
      part.matrixAutoUpdate = false;
      part.matrix.copy(placementMatrix(p, origin, at));
      part.matrix.decompose(part.position, part.quaternion, part.scale);
      object.add(part);
      made.push(cut);
      drawCalls++;
    }
  }
  return {
    object,
    layout,
    instances: whole.length,
    drawCalls,
    skipped,
    dispose() {
      object.removeFromParent();
      for (const d of made) d.dispose();
      made.length = 0;
      object.clear();
    },
  };
}

/** The axis a mirror is across: "z" swaps left and right of a model drawn along +X. */
export type MirrorAxis = 'x' | 'y' | 'z';

/** A model's mirror image. Add `object` to a scene; call `dispose()` when done. */
export interface MirroredModel {
  /** The mirror image: a copy of the model's nodes with mirrored geometry. */
  object: Object3D;
  /** Geometries made for it (a geometry shared by several meshes is mirrored once). */
  geometries: number;
  /** Skinned meshes left out of the copy: their bones are not mirrored. */
  skipped: number;
  /** Free the mirrored geometries. The model's own geometry and materials are yours and are left. */
  dispose(): void;
}

const AXES = { x: 0, y: 1, z: 2 } as const;

/** An attribute with the component `k` of every item negated, as floats (a quantized one cannot hold its own negative). */
function negated(at: BufferAttribute | InterleavedBufferAttribute, k: number, alsoW = false): BufferAttribute {
  const size = at.itemSize;
  const values = new Float32Array(at.count * size);
  for (let i = 0; i < at.count; i++) {
    for (let c = 0; c < size; c++) {
      const v = at.getComponent(i, c);
      values[i * size + c] = c === k || (alsoW && c === 3) ? -v : v;
    }
  }
  return new BufferAttribute(values, size);
}

function mirroredGeometry(source: BufferGeometry, k: number, flip: boolean): BufferGeometry {
  const g = new BufferGeometry();
  for (const [name, at] of Object.entries(source.attributes)) {
    // Positions and normals are mirrored; a tangent's handedness (w) turns over with them. Everything else is shared as it is.
    if (name === 'position' || name === 'normal') g.setAttribute(name, negated(at, k));
    else if (name === 'tangent') g.setAttribute(name, negated(at, k, true));
    else g.setAttribute(name, at);
  }
  const morphs = g.morphAttributes as Record<string, (BufferAttribute | InterleavedBufferAttribute)[]>;
  for (const [name, list] of Object.entries(source.morphAttributes)) if (list) morphs[name] = name === 'position' || name === 'normal' ? list.map((at) => negated(at, k)) : list;
  g.morphTargetsRelative = source.morphTargetsRelative;
  const count = source.attributes.position?.count ?? 0;
  if (flip) {
    // A mirror turns every triangle inside out. Swapping two corners turns it back, so the front stays the front.
    const from = source.index;
    const n = from ? from.count : count;
    const index = new (count > 65535 ? Uint32Array : Uint16Array)(n);
    for (let i = 0; i < n; i++) index[i] = from ? from.getX(i) : i;
    for (let i = 0; i + 2 < n; i += 3) {
      const t = index[i + 1]!;
      index[i + 1] = index[i + 2]!;
      index[i + 2] = t;
    }
    g.setIndex(new BufferAttribute(index, 1));
  } else if (source.index) g.setIndex(source.index);
  for (const grp of source.groups) g.addGroup(grp.start, grp.count, grp.materialIndex);
  g.name = source.name;
  g.userData = source.userData;
  g.computeBoundingBox();
  g.computeBoundingSphere();
  return g;
}

/**
 * The mirror image of a model, across the plane through its origin that the
 * `axis` stands on (default "z": left and right of a model drawn along +X
 * change places).
 *
 * It is a copy: the model, its geometry and its materials are not changed,
 * and the materials are shared. Every node's position and rotation is
 * mirrored, and every mesh gets a mirrored copy of its geometry with its
 * triangles wound the other way, so the faces still point outwards. No
 * negative scale is used and no material is made double-sided: culling,
 * lighting and instancing (`repeatModel`) work as for any model.
 *
 * What a mirror cannot put right: a texture is mirrored with the surface it
 * is on, so text and logos in it read backwards. Skinned meshes are left out
 * (`skipped`). See docs/assets.md for rigs on a mirrored model.
 */
export function mirrorModel(model: Object3D, opts: { axis?: MirrorAxis } = {}): MirroredModel {
  if (!model || !(model as Object3D).isObject3D) throw new TypeError('mirrorModel: model must be a three.js object');
  const axis = opts?.axis ?? 'z';
  if (!(axis in AXES)) throw new RangeError('mirrorModel: axis must be "x", "y" or "z"');
  const k = AXES[axis];
  const object = model.clone(true);
  const made = new Map<BufferGeometry, BufferGeometry>();
  const drop: Object3D[] = [];
  const reflect = new Matrix4().makeScale(k === 0 ? -1 : 1, k === 1 ? -1 : 1, k === 2 ? -1 : 1);
  const m = new Matrix4();
  object.traverse((o) => {
    if ((o as { isSkinnedMesh?: boolean }).isSkinnedMesh) {
      drop.push(o);
      return;
    }
    // The node itself: R · local · R, which is again a turn and a move (no mirror in it). The copy's root keeps its place.
    if (o !== object) {
      if (o.matrixAutoUpdate) {
        o.position.setComponent(k, -o.position.getComponent(k));
        const q = o.quaternion;
        q.set(k === 0 ? q.x : -q.x, k === 1 ? q.y : -q.y, k === 2 ? q.z : -q.z, q.w);
      } else {
        o.matrix.copy(m.multiplyMatrices(reflect, o.matrix).multiply(reflect));
        o.matrix.decompose(o.position, o.quaternion, o.scale);
      }
    }
    const withGeometry = o as Mesh;
    if (!withGeometry.geometry?.isBufferGeometry) return;
    let g = made.get(withGeometry.geometry);
    if (!g) made.set(withGeometry.geometry, (g = mirroredGeometry(withGeometry.geometry, k, isMesh(o))));
    withGeometry.geometry = g;
    const inst = o as InstancedMesh;
    if (inst.isInstancedMesh) {
      inst.instanceMatrix = inst.instanceMatrix.clone() as typeof inst.instanceMatrix;
      for (let i = 0; i < inst.count; i++) {
        inst.getMatrixAt(i, m);
        inst.setMatrixAt(i, m.premultiply(reflect).multiply(reflect));
      }
      inst.instanceMatrix.needsUpdate = true;
      inst.computeBoundingBox();
      inst.computeBoundingSphere();
    }
  });
  for (const o of drop) o.removeFromParent();
  object.updateMatrixWorld(true);
  const geometries = [...made.values()];
  return {
    object,
    geometries: geometries.length,
    skipped: drop.length,
    dispose() {
      object.removeFromParent();
      for (const g of geometries) g.dispose();
      geometries.length = 0;
    },
  };
}

/** The box around an object in its parent's coordinates, from every vertex (for tests and for placing). */
export function modelBounds(object: Object3D): { min: RepeatPoint; max: RepeatPoint } | null {
  object.updateWorldMatrix(true, true);
  const box = new Box3().setFromObject(object, true);
  if (box.isEmpty()) return null;
  return { min: [box.min.x, box.min.y, box.min.z], max: [box.max.x, box.max.y, box.max.z] };
}
