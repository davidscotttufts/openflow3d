// The fit tools on invented models with known heights, offsets, noise and
// gaps (test/helpers/fit-model.ts): boxes only, nothing from a real plant.
import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { Object3D } from 'three';
import { describe, expect, it } from 'vitest';
import { boxMesh, writeGlb } from '../src/assets/index.js';
import {
  FIT_LIMITS,
  type FitItem,
  type FitMesh,
  type FitVec3,
  type GapReport,
  buildSurfaceIndex,
  centreAlong,
  conveyorLikeSurfaces,
  fitHeights,
  fitMesh,
  gapReport,
  guideCentre,
  heightAt,
  joinMeshes,
  meshBounds,
  meshFromGlb,
  meshFromParts,
  placeMesh,
  restAlong,
  restHeight,
  scenarioItems,
  simplifyHeights,
} from '../src/fit/index.js';
import { fitModel } from '../src/three/models.js';
import { LINE, floor, gauss, lineHeight, noisy, rollerLine, seeded } from './helpers/fit-model.js';

const here = (p: string) => fileURLToPath(new URL(`../${p}`, import.meta.url));

/** The invented line: 12 m of rollers along +x with a ramp from x = 4 to 8, no rollers from 6.6 to 7.4, on a floor. */
const lineParts = (sigma = 0) => noisy([floor([-2, -3], [14, 3]), ...rollerLine({ hole: [6.6, 7.4] })], sigma);
const lineIndex = (sigma = 0) => buildSurfaceIndex(meshFromParts(lineParts(sigma)));
/** The line's true path: where loads rest. */
const TRUE_PATH: FitVec3[] = [[0.2, 0.8, 0], [4, 0.8, 0], [8, 1.4, 0], [11.8, 1.4, 0]];
const moved = (path: FitVec3[], dy: number, dz: number): FitVec3[] => path.map((p) => [p[0], p[1] + dy, p[2] + dz]);
const sorted = (v: number[]) => [...v].sort((a, b) => a - b);
const quantile = (v: number[], q: number) => sorted(v)[Math.min(v.length - 1, Math.floor(q * v.length))]!;

/** A GLB from its JSON and binary part, for files writeGlb does not make. */
function glb(json: unknown, bin: Uint8Array): Uint8Array {
  const pad = (b: Uint8Array, fill: number) => {
    const out = new Uint8Array(Math.ceil(b.length / 4) * 4).fill(fill);
    out.set(b);
    return out;
  };
  const j = pad(new TextEncoder().encode(JSON.stringify(json)), 0x20);
  const b = pad(bin, 0);
  const out = new Uint8Array(12 + 8 + j.length + 8 + b.length);
  const dv = new DataView(out.buffer);
  dv.setUint32(0, 0x46546c67, true);
  dv.setUint32(4, 2, true);
  dv.setUint32(8, out.length, true);
  dv.setUint32(12, j.length, true);
  dv.setUint32(16, 0x4e4f534a, true);
  out.set(j, 20);
  dv.setUint32(20 + j.length, b.length, true);
  dv.setUint32(24 + j.length, 0x004e4942, true);
  out.set(b, 28 + j.length);
  return out;
}

