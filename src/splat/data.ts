// Gaussian splats in memory, and reading and writing the two plain file
// formats (.ply as written by 3D Gaussian Splatting trainers, and .splat).
// The packed formats (.ksplat, .spz, compressed .ply) are decoded by the
// optional renderer package (see backdrop.ts). No three.js here.

/**
 * Splats as flat arrays, one entry per splat:
 * - `positions` [x, y, z] centres, in the capture's coordinates;
 * - `scales` [sx, sy, sz] standard deviations along the splat's axes (not logarithms);
 * - `rotations` [x, y, z, w] unit quaternions;
 * - `colors` [r, g, b, a] 0–255, with a the opacity.
 */
export interface SplatData {
  count: number;
  positions: Float32Array;
  scales: Float32Array;
  rotations: Float32Array;
  colors: Uint8Array;
}

/** The splat file formats openflow3d/splat knows. `ply` and `splat` are read here; `ksplat`, `spz` and compressed .ply by the renderer package. */
export type SplatFormat = 'ply' | 'splat' | 'ksplat' | 'spz';

export const SPLAT_FORMATS: readonly SplatFormat[] = ['ply', 'splat', 'ksplat', 'spz'];

/** The error for a splat file that cannot be read; the message says what is wrong with it. */
export class SplatFileError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SplatFileError';
  }
}

/** Empty arrays for `count` splats. */
export function allocSplats(count: number): SplatData {
  return { count, positions: new Float32Array(count * 3), scales: new Float32Array(count * 3), rotations: new Float32Array(count * 4), colors: new Uint8Array(count * 4) };
}

/** Check that `d` is well-formed SplatData (array lengths match the count). */
export function checkSplatData(d: unknown, where = 'splats'): SplatData {
  const s = d as Partial<SplatData> | null;
  if (!s || typeof s !== 'object' || !Number.isInteger(s.count) || (s.count as number) < 0) throw new TypeError(`${where} must be splat data { count, positions, scales, rotations, colors }`);
  const n = s.count as number;
  const want: [keyof SplatData, unknown, number][] = [
    ['positions', Float32Array, 3],
    ['scales', Float32Array, 3],
    ['rotations', Float32Array, 4],
    ['colors', Uint8Array, 4],
  ];
  for (const [k, T, per] of want) {
    const a = s[k] as unknown;
    if (!(a instanceof (T as typeof Float32Array)) || (a as Float32Array).length !== n * per) throw new TypeError(`${where}.${k} must be a ${(T as { name: string }).name} of ${n * per} values (${per} per splat)`);
  }
  return s as SplatData;
}

// The zero-order spherical-harmonic constant used by 3DGS trainers for colour.
const SH_C0 = 0.28209479177387814;
const clamp255 = (v: number) => (v <= 0 ? 0 : v >= 255 ? 255 : Math.round(v));
const sigmoid = (v: number) => 1 / (1 + Math.exp(-v));

