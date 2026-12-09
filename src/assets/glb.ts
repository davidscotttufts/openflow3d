/**
 * A small glTF 2.0 binary (GLB) writer for simple, untextured models: meshes
 * with positions, normals and indices, one PBR colour each, placed by
 * translation/rotation/scale, and optional keyframe animations. Enough for
 * sample models, tests and procedural assets; use a full tool for anything else.
 */
export interface GlbMesh {
  name: string;
  positions: Float32Array;
  normals?: Float32Array;
  indices?: Uint16Array | Uint32Array;
  color?: [number, number, number];
  roughness?: number;
  metalness?: number;
  translation?: [number, number, number];
  rotation?: [number, number, number, number];
  scale?: [number, number, number];
}

export interface GlbAnimation {
  name: string;
  channels: {
    /** Index into the meshes list. */
    mesh: number;
    path: 'translation' | 'rotation' | 'scale';
    times: number[];
    /** Flat values: 3 per key (translation, scale) or 4 (rotation quaternion). */
    values: number[];
  }[];
}

/** A thrown error naming the bad mesh, so a NaN never reaches the file (JSON writes it as null and the bounds hide it). */
function checkMesh(m: unknown, i: number): void {
  const at = `writeGlb: meshes[${i}]`;
  if (!m || typeof m !== 'object') throw new TypeError(`${at} must be a mesh { name, positions, ... } (boxMesh makes one), not ${m === null ? 'null' : typeof m}`);
  const g = m as Partial<GlbMesh>;
  const name = typeof g.name === 'string' ? ` ("${g.name}")` : '';
  if (!(g.positions instanceof Float32Array) || g.positions.length % 3) throw new TypeError(`${at}${name}.positions must be a Float32Array of x, y, z triples`);
  const finite = (a: ArrayLike<number>) => {
    for (let j = 0; j < a.length; j++) if (!Number.isFinite(a[j]!)) return j;
    return -1;
  };
  const j = finite(g.positions);
  if (j >= 0) throw new RangeError(`${at}${name}.positions[${j}] is ${g.positions[j]}; every coordinate must be a finite number`);
  if (g.normals !== undefined) {
    if (!(g.normals instanceof Float32Array) || g.normals.length !== g.positions.length) throw new TypeError(`${at}${name}.normals must be a Float32Array as long as positions`);
    const k = finite(g.normals);
    if (k >= 0) throw new RangeError(`${at}${name}.normals[${k}] is ${g.normals[k]}; it must be a finite number`);
  }
  for (const [key, n] of [['translation', 3], ['rotation', 4], ['scale', 3], ['color', 3]] as const) {
    const v = g[key];
    if (v !== undefined && !(Array.isArray(v) && v.length === n && finite(v) < 0)) throw new RangeError(`${at}${name}.${key} must be ${n} finite numbers, not ${JSON.stringify(v)}`);
  }
}