describe('meshes', () => {
  it('fitMesh checks triangles and says what is wrong', () => {
    const m = fitMesh([0, 0, 0, 1, 0, 0, 0, 0, 1]);
    expect([...m.indices]).toEqual([0, 1, 2]);
    expect(m.positions).toBeInstanceOf(Float32Array);
    expect(() => fitMesh([0, 0, 0, 1])).toThrow(/x, y, z per vertex/);
    expect(() => fitMesh([0, 0, 0, 1, 0, 0])).toThrow(/in threes/);
    expect(() => fitMesh([0, 0, 0, 1, 0, 0, 0, NaN, 1])).toThrow(RangeError);
    expect(() => fitMesh([0, 0, 0, 1, 0, 0, 0, 0, 1], [0, 1, 3])).toThrow(/indices\[2\] must be a vertex number from 0 to 2/);
    expect(() => fitMesh([0, 0, 0, 1, 0, 0, 0, 0, 1], [0, 1])).toThrow(/in threes/);
  });

  it('joins meshes and finds their box', () => {
    const a = fitMesh([0, 0, 0, 1, 0, 0, 0, 0, 1]);
    const b = fitMesh([5, 2, 5, 6, 2, 5, 5, 2, 6]);
    const both = joinMeshes([a, b]);
    expect([...both.indices]).toEqual([0, 1, 2, 3, 4, 5]);
    expect(meshBounds(both)).toEqual({ min: [0, 0, 0], max: [6, 2, 6] });
    expect(meshBounds(joinMeshes([]))).toBeNull();
  });

  it('meshFromParts puts each part at its translation, rotation and scale', () => {
    const q = Math.SQRT1_2;
    // A 2 × 1 × 1 box turned a quarter about y, doubled, and moved.
    const mesh = meshFromParts([boxMesh('b', [0, 0, 0], [2, 1, 1], { translation: [10, 0, 0], rotation: [0, q, 0, q], scale: [2, 2, 2] })]);
    const b = meshBounds(mesh)!;
    // A quarter turn about +y takes +x to −z.
    expect(b.min.map((v) => +v.toFixed(5))).toEqual([10, 0, -4]);
    expect(b.max.map((v) => +v.toFixed(5))).toEqual([12, 2, 0]);
  });

  it('reads back what writeGlb wrote, part by part', () => {
    const parts = lineParts(0.001);
    const read = meshFromGlb(writeGlb(parts));
    const direct = meshFromParts(parts);
    expect(read.skipped).toEqual([]);
    expect(read.mesh.indices.length).toBe(direct.indices.length);
    let worst = 0;
    for (let i = 0; i < direct.positions.length; i++) worst = Math.max(worst, Math.abs(direct.positions[i]! - read.mesh.positions[i]!));
    expect(worst).toBeLessThan(1e-6);
    expect(read.parts).toHaveLength(parts.length);
    expect(read.parts[0]).toEqual({ name: 'floor', first: 0, count: 12 });
    expect(read.parts.reduce((n, p) => n + p.count, 0)).toBe(direct.indices.length / 3);
  });

  it('reads strips, fans, quantized positions and nested nodes, and says what it left out', () => {
    // Four corners of a square as normalized 16-bit numbers; the node scales them to 2 m and its parent lifts them 3 m.
    const bin = new Uint8Array(4 * 6 + 4 + 2);
    const dv = new DataView(bin.buffer);
    [[0, 0, 0], [32767, 0, 0], [0, 0, 32767], [32767, 0, 32767]].forEach((p, i) => p.forEach((v, k) => dv.setInt16(i * 6 + k * 2, v, true)));
    [0, 1, 2, 3].forEach((v, i) => dv.setUint8(24 + i, v));
    const json = {
      asset: { version: '2.0' },
      scene: 0,
      scenes: [{ nodes: [0] }],
      nodes: [{ name: 'parent', translation: [0, 3, 0], children: [1] }, { name: 'square', mesh: 0, scale: [2, 2, 2] }],
      meshes: [{ primitives: [{ attributes: { POSITION: 0 }, indices: 1, mode: 5 }, { attributes: { POSITION: 0 }, indices: 1, mode: 6 }, { attributes: { POSITION: 0 }, mode: 1 }] }],
      accessors: [{ bufferView: 0, componentType: 5122, normalized: true, count: 4, type: 'VEC3' }, { bufferView: 1, componentType: 5121, count: 4, type: 'SCALAR' }],
      bufferViews: [{ buffer: 0, byteOffset: 0, byteLength: 24 }, { buffer: 0, byteOffset: 24, byteLength: 4 }],
      buffers: [{ byteLength: bin.length }],
    };
    const read = meshFromGlb(glb(json, bin));
    expect(read.skipped).toEqual(['1 × lines']);
    expect(read.parts).toEqual([{ name: 'square', first: 0, count: 4 }]);
    // The strip: 0 1 2, then 2 1 3 (turned so it faces the same way). The fan: 0 1 2, 0 2 3.
    expect([...read.mesh.indices]).toEqual([0, 1, 2, 2, 1, 3, 4, 5, 6, 4, 6, 7]);
    expect(meshBounds(read.mesh)).toEqual({ min: [0, 3, 0], max: [2, 3, 2] });
    expect(buildSurfaceIndex(read.mesh).down(1.5, 1.5)).toBeCloseTo(3, 6);
    // A placement on top: millimetres with z up.
    const mm = meshFromGlb(glb(json, bin), { scale: 0.001, up: 'z' });
    const b = meshBounds(mm.mesh)!;
    expect(b.max[0]).toBeCloseTo(0.002, 9);
    expect(b.min[2]).toBeCloseTo(-0.003, 9);
  });

  it('refuses what it cannot read, with the reason', () => {
    expect(() => meshFromGlb(new Uint8Array(40))).toThrow(/not a GLB file/);
    const good = writeGlb([boxMesh('b', [0, 0, 0], [1, 1, 1])]);
    expect(() => meshFromGlb(good.subarray(0, good.length - 40))).toThrow(/truncated/);
    expect(() => meshFromGlb('x' as never)).toThrow(TypeError);
    const draco = { asset: { version: '2.0' }, scenes: [{ nodes: [0] }], nodes: [{ mesh: 0 }], meshes: [{ primitives: [{ attributes: { POSITION: 0 }, extensions: { KHR_draco_mesh_compression: {} } }] }] };
    expect(() => meshFromGlb(glb(draco, new Uint8Array(4)))).toThrow(/Draco-compressed; decompress it first/);
    const past = { asset: { version: '2.0' }, scenes: [{ nodes: [0] }], nodes: [{ mesh: 0 }], meshes: [{ primitives: [{ attributes: { POSITION: 0 } }] }], accessors: [{ bufferView: 0, componentType: 5126, count: 99, type: 'VEC3' }], bufferViews: [{ buffer: 0, byteLength: 36 }], buffers: [{ byteLength: 36 }] };
    expect(() => meshFromGlb(glb(past, new Uint8Array(36)))).toThrow(/accessor 0 has count 99, which needs 1,188 bytes, but its bufferView 0 has 36/);
    const loop = { asset: { version: '2.0' }, scenes: [{ nodes: [0] }], nodes: [{ children: [1] }, { children: [0] }] };
    expect(() => meshFromGlb(glb(loop, new Uint8Array(4)))).toThrow(/loop/);
  });

  it('a placement puts a mesh where the 3D view puts the model', () => {
    const rand = seeded(3);
    const pts: number[] = [];
    for (let i = 0; i < 9 * 3; i++) pts.push((rand() - 0.5) * 20);
    const mesh = fitMesh(pts);
    for (const placement of [
      {},
      { scale: 0.001, up: 'z' as const },
      { scale: [1, 2, 3] as FitVec3, rotateY: 30, offset: [5, 1, -2] as FitVec3 },
      { rotation: [10, 20, 30] as FitVec3, up: 'z' as const, scale: 0.0254, rotateY: -75, offset: [1, 2, 3] as FitVec3 },
    ]) {
      const raw = new Object3D();
      const marks: Object3D[] = [];
      for (let i = 0; i < pts.length; i += 3) {
        const o = new Object3D();
        o.position.set(pts[i]!, pts[i + 1]!, pts[i + 2]!);
        raw.add(o);
        marks.push(o);
      }
      const root = fitModel(raw, { src: raw, ...placement }, 'none');
      root.updateMatrixWorld(true);
      const placed = placeMesh(mesh, placement);
      marks.forEach((o, i) => {
        const w = o.getWorldPosition(o.position.clone());
        expect(placed.positions[i * 3]).toBeCloseTo(w.x, 4);
        expect(placed.positions[i * 3 + 1]).toBeCloseTo(w.y, 4);
        expect(placed.positions[i * 3 + 2]).toBeCloseTo(w.z, 4);
      });
    }
    // The mesh given is untouched.
    expect([...mesh.positions]).toEqual([...Float32Array.from(pts)]);
    expect(() => placeMesh(mesh, { scale: 0 })).toThrow(/scale/);
    expect(() => placeMesh(mesh, { up: 'x' as never })).toThrow(/up must be "y" or "z"/);
    expect(() => placeMesh(mesh, { size: 2 } as never)).toThrow(/unknown field/);
  });
});

