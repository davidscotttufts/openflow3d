import { FILE_UNITS, type FileUnit, glbProblem } from './glb-check.js';

/** What is in a .glb or .gltf file: enough to judge whether it suits real-time use. */
export interface AssetReport {
  bytes: number;
  generator?: string;
  extensionsUsed: string[];
  extensionsRequired: string[];
  nodes: number;
  meshes: { name: string; primitives: number; vertices: number; triangles: number; bounds?: { min: number[]; max: number[] } }[];
  vertices: number;
  triangles: number;
  materials: { name: string; textures: number; alphaMode?: string }[];
  textures: { name: string; mimeType?: string; bytes?: number }[];
  textureBytes: number;
  animations: { name: string; channels: number; duration: number }[];
  skins: number;
  /** Size of the whole model from mesh bounds (ignores node transforms), in file units. */
  size?: [number, number, number];
  /** Corners of the model as the file places it (node transforms applied), in file units. */
  bounds?: { min: [number, number, number]; max: [number, number, number] };
  /** How the model sits against openflow3d's conventions (metres, +y up, base on y = 0), and the models.json fix. */
  placement?: AssetPlacement;
  /** Suggestions for real-time use. */
  advice: string[];
}


/** What `inspectGltf` makes of a model's units, up axis and origin. */
export interface AssetPlacement {
  /** The units assumed, and the `scale` that turns them into metres. */
  units: FileUnit;
  scale: number;
  /** Why these units: the reasoning, in a sentence. */
  unitsReason: string;
  /** Width (x) × height (y) × depth (z) in metres for each possible unit, after the `up` fix. */
  candidates: { units: FileUnit; scale: number; size: [number, number, number] }[];
  /** The file's likely up axis ('z' for most CAD, SketchUp, Unreal and IFC exports). */
  up: 'y' | 'z';
  /** How sure the up-axis guess is, and why. */
  upConfidence: 'high' | 'low';
  upReason: string;
  /** Size in metres with the assumed units and up axis: x × y (height) × z. */
  size: [number, number, number];
  /** Lowest point (after the up fix), in metres: 0 when the base sits on the floor. */
  baseY: number;
  /** Where the origin is relative to the footprint's centre, in metres (x, z after the up fix): [0, 0] when centred. */
  originOffset: [number, number];
  /** The models.json entry (without `src`) that puts it right with fit 'none'. Empty when nothing needs fixing. */
  suggestion: { scale?: number; up?: 'z'; offset?: [number, number, number] };
}

/** A ready meshopt decoder: the `MeshoptDecoder` of three/examples/jsm/libs/meshopt_decoder.module.js (or the meshoptimizer package) after `await MeshoptDecoder.ready`. */
export interface MeshoptDecoderLike {
  decodeGltfBuffer(target: Uint8Array, count: number, size: number, source: Uint8Array, mode: string, filter?: string): void;
}

/** Options for `inspectGltf`. */
export interface InspectOptions {
  /**
   * Used to read meshopt-compressed skin data, so that a skinned model with
   * quantized positions (KHR_mesh_quantization: its size is in the skin's
   * inverse bind matrices) gets its true size. Without it such meshes are left
   * out of `bounds` and `placement`, and the advice says so.
   */
  meshoptDecoder?: MeshoptDecoderLike;
}

interface GltfNode {
  mesh?: number;
  skin?: number;
  children?: number[];
  matrix?: number[];
  translation?: number[];
  rotation?: number[];
  scale?: number[];
}

