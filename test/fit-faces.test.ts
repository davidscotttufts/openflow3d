// Which way the model's triangles face, and how strict its GLB reader is:
// undersides, mirrored nodes, double-sided materials, instanced copies, and
// files that would hang or mislead. Invented shapes only.
import { describe, expect, it } from 'vitest';
import { boxMesh } from '../src/assets/index.js';
import { type FitVec3, buildSurfaceIndex, centreAlong, fitMesh, gapReport, guideCentre, joinMeshes, meshBounds, meshFromGlb, meshFromParts, placeMesh, restHeight } from '../src/fit/index.js';
import { polyline, polylineAt } from '../src/fit/polyline.js';

/** A GLB from its JSON (or a text in its place) and binary part. */
function glb(json: unknown, bin: Uint8Array = new Uint8Array(4)): Uint8Array {
  const pad = (b: Uint8Array, fill: number) => {
    const out = new Uint8Array(Math.ceil(b.length / 4) * 4).fill(fill);
    out.set(b);
    return out;
  };
  const j = pad(new TextEncoder().encode(typeof json === 'string' ? json : JSON.stringify(json)), 0x20);
  const b = pad(bin, 0);
  const out = new Uint8Array(28 + j.length + b.length);
  const dv = new DataView(out.buffer);
  [0x46546c67, 2, out.length, j.length, 0x4e4f534a].forEach((v, i) => dv.setUint32(i * 4, v, true));
  out.set(j, 20);
  dv.setUint32(20 + j.length, b.length, true);
  dv.setUint32(24 + j.length, 0x004e4942, true);
  out.set(b, 28 + j.length);
  return out;
}

/** One triangle that faces up at y = 1, corners (0,0), (0,2), (2,0) in the plan, then what a test adds. */
const TRI = [0, 1, 0, 0, 1, 2, 2, 1, 0];
type Json = Record<string, unknown> & { nodes: unknown[] };
function triangleFile(more: Partial<Json> = {}, extra: number[] = []): { json: Json; bin: Uint8Array } {
  const bin = new Uint8Array(new Float32Array([...TRI, ...extra]).buffer);
  return {
    bin,
    json: {
      asset: { version: '2.0' },
      scenes: [{ nodes: [0] }],
      nodes: [{ name: 'tri', mesh: 0 }],
      meshes: [{ primitives: [{ attributes: { POSITION: 0 } }] }],
      accessors: [{ bufferView: 0, componentType: 5126, count: 3, type: 'VEC3' }],
      bufferViews: [{ buffer: 0, byteLength: 36 }],
      buffers: [{ byteLength: bin.length }],
      ...more,
    },
  };
}
const read = (more: Partial<Json> = {}, extra: number[] = []) => {
  const { json, bin } = triangleFile(more, extra);
  return meshFromGlb(glb(json, bin));
};