describe('the surface index', () => {
  it('casts down onto a tilted triangle, inside a height window', () => {
    // y = 1 + x/2 over a triangle, and a roof 5 m up.
    const mesh = fitMesh([0, 1, 0, 0, 1, 4, 4, 3, 0, 0, 5, 0, 0, 5, 4, 4, 5, 0]);
    const index = buildSurfaceIndex(mesh);
    expect(index.triangles).toBe(2);
    expect(index.down(1, 1)).toBe(5);
    expect(index.down(1, 1, 4)).toBeCloseTo(1.5, 6);
    expect(index.down(2, 1, 4, 1)).toBeCloseTo(2, 6);
    expect(index.down(1, 1, 4, 2)).toBeNull();
    expect(index.down(3.5, 3.5)).toBeNull();
    expect(index.down(-1, 1)).toBeNull();
    expect(index.down(100, 100)).toBeNull();
    // On an edge and on a corner it still hits.
    expect(index.down(0, 2, 4)).toBeCloseTo(1, 6);
    expect(index.down(0, 0, 4)).toBeCloseTo(1, 6);
    expect(() => index.down(NaN, 0)).toThrow(RangeError);
    expect(() => index.down(0, Infinity)).toThrow(RangeError);
  });

  /** Every triangle, one by one: the answer the index must give. */
  function slowRay(mesh: FitMesh, o: FitVec3, d: FitVec3, max: number): number | null {
    let best: number | null = null;
    const p = mesh.positions;
    for (let t = 0; t < mesh.indices.length; t += 3) {
      const [a, b, c] = [mesh.indices[t]! * 3, mesh.indices[t + 1]! * 3, mesh.indices[t + 2]! * 3];
      const e1 = [p[b]! - p[a]!, p[b + 1]! - p[a + 1]!, p[b + 2]! - p[a + 2]!];
      const e2 = [p[c]! - p[a]!, p[c + 1]! - p[a + 1]!, p[c + 2]! - p[a + 2]!];
      const h = [d[1] * e2[2]! - d[2] * e2[1]!, d[2] * e2[0]! - d[0] * e2[2]!, d[0] * e2[1]! - d[1] * e2[0]!];
      const det = e1[0]! * h[0]! + e1[1]! * h[1]! + e1[2]! * h[2]!;
      if (Math.abs(det) < 1e-14) continue;
      const s = [o[0] - p[a]!, o[1] - p[a + 1]!, o[2] - p[a + 2]!];
      const u = (s[0]! * h[0]! + s[1]! * h[1]! + s[2]! * h[2]!) / det;
      const q = [s[1]! * e1[2]! - s[2]! * e1[1]!, s[2]! * e1[0]! - s[0]! * e1[2]!, s[0]! * e1[1]! - s[1]! * e1[0]!];
      const v = (d[0] * q[0]! + d[1] * q[1]! + d[2] * q[2]!) / det;
      if (u < -1e-9 || v < -1e-9 || u + v > 1 + 1e-9) continue;
      const dist = (e2[0]! * q[0]! + e2[1]! * q[1]! + e2[2]! * q[2]!) / det;
      if (dist >= 0 && dist <= max && (best === null || dist < best)) best = dist;
    }
    return best;
  }

  it('a ray finds the same first hit as trying every triangle', () => {
    const mesh = meshFromParts(lineParts(0.001));
    const index = buildSurfaceIndex(mesh);
    const rand = seeded(11);
    let hits = 0;
    for (let i = 0; i < 400; i++) {
      const o: FitVec3 = [rand() * 18 - 3, rand() * 2.5 - 0.3, rand() * 8 - 4];
      // Level rays, steep rays and straight down, from inside and outside the box.
      const d: FitVec3 = i % 4 === 0 ? [0, -1, 0] : i % 4 === 1 ? [gauss(rand), 0, gauss(rand)] : [gauss(rand), gauss(rand), gauss(rand)];
      const max = i % 5 === 0 ? 1.5 : Infinity;
      const want = slowRay(mesh, o, d, max);
      const got = index.ray(o, d, max);
      if (want === null) expect(got, `ray ${i}`).toBeNull();
      else {
        hits++;
        expect(got, `ray ${i}`).not.toBeNull();
        expect(got!.distance).toBeCloseTo(want, 9);
        for (let k = 0; k < 3; k++) expect(got!.point[k]).toBeCloseTo(o[k]! + d[k]! * want, 9);
      }
    }
    expect(hits).toBeGreaterThan(100);
    expect(() => index.ray([0, 0, 0], [0, 0, 0])).toThrow(/direction must not be/);
    expect(() => index.ray([0, NaN, 0], [1, 0, 0])).toThrow(RangeError);
    expect(() => index.ray([0, 0, 0], [1, 0, 0], -1)).toThrow(/maxDistance/);
  });

  it('gives the same answers with any cell size, and for an empty mesh none', () => {
    const mesh = meshFromParts(lineParts());
    const auto = buildSurfaceIndex(mesh);
    const coarse = buildSurfaceIndex(mesh, { cell: 5 });
    const fine = buildSurfaceIndex(mesh, { cell: 0.05 });
    expect(fine.nx * fine.nz).toBeGreaterThan(auto.nx * auto.nz);
    const rand = seeded(5);
    for (let i = 0; i < 2000; i++) {
      const x = rand() * 16 - 2;
      const z = rand() * 6 - 3;
      expect(coarse.down(x, z)).toBe(auto.down(x, z));
      expect(fine.down(x, z)).toBe(auto.down(x, z));
    }
    const none = buildSurfaceIndex(joinMeshes([]));
    expect(none.triangles).toBe(0);
    expect(none.down(0, 0)).toBeNull();
    expect(none.ray([0, 1, 0], [0, -1, 0])).toBeNull();
    expect(() => buildSurfaceIndex(mesh, { cell: 1e-5 })).toThrow(/at most/);
    expect(() => buildSurfaceIndex({} as never)).toThrow(TypeError);
  });
});

