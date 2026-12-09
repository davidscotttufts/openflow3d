// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import {
  Box3,
  BoxGeometry,
  BufferAttribute,
  BufferGeometry,
  Group,
  InstancedMesh,
  Matrix4,
  Mesh,
  MeshStandardMaterial,
  type Object3D,
  Raycaster,
  Vector3,
} from 'three';
import { batchHitId, batchStatic } from '../src/three/batch.js';
import { Path, Simulation, Sink, Source, Station, vec3 } from '../src/core/index.js';
import { FlowView, modelLibrary } from '../src/three/index.js';

/**
 * A mesh stored the way KHR_mesh_quantization / meshopt (gltfpack -cc) stores
 * it: Int16 normalized positions and UVs, Int8 normalized normals, indexed,
 * with the dequantization scale and offset in the node's matrix.
 */
function quantizedPart(material: MeshStandardMaterial): Object3D {
  const box = new BoxGeometry(2.1, 1.9, 0.9).toNonIndexed();
  const p = box.attributes.position!;
  const uv = box.attributes.uv!;
  const nrm = box.attributes.normal!;
  const n = p.count;
  // The model spans ±1.05 m; quantize to [-1, 1] and undo that in the node's scale.
  const half = new Vector3(1.05, 0.95, 0.45);
  const pos = new Int16Array(n * 3);
  const uvs = new Int16Array(n * 2);
  const nor = new Int8Array(n * 3);
  for (let i = 0; i < n; i++) {
    pos[i * 3] = Math.round((p.getX(i) / half.x) * 32767);
    pos[i * 3 + 1] = Math.round((p.getY(i) / half.y) * 32767);
    pos[i * 3 + 2] = Math.round((p.getZ(i) / half.z) * 32767);
    uvs[i * 2] = Math.round(uv.getX(i) * 32767);
    uvs[i * 2 + 1] = Math.round(uv.getY(i) * 32767);
    nor[i * 3] = Math.round(nrm.getX(i) * 127);
    nor[i * 3 + 1] = Math.round(nrm.getY(i) * 127);
    nor[i * 3 + 2] = Math.round(nrm.getZ(i) * 127);
  }
  const g = new BufferGeometry();
  g.setAttribute('position', new BufferAttribute(pos, 3, true));
  g.setAttribute('uv', new BufferAttribute(uvs, 2, true));
  g.setAttribute('normal', new BufferAttribute(nor, 3, true));
  const mesh = new Mesh(g, material);
  mesh.scale.copy(half);
  const node = new Group();
  node.position.set(-6.5, 1.77, 3.5);
  node.add(mesh);
  return node;
}

const worldBox = (o: Object3D) => new Box3().setFromObject(o, true);

