// The 3D backdrop of an IFC model: its elements merged into one mesh per kind
// and colour, shapes used more than once (a rack, a column type) kept once and
// placed many times, and a triangle budget met by turning the most detailed
// pieces into boxes and, if that is not enough, leaving out the least
// important kinds. Plain arrays, no three.js: `backdropGlb` writes a .glb and
// `backdropObject` builds three.js objects with the THREE you pass in.
import type * as ThreeNS from 'three';
import { assertKnownKeys } from '../core/keys.js';
import type { IfcKind } from './read.js';

/** A shape as web-ifc gives it: positions and normals in its own frame. @internal */
export interface SourceGeometry {
  id: number;
  positions: Float32Array;
  normals: Float32Array;
  indices: Uint32Array;
}

/** One placed use of a shape by an element. @internal */
export interface Piece {
  element: number;
  kind: IfcKind;
  geometry: SourceGeometry;
  /** Column-major 4 × 4, local to web-ifc's world (y up, metres). */
  matrix: Float64Array;
  /** RGBA from the file's styles, when it has one. */
  color?: [number, number, number, number];
}

/** One mesh of the backdrop. */
export interface IfcBackdropMesh {
  name: string;
  kind: IfcKind;
  /** RGB, 0 to 1. */
  color: [number, number, number];
  /** 1 is opaque. */
  opacity: number;
  /** Metres, y up. World positions, or the shape's own when `instances` is given. */
  positions: Float32Array;
  normals: Float32Array;
  indices: Uint32Array;
  /** Where the shape is placed: one column-major 4 × 4 matrix per copy (16 numbers each). Absent for a merged mesh. */
  instances?: Float64Array;
}

/** The building in 3D: metres, y up, the file's y as −z (as in a FlowView). */
export interface IfcBackdrop {
  meshes: IfcBackdropMesh[];
  /** Triangles drawn (each copy of a shape counted), and in the model before simplifying. */
  triangles: number;
  sourceTriangles: number;
  /** Shapes turned into boxes, and pieces left out, to meet the budget. */
  boxed: number;
  dropped: number;
  bounds: { min: [number, number, number]; max: [number, number, number] };
}

export interface IfcBackdropOptions {
  /** Most triangles to draw, each copy counted. Default 1000000. */
  maxTriangles?: number;
  /** Keep a shape used more than once as one mesh placed many times (fewer bytes, faster to draw). Default true. */
  instancing?: boolean;
  /** Kinds to draw. Default every kind but roof, so the inside can be seen from above. */
  kinds?: IfcKind[];
  /** Colours by kind only, ignoring the file's colours. Default false. */
  plainColours?: boolean;
}

const KIND_COLOURS: Record<IfcKind, [number, number, number, number]> = {
  wall: [0.84, 0.83, 0.8, 1],
  column: [0.64, 0.66, 0.69, 1],
  slab: [0.72, 0.72, 0.7, 1],
  roof: [0.56, 0.58, 0.61, 1],
  door: [0.42, 0.5, 0.6, 1],
  window: [0.62, 0.76, 0.86, 0.45],
  beam: [0.58, 0.6, 0.64, 1],
  stair: [0.66, 0.66, 0.64, 1],
  rack: [0.86, 0.47, 0.16, 1],
  other: [0.76, 0.76, 0.74, 1],
};
// Left out first when even boxes are over budget.
const DROP_ORDER: IfcKind[] = ['other', 'window', 'door', 'stair', 'beam', 'rack', 'roof', 'column', 'slab', 'wall'];
const ALL: IfcKind[] = ['wall', 'column', 'slab', 'roof', 'door', 'window', 'beam', 'stair', 'rack', 'other'];