describe('rest on a surface', () => {
  it('rests on the roller tops, not in the gaps between them', () => {
    const index = lineIndex();
    // Straight down between two rollers there is only the floor, 0.8 m lower.
    expect(index.down(2.0, 0)).toBeCloseTo(0, 6);
    expect(restHeight(index, 2.0, 0, { span: 0 }).y).toBeCloseTo(0, 6);
    // Over a footprint, the tops of the rollers either side: 0.8.
    const r = restHeight(index, 2.0, 0, { direction: [1, 0] });
    expect(r.y).toBeCloseTo(0.8, 4);
    expect(r.coverage).toBe(1);
    expect(r.spread).toBeGreaterThan(0.7);
    // Without a direction (a station): the same.
    expect(restHeight(index, 2.03, 0.1).y).toBeCloseTo(0.8, 3);
    // With a height window the floor in the gaps is not seen at all.
    const w = restHeight(index, 2.0, 0, { direction: [1, 0], near: 0.75 });
    expect(w.y).toBeCloseTo(0.8, 4);
    expect(w.coverage).toBeLessThan(1);
    expect(w.spread).toBeLessThan(0.05);
  });

  it('follows the line within a millimetre without noise, and within 3 mm with 1 mm of noise', () => {
    for (const [sigma, median, p95, max] of [[0, 0.0002, 0.001, 0.003], [0.001, 0.001, 0.003, 0.006], [0.002, 0.002, 0.005, 0.01]] as const) {
      const samples = restAlong(lineIndex(sigma), TRUE_PATH, { step: 0.1 });
      // Away from the dip at x = 4, where a load bridges the bend (tested below).
      const errors = samples.filter((m) => m.y !== null && Math.abs(m.point[0] - 4) > 0.3).map((m) => Math.abs(m.y! - lineHeight(m.point[0])));
      expect(errors.length).toBeGreaterThan(100);
      expect(quantile(errors, 0.5), `median at ${sigma}`).toBeLessThan(median);
      expect(quantile(errors, 0.95), `95% at ${sigma}`).toBeLessThan(p95);
      expect(Math.max(...errors), `largest at ${sigma}`).toBeLessThan(max);
    }
  });

  it('bridges a dip as a load does, and reads a little high there', () => {
    const at = restHeight(lineIndex(), 4, 0, { direction: [1, 0], near: 0.8 });
    // 0.4 m of load over a bend of 0.15 m/m: up to 0.2 × 0.15 / 2 = 15 mm over the bend.
    expect(at.y! - 0.8).toBeGreaterThan(0.005);
    expect(at.y! - 0.8).toBeLessThan(0.016);
    // A shorter footprint bridges less.
    expect(restHeight(lineIndex(), 4, 0, { direction: [1, 0], near: 0.8, span: 0.2 }).y! - 0.8).toBeLessThan(0.008);
  });

  it('says where nothing carries a load: the hole, and beside the line', () => {
    const samples = restAlong(lineIndex(), TRUE_PATH, { step: 0.05 });
    const none = samples.filter((m) => m.y === null).map((m) => m.point[0]);
    expect(Math.min(...none)).toBeGreaterThan(6.55);
    expect(Math.min(...none)).toBeLessThan(6.7);
    expect(Math.max(...none)).toBeGreaterThan(7.3);
    expect(Math.max(...none)).toBeLessThan(7.45);
    // Right up to the last roller before the hole the height is still right (the ramp carried on).
    const edge = samples.filter((m) => m.y !== null && m.point[0] > 6.4 && m.point[0] < 7.6);
    expect(edge.length).toBeGreaterThan(5);
    for (const m of edge) expect(Math.abs(m.y! - lineHeight(m.point[0])), `at x = ${m.point[0]}`).toBeLessThan(0.004);
    // Beside the line there is only the floor, outside the window.
    expect(restAlong(lineIndex(), moved(TRUE_PATH, 0, 2)).every((m) => m.y === null)).toBe(true);
    // With `near: "any"` the floor is found.
    expect(restAlong(lineIndex(), moved(TRUE_PATH, 0, 2), { near: 'any' }).every((m) => Math.abs(m.y!) < 1e-6)).toBe(true);
  });

  it('a height window keeps a mezzanine over the line out', () => {
    const index = buildSurfaceIndex(meshFromParts([...lineParts(), boxMesh('mezzanine', [0, 3, -2], [12, 3.2, 2])]));
    expect(restHeight(index, 2, 0, { direction: [1, 0] }).y).toBeCloseTo(3.2, 5);
    expect(restHeight(index, 2, 0, { direction: [1, 0], near: 1 }).y).toBeCloseTo(0.8, 4);
    expect(restHeight(index, 2, 0, { direction: [1, 0], near: 1, below: 0.1 }).y).toBeNull();
  });

  it('a quantile instead: the median of a noisy flat belt', () => {
    const rand = seeded(9);
    // A belt as a strip of small triangles with 2 mm of noise in height.
    const pos: number[] = [];
    const idx: number[] = [];
    for (let i = 0; i <= 200; i++) for (const z of [-0.3, 0.3]) pos.push(i * 0.02, 1 + gauss(rand) * 0.002, z);
    for (let i = 0; i < 200; i++) idx.push(i * 2, i * 2 + 1, i * 2 + 2, i * 2 + 1, i * 2 + 3, i * 2 + 2);
    const index = buildSurfaceIndex(fitMesh(pos, idx));
    const top = restAlong(index, [[0.5, 1, 0], [3.5, 1, 0]], { step: 0.1 }).map((m) => m.y! - 1);
    const mid = restAlong(index, [[0.5, 1, 0], [3.5, 1, 0]], { step: 0.1, quantile: 0.5 }).map((m) => m.y! - 1);
    const mean = (v: number[]) => v.reduce((a, b) => a + b, 0) / v.length;
    // Resting on the highest points reads about one and a half sigma high; the median does not.
    expect(mean(top)).toBeGreaterThan(0.001);
    expect(mean(top)).toBeLessThan(0.005);
    expect(Math.abs(mean(mid))).toBeLessThan(0.0005);
  });

  it('refuses numbers that are not finite and options out of range', () => {
    const index = lineIndex();
    expect(() => restHeight(index, NaN, 0)).toThrow(RangeError);
    expect(() => restHeight(index, 0, 0, { near: Infinity })).toThrow(RangeError);
    expect(() => restHeight(index, 0, 0, { direction: [0, 0] })).toThrow(/direction must not be/);
    expect(() => restHeight(index, 0, 0, { quantile: 2 })).toThrow(/quantile must be from 0 to 1/);
    expect(() => restAlong(index, [[0, 0, 0], [1, NaN, 0]])).toThrow(/points\[1\]/);
    expect(() => restAlong(index, [[0, 0, 0], [1e7, 0, 0]], { step: 0.001 })).toThrow(/at most/);
    expect(() => restAlong(index, TRUE_PATH, { step: 0 })).toThrow(/step must be from/);
  });
});