interface Gltf {
  asset?: { generator?: string };
  extensionsUsed?: string[];
  extensionsRequired?: string[];
  nodes?: GltfNode[];
  scenes?: { nodes?: number[] }[];
  scene?: number;
  meshes?: { name?: string; primitives: { attributes: Record<string, number>; indices?: number; mode?: number }[] }[];
  accessors?: { count: number; min?: number[]; max?: number[]; bufferView?: number; byteOffset?: number; componentType?: number; normalized?: boolean; type?: string }[];
  bufferViews?: { buffer?: number; byteOffset?: number; byteLength: number; byteStride?: number; extensions?: { EXT_meshopt_compression?: { buffer: number; byteOffset?: number; byteLength: number; byteStride: number; count: number; mode: string; filter?: string } } }[];
  buffers?: { uri?: string; byteLength?: number }[];
  materials?: { name?: string; alphaMode?: string; [k: string]: unknown }[];
  images?: { name?: string; uri?: string; mimeType?: string; bufferView?: number }[];
  textures?: unknown[];
  animations?: { name?: string; channels: unknown[]; samplers: { input: number }[] }[];
  skins?: { inverseBindMatrices?: number; joints: number[] }[];
}

const COMPONENTS: Record<string, number> = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4, MAT2: 4, MAT3: 9, MAT4: 16 };
const COMPONENT_BYTES: Record<number, number> = { 5120: 1, 5121: 1, 5122: 2, 5123: 2, 5125: 4, 5126: 4 };

/**
 * An accessor whose count doesn't fit the bytes behind it (its bufferView, and
 * that view's buffer), or null when every accessor fits. So a corrupt or
 * hostile `count` (1e12) is an error, not a report of a trillion vertices.
 */
function accessorProblem(json: Gltf): string | null {
  const views = json.bufferViews ?? [];
  const buffers = json.buffers ?? [];
  for (const [i, v] of views.entries()) {
    const b = buffers[v?.buffer ?? 0];
    const end = (v?.byteOffset ?? 0) + (v?.byteLength ?? NaN);
    if (!(Number.isSafeInteger(end) && end >= 0)) return `glTF: bufferView ${i} has byteLength ${String(v?.byteLength)} and byteOffset ${String(v?.byteOffset ?? 0)}; they must be whole numbers ≥ 0`;
    if (b && typeof b.byteLength === 'number' && end > b.byteLength) return `glTF: bufferView ${i} ends at byte ${end}, past the end of buffer ${v.buffer ?? 0} (${b.byteLength} bytes)`;
  }
  for (const [i, a] of (json.accessors ?? []).entries()) {
    if (!a || !(Number.isSafeInteger(a.count) && a.count >= 0)) return `glTF: accessor ${i} has count ${String(a?.count)}; it must be a whole number ≥ 0`;
    // min and max are numbers in valid glTF; null is what a writer gives for NaN or Infinity (JSON has neither), so the bounds can't be trusted.
    for (const k of ['min', 'max'] as const) {
      const m = (a as { min?: unknown; max?: unknown })[k];
      if (m !== undefined && !(Array.isArray(m) && m.every((x) => typeof x === 'number' && Number.isFinite(x))))
        return `glTF: accessor ${i} has ${k} ${JSON.stringify(m)}; every entry must be a finite number (null means the data holds NaN or Infinity)`;
    }
    if (a.bufferView === undefined) continue;
    const v = views[a.bufferView];
    if (!v) return `glTF: accessor ${i} uses bufferView ${a.bufferView}, which does not exist (there are ${views.length})`;
    const elem = (COMPONENTS[a.type ?? ''] ?? 0) * (COMPONENT_BYTES[a.componentType ?? 0] ?? 0);
    if (!elem || !a.count) continue;
    const stride = v.byteStride ?? elem;
    const need = (a.byteOffset ?? 0) + stride * (a.count - 1) + elem;
    if (need > v.byteLength)
      return `glTF: accessor ${i} has count ${a.count.toLocaleString('en-US')}, which needs ${need.toLocaleString('en-US')} bytes, but its bufferView ${a.bufferView} has ${v.byteLength.toLocaleString('en-US')}`;
  }
  return null;
}

