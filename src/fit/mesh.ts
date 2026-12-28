/** Meshes for the fit tools: checked triangles, joined, placed, and read from a GLB. */
import { IDENT, type M4, mirrors, moveM, mul, readGlbTriangles, rotX, rotY, rotZ, scaleM, transformInto, trs, turnedRound } from '../assets/glb-triangles.js';
import type { GlbMesh } from '../assets/glb.js';
import { FIT_LIMITS, type FitBounds, type FitMesh, type FitVec3 } from './spec.js';

/**
 * Triangles as a `FitMesh`, checked: every coordinate finite, every index a
 * vertex. Without `indices`, each three vertices are a triangle.
 *
 * A triangle's front is the side its corners run counter-clockwise on, as in
 * glTF and three.js, and a load rests on fronts only. For triangles whose
 * order means nothing, `twoSided: true` lets both sides count.
 */
export function fitMesh(positions: ArrayLike<number>, indices?: ArrayLike<number>, opts: { twoSided?: boolean } = {}): FitMesh {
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
  if (!opts || typeof opts !== 'object' || (opts.twoSided !== undefined && typeof opts.twoSided !== 'boolean')) throw new TypeError('fitMesh: options must be { twoSided: true or false }');
  return opts.twoSided ? { positions: p, indices: idx, twoSided: new Uint8Array(count / 3).fill(1) } : { positions: p, indices: idx };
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
  const twoSided = meshes.some((m) => m.twoSided) ? new Uint8Array(ni / 3) : undefined;
  let po = 0;
  let io = 0;
  for (const m of meshes) {
    positions.set(m.positions, po);
    const base = po / 3;
    for (let i = 0; i < m.indices.length; i++) indices[io + i] = m.indices[i]! + base;
    if (twoSided && m.twoSided) twoSided.set(m.twoSided, io / 3);
    po += m.positions.length;
    io += m.indices.length;
  }
  return twoSided ? { positions, indices, twoSided } : { positions, indices };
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

/** A mesh moved to where a placement puts it. The mesh given is not changed. A mirroring scale keeps fronts in front. */
export function placeMesh(mesh: FitMesh, placement: FitPlacement): FitMesh {
  const m = placementMatrix(placement, 'placeMesh');
  const positions = new Float32Array(mesh.positions.length);
  transformInto(positions, 0, mesh.positions, m);
  return { ...mesh, positions, indices: mirrors(m) ? turnedRound(mesh.indices) : mesh.indices };
}

/** The meshes `writeGlb` takes (from `boxMesh`, for example) as one `FitMesh`, each at its translation, rotation and scale. */
export function meshFromParts(parts: readonly GlbMesh[], placement?: FitPlacement): FitMesh {
  if (!Array.isArray(parts)) throw new TypeError('meshFromParts: parts must be a list of meshes (boxMesh makes one)');
  const root = placement ? placementMatrix(placement, 'meshFromParts') : IDENT;
  const made: FitMesh[] = [];
  parts.forEach((part, i) => {
    if (!part || !(part.positions instanceof Float32Array)) throw new TypeError(`meshFromParts: parts[${i}] must be a mesh with positions`);
    const positions = new Float32Array(part.positions.length);
    const at: M4 = mul(root, trs(part.translation, part.rotation, part.scale));
    transformInto(positions, 0, part.positions, at);
    const mesh = fitMesh(positions, part.indices);
    made.push(mirrors(at) ? { positions, indices: turnedRound(mesh.indices) } : mesh);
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

/**
 * The triangles of a GLB file, each node's mesh at its place in the file's
 * scene, as one mesh in metres with +Y up (after `placement`, which takes the
 * same fields as a models.json entry).
 *
 * Reads plain glTF 2.0 binary: triangle lists, strips and fans with float or
 * quantized positions, and instanced copies (EXT_mesh_gpu_instancing). Which
 * way a triangle faces is kept, also under a mirroring scale; a double-sided
 * material's triangles count from both sides. It does not decompress: a file
 * with Draco or meshopt data throws and says so (decompress it first, see
 * docs/assets.md). A file that needs another extension throws; one that only
 * uses it is read, and `skipped` names it. Skins and animations are ignored:
 * the model is read as it stands in the file.
 */
export function meshFromGlb(data: Uint8Array, placement?: FitPlacement): GlbTriangles {
  if (!(data instanceof Uint8Array)) throw new TypeError('meshFromGlb: data must be the bytes of a .glb file (a Uint8Array)');
  const { positions, indices, twoSided, parts, skipped } = readGlbTriangles(data, placement ? placementMatrix(placement, 'meshFromGlb') : IDENT, FIT_LIMITS.maxTriangles, FIT_LIMITS.maxId, 'meshFromGlb');
  const mesh = fitMesh(positions, indices);
  return { mesh: twoSided ? { ...mesh, twoSided } : mesh, parts, skipped };
}