describe('centre in guides', () => {
  it('finds the middle between the two sides', () => {
    const index = lineIndex();
    const c = guideCentre(index, [2, 0.8, 0.1], [1, 0]);
    // Travelling along +x, right is +z: the point is 0.1 right of the middle.
    expect(c.right).toBeCloseTo(0.22, 5);
    expect(c.left).toBeCloseTo(0.42, 5);
    expect(c.width).toBeCloseTo(LINE.width, 5);
    expect(c.offset).toBeCloseTo(-0.1, 5);
    expect(c.move![2]).toBeCloseTo(-0.1, 5);
    // The other way along the line, left and right change places.
    const back = guideCentre(index, [2, 0.8, 0.1], [-1, 0]);
    expect(back.left).toBeCloseTo(0.22, 5);
    expect(back.offset).toBeCloseTo(0.1, 5);
    expect(back.move![2]).toBeCloseTo(-0.1, 5);
  });

  it('along the line, also on the ramp and with noise', () => {
    for (const [sigma, worst] of [[0, 0.0002], [0.001, 0.003], [0.002, 0.006]] as const) {
      const samples = centreAlong(lineIndex(sigma), moved(TRUE_PATH, 0, 0.04));
      expect(samples.every((m) => m.offset !== null)).toBe(true);
      for (const m of samples) {
        expect(Math.abs(m.offset! + 0.04), `at ${m.s} with ${sigma}`).toBeLessThan(worst);
        expect(Math.abs(m.centre![2])).toBeLessThan(worst);
        expect(Math.abs(m.width! - LINE.width)).toBeLessThan(2 * worst + 1e-4);
      }
    }
  });

  it('says so when a side is missing', () => {
    const index = buildSurfaceIndex(meshFromParts([floor([-2, -3], [14, 3]), ...rollerLine({ noGuides: true })]));
    const c = guideCentre(index, [2, 0.8, 0], [1, 0]);
    expect(c).toEqual({ left: null, right: null, width: null, offset: null, move: null });
    expect(centreAlong(index, TRUE_PATH).every((m) => m.centre === null)).toBe(true);
    // A wall on one side only.
    const wall = buildSurfaceIndex(meshFromParts([boxMesh('wall', [0, 0, 1], [10, 2, 1.1])]));
    const one = guideCentre(wall, [5, 0.5, 0], [1, 0]);
    expect(one.right).toBeCloseTo(1, 6);
    expect(one.left).toBeNull();
    expect(one.offset).toBeNull();
    expect(() => guideCentre(wall, [5, 0.5, 0], [0, 0])).toThrow(/direction must not be/);
    expect(() => guideCentre(wall, [5, NaN, 0], [1, 0])).toThrow(TypeError);
    expect(() => centreAlong(wall, [[0, 0, 0]])).toThrow(/two different points/);
    expect(() => guideCentre(wall, [5, 0.5, 0], [1, 0], { heights: [0.2, 0.1] })).toThrow(/heights\[1\]/);
  });
});

describe('height fit', () => {
  it('simplifyHeights keeps the fewest points within the tolerance', () => {
    const flat = Array.from({ length: 50 }, (_, i) => ({ s: i, y: 2 }));
    expect(simplifyHeights(flat, 0)).toEqual([{ s: 0, y: 2 }, { s: 49, y: 2 }]);
    // Level, a ramp, level: four points.
    const ramp = Array.from({ length: 121 }, (_, i) => ({ s: i * 0.1, y: lineHeight(i * 0.1) }));
    const kept = simplifyHeights(ramp, 0.001);
    expect(kept.map((p) => +p.s.toFixed(1))).toEqual([0, 4, 8, 12]);
    for (const p of ramp) expect(Math.abs(heightAt(kept, p.s) - p.y)).toBeLessThanOrEqual(0.001);
    // Noise within the tolerance adds no points; a finer tolerance does.
    const rand = seeded(2);
    const rough = ramp.map((p) => ({ s: p.s, y: p.y + (rand() - 0.5) * 0.004 }));
    const few = simplifyHeights(rough, 0.01);
    expect(few.length).toBeLessThanOrEqual(5);
    for (const p of rough) expect(Math.abs(heightAt(few, p.s) - p.y)).toBeLessThanOrEqual(0.01);
    expect(simplifyHeights(rough, 0.001).length).toBeGreaterThan(20);
    expect(simplifyHeights([], 0.1)).toEqual([]);
    expect(heightAt(kept, -5)).toBe(0.8);
    expect(heightAt(kept, 99)).toBe(1.4);
    expect(() => simplifyHeights([{ s: 1, y: 0 }, { s: 0, y: 0 }], 0.1)).toThrow(/in order/);
    expect(() => simplifyHeights(ramp, -1)).toThrow(RangeError);
    expect(() => simplifyHeights([{ s: 0, y: NaN }], 0.1)).toThrow(RangeError);
  });

  it('proposes the line\'s heights from a path that is level and 0.3 m low', () => {
    for (const sigma of [0, 0.001]) {
      const index = lineIndex(sigma);
      // The layout has it flat at 1.0: wrong everywhere.
      const flat: FitVec3[] = [[0.2, 1, 0], [11.8, 1, 0]];
      const fit = fitHeights(index, flat, { tolerance: 0.01, step: 0.1, above: 0.6, below: 0.6 });
      expect(fit.points.length).toBeGreaterThanOrEqual(4);
      expect(fit.points.length).toBeLessThanOrEqual(6);
      expect(fit.maxError).toBeLessThanOrEqual(0.01);
      expect(fit.found).toBeLessThan(fit.samples);
      expect(fit.maxChange).toBeGreaterThan(0.39);
      // The proposal follows the true line within the tolerance and the measuring error, also over the hole.
      const line = fit.points.map((p) => ({ s: p.s, y: p.y }));
      for (let x = 0.2; x <= 11.8; x += 0.05) expect(Math.abs(heightAt(line, x - 0.2) - lineHeight(x)), `at x = ${x}`).toBeLessThan(0.02);
      // Its points keep the path's own x and z.
      for (const p of fit.points) {
        expect(p.point[0]).toBeCloseTo(0.2 + p.s, 9);
        expect(p.point[1]).toBe(p.y);
        expect(p.point[2]).toBe(0);
      }
      // A finer tolerance takes more points, never fewer.
      expect(fitHeights(index, flat, { tolerance: 0.002, step: 0.1, above: 0.6, below: 0.6 }).points.length).toBeGreaterThanOrEqual(fit.points.length);
    }
  });

  it('lifts the proposal by the distance from surface to track, and proposes nothing where there is no model', () => {
    const index = lineIndex();
    const a = fitHeights(index, [[0.5, 0.8, 0], [3.5, 0.8, 0]]);
    const b = fitHeights(index, [[0.5, 0.8, 0], [3.5, 0.8, 0]], { lift: 0.03 });
    expect(a.points.map((p) => +p.y.toFixed(4))).toEqual([0.8, 0.8]);
    expect(b.points.map((p) => +p.y.toFixed(4))).toEqual([0.83, 0.83]);
    const none = fitHeights(index, [[0, 0.8, 2], [5, 0.8, 2]]);
    expect(none).toEqual({ points: [], maxError: 0, samples: 21, found: 0, maxChange: 0 });
    expect(() => fitHeights(index, [[0, 0, 0]])).toThrow(/two different points/);
    expect(() => fitHeights(index, TRUE_PATH, { tolerance: -1 })).toThrow(RangeError);
  });
});