/** Read a GLB (binary) or glTF (JSON) file's structure. External buffers and images are not read. */
export function inspectGltf(data: Uint8Array, opts: InspectOptions = {}): AssetReport {
  if (!ArrayBuffer.isView(data)) throw new TypeError(`inspectGltf: data must be the file's bytes (a Uint8Array or Buffer), not ${data === null ? 'null' : typeof data}`);
  const dv = new DataView(data.buffer, data.byteOffset, data.byteLength);
  let json: Gltf;
  let bin: Uint8Array | null = null;
  const glbBad = glbProblem(data);
  if (glbBad) throw new Error(glbBad);
  if (data.byteLength >= 4 && dv.getUint32(0, true) === 0x46546c67) {
    const len = dv.getUint32(12, true);
    try {
      json = JSON.parse(new TextDecoder().decode(data.subarray(20, 20 + len)));
    } catch (e) {
      throw new Error(`GLB: its JSON chunk is not valid JSON (${e instanceof Error ? e.message : String(e)})`);
    }
    if (!json || typeof json !== 'object' || Array.isArray(json)) throw new Error('GLB: its JSON chunk is not a glTF object');
    // The BIN chunk, if any (buffer 0 when that buffer has no uri).
    const at = 20 + len + ((4 - (len % 4)) % 4);
    if (at + 8 <= data.byteLength && dv.getUint32(at + 4, true) === 0x004e4942) bin = data.subarray(at + 8, Math.min(data.byteLength, at + 8 + dv.getUint32(at, true)));
  } else {
    const head = data.byteLength >= 4 ? [...data.subarray(0, 4)].map((b) => b.toString(16).padStart(2, '0')).join(' ') : 'too short';
    try {
      json = JSON.parse(new TextDecoder().decode(data));
    } catch {
      throw new Error(`not a glTF/GLB file: no GLB header and not JSON (${data.byteLength} bytes, starts ${head})`);
    }
    if (!json || typeof json !== 'object' || Array.isArray(json) || !('asset' in json))
      throw new Error('not a glTF/GLB file: JSON without the "asset" property every glTF file has');
  }
  const version = String((json.asset as { version?: unknown } | undefined)?.version ?? '');
  if (!version.startsWith('2.')) throw new Error(`glTF version ${version || '(missing)'} is not supported (glTF 2.0 only)`);
  const acc = json.accessors ?? [];
  const accessorBad = accessorProblem(json);
  if (accessorBad) throw new Error(accessorBad);
  const meshes = (json.meshes ?? []).map((m, i) => {
    let vertices = 0;
    let triangles = 0;
    const min = [Infinity, Infinity, Infinity];
    const max = [-Infinity, -Infinity, -Infinity];
    for (const p of m.primitives) {
      const pos = acc[p.attributes.POSITION ?? -1];
      const v = pos?.count ?? 0;
      vertices += v;
      const mode = p.mode ?? 4;
      const n = p.indices !== undefined ? (acc[p.indices]?.count ?? 0) : v;
      if (mode === 4) triangles += Math.floor(n / 3);
      else if (mode === 5 || mode === 6) triangles += Math.max(0, n - 2);
      if (pos?.min && pos.max)
        for (let k = 0; k < 3; k++) {
          // Quantized positions (KHR_mesh_quantization): normalized integers stand for −1…1 or 0…1.
          min[k] = Math.min(min[k]!, dequantize(pos.min[k]!, pos));
          max[k] = Math.max(max[k]!, dequantize(pos.max[k]!, pos));
        }
    }
    return { name: m.name ?? `mesh ${i}`, primitives: m.primitives.length, vertices, triangles, bounds: Number.isFinite(min[0]) ? { min, max } : undefined };
  });
  const textureSlots = (m: Record<string, unknown>) => JSON.stringify(m).match(/"index":/g)?.length ?? 0;
  const views = json.bufferViews ?? [];
  const textures = (json.images ?? []).map((im, i) => ({
    name: im.name ?? im.uri ?? `image ${i}`,
    mimeType: im.mimeType ?? (im.uri?.match(/\.(png|jpe?g|ktx2|webp)$/i)?.[1] ? `image/${im.uri.match(/\.(png|jpe?g|ktx2|webp)$/i)![1]!.toLowerCase()}` : undefined),
    bytes: im.bufferView !== undefined ? views[im.bufferView]?.byteLength : undefined,
  }));
  const animations = (json.animations ?? []).map((a, i) => {
    let duration = 0;
    for (const s of a.samplers) duration = Math.max(duration, acc[s.input]?.max?.[0] ?? 0);
    return { name: a.name ?? `animation ${i}`, channels: a.channels.length, duration };
  });
  const vertices = meshes.reduce((t, m) => t + m.vertices, 0);
  const triangles = meshes.reduce((t, m) => t + m.triangles, 0);
  const textureBytes = textures.reduce((t, x) => t + (x.bytes ?? 0), 0);
  const all = meshes.filter((m) => m.bounds);
  const size = all.length
    ? ([0, 1, 2].map((k) => Math.max(...all.map((m) => m.bounds!.max[k]!)) - Math.min(...all.map((m) => m.bounds!.min[k]!))) as [number, number, number])
    : undefined;
  const ext = json.extensionsUsed ?? [];
  const advice: string[] = [];
  const compressed = ext.includes('EXT_meshopt_compression') || ext.includes('KHR_draco_mesh_compression');
  if (!compressed && data.byteLength > 512 * 1024) advice.push('Geometry is not compressed: try `openflow3d assets optimize` (meshopt).');
  if (textures.some((t) => t.mimeType && !/ktx2/.test(t.mimeType)) && textureBytes > 1024 * 1024) advice.push('Textures are PNG/JPEG: KTX2 (Basis) textures use far less GPU memory.');
  if (triangles > 100_000) advice.push(`${triangles.toLocaleString('en-US')} triangles: add a simplified LOD for distant views (--simplify).`);
  if ((json.meshes?.length ?? 0) > 50) advice.push(`${json.meshes!.length} meshes: merging them cuts draw calls.`);
  const skinNotes: string[] = [];
  const bounds = placedBounds(json, meshes, (acc, i) => readMat4(json, bin, acc, i, opts.meshoptDecoder), skinNotes);
  advice.push(...skinNotes);
  const placement = bounds ? placementOf(bounds, json.asset?.generator) : undefined;
  if (!bounds && meshes.length) advice.push("Its size is unknown: its positions give no min and max (glTF requires them), so units, up axis and placement can't be judged.");
  if (placement) {
    const p = placement;
    const L = Math.max(...p.size);
    if (!(L > 0)) advice.push(`It has no size (0 × 0 × 0): ${p.unitsReason}. It would draw as nothing.`);
    else if (L > ABSURD_M) advice.push(`It is ${(L / 1000).toPrecision(3)} km across in ${p.units}: ${p.unitsReason}.`);
    const fix = Object.keys(p.suggestion).length ? ` In models.json: ${JSON.stringify(p.suggestion)}.` : '';
    if (p.units !== 'm') advice.push(`Units look like ${p.units === 'in' ? 'inches' : p.units === 'cm' ? 'centimetres' : 'millimetres'} (${p.unitsReason}): with scale ${p.scale} it is ${fmtSize(p.size)} m.${fix}`);
    if (p.up === 'z') advice.push(`It looks Z-up (${p.upReason}): add "up": "z" so it stands upright.${p.units === 'm' ? fix : ''}`);
    if (Math.abs(p.baseY) > 0.01) advice.push(`Its base is at y = ${r2(p.baseY)} m, not on the floor (y = 0)${p.units === 'm' && p.up === 'y' ? `.${fix}` : ': the suggested offset puts it there.'}`);
    if (Math.hypot(...p.originOffset) > 0.05) advice.push(`Its origin is ${r2(p.originOffset[0])} m in x and ${r2(p.originOffset[1])} m in z off the footprint's centre: fit 'none' places the origin at the node's position (fit 'unit' recentres).`);
  }
  return {
    bytes: data.byteLength,
    generator: json.asset?.generator,
    extensionsUsed: ext,
    extensionsRequired: json.extensionsRequired ?? [],
    nodes: json.nodes?.length ?? 0,
    meshes,
    vertices,
    triangles,
    materials: (json.materials ?? []).map((m, i) => ({ name: m.name ?? `material ${i}`, textures: textureSlots(m), alphaMode: m.alphaMode })),
    textures,
    textureBytes,
    animations,
    skins: json.skins?.length ?? 0,
    size,
    ...(bounds ? { bounds } : {}),
    ...(placement ? { placement } : {}),
    advice,
  };
}

