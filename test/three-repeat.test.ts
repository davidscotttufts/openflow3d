// Repeat and mirror for imported models, on an invented conveyor module
// written by writeGlb and read back by GLTFLoader. View only.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { BoxGeometry, BufferAttribute, BufferGeometry, FrontSide, Group, InstancedMesh, Matrix4, Mesh, MeshStandardMaterial, Object3D, Quaternion, SkinnedMesh, Vector3 } from 'three';
import { describe, expect, it } from 'vitest';
import { boxMesh, writeGlb } from '../src/assets/index.js';
import { REPEAT_LIMITS, type RepeatPoint, cutGeometry, mirrorModel, modelBounds, repeatAlong, repeatModel } from '../src/three/repeat.js';

const here = (p: string) => fileURLToPath(new URL(`../${p}`, import.meta.url));

async function load(bytes: Uint8Array): Promise<Object3D> {
  const { GLTFLoader } = await import('three/examples/jsm/loaders/GLTFLoader.js');
  const gltf: { scene: Object3D } = await new Promise((ok, fail) => new GLTFLoader().parse(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer, '', ok as never, fail));
  return gltf.scene;
}

/**
 * An invented conveyor module, 1 m long along +X: a bed, a leg, a guide on
 * the +z side only and a motor hung on that side at an angle. Not the same on
 * its two sides, so a mirror image can be told from the model.
 */
const moduleGlb = () =>
  writeGlb([
    boxMesh('Bed', [0, 0.7, -0.3], [1, 0.8, 0.3]),
    boxMesh('Leg', [0.45, 0, -0.05], [0.55, 0.7, 0.05]),
    boxMesh('Guide', [0, 0, 0], [1, 0.1, 0.02], { translation: [0, 0.8, 0.3] }),
    boxMesh('Motor', [-0.1, -0.1, 0], [0.1, 0.1, 0.25], { translation: [0.5, 0.5, 0.3], rotation: [Math.sin(0.3), 0, 0, Math.cos(0.3)] }),
  ]);

/** Every triangle of every mesh under `root`, in the coordinates of `root`'s parent: corners and the mean of the stored normals. */
function triangles(root: Object3D): { corners: Vector3[]; normal: Vector3 }[] {
  root.updateWorldMatrix(true, true);
  const out: { corners: Vector3[]; normal: Vector3 }[] = [];
  root.traverse((o) => {
    const mesh = o as Mesh;
    if (!mesh.isMesh) return;
    const g = mesh.geometry;
    const pos = g.attributes.position!;
    const nor = g.attributes.normal;
    const n = g.index ? g.index.count : pos.count;
    const inst = (o as InstancedMesh).isInstancedMesh ? (o as InstancedMesh) : null;
    const m = new Matrix4();
    for (let k = 0; k < (inst ? inst.count : 1); k++) {
      if (inst) {
        inst.getMatrixAt(k, m);
        m.premultiply(mesh.matrixWorld);
      } else m.copy(mesh.matrixWorld);
      for (let i = 0; i + 2 < n; i += 3) {
        const ids = [0, 1, 2].map((c) => (g.index ? g.index.getX(i + c) : i + c));
        const corners = ids.map((id) => new Vector3().fromBufferAttribute(pos, id).applyMatrix4(m));
        const normal = new Vector3();
        if (nor) for (const id of ids) normal.add(new Vector3().fromBufferAttribute(nor, id).transformDirection(m));
        out.push({ corners, normal: normal.normalize() });
      }
    }
  });
  return out;
}

/** The smallest agreement between a triangle's winding and its stored normal: over 0 means every face points the way it is lit. */
function facing(root: Object3D): number {
  let worst = Infinity;
  for (const t of triangles(root)) {
    const wound = new Vector3().subVectors(t.corners[1]!, t.corners[0]!).cross(new Vector3().subVectors(t.corners[2]!, t.corners[0]!));
    if (wound.length() < 1e-12) continue;
    worst = Math.min(worst, wound.normalize().dot(t.normal));
  }
  return worst;
}

const corners = (root: Object3D) => triangles(root).flatMap((t) => t.corners.map((c) => c.toArray().map((v) => Math.round(v * 1e5) / 1e5 + 0)));
const sortedCorners = (list: number[][]) => [...list].sort((a, b) => a[0]! - b[0]! || a[1]! - b[1]! || a[2]! - b[2]!);
const round = (v: number[], d = 6) => v.map((x) => +x.toFixed(d) + 0);

