// The triangles of a GLB file, node by node at their places in its scene. An
// internal part of `openflow3d/fit` (`meshFromGlb`), kept beside inspect.ts
// because it reads the same files and shares its checks.
import { type GltfAccessors, accessorProblem } from './accessor-check.js';
import { glbProblem } from './glb-check.js';

export type M4 = number[]; // column-major, like glTF

export const IDENT: M4 = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];

export function mul(a: M4, b: M4): M4 {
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

export const rotX = (a: number): M4 => [1, 0, 0, 0, 0, Math.cos(a), Math.sin(a), 0, 0, -Math.sin(a), Math.cos(a), 0, 0, 0, 0, 1];
export const rotY = (a: number): M4 => [Math.cos(a), 0, -Math.sin(a), 0, 0, 1, 0, 0, Math.sin(a), 0, Math.cos(a), 0, 0, 0, 0, 1];
export const rotZ = (a: number): M4 => [Math.cos(a), Math.sin(a), 0, 0, -Math.sin(a), Math.cos(a), 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
export const scaleM = (x: number, y: number, z: number): M4 => [x, 0, 0, 0, 0, y, 0, 0, 0, 0, z, 0, 0, 0, 0, 1];
export const moveM = (x: number, y: number, z: number): M4 => [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, x, y, z, 1];

export function trs(t?: readonly number[], r?: readonly number[], s?: readonly number[]): M4 {
  let m = IDENT;
  if (t) m = mul(m, moveM(t[0]!, t[1]!, t[2]!));
  if (r) m = mul(m, fromQuat(r[0]!, r[1]!, r[2]!, r[3]!));
  if (s) m = mul(m, scaleM(s[0]!, s[1]!, s[2]!));
  return m;
}

/** Whether a matrix mirrors: a mirrored triangle runs the other way round, so its front would be its back. */
export function mirrors(m: M4): boolean {
  return m[0]! * (m[5]! * m[10]! - m[6]! * m[9]!) - m[4]! * (m[1]! * m[10]! - m[2]! * m[9]!) + m[8]! * (m[1]! * m[6]! - m[2]! * m[5]!) < 0;
}

export function transformInto(out: Float32Array, at: number, src: ArrayLike<number>, m: M4): void {
  for (let i = 0; i < src.length; i += 3) {
    const x = src[i]!;
    const y = src[i + 1]!;
    const z = src[i + 2]!;
    out[at + i] = m[0]! * x + m[4]! * y + m[8]! * z + m[12]!;
    out[at + i + 1] = m[1]! * x + m[5]! * y + m[9]! * z + m[13]!;
    out[at + i + 2] = m[2]! * x + m[6]! * y + m[10]! * z + m[14]!;
  }
}

/** What the reader found. */
export interface GlbTriangleRead {
  positions: Float32Array;
  indices: Uint32Array;
  /** 1 per triangle whose material shows both faces; undefined when none does. */
  twoSided: Uint8Array | undefined;
  /** One stretch of triangles per node with a mesh, in the order of the scene. */
  parts: { name: string; first: number; count: number }[];
  /** What was left out, in words. */
  skipped: string[];
}

interface Primitive {
  attributes?: Record<string, number>;
  indices?: number;
  mode?: number;
  material?: number;
  extensions?: Record<string, unknown>;
}
interface Node {
  name?: string;
  mesh?: number;
  children?: number[];
  matrix?: number[];
  translation?: number[];
  rotation?: number[];
  scale?: number[];
  extensions?: { EXT_mesh_gpu_instancing?: { attributes?: Record<string, number> } };
}
interface Gltf extends GltfAccessors {
  extensionsUsed?: string[];
  extensionsRequired?: string[];
  scene?: number;
  scenes?: { nodes?: number[] }[];
  nodes?: Node[];
  meshes?: { primitives?: Primitive[] }[];
  materials?: { doubleSided?: boolean }[];
  accessors?: { count: number; bufferView?: number; byteOffset?: number; componentType?: number; type?: string; normalized?: boolean; sparse?: unknown }[];
  bufferViews?: { buffer?: number; byteOffset?: number; byteLength: number; byteStride?: number; extensions?: Record<string, unknown> }[];
}

const COMPONENT: Record<number, [size: number, read: (v: DataView, o: number) => number, max: number]> = {
  5120: [1, (v, o) => v.getInt8(o), 127],
  5121: [1, (v, o) => v.getUint8(o), 255],
  5122: [2, (v, o) => v.getInt16(o, true), 32767],
  5123: [2, (v, o) => v.getUint16(o, true), 65535],
  5125: [4, (v, o) => v.getUint32(o, true), 4294967295],
  5126: [4, (v, o) => v.getFloat32(o, true), 1],
};
const WIDTH: Record<string, number> = { SCALAR: 1, VEC3: 3, VEC4: 4 };

/** Copies of meshes (EXT_mesh_gpu_instancing) in one file. A copy takes 3 bytes of a file, so the file's size says little about them. */
const MAX_COPIES = 250_000;
/**
 * The vertices and triangles one file may make, in bytes (12 a vertex, 13 a triangle with its two-sidedness): 192 MiB
 * (about 8 million triangles with their vertices), or 8 times the file's own size for a bigger file. The arrays are
 * made once, at their full size, so the output of a small file that names one mesh many times stays under 192 MiB
 * (its peak memory, with the shapes it is built from, about 1.7 times that), and a
 * large site model, whose vertices are in the file, still reads: the largest of 125 real models made 4.5 times its
 * file's size (docs/fit.md).
 */
const MAX_OUTPUT_BYTES = 192 * 2 ** 20;
const MAX_OUTPUT_PER_FILE_BYTE = 8;
/** Primitives met on the way through the scene, those without triangles too. */
const MAX_PRIMITIVES = 1_000_000;

/** Extensions that leave the triangles as they are (how a surface looks, lights, notes), or that this reader reads. */
const HARMLESS = /^(KHR_materials_|KHR_texture_|EXT_texture_|MSFT_texture_|KHR_lights_|KHR_animation_pointer$|KHR_xmp_json_ld$|KHR_mesh_quantization$|EXT_mesh_gpu_instancing$)/;
const COMPRESSED: Record<string, string> = { KHR_draco_mesh_compression: 'Draco-compressed', EXT_meshopt_compression: 'meshopt-compressed', KHR_meshopt_compression: 'meshopt-compressed' };

/**
 * Read the triangles of a GLB, each node's mesh at its place under `root`.
 * `where` starts every error message. A file that is not sound is refused with
 * the reason; what is sound but not read is listed in `skipped`.
 */
export function readGlbTriangles(data: Uint8Array, root: M4, maxTriangles: number, maxName: number, where: string): GlbTriangleRead {
  const fail = (why: string): never => {
    throw new Error(`${where}: ${why}`);
  };
  if (data.byteLength < 12 || data[0] !== 0x67 || data[1] !== 0x6c || data[2] !== 0x54 || data[3] !== 0x46) fail('not a GLB file (a .gltf with separate files must be packed into a .glb first)');
  const problem = glbProblem(data);
  if (problem) fail(problem);
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  let json: Gltf | null = null;
  let bin: Uint8Array | null = null;
  for (let o = 12; o + 8 <= data.byteLength; ) {
    const len = view.getUint32(o, true);
    const type = view.getUint32(o + 4, true);
    const body = data.subarray(o + 8, o + 8 + len);
    if (type === 0x4e4f534a && !json) {
      try {
        json = JSON.parse(new TextDecoder().decode(body)) as Gltf;
      } catch (e) {
        fail(`the file's JSON part is not valid JSON (${e instanceof Error ? e.message : String(e)})`);
      }
      if (!json || typeof json !== 'object' || Array.isArray(json)) fail("the file's JSON part is not a glTF object");
    } else if (type === 0x004e4942 && !bin) bin = body;
    o += 8 + len + ((4 - (len % 4)) % 4);
  }
  if (!json) return fail('the file has no JSON part');
  const g: Gltf = json;
  // A list where glTF has one, or nothing: `nodes: 5` is a broken file, and says so.
  const list = <T>(value: readonly T[] | undefined, what: string): readonly T[] => {
    if (value === undefined) return [];
    return Array.isArray(value) ? value : fail(`${what} must be a list`);
  };
  for (const k of ['accessors', 'bufferViews', 'buffers', 'meshes', 'materials', 'scenes'] as const) list<unknown>(g[k], k);
  const nodes = list(g.nodes, 'nodes');
  const skipped = new Map<string, number>();
  const skip = (why: string) => skipped.set(why, (skipped.get(why) ?? 0) + 1);
  const shown = (name: unknown) => JSON.stringify(String(name).slice(0, maxName));

  const packed = (name: string) => fail(`the file is ${COMPRESSED[name]}; decompress it first (gltf-transform copy, see docs/assets.md)`);
  for (const name of list(g.extensionsRequired, 'extensionsRequired')) {
    if (Object.hasOwn(COMPRESSED, name)) packed(name);
    if (!HARMLESS.test(name)) fail(`the file needs the extension ${shown(name)}, which this reader does not read`);
  }
  for (const name of new Set(list(g.extensionsUsed, 'extensionsUsed'))) {
    if (!HARMLESS.test(name) && !Object.hasOwn(COMPRESSED, name)) skip(`extension ${shown(name)}, not read: it may change what the model shows`);
  }
  // A negative offset reads another part of the file, and a stride under one element makes elements overlap.
  (g.bufferViews ?? []).forEach((v, i) => {
    if ((v?.byteOffset ?? 0) < 0) fail(`bufferView ${i} has byteOffset ${v.byteOffset}; it must be 0 or more`);
  });
  (g.accessors ?? []).forEach((a, i) => {
    if (a?.byteOffset !== undefined && !(Number.isSafeInteger(a.byteOffset) && a.byteOffset >= 0)) fail(`accessor ${i} has byteOffset ${String(a.byteOffset)}; it must be a whole number, 0 or more`);
  });
  const misfit = accessorProblem(g);
  if (misfit) fail(misfit);

  const readAccessor = (index: number, what: string, types: readonly string[]): { get: (i: number, k: number) => number; count: number } => {
    const a = g.accessors?.[index];
    if (!a) return fail(`${what} names accessor ${index}, which the file does not have`);
    if (a.sparse) fail(`${what} is a sparse accessor, which this reader does not read`);
    const bv = a.bufferView === undefined ? undefined : g.bufferViews?.[a.bufferView];
    if (!bv) return fail(`${what} has no buffer view`);
    for (const name of Object.keys(bv.extensions ?? {})) if (Object.hasOwn(COMPRESSED, name)) packed(name);
    if ((bv.buffer ?? 0) !== 0 || g.buffers?.[0]?.uri !== undefined || !bin) return fail(`${what} is not in the file's own binary part`);
    const c = COMPONENT[a.componentType ?? 0];
    if (!c) return fail(`${what} has component type ${Number(a.componentType)}, which glTF does not define`);
    if (!types.includes(a.type ?? '')) fail(`${what} must be ${types.join(' or ')}`);
    const width = WIDTH[a.type!]!;
    const [size, read, max] = c;
    const stride = bv.byteStride ?? size * width;
    if (!(Number.isSafeInteger(stride) && stride >= size * width)) fail(`${what} has a byteStride of ${String(bv.byteStride)} bytes, less than one element (${size * width} bytes)`);
    const start = (bv.byteOffset ?? 0) + (a.byteOffset ?? 0);
    // The file's own binary part may be shorter than its buffer says.
    if (start + (a.count ? (a.count - 1) * stride + size * width : 0) > bin.byteLength) fail(`${what} reaches past the end of the file`);
    const dv = new DataView(bin.buffer, bin.byteOffset, bin.byteLength);
    const norm = a.normalized && a.componentType !== 5126;
    return {
      count: a.count,
      get: (i, k) => {
        const v = read(dv, start + i * stride + k * size);
        return norm ? Math.max(v / max, -1) : v;
      },
    };
  };

  /** A node's copies (EXT_mesh_gpu_instancing): how many, and the place of each under the node, worked out when it is asked for. One when it has none. */
  let copied = 0;
  const copies = (n: Node, ni: number, m: M4): { count: number; at: (i: number) => M4 } => {
    const one = { count: 1, at: () => m };
    const at = n.extensions?.EXT_mesh_gpu_instancing?.attributes;
    if (!at) return one;
    const what = (k: string) => `node ${ni} instances ${k}`;
    const t = at.TRANSLATION === undefined ? null : readAccessor(at.TRANSLATION, what('TRANSLATION'), ['VEC3']);
    const r = at.ROTATION === undefined ? null : readAccessor(at.ROTATION, what('ROTATION'), ['VEC4']);
    const s = at.SCALE === undefined ? null : readAccessor(at.SCALE, what('SCALE'), ['VEC3']);
    const given = [t, r, s].filter((a) => a !== null);
    if (!given.length) return one;
    const count = given[0]!.count;
    if (given.some((a) => a.count !== count)) fail(`node ${ni} has instance attributes of different lengths (${given.map((a) => a.count).join(', ')})`);
    copied += count;
    if (copied > MAX_COPIES) throw new RangeError(`${where}: node ${ni} brings the instanced copies to ${copied}; at most ${MAX_COPIES} in a file`);
    const row = (a: typeof t, i: number, w: number) => (a ? Array.from({ length: w }, (_, k) => a.get(i, k)) : undefined);
    return {
      count,
      at: (i) => {
        const place = mul(m, trs(row(t, i, 3), row(r, i, 4), row(s, i, 3)));
        if (!place.every(Number.isFinite)) fail(`node ${ni} instance ${i} is placed beyond the range of numbers (its place, with the nodes above it, overflows)`);
        return place;
      },
    };
  };

  // First everything is counted and checked; the triangles are written once, into arrays of the right size.
  interface Shape { local: Float32Array; tri: Uint32Array; twoSided: boolean }
  const shapes = new Map<Primitive, Shape>();
  const jobs: { shape: Shape; places: ReturnType<typeof copies> }[] = [];
  const parts: GlbTriangleRead['parts'] = [];
  let triangles = 0;
  let vertices = 0;
  const outputCap = Math.max(MAX_OUTPUT_BYTES, MAX_OUTPUT_PER_FILE_BYTE * data.byteLength);
  let met = 0;
  let anyTwoSided = false;

  const addMesh = (n: Node, ni: number, m: M4): void => {
    const mesh = g.meshes?.[n.mesh!];
    if (!mesh) return fail(`node ${ni} names mesh ${n.mesh}, which the file does not have`);
    const first = triangles;
    const places = copies(n, ni, m);
    const primitives = list(mesh.primitives, `mesh ${n.mesh} primitives`);
    met += primitives.length;
    if (met > MAX_PRIMITIVES) throw new RangeError(`${where}: the scene draws more than ${MAX_PRIMITIVES} primitives`);
    primitives.forEach((prim, pi) => {
      const what = `mesh ${n.mesh} primitive ${pi}`;
      if (!prim || typeof prim !== 'object') return fail(`${what} is not an object`);
      for (const name of Object.keys(prim.extensions ?? {})) if (Object.hasOwn(COMPRESSED, name)) packed(name);
      const mode = prim.mode ?? 4;
      if (![0, 1, 2, 3, 4, 5, 6].includes(mode)) fail(`${what} has mode ${String(mode)}, which glTF does not define`);
      if (mode < 4) return skip(mode === 0 ? 'points' : 'lines');
      const pa = prim.attributes?.POSITION;
      if (pa === undefined) return skip('primitives without positions');
      const pos = readAccessor(pa, `${what} POSITION`, ['VEC3']);
      const ia = prim.indices === undefined ? null : readAccessor(prim.indices, `${what} indices`, ['SCALAR']);
      const corners = ia ? ia.count : pos.count;
      const count = mode === 4 ? Math.floor(corners / 3) : Math.max(0, corners - 2);
      // Counted before anything is made: a small file can ask for many copies.
      triangles += count * places.count;
      vertices += pos.count * places.count;
      if (triangles > maxTriangles) throw new RangeError(`${where}: more than ${maxTriangles} triangles`);
      if (vertices > 3 * maxTriangles) throw new RangeError(`${where}: more than ${3 * maxTriangles} vertices`);
      // What the arrays it makes would take (12 bytes a vertex, 12 a triangle and 1 for its two-sidedness), before
      // they are made: a small file can name one mesh hundreds of thousands of times.
      const bytes = 12 * vertices + 13 * triangles;
      if (bytes > outputCap)
        throw new RangeError(`${where}: the scene's meshes, with their copies, come to ${vertices} vertices and ${triangles} triangles (${Math.ceil(bytes / 2 ** 20)} MiB); a file may make at most ${MAX_OUTPUT_BYTES / 2 ** 20} MiB of them, or ${MAX_OUTPUT_PER_FILE_BYTE} times its own size (here ${Math.floor(outputCap / 2 ** 20)} MiB)`);
      // A node with no copies (an instance accessor of count 0) draws nothing: its primitives are not built, so
      // nothing is made that the count above leaves out. Every array built below is at most what that count
      // added for this primitive (it has a copy at least), so the cap bounds it too.
      if (!places.count) return;
      let shape = shapes.get(prim);
      if (!shape) {
        const local = new Float32Array(pos.count * 3);
        for (let i = 0; i < pos.count; i++) for (let k = 0; k < 3; k++) local[i * 3 + k] = pos.get(i, k);
        const corner = (i: number) => (ia ? ia.get(i, 0) : i);
        const tri = new Uint32Array(count * 3);
        for (let i = 0; i < count; i++) {
          const [a, b, c] = mode === 4 ? [i * 3, i * 3 + 1, i * 3 + 2] : mode === 6 ? [0, i + 1, i + 2] : i % 2 ? [i + 1, i, i + 2] : [i, i + 1, i + 2];
          tri[i * 3] = corner(a);
          tri[i * 3 + 1] = corner(b);
          tri[i * 3 + 2] = corner(c);
        }
        for (let i = 0; i < tri.length; i++) if (tri[i]! >= pos.count) fail(`${what} indices name vertex ${tri[i]}; the primitive has ${pos.count}`);
        shape = { local, tri, twoSided: prim.material !== undefined && g.materials?.[prim.material]?.doubleSided === true };
        shapes.set(prim, shape);
      }
      anyTwoSided ||= shape.twoSided && count > 0;
      if (pos.count) jobs.push({ shape, places });
    });
    if (triangles > first) parts.push({ name: typeof n.name === 'string' ? n.name.slice(0, maxName) : '', first, count: triangles - first });
  };

  // In glTF the nodes are trees: a node has one parent at most. Without that check, a few nodes that share children stand for billions.
  const parent = new Int32Array(nodes.length).fill(-1);
  nodes.forEach((n, i) => {
    for (const c of list(n?.children, `node ${i} children`)) {
      if (!nodes[c]) fail(`node ${i} names child ${c}, which the file does not have`);
      if (parent[c] !== -1) fail(`node ${c} has two parents (${parent[c]} and ${i}); a glTF node has one`);
      parent[c] = i;
    }
  });
  const seen = new Uint8Array(nodes.length);
  const walk = (ni: number, above: M4, depth: number): void => {
    const n = nodes[ni];
    if (!n) return fail(`the scene names node ${ni}, which the file does not have`);
    if (depth > 256) fail('the nodes are nested more than 256 deep');
    if (seen[ni]) fail(`node ${ni} comes twice in the scene: the nodes form a loop, or the scene names a node and one above it`);
    seen[ni] = 1;
    if (!n || typeof n !== 'object') return fail(`node ${ni} is not an object`);
    // A place that is not numbers would put NaN in every vertex below it: refused, naming the node.
    const numbers = (key: 'matrix' | 'translation' | 'rotation' | 'scale', size: number): void => {
      const v: unknown = n[key];
      if (v !== undefined && !(Array.isArray(v) && v.length === size && v.every((x) => typeof x === 'number' && Number.isFinite(x))))
        fail(`node ${ni}${typeof n.name === 'string' ? ` (${shown(n.name)})` : ''} has ${key} ${JSON.stringify(v)?.slice(0, 80)}; it must be ${size} finite numbers`);
    };
    numbers('matrix', 16);
    numbers('translation', 3);
    numbers('rotation', 4);
    numbers('scale', 3);
    const m = mul(above, n.matrix ? n.matrix : trs(n.translation, n.rotation, n.scale));
    // Finite numbers can still multiply past the largest number: that would put Infinity or NaN in every vertex below.
    if (!m.every(Number.isFinite)) fail(`node ${ni}${typeof n.name === 'string' ? ` (${shown(n.name)})` : ''} is placed beyond the range of numbers (its place, with the nodes above it, overflows)`);
    if (n.mesh !== undefined) addMesh(n, ni, m);
    for (const c of list(n.children, `node ${ni} children`)) walk(c, m, depth + 1);
  };
  if (g.scene !== undefined && !g.scenes?.[g.scene]) fail(`the file's scene is ${String(g.scene)}, which it does not have`);
  const scene = g.scenes?.[g.scene ?? 0];
  const roots = scene ? list(scene.nodes, 'the nodes of the scene') : nodes.map((_, i) => i).filter((i) => parent[i] === -1);
  if (!scene && nodes.length && !roots.length) fail('every node has a parent: the nodes form a loop');
  for (const r of roots) walk(r, root, 0);
  if (!scene) for (let i = 0; i < nodes.length; i++) if (!seen[i]) skip('nodes in a loop');

  const positions = new Float32Array(vertices * 3);
  const indices = new Uint32Array(triangles * 3);
  const both = anyTwoSided ? new Uint8Array(triangles) : undefined;
  let po = 0;
  let io = 0;
  for (const { shape: { local, tri, twoSided }, places } of jobs) {
    for (let k = 0; k < places.count; k++) {
      const place = places.at(k);
      transformInto(positions, po, local, place);
      // A mirrored triangle runs the other way round: its last two corners change places (as `turnedRound` does).
      const [second, third] = mirrors(place) ? [2, 1] : [1, 2];
      const base = po / 3;
      for (let i = 0; i < tri.length; i += 3) {
        indices[io + i] = tri[i]! + base;
        indices[io + i + 1] = tri[i + second]! + base;
        indices[io + i + 2] = tri[i + third]! + base;
      }
      if (both && twoSided) both.fill(1, io / 3, (io + tri.length) / 3);
      po += local.length;
      io += tri.length;
    }
  }
  return { positions, indices, twoSided: both, parts, skipped: [...skipped].map(([why, n]) => `${n} × ${why}`) };
}

/** The same triangles seen from the other side. */
export function turnedRound(indices: Uint32Array): Uint32Array {
  const out = new Uint32Array(indices);
  for (let i = 0; i + 2 < out.length; i += 3) {
    out[i + 1] = indices[i + 2]!;
    out[i + 2] = indices[i + 1]!;
  }
  return out;
}