/**
 * The value a stored accessor bound stands for. A `normalized` integer
 * accessor (as KHR_mesh_quantization and gltfpack write) maps its integer
 * range to −1…1 (signed) or 0…1 (unsigned), per the glTF 2.0 specification;
 * min/max are given in the stored integers.
 */
function dequantize(v: number, a: { componentType?: number; normalized?: boolean }): number {
  if (!a.normalized) return v;
  switch (a.componentType) {
    case 5120: return Math.max(v / 127, -1); // BYTE
    case 5121: return v / 255; // UNSIGNED_BYTE
    case 5122: return Math.max(v / 32767, -1); // SHORT
    case 5123: return v / 65535; // UNSIGNED_SHORT
    default: return v;
  }
}

/** True when a mesh's positions are stored as normalized integers (KHR_mesh_quantization). */
function quantized(json: Gltf, mesh: number): boolean {
  return (json.meshes?.[mesh]?.primitives ?? []).some((p) => !!json.accessors?.[p.attributes.POSITION ?? -1]?.normalized);
}

const r2 = (x: number) => Math.round(x * 100) / 100 + 0;
const fmtSize = (s: number[]) => s.map((v) => (Math.abs(v) >= 10 ? v.toFixed(1) : v.toFixed(2))).join(' × ');

