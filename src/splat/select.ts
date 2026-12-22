// Which splats to show: the crop box (in layout coordinates, after the
// alignment) and the performance caps (a most-splats limit and an optional
// decimation), chosen the same way every time. No three.js.
import { type SplatPoint, type SplatTransform, IDENTITY_TRANSFORM, checkTransform } from './align.js';
import { type SplatData, breathe, checkAborted, checkSplatData } from './data.js';

/** An axis-aligned box in layout coordinates (y up, metres): splats outside it are not shown. */
export interface CropBox {
  min: SplatPoint;
  max: SplatPoint;
}

/** Default most splats shown at once (about what a laptop's integrated graphics keeps at a usable frame rate). */
export const DEFAULT_MAX_SPLATS = 1_500_000;
/** The largest `maxSplats` accepted. */
export const MAX_SPLATS_LIMIT = 16_000_000;

export interface SelectOptions {
  /** Splat to layout; default none (the identity). */
  transform?: SplatTransform;
  /** Keep only splats whose centre (moved into the layout) is inside this box. */
  crop?: CropBox | null;
  /** Show at most this many splats (default 1,500,000). Over it, the least visible are dropped. */
  maxSplats?: number;
  /** Keep this fraction of the splats left after cropping, 0 < decimate <= 1 (default 1). The least visible go first. */
  decimate?: number;
  signal?: AbortSignal;
  onProgress?: (fraction: number) => void;
}

/** What `selectSplats` kept: the indices into the source, in source order, and the counts at each step. */
export interface Selection {
  indices: Uint32Array;
  /** Splats in the source. */
  total: number;
  /** Splats inside the crop box. */
  inCrop: number;
  /** Splats kept (`indices.length`). */
  kept: number;
  /** True when `maxSplats` or `decimate` dropped some. */
  capped: boolean;
}

const finite = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

/** Check a crop box; throws naming the problem. */
export function checkCrop(c: unknown, where = 'crop'): CropBox {
  const b = c as Partial<CropBox> | null;
  if (!b || typeof b !== 'object') throw new TypeError(`${where} must be { min: [x, y, z], max: [x, y, z] } in layout metres`);
  for (const k of ['min', 'max'] as const) {
    const p = b[k];
    if (!Array.isArray(p) || p.length !== 3 || !p.every(finite)) throw new TypeError(`${where}.${k} must be [x, y, z] with three finite numbers, got ${JSON.stringify(p)}`);
  }
  for (let i = 0; i < 3; i++)
    if (!(b.min![i]! < b.max![i]!)) throw new RangeError(`${where}: min.${'xyz'[i]} (${b.min![i]}) must be below max.${'xyz'[i]} (${b.max![i]})`);
  return { min: [...b.min!] as SplatPoint, max: [...b.max!] as SplatPoint };
}

/** Check the caps; throws naming the bad one. */
export function checkCaps(maxSplats: unknown, decimate: unknown): { maxSplats: number; decimate: number } {
  const m = maxSplats ?? DEFAULT_MAX_SPLATS;
  if (!Number.isInteger(m) || (m as number) < 1 || (m as number) > MAX_SPLATS_LIMIT) throw new RangeError(`splat: maxSplats must be a whole number from 1 to ${MAX_SPLATS_LIMIT.toLocaleString('en')}, got ${JSON.stringify(maxSplats)}`);
  const d = decimate ?? 1;
  if (!finite(d) || d <= 0 || d > 1) throw new RangeError(`splat: decimate must be a fraction above 0 and at most 1 (the share of splats kept), got ${JSON.stringify(decimate)}`);
  return { maxSplats: m as number, decimate: d };
}

/**
 * How much a splat shows: its opacity times its area (the product of its two
 * largest sizes). Small, faint splats go first when a cap drops some.
 */
export function splatWeight(d: SplatData, i: number): number {
  const a = d.scales[i * 3]!, b = d.scales[i * 3 + 1]!, c = d.scales[i * 3 + 2]!;
  const lo = Math.min(a, b, c);
  return (d.colors[i * 4 + 3]! / 255) * ((a * b * c) / (lo || 1e-12));
}

/**
 * The splats to show: those inside the crop box, then, over the cap, the most
 * visible ones (see `splatWeight`; ties go to the lower index). The result is
 * the same for the same input. Runs in chunks so a page stays responsive and
 * a cancel (signal) is seen.
 */
export async function selectSplats(data: SplatData, opts: SelectOptions = {}): Promise<Selection> {
  const d = checkSplatData(data);
  const t = opts.transform ? checkTransform(opts.transform) : IDENTITY_TRANSFORM;
  const crop = opts.crop ? checkCrop(opts.crop) : null;
  const { maxSplats, decimate } = checkCaps(opts.maxSplats, opts.decimate);
  const n = d.count;
  const inside = new Uint32Array(n);
  let m = 0;
  const [qx, qy, qz, qw] = t.rotation;
  const [ox, oy, oz] = t.translation;
  const s = t.scale;
  for (let i = 0; i < n; i++) {
    if (i % 200_000 === 0 && i) {
      opts.onProgress?.((0.5 * i) / n);
      await breathe();
      checkAborted(opts.signal);
    }
    if (crop) {
      const px = d.positions[i * 3]!, py = d.positions[i * 3 + 1]!, pz = d.positions[i * 3 + 2]!;
      const tx = 2 * (qy * pz - qz * py), ty = 2 * (qz * px - qx * pz), tz = 2 * (qx * py - qy * px);
      const x = s * (px + qw * tx + (qy * tz - qz * ty)) + ox;
      const y = s * (py + qw * ty + (qz * tx - qx * tz)) + oy;
      const z = s * (pz + qw * tz + (qx * ty - qy * tx)) + oz;
      if (x < crop.min[0] || x > crop.max[0] || y < crop.min[1] || y > crop.max[1] || z < crop.min[2] || z > crop.max[2]) continue;
    }
    inside[m++] = i;
  }
  const target = Math.min(maxSplats, Math.max(1, Math.round(m * decimate)));
  if (m <= target) {
    opts.onProgress?.(1);
    return { indices: inside.slice(0, m), total: n, inCrop: m, kept: m, capped: false };
  }
  // Keep the `target` heaviest. A histogram of log weights finds the cut in
  // two passes (no sort of millions of numbers); the bin on the cut is filled
  // in index order.
  const BINS = 4096;
  const logs = new Float32Array(m);
  let lo = Infinity, hi = -Infinity;
  for (let k = 0; k < m; k++) {
    const v = Math.log(splatWeight(d, inside[k]!) + 1e-30);
    logs[k] = v;
    if (v < lo) lo = v;
    if (v > hi) hi = v;
  }
  checkAborted(opts.signal);
  opts.onProgress?.(0.75);
  const span = hi - lo || 1;
  const bin = (v: number) => Math.min(BINS - 1, Math.floor(((v - lo) / span) * BINS));
  const hist = new Uint32Array(BINS);
  for (let k = 0; k < m; k++) hist[bin(logs[k]!)]!++;
  let cut = BINS - 1;
  let above = 0;
  while (cut > 0 && above + hist[cut]! < target) above += hist[cut--]!;
  let room = target - above; // how many of the cut bin are kept
  const out = new Uint32Array(target);
  let o = 0;
  for (let k = 0; k < m; k++) {
    const b = bin(logs[k]!);
    if (b > cut) out[o++] = inside[k]!;
    else if (b === cut && room > 0) {
      out[o++] = inside[k]!;
      room--;
    }
  }
  opts.onProgress?.(1);
  return { indices: out, total: n, inCrop: m, kept: target, capped: true };
}
