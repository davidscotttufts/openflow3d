// Pure helpers for the ID render pass: colour ids, masks, COCO annotations.
// No WebGL here, so they run (and are tested) in Node.

import { assertKnownKeys } from '../core/keys.js';

/** Colour of id `n` (0 … 2^24 − 2) in the ID pass: n + 1, so black is "nothing". */
export function idColour(n: number): [number, number, number] {
  const v = n + 1;
  if (!(Number.isInteger(n) && v >= 1 && v < 1 << 24)) throw new Error(`idColour: id ${n} must be a whole number from 0 to ${(1 << 24) - 2}`);
  return [(v >> 16) & 255, (v >> 8) & 255, v & 255];
}

/** The id a pixel's colour encodes, or −1 for background. */
export function idOf(r: number, g: number, b: number): number {
  return ((r << 16) | (g << 8) | b) - 1;
}

/** One object found in an ID image. */
export interface MaskRegion {
  id: number;
  /** Visible pixels. */
  area: number;
  /** COCO box [x, y, width, height] in pixels, top-left origin. */
  bbox: [number, number, number, number];
  /** COCO uncompressed RLE of the visible mask (column-major, starting with background). */
  rle: { size: [number, number]; counts: number[] };
}

/**
 * Find every id in an RGBA ID image. `bottomUp` for WebGL's readPixels order
 * (first row at the bottom). Regions are sorted by id.
 */
export function regionsFromIds(pixels: Uint8Array, width: number, height: number, opts: { bottomUp?: boolean; minArea?: number } = {}): MaskRegion[] {
  if (!opts || typeof opts !== 'object') throw new Error('regionsFromIds: options must be an object { bottomUp, minArea }');
  assertKnownKeys(opts, ['bottomUp', 'minArea'], 'regionsFromIds');
  if (opts.minArea !== undefined && !(typeof opts.minArea === 'number' && opts.minArea >= 0 && Number.isFinite(opts.minArea))) throw new Error(`regionsFromIds: minArea must be a number of pixels, 0 or more, got ${String(opts.minArea)}`);
  if (opts.bottomUp !== undefined && typeof opts.bottomUp !== 'boolean') throw new Error(`regionsFromIds: bottomUp must be true or false, got ${String(opts.bottomUp)}`);
  if (!(Number.isInteger(width) && width > 0 && Number.isInteger(height) && height > 0)) throw new Error(`regionsFromIds: width and height must be whole numbers > 0, not ${width} × ${height}`);
  if (!pixels || typeof pixels.length !== 'number' || pixels.length < width * height * 4)
    throw new Error(`regionsFromIds: the buffer has ${pixels?.length ?? 0} bytes but ${width} × ${height} RGBA pixels need ${width * height * 4}`);
  const ids = new Int32Array(width * height);
  const stats = new Map<number, { area: number; x0: number; y0: number; x1: number; y1: number }>();
  for (let y = 0; y < height; y++) {
    const row = opts.bottomUp ? height - 1 - y : y;
    for (let x = 0; x < width; x++) {
      const p = (row * width + x) * 4;
      const id = idOf(pixels[p]!, pixels[p + 1]!, pixels[p + 2]!);
      ids[y * width + x] = id;
      if (id < 0) continue;
      const s = stats.get(id);
      if (!s) stats.set(id, { area: 1, x0: x, y0: y, x1: x, y1: y });
      else {
        s.area++;
        if (x < s.x0) s.x0 = x;
        if (x > s.x1) s.x1 = x;
        if (y < s.y0) s.y0 = y;
        if (y > s.y1) s.y1 = y;
      }
    }
  }
  // Column-major runs of every id in one pass over the image: each id's counts
  // alternate background / foreground, starting with a background run.
  const runs = new Map<number, { counts: number[]; end: number; start: number }>();
  for (const id of stats.keys()) runs.set(id, { counts: [], end: 0, start: 0 });
  const total = width * height;
  let prev = -1;
  for (let x = 0, k = 0; x < width; x++)
    for (let y = 0; y < height; y++, k++) {
      const cur = ids[y * width + x]!;
      if (cur === prev) continue;
      if (prev >= 0) {
        const r = runs.get(prev)!;
        r.counts.push(k - r.start);
        r.end = k;
      }
      if (cur >= 0) {
        const r = runs.get(cur)!;
        r.counts.push(k - r.end);
        r.start = k;
      }
      prev = cur;
    }
  if (prev >= 0) {
    const r = runs.get(prev)!;
    r.counts.push(total - r.start);
    r.end = total;
  }
  const out: MaskRegion[] = [];
  for (const [id, s] of [...stats].sort((a, b) => a[0] - b[0])) {
    if (s.area < (opts.minArea ?? 1)) continue;
    const r = runs.get(id)!;
    if (r.end < total) r.counts.push(total - r.end);
    out.push({ id, area: s.area, bbox: [s.x0, s.y0, s.x1 - s.x0 + 1, s.y1 - s.y0 + 1], rle: { size: [height, width], counts: r.counts } });
  }
  return out;
}