/** A quarter circle of radius r in the plan from [0, 0, 0] heading +X, turning towards −Z, climbing `rise` in all. */
function arc(r: number, rise = 0, steps = 90): RepeatPoint[] {
  const pts: RepeatPoint[] = [];
  for (let i = 0; i <= steps; i++) {
    const a = (i / steps) * (Math.PI / 2);
    pts.push([r * Math.sin(a), (rise * i) / steps, -r * (1 - Math.cos(a))]);
  }
  return pts;
}

describe('repeatAlong', () => {
  it('fills a straight path with whole copies', () => {
    const l = repeatAlong([[0, 0, 0], [10, 0, 0]], { every: 1 });
    expect(l.placements).toHaveLength(10);
    expect(l.pitch).toBe(1);
    expect(l.remainder).toBe('stretch');
    expect(l.bare).toBe(0);
    l.placements.forEach((p, i) => {
      expect(p.index).toBe(i);
      expect(p.position).toEqual([i, 0, 0]);
      expect([p.yaw + 0, p.pitch, p.scale, p.cut]).toEqual([0, 0, 1, 1]);
    });
  });

  it('the remainder: stretch (the default), stop, or cut', () => {
    const path: RepeatPoint[] = [[0, 0, 0], [10.3, 0, 0]];
    // Stretch: ten copies, each 3% longer, ending exactly at the end.
    const stretch = repeatAlong(path, { every: 1 });
    expect(stretch.placements).toHaveLength(10);
    expect(stretch.pitch).toBeCloseTo(1.03, 12);
    expect(stretch.placements.every((p) => Math.abs(p.scale - 1.03) < 1e-12 && p.cut === 1)).toBe(true);
    expect(stretch.placements[9]!.position[0] + 1 * stretch.placements[9]!.scale).toBeCloseTo(10.3, 12);
    // It squeezes too: 9.7 m takes ten copies of 0.97.
    expect(repeatAlong([[0, 0, 0], [9.7, 0, 0]], { every: 1 }).placements.map((p) => +p.scale.toFixed(6))).toEqual(Array(10).fill(0.97));
    // Stop: ten whole copies, 0.3 m left bare.
    const stop = repeatAlong(path, { every: 1, remainder: 'stop' });
    expect(stop.placements).toHaveLength(10);
    expect(stop.placements.every((p) => p.scale === 1 && p.cut === 1)).toBe(true);
    expect(stop.bare).toBeCloseTo(0.3, 12);
    // Cut: an eleventh copy, of which 30% is kept.
    const cut = repeatAlong(path, { every: 1, remainder: 'cut' });
    expect(cut.placements).toHaveLength(11);
    expect(cut.placements.slice(0, 10).every((p) => p.scale === 1 && p.cut === 1)).toBe(true);
    expect(cut.placements[10]!.cut).toBeCloseTo(0.3, 9);
    expect(cut.placements[10]!.scale).toBe(1);
    expect(cut.bare).toBe(0);
  });

  it('does not stretch past maxStretch: it cuts instead, and says so', () => {
    // 1.4 m of path and a 1 m module: one copy would be 40% longer.
    const l = repeatAlong([[0, 0, 0], [1.4, 0, 0]], { every: 1 });
    expect(l.remainder).toBe('cut');
    expect(l.placements.map((p) => [p.scale, +p.cut.toFixed(6)])).toEqual([[1, 1], [1, 0.4]]);
    // Allowed to, it stretches.
    const wide = repeatAlong([[0, 0, 0], [1.4, 0, 0]], { every: 1, maxStretch: 0.5 });
    expect(wide.remainder).toBe('stretch');
    expect(wide.placements.map((p) => +p.scale.toFixed(6))).toEqual([1.4]);
    // With five copies or more, the nearest whole number is always within 10%.
    for (let length = 5; length < 40; length += 0.37) expect(repeatAlong([[0, 0, 0], [length, 0, 0]], { every: 1 }).remainder).toBe('stretch');
    // A path shorter than half a module: one copy, cut.
    expect(repeatAlong([[0, 0, 0], [0.2, 0, 0]], { every: 1 }).placements.map((p) => +p.cut.toFixed(6))).toEqual([0.2]);
  });

  it('follows a bend: every copy starts on the path and ends where the next starts', () => {
    const path = arc(5);
    const length = (Math.PI / 2) * 5;
    const l = repeatAlong(path, { every: 0.5 });
    expect(l.placements).toHaveLength(Math.round(length / 0.5));
    const end = (p: (typeof l.placements)[0], len: number) => [p.position[0] + Math.cos(p.yaw) * Math.cos(p.pitch) * len * p.scale, p.position[1] + Math.sin(p.pitch) * len * p.scale, p.position[2] - Math.sin(p.yaw) * Math.cos(p.pitch) * len * p.scale];
    l.placements.forEach((p, i) => {
      // On the circle of radius 5 about [0, 0, -5].
      expect(Math.hypot(p.position[0], p.position[2] + 5)).toBeCloseTo(5, 3);
      const next = l.placements[i + 1]?.position ?? path[path.length - 1]!;
      const e = end(p, 0.5);
      for (let k = 0; k < 3; k++) expect(e[k]).toBeCloseTo(next[k]!, 9);
      // A chord is a little shorter than its arc, so the copy is a little shorter than the pitch: by under a tenth of a percent here.
      expect(p.scale * 0.5).toBeLessThan(l.pitch);
      expect(p.scale * 0.5).toBeGreaterThan(l.pitch * 0.999);
    });
    // It turns from heading +X to heading −Z: a quarter turn, as three.js counts yaw.
    expect(l.placements[0]!.yaw).toBeGreaterThan(0);
    expect(l.placements[0]!.yaw).toBeLessThan(0.1);
    expect(l.placements.at(-1)!.yaw).toBeGreaterThan(Math.PI / 2 - 0.1);
    expect(l.placements.at(-1)!.yaw).toBeLessThan(Math.PI / 2);
    for (let i = 1; i < l.placements.length; i++) expect(l.placements[i]!.yaw).toBeGreaterThan(l.placements[i - 1]!.yaw);
  });

  it('follows a slope', () => {
    // 4 m along and 3 m up: 5 m of path at 36.87°.
    const l = repeatAlong([[0, 1, 0], [4, 4, 0]], { every: 1 });
    expect(l.placements).toHaveLength(5);
    for (const p of l.placements) {
      expect(p.pitch).toBeCloseTo(Math.atan2(3, 4), 12);
      expect(p.yaw + 0).toBe(0);
      expect(p.scale).toBeCloseTo(1, 12);
    }
    expect(round(l.placements[2]!.position)).toEqual([1.6, 2.2, 0]);
    // Downhill the other way.
    expect(repeatAlong([[4, 4, 0], [0, 1, 0]], { every: 1 }).placements[0]!.pitch).toBeCloseTo(-Math.atan2(3, 4), 12);
  });

  it('copies that stand apart keep their size', () => {
    // A 0.2 m leg every 2 m along 9 m: "stretch" spreads them evenly, the legs stay 0.2 m.
    const even = repeatAlong(arc(5, 1), { every: 2, length: 0.2 });
    expect(even.placements.length).toBe(4);
    expect(even.placements.every((p) => p.scale === 1 && p.cut === 1)).toBe(true);
    const cut = repeatAlong([[0, 0, 0], [4.1, 0, 0]], { every: 2, length: 0.2, remainder: 'cut' });
    expect(cut.placements.map((p) => [p.position[0], +p.cut.toFixed(6)])).toEqual([[0, 1], [2, 1], [4, 0.5]]);
  });

  it('a part of the path, and the same answer every time', () => {
    const path = arc(5, 2);
    const part = repeatAlong(path, { every: 0.5, from: 1, to: 4, remainder: 'stop' });
    expect(part.placements).toHaveLength(6);
    expect(part.placements[0]!.s).toBe(1);
    expect(part.span).toBe(3);
    expect(JSON.stringify(repeatAlong(path, { every: 0.5 }))).toBe(JSON.stringify(repeatAlong(path, { every: 0.5 })));
  });

  it('refuses what it cannot lay out', () => {
    const path: RepeatPoint[] = [[0, 0, 0], [10, 0, 0]];
    expect(() => repeatAlong(path, { every: 0 })).toThrow(/every must be a number of metres over 0/);
    expect(() => repeatAlong(path, { every: NaN })).toThrow(RangeError);
    expect(() => repeatAlong(path, {} as never)).toThrow(RangeError);
    expect(() => repeatAlong(path, { every: 1, remainder: 'squash' as never })).toThrow(/stretch, stop, cut/);
    expect(() => repeatAlong(path, { every: 1, maxStretch: 2 })).toThrow(/maxStretch/);
    expect(() => repeatAlong(path, { every: 1, from: 5, to: 2 })).toThrow(/from before to/);
    expect(() => repeatAlong(path, { every: 1, to: 11 })).toThrow(/0 to 10 m/);
    expect(() => repeatAlong([[0, 0, 0]], { every: 1 })).toThrow(/at least two/);
    expect(() => repeatAlong([[0, 0, 0], [0, 0, 0]], { every: 1 })).toThrow(/two different points/);
    expect(() => repeatAlong([[0, 0, 0], [1, NaN, 0]], { every: 1 })).toThrow(/points\[1\]/);
    expect(() => repeatAlong([[0, 0, 0], [1e6, 0, 0]], { every: 1 })).toThrow(new RegExp(`at most ${REPEAT_LIMITS.maxModules}`));
  });
});