export function writeGlb(meshes: GlbMesh[], animations: GlbAnimation[] = []): Uint8Array {
  if (!Array.isArray(meshes)) throw new TypeError(`writeGlb: meshes must be a list of meshes (boxMesh makes one), not ${meshes === null ? 'null' : typeof meshes}`);
  if (!Array.isArray(animations)) throw new TypeError(`writeGlb: animations must be a list, not ${animations === null ? 'null' : typeof animations}`);
  meshes.forEach(checkMesh);
  const chunks: Uint8Array[] = [];
  let offset = 0;
  const bufferViews: Record<string, unknown>[] = [];
  const accessors: Record<string, unknown>[] = [];
  const add = (data: ArrayBufferView, target?: number) => {
    const bytes = new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
    const pad = (4 - (bytes.byteLength % 4)) % 4;
    bufferViews.push({ buffer: 0, byteOffset: offset, byteLength: bytes.byteLength, ...(target ? { target } : {}) });
    chunks.push(bytes);
    if (pad) chunks.push(new Uint8Array(pad));
    offset += bytes.byteLength + pad;
    return bufferViews.length - 1;
  };
  const accessor = (data: Float32Array | Uint16Array | Uint32Array, type: string, comps: number, target?: number, minmax = false) => {
    const view = add(data, target);
    const componentType = data instanceof Float32Array ? 5126 : data instanceof Uint16Array ? 5123 : 5125;
    const a: Record<string, unknown> = { bufferView: view, componentType, count: data.length / comps, type };
    if (minmax) {
      const min = new Array(comps).fill(Infinity);
      const max = new Array(comps).fill(-Infinity);
      for (let i = 0; i < data.length; i++) {
        const c = i % comps;
        min[c] = Math.min(min[c], data[i]!);
        max[c] = Math.max(max[c], data[i]!);
      }
      a.min = min;
      a.max = max;
    }
    accessors.push(a);
    return accessors.length - 1;
  };

  const gltfMeshes: unknown[] = [];
  const materials: unknown[] = [];
  const nodes: Record<string, unknown>[] = [];
  meshes.forEach((m, i) => {
    const attributes: Record<string, number> = { POSITION: accessor(m.positions, 'VEC3', 3, 34962, true) };
    if (m.normals) attributes.NORMAL = accessor(m.normals, 'VEC3', 3, 34962);
    const prim: Record<string, unknown> = { attributes, material: i };
    if (m.indices) prim.indices = accessor(m.indices, 'SCALAR', 1, 34963);
    gltfMeshes.push({ name: m.name, primitives: [prim] });
    const [r, g, b] = m.color ?? [0.8, 0.8, 0.8];
    materials.push({ name: m.name, pbrMetallicRoughness: { baseColorFactor: [r, g, b, 1], roughnessFactor: m.roughness ?? 0.6, metallicFactor: m.metalness ?? 0 } });
    const node: Record<string, unknown> = { name: m.name, mesh: i };
    if (m.translation) node.translation = m.translation;
    if (m.rotation) node.rotation = m.rotation;
    if (m.scale) node.scale = m.scale;
    nodes.push(node);
  });

  const gltfAnimations = animations.map((a) => {
    const samplers: unknown[] = [];
    const channels = a.channels.map((c, k) => {
      const input = accessor(new Float32Array(c.times), 'SCALAR', 1, undefined, true);
      const output = accessor(new Float32Array(c.values), c.path === 'rotation' ? 'VEC4' : 'VEC3', c.path === 'rotation' ? 4 : 3);
      samplers.push({ input, output, interpolation: 'LINEAR' });
      return { sampler: k, target: { node: c.mesh, path: c.path } };
    });
    return { name: a.name, samplers, channels };
  });

  const json = {
    asset: { version: '2.0', generator: 'openflow3d writeGlb' },
    scene: 0,
    scenes: [{ nodes: nodes.map((_, i) => i) }],
    nodes,
    meshes: gltfMeshes,
    materials,
    accessors,
    bufferViews,
    buffers: [{ byteLength: offset }],
    ...(gltfAnimations.length ? { animations: gltfAnimations } : {}),
  };
  const jsonBytes = new TextEncoder().encode(JSON.stringify(json));
  const jsonPad = (4 - (jsonBytes.byteLength % 4)) % 4;
  const jsonLen = jsonBytes.byteLength + jsonPad;
  const total = 12 + 8 + jsonLen + 8 + offset;
  const out = new Uint8Array(total);
  const dv = new DataView(out.buffer);
  dv.setUint32(0, 0x46546c67, true); // glTF
  dv.setUint32(4, 2, true);
  dv.setUint32(8, total, true);
  dv.setUint32(12, jsonLen, true);
  dv.setUint32(16, 0x4e4f534a, true); // JSON
  out.set(jsonBytes, 20);
  out.fill(0x20, 20 + jsonBytes.byteLength, 20 + jsonLen);
  let p = 20 + jsonLen;
  dv.setUint32(p, offset, true);
  dv.setUint32(p + 4, 0x004e4942, true); // BIN
  p += 8;
  for (const c of chunks) {
    out.set(c, p);
    p += c.byteLength;
  }
  return out;
}

/** A box mesh (24 vertices, flat normals) from min and max corners, for writeGlb. */
export function boxMesh(name: string, min: [number, number, number], max: [number, number, number], extra: Partial<GlbMesh> = {}): GlbMesh {
  const xyz = (v: unknown) => Array.isArray(v) && v.length === 3 && v.every((x) => typeof x === 'number' && Number.isFinite(x));
  if (!xyz(min) || !xyz(max)) throw new RangeError(`boxMesh "${name}": min and max must be [x, y, z] of finite numbers, not ${JSON.stringify(min)} and ${JSON.stringify(max)}`);
  const [x0, y0, z0] = min;
  const [x1, y1, z1] = max;
  // An inverted box (min above max on an axis) turns inside out: its faces point inwards.
  if (x0 > x1 || y0 > y1 || z0 > z1) throw new RangeError(`boxMesh "${name}": min ${JSON.stringify(min)} must not be above max ${JSON.stringify(max)} on any axis`);
  const faces: [number[], number[][]][] = [
    [[1, 0, 0], [[x1, y0, z0], [x1, y1, z0], [x1, y1, z1], [x1, y0, z1]]],
    [[-1, 0, 0], [[x0, y0, z1], [x0, y1, z1], [x0, y1, z0], [x0, y0, z0]]],
    [[0, 1, 0], [[x0, y1, z0], [x0, y1, z1], [x1, y1, z1], [x1, y1, z0]]],
    [[0, -1, 0], [[x0, y0, z1], [x0, y0, z0], [x1, y0, z0], [x1, y0, z1]]],
    [[0, 0, 1], [[x1, y0, z1], [x1, y1, z1], [x0, y1, z1], [x0, y0, z1]]],
    [[0, 0, -1], [[x0, y0, z0], [x0, y1, z0], [x1, y1, z0], [x1, y0, z0]]],
  ];
  const pos: number[] = [];
  const nor: number[] = [];
  const idx: number[] = [];
  faces.forEach(([n, vs], f) => {
    for (const v of vs) {
      pos.push(...v);
      nor.push(...n);
    }
    const b = f * 4;
    idx.push(b, b + 1, b + 2, b, b + 2, b + 3);
  });
  return { name, positions: new Float32Array(pos), normals: new Float32Array(nor), indices: new Uint16Array(idx), ...extra };
}