describe('batchStatic', () => {
  it('keeps a quantized model where it was, with its UVs and normals', () => {
    const material = new MeshStandardMaterial();
    const node = quantizedPart(material);
    const root = new Group();
    root.add(node);
    root.updateMatrixWorld(true);
    const before = worldBox(root);
    const srcMesh = node.children[0] as Mesh;
    const srcUv = srcMesh.geometry.attributes.uv!;

    const res = batchStatic([{ id: 'pick1', object: root, static: true }]);
    expect(res.merged).toBe(1);
    expect(res.batches).toBe(1);
    const merged = res.group.children[0] as Mesh;
    const g = merged.geometry;
    // Float, not normalized: world coordinates aren't clamped to [-1, 1].
    expect(g.attributes.position!.array).toBeInstanceOf(Float32Array);
    expect(g.attributes.position!.normalized).toBe(false);
    const after = worldBox(res.group);
    expect(after.min.distanceTo(before.min)).toBeLessThan(1e-3);
    expect(after.max.distanceTo(before.max)).toBeLessThan(1e-3);
    expect(after.min.x).toBeCloseTo(-7.55, 2);
    expect(after.max.z).toBeCloseTo(3.95, 2);

    // UVs survive, dequantized: the texture still maps the same way.
    const uv = g.attributes.uv!;
    expect(uv).toBeDefined();
    expect(uv.count).toBe(srcUv.count);
    for (let i = 0; i < uv.count; i += 7) {
      expect(uv.getX(i)).toBeCloseTo(srcUv.getX(i), 4);
      expect(uv.getY(i)).toBeCloseTo(srcUv.getY(i), 4);
    }
    // Normals are unit length in world space, not stretched by the dequantization scale.
    const nrm = g.attributes.normal!;
    for (let i = 0; i < nrm.count; i += 5) {
      expect(new Vector3(nrm.getX(i), nrm.getY(i), nrm.getZ(i)).length()).toBeCloseTo(1, 2);
    }
  });

  it('keeps unbatched and batched bounds equal for a mix of plain, quantized and textured meshes', () => {
    const material = new MeshStandardMaterial();
    const roots = [0, 1, 2].map((k) => {
      const root = new Group();
      const q = quantizedPart(material);
      q.position.x += k * 3;
      root.add(q);
      const plain = new Mesh(new BoxGeometry(1, 1, 1), material);
      plain.position.set(k * 3, 0.5, -4);
      root.add(plain);
      root.updateMatrixWorld(true);
      return { id: `n${k}`, object: root, static: true };
    });
    const before = new Box3();
    for (const r of roots) before.union(worldBox(r.object));
    const res = batchStatic(roots);
    expect(res.merged).toBe(6);
    const after = worldBox(res.group);
    expect(after.min.distanceTo(before.min)).toBeLessThan(1e-3);
    expect(after.max.distanceTo(before.max)).toBeLessThan(1e-3);
    for (const r of roots) expect(r.object.children.every((c) => c.children.length === 0 && !(c as Mesh).isMesh)).toBe(true);
  });

  it('never drops a mesh whose attributes differ from its neighbours with the same material', () => {
    const material = new MeshStandardMaterial();
    const withUv = new Mesh(new BoxGeometry(1, 1, 1), material);
    const bare = new BoxGeometry(1, 1, 1);
    bare.deleteAttribute('uv');
    const noUv = new Mesh(bare, material);
    noUv.position.x = 3;
    const root = new Group();
    root.add(withUv, noUv);
    const before = worldBox(root);
    const res = batchStatic([{ id: 'a', object: root, static: true }]);
    expect(res.merged).toBe(2);
    let tris = 0;
    res.group.traverse((o) => {
      if ((o as Mesh).isMesh) tris += (o as Mesh).geometry.attributes.position!.count / 3;
    });
    expect(tris).toBe(24);
    const after = worldBox(res.group);
    expect(after.min.distanceTo(before.min)).toBeLessThan(1e-6);
    expect(after.max.distanceTo(before.max)).toBeLessThan(1e-6);
    const textured = res.group.children.find((c) => (c as Mesh).geometry.attributes.uv) as Mesh | undefined;
    expect(textured?.geometry.attributes.uv!.count).toBe(36);
  });

  it('leaves moving, transparent, morphing and multi-material meshes alone', () => {
    const solid = new MeshStandardMaterial();
    const clear = new MeshStandardMaterial({ transparent: true });
    const morph = new BoxGeometry(1, 1, 1);
    morph.morphAttributes.position = [morph.attributes.position!.clone()];
    const a = new Mesh(new BoxGeometry(), clear);
    const b = new Mesh(morph, solid);
    const c = new Mesh(new BoxGeometry(), [solid, solid]);
    const d = new Mesh(new BoxGeometry(), solid);
    const keep = new Group();
    keep.add(a, b, c);
    const moving = new Group();
    moving.add(d);
    const res = batchStatic([
      { id: 'k', object: keep, static: true },
      { id: 'm', object: moving, static: false },
    ]);
    expect(res.merged).toBe(0);
    expect(keep.children).toEqual([a, b, c]);
    expect(moving.children).toEqual([d]);
  });

  it('names the source node of a merged triangle or instance', () => {
    const material = new MeshStandardMaterial();
    const roots = ['a', 'b', 'c'].map((id, k) => {
      const m = new Mesh(new BoxGeometry(1, 1, 1), material);
      m.position.x = k * 2;
      const im = new InstancedMesh(new BoxGeometry(0.2, 0.2, 0.2), material, 2);
      im.setMatrixAt(0, new Matrix4().makeTranslation(k * 2, 2, 0));
      im.setMatrixAt(1, new Matrix4().makeTranslation(k * 2, 2.5, 0));
      const root = new Group();
      root.add(m, im);
      return { id, object: root, static: true };
    });
    const res = batchStatic(roots, { cell: 1000 });
    expect(res.batches).toBe(2);
    const plain = res.group.children.find((o) => !(o instanceof InstancedMesh))!;
    const inst = res.group.children.find((o) => o instanceof InstancedMesh)!;
    // 12 triangles per box.
    expect(batchHitId(plain, 0, null)).toBe('a');
    expect(batchHitId(plain, 11, null)).toBe('a');
    expect(batchHitId(plain, 12, null)).toBe('b');
    expect(batchHitId(plain, 35, null)).toBe('c');
    expect(batchHitId(inst, null, 1)).toBe('a');
    expect(batchHitId(inst, null, 2)).toBe('b');
    expect(batchHitId(inst, null, 5)).toBe('c');
    expect(batchHitId(plain, null, null)).toBeNull();
    expect(batchHitId(new Mesh(), 0, null)).toBeNull();

    // A real ray through the merged mesh names the right node.
    res.group.updateMatrixWorld(true);
    const ray = new Raycaster(new Vector3(4, 0, 10), new Vector3(0, 0, -1));
    const hit = ray.intersectObject(res.group, true)[0]!;
    expect(batchHitId(hit.object, hit.faceIndex, hit.instanceId)).toBe('c');
  });
});