describe('repeatModel', () => {
  it('draws thousands of copies of a parsed GLB as one instanced mesh per mesh, sharing its geometry', async () => {
    const model = await load(moduleGlb());
    const sources: Mesh[] = [];
    model.traverse((o) => {
      if ((o as Mesh).isMesh) sources.push(o as Mesh);
    });
    expect(sources).toHaveLength(4);
    const before = sources.map((m) => [...m.geometry.attributes.position!.array]);
    let disposed = 0;
    for (const m of sources) m.geometry.addEventListener('dispose', () => disposed++);

    for (const [metres, copies] of [[30, 30], [3000, 3000]] as const) {
      const r = repeatModel(model, [[0, 0, 0], [metres, 0, 0]]);
      expect(r.instances).toBe(copies);
      expect(r.drawCalls).toBe(4);
      expect(r.skipped).toBe(0);
      expect(r.object.children).toHaveLength(4);
      r.object.children.forEach((c, i) => {
        const inst = c as InstancedMesh;
        expect(inst.isInstancedMesh).toBe(true);
        expect(inst.count).toBe(copies);
        // The model's own geometry and material, not copies of them.
        expect(inst.geometry).toBe(sources[i]!.geometry);
        expect(inst.material).toBe(sources[i]!.material);
        expect(inst.name).toBe(sources[i]!.name);
      });
      const box = modelBounds(r.object)!;
      expect(round(box.min, 4)).toEqual([0, 0, -0.3]);
      expect(box.max[0]).toBeCloseTo(metres, 3);
      r.dispose();
      expect(r.object.children).toHaveLength(0);
    }
    // Nothing of the model was changed or freed.
    expect(sources.map((m) => [...m.geometry.attributes.position!.array])).toEqual(before);
    expect(disposed).toBe(0);
    expect(model.children.length).toBeGreaterThan(0);
  });

  it('puts each copy on a bend with a slope: starts on the path, ends at the next start', async () => {
    const model = await load(moduleGlb());
    const path = arc(6, 1.5);
    const r = repeatModel(model, path);
    const { placements } = r.layout;
    expect(placements.length).toBeGreaterThan(8);
    expect(r.instances).toBe(placements.length);
    // The bed's two bottom corners on the centre line, at the module's start and end, through every instance matrix.
    const bed = r.object.children.find((c) => c.name === 'Bed') as InstancedMesh;
    const m = new Matrix4();
    placements.forEach((p, i) => {
      bed.getMatrixAt(i, m);
      const start = new Vector3(0, 0, 0).applyMatrix4(m);
      const end = new Vector3(1, 0, 0).applyMatrix4(m);
      const next = placements[i + 1]?.position ?? path[path.length - 1]!;
      for (let k = 0; k < 3; k++) {
        expect(start.getComponent(k)).toBeCloseTo(p.position[k]!, 6);
        expect(end.getComponent(k)).toBeCloseTo(next[k]!, 6);
      }
      // On the circle in the plan, and climbing.
      expect(Math.hypot(start.x, start.z + 6)).toBeCloseTo(6, 3);
      // Upright: the copy's own up has no sideways lean (it turns and climbs only).
      const up = new Vector3(0, 1, 0).transformDirection(m);
      const side = new Vector3(0, 0, 1).transformDirection(m);
      expect(side.y).toBeCloseTo(0, 9);
      expect(up.y).toBeGreaterThan(0.9);
    });
    // The whole run: from the path's start to its end, 1.5 m higher, and every face still the right way out.
    const box = modelBounds(r.object)!;
    expect(box.min[1]).toBeGreaterThanOrEqual(0);
    expect(box.min[1]).toBeLessThan(0.1);
    expect(box.max[1]).toBeGreaterThan(1.5 + 0.8);
    expect(box.max[0]).toBeGreaterThan(6);
    // (The last copy leans back with the climb, so its top stops a little short of the path's end at z = −6.)
    expect(box.min[2]).toBeLessThan(-5.8);
    expect(facing(r.object)).toBeGreaterThan(0.99);
    r.dispose();
  });

  it('the remainder as boxes: stretched to the end, stopped short, or cut off at the end', async () => {
    const model = await load(moduleGlb());
    const path: RepeatPoint[] = [[2, 0, 1], [12.3, 0, 1]];
    const stretch = repeatModel(model, path);
    expect(stretch.instances).toBe(10);
    expect(modelBounds(stretch.object)!.max[0]).toBeCloseTo(12.3, 5);
    expect(modelBounds(stretch.object)!.min[0]).toBeCloseTo(2, 5);

    const stop = repeatModel(model, path, { remainder: 'stop' });
    expect(stop.instances).toBe(10);
    expect(modelBounds(stop.object)!.max[0]).toBeCloseTo(12, 5);
    expect(stop.layout.bare).toBeCloseTo(0.3, 9);

    const cut = repeatModel(model, path, { remainder: 'cut' });
    expect(cut.instances).toBe(10);
    // The eleventh copy is its own meshes: the bed and the guide reach 0.3 m in, the leg and motor (at 0.45 m and on) are cut away whole.
    const parts = cut.object.children.filter((c) => !(c as InstancedMesh).isInstancedMesh) as Mesh[];
    expect(parts.map((p) => p.name).sort()).toEqual(['Bed', 'Guide']);
    expect(cut.drawCalls).toBe(4 + 2);
    const box = modelBounds(cut.object)!;
    expect(box.max[0]).toBeCloseTo(12.3, 5);
    for (const part of parts) {
      const b = modelBounds(part)!;
      expect(b.min[0]).toBeCloseTo(12, 5);
      expect(b.max[0]).toBeCloseTo(12.3, 5);
      expect(facing(part)).toBeGreaterThan(0.99);
      expect(part.material).toBe((model.getObjectByName(part.name) as Mesh).material);
    }
    let freed = 0;
    for (const part of parts) part.geometry.addEventListener('dispose', () => freed++);
    cut.dispose();
    expect(freed).toBe(2);
    stretch.dispose();
    stop.dispose();
  });

  it('takes the model\'s start from its lowest x, or from `origin`, and its pitch from `every`', async () => {
    // A module drawn centred on its origin: from −0.5 to 0.5.
    const centred = await load(writeGlb([boxMesh('Bed', [-0.5, 0.7, -0.3], [0.5, 0.8, 0.3])]));
    const a = repeatModel(centred, [[0, 0, 0], [4, 0, 0]]);
    expect(a.instances).toBe(4);
    expect(round(modelBounds(a.object)!.min, 5)).toEqual([0, 0.7, -0.3]);
    expect(round(modelBounds(a.object)!.max, 5)).toEqual([4, 0.8, 0.3]);
    // With origin 0, the model's own origin goes on the path: it starts half a module early.
    const b = repeatModel(centred, [[0, 0, 0], [4, 0, 0]], { origin: 0, every: 1, length: 1 });
    expect(modelBounds(b.object)!.min[0]).toBeCloseTo(-0.5, 5);
    // Legs every 2 m keep their size.
    const leg = await load(writeGlb([boxMesh('Leg', [0, 0, -0.05], [0.1, 0.7, 0.05])]));
    const legs = repeatModel(leg, [[0, 0, 0], [8, 0, 0]], { every: 2 });
    expect(legs.instances).toBe(4);
    expect(round(modelBounds(legs.object)!.max, 5)).toEqual([6.1, 0.7, 0.05]);
    for (const r of [a, b, legs]) r.dispose();
    expect(() => repeatModel(new Group(), [[0, 0, 0], [4, 0, 0]])).toThrow(/no mesh with a length along x/);
    expect(() => repeatModel(centred, [[0, 0, 0], [4, 0, 0]], { origin: 2 })).toThrow(/beyond the end/);
    expect(() => repeatModel({} as never, [[0, 0, 0], [4, 0, 0]])).toThrow(TypeError);
  });

  it('a model whose root is moved and turned repeats the same', async () => {
    const model = await load(moduleGlb());
    const plain = repeatModel(model, arc(6, 1.5));
    const want = sortedCorners(corners(plain.object));
    // The host has the model somewhere in its scene: that does not move the copies.
    const holder = new Group();
    holder.position.set(40, 3, -7);
    holder.rotation.set(0.2, 1.1, -0.4);
    holder.add(model);
    const placed = repeatModel(model, arc(6, 1.5));
    expect(sortedCorners(corners(placed.object))).toEqual(want);
    plain.dispose();
    placed.dispose();
  });
});

