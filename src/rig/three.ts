// openflow3d/rig/three (experimental): a rig's pose on three.js objects.
// Parts are found by name, their transforms as the model has them are
// remembered, and `restoreRig` puts them back. In no page bundle.
import { InstancedMesh, Matrix4, Mesh, type Object3D, Quaternion, Vector3 } from 'three';
import type { RigJointPose, RigPose } from './evaluate.js';
import { resolvePart } from './parts.js';

interface Rest {
  position: Vector3;
  quaternion: Quaternion;
  scale: Vector3;
  /** The part's matrix in the root's coordinates, as the model has it. */
  rel: Matrix4;
  /** Its parent node's, likewise. */
  parentRel: Matrix4;
}

interface State {
  /** The model's named nodes, and the names down to each. */
  objects: Object3D[];
  paths: string[][];
  /** Parts already looked up, by their path as text. Null: not there, or there more than once. */
  found: Map<string, Object3D | null>;
  rest: Map<Object3D, Rest>;
}

const states = new WeakMap<Object3D, State>();

/**
 * The named nodes under `root`, each as the names from the top down to it
 * (nodes without a name are passed over; the root's own name is left out).
 * This is the list `checkRig` takes, and the one `applyRig` looks parts up in.
 *
 * A node's name is the one the model file gave it when the loader kept it:
 * GLTFLoader renames nodes (spaces to "_", the characters [ ] . : / dropped,
 * "_1", "_2" added to a repeated name) and keeps the file's own name in
 * `userData.name`. That one is used when it is there, so a repeated name is
 * still the same name on each node and a path of names tells them apart.
 */
export function partPaths(root: Object3D): string[][] {
  return list(root).paths;
}

function list(root: Object3D): { objects: Object3D[]; paths: string[][] } {
  const objects: Object3D[] = [];
  const paths: string[][] = [];
  const walk = (o: Object3D, above: string[]) => {
    for (const c of o.children) {
      const given: unknown = c.userData?.name;
      const name = typeof given === 'string' && given ? given : c.name;
      const path = name ? [...above, name] : above;
      if (name) {
        objects.push(c);
        paths.push(path);
      }
      walk(c, path);
    }
  };
  walk(root, []);
  return { objects, paths };
}

const localOf = (o: Object3D, out: Matrix4) => (o.matrixAutoUpdate ? out.compose(o.position, o.quaternion, o.scale) : out.copy(o.matrix));

/** `o`'s matrix in the root's coordinates, from the positions as they are now (no world matrix is read). */
function relOf(o: Object3D | null, root: Object3D, out: Matrix4): Matrix4 {
  out.identity();
  const m = new Matrix4();
  for (let at = o; at && at !== root; at = at.parent) out.premultiply(localOf(at, m));
  return out;
}

const isUnder = (o: Object3D, ancestor: Object3D) => {
  for (let at = o.parent; at; at = at.parent) if (at === ancestor) return true;
  return false;
};

function putBack(state: State): void {
  for (const [o, r] of state.rest) {
    o.position.copy(r.position);
    o.quaternion.copy(r.quaternion);
    o.scale.copy(r.scale);
    if (!o.matrixAutoUpdate) o.updateMatrix();
  }
}

/**
 * Put a pose from `evaluateRig` on the model under `root`. Each joint's part
 * is found by its name (or path of names) among the root's descendants. The
 * first time a part is moved, its position, rotation and scale as the model
 * has them are remembered; every later pose starts from those, so applying a
 * pose twice changes nothing, and `restoreRig` puts them back.
 *
 * A part that rides on another joint follows it however the model is built:
 * nested under its parent's part (the scene graph carries it) or beside it
 * (a flat export; the parent's move is worked out and added).
 *
 * Returns the ids of joints whose part is not in the model, or is there more
 * than once (`checkRig` says which). Those joints are skipped. Call
 * `restoreRig` before changing the model's nodes: the look-up is kept.
 */
