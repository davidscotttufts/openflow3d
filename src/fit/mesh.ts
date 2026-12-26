/** Meshes for the fit tools: checked triangles, joined, placed, and read from a GLB. */
import { glbProblem } from '../assets/glb-check.js';
import type { GlbMesh } from '../assets/glb.js';
import { FIT_LIMITS, type FitBounds, type FitMesh, type FitVec3 } from './spec.js';

/**
 * Triangles as a `FitMesh`, checked: every coordinate finite, every index a
 * vertex. Without `indices`, each three vertices are a triangle.
 */
export function fitMesh(positions: ArrayLike<number>, indices?: ArrayLike<number>): FitMesh {
  if (!positions || typeof positions.length !== 'number' || positions.length % 3) throw new TypeError('fitMesh: positions must hold x, y, z per vertex');
  const vertices = positions.length / 3;
  const count = indices ? indices.length : vertices;
  if (indices && typeof indices.length !== 'number') throw new TypeError('fitMesh: indices must be a list of vertex numbers');
  if (count % 3) throw new TypeError(`fitMesh: ${indices ? 'indices' : 'vertices'} must come in threes (one triangle each), got ${count}`);
  if (count / 3 > FIT_LIMITS.maxTriangles) throw new RangeError(`fitMesh: ${count / 3} triangles; at most ${FIT_LIMITS.maxTriangles}`);
  const p = positions instanceof Float32Array ? positions : Float32Array.from(positions as ArrayLike<number>);
  for (let i = 0; i < p.length; i++) if (!Number.isFinite(p[i]!)) throw new RangeError(`fitMesh: positions[${i}] is not a finite number`);
  let idx: Uint32Array;
  if (indices) {
    idx = indices instanceof Uint32Array ? indices : Uint32Array.from(indices as ArrayLike<number>);
    for (let i = 0; i < idx.length; i++) {
      const v = indices[i]!;
      if (!Number.isInteger(v) || v < 0 || v >= vertices) throw new RangeError(`fitMesh: indices[${i}] must be a vertex number from 0 to ${vertices - 1}`);
    }
  } else {
    idx = new Uint32Array(count);
    for (let i = 0; i < count; i++) idx[i] = i;
  }
  return { positions: p, indices: idx };
}

/** Several meshes as one. */
export function joinMeshes(meshes: readonly FitMesh[]): FitMesh {
  if (!Array.isArray(meshes)) throw new TypeError('joinMeshes: meshes must be a list');
  let np = 0;
  let ni = 0;
  for (const m of meshes) {
    np += m.positions.length;
    ni += m.indices.length;
  }
  if (ni / 3 > FIT_LIMITS.maxTriangles) throw new RangeError(`joinMeshes: ${ni / 3} triangles; at most ${FIT_LIMITS.maxTriangles}`);
  const positions = new Float32Array(np);
  const indices = new Uint32Array(ni);
  let po = 0;
  let io = 0;
  for (const m of meshes) {
    positions.set(m.positions, po);
    const base = po / 3;
    for (let i = 0; i < m.indices.length; i++) indices[io + i] = m.indices[i]! + base;
    po += m.positions.length;
    io += m.indices.length;
  }
  return { positions, indices };
}

/** The box around a mesh's used vertices; null for a mesh without triangles. */
export function meshBounds(mesh: FitMesh): FitBounds | null {
  const { positions: p, indices } = mesh;
  if (!indices.length) return null;
  const min: FitVec3 = [Infinity, Infinity, Infinity];
  const max: FitVec3 = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < indices.length; i++) {
    const o = indices[i]! * 3;
    for (let k = 0; k < 3; k++) {
      const v = p[o + k]!;
      if (v < min[k]!) min[k] = v;
      if (v > max[k]!) max[k] = v;
    }
  }
  return { min, max };
}

/**
 * Where a model stands in the layout: the same fields, in the same order, as a
 * model entry in models.json (`up` and `rotation` first, then `scale`, then
 * `rotateY`, then `offset`), so a mesh placed here lies where the 3D view
 * draws the model.
 */