describe('cutGeometry', () => {
  it('cuts a box square off, keeps the faces the right way out and the other attributes', () => {
    const box = new BoxGeometry(2, 1, 1).translate(1, 0, 0); // x from 0 to 2, with uv and three material groups... six.
    const before = [...box.attributes.position!.array];
    const cut = cutGeometry(box, 0.5);
    expect([...box.attributes.position!.array]).toEqual(before);
    cut.computeBoundingBox();
    expect(cut.boundingBox!.min.toArray()).toEqual([0, -0.5, -0.5]);
    expect(cut.boundingBox!.max.toArray()).toEqual([0.5, 0.5, 0.5]);
    expect(cut.index).toBeNull();
    expect(Object.keys(cut.attributes).sort()).toEqual(['normal', 'position', 'uv']);
    // The +x face is gone (the cut is open); the −x face is whole; the four sides are cut to a quarter.
    expect(cut.groups.map((g) => [g.materialIndex, g.count])).toEqual([[0, 0], [1, 6], [2, 9], [3, 9], [4, 9], [5, 9]]);
    const mesh = new Mesh(cut, new MeshStandardMaterial());
    expect(facing(mesh)).toBeGreaterThan(0.999);
    // Area of what is left: one end of 1 × 1 and four sides of 0.5 × 1.
    let area = 0;
    for (const t of triangles(mesh)) area += new Vector3().subVectors(t.corners[1]!, t.corners[0]!).cross(new Vector3().subVectors(t.corners[2]!, t.corners[0]!)).length() / 2;
    expect(area).toBeCloseTo(1 + 4 * 0.5, 9);
    // A uv on the cut edge is a quarter of the way along its side.
    const uv = cut.attributes.uv!;
    const pos = cut.attributes.position!;
    const us = new Set<number>();
    for (let i = 0; i < pos.count; i++) if (Math.abs(pos.getX(i) - 0.5) < 1e-9 && Math.abs(pos.getY(i) - 0.5) < 1e-9 && Math.abs(pos.getZ(i) - 0.5) < 1e-9) us.add(+uv.getX(i).toFixed(6)).add(+uv.getY(i).toFixed(6));
    expect([...us].some((u) => u === 0.25 || u === 0.75)).toBe(true);
    // Nothing left, and everything left.
    expect(cutGeometry(box, -1).attributes.position!.count).toBe(0);
    expect(cutGeometry(box, 5).attributes.position!.count).toBe(36);
    expect(() => cutGeometry(box, NaN)).toThrow(RangeError);
    expect(() => cutGeometry(new BufferGeometry(), 1)).toThrow(/no positions/);
  });
});