type M4 = number[];
const IDENTITY: M4 = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
/** Column-major 4×4 product a × b. */
function mul(a: M4, b: M4): M4 {
  const o = new Array<number>(16).fill(0);
  for (let c = 0; c < 4; c++) for (let r = 0; r < 4; r++) for (let k = 0; k < 4; k++) o[c * 4 + r]! += a[k * 4 + r]! * b[c * 4 + k]!;
  return o;
}
function local(n: GltfNode): M4 {
  if (n.matrix?.length === 16) return n.matrix;
  const [tx, ty, tz] = n.translation ?? [0, 0, 0];
  const [x, y, z, w] = n.rotation ?? [0, 0, 0, 1];
  const [sx, sy, sz] = n.scale ?? [1, 1, 1];
  return [
    (1 - 2 * (y! * y! + z! * z!)) * sx!, 2 * (x! * y! + z! * w!) * sx!, 2 * (x! * z! - y! * w!) * sx!, 0,
    2 * (x! * y! - z! * w!) * sy!, (1 - 2 * (x! * x! + z! * z!)) * sy!, 2 * (y! * z! + x! * w!) * sy!, 0,
    2 * (x! * z! + y! * w!) * sz!, 2 * (y! * z! - x! * w!) * sz!, (1 - 2 * (x! * x! + y! * y!)) * sz!, 0,
    tx!, ty!, tz!, 1,
  ];
}

/** Bounds of every mesh as the default scene places it (node transforms applied); mesh bounds alone when there is no scene. */
/** The `index`th MAT4 of accessor `acc`, from the GLB's BIN chunk (decoding meshopt if a decoder is given); null when it can't be read. */
function readMat4(json: Gltf, bin: Uint8Array | null, acc: number, index: number, decoder?: MeshoptDecoderLike): M4 | null {
  const a = json.accessors?.[acc];
  if (!a || a.type !== 'MAT4' || (a.componentType ?? 5126) !== 5126 || a.bufferView === undefined || index >= a.count) return null;
  const v = json.bufferViews?.[a.bufferView];
  if (!v || !bin) return null;
  const inBin = (b: number | undefined) => (b ?? 0) === 0 && json.buffers?.[0]?.uri === undefined;
  let bytes: Uint8Array;
  let stride = v.byteStride ?? 64;
  const mo = v.extensions?.EXT_meshopt_compression;
  try {
    if (mo) {
      if (!decoder || !inBin(mo.buffer)) return null;
      const off = mo.byteOffset ?? 0;
      if (off + mo.byteLength > bin.byteLength) return null;
      bytes = new Uint8Array(mo.count * mo.byteStride);
      decoder.decodeGltfBuffer(bytes, mo.count, mo.byteStride, bin.subarray(off, off + mo.byteLength), mo.mode, mo.filter);
      stride = v.byteStride ?? mo.byteStride;
    } else {
      if (!inBin(v.buffer)) return null;
      const off = v.byteOffset ?? 0;
      if (off + v.byteLength > bin.byteLength) return null;
      bytes = bin.subarray(off, off + v.byteLength);
    }
  } catch {
    return null;
  }
  const start = (a.byteOffset ?? 0) + index * stride;
  if (start + 64 > bytes.byteLength) return null;
  const dv = new DataView(bytes.buffer, bytes.byteOffset + start, 64);
  const m = Array.from({ length: 16 }, (_, k) => dv.getFloat32(k * 4, true));
  return m.every(Number.isFinite) ? m : null;
}