describe('FlowView batch: true with a quantized node model', () => {
  function stubRenderer() {
    const canvas = document.createElement('canvas');
    return {
      domElement: canvas,
      setPixelRatio() {},
      setSize() {},
      render() {},
      dispose() {},
      shadowMap: { enabled: false, type: 0 },
      info: { render: { calls: 0, triangles: 0 } },
      outputColorSpace: '',
      toneMapping: 0,
    } as never;
  }
  function make(batch: boolean) {
    const sim = new Simulation({ seed: 3 });
    const sink = new Sink(sim, { id: 'sink' });
    const st = new Station(sim, { id: 'st', position: vec3(5, 0.8, 0), processTime: 3, output: sink });
    const t = sim.track({ id: 't', path: Path.line(vec3(0, 0.8, 0), vec3(5, 0.8, 0)) }).connect(st);
    new Source(sim, { id: 'in', output: t, interval: () => sim.rng.exp(4) });
    const model = new Group();
    model.add(quantizedPart(new MeshStandardMaterial()));
    model.children[0]!.position.set(0, 0.95, 0);
    const container = document.createElement('div');
    document.body.append(container);
    return new FlowView({ container, source: sim, renderer: stubRenderer(), autoplay: false, batch, models: modelLibrary({ 'node:st': { src: model } }) });
  }
  const stationBox = (v: FlowView) => {
    v.equipment.updateMatrixWorld(true);
    const box = new Box3();
    let uvs = 0;
    v.equipment.traverse((o) => {
      const m = o as Mesh;
      if (!m.isMesh) return;
      const pos = m.geometry.attributes.position!;
      const batch = m.userData.batch as { starts: number[]; ids: string[] } | undefined;
      let owner: Object3D | null = m;
      while (owner && owner.userData.nodeId === undefined) owner = owner.parent;
      if (!batch && owner?.userData.nodeId !== 'st') return;
      if (m.geometry.attributes.uv && (batch ? batch.ids.includes('st') : true)) uvs++;
      if (!batch) {
        box.union(new Box3().setFromObject(m, true));
        return;
      }
      const k = batch.ids.indexOf('st');
      if (k < 0) return;
      const end = batch.starts[k + 1] ?? pos.count / 3;
      for (let i = batch.starts[k]! * 3; i < end * 3; i++) box.expandByPoint(new Vector3().fromBufferAttribute(pos, i).applyMatrix4(m.matrixWorld));
    });
    return { box, uvs };
  };
  it('draws the station in the same place, textured, batched or not', () => {
    const plain = make(false);
    const merged = make(true);
    const a = stationBox(plain);
    const b = stationBox(merged);
    expect(a.box.isEmpty()).toBe(false);
    expect(b.box.min.distanceTo(a.box.min)).toBeLessThan(1e-3);
    expect(b.box.max.distanceTo(a.box.max)).toBeLessThan(1e-3);
    expect(a.uvs).toBeGreaterThan(0);
    expect(b.uvs).toBe(a.uvs);
    plain.dispose();
    merged.dispose();
  });
});
