import {
  type BufferAttribute,
  type BufferGeometry,
  Float32BufferAttribute,
  Group,
  InstancedMesh,
  type InterleavedBufferAttribute,
  type Material,
  Matrix4,
  Mesh,
  type Object3D,
  Sphere,
} from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';

/** Where a merged mesh's triangles (or a merged instanced mesh's instances) came from. */
export interface BatchOrigin {
  /** First triangle (or instance) of each source, ascending. */
  starts: number[];
  ids: string[];
}

export interface BatchResult {
  group: Group;
  /** Meshes merged away. */
  merged: number;
  /** Draw calls after batching (one per batch). */
  batches: number;
}

const _m = new Matrix4();
const _s = new Sphere();

/** The node id a batch hit came from: triangle `faceIndex` or instance `instanceId`. */
export function batchHitId(object: Object3D, faceIndex: number | null | undefined, instanceId: number | null | undefined): string | null {
  const o = object.userData.batch as BatchOrigin | undefined;
  if (!o) return null;
  const i = object instanceof InstancedMesh ? instanceId : faceIndex;
  if (i === null || i === undefined) return null;
  let lo = 0;
  let hi = o.starts.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (o.starts[mid]! <= i) lo = mid;
    else hi = mid - 1;
  }
  return o.ids[lo] ?? null;
}

/** Attributes a merged mesh keeps; everything else (tangents, joints, ...) is dropped. */
const KEPT = ['position', 'normal', 'uv', 'uv1', 'color'];

/**
 * A plain float copy of `a`. Quantized glTF (KHR_mesh_quantization, meshopt,
 * `assets optimize`) stores positions, normals and UVs as normalized Int16 or
 * Int8 and puts the scale in the node's matrix; transforming those in place
 * would clamp world coordinates to [-1, 1]. Reading through getComponent
 * undoes the normalization and any interleaving.
 */
function toFloat(a: BufferAttribute | InterleavedBufferAttribute): Float32BufferAttribute {
  const n = a.count;
  const k = a.itemSize;
  const out = new Float32Array(n * k);
  for (let i = 0; i < n; i++) for (let c = 0; c < k; c++) out[i * k + c] = a.getComponent(i, c);
  return new Float32BufferAttribute(out, k);
}

/**
 * Merge the static meshes of many objects into a few: plain meshes are merged
 * by material within each `cell`-metre square, and instanced meshes with the
 * same geometry and material are concatenated, also per cell, so frustum
 * culling still works on large layouts. Moving parts (objects listed in
 * `skip`), transparent, skinned and multi-material meshes are left alone.
 *
 * Merged meshes are removed from their parents and added to the returned
 * group; their geometries are disposed unless `keep(geometry)` says otherwise.
 */