export interface FitPlacement {
  /** Metres per model unit, or one factor per axis. Default 1. */
  scale?: number | FitVec3;
  /** Turn about the vertical axis, degrees. */
  rotateY?: number;
  /** The model's up axis. Default "y". */
  up?: 'y' | 'z';
  /** Extra turn in degrees about x, y, z. */
  rotation?: FitVec3;
  /** Where the model's origin goes, metres. */
  offset?: FitVec3;
}

type M4 = number[]; // column-major, like glTF

const IDENT: M4 = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];

function mul(a: M4, b: M4): M4 {
  const o = new Array<number>(16);
  for (let c = 0; c < 4; c++) for (let r = 0; r < 4; r++) o[c * 4 + r] = a[r]! * b[c * 4]! + a[4 + r]! * b[c * 4 + 1]! + a[8 + r]! * b[c * 4 + 2]! + a[12 + r]! * b[c * 4 + 3]!;
  return o;
}

function fromQuat(x: number, y: number, z: number, w: number): M4 {
  const n = Math.hypot(x, y, z, w) || 1;
  x /= n;
  y /= n;
  z /= n;
  w /= n;
  return [1 - 2 * (y * y + z * z), 2 * (x * y + z * w), 2 * (x * z - y * w), 0, 2 * (x * y - z * w), 1 - 2 * (x * x + z * z), 2 * (y * z + x * w), 0, 2 * (x * z + y * w), 2 * (y * z - x * w), 1 - 2 * (x * x + y * y), 0, 0, 0, 0, 1];
}