/**
 * Bounds of every mesh as the default scene places it (node transforms
 * applied); mesh bounds alone when there is no scene. A skinned mesh ignores
 * its node's transform and is placed by its skeleton: in the bind pose that is
 * joint world matrix × inverse bind matrix (which also holds the
 * dequantization of quantized positions).
 */
function placedBounds(
  json: Gltf,
  meshes: { bounds?: { min: number[]; max: number[] } }[],
  ibm: (accessor: number, index: number) => M4 | null,
  notes: string[],
): AssetReport['bounds'] {
  const min = [Infinity, Infinity, Infinity];
  const max = [-Infinity, -Infinity, -Infinity];
  const addBox = (b: { min: number[]; max: number[] }, m: M4) => {
    for (let i = 0; i < 8; i++) {
      const p = [i & 1 ? b.max[0]! : b.min[0]!, i & 2 ? b.max[1]! : b.min[1]!, i & 4 ? b.max[2]! : b.min[2]!];
      for (let k = 0; k < 3; k++) {
        const v = m[k]! * p[0]! + m[4 + k]! * p[1]! + m[8 + k]! * p[2]! + m[12 + k]!;
        min[k] = Math.min(min[k]!, v);
        max[k] = Math.max(max[k]!, v);
      }
    }
  };
  const nodes = json.nodes ?? [];
  const roots = json.scenes?.[json.scene ?? 0]?.nodes;
  if (roots && nodes.length) {
    const world = new Map<number, M4>();
    // Depth first with a stack of its own, so a node tree tens of thousands
    // deep is no stack overflow. glTF node trees are strict trees: a node that
    // is its own ancestor (a cycle) is refused; one with two parents is kept
    // where it was first reached, with a note.
    const parentOf = new Map<number, number>();
    let shared = 0;
    const stack: [number, M4, number][] = [...roots].reverse().map((r) => [r, IDENTITY, -1]);
    while (stack.length) {
      const [i, parent, from] = stack.pop()!;
      const n = nodes[i];
      if (!n) continue;
      if (world.has(i)) {
        for (let a = from; a >= 0; a = parentOf.get(a) ?? -1) if (a === i) throw new Error(`glTF node ${i} is its own ancestor (a cycle in the node tree); glTF node trees can't loop`);
        if (from >= 0) shared++;
        continue;
      }
      const m = mul(parent, local(n));
      world.set(i, m);
      parentOf.set(i, from);
      const kids = n.children ?? [];
      for (let k = kids.length - 1; k >= 0; k--) stack.push([kids[k]!, m, i]);
    }
    if (shared) notes.push(`${shared} glTF node${shared > 1 ? 's have' : ' has'} more than one parent, which glTF does not allow; ${shared > 1 ? 'each is' : 'it is'} placed by the first parent only.`);
    let skipped = 0;
    for (const [i, m] of world) {
      const n = nodes[i]!;
      const b = n.mesh !== undefined ? meshes[n.mesh]?.bounds : undefined;
      if (!b) continue;
      const skin = n.skin !== undefined ? json.skins?.[n.skin] : undefined;
      if (!skin) {
        addBox(b, m);
        continue;
      }
      // Skinned: the bind pose of its first joint (all joints agree in the bind pose).
      const j = skin.joints?.[0];
      const jw = j !== undefined ? world.get(j) : undefined;
      const inv = skin.inverseBindMatrices !== undefined ? ibm(skin.inverseBindMatrices, 0) : skin.inverseBindMatrices === undefined ? IDENTITY : null;
      if (jw && inv) addBox(b, mul(jw, inv));
      else if (!quantized(json, n.mesh!)) addBox(b, m);
      else skipped++;
    }
    if (skipped)
      notes.push(
        `${skipped} skinned mesh${skipped > 1 ? 'es' : ''} with quantized positions left out of the size: their scale is in the skin's compressed data, which needs the meshopt decoder (the openflow3d CLI loads it from three when it is installed).`,
      );
  } else for (const m of meshes) if (m.bounds) addBox(m.bounds, IDENTITY);
  if (!Number.isFinite(min[0])) return undefined;
  return { min: min as [number, number, number], max: max as [number, number, number] };
}