export function batchStatic(
  roots: { id: string; object: Object3D; static: boolean }[],
  opts: { cell?: number; keep?: (g: BufferGeometry) => boolean } = {},
): BatchResult {
  const cell = opts.cell ?? 40;
  const plain = new Map<string, { material: Material; parts: { geometry: BufferGeometry; id: string; mesh: Mesh }[] }>();
  const inst = new Map<string, { mesh: InstancedMesh; mats: Matrix4[]; ids: string[] }>();
  const removed: Mesh[] = [];
  const cellOf = (o: Mesh) => {
    const g = o.geometry;
    if (!g.boundingSphere) g.computeBoundingSphere();
    _s.copy(g.boundingSphere!).applyMatrix4(o.matrixWorld);
    return `${Math.floor(_s.center.x / cell)},${Math.floor(_s.center.z / cell)}`;
  };
  for (const r of roots) {
    if (!r.static) continue;
    r.object.updateMatrixWorld(true);
    r.object.traverse((o) => {
      const mesh = o as Mesh;
      if (!mesh.isMesh || Array.isArray(mesh.material) || (mesh as { isSkinnedMesh?: boolean }).isSkinnedMesh) return;
      const mat = mesh.material as Material;
      if (mat.transparent || !o.visible || o.children.length) return;
      if (mesh instanceof InstancedMesh) {
        if (mesh.count === 0) return;
        const g = mesh.geometry;
        if (!g.boundingBox) g.computeBoundingBox();
        const key = `${cellOf(mesh)}|${mat.uuid}|${g.type}|${JSON.stringify((g as { parameters?: unknown }).parameters ?? g.uuid)}|${g.boundingBox!.min.y.toFixed(4)}`;
        let b = inst.get(key);
        if (!b) inst.set(key, (b = { mesh, mats: [], ids: [] }));
        for (let i = 0; i < mesh.count; i++) {
          mesh.getMatrixAt(i, _m);
          b.mats.push(_m.clone().premultiply(mesh.matrixWorld));
          b.ids.push(r.id);
        }
        removed.push(mesh);
        return;
      }
      // Morph targets would have to be merged too; leave such meshes alone.
      if (Object.keys(mesh.geometry.morphAttributes).length) return;
      const geometry = mesh.geometry.index ? mesh.geometry.toNonIndexed() : mesh.geometry.clone();
      for (const name of Object.keys(geometry.attributes)) {
        if (!KEPT.includes(name)) geometry.deleteAttribute(name);
        else geometry.setAttribute(name, toFloat(geometry.attributes[name]!));
      }
      if (!geometry.attributes.normal) geometry.computeVertexNormals();
      geometry.applyMatrix4(mesh.matrixWorld);
      // Only geometries with the same attributes can be merged.
      const key = `${cellOf(mesh)}|${mat.uuid}|${Object.keys(geometry.attributes).sort().join(',')}`;
      let b = plain.get(key);
      if (!b) plain.set(key, (b = { material: mat, parts: [] }));
      b.parts.push({ geometry, id: r.id, mesh });
    });
  }

  const group = new Group();
  group.name = 'batched';
  let batches = 0;
  for (const b of plain.values()) {
    const geos = b.parts.map((p) => p.geometry);
    const merged = mergeGeometries(geos, false);
    if (!merged) {
      // Can't happen with matching attributes, but never lose the meshes.
      for (const p of b.parts) p.geometry.dispose();
      continue;
    }
    const starts: number[] = [];
    let tri = 0;
    for (const p of b.parts) {
      starts.push(tri);
      tri += p.geometry.attributes.position!.count / 3;
      p.geometry.dispose();
      removed.push(p.mesh);
    }
    const m = new Mesh(merged, b.material);
    m.castShadow = m.receiveShadow = true;
    m.userData.batch = { starts, ids: b.parts.map((p) => p.id) } satisfies BatchOrigin;
    group.add(m);
    batches++;
  }
  for (const b of inst.values()) {
    const m = new InstancedMesh(b.mesh.geometry, b.mesh.material, b.mats.length);
    b.mats.forEach((x, i) => m.setMatrixAt(i, x));
    m.instanceMatrix.needsUpdate = true;
    m.computeBoundingSphere();
    m.castShadow = m.receiveShadow = true;
    // Instances are consecutive per source, so instance starts work like triangle starts.
    const starts: number[] = [];
    const ids: string[] = [];
    b.ids.forEach((id, i) => {
      if (ids[ids.length - 1] !== id) {
        starts.push(i);
        ids.push(id);
      }
    });
    m.userData.batch = { starts, ids } satisfies BatchOrigin;
    group.add(m);
    batches++;
  }
  // Instanced geometries are shared with the batch; plain ones were copied.
  const shared = new Set([...inst.values()].map((b) => b.mesh.geometry));
  for (const mesh of removed) {
    mesh.parent?.remove(mesh);
    if (!shared.has(mesh.geometry) && !opts.keep?.(mesh.geometry)) mesh.geometry.dispose();
    if (mesh instanceof InstancedMesh && !shared.has(mesh.geometry)) mesh.dispose();
  }
  return { group, merged: removed.length, batches };
}