export function applyRig(root: Object3D, pose: Pick<RigPose, 'joints'>): string[] {
  let state = states.get(root);
  if (!state) {
    state = { ...list(root), found: new Map(), rest: new Map() };
    states.set(root, state);
  }
  const s = state;
  const missing: string[] = [];
  const objectOf = new Map<string, Object3D>();
  let fresh = false;
  for (const j of pose.joints) {
    const key = JSON.stringify(j.part);
    let o = s.found.get(key);
    if (o === undefined) {
      const hits = resolvePart(j.part, s.paths);
      o = hits.length === 1 ? s.objects[hits[0]!]! : null;
      s.found.set(key, o);
    }
    if (!o) missing.push(j.id);
    else {
      objectOf.set(j.id, o);
      if (!s.rest.has(o)) fresh = true;
    }
  }
  // Every pose starts from the model as it was made.
  putBack(s);
  if (fresh) {
    for (const o of objectOf.values()) {
      if (s.rest.has(o)) continue;
      s.rest.set(o, { position: o.position.clone(), quaternion: o.quaternion.clone(), scale: o.scale.clone(), rel: relOf(o, root, new Matrix4()), parentRel: relOf(o.parent, root, new Matrix4()) });
    }
  }

  const q = new Quaternion();
  const t = new Vector3();
  const own = new Matrix4();
  const m = new Matrix4();
  const a = new Matrix4();
  const one = new Vector3(1, 1, 1);
  const place = (j: RigJointPose, o: Object3D) => {
    const r = s.rest.get(o)!;
    q.set(j.quaternion[0], j.quaternion[1], j.quaternion[2], j.quaternion[3]);
    t.set(j.translation[0], j.translation[1], j.translation[2]);
    const above = j.parent !== undefined ? objectOf.get(j.parent) : undefined;
    if (!above || isUnder(o, above)) {
      // local = own · rest: turn the rest position about the joint, then shift.
      o.position.copy(r.position).applyQuaternion(q).add(t);
      o.quaternion.copy(q).multiply(r.quaternion);
      o.scale.copy(r.scale);
    } else {
      // Beside its parent's part: local = (parent node now)⁻¹ · (how the parent's part moved) · (parent node at rest) · own · rest.
      own.compose(t, q, one);
      m.compose(r.position, r.quaternion, r.scale).premultiply(own).premultiply(r.parentRel);
      const pr = s.rest.get(above)!;
      a.copy(pr.rel).invert().premultiply(relOf(above, root, new Matrix4()));
      m.premultiply(a).premultiply(relOf(o.parent, root, new Matrix4()).invert());
      m.decompose(o.position, o.quaternion, o.scale);
    }
    if (!o.matrixAutoUpdate) o.updateMatrix();
  };
  for (const j of pose.joints) {
    const o = objectOf.get(j.id);
    if (o) place(j, o);
  }
  return missing;
}

/**
 * Put every part `applyRig` moved under `root` back where the model had it,
 * and forget the model's nodes. Does nothing when no rig was applied.
 */
export function restoreRig(root: Object3D): void {
  const state = states.get(root);
  if (!state) return;
  putBack(state);
  states.delete(root);
}

/** One mesh of a model drawn as instances: the instanced mesh, and the node of the model it copies. */
export interface RigInstancedPart {
  mesh: InstancedMesh;
  /** The mesh's node in the model (`template` of `applyRigInstance`), whose pose each copy gets. */
  node: Object3D;
}

/**
 * One instanced mesh for each mesh of `template` (same geometry and
 * material, room for `count` copies), each paired with the node it copies:
 * the parts `applyRigInstance` poses. The template itself is not drawn; add
 * the meshes to the scene.
 */
export function instancedParts(template: Object3D, count: number): RigInstancedPart[] {
  if (!(Number.isInteger(count) && count >= 1)) throw new RangeError(`instancedParts: count must be a whole number of copies, 1 or more, got ${String(count)}`);
  const out: RigInstancedPart[] = [];
  template.traverse((o) => {
    if (o !== template && o instanceof Mesh && !(o instanceof InstancedMesh)) {
      const mesh = new InstancedMesh(o.geometry, o.material, count);
      mesh.name = o.name;
      out.push({ mesh, node: o });
    }
  });
  return out;
}

/**
 * Pose one copy of a model drawn as instances, where no copy has named parts
 * of its own: the pose (from `evaluateRig` with that copy's time and signals)
 * is put on `template`, the model as made, as `applyRig` does, and each
 * part's matrix, after `matrix` (where the copy stands), is written to
 * instance `index` of its mesh. Call it for every copy with its own pose;
 * each call starts from the model at rest, so the same pose always gives the
 * same matrices. Returns the joints `applyRig` skipped.
 */
export function applyRigInstance(template: Object3D, pose: Pick<RigPose, 'joints'>, parts: readonly RigInstancedPart[], index: number, matrix?: Matrix4): string[] {
  for (const p of parts) {
    if (!p || !(p.mesh instanceof InstancedMesh)) throw new TypeError('applyRigInstance: each part must be { mesh: InstancedMesh, node }');
    if (!p.node || !isUnder(p.node, template)) throw new Error(`applyRigInstance: the node of mesh "${p.mesh.name}" is not inside the template`);
    if (!(Number.isInteger(index) && index >= 0 && index < p.mesh.instanceMatrix.count)) throw new RangeError(`applyRigInstance: index must be a copy of mesh "${p.mesh.name}" (0 to ${p.mesh.instanceMatrix.count - 1}), got ${String(index)}`);
  }
  const missing = applyRig(template, pose);
  const m = new Matrix4();
  for (const { mesh, node } of parts) {
    relOf(node, template, m);
    if (matrix) m.premultiply(matrix);
    mesh.setMatrixAt(index, m);
    mesh.instanceMatrix.needsUpdate = true;
  }
  return missing;
}