/** Check backdrop options; `where` names the caller in errors. @internal */
export function checkBackdropOptions(o: unknown, where: string): void {
  if (o === undefined) return;
  if (!o || typeof o !== 'object' || Array.isArray(o)) throw new TypeError(`${where} must be an object`);
  assertKnownKeys(o, ['maxTriangles', 'instancing', 'kinds', 'plainColours', 'onWarning', 'onProgress'], where);
  const b = o as IfcBackdropOptions;
  if (b.maxTriangles !== undefined && !(Number.isInteger(b.maxTriangles) && b.maxTriangles >= 12)) throw new RangeError(`${where}.maxTriangles must be a whole number ≥ 12 (one box), not ${JSON.stringify(b.maxTriangles)}`);
  if (b.instancing !== undefined && typeof b.instancing !== 'boolean') throw new TypeError(`${where}.instancing must be true or false`);
  if (b.plainColours !== undefined && typeof b.plainColours !== 'boolean') throw new TypeError(`${where}.plainColours must be true or false`);
  if (b.kinds !== undefined) {
    if (!Array.isArray(b.kinds) || !b.kinds.length) throw new TypeError(`${where}.kinds must be a non-empty list of ${ALL.join(', ')}`);
    for (const k of b.kinds) if (!ALL.includes(k)) throw new RangeError(`${where}.kinds: "${k}" is not a kind; kinds are ${ALL.join(', ')}`);
  }
}

/** A unit of the budget: one shape with all its placements, or one piece of a merged mesh. */
interface Unit {
  geometry: SourceGeometry;
  pieces: Piece[];
  kind: IfcKind;
  color: [number, number, number, number];
  instanced: boolean;
  boxed: boolean;
  dropped: boolean;
  tris: number;
  /** Size of the shape's box, for leaving out the smallest first. */
  volume: number;
}

const BOX_TRIS = 12;

/** The shape's own box as 24 vertices with flat normals. */
function boxOf(g: SourceGeometry): SourceGeometry {
  const lo = [Infinity, Infinity, Infinity];
  const hi = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < g.positions.length; i++) {
    const a = i % 3;
    lo[a] = Math.min(lo[a]!, g.positions[i]!);
    hi[a] = Math.max(hi[a]!, g.positions[i]!);
  }
  const positions: number[] = [];
  const normals: number[] = [];
  const indices: number[] = [];
  // Each face: axis, sign.
  for (let axis = 0; axis < 3; axis++)
    for (const sign of [-1, 1]) {
      const u = (axis + 1) % 3;
      const v = (axis + 2) % 3;
      const base = positions.length / 3;
      for (const [su, sv] of [[0, 0], [1, 0], [1, 1], [0, 1]] as const) {
        const p = [0, 0, 0];
        p[axis] = sign < 0 ? lo[axis]! : hi[axis]!;
        p[u] = su ? hi[u]! : lo[u]!;
        p[v] = sv ? hi[v]! : lo[v]!;
        positions.push(...p);
        const n = [0, 0, 0];
        n[axis] = sign;
        normals.push(...n);
      }
      if (sign > 0) indices.push(base, base + 1, base + 2, base, base + 2, base + 3);
      else indices.push(base, base + 2, base + 1, base, base + 3, base + 2);
    }
  return { id: g.id, positions: new Float32Array(positions), normals: new Float32Array(normals), indices: new Uint32Array(indices) };
}

function volumeOf(g: SourceGeometry, m: Float64Array): number {
  const lo = [Infinity, Infinity, Infinity];
  const hi = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < g.positions.length; i++) {
    const a = i % 3;
    lo[a] = Math.min(lo[a]!, g.positions[i]!);
    hi[a] = Math.max(hi[a]!, g.positions[i]!);
  }
  const s = Math.cbrt(Math.abs(m[0]! * (m[5]! * m[10]! - m[6]! * m[9]!) - m[4]! * (m[1]! * m[10]! - m[2]! * m[9]!) + m[8]! * (m[1]! * m[6]! - m[2]! * m[5]!)));
  return (hi[0]! - lo[0]!) * (hi[1]! - lo[1]!) * (hi[2]! - lo[2]!) * s * s * s;
}

/**
 * Build the backdrop from the streamed pieces. `shift` is added to every
 * world position (the offset, in world axes). @internal
 */