describe('the gap report', () => {
  const report = (items: FitItem[], sigma = 0, opts = {}): GapReport => gapReport(lineIndex(sigma), items, { surfaces: false, ...opts });

  it('nothing to report when the layout lies on the model', () => {
    const r = report([{ id: 'line', kind: 'track', points: [[0.2, 0.8, 0], [3.5, 0.8, 0]] }, { id: 'st', kind: 'station', points: [[2, 0.8, 0]] }], 0.001);
    expect(r.gaps).toEqual([]);
    expect(r.uncovered).toEqual([]);
    expect(r.items.map((i) => [i.id, i.found === i.samples, i.vertical! < 0.004])).toEqual([['line', true, true], ['st', true, true]]);
    expect(r.items[0]!.guided).toBe(r.items[0]!.samples);
    expect(r.items[0]!.lateral!).toBeLessThan(0.004);
    expect(r.tolerance).toBe(0.02);
  });

  it('a track 50 mm low and 40 mm to the right: both found, and the suggestions put it right', () => {
    for (const sigma of [0, 0.001, 0.002]) {
      // Up to the hole; the stretch after it is its own track.
      const path = moved([[0.2, 0.8, 0], [4, 0.8, 0], [6.5, lineHeight(6.5), 0]], -0.05, 0.04);
      const items: FitItem[] = [{ id: 'line', kind: 'track', points: path }];
      const before = structuredClone(items);
      const r = report(items, sigma);
      // Nothing was applied: the items are as they were.
      expect(items).toEqual(before);
      expect(r.gaps.map((g) => [g.id, g.kind, g.direction])).toEqual([['line', 'track', 'up'], ['line', 'track', 'left']]);
      const [up, left] = r.gaps as [GapReport['gaps'][0], GapReport['gaps'][0]];
      expect(up.from).toBe(0);
      expect(up.to).toBeCloseTo(r.items[0]!.length, 9);
      // The largest difference includes the dip at x = 4, where a load bridges: up to 15 mm more.
      expect(up.distance).toBeGreaterThan(0.049);
      expect(up.distance).toBeLessThan(0.07);
      expect(up.vector[1]).toBe(up.distance);
      expect(left.distance).toBeGreaterThan(0.039 - 2 * sigma);
      expect(left.distance).toBeLessThan(0.041 + 3 * sigma);
      expect(left.vector[2]).toBeCloseTo(-left.distance, 9);
      // The suggestions: lift the whole track 50 mm, move it 40 mm to its left.
      expect(up.suggestion.change).toBe('move');
      expect(left.suggestion.change).toBe('shift');
      if (up.suggestion.change !== 'move' || left.suggestion.change !== 'shift') throw new Error('unreachable');
      expect(up.suggestion.by[1]).toBeCloseTo(0.05, 2);
      expect(Math.abs(up.suggestion.by[1] - 0.05)).toBeLessThan(0.0005 + sigma);
      expect(Math.abs(left.suggestion.right + 0.04)).toBeLessThan(0.0002 + sigma);
      expect(left.suggestion).toMatchObject({ id: 'line', from: 0 });
      // Applied by hand, the report is empty.
      const dy = up.suggestion.by[1];
      const dz = left.suggestion.right; // right of +x is +z
      const fixed: FitItem[] = [{ id: 'line', kind: 'track', points: moved(path, dy, dz) }];
      expect(report(fixed, sigma).gaps).toEqual([]);
    }
  });

  it('a track with the wrong slope: the stretches that are off, and heights that put it right', () => {
    // The layout has one straight slope from end to end; the model is level, ramp, level.
    const path: FitVec3[] = [[0.2, 0.8, 0], [6.5, lineHeight(6.5), 0]];
    const r = report([{ id: 'line', kind: 'track', points: path }], 0.001, { above: 0.4, below: 0.4 });
    const vertical = r.gaps.filter((g) => g.direction === 'up' || g.direction === 'down');
    expect(vertical).toHaveLength(1);
    const g = vertical[0]!;
    // The straight slope runs above the model, most at the foot of the ramp (x = 4): the layout must come down there.
    expect(g.direction).toBe('down');
    expect(g.at[0]).toBeGreaterThan(3.6);
    expect(g.at[0]).toBeLessThan(4.3);
    expect(g.distance).toBeGreaterThan(0.2);
    expect(g.distance).toBeLessThan(0.24);
    expect(g.from).toBeGreaterThan(0);
    expect(g.to).toBeLessThan(r.items[0]!.length);
    expect(g.suggestion.change).toBe('heights');
    if (g.suggestion.change !== 'heights') throw new Error('unreachable');
    expect(g.suggestion.points.length).toBeLessThanOrEqual(6);
    // The suggested points as the track's path: nothing left to report.
    const fixed = report([{ id: 'line', kind: 'track', points: g.suggestion.points.map((p) => p.point) }], 0.001);
    expect(fixed.gaps.filter((x) => x.direction === 'up' || x.direction === 'down')).toEqual([]);
  });

  it('stations and storage positions, with the distance from surface to position', () => {
    const items: FitItem[] = [
      { id: 'high', kind: 'station', points: [[2, 0.83, 0]] },
      { id: 'low', kind: 'station', points: [[9, 1.3, 0.1]] },
      { id: 'rack', kind: 'storage', points: [[5, 0.04, 2]] },
      { id: 'nowhere', kind: 'station', points: [[30, 1, 30]] },
    ];
    const r = report(items, 0.001);
    expect(r.gaps.map((g) => [g.id, g.direction, +g.distance.toFixed(2), g.suggestion.change])).toEqual([['high', 'down', 0.03, 'move'], ['low', 'up', 0.1, 'move'], ['rack', 'down', 0.04, 'move']]);
    const low = r.gaps[1]!.suggestion;
    expect(low.change === 'move' && Math.abs(low.by[1] - 0.1) < 0.003 && low.by[0] === 0 && low.by[2] === 0).toBe(true);
    expect(r.uncovered).toEqual([{ id: 'nowhere', kind: 'station', from: 0, to: 0, length: 0, at: [30, 1, 30], undersides: false }]);
    // Positions 30 mm above the surface by design: `lift` says so. The station at 0.83 is then right, the rack only 10 mm off.
    expect(report(items, 0.001, { lift: 0.03 }).gaps.map((g) => [g.id, +g.distance.toFixed(2)])).toEqual([['low', 0.13]]);
  });

  it('tracks with no model under them, whole or in part', () => {
    const r = report([
      { id: 'ghost', kind: 'track', points: [[0, 0.8, 2], [6, 0.8, 2]] },
      { id: 'line', kind: 'track', points: TRUE_PATH },
    ]);
    expect(r.uncovered.map((u) => u.id)).toEqual(['ghost', 'line']);
    expect(r.uncovered[0]).toMatchObject({ kind: 'track', from: 0, to: 6, length: 6, at: [3, 0.8, 2] });
    // The hole in the model is 0.8 m long (x 6.6 to 7.4); along the ramp that is from about 6.5 to 7.3 of the path.
    const hole = r.uncovered[1]!;
    expect(hole.length).toBeGreaterThan(0.6);
    expect(hole.length).toBeLessThan(1.1);
    expect(hole.at[0]).toBeGreaterThan(6.8);
    expect(hole.at[0]).toBeLessThan(7.2);
    expect(r.items.map((i) => [i.id, i.found > 0])).toEqual([['ghost', false], ['line', true]]);
    // The line itself is right, also across the hole.
    expect(r.gaps).toEqual([]);
    // A short stretch without model is not reported when it is under `minUncovered`.
    expect(report([{ id: 'line', kind: 'track', points: TRUE_PATH }], 0, { minUncovered: 2 }).uncovered).toEqual([]);
  });

  it('model surfaces that look like conveyors with no track, and how sure that is', () => {
    const parts = [
      floor([-2, -6], [40, 20]),
      // Three roller lines; the layout has tracks on the first two.
      ...rollerLine({ z: 0, height: () => 0.8, name: 'a' }),
      ...rollerLine({ z: 3, height: () => 0.8, name: 'b' }),
      ...rollerLine({ z: 6, x0: 2, height: () => 0.9, name: 'c' }),
      // A belt with a corner, without a track.
      boxMesh('belt-1', [20, 0.7, 10], [30, 0.75, 10.6]),
      boxMesh('belt-2', [29.4, 0.7, 10], [30, 0.75, 17]),
      // Things that are not conveyors: a workbench, a walkway overhead, a table, a pallet on the floor.
      boxMesh('bench', [20, 0, -4], [26, 0.9, -3.4]),
      boxMesh('walkway', [5, 2.3, 14.2], [19, 2.4, 15.2]),
      boxMesh('table', [34, 0, 0], [36, 0.75, 1]),
      boxMesh('pallet', [34, 0, 4], [35.2, 0.15, 4.8]),
    ];
    const index = buildSurfaceIndex(meshFromParts(noisy(parts, 0.001)));
    const tracks: FitItem[] = [
      { id: 'a', kind: 'track', points: [[0.2, 0.8, 0], [11.8, 0.8, 0]] },
      { id: 'b', kind: 'track', points: [[0.2, 0.8, 3.01], [11.8, 0.8, 3.01]] },
    ];
    const r = gapReport(index, tracks);
    expect(r.gaps).toEqual([]);
    const found = r.surfaces.map((s) => ({ x: Math.round(s.centre[0]), z: Math.round(s.centre[2]), length: Math.round(s.length), width: +s.width.toFixed(1), bent: s.bent, confidence: s.confidence }));
    // Largest first: the walkway, the bent belt, the roller line without a track, the bench.
    expect(found).toEqual([
      { x: 12, z: 15, length: 14, width: 1, bent: false, confidence: 0.6 },
      { x: 27, z: 12, length: 16, width: 0.6, bent: true, confidence: 0.45 },
      { x: 8, z: 6, length: 12, width: 0.6, bent: false, confidence: 0.8 },
      { x: 23, z: -4, length: 6, width: 0.6, bent: false, confidence: 0.6 },
    ]);
    // Two of the four are conveyors: the roller line (gaps between rollers, the most sure) and the belt.
    // The walkway and the bench look like belts. The table (too short for its width), the pallet (too low)
    // and the two lines with tracks are not listed.
    expect(r.surfaces[2]!.reasons.join(' ')).toMatch(/gaps across it, as between rollers/);
    expect(r.surfaces[0]!.reasons.join(' ')).toMatch(/a belt, or a shelf, bench or walkway/);
    expect(r.surfaces[1]!.reasons.join(' ')).toMatch(/not one straight strip/);
    expect(r.surfaces[2]!.heights[0]).toBeGreaterThan(0.85);
    expect(r.surfaces[2]!.heights[1]).toBeLessThan(0.91);
    expect(Math.abs(r.surfaces[2]!.direction[0])).toBeCloseTo(1, 3);
    for (const s of r.surfaces) expect(s.confidence).toBeLessThanOrEqual(0.8);
    // With a track on the third line it is no longer listed; without any tracks all three lines are.
    expect(gapReport(index, [...tracks, { id: 'c', kind: 'track', points: [[2.2, 0.9, 6], [13.8, 0.9, 6]] }]).surfaces).toHaveLength(3);
    expect(conveyorLikeSurfaces(index).surfaces).toHaveLength(6);
    expect(conveyorLikeSurfaces(index, [], { heights: [2, 3] }).surfaces.map((s) => Math.round(s.centre[1] * 10) / 10)).toEqual([2.4]);
    expect(gapReport(index, tracks, { surfaces: false }).surfaces).toEqual([]);
    expect(() => conveyorLikeSurfaces(index, [], { cell: 0.001 })).toThrow(/Use a larger cell/);
    expect(() => conveyorLikeSurfaces(index, [], { widths: [2, 1] })).toThrow(/widths\[1\]/);
  }, 60_000);

  it('gives the same report every time', () => {
    const items: FitItem[] = [{ id: 'line', kind: 'track', points: moved(TRUE_PATH, 0.03, -0.03) }, { id: 'st', kind: 'station', points: [[2, 0.9, 0]] }];
    const a = JSON.stringify(gapReport(lineIndex(0.002), items));
    const b = JSON.stringify(gapReport(lineIndex(0.002), items));
    expect(a).toBe(b);
    expect(JSON.parse(a).gaps.length).toBeGreaterThan(1);
  });

  it('checks its items and options', () => {
    const index = lineIndex();
    const track: FitItem = { id: 'a', kind: 'track', points: [[0, 0, 0], [1, 0, 0]] };
    expect(() => gapReport(index, 'x' as never)).toThrow(TypeError);
    expect(() => gapReport(index, [track, track])).toThrow(/items\[1\]\.id repeats an earlier id/);
    expect(() => gapReport(index, [{ ...track, kind: 'lift' as never }])).toThrow(/kind must be one of track, station, storage/);
    expect(() => gapReport(index, [{ ...track, points: [[0, 0, 0]] }])).toThrow(/two or more different points/);
    expect(() => gapReport(index, [{ id: 's', kind: 'station', points: [[0, 0, 0], [1, 0, 0]] }])).toThrow(/one point/);
    expect(() => gapReport(index, [{ ...track, id: 'x'.repeat(FIT_LIMITS.maxId + 1) }])).toThrow(/1 to 200 characters/);
    expect(() => gapReport(index, [{ ...track, points: [[0, 0, 0], [1, Infinity, 0]] }])).toThrow(/points\[1\]/);
    expect(() => gapReport(index, [track], { tolerance: -1 })).toThrow(/tolerance must be from/);
    expect(() => gapReport(index, [track], { guides: 'yes' as never })).toThrow(/guides must be true or false/);
    expect(() => gapReport(index, [track], { surfaces: 3 as never })).toThrow(/surfaces must be/);
    expect(gapReport(index, []).gaps).toEqual([]);
  });
});