describe('mirrorModel', () => {
  it('gives the mirror image of a parsed GLB with every face still pointing outwards', async () => {
    const model = await load(moduleGlb());
    const want = sortedCorners(corners(model).map(([x, y, z]) => [x!, y!, -z! + 0]));
    const sourceBox = modelBounds(model)!;
    expect(sourceBox.max[2]).toBeGreaterThan(0.5);
    expect(sourceBox.min[2]).toBeCloseTo(-0.3, 6);
    expect(facing(model)).toBeGreaterThan(0.99);

    const mirror = mirrorModel(model);
    expect(mirror.skipped).toBe(0);
    expect(mirror.geometries).toBe(4);
    // Every corner is the model's, with z turned over.
    expect(sortedCorners(corners(mirror.object))).toEqual(want);
    const box = modelBounds(mirror.object)!;
    expect(round([box.min[0], box.min[1], box.max[0], box.max[1]])).toEqual(round([sourceBox.min[0], sourceBox.min[1], sourceBox.max[0], sourceBox.max[1]]));
    expect(box.min[2]).toBeCloseTo(-sourceBox.max[2], 6);
    expect(box.max[2]).toBeCloseTo(-sourceBox.min[2], 6);
    // Triangle orientation: the winding agrees with the normals on every triangle, as in the model.
    expect(facing(mirror.object)).toBeGreaterThan(0.99);
    // No negative scale anywhere, and the materials are the model's own, still single-sided.
    mirror.object.traverse((o) => {
      expect(o.matrixWorld.determinant(), o.name).toBeGreaterThan(0);
      const mesh = o as Mesh;
      if (!mesh.isMesh) return;
      const source = model.getObjectByName(mesh.name) as Mesh;
      expect(mesh.material).toBe(source.material);
      expect((mesh.material as MeshStandardMaterial).side).toBe(FrontSide);
      expect(mesh.geometry).not.toBe(source.geometry);
    });
  });

  it('without the winding flip the same mirror would be inside out', async () => {
    // What a bare negative scale baked into the positions gives: the check above is able to fail.
    const model = await load(moduleGlb());
    const mirror = mirrorModel(model);
    mirror.object.traverse((o) => {
      const mesh = o as Mesh;
      if (!mesh.isMesh || !mesh.geometry.index) return;
      const index = mesh.geometry.index;
      for (let i = 0; i + 2 < index.count; i += 3) {
        const t = index.getX(i + 1);
        index.setX(i + 1, index.getX(i + 2));
        index.setX(i + 2, t);
      }
    });
    expect(facing(mirror.object)).toBeLessThan(-0.99);
  });

  it('leaves the model as it was, and frees only what it made', async () => {
    const model = await load(moduleGlb());
    const meshes: Mesh[] = [];
    model.traverse((o) => {
      if ((o as Mesh).isMesh) meshes.push(o as Mesh);
    });
    const snapshot = () => JSON.stringify(meshes.map((m) => [[...m.geometry.attributes.position!.array], [...m.geometry.attributes.normal!.array], [...(m.geometry.index?.array ?? [])], m.position.toArray(), m.quaternion.toArray()]));
    const before = snapshot();
    let sourceFreed = 0;
    for (const m of meshes) m.geometry.addEventListener('dispose', () => sourceFreed++);
    const mirror = mirrorModel(model);
    expect(snapshot()).toBe(before);
    let freed = 0;
    mirror.object.traverse((o) => (o as Mesh).geometry?.addEventListener('dispose', () => freed++));
    mirror.dispose();
    expect(freed).toBe(4);
    expect(sourceFreed).toBe(0);
  });

  it('mirrors nested, turned and scaled nodes, across any axis, and shared geometry once', () => {
    const material = new MeshStandardMaterial();
    const shared = new BoxGeometry(1, 0.2, 0.4).translate(0.5, 0.1, 0.3);
    const root = new Group();
    const arm = new Group();
    arm.position.set(1, 0.5, 0.25);
    arm.rotation.set(0.3, 0.7, -0.2);
    arm.scale.set(1, 2, 0.5);
    const hand = new Mesh(shared, material);
    hand.position.set(0.2, 0.1, 0.6);
    hand.rotation.set(-0.5, 0.1, 0.9);
    const fixed = new Mesh(shared, material);
    fixed.matrixAutoUpdate = false;
    fixed.matrix.compose(new Vector3(-1, 0, 2), new Quaternion().setFromAxisAngle(new Vector3(1, 2, 3).normalize(), 1.1), new Vector3(1, 1, 1));
    // A geometry without an index: its corners come in threes.
    const loose = new Mesh(shared.toNonIndexed(), material);
    loose.position.set(0, 2, -1);
    arm.add(hand);
    root.add(arm, fixed, loose);
    for (const axis of ['x', 'y', 'z'] as const) {
      const k = { x: 0, y: 1, z: 2 }[axis];
      const want = sortedCorners(corners(root).map((c) => c.map((v, i) => (i === k ? -v + 0 : v))));
      const mirror = mirrorModel(root, { axis });
      expect(sortedCorners(corners(mirror.object)), axis).toEqual(want);
      // (Under a node scaled unevenly this measure is under 1 for the model too: the mirror must give the same.)
      expect(facing(mirror.object), axis).toBeCloseTo(facing(root), 6);
      expect(facing(mirror.object), axis).toBeGreaterThan(0.5);
      expect(mirror.geometries).toBe(2);
      mirror.object.traverse((o) => expect(o.matrixWorld.determinant()).toBeGreaterThan(0));
      mirror.dispose();
    }
    expect(() => mirrorModel(root, { axis: 'w' as never })).toThrow(/axis must be/);
    expect(() => mirrorModel(null as never)).toThrow(TypeError);
  });

  it('a mirrored model repeats as instances with its faces right', async () => {
    const model = await load(moduleGlb());
    const mirror = mirrorModel(model);
    const r = repeatModel(mirror.object, arc(6, 1.5));
    expect(r.instances).toBeGreaterThan(8);
    expect(r.object.children.every((c) => (c as InstancedMesh).isInstancedMesh)).toBe(true);
    expect(facing(r.object)).toBeGreaterThan(0.99);
    // The bend turns left, and +z is to the right of travel: the model's guide and motor are on the outside of the bend,
    // its mirror's on the inside.
    const plain = repeatModel(model, arc(6, 1.5));
    const reach = (o: Object3D) => Math.max(...corners(o).map(([x, , z]) => Math.hypot(x!, z! + 6)));
    expect(reach(plain.object)).toBeGreaterThan(6.5);
    expect(reach(r.object)).toBeLessThan(6.31);
    r.dispose();
    plain.dispose();
    mirror.dispose();
  });

  it('instanced and skinned meshes in the model, and vertex colours', () => {
    const g = new BoxGeometry(1, 1, 1).translate(0.5, 0.5, 0.75);
    g.setAttribute('color', new BufferAttribute(new Float32Array(g.attributes.position!.count * 3).fill(0.5), 3));
    const inst = new InstancedMesh(g, new MeshStandardMaterial(), 2);
    inst.setMatrixAt(0, new Matrix4().makeTranslation(0, 0, 1));
    inst.setMatrixAt(1, new Matrix4().makeRotationY(0.6).setPosition(3, 0, -2));
    const skinned = new SkinnedMesh(g, new MeshStandardMaterial());
    const root = new Group().add(inst, skinned);
    const want = sortedCorners(corners(new Group().add(inst.clone())).map(([x, y, z]) => [x!, y!, -z! + 0]));
    const mirror = mirrorModel(root);
    expect(mirror.skipped).toBe(1);
    expect(mirror.object.children).toHaveLength(1);
    const copy = mirror.object.children[0] as InstancedMesh;
    expect(sortedCorners(corners(mirror.object))).toEqual(want);
    expect(facing(mirror.object)).toBeGreaterThan(0.99);
    // Colours and uvs are shared, not copied; the model's instance matrices are untouched.
    expect(copy.geometry.attributes.color).toBe(g.attributes.color);
    expect(copy.geometry.attributes.uv).toBe(g.attributes.uv);
    expect(copy.instanceMatrix).not.toBe(inst.instanceMatrix);
    const m = new Matrix4();
    inst.getMatrixAt(0, m);
    expect(m.elements[14]).toBe(1);
  });

  it('a joint on the mirror: the axis rule the docs give', async () => {
    // A hinge on the model turns the motor about an axis by an angle. On the mirror (across z), the same motion is
    // the same angle about the axis with x and y turned over; a slide is the same distance along the axis with z turned over.
    const axis = new Vector3(0.3, 0.8, 0.5).normalize();
    const angle = 0.7;
    const slide = new Vector3(0.1, 0.2, 0.3);
    const posed = await load(moduleGlb());
    const motor = posed.getObjectByName('Motor')!;
    motor.quaternion.premultiply(new Quaternion().setFromAxisAngle(axis, angle));
    motor.position.add(slide);
    const want = sortedCorners(corners(posed).map(([x, y, z]) => [x!, y!, -z! + 0]));

    const mirror = mirrorModel(await load(moduleGlb()));
    const twin = mirror.object.getObjectByName('Motor')!;
    twin.quaternion.premultiply(new Quaternion().setFromAxisAngle(new Vector3(-axis.x, -axis.y, axis.z), angle));
    twin.position.add(new Vector3(slide.x, slide.y, -slide.z));
    expect(sortedCorners(corners(mirror.object))).toEqual(want);
  });
});

describe('the entry', () => {
  it('is in no page script, and its layout holds no three.js', () => {
    const layout = readFileSync(here('src/three/repeat-layout.ts'), 'utf8');
    expect(layout).not.toMatch(/from 'three|Math\.random|Date\.now/);
    for (const f of ['index.ts', 'view.ts', 'imported.ts', 'models.ts']) expect(readFileSync(here(`src/three/${f}`), 'utf8'), f).not.toMatch(/repeat(-layout)?\.js'/);
  });
});