/**
 * Units, up axis and origin from a model's bounds. Units: glTF is metres, but
 * CAD exports are often millimetres, Unreal/3ds Max/Maya centimetres and
 * SketchUp inches; judged from the largest extent (and the exporter's name).
 * Up: a model whose base sits on z = 0 but not on y = 0 is Z-up; when both or
 * neither are 0, a model taller in z than in y probably is (low confidence).
 */
/** Metres: a model bigger than this in every unit is no real equipment (100 km, the scenario's `maxExtent`). */
const ABSURD_M = 100_000;

function placementOf(b: NonNullable<AssetReport['bounds']>, generator = ''): AssetPlacement {
  const ext = [0, 1, 2].map((k) => b.max[k]! - b.min[k]!) as [number, number, number];
  const L = Math.max(...ext);
  let units: FileUnit;
  let unitsReason: string;
  if (/sketchup/i.test(generator) && L > 10) [units, unitsReason] = ['in', `made by ${generator}, which works in inches`];
  else if (/unreal|3ds ?max|maya|fbx/i.test(generator) && L > 50) [units, unitsReason] = ['cm', `made by ${generator}, which works in centimetres`];
  else if (!(L > 0)) [units, unitsReason] = ['m', 'it has no size: every point is in one place (or a node scales it to 0)'];
  else if (L <= 100) [units, unitsReason] = ['m', `${r2(L)} ${r2(L) === 1 ? 'unit' : 'units'} across: a plausible size in metres`];
  else if (L / 1000 > ABSURD_M) [units, unitsReason] = ['mm', `${L.toPrecision(3)} units across: ${(L / 1e6).toPrecision(3)} km even in millimetres, too big for any plant (check the file)`];
  else if (L < 400) [units, unitsReason] = ['cm', `${r2(L)} units across: ${r2(L / 100)} m in centimetres, ${r2(L / 1000)} m in millimetres; assumed centimetres`];
  else [units, unitsReason] = ['mm', `${Math.round(L)} units across: ${r2(L / 1000)} m in millimetres, ${r2(L / 100)} m in centimetres; assumed millimetres, as CAD exports usually are`];
  const tol = 0.02 * (L || 1);
  const onY = Math.abs(b.min[1]) <= tol;
  const onZ = Math.abs(b.min[2]) <= tol;
  let up: 'y' | 'z';
  let upConfidence: 'high' | 'low';
  let upReason: string;
  if (onZ && !onY) [up, upConfidence, upReason] = ['z', 'high', 'its base sits on z = 0 and it reaches below y = 0'];
  else if (onY && !onZ) [up, upConfidence, upReason] = ['y', 'high', 'its base sits on y = 0'];
  else if (ext[2] > ext[1] * 1.1) [up, upConfidence, upReason] = ['z', 'low', `it is taller in z (${r2(ext[2])}) than in y (${r2(ext[1])}); right for floor equipment, check the picture`];
  else [up, upConfidence, upReason] = ['y', onY ? 'high' : 'low', onY ? 'its base sits on y = 0' : 'no axis stands out'];
  // After the up fix (z-up: x, y, z -> x, z, -y): [min, max] per axis.
  const lo = up === 'z' ? [b.min[0], b.min[2], -b.max[1]] : [...b.min];
  const hi = up === 'z' ? [b.max[0], b.max[2], -b.min[1]] : [...b.max];
  const sz = (k: number) => [0, 1, 2].map((i) => (hi[i]! - lo[i]!) * k) as [number, number, number];
  const scale = FILE_UNITS[units];
  const size = sz(scale).map(r2) as [number, number, number];
  const baseY = r2(lo[1]! * scale);
  const originOffset: [number, number] = [r2(-((lo[0]! + hi[0]!) / 2) * scale), r2(-((lo[2]! + hi[2]!) / 2) * scale)];
  const suggestion: AssetPlacement['suggestion'] = {};
  if (units !== 'm') suggestion.scale = scale;
  if (up === 'z') suggestion.up = 'z';
  if (Math.abs(baseY) > 0.01 || Math.hypot(...originOffset) > 0.05) suggestion.offset = [originOffset[0], r2(-baseY), originOffset[1]];
  return {
    units,
    scale,
    unitsReason,
    candidates: (Object.keys(FILE_UNITS) as FileUnit[]).map((u) => ({ units: u, scale: FILE_UNITS[u], size: sz(FILE_UNITS[u]).map(r2) as [number, number, number] })),
    up,
    upConfidence,
    upReason,
    size,
    baseY,
    originOffset,
    suggestion,
  };
}