describe('scenarioItems', () => {
  it('takes tracks, stations and storage from a scenario', () => {
    const scenario = JSON.parse(readFileSync(here('examples/scenarios/goods-to-person.json'), 'utf8')) as { nodes: { id: string; type: string }[] };
    const items = scenarioItems(scenario);
    const count = (kind: string) => items.filter((i) => i.kind === kind).length;
    expect(count('track')).toBe(scenario.nodes.filter((n) => n.type === 'track').length);
    expect(count('station')).toBe(scenario.nodes.filter((n) => n.type === 'station').length);
    expect(count('storage')).toBe(scenario.nodes.filter((n) => n.type === 'aisle').length);
    expect(count('track')).toBeGreaterThan(5);
    for (const i of items) expect(i.kind === 'track' ? i.points.length >= 2 : i.points.length === 1).toBe(true);
    // They go straight into a report: with an empty model, everything is without model.
    const r = gapReport(buildSurfaceIndex(joinMeshes([])), items);
    expect(r.gaps).toEqual([]);
    expect(new Set(r.uncovered.map((u) => u.id)).size).toBe(items.length);
    // An arc becomes the short straight pieces the engine uses.
    const arc = scenarioItems({ nodes: [{ id: 't', type: 'track', path: { start: [0, 1, 0], segments: [{ straight: 2 }, { arc: [1, 90] }] } }, { id: 'x', type: 'sink' }] });
    expect(arc).toHaveLength(1);
    expect(arc[0]!.points.length).toBeGreaterThan(4);
    expect(() => scenarioItems(null)).toThrow(TypeError);
  });
});

describe('the entry', () => {
  it('holds no three.js, no DOM and no clock or random source', () => {
    const files = readdirSync(here('src/fit')).filter((f) => f.endsWith('.ts'));
    expect(files.length).toBeGreaterThan(8);
    for (const f of files) {
      const text = readFileSync(here(`src/fit/${f}`), 'utf8');
      expect(text, f).not.toMatch(/from 'three|document\.|window\.|Math\.random|Date\.now|performance\.now/);
      // Only scenario.ts reads the scenario code, and nothing reads the renderer.
      if (f !== 'scenario.ts') expect(text, f).not.toMatch(/from '\.\.\/(scenario|core|three)\//);
    }
  });
});