describe('which way a triangle faces', () => {
  const slab = buildSurfaceIndex(meshFromParts([boxMesh('slab', [0, 2, 0], [4, 2.2, 4])]));

  it('a load does not rest on the underside of a slab, and the answer says that is all there is', () => {
    expect(slab.down(1, 1)).toBeCloseTo(2.2, 6);
    // The window ends inside the slab: only its underside is in it.
    expect(slab.down(1, 1, 2.1)).toBeNull();
    expect(slab.underside(1, 1, 2.1)).toBeCloseTo(2, 6);
    expect(slab.underside(9, 9)).toBeNull();
    const r = restHeight(slab, 2, 2, { near: 1.6, above: 0.5 });
    expect(r).toMatchObject({ y: null, coverage: 0, undersides: 1, atEdge: false });
    expect(restHeight(slab, 2, 2).undersides).toBe(0);
  });

  it('the gap report tells an underside from nothing at all', () => {
    const { uncovered, gaps } = gapReport(slab, [
      { id: 'under', kind: 'track', points: [[0.5, 1.6, 2], [3.5, 1.6, 2]] },
      { id: 'beside', kind: 'track', points: [[0.5, 1.6, 9], [3.5, 1.6, 9]] },
    ], { surfaces: false });
    expect(gaps).toEqual([]);
    expect(uncovered.map((u) => [u.id, u.undersides])).toEqual([['under', true], ['beside', false]]);
  });

  it('a mirrored node, part or placement still has its top on top', () => {
    const parts = [boxMesh('b', [0, 0, 0], [1, 1, 1], { scale: [-1, 1, 1] })];
    expect(buildSurfaceIndex(meshFromParts(parts)).down(-0.5, 0.5)).toBeCloseTo(1, 6);
    const box = meshFromParts([boxMesh('b', [0, 0, 0], [1, 1, 1])]);
    const before = [...box.indices];
    for (const scale of [[1, 1, -1], [-1, 1, 1], [-1, 1, -1]] as FitVec3[]) {
      const top = buildSurfaceIndex(placeMesh(box, { scale })).down(0.5 * scale[0], 0.5 * scale[2]);
      expect(top, scale.join()).toBeCloseTo(1, 6);
    }
    expect([...box.indices]).toEqual(before);
    expect(buildSurfaceIndex(read().mesh).down(0.5, 0.5)).toBeCloseTo(1, 6);
    expect(buildSurfaceIndex(read({ nodes: [{ mesh: 0, scale: [-1, 1, 1] }] }).mesh).down(-0.5, 0.5)).toBeCloseTo(1, 6);
    // Two mirrors one above the other cancel out.
    expect(buildSurfaceIndex(read({ nodes: [{ children: [1], scale: [-1, 1, 1] }, { mesh: 0, scale: [1, 1, -1] }] }).mesh).down(-0.5, -0.5)).toBeCloseTo(1, 6);
  });

  it('both sides count for a double-sided material and for `twoSided`', () => {
    // Turned over about x: the triangle now faces down, at y = -1.
    const over = { mesh: 0, rotation: [1, 0, 0, 0] };
    const single = read({ nodes: [over] }).mesh;
    expect(single.twoSided).toBeUndefined();
    expect(buildSurfaceIndex(single).down(0.5, -0.5)).toBeNull();
    expect(buildSurfaceIndex(single).underside(0.5, -0.5)).toBeCloseTo(-1, 6);
    const both = read({ nodes: [over], materials: [{ doubleSided: true }], meshes: [{ primitives: [{ attributes: { POSITION: 0 }, material: 0 }] }] }).mesh;
    expect([...both.twoSided!]).toEqual([1]);
    expect(buildSurfaceIndex(both).down(0.5, -0.5)).toBeCloseTo(-1, 6);
    const down = [0, 1, 0, 2, 1, 0, 0, 1, 2];
    expect(buildSurfaceIndex(fitMesh(down)).down(0.5, 0.5)).toBeNull();
    expect(buildSurfaceIndex(fitMesh(down, undefined, { twoSided: true })).down(0.5, 0.5)).toBe(1);
    // Joined and moved, each triangle keeps its own.
    const joined = placeMesh(joinMeshes([fitMesh(down), fitMesh(down, undefined, { twoSided: true })]), { offset: [0, 1, 0] });
    expect([...joined.twoSided!]).toEqual([0, 1]);
    expect(() => fitMesh(down, undefined, { twoSided: 1 as never })).toThrow(/twoSided/);
    expect(() => buildSurfaceIndex({ ...fitMesh(down), twoSided: new Uint8Array(5) })).toThrow(/one number per triangle/);
  });
});

describe('answers that may belong to something else', () => {
  it('a height at the end of its window is flagged: the level above', () => {
    // Two levels 0.6 m apart; the layout is 0.13 m above the lower one, and the window reaches the upper.
    const index = buildSurfaceIndex(meshFromParts([boxMesh('low', [0, 0.7, 0], [6, 0.8, 1]), boxMesh('high', [0, 1.3, 0], [6, 1.4, 1])]));
    const points: FitVec3[] = [[0.5, 0.93, 0.5], [5.5, 0.93, 0.5]];
    const wide = gapReport(index, [{ id: 't', kind: 'track', points }], { surfaces: false, guides: false });
    expect(wide.gaps).toHaveLength(1);
    expect(wide.gaps[0]).toMatchObject({ direction: 'up', atEdge: true });
    const small = gapReport(index, [{ id: 't', kind: 'track', points }], { surfaces: false, guides: false, above: 0.3, below: 0.3 });
    expect(small.gaps[0]).toMatchObject({ direction: 'down', atEdge: false });
    expect(small.gaps[0]!.distance).toBeCloseTo(0.13, 5);
    expect(restHeight(index, 3, 0.5).atEdge).toBe(false);
  });

  it('sides further apart than maxWidth are not guides', () => {
    const index = buildSurfaceIndex(meshFromParts([boxMesh('wall', [0, 0, -1.2], [6, 2, -1]), boxMesh('next', [0, 0, 0.5], [6, 2, 0.6])]));
    expect(guideCentre(index, [3, 0.8, 0], [1, 0]).offset).toBeCloseTo(-0.25, 5);
    const c = guideCentre(index, [3, 0.8, 0], [1, 0], { maxWidth: 1 });
    expect(c).toMatchObject({ offset: null, move: null });
    expect(c.width).toBeCloseTo(1.5, 5);
    expect(centreAlong(index, [[1, 0.8, 0], [5, 0.8, 0]], { maxWidth: 1 }).every((s) => s.centre === null)).toBe(true);
    expect(centreAlong(index, [[1, 0.8, 0], [5, 0.8, 0]], { maxWidth: 1.6 }).every((s) => s.centre !== null)).toBe(true);
    expect(() => guideCentre(index, [3, 0.8, 0], [1, 0], { maxWidth: 0 })).toThrow(/maxWidth/);
  });
});