/** The format from a file name's extension, or undefined. */
export function formatFromName(name: string | undefined): SplatFormat | undefined {
  const m = /\.([a-z0-9]+)(?:[?#][\s\S]*)?$/i.exec(name ?? '');
  const ext = m?.[1]?.toLowerCase();
  return SPLAT_FORMATS.includes(ext as SplatFormat) ? (ext as SplatFormat) : undefined;
}

/** The format from the file's first bytes: `ply` (header), `spz` (gzip), or undefined. */
export function formatFromBytes(bytes: Uint8Array): SplatFormat | undefined {
  if (bytes[0] === 0x70 && bytes[1] === 0x6c && bytes[2] === 0x79 && (bytes[3] === 0x0a || bytes[3] === 0x0d)) return 'ply';
  if (bytes[0] === 0x1f && bytes[1] === 0x8b) return 'spz';
  return undefined;
}

interface PlyProperty {
  name: string;
  type: string;
  offset: number;
}

const PLY_TYPES: Record<string, [number, (v: DataView, o: number) => number]> = {
  char: [1, (v, o) => v.getInt8(o)],
  int8: [1, (v, o) => v.getInt8(o)],
  uchar: [1, (v, o) => v.getUint8(o)],
  uint8: [1, (v, o) => v.getUint8(o)],
  short: [2, (v, o) => v.getInt16(o, true)],
  int16: [2, (v, o) => v.getInt16(o, true)],
  ushort: [2, (v, o) => v.getUint16(o, true)],
  uint16: [2, (v, o) => v.getUint16(o, true)],
  int: [4, (v, o) => v.getInt32(o, true)],
  int32: [4, (v, o) => v.getInt32(o, true)],
  uint: [4, (v, o) => v.getUint32(o, true)],
  uint32: [4, (v, o) => v.getUint32(o, true)],
  float: [4, (v, o) => v.getFloat32(o, true)],
  float32: [4, (v, o) => v.getFloat32(o, true)],
  double: [8, (v, o) => v.getFloat64(o, true)],
  float64: [8, (v, o) => v.getFloat64(o, true)],
};

/** What a .ply header says: how many splats, and whether this reader can read it (a compressed .ply goes to the renderer package). */
export interface PlyHeader {
  count: number;
  /** Byte offset of the first vertex. */
  dataStart: number;
  /** Bytes per vertex. */
  stride: number;
  properties: PlyProperty[];
  /** True for the packed "chunk" layout some splat editors write: this reader leaves it to the renderer package. */
  compressed: boolean;
}

/** Read a .ply header; throws a SplatFileError saying what is wrong. */
export function readPlyHeader(bytes: Uint8Array): PlyHeader {
  if (formatFromBytes(bytes) !== 'ply') throw new SplatFileError('splat .ply: the file does not start with "ply", so it is not a PLY file');
  const limit = Math.min(bytes.length, 64 * 1024);
  let end = -1;
  for (let i = 0; i < limit - 10; i++)
    if (bytes[i] === 0x65 && bytes[i + 1] === 0x6e && bytes[i + 2] === 0x64 && bytes[i + 3] === 0x5f && bytes[i + 4] === 0x68) {
      // "end_header" then a line end
      let j = i + 10;
      if (bytes[j] === 0x0d) j++;
      if (bytes[j] === 0x0a) end = j + 1;
      break;
    }
  if (end < 0) throw new SplatFileError('splat .ply: no end_header line in the first 64 KiB; the file is cut short or not a PLY file');
  const lines = new TextDecoder().decode(bytes.subarray(0, end)).split(/\r?\n/);
  let format = '';
  const elements: { name: string; count: number; props: PlyProperty[]; size: number; list: boolean }[] = [];
  for (const line of lines) {
    const w = line.trim().split(/\s+/);
    if (w[0] === 'format') format = w[1] ?? '';
    else if (w[0] === 'element') elements.push({ name: w[1] ?? '', count: Number(w[2]), props: [], size: 0, list: false });
    else if (w[0] === 'property') {
      const el = elements[elements.length - 1];
      if (!el) throw new SplatFileError('splat .ply: a property comes before any element in the header');
      if (w[1] === 'list') {
        el.list = true;
        continue;
      }
      const type = PLY_TYPES[w[1] ?? ''];
      if (!type) throw new SplatFileError(`splat .ply: unknown property type "${w[1]}" in the header`);
      el.props.push({ name: w[2] ?? '', type: w[1]!, offset: el.size });
      el.size += type[0];
    }
  }
  if (format !== 'binary_little_endian') throw new SplatFileError(`splat .ply: only binary little-endian PLY files are read, this one is "${format || 'unknown'}"; save it again as binary (splat trainers and editors write binary)`);
  const compressed = elements.some((e) => e.name === 'chunk') || elements.some((e) => e.name === 'vertex' && e.props.some((p) => p.name === 'packed_position'));
  let offset = end;
  for (const el of elements) {
    if (el.name === 'vertex') {
      if (!Number.isInteger(el.count) || el.count < 0) throw new SplatFileError('splat .ply: the vertex count in the header is not a whole number');
      if (el.list) throw new SplatFileError('splat .ply: the vertex element has a list property; this is a mesh, not splats');
      if (!compressed) for (const need of ['x', 'y', 'z']) if (!el.props.some((p) => p.name === need)) throw new SplatFileError(`splat .ply: the vertices have no "${need}" property`);
      return { count: el.count, dataStart: offset, stride: el.size, properties: el.props, compressed };
    }
    if (el.list) break;
    offset += el.count * el.size;
  }
  if (compressed) return { count: 0, dataStart: end, stride: 0, properties: [], compressed };
  throw new SplatFileError('splat .ply: the header has no vertex element');
}

/** Options for decoding: progress, cancel and a cap on the number of splats in the file. */
export interface DecodeOptions {
  /** Refuse a file with more splats than this (default 20,000,000). */
  maxFileSplats?: number;
  signal?: AbortSignal;
  /** Called with the fraction done, 0–1. */
  onProgress?: (fraction: number) => void;
}

export const DEFAULT_MAX_FILE_SPLATS = 20_000_000;
const CHUNK = 100_000;

/** The error thrown when loading is cancelled through an AbortSignal (its name is "AbortError"). */
export function abortError(signal?: AbortSignal): Error {
  const r = signal?.reason;
  if (r instanceof Error && r.name === 'AbortError') return r;
  const e = new Error('openflow3d/splat: loading was cancelled');
  e.name = 'AbortError';
  return e;
}

export function checkAborted(signal?: AbortSignal): void {
  if (signal?.aborted) throw abortError(signal);
}

/** Let the page breathe between chunks (and a cancel come in). */
export const breathe = (): Promise<void> => new Promise((r) => setTimeout(r, 0));

function checkCount(count: number, opts: DecodeOptions, what: string): void {
  const cap = opts.maxFileSplats ?? DEFAULT_MAX_FILE_SPLATS;
  if (count > cap) throw new SplatFileError(`splat ${what}: the file holds ${count.toLocaleString('en')} splats, more than maxFileSplats (${cap.toLocaleString('en')}); raise maxFileSplats if the device can take it, or decimate the capture in a splat editor first`);
}

/** Read a binary .ply of Gaussian splats (or a coloured point cloud, read as small round splats). */
export async function decodePly(bytes: Uint8Array, opts: DecodeOptions = {}): Promise<SplatData> {
  const h = readPlyHeader(bytes);
  if (h.compressed) throw new SplatFileError('splat .ply: this is a compressed .ply (packed chunks); it is decoded by the renderer package, not here');
  checkCount(h.count, opts, '.ply');
  if (bytes.length < h.dataStart + h.count * h.stride) throw new SplatFileError(`splat .ply: the file is cut short: the header says ${h.count} splats (${h.dataStart + h.count * h.stride} bytes) but it has ${bytes.length} bytes`);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const get = (name: string) => {
    const p = h.properties.find((q) => q.name === name);
    if (!p) return undefined;
    const [, read] = PLY_TYPES[p.type]!;
    return (base: number) => read(view, base + p.offset);
  };
  const x = get('x')!, y = get('y')!, z = get('z')!;
  const sc = [get('scale_0'), get('scale_1'), get('scale_2')];
  const rot = [get('rot_0'), get('rot_1'), get('rot_2'), get('rot_3')];
  const dc = [get('f_dc_0'), get('f_dc_1'), get('f_dc_2')];
  const rgb = [get('red'), get('green'), get('blue')];
  const op = get('opacity');
  const gauss = sc.every(Boolean) && rot.every(Boolean);
  const d = allocSplats(h.count);
  for (let i = 0; i < h.count; i++) {
    if (i % CHUNK === 0 && i) {
      opts.onProgress?.(i / h.count);
      await breathe();
      checkAborted(opts.signal);
    }
    const b = h.dataStart + i * h.stride;
    d.positions[i * 3] = x(b);
    d.positions[i * 3 + 1] = y(b);
    d.positions[i * 3 + 2] = z(b);
    if (gauss) {
      for (let k = 0; k < 3; k++) d.scales[i * 3 + k] = Math.exp(sc[k]!(b));
      // rot_0..3 are w, x, y, z
      const w = rot[0]!(b), qx = rot[1]!(b), qy = rot[2]!(b), qz = rot[3]!(b);
      const n = Math.hypot(w, qx, qy, qz) || 1;
      d.rotations[i * 4] = qx / n;
      d.rotations[i * 4 + 1] = qy / n;
      d.rotations[i * 4 + 2] = qz / n;
      d.rotations[i * 4 + 3] = w / n;
    } else {
      // A point cloud: small round splats, 2 cm.
      d.scales.fill(0.02, i * 3, i * 3 + 3);
      d.rotations[i * 4 + 3] = 1;
    }
    for (let k = 0; k < 3; k++) d.colors[i * 4 + k] = dc[k] ? clamp255((0.5 + SH_C0 * dc[k]!(b)) * 255) : rgb[k] ? clamp255(rgb[k]!(b)) : 200;
    d.colors[i * 4 + 3] = op ? clamp255(sigmoid(op(b)) * 255) : 255;
  }
  opts.onProgress?.(1);
  return d;
}

/** Read a .splat file (32 bytes a splat: position, scale, colour and opacity, rotation). */
export async function decodeSplat(bytes: Uint8Array, opts: DecodeOptions = {}): Promise<SplatData> {
  if (bytes.length % 32 !== 0) throw new SplatFileError(`splat .splat: the file has ${bytes.length} bytes, not a whole number of 32-byte splats; it is cut short or not a .splat file`);
  const count = bytes.length / 32;
  checkCount(count, opts, '.splat');
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const d = allocSplats(count);
  for (let i = 0; i < count; i++) {
    if (i % CHUNK === 0 && i) {
      opts.onProgress?.(i / count);
      await breathe();
      checkAborted(opts.signal);
    }
    const b = i * 32;
    for (let k = 0; k < 3; k++) {
      d.positions[i * 3 + k] = view.getFloat32(b + k * 4, true);
      d.scales[i * 3 + k] = view.getFloat32(b + 12 + k * 4, true);
    }
    for (let k = 0; k < 4; k++) d.colors[i * 4 + k] = bytes[b + 24 + k]!;
    // stored w, x, y, z as (q * 128 + 128)
    const w = (bytes[b + 28]! - 128) / 128, qx = (bytes[b + 29]! - 128) / 128, qy = (bytes[b + 30]! - 128) / 128, qz = (bytes[b + 31]! - 128) / 128;
    const n = Math.hypot(w, qx, qy, qz) || 1;
    d.rotations[i * 4] = qx / n;
    d.rotations[i * 4 + 1] = qy / n;
    d.rotations[i * 4 + 2] = qz / n;
    d.rotations[i * 4 + 3] = w / n;
  }
  opts.onProgress?.(1);
  return d;
}

/**
 * Write splats as a binary 3DGS .ply (no view-dependent colour) or as a
 * .splat file. Used for the invented test hall; any splat viewer reads both.
 */
export function encodeSplatFile(data: SplatData, format: 'ply' | 'splat'): Uint8Array {
  const d = checkSplatData(data);
  const n = d.count;
  if (format === 'splat') {
    const out = new Uint8Array(n * 32);
    const v = new DataView(out.buffer);
    for (let i = 0; i < n; i++) {
      const b = i * 32;
      for (let k = 0; k < 3; k++) {
        v.setFloat32(b + k * 4, d.positions[i * 3 + k]!, true);
        v.setFloat32(b + 12 + k * 4, d.scales[i * 3 + k]!, true);
      }
      for (let k = 0; k < 4; k++) out[b + 24 + k] = d.colors[i * 4 + k]!;
      const q = [d.rotations[i * 4 + 3]!, d.rotations[i * 4]!, d.rotations[i * 4 + 1]!, d.rotations[i * 4 + 2]!];
      for (let k = 0; k < 4; k++) out[b + 28 + k] = Math.max(0, Math.min(255, Math.round(q[k]! * 128 + 128)));
    }
    return out;
  }
  if (format !== 'ply') throw new TypeError(`encodeSplatFile: format must be "ply" or "splat", got ${JSON.stringify(format)}`);
  const props = ['x', 'y', 'z', 'f_dc_0', 'f_dc_1', 'f_dc_2', 'opacity', 'scale_0', 'scale_1', 'scale_2', 'rot_0', 'rot_1', 'rot_2', 'rot_3'];
  const header = `ply\nformat binary_little_endian 1.0\nelement vertex ${n}\n${props.map((p) => `property float ${p}\n`).join('')}end_header\n`;
  const head = new TextEncoder().encode(header);
  const out = new Uint8Array(head.length + n * props.length * 4);
  out.set(head);
  const v = new DataView(out.buffer, head.length);
  const logit = (a: number) => {
    const p = Math.min(Math.max(a / 255, 1e-4), 1 - 1e-4);
    return Math.log(p / (1 - p));
  };
  for (let i = 0; i < n; i++) {
    const vals = [
      d.positions[i * 3]!, d.positions[i * 3 + 1]!, d.positions[i * 3 + 2]!,
      (d.colors[i * 4]! / 255 - 0.5) / SH_C0, (d.colors[i * 4 + 1]! / 255 - 0.5) / SH_C0, (d.colors[i * 4 + 2]! / 255 - 0.5) / SH_C0,
      logit(d.colors[i * 4 + 3]!),
      Math.log(Math.max(d.scales[i * 3]!, 1e-9)), Math.log(Math.max(d.scales[i * 3 + 1]!, 1e-9)), Math.log(Math.max(d.scales[i * 3 + 2]!, 1e-9)),
      d.rotations[i * 4 + 3]!, d.rotations[i * 4]!, d.rotations[i * 4 + 1]!, d.rotations[i * 4 + 2]!,
    ];
    for (let k = 0; k < vals.length; k++) v.setFloat32((i * props.length + k) * 4, vals[k]!, true);
  }
  return out;
}

/** Options for the invented test hall. */
export interface SyntheticHallOptions {
  /** Inside length along x, metres. Default 40. */
  width?: number;
  /** Inside depth along z, metres. Default 24. */
  depth?: number;
  /** Wall height, metres. Default 8. */
  height?: number;
  /** Column grid spacing, metres. Default 8 (columns stand inside on that grid). */
  columnSpacing?: number;
  /** About how many splats to make. Default 6,000. */
  splats?: number;
  /** Seed for the jitter (same seed, same hall). Default 1. */
  seed?: number;
}

/** The invented hall: its splats in layout coordinates (y up, the floor's corner at the origin) and its column feet. */
export interface SyntheticHall {
  splats: SplatData;
  /** The foot of each column (y = 0), in layout coordinates. */
  columns: [number, number, number][];
  /** The inside corners of the floor, in layout coordinates. */
  corners: [number, number, number][];
  width: number;
  depth: number;
  height: number;
}

/**
 * An invented hall made of splats: a concrete floor, four walls with a band
 * of colour, a ceiling and square columns, with a little seeded jitter. For
 * tests and examples: it stands in for a captured building, it is not one.
 */
export function syntheticHall(opts: SyntheticHallOptions = {}): SyntheticHall {
  const W = opts.width ?? 40, D = opts.depth ?? 24, H = opts.height ?? 8, G = opts.columnSpacing ?? 8;
  const target = opts.splats ?? 6000;
  for (const [k, v] of Object.entries({ width: W, depth: D, height: H, columnSpacing: G, splats: target }))
    if (!(typeof v === 'number' && Number.isFinite(v) && v > 0)) throw new RangeError(`syntheticHall: ${k} must be a number above 0, got ${JSON.stringify(v)}`);
  let seed = (opts.seed ?? 1) >>> 0 || 1;
  const rnd = () => {
    // mulberry32
    seed = (seed + 0x6d2b79f5) >>> 0;
    let t = seed;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const columns: [number, number, number][] = [];
  for (let x = G; x < W - 0.5; x += G) for (let z = G; z < D - 0.5; z += G) columns.push([x, 0, z]);
  const colSide = 0.5;
  // Areas, to share the splats out.
  const surfaces: { area: number; make: () => [number[], number[], number[]] }[] = [];
  const flat = (x: number, y: number, z: number, n: number[], c: number[]): [number[], number[], number[]] => [[x, y, z], n, c];
  const jitter = (s: number) => (rnd() - 0.5) * s;
  const grey = (base: number) => {
    const g = base + jitter(18);
    return [g, g, g + 4];
  };
  surfaces.push({ area: W * D, make: () => flat(rnd() * W, jitter(0.01), rnd() * D, [0, 1, 0], grey(150)) });
  surfaces.push({ area: W * D * 0.5, make: () => flat(rnd() * W, H + jitter(0.01), rnd() * D, [0, 1, 0], grey(215)) });
  const wallColour = (y: number) => (y < 1.2 ? [70, 90, 120] : grey(200));
  surfaces.push({ area: W * H, make: () => { const y = rnd() * H; return flat(rnd() * W, y, jitter(0.01), [0, 0, 1], wallColour(y)); } });
  surfaces.push({ area: W * H, make: () => { const y = rnd() * H; return flat(rnd() * W, y, D + jitter(0.01), [0, 0, 1], wallColour(y)); } });
  surfaces.push({ area: D * H, make: () => { const y = rnd() * H; return flat(jitter(0.01), y, rnd() * D, [1, 0, 0], wallColour(y)); } });
  surfaces.push({ area: D * H, make: () => { const y = rnd() * H; return flat(W + jitter(0.01), y, rnd() * D, [1, 0, 0], wallColour(y)); } });
  for (const [cx, , cz] of columns)
    surfaces.push({
      area: 4 * colSide * H * 1.5,
      make: () => {
        const side = Math.floor(rnd() * 4);
        const u = (rnd() - 0.5) * colSide;
        const y = rnd() * H;
        const h = colSide / 2;
        const [x, z, n] = side === 0 ? [cx - h, cz + u, [1, 0, 0]] : side === 1 ? [cx + h, cz + u, [1, 0, 0]] : side === 2 ? [cx + u, cz - h, [0, 0, 1]] : [cx + u, cz + h, [0, 0, 1]];
        return flat(x!, y, z as number, n as number[], [200, 150 + jitter(20), 40]);
      },
    });
  const total = surfaces.reduce((a, s) => a + s.area, 0);
  const counts = surfaces.map((s) => Math.max(8, Math.round((s.area / total) * target)));
  const n = counts.reduce((a, b) => a + b, 0);
  const d = allocSplats(n);
  let i = 0;
  for (const [si, s] of surfaces.entries())
    for (let k = 0; k < counts[si]!; k++, i++) {
      const [p, normal, c] = s.make();
      d.positions.set(p, i * 3);
      // Flat discs lying in the surface: thin along its normal.
      const big = 0.12 + rnd() * 0.1;
      const sc = normal[0] ? [0.004, big, big] : normal[1] ? [big, 0.004, big] : [big, big, 0.004];
      d.scales.set(sc, i * 3);
      d.rotations[i * 4 + 3] = 1;
      d.colors.set([clamp255(c[0]!), clamp255(c[1]!), clamp255(c[2]!), 230], i * 4);
    }
  return { splats: d, columns, corners: [[0, 0, 0], [W, 0, 0], [W, 0, D], [0, 0, D]], width: W, depth: D, height: H };
}

/** Move every splat by a transform (centres, orientations and sizes), into a new SplatData. */
export function transformSplats(data: SplatData, t: { scale: number; rotation: [number, number, number, number]; translation: [number, number, number] }): SplatData {
  const d = checkSplatData(data);
  const out = allocSplats(d.count);
  out.colors.set(d.colors);
  const [qx, qy, qz, qw] = t.rotation;
  for (let i = 0; i < d.count; i++) {
    const px = d.positions[i * 3]!, py = d.positions[i * 3 + 1]!, pz = d.positions[i * 3 + 2]!;
    const tx = 2 * (qy * pz - qz * py), ty = 2 * (qz * px - qx * pz), tz = 2 * (qx * py - qy * px);
    out.positions[i * 3] = t.scale * (px + qw * tx + (qy * tz - qz * ty)) + t.translation[0];
    out.positions[i * 3 + 1] = t.scale * (py + qw * ty + (qz * tx - qx * tz)) + t.translation[1];
    out.positions[i * 3 + 2] = t.scale * (pz + qw * tz + (qx * ty - qy * tx)) + t.translation[2];
    for (let k = 0; k < 3; k++) out.scales[i * 3 + k] = d.scales[i * 3 + k]! * t.scale;
    // q_out = t.rotation * q
    const bx = d.rotations[i * 4]!, by = d.rotations[i * 4 + 1]!, bz = d.rotations[i * 4 + 2]!, bw = d.rotations[i * 4 + 3]!;
    out.rotations[i * 4] = qw * bx + qx * bw + qy * bz - qz * by;
    out.rotations[i * 4 + 1] = qw * by - qx * bz + qy * bw + qz * bx;
    out.rotations[i * 4 + 2] = qw * bz + qx * by - qy * bx + qz * bw;
    out.rotations[i * 4 + 3] = qw * bw - qx * bx - qy * by - qz * bz;
  }
  return out;
}