/** One labelled frame for a COCO dataset. */
export interface LabelledFrame {
  file: string;
  width: number;
  height: number;
  /** Visible objects with their category (e.g. the load kind) and any extra fields. */
  objects: (MaskRegion & { category: string; extra?: Record<string, unknown> })[];
}

/** The COCO detection format (images, annotations, categories). */
export interface CocoDataset {
  info: { description: string; version: string };
  images: { id: number; file_name: string; width: number; height: number }[];
  annotations: { id: number; image_id: number; category_id: number; bbox: number[]; area: number; iscrowd: 0; segmentation: { size: [number, number]; counts: number[] }; attributes?: Record<string, unknown> }[];
  categories: { id: number; name: string }[];
}

/** Assemble frames into a COCO dataset; categories are numbered in name order. */
export function cocoDataset(frames: readonly LabelledFrame[], description = 'openflow3d synthetic data'): CocoDataset {
  if (!Array.isArray(frames as unknown)) throw new Error('cocoDataset: frames must be a list of { file, width, height, objects }');
  frames.forEach((f, i) => {
    if (!f || typeof f !== 'object') throw new Error(`cocoDataset: frames[${i}] must be an object { file, width, height, objects }`);
    if (typeof f.file !== 'string' || !f.file) throw new Error(`cocoDataset: frames[${i}].file must be a file name`);
    const first = frames.findIndex((g) => g?.file === f.file);
    if (first < i) throw new Error(`cocoDataset: frames[${i}].file "${f.file}" is also frames[${first}].file (each image needs its own file name)`);
    for (const k of ['width', 'height'] as const)
      if (!(Number.isInteger(f[k]) && f[k] > 0)) throw new Error(`cocoDataset: frames[${i}].${k} must be a whole number of pixels greater than 0, got ${String(f[k])}`);
    if (!Array.isArray(f.objects as unknown)) throw new Error(`cocoDataset: frames[${i}].objects must be a list (renderIdPass(...).labels)`);
    (f.objects as unknown[]).forEach((o, j) => {
      if (!o || typeof o !== 'object' || typeof (o as { category?: unknown }).category !== 'string') throw new Error(`cocoDataset: frames[${i}].objects[${j}] must be a labelled object with a category`);
    });
  });
  const names = [...new Set(frames.flatMap((f) => f.objects.map((o) => o.category)))].sort();
  const cat = new Map(names.map((n, i) => [n, i + 1]));
  let ann = 1;
  return {
    info: { description, version: '1.0' },
    images: frames.map((f, i) => ({ id: i + 1, file_name: f.file, width: f.width, height: f.height })),
    annotations: frames.flatMap((f, i) =>
      f.objects.map((o) => ({
        id: ann++,
        image_id: i + 1,
        category_id: cat.get(o.category)!,
        bbox: o.bbox,
        area: o.area,
        iscrowd: 0 as const,
        segmentation: o.rle,
        ...(o.extra ? { attributes: o.extra } : {}),
      })),
    ),
    categories: names.map((name, i) => ({ id: i + 1, name })),
  };
}