describe('the GLB reader', () => {
  it('refuses nodes that share a child, which could stand for billions, at once', () => {
    // 40 layers of two nodes that both hold the two below: 2^40 paths.
    const nodes: unknown[] = [];
    for (let i = 0; i < 40; i++) for (let k = 0; k < 2; k++) nodes.push(i < 39 ? { children: [i * 2 + 2, i * 2 + 3] } : { mesh: 0 });
    const t0 = performance.now();
    expect(() => read({ nodes })).toThrow(/node 2 has two parents \(0 and 1\)/);
    expect(performance.now() - t0).toBeLessThan(2000);
    expect(() => read({ nodes: [{ children: [1, 1] }, { mesh: 0 }] })).toThrow(/two parents/);
    expect(() => read({ nodes: [{ children: [1] }, { mesh: 0 }], scenes: [{ nodes: [0, 1] }] })).toThrow(/node 1 comes twice/);
    expect(() => read({ nodes: [{ children: [7] }] })).toThrow(/names child 7/);
  });

  it('without scenes it starts from the nodes without a parent, also with very many, and reports a loop', () => {
    const many = Array.from({ length: 50_000 }, () => ({}));
    const t0 = performance.now();
    expect(read({ scenes: undefined, nodes: [...many, { mesh: 0 }] }).parts).toHaveLength(1);
    expect(performance.now() - t0).toBeLessThan(2000);
    expect(() => read({ scenes: undefined, nodes: [{ children: [1] }, { children: [0] }] })).toThrow(/every node has a parent: the nodes form a loop/);
    expect(read({ scenes: undefined, nodes: [{ mesh: 0 }, { children: [2] }, { children: [1] }] }).skipped).toEqual(['2 × nodes in a loop']);
    expect(() => read({ scene: 3 })).toThrow(/scene is 3/);
  });

  it('expands instanced copies, and counts them before making them', () => {
    // Three moves, three turns (the second half round about y) and three sizes (the third mirrored).
    const extra = [0, 0, 0, 10, 0, 0, 20, 0, 0, /* turns */ 0, 0, 0, 1, 0, 1, 0, 0, 0, 0, 0, 1, /* sizes */ 1, 1, 1, 1, 2, 1, -1, 3, 1];
    const accessors = [
      { bufferView: 0, componentType: 5126, count: 3, type: 'VEC3' },
      { bufferView: 1, componentType: 5126, count: 3, type: 'VEC3' },
      { bufferView: 2, componentType: 5126, count: 3, type: 'VEC4' },
      { bufferView: 3, componentType: 5126, count: 3, type: 'VEC3' },
    ];
    const bufferViews = [{ byteLength: 36 }, { byteOffset: 36, byteLength: 36 }, { byteOffset: 72, byteLength: 48 }, { byteOffset: 120, byteLength: 36 }];
    const node = (attributes: Record<string, number>) => [{ name: 'rack', mesh: 0, translation: [0, 0, 5], extensions: { EXT_mesh_gpu_instancing: { attributes } } }];
    const file = { extensionsUsed: ['EXT_mesh_gpu_instancing'], extensionsRequired: ['EXT_mesh_gpu_instancing'], accessors, bufferViews };
    const got = read({ ...file, nodes: node({ TRANSLATION: 1, ROTATION: 2, SCALE: 3 }) }, extra);
    expect(got.skipped).toEqual([]);
    expect(got.parts).toEqual([{ name: 'rack', first: 0, count: 3 }]);
    const index = buildSurfaceIndex(got.mesh);
    expect(index.down(0.5, 5.5)).toBeCloseTo(1, 5);
    expect(index.down(9.5, 4.5)).toBeCloseTo(2, 5);
    expect(index.down(19.5, 5.5)).toBeCloseTo(3, 5);
    expect(meshBounds(got.mesh)!.min[0]).toBeCloseTo(0, 5);
    const uneven = [...accessors.slice(0, 3), { ...accessors[3]!, count: 2 }];
    expect(() => read({ ...file, accessors: uneven, nodes: node({ TRANSLATION: 1, SCALE: 3 }) }, extra)).toThrow(/different lengths \(3, 2\)/);
  });

  it('many copies: refused before they are made, and written straight into place', () => {
    // A copy is 3 bytes here, as small as a file can make one.
    const copies = (count: number, nodes = 1, vertices = 3) => {
      const bin = new Uint8Array(36 + count * 3);
      bin.set(new Uint8Array(new Float32Array(TRI).buffer));
      for (let i = 0; i < count; i++) bin[36 + i * 3] = i % 100;
      return glb({
        asset: { version: '2.0' },
        scenes: [{ nodes: Array.from({ length: nodes }, (_, i) => i) }],
        nodes: Array.from({ length: nodes }, () => ({ mesh: 0, extensions: { EXT_mesh_gpu_instancing: { attributes: { TRANSLATION: 1 } } } })),
        meshes: [{ primitives: [{ attributes: { POSITION: 0 } }] }],
        accessors: [{ bufferView: 0, componentType: 5126, count: vertices, type: 'VEC3' }, { bufferView: 1, componentType: 5120, count, type: 'VEC3' }],
        bufferViews: [{ byteLength: 36 }, { byteOffset: 36, byteLength: count * 3 }],
        buffers: [{ byteLength: bin.length }],
      }, bin);
    };
    const got = meshFromGlb(copies(250_000));
    expect(got.mesh.indices.length).toBe(750_000);
    expect(got.parts).toEqual([{ name: '', first: 0, count: 250_000 }]);
    // Copy 199,999 stands at x = 99, with its own three corners.
    expect([...got.mesh.indices.subarray(599_997, 600_000)]).toEqual([599_997, 599_998, 599_999]);
    expect([...got.mesh.positions.subarray(599_997 * 3, 600_000 * 3)]).toEqual([99, 1, 0, 99, 1, 2, 101, 1, 0]);
    const before = performance.now();
    expect(() => meshFromGlb(copies(3_000_000))).toThrow(/^meshFromGlb: node 0 brings the instanced copies to 3000000; at most 250000 in a file/);
    // Also counted over the nodes of a file, and when the mesh has nothing to draw.
    expect(() => meshFromGlb(copies(100_000, 3))).toThrow(/^meshFromGlb: node 2 brings the instanced copies to 300000/);
    expect(() => meshFromGlb(copies(3_000_000, 1, 0))).toThrow(/copies to 3000000/);
    expect(performance.now() - before).toBeLessThan(5000);
  }, 60_000);

  it('refuses a file whose copies would make more vertices and triangles than fit in memory, before making any', () => {
    // A 240-vertex mesh (int8, quantized) and 250,000 copies of it: a 1 MB file that would make 60 million vertices
    // (about 720 MB), as copies (EXT_mesh_gpu_instancing) or as plain nodes.
    const file = (mode: 'copies' | 'nodes', n = 250_000, k = 240) => {
      const pos = new Int8Array(k * 4);
      for (let i = 0; i < k; i++) (pos[i * 4] = i % 3 ? 1 : 0), (pos[i * 4 + 2] = i % 3 === 2 ? 1 : 0);
      const bin = new Uint8Array(pos.length + 4 + n * 4);
      bin.set(new Uint8Array(pos.buffer));
      bin.set([0, 1, 2, 0], pos.length);
      const json: Record<string, unknown> = {
        asset: { version: '2.0' },
        extensionsUsed: ['KHR_mesh_quantization', 'EXT_mesh_gpu_instancing'],
        extensionsRequired: ['KHR_mesh_quantization'],
        buffers: [{ byteLength: bin.length }],
        bufferViews: [{ byteLength: pos.length, byteStride: 4 }, { byteOffset: pos.length, byteLength: 3 }, { byteOffset: pos.length + 4, byteLength: n * 4, byteStride: 4 }],
        accessors: [{ bufferView: 0, componentType: 5120, count: k, type: 'VEC3' }, { bufferView: 1, componentType: 5121, count: 3, type: 'SCALAR' }, { bufferView: 2, componentType: 5120, count: n, type: 'VEC3' }],
        meshes: [{ primitives: [{ attributes: { POSITION: 0 }, indices: 1 }] }],
      };
      json.nodes = mode === 'nodes' ? Array.from({ length: n }, () => ({ mesh: 0 })) : [{ mesh: 0, extensions: { EXT_mesh_gpu_instancing: { attributes: { TRANSLATION: 2 } } } }];
      json.scenes = [{ nodes: mode === 'nodes' ? Array.from({ length: n }, (_, i) => i) : [0] }];
      return glb(json, bin);
    };
    for (const mode of ['copies', 'nodes'] as const) {
      const data = file(mode);
      expect(data.length).toBeLessThan(mode === 'copies' ? 1.1e6 : 6e6);
      const t0 = performance.now();
      expect(() => meshFromGlb(data)).toThrow(/^meshFromGlb: the scene's meshes, with their copies, come to \d+ vertices and \d+ triangles \(\d+ MiB\); a file may make at most 192 MiB of them, or 8 times its own size \(here 192 MiB\)$/);
      expect(performance.now() - t0).toBeLessThan(5000);
    }
    // A tenth of that is read: 6 million vertices.
    expect(meshFromGlb(file('copies', 25_000)).mesh.positions.length).toBe(25_000 * 240 * 3);
  }, 60_000);

  it('a node with no copies makes nothing, however big its primitives', () => {
    // A 1 MB file: 150 primitives share one strip of a million indices, on a node whose copies number 0 (or 1).
    const L = 1_000_000;
    const file = (copies: 0 | 1) => {
      const at = 48 + L;
      const bin = new Uint8Array(at + 12);
      bin.set(new Uint8Array(new Float32Array(TRI).buffer));
      for (let i = 0; i < L; i++) bin[48 + i] = i % 3;
      return glb({
        asset: { version: '2.0' },
        extensionsUsed: ['EXT_mesh_gpu_instancing'],
        buffers: [{ byteLength: bin.length }],
        bufferViews: [{ byteLength: 36 }, { byteOffset: 48, byteLength: L }, { byteOffset: at, byteLength: 12 }],
        accessors: [{ bufferView: 0, componentType: 5126, count: 3, type: 'VEC3' }, { bufferView: 1, componentType: 5121, count: L, type: 'SCALAR' }, { bufferView: 2, componentType: 5126, count: copies, type: 'VEC3' }],
        meshes: [{ primitives: Array.from({ length: 150 }, () => ({ attributes: { POSITION: 0 }, indices: 1, mode: 5 })) }],
        nodes: [{ mesh: 0, extensions: { EXT_mesh_gpu_instancing: { attributes: { TRANSLATION: 2 } } } }],
        scenes: [{ nodes: [0] }],
      }, bin);
    };
    const t0 = performance.now();
    const none = meshFromGlb(file(0));
    expect(performance.now() - t0).toBeLessThan(1000);
    expect(none.mesh.indices.length).toBe(0);
    expect(none.parts).toEqual([]);
    // With one copy each, they are counted, and refused before the shapes past the cap are made.
    expect(() => meshFromGlb(file(1))).toThrow(/^meshFromGlb: the scene's meshes, with their copies, come to \d+ vertices and \d+ triangles/);
  }, 60_000);

  it('refuses a node or copy whose place overflows the range of numbers, naming it', () => {
    expect(() => read({ nodes: [{ name: 'big', children: [1], scale: [1e200, 1, 1] }, { name: 'tri', mesh: 0, scale: [1e200, 1, 1] }] })).toThrow(
      'meshFromGlb: node 1 ("tri") is placed beyond the range of numbers (its place, with the nodes above it, overflows)',
    );
    const extra = [3e38, 1, 1];
    const copy = { mesh: 0, scale: [1e300, 1, 1], extensions: { EXT_mesh_gpu_instancing: { attributes: { SCALE: 1 } } } };
    const accessors = [{ bufferView: 0, componentType: 5126, count: 3, type: 'VEC3' }, { bufferView: 1, componentType: 5126, count: 1, type: 'VEC3' }];
    expect(() => read({ nodes: [copy], accessors, bufferViews: [{ byteLength: 36 }, { byteOffset: 36, byteLength: 12 }] }, extra)).toThrow(/^meshFromGlb: node 0 instance 0 is placed beyond the range of numbers/);
  });

  it('refuses a node whose matrix, translation, rotation or scale is not numbers, naming the node', () => {
    const at = (node: Record<string, unknown>) => () => read({ nodes: [{ name: 'tri', mesh: 0, ...node }] });
    expect(at({ matrix: Array(16).fill('a') })).toThrow(/^meshFromGlb: node 0 \("tri"\) has matrix \["a","a",.*; it must be 16 finite numbers$/);
    expect(at({ matrix: Array(15).fill(2) })).toThrow(/^meshFromGlb: node 0 \("tri"\) has matrix \[2,2,.*; it must be 16 finite numbers$/);
    expect(at({ matrix: [...Array(15).fill(0), null] })).toThrow(/node 0 \("tri"\) has matrix/);
    expect(at({ translation: [null, 'x', 1] })).toThrow('meshFromGlb: node 0 ("tri") has translation [null,"x",1]; it must be 3 finite numbers');
    expect(at({ rotation: [0, 0, 0] })).toThrow('meshFromGlb: node 0 ("tri") has rotation [0,0,0]; it must be 4 finite numbers');
    expect(at({ scale: 2 })).toThrow('meshFromGlb: node 0 ("tri") has scale 2; it must be 3 finite numbers');
    expect(read({ nodes: [{ mesh: 0, matrix: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 5, 0, 0, 1] }] }).mesh.positions[0]).toBe(5);
  });

  it('says what is wrong with a file whose JSON has the wrong shape, wherever it is', () => {
    expect(() => read({ nodes: 5 as never })).toThrow('meshFromGlb: nodes must be a list');
    expect(() => read({ nodes: [{ mesh: 0, children: 3 }] })).toThrow('meshFromGlb: node 0 children must be a list');
    expect(() => read({ scenes: [{ nodes: 5 }] })).toThrow('meshFromGlb: the nodes of the scene must be a list');
    expect(() => read({ meshes: [{ primitives: 5 }] })).toThrow('meshFromGlb: mesh 0 primitives must be a list');
    expect(() => read({ meshes: [{ primitives: [null] }] })).toThrow('meshFromGlb: mesh 0 primitive 0 is not an object');
    expect(() => read({ extensionsRequired: 5 })).toThrow('meshFromGlb: extensionsRequired must be a list');
    // Every value of a file in turn, replaced by each kind of wrong value: it is read or refused with a reason, never a bare TypeError.
    const extra = [0, 0, 0, 10, 0, 0, 20, 0, 0];
    const { json, bin } = triangleFile({
      scene: 0, extensionsUsed: ['EXT_mesh_gpu_instancing'], extensionsRequired: ['EXT_mesh_gpu_instancing'], materials: [{ doubleSided: true }],
      nodes: [{ name: 'a', mesh: 0, children: [1], translation: [0, 0, 1], rotation: [0, 0, 0, 1], scale: [1, 1, 1] }, { mesh: 0, extensions: { EXT_mesh_gpu_instancing: { attributes: { TRANSLATION: 1 } } } }],
      meshes: [{ primitives: [{ attributes: { POSITION: 0 }, material: 0, mode: 4 }] }],
      accessors: [{ bufferView: 0, byteOffset: 0, componentType: 5126, count: 3, type: 'VEC3', max: [2, 1, 2] }, { bufferView: 1, componentType: 5126, count: 3, type: 'VEC3' }],
      bufferViews: [{ buffer: 0, byteLength: 36, byteStride: 12 }, { byteOffset: 36, byteLength: 36 }],
    }, extra);
    let tried = 0;
    const bare: string[] = [];
    const each = (at: Record<string, unknown>, path: string) => {
      for (const key of Object.keys(at)) {
        const was = at[key];
        for (const wrong of [null, 5, -1, 1.5, 'length', '', true, [], {}, [null], [5]]) {
          at[key] = wrong;
          tried++;
          try {
            meshFromGlb(glb(json, bin));
          } catch (e) {
            if (!/^(meshFromGlb|fitMesh): \S/.test((e as Error).message)) bare.push(`${path}${key} = ${JSON.stringify(wrong)}: ${(e as Error).message}`);
          }
        }
        at[key] = was;
        if (was && typeof was === 'object') each(was as Record<string, unknown>, `${path}${key}.`);
      }
    };
    each(json, '');
    expect(bare).toEqual([]);
    expect(tried).toBeGreaterThan(600);
    expect(meshFromGlb(glb(json, bin)).mesh.indices.length).toBe(12);
  }, 60_000);

  it('refuses an extension the file needs, and names one it only uses', () => {
    expect(() => read({ extensionsUsed: ['ACME_mesh_magic'], extensionsRequired: ['ACME_mesh_magic'] })).toThrow(/needs the extension "ACME_mesh_magic"/);
    expect(read({ extensionsUsed: ['ACME_mesh_magic', 'KHR_materials_clearcoat'] }).skipped).toEqual(['1 × extension "ACME_mesh_magic", not read: it may change what the model shows']);
    expect(read({ extensionsUsed: ['KHR_materials_unlit', 'KHR_texture_transform'], extensionsRequired: ['KHR_materials_unlit'] }).skipped).toEqual([]);
    expect(() => read({ extensionsRequired: ['EXT_meshopt_compression'] })).toThrow(/meshopt-compressed; decompress it first/);
  });

  it('checks each accessor against its own buffer view, its stride and its offsets', () => {
    const acc = { bufferView: 0, componentType: 5126, count: 3, type: 'VEC3' };
    // The file is long enough for four vertices, the view for three.
    expect(() => read({ accessors: [{ ...acc, count: 4 }] }, [9, 9, 9])).toThrow(/accessor 0 has count 4, which needs 48 bytes, but its bufferView 0 has 36/);
    expect(() => read({ bufferViews: [{ byteLength: 36, byteStride: 4 }] })).toThrow(/byteStride of 4 bytes, less than one element \(12 bytes\)/);
    expect(() => read({ bufferViews: [{ byteLength: 36, byteStride: 0 }] })).toThrow(/byteStride of 0 bytes/);
    expect(() => read({ accessors: [{ ...acc, byteOffset: -12 }] })).toThrow(/accessor 0 has byteOffset -12; it must be a whole number, 0 or more/);
    expect(() => read({ bufferViews: [{ byteOffset: -4, byteLength: 36 }] })).toThrow(/bufferView 0 has byteOffset -4/);
  });

  it('refuses JSON that does not parse and modes glTF does not define', () => {
    expect(() => meshFromGlb(glb('{"asset":'))).toThrow(/^meshFromGlb: the file's JSON part is not valid JSON/);
    expect(() => meshFromGlb(glb('[1]'))).toThrow(/not a glTF object/);
    for (const mode of [7, -1, 4.5]) expect(() => read({ meshes: [{ primitives: [{ attributes: { POSITION: 0 }, mode }] }] })).toThrow(/has mode .*, which glTF does not define/);
    expect(() => read({ nodes: [{ mesh: 4 }] })).toThrow(/node 0 names mesh 4/);
  });
});

describe('the direction of a path that climbs', () => {
  it('is that of the nearest stretch with one, the earlier of two as near', () => {
    // Up, along x, up three, along z, up.
    const line = polyline('t', [[0, 0, 0], [0, 1, 0], [1, 1, 0], [1, 2, 0], [1, 3, 0], [1, 4, 0], [1, 4, 1], [1, 5, 1]]);
    expect([...line.heading]).toEqual([1, 1, 1, 1, 5, 5, 5]);
    expect(polylineAt(line, 0.5).tangent).toEqual([1, 0]);
    expect(polylineAt(line, 4.5).tangent).toEqual([0, 1]);
    expect(polylineAt(polyline('t', [[0, 0, 0], [0, 1, 0]]), 0.5).tangent).toEqual([1, 0]);
  });

  it('costs no more on a long vertical path', () => {
    const line = polyline('t', Array.from({ length: 99_999 }, (_, i) => [0, i / 1000, 0]));
    const before = performance.now();
    let seg = 0;
    for (let i = 0; i <= 100_000; i++) seg = polylineAt(line, (line.length * i) / 100_000, seg).segment;
    // The search over every point took about 1.8 ms a sample: three minutes.
    expect(performance.now() - before).toBeLessThan(5000);
  }, 60_000);
});