const rotX = (a: number): M4 => [1, 0, 0, 0, 0, Math.cos(a), Math.sin(a), 0, 0, -Math.sin(a), Math.cos(a), 0, 0, 0, 0, 1];
const rotY = (a: number): M4 => [Math.cos(a), 0, -Math.sin(a), 0, 0, 1, 0, 0, Math.sin(a), 0, Math.cos(a), 0, 0, 0, 0, 1];
const rotZ = (a: number): M4 => [Math.cos(a), Math.sin(a), 0, 0, -Math.sin(a), Math.cos(a), 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
const scaleM = (x: number, y: number, z: number): M4 => [x, 0, 0, 0, 0, y, 0, 0, 0, 0, z, 0, 0, 0, 0, 1];
const moveM = (x: number, y: number, z: number): M4 => [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, x, y, z, 1];

function trs(t?: readonly number[], r?: readonly number[], s?: readonly number[]): M4 {
  let m = IDENT;
  if (t) m = mul(m, moveM(t[0]!, t[1]!, t[2]!));
  if (r) m = mul(m, fromQuat(r[0]!, r[1]!, r[2]!, r[3]!));
  if (s) m = mul(m, scaleM(s[0]!, s[1]!, s[2]!));
  return m;
}

const vec3ok = (v: unknown): v is FitVec3 => Array.isArray(v) && v.length === 3 && v.every((x) => typeof x === 'number' && Number.isFinite(x));

function placementMatrix(p: FitPlacement, where: string): M4 {
  if (!p || typeof p !== 'object' || Array.isArray(p)) throw new TypeError(`${where}: placement must be an object { scale, rotateY, up, rotation, offset }`);
  for (const k of Object.keys(p)) if (!['scale', 'rotateY', 'up', 'rotation', 'offset'].includes(k)) throw new TypeError(`${where}: placement has an unknown field (known: scale, rotateY, up, rotation, offset)`);
  const s = p.scale ?? 1;
  if (!(typeof s === 'number' ? Number.isFinite(s) && s !== 0 : vec3ok(s) && s.every((x) => x !== 0))) throw new RangeError(`${where}: placement.scale must be a number or [x, y, z], finite and not 0`);
  if (p.rotateY !== undefined && !Number.isFinite(p.rotateY)) throw new RangeError(`${where}: placement.rotateY must be a finite number of degrees`);
  if (p.up !== undefined && p.up !== 'y' && p.up !== 'z') throw new RangeError(`${where}: placement.up must be "y" or "z"`);
  if (p.rotation !== undefined && !vec3ok(p.rotation)) throw new RangeError(`${where}: placement.rotation must be [x, y, z] in degrees`);
  if (p.offset !== undefined && !vec3ok(p.offset)) throw new RangeError(`${where}: placement.offset must be [x, y, z] in metres`);
  const deg = Math.PI / 180;
  // Innermost first: the up axis, the extra turn (x, then y, then z), scale, the turn about the vertical, the offset.
  let m = p.up === 'z' ? rotX(-Math.PI / 2) : IDENT;
  const r = p.rotation;
  if (r) m = mul(mul(mul(rotZ(r[2] * deg), rotY(r[1] * deg)), rotX(r[0] * deg)), m);
  m = mul(typeof s === 'number' ? scaleM(s, s, s) : scaleM(s[0], s[1], s[2]), m);
  if (p.rotateY) m = mul(rotY(p.rotateY * deg), m);
  const o = p.offset;
  if (o) m = mul(moveM(o[0], o[1], o[2]), m);
  return m;
}

function transformInto(out: Float32Array, at: number, src: ArrayLike<number>, m: M4): void {
  for (let i = 0; i < src.length; i += 3) {
    const x = src[i]!;
    const y = src[i + 1]!;
    const z = src[i + 2]!;
    out[at + i] = m[0]! * x + m[4]! * y + m[8]! * z + m[12]!;
    out[at + i + 1] = m[1]! * x + m[5]! * y + m[9]! * z + m[13]!;
    out[at + i + 2] = m[2]! * x + m[6]! * y + m[10]! * z + m[14]!;
  }
}

/** A mesh moved to where a placement puts it. The mesh given is not changed. */
export function placeMesh(mesh: FitMesh, placement: FitPlacement): FitMesh {
  const m = placementMatrix(placement, 'placeMesh');
  const positions = new Float32Array(mesh.positions.length);
  transformInto(positions, 0, mesh.positions, m);
  return { positions, indices: mesh.indices };
}

/** The meshes `writeGlb` takes (from `boxMesh`, for example) as one `FitMesh`, each at its translation, rotation and scale. */
export function meshFromParts(parts: readonly GlbMesh[], placement?: FitPlacement): FitMesh {
  if (!Array.isArray(parts)) throw new TypeError('meshFromParts: parts must be a list of meshes (boxMesh makes one)');
  const root = placement ? placementMatrix(placement, 'meshFromParts') : IDENT;
  const made: FitMesh[] = [];
  parts.forEach((part, i) => {
    if (!part || !(part.positions instanceof Float32Array)) throw new TypeError(`meshFromParts: parts[${i}] must be a mesh with positions`);
    const positions = new Float32Array(part.positions.length);
    transformInto(positions, 0, part.positions, mul(root, trs(part.translation, part.rotation, part.scale)));
    made.push(fitMesh(positions, part.indices));
  });
  return joinMeshes(made);
}

/** A stretch of a mesh's triangles that came from one named node of a GLB. */
export interface FitPart {
  /** The node's name ("" when it has none). */
  name: string;
  /** Its first triangle in the mesh. */
  first: number;
  /** How many triangles. */
  count: number;
}

/** What `meshFromGlb` read. */
export interface GlbTriangles {
  mesh: FitMesh;
  parts: FitPart[];
  /** What was left out and why, in words (lines and points, for example). Empty when everything was read. */
  skipped: string[];
}

interface Accessor {
  bufferView?: number;
  byteOffset?: number;
  componentType: number;
  normalized?: boolean;
  count: number;
  type: string;
  sparse?: unknown;
}
interface Gltf {
  scene?: number;
  scenes?: { nodes?: number[] }[];
  nodes?: { name?: string; mesh?: number; children?: number[]; matrix?: number[]; translation?: number[]; rotation?: number[]; scale?: number[] }[];
  meshes?: { name?: string; primitives?: { attributes?: Record<string, number>; indices?: number; mode?: number; extensions?: Record<string, unknown> }[] }[];
  accessors?: Accessor[];
  bufferViews?: { buffer?: number; byteOffset?: number; byteLength: number; byteStride?: number; extensions?: Record<string, unknown> }[];
  buffers?: { uri?: string; byteLength: number }[];
}

const COMPONENT: Record<number, [size: number, read: (v: DataView, o: number) => number, max: number]> = {
  5120: [1, (v, o) => v.getInt8(o), 127],
  5121: [1, (v, o) => v.getUint8(o), 255],
  5122: [2, (v, o) => v.getInt16(o, true), 32767],
  5123: [2, (v, o) => v.getUint16(o, true), 65535],
  5125: [4, (v, o) => v.getUint32(o, true), 4294967295],
  5126: [4, (v, o) => v.getFloat32(o, true), 1],
};

/**
 * The triangles of a GLB file, each node's mesh at its place in the file's
 * scene, as one mesh in metres with +Y up (after `placement`, which takes the
 * same fields as a models.json entry).
 *
 * Reads plain glTF 2.0 binary: triangle lists, strips and fans with float or
 * quantized positions. It does not decompress: a file with Draco or meshopt
 * data throws and says so (decompress it first, see docs/assets.md). Skins and
 * animations are ignored: the model is read as it stands in the file.
 */
export function meshFromGlb(data: Uint8Array, placement?: FitPlacement): GlbTriangles {
  if (!(data instanceof Uint8Array)) throw new TypeError('meshFromGlb: data must be the bytes of a .glb file (a Uint8Array)');
  if (data.byteLength < 12 || data[0] !== 0x67 || data[1] !== 0x6c || data[2] !== 0x54 || data[3] !== 0x46) throw new Error('meshFromGlb: not a GLB file (a .gltf with separate files must be packed into a .glb first)');
  const problem = glbProblem(data);
  if (problem) throw new Error(`meshFromGlb: ${problem}`);
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  let json: Gltf | null = null;
  let bin: Uint8Array | null = null;
  for (let o = 12; o + 8 <= data.byteLength; ) {
    const len = view.getUint32(o, true);
    const type = view.getUint32(o + 4, true);
    const body = data.subarray(o + 8, o + 8 + len);
    if (type === 0x4e4f534a) json = JSON.parse(new TextDecoder().decode(body)) as Gltf;
    else if (type === 0x004e4942 && !bin) bin = body;
    o += 8 + len + ((4 - (len % 4)) % 4);
  }
  if (!json) throw new Error('meshFromGlb: the file has no JSON part');
  const g = json;
  const root = placement ? placementMatrix(placement, 'meshFromGlb') : IDENT;
  const skipped = new Map<string, number>();
  const skip = (why: string) => skipped.set(why, (skipped.get(why) ?? 0) + 1);

  const readAccessor = (index: number, what: string): { get: (i: number, k: number) => number; count: number; width: number } => {
    const a = g.accessors?.[index];
    if (!a) throw new Error(`meshFromGlb: ${what} names accessor ${index}, which the file does not have`);
    if (a.sparse) throw new Error(`meshFromGlb: ${what} is a sparse accessor, which this reader does not read`);
    const bv = a.bufferView === undefined ? undefined : g.bufferViews?.[a.bufferView];
    if (!bv) throw new Error(`meshFromGlb: ${what} has no buffer view`);
    if (bv.extensions && 'EXT_meshopt_compression' in bv.extensions) throw new Error('meshFromGlb: the file is meshopt-compressed; decompress it first (gltf-transform copy, see docs/assets.md)');
    if ((bv.buffer ?? 0) !== 0 || g.buffers?.[0]?.uri !== undefined || !bin) throw new Error(`meshFromGlb: ${what} is not in the file's own binary part`);
    const c = COMPONENT[a.componentType];
    if (!c) throw new Error(`meshFromGlb: ${what} has component type ${Number(a.componentType)}, which glTF does not define`);
    const width = a.type === 'SCALAR' ? 1 : a.type === 'VEC3' ? 3 : 0;
    if (!width) throw new Error(`meshFromGlb: ${what} must be SCALAR or VEC3`);
    const [size, read, max] = c;
    const stride = bv.byteStride || size * width;
    const start = (bv.byteOffset ?? 0) + (a.byteOffset ?? 0);
    if (!Number.isInteger(a.count) || a.count < 0 || start + (a.count ? (a.count - 1) * stride + size * width : 0) > bin.byteLength) throw new Error(`meshFromGlb: ${what} reaches past the end of the file`);
    const dv = new DataView(bin.buffer, bin.byteOffset, bin.byteLength);
    const norm = a.normalized && a.componentType !== 5126;
    return {
      count: a.count,
      width,
      get: (i, k) => {
        const v = read(dv, start + i * stride + k * size);
        return norm ? Math.max(v / max, -1) : v;
      },
    };
  };

  const meshes: FitMesh[] = [];
  const parts: FitPart[] = [];
  let triangles = 0;
  const seen = new Set<number>();
  const walk = (ni: number, parent: M4, depth: number): void => {
    const n = g.nodes?.[ni];
    if (!n) throw new Error(`meshFromGlb: the scene names node ${ni}, which the file does not have`);
    if (depth > 256 || seen.has(ni)) throw new Error('meshFromGlb: the nodes form a loop or are nested more than 256 deep');
    seen.add(ni);
    const m = mul(parent, n.matrix && n.matrix.length === 16 ? n.matrix : trs(n.translation, n.rotation, n.scale));
    const mesh = n.mesh === undefined ? undefined : g.meshes?.[n.mesh];
    if (mesh) {
      const first = triangles;
      (mesh.primitives ?? []).forEach((prim, pi) => {
        const what = `mesh ${n.mesh} primitive ${pi}`;
        if (prim.extensions && 'KHR_draco_mesh_compression' in prim.extensions) throw new Error('meshFromGlb: the file is Draco-compressed; decompress it first (gltf-transform copy, see docs/assets.md)');
        const mode = prim.mode ?? 4;
        if (mode < 4 || mode > 6) return skip(mode === 0 ? 'points' : 'lines');
        const pa = prim.attributes?.POSITION;
        if (pa === undefined) return skip('primitives without positions');
        const pos = readAccessor(pa, `${what} POSITION`);
        if (pos.width !== 3) throw new Error(`meshFromGlb: ${what} POSITION must be VEC3`);
        const local = new Float32Array(pos.count * 3);
        for (let i = 0; i < pos.count; i++) for (let k = 0; k < 3; k++) local[i * 3 + k] = pos.get(i, k);
        const positions = new Float32Array(local.length);
        transformInto(positions, 0, local, m);
        let order: number[] | Uint32Array;
        if (prim.indices === undefined) {
          order = new Uint32Array(pos.count);
          for (let i = 0; i < pos.count; i++) order[i] = i;
        } else {
          const ia = readAccessor(prim.indices, `${what} indices`);
          order = new Uint32Array(ia.count);
          for (let i = 0; i < ia.count; i++) order[i] = ia.get(i, 0);
        }
        let tri: Uint32Array;
        if (mode === 4) tri = order.length % 3 ? order.slice(0, order.length - (order.length % 3)) as Uint32Array : (order as Uint32Array);
        else {
          const count = Math.max(0, order.length - 2);
          tri = new Uint32Array(count * 3);
          for (let i = 0; i < count; i++) {
            if (mode === 5) tri.set(i % 2 ? [order[i + 1]!, order[i]!, order[i + 2]!] : [order[i]!, order[i + 1]!, order[i + 2]!], i * 3);
            else tri.set([order[0]!, order[i + 1]!, order[i + 2]!], i * 3);
          }
        }
        triangles += tri.length / 3;
        if (triangles > FIT_LIMITS.maxTriangles) throw new RangeError(`meshFromGlb: more than ${FIT_LIMITS.maxTriangles} triangles`);
        meshes.push(fitMesh(positions, tri));
      });
      if (triangles > first) parts.push({ name: typeof n.name === 'string' ? n.name.slice(0, FIT_LIMITS.maxId) : '', first, count: triangles - first });
    }
    for (const c of n.children ?? []) walk(c, m, depth + 1);
    seen.delete(ni);
  };
  const scene = g.scenes?.[g.scene ?? 0];
  const roots = scene?.nodes ?? (g.nodes ?? []).map((_, i) => i).filter((i) => !(g.nodes ?? []).some((n) => n.children?.includes(i)));
  for (const r of roots) walk(r, root, 0);
  return { mesh: joinMeshes(meshes), parts, skipped: [...skipped].map(([why, n]) => `${n} × ${why}`) };
}