/** The report as readable text. */
export function formatReport(r: AssetReport): string {
  const kb = (b: number) => (b > 1024 * 1024 ? `${(b / 1024 / 1024).toFixed(1)} MB` : `${Math.round(b / 1024)} KB`);
  const lines = [
    `Size: ${kb(r.bytes)}${r.generator ? ` (made by ${r.generator})` : ''}`,
    `Geometry: ${r.meshes.length} meshes, ${r.vertices.toLocaleString('en-US')} vertices, ${r.triangles.toLocaleString('en-US')} triangles`,
    r.bounds
      ? `Bounds: ${fmtSize(r.bounds.max.map((v, k) => v - r.bounds!.min[k]!))} (file units, x × y × z), from (${r.bounds.min.map(r2).join(', ')}) to (${r.bounds.max.map(r2).join(', ')})`
      : r.size
        ? `Bounds: ${r.size.map((v) => v.toFixed(2)).join(' × ')} (file units, before node transforms)`
        : '',
    r.placement
      ? `Placement: ${r.placement.units === 'm' ? 'metres' : `assumed ${r.placement.units}`}, ${r.placement.up === 'z' ? 'Z-up' : 'Y-up'} (${r.placement.upConfidence} confidence): ${fmtSize(r.placement.size)} m (x × height × z); base at y = ${r.placement.baseY} m; origin ${r.placement.originOffset[0]}, ${r.placement.originOffset[1]} m off centre`
      : '',
    r.placement && r.placement.units !== 'm' ? `  if it were: ${r.placement.candidates.map((c) => `${c.units} → ${fmtSize(c.size)} m`).join('; ')}` : '',
    r.placement ? `Suggested models.json entry: ${JSON.stringify({ src: '<file>', ...r.placement.suggestion })}` : '',
    `Materials: ${r.materials.length}; textures: ${r.textures.length}${r.textureBytes ? ` (${kb(r.textureBytes)} embedded)` : ''}`,
    r.animations.length ? `Animations: ${r.animations.map((a) => `${a.name} (${a.duration.toFixed(2)} s)`).join(', ')}` : 'Animations: none',
    r.skins ? `Skins: ${r.skins}` : '',
    r.extensionsUsed.length ? `Extensions: ${r.extensionsUsed.join(', ')}` : '',
    ...r.meshes
      .slice()
      .sort((a, b) => b.triangles - a.triangles)
      .slice(0, 8)
      .map((m) => `  ${m.name}: ${m.triangles.toLocaleString('en-US')} triangles`),
    ...r.advice.map((a) => `→ ${a}`),
  ];
  return lines.filter(Boolean).join('\n');
}