export function buildBackdrop(
  pieces: Piece[],
  shift: [number, number, number],
  opts: IfcBackdropOptions & { onWarning?: (m: string) => void; onProgress?: (done: number, total: number) => void },
  nameOf: (element: number) => string,
): IfcBackdrop {
  checkBackdropOptions(opts, 'importIfc: backdropOptions');
  const maxTriangles = opts.maxTriangles ?? 1_000_000;
  const kinds = new Set(opts.kinds ?? ALL.filter((k) => k !== 'roof'));
  const instancing = opts.instancing ?? true;
  const colourOf = (p: Piece): [number, number, number, number] => (!opts.plainColours && p.color ? p.color : KIND_COLOURS[p.kind]);
  const drawn = pieces.filter((p) => kinds.has(p.kind));
  // Group uses of one shape (with one colour and kind) when instancing.
  const uses = new Map<string, Piece[]>();
  for (const p of drawn) {
    const c = colourOf(p);
    const k = `${p.geometry.id}|${p.kind}|${c.map((x) => x.toFixed(3)).join(',')}`;
    const list = uses.get(k);
    if (list) list.push(p);
    else uses.set(k, [p]);
  }
  const units: Unit[] = [];
  for (const list of uses.values()) {
    const first = list[0]!;
    const per = first.geometry.indices.length / 3;
    const unit = (ps: Piece[], instanced: boolean): Unit => ({ geometry: first.geometry, pieces: ps, kind: first.kind, color: colourOf(first), instanced, boxed: false, dropped: false, tris: per * ps.length, volume: volumeOf(first.geometry, first.matrix) });
    if (instancing && list.length > 1) units.push(unit(list, true));
    else for (const p of list) units.push(unit([p], false));
  }
  const sourceTriangles = units.reduce((t, u) => t + u.tris, 0);
  let total = sourceTriangles;
  let boxed = 0;
  let dropped = 0;
  if (total > maxTriangles) {
    // 1. The most detailed shapes become boxes (oriented with the shape).
    const byDetail = units.filter((u) => u.geometry.indices.length / 3 > BOX_TRIS).sort((a, b) => b.tris - a.tris || a.geometry.id - b.geometry.id || a.pieces[0]!.element - b.pieces[0]!.element);
    for (const u of byDetail) {
      if (total <= maxTriangles) break;
      const after = BOX_TRIS * u.pieces.length;
      total -= u.tris - after;
      u.tris = after;
      u.geometry = boxOf(u.geometry);
      u.boxed = true;
      boxed += u.pieces.length;
    }
    // 2. Still over: leave out the least important kinds, smallest first.
    if (total > maxTriangles) {
      const order = units
        .filter((u) => !u.dropped)
        .sort((a, b) => DROP_ORDER.indexOf(a.kind) - DROP_ORDER.indexOf(b.kind) || a.volume - b.volume || a.geometry.id - b.geometry.id || a.pieces[0]!.element - b.pieces[0]!.element);
      for (const u of order) {
        if (total <= maxTriangles) break;
        total -= u.tris;
        u.dropped = true;
        dropped += u.pieces.length;
      }
      // Leaving out a large group (a shape placed thousands of times) can free more than needed:
      // put back what still fits, most important first.
      for (const u of order.slice().reverse()) {
        if (!u.dropped || total + u.tris > maxTriangles) continue;
        total += u.tris;
        u.dropped = false;
        dropped -= u.pieces.length;
      }
    }
    opts.onWarning?.(`the backdrop has ${sourceTriangles} triangles, over the budget of ${maxTriangles} (maxTriangles): ${boxed} shapes drawn as boxes${dropped ? `, ${dropped} left out (least important kinds first)` : ''}`);
  }

  // Build the meshes: merged by kind and colour, and one per instanced shape.
  const meshes: IfcBackdropMesh[] = [];
  const merged = new Map<string, { kind: IfcKind; color: [number, number, number, number]; units: Unit[] }>();
  const lo: [number, number, number] = [Infinity, Infinity, Infinity];
  const hi: [number, number, number] = [-Infinity, -Infinity, -Infinity];
  const grow = (x: number, y: number, z: number) => {
    if (x < lo[0]) lo[0] = x;
    if (y < lo[1]) lo[1] = y;
    if (z < lo[2]) lo[2] = z;
    if (x > hi[0]) hi[0] = x;
    if (y > hi[1]) hi[1] = y;
    if (z > hi[2]) hi[2] = z;
  };
  let done = 0;
  for (const u of units) {
    if (u.dropped) continue;
    if (u.instanced) {
      // Bake the unit scale into the shape, so each matrix is a plain turn and move.
      const m0 = u.pieces[0]!.matrix;
      const s = Math.hypot(m0[0]!, m0[1]!, m0[2]!) || 1;
      const positions = new Float32Array(u.geometry.positions.length);
      for (let i = 0; i < positions.length; i++) positions[i] = u.geometry.positions[i]! * s;
      const instances = new Float64Array(16 * u.pieces.length);
      u.pieces.forEach((p, k) => {
        const m = p.matrix;
        const ps = Math.hypot(m[0]!, m[1]!, m[2]!) || 1;
        for (let j = 0; j < 12; j++) instances[k * 16 + j] = m[j]! / ps;
        instances[k * 16 + 12] = m[12]! + shift[0];
        instances[k * 16 + 13] = m[13]! + shift[1];
        instances[k * 16 + 14] = m[14]! + shift[2];
        instances[k * 16 + 15] = 1;
        const im = instances.subarray(k * 16, k * 16 + 16);
        for (let i = 0; i < positions.length; i += 3) {
          const x = positions[i]!;
          const y = positions[i + 1]!;
          const z = positions[i + 2]!;
          grow(im[0]! * x + im[4]! * y + im[8]! * z + im[12]!, im[1]! * x + im[5]! * y + im[9]! * z + im[13]!, im[2]! * x + im[6]! * y + im[10]! * z + im[14]!);
        }
      });
      meshes.push({
        name: `${u.kind} ${nameOf(u.pieces[0]!.element)} ×${u.pieces.length}`,
        kind: u.kind,
        color: [u.color[0], u.color[1], u.color[2]],
        opacity: u.color[3],
        positions,
        normals: u.geometry.normals.slice(),
        indices: u.geometry.indices.slice(),
        instances,
      });
    } else {
      const key = `${u.kind}|${u.color.map((x) => x.toFixed(3)).join(',')}`;
      const g = merged.get(key);
      if (g) g.units.push(u);
      else merged.set(key, { kind: u.kind, color: u.color, units: [u] });
    }
    opts.onProgress?.(++done, units.length);
  }
  for (const g of merged.values()) {
    let nv = 0;
    let ni = 0;
    for (const u of g.units) {
      nv += u.geometry.positions.length;
      ni += u.geometry.indices.length;
    }
    const positions = new Float32Array(nv);
    const normals = new Float32Array(nv);
    const indices = new Uint32Array(ni);
    let vo = 0;
    let io = 0;
    for (const u of g.units) {
      const m = u.pieces[0]!.matrix;
      const s = Math.hypot(m[0]!, m[1]!, m[2]!) || 1;
      const det = m[0]! * (m[5]! * m[10]! - m[6]! * m[9]!) - m[4]! * (m[1]! * m[10]! - m[2]! * m[9]!) + m[8]! * (m[1]! * m[6]! - m[2]! * m[5]!);
      const base = vo / 3;
      const p = u.geometry.positions;
      const n = u.geometry.normals;
      for (let i = 0; i < p.length; i += 3) {
        const x = p[i]!;
        const y = p[i + 1]!;
        const z = p[i + 2]!;
        const wx = m[0]! * x + m[4]! * y + m[8]! * z + m[12]! + shift[0];
        const wy = m[1]! * x + m[5]! * y + m[9]! * z + m[13]! + shift[1];
        const wz = m[2]! * x + m[6]! * y + m[10]! * z + m[14]! + shift[2];
        positions[vo + i] = wx;
        positions[vo + i + 1] = wy;
        positions[vo + i + 2] = wz;
        grow(wx, wy, wz);
        const nx = (m[0]! * n[i]! + m[4]! * n[i + 1]! + m[8]! * n[i + 2]!) / s;
        const ny = (m[1]! * n[i]! + m[5]! * n[i + 1]! + m[9]! * n[i + 2]!) / s;
        const nz = (m[2]! * n[i]! + m[6]! * n[i + 1]! + m[10]! * n[i + 2]!) / s;
        const nl = Math.hypot(nx, ny, nz) || 1;
        normals[vo + i] = nx / nl;
        normals[vo + i + 1] = ny / nl;
        normals[vo + i + 2] = nz / nl;
      }
      const ix = u.geometry.indices;
      // A mirrored placement turns the triangles inside out: swap two corners back.
      for (let i = 0; i < ix.length; i += 3) {
        indices[io + i] = ix[i]! + base;
        indices[io + i + 1] = (det < 0 ? ix[i + 2]! : ix[i + 1]!) + base;
        indices[io + i + 2] = (det < 0 ? ix[i + 1]! : ix[i + 2]!) + base;
      }
      vo += p.length;
      io += ix.length;
    }
    meshes.push({ name: g.kind, kind: g.kind, color: [g.color[0], g.color[1], g.color[2]], opacity: g.color[3], positions, normals, indices });
  }
  // A fixed order: merged meshes by kind, then shapes placed many times.
  meshes.sort((a, b) => +!!a.instances - +!!b.instances || ALL.indexOf(a.kind) - ALL.indexOf(b.kind) || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  const empty = !Number.isFinite(lo[0]);
  return { meshes, triangles: total, sourceTriangles, boxed, dropped, bounds: empty ? { min: [0, 0, 0], max: [0, 0, 0] } : { min: lo, max: hi } };
}

/**
 * The backdrop as a glTF binary (.glb): one node per merged mesh, and one
 * node per copy of a shape placed many times, all sharing that shape's mesh.
 * Metres, y up.
 */
export function backdropGlb(backdrop: IfcBackdrop): Uint8Array {
  if (!backdrop || !Array.isArray(backdrop.meshes)) throw new TypeError('backdropGlb: give the backdrop from importIfc (an object with meshes)');
  const chunks: Uint8Array[] = [];
  let offset = 0;
  const bufferViews: Record<string, unknown>[] = [];
  const accessors: Record<string, unknown>[] = [];
  const add = (data: Float32Array | Uint32Array, target: number) => {
    const bytes = new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
    bufferViews.push({ buffer: 0, byteOffset: offset, byteLength: bytes.byteLength, target });
    chunks.push(bytes);
    offset += bytes.byteLength; // Float32 and Uint32 data keep 4-byte alignment.
    return bufferViews.length - 1;
  };
  const meshes: unknown[] = [];
  const materials: unknown[] = [];
  const nodes: Record<string, unknown>[] = [];
  backdrop.meshes.forEach((m, i) => {
    const min = [Infinity, Infinity, Infinity];
    const max = [-Infinity, -Infinity, -Infinity];
    for (let k = 0; k < m.positions.length; k++) {
      min[k % 3] = Math.min(min[k % 3]!, m.positions[k]!);
      max[k % 3] = Math.max(max[k % 3]!, m.positions[k]!);
    }
    const count = m.positions.length / 3;
    accessors.push({ bufferView: add(m.positions, 34962), componentType: 5126, count, type: 'VEC3', min, max });
    const pos = accessors.length - 1;
    accessors.push({ bufferView: add(m.normals, 34962), componentType: 5126, count, type: 'VEC3' });
    const nor = accessors.length - 1;
    accessors.push({ bufferView: add(m.indices, 34963), componentType: 5125, count: m.indices.length, type: 'SCALAR' });
    const ind = accessors.length - 1;
    const transparent = m.opacity < 1;
    materials.push({ name: m.kind, pbrMetallicRoughness: { baseColorFactor: [...m.color, m.opacity], roughnessFactor: 0.85, metallicFactor: 0 }, ...(transparent ? { alphaMode: 'BLEND' } : {}), doubleSided: true });
    meshes.push({ name: m.name, primitives: [{ attributes: { POSITION: pos, NORMAL: nor }, indices: ind, material: i }] });
    if (m.instances) {
      for (let k = 0; k < m.instances.length / 16; k++) nodes.push({ name: `${m.name} ${k + 1}`, mesh: i, matrix: Array.from(m.instances.subarray(k * 16, k * 16 + 16)) });
    } else nodes.push({ name: m.name, mesh: i });
  });
  const json = {
    asset: { version: '2.0', generator: 'openflow3d importIfc' },
    scene: 0,
    scenes: [{ name: 'building', nodes: nodes.map((_, i) => i) }],
    nodes,
    meshes,
    materials,
    accessors,
    bufferViews,
    buffers: [{ byteLength: offset }],
  };
  const jsonBytes = new TextEncoder().encode(JSON.stringify(json));
  const jsonLen = Math.ceil(jsonBytes.byteLength / 4) * 4;
  const total = 12 + 8 + jsonLen + 8 + offset;
  const out = new Uint8Array(total);
  const dv = new DataView(out.buffer);
  dv.setUint32(0, 0x46546c67, true);
  dv.setUint32(4, 2, true);
  dv.setUint32(8, total, true);
  dv.setUint32(12, jsonLen, true);
  dv.setUint32(16, 0x4e4f534a, true);
  out.set(jsonBytes, 20);
  out.fill(0x20, 20 + jsonBytes.byteLength, 20 + jsonLen);
  let p = 20 + jsonLen;
  dv.setUint32(p, offset, true);
  dv.setUint32(p + 4, 0x004e4942, true);
  p += 8;
  for (const c of chunks) {
    out.set(c, p);
    p += c.byteLength;
  }
  return out;
}

/** The three.js classes `backdropObject` uses: pass `THREE` itself. */
export type BackdropThree = Pick<typeof ThreeNS, 'Group' | 'Mesh' | 'InstancedMesh' | 'BufferGeometry' | 'BufferAttribute' | 'MeshStandardMaterial' | 'Matrix4' | 'DoubleSide'>;

/**
 * The backdrop as three.js objects, to add to a FlowView's scene
 * (`view.scene.add(group)`). Shapes placed many times become InstancedMesh.
 * three.js is passed in, so openflow3d/ifc does not load it itself.
 */
export function backdropObject(backdrop: IfcBackdrop, THREE: BackdropThree): ThreeNS.Group {
  if (!backdrop || !Array.isArray(backdrop.meshes)) throw new TypeError('backdropObject: give the backdrop from importIfc (an object with meshes)');
  if (!THREE || typeof THREE.Group !== 'function' || typeof THREE.InstancedMesh !== 'function') throw new TypeError("backdropObject: pass three.js as the second argument (import * as THREE from 'three')");
  const group = new THREE.Group();
  group.name = 'ifc-backdrop';
  for (const m of backdrop.meshes) {
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.BufferAttribute(m.positions, 3));
    geometry.setAttribute('normal', new THREE.BufferAttribute(m.normals, 3));
    geometry.setIndex(new THREE.BufferAttribute(m.indices, 1));
    const material = new THREE.MeshStandardMaterial({ roughness: 0.85, metalness: 0, transparent: m.opacity < 1, opacity: m.opacity, side: THREE.DoubleSide });
    material.color.setRGB(m.color[0], m.color[1], m.color[2]);
    let mesh: ThreeNS.Mesh;
    if (m.instances) {
      const n = m.instances.length / 16;
      const im = new THREE.InstancedMesh(geometry, material, n);
      const mat = new THREE.Matrix4();
      for (let k = 0; k < n; k++) im.setMatrixAt(k, mat.fromArray(Array.from(m.instances.subarray(k * 16, k * 16 + 16))));
      im.instanceMatrix.needsUpdate = true;
      im.computeBoundingSphere();
      mesh = im;
    } else mesh = new THREE.Mesh(geometry, material);
    mesh.name = m.name;
    mesh.userData.kind = m.kind;
    mesh.receiveShadow = true;
    group.add(mesh);
  }
  return group;
}
