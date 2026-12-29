// Pure encoders for synthetic data: COCO compressed RLE, PNG (8- and 16-bit),
// depth quantising and the depth packing the GPU depth pass writes, and the
// pixel area of a projected box (for visibility). No WebGL and no three.js, so
// they run (and are tested) in Node.

import { assertKnownKeys } from '../core/keys.js';

/** A COCO run-length mask. `counts` is a list (uncompressed) or a string (compressed, as pycocotools writes it). */
export interface CocoRle {
  /** [height, width] in pixels. */
  size: [number, number];
  counts: number[] | string;
}

const isCount = (n: unknown): n is number => typeof n === 'number' && Number.isInteger(n) && n >= 0 && n < 2 ** 31;

/**
 * COCO's compressed form of run-length counts (pycocotools `rleToString`):
 * each count from the third on is stored as the difference from the count two
 * before, in 5-bit groups with a continuation bit, as characters from '0'.
 */
export function rleCompress(counts: readonly number[]): string {
  if (!Array.isArray(counts as unknown)) throw new Error('rleCompress: counts must be a list of run lengths (whole numbers, 0 or more)');
  let s = '';
  counts.forEach((c, i) => {
    if (!isCount(c)) throw new Error(`rleCompress: counts[${i}] must be a whole number from 0 to 2^31 − 1, got ${String(c)}`);
    let x = i > 2 ? c - counts[i - 2]! : c;
    let more = true;
    while (more) {
      let ch = x & 0x1f;
      x >>= 5; // arithmetic shift: negative differences end at −1
      more = ch & 0x10 ? x !== -1 : x !== 0;
      if (more) ch |= 0x20;
      s += String.fromCharCode(ch + 48);
    }
  });
  return s;
}

/** Run-length counts back from COCO's compressed string (pycocotools `rleFrString`). */
export function rleDecompress(s: string): number[] {
  if (typeof s !== 'string') throw new Error(`rleDecompress: expected a compressed COCO RLE string, got ${typeof s}`);
  const counts: number[] = [];
  let p = 0;
  while (p < s.length) {
    let x = 0;
    let k = 0;
    let more = true;
    while (more) {
      if (p >= s.length) throw new Error('rleDecompress: the string ends in the middle of a count');
      const c = s.charCodeAt(p) - 48;
      if (c < 0 || c > 63) throw new Error(`rleDecompress: character ${JSON.stringify(s[p])} at ${p} is not part of a COCO RLE string`);
      x += (c & 0x1f) * 2 ** (5 * k);
      more = (c & 0x20) !== 0;
      p++;
      k++;
      if (!more && c & 0x10) x -= 2 ** (5 * k);
    }
    if (counts.length > 2) x += counts[counts.length - 2]!;
    if (!isCount(x)) throw new Error(`rleDecompress: count ${counts.length} decodes to ${x}, not a run length`);
    counts.push(x);
  }
  return counts;
}

function checkRle(rle: CocoRle, where: string): { h: number; w: number; counts: number[] } {
  if (!rle || typeof rle !== 'object' || !Array.isArray(rle.size) || rle.size.length !== 2) throw new Error(`${where}: expected a COCO RLE { size: [height, width], counts }`);
  const [h, w] = rle.size;
  if (!(Number.isInteger(h) && h > 0 && Number.isInteger(w) && w > 0)) throw new Error(`${where}: size must be [height, width] in whole pixels > 0, got ${JSON.stringify(rle.size)}`);
  const counts = typeof rle.counts === 'string' ? rleDecompress(rle.counts) : rle.counts;
  if (!Array.isArray(counts)) throw new Error(`${where}: counts must be a list or a compressed string`);
  let total = 0;
  counts.forEach((c, i) => {
    if (!isCount(c)) throw new Error(`${where}: counts[${i}] must be a whole number, 0 or more, got ${String(c)}`);
    total += c;
  });
  if (total !== h * w) throw new Error(`${where}: the counts add up to ${total} pixels but the mask is ${h} × ${w} = ${h * w}`);
  return { h, w, counts };
}

/**
 * A mask (row-major, top row first, any non-zero byte is "in") as a COCO
 * compressed RLE. COCO runs go down the columns, starting with a background run.
 */
export function rleFromMask(mask: Uint8Array, width: number, height: number): CocoRle & { counts: string } {
  if (!(Number.isInteger(width) && width > 0 && Number.isInteger(height) && height > 0)) throw new Error(`rleFromMask: width and height must be whole numbers > 0, not ${width} × ${height}`);
  if (!(mask instanceof Uint8Array) || mask.length !== width * height) throw new Error(`rleFromMask: the mask must be a Uint8Array of ${width} × ${height} = ${width * height} bytes, got ${mask instanceof Uint8Array ? mask.length : typeof mask}`);
  const counts: number[] = [];
  let on = 0;
  let run = 0;
  for (let x = 0; x < width; x++)
    for (let y = 0; y < height; y++) {
      const v = mask[y * width + x] ? 1 : 0;
      if (v === on) run++;
      else {
        counts.push(run);
        on = v;
        run = 1;
      }
    }
  counts.push(run);
  return { size: [height, width], counts: rleCompress(counts) };
}

/** A COCO RLE (compressed or not) as a mask: row-major, top row first, 1 = in. */
export function maskFromRle(rle: CocoRle): Uint8Array {
  const { h, w, counts } = checkRle(rle, 'maskFromRle');
  const mask = new Uint8Array(h * w);
  let k = 0;
  counts.forEach((n, i) => {
    if (i % 2) for (let j = k; j < k + n; j++) mask[(j % h) * w + Math.floor(j / h)] = 1;
    k += n;
  });
  return mask;
}

/** Pixels inside a COCO RLE (compressed or not). */
export function rleArea(rle: CocoRle): number {
  return checkRle(rle, 'rleArea').counts.reduce((a, n, i) => (i % 2 ? a + n : a), 0);
}

// ------------------------------------------------------------------ PNG

/** An image for `encodePng`: rows top first, samples interleaved. 16-bit images take a Uint16Array. */
export interface PngImage {
  width: number;
  height: number;
  /** 1 grey, 3 RGB, 4 RGBA. */
  channels: 1 | 3 | 4;
  bitDepth: 8 | 16;
  data: Uint8Array | Uint16Array;
}

let crcTable: Uint32Array | null = null;
function crc32(bytes: Uint8Array, start: number, end: number): number {
  if (!crcTable) {
    crcTable = new Uint32Array(256);
    for (let n = 0; n < 256; n++) {
      let c = n;
      for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      crcTable[n] = c >>> 0;
    }
  }
  let c = 0xffffffff;
  for (let i = start; i < end; i++) c = crcTable[(c ^ bytes[i]!) & 0xff]! ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

/** zlib `deflateSync` from Node (level 9), found at run time so this module still loads in a browser. */
function nodeDeflate(data: Uint8Array): Uint8Array {
  const g = globalThis as { process?: { getBuiltinModule?: (m: string) => unknown } };
  const zlib = g.process?.getBuiltinModule?.('node:zlib') as { deflateSync(d: Uint8Array, o: { level: number }): Uint8Array } | undefined;
  if (!zlib) throw new Error('encodePng: needs Node 20.16 or newer (node:zlib through process.getBuiltinModule); in a browser pass { deflate } (a zlib-format compressor)');
  return zlib.deflateSync(data, { level: 9 });
}

/** A zlib-format compressor for `encodePngAsync` and `synthFrameFilesAsync`: it may give the bytes or a promise of them. */
export type AsyncDeflate = (data: Uint8Array) => Uint8Array | Promise<Uint8Array>;

function checkDeflateOpts(opts: unknown, who: string): void {
  if (!opts || typeof opts !== 'object') throw new Error(`${who}: options must be an object { deflate }`);
  assertKnownKeys(opts as Record<string, unknown>, ['deflate'], who);
  const d = (opts as { deflate?: unknown }).deflate;
  if (d !== undefined && typeof d !== 'function') throw new Error(`${who}: deflate must be a function from bytes to zlib-compressed bytes`);
}

/** The image checked and laid out as PNG scanlines (a filter byte, then the row), ready to compress. */
function pngScanlines(image: PngImage, who: string): Uint8Array {
  if (!image || typeof image !== 'object') throw new Error(`${who}: expected an image { width, height, channels, bitDepth, data }`);
  const { width, height, channels, bitDepth, data } = image;
  if (!(Number.isInteger(width) && width > 0 && Number.isInteger(height) && height > 0)) throw new Error(`${who}: width and height must be whole numbers > 0, not ${width} × ${height}`);
  if (channels !== 1 && channels !== 3 && channels !== 4) throw new Error(`${who}: channels must be 1 (grey), 3 (RGB) or 4 (RGBA), got ${String(channels)}`);
  if (bitDepth !== 8 && bitDepth !== 16) throw new Error(`${who}: bitDepth must be 8 or 16, got ${String(bitDepth)}`);
  const n = width * height * channels;
  if (bitDepth === 8 && !(data instanceof Uint8Array)) throw new Error(`${who}: an 8-bit image needs a Uint8Array`);
  if (bitDepth === 16 && !(data instanceof Uint16Array)) throw new Error(`${who}: a 16-bit image needs a Uint16Array`);
  if (data.length !== n) throw new Error(`${who}: ${width} × ${height} × ${channels} needs ${n} samples, the data has ${data.length}`);
  const bps = bitDepth / 8;
  const row = width * channels * bps;
  const raw = new Uint8Array((row + 1) * height);
  for (let y = 0; y < height; y++) {
    const o = y * (row + 1) + 1; // filter byte 0 (none) first
    if (bitDepth === 8) raw.set((data as Uint8Array).subarray(y * width * channels, (y + 1) * width * channels), o);
    else
      for (let i = 0, s = y * width * channels; i < width * channels; i++, s++) {
        const v = data[s]!;
        raw[o + 2 * i] = v >>> 8; // PNG samples are big-endian
        raw[o + 2 * i + 1] = v & 255;
      }
  }
  return raw;
}

/** The PNG file around compressed scanlines. */
function pngFile(image: PngImage, packed: unknown, who: string): Uint8Array {
  if (!ArrayBuffer.isView(packed)) throw new Error(`${who}: deflate must return a Uint8Array`);
  const { width, height, channels, bitDepth } = image;
  const idat = new Uint8Array(packed.buffer, packed.byteOffset, packed.byteLength);
  const colourType = channels === 1 ? 0 : channels === 3 ? 2 : 6;
  const ihdr = new Uint8Array(13);
  const dv = new DataView(ihdr.buffer);
  dv.setUint32(0, width);
  dv.setUint32(4, height);
  ihdr.set([bitDepth, colourType, 0, 0, 0], 8);
  const chunks: [string, Uint8Array][] = [['IHDR', ihdr], ['IDAT', idat], ['IEND', new Uint8Array(0)]];
  const out = new Uint8Array(8 + chunks.reduce((a, [, d]) => a + 12 + d.length, 0));
  out.set([137, 80, 78, 71, 13, 10, 26, 10]);
  const ov = new DataView(out.buffer);
  let p = 8;
  for (const [type, d] of chunks) {
    ov.setUint32(p, d.length);
    for (let i = 0; i < 4; i++) out[p + 4 + i] = type.charCodeAt(i);
    out.set(d, p + 8);
    ov.setUint32(p + 8 + d.length, crc32(out, p + 4, p + 8 + d.length));
    p += 12 + d.length;
  }
  return out;
}

/**
 * Encode an image as PNG: 8-bit or 16-bit grey, RGB or RGBA, no filtering, one
 * IDAT chunk. Compressed with Node's zlib unless `deflate` (zlib format, as
 * `CompressionStream('deflate')` makes) is given. Same image, same bytes.
 * `deflate` must give the bytes at once; for one that gives a promise (a
 * browser's `CompressionStream`) use `encodePngAsync`.
 */
export function encodePng(image: PngImage, opts: { deflate?: (data: Uint8Array) => Uint8Array } = {}): Uint8Array {
  checkDeflateOpts(opts, 'encodePng');
  const raw = pngScanlines(image, 'encodePng');
  const packed = (opts.deflate ?? nodeDeflate)(raw);
  if (packed && typeof (packed as { then?: unknown }).then === 'function') throw new Error('encodePng: deflate returned a promise; use encodePngAsync for a compressor that works asynchronously');
  return pngFile(image, packed, 'encodePng');
}

/** zlib-format compression with the platform's `CompressionStream('deflate')`, or undefined where there is none. */
function streamDeflate(): AsyncDeflate | undefined {
  const CS = (globalThis as { CompressionStream?: new (format: string) => { readable: unknown; writable: unknown } }).CompressionStream;
  if (typeof CS !== 'function' || typeof Response !== 'function' || typeof Blob !== 'function') return undefined;
  return async (data) => {
    const stream = new Blob([data as BlobPart]).stream().pipeThrough(new CS('deflate') as unknown as ReadableWritablePair<Uint8Array, Uint8Array>);
    return new Uint8Array(await new Response(stream).arrayBuffer());
  };
}

/**
 * `encodePng` with a compressor that may work asynchronously: `deflate` may
 * return a promise. Without `deflate` it uses the platform's
 * `CompressionStream('deflate')` (browsers, Node 18+), else Node's zlib. The
 * same image and compressor give the same bytes; another compressor gives
 * other bytes of the same picture.
 */
export async function encodePngAsync(image: PngImage, opts: { deflate?: AsyncDeflate } = {}): Promise<Uint8Array> {
  checkDeflateOpts(opts, 'encodePngAsync');
  const raw = pngScanlines(image, 'encodePngAsync');
  const packed = await (opts.deflate ?? streamDeflate() ?? nodeDeflate)(raw);
  return pngFile(image, packed, 'encodePngAsync');
}

// ------------------------------------------------------------------ depth

/** Largest depth the GPU depth pass can write: 24 bits of millimetres. */
export const DEPTH_PASS_MAX_MM = 16_777_215;

/**
 * The bytes the depth pass shader writes for a depth in metres (the same sums
 * in JavaScript): whole millimetres in red, green and blue, most significant
 * first, alpha 255. A depth below 1 mm is written as 1 mm, since 0 means "nothing".
 * @internal used by tests and stub renderers; the shader is the real writer.
 */
export function packDepthMm(metres: number): [number, number, number, number] {
  const mm = Math.min(DEPTH_PASS_MAX_MM, Math.max(1, Math.floor(metres * 1000 + 0.5)));
  const r = Math.floor(mm / 65536);
  const g = Math.floor((mm - r * 65536) / 256);
  return [r, g, mm - r * 65536 - g * 256, 255];
}

/** Depth in metres (0 = nothing) from the depth pass's RGBA bytes, top row first. `bottomUp` for WebGL's readPixels order. */
export function depthFromPacked(pixels: Uint8Array, width: number, height: number, bottomUp = false): Float32Array {
  if (!(Number.isInteger(width) && width > 0 && Number.isInteger(height) && height > 0)) throw new Error(`depthFromPacked: width and height must be whole numbers > 0, not ${width} × ${height}`);
  if (!pixels || pixels.length < width * height * 4) throw new Error(`depthFromPacked: ${width} × ${height} RGBA pixels need ${width * height * 4} bytes, got ${pixels?.length ?? 0}`);
  const out = new Float32Array(width * height);
  for (let y = 0; y < height; y++) {
    const row = bottomUp ? height - 1 - y : y;
    for (let x = 0; x < width; x++) {
      const p = (row * width + x) * 4;
      out[y * width + x] = (pixels[p]! * 65536 + pixels[p + 1]! * 256 + pixels[p + 2]!) / 1000;
    }
  }
  return out;
}

/**
 * Depth in metres as 16-bit samples for a PNG: sample = round(depth / scale),
 * 0 stays "nothing", and depths beyond 65,535 × scale are written as 65,535
 * and counted in `clipped`. Read back as sample × scale metres.
 */
export function quantiseDepth(depth: Float32Array, scale = 0.001): { data: Uint16Array; clipped: number } {
  if (!(depth instanceof Float32Array)) throw new Error('quantiseDepth: depth must be a Float32Array of metres');
  if (!(typeof scale === 'number' && Number.isFinite(scale) && scale > 0)) throw new Error(`quantiseDepth: scale must be metres per step, a number > 0, got ${String(scale)}`);
  const data = new Uint16Array(depth.length);
  let clipped = 0;
  for (let i = 0; i < depth.length; i++) {
    const d = depth[i]!;
    if (!(d > 0)) continue;
    const q = Math.max(1, Math.round(d / scale));
    if (q > 65535) clipped++;
    data[i] = Math.min(65535, q);
  }
  return { data, clipped };
}

// ------------------------------------------------------------------ visibility

/** Convex hull of points (Andrew's monotone chain), counter-clockwise in y-down pixels. */
function hull(points: readonly (readonly [number, number])[]): [number, number][] {
  const p = [...points].map((q) => [q[0], q[1]] as [number, number]).sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  if (p.length < 3) return p;
  const cross = (o: [number, number], a: [number, number], b: [number, number]) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  const lo: [number, number][] = [];
  for (const q of p) {
    while (lo.length >= 2 && cross(lo[lo.length - 2]!, lo[lo.length - 1]!, q) <= 0) lo.pop();
    lo.push(q);
  }
  const up: [number, number][] = [];
  for (let i = p.length - 1; i >= 0; i--) {
    const q = p[i]!;
    while (up.length >= 2 && cross(up[up.length - 2]!, up[up.length - 1]!, q) <= 0) up.pop();
    up.push(q);
  }
  return lo.slice(0, -1).concat(up.slice(0, -1));
}

/**
 * The pixels a convex shape covers, from points on its outline in pixel
 * coordinates (x right, y down, the image's top-left corner at 0, 0): `inImage`
 * counts the pixel centres inside it and inside the image, as the GPU fills
 * them; `total` is its whole area, in or out of the image.
 * @internal used for visibility; exported for tests.
 */
export function silhouettePixels(points: readonly (readonly [number, number])[], width: number, height: number): { inImage: number; total: number } {
  const h = hull(points);
  if (h.length < 3) return { inImage: 0, total: 0 };
  let total = 0;
  for (let i = 0; i < h.length; i++) {
    const a = h[i]!;
    const b = h[(i + 1) % h.length]!;
    total += a[0] * b[1] - b[0] * a[1];
  }
  total = Math.abs(total) / 2;
  let inImage = 0;
  const ys = h.map((q) => q[1]);
  const y0 = Math.max(0, Math.ceil(Math.min(...ys) - 0.5));
  const y1 = Math.min(height - 1, Math.floor(Math.max(...ys) - 0.5));
  for (let y = y0; y <= y1; y++) {
    const yc = y + 0.5;
    let lo = Infinity;
    let hi = -Infinity;
    for (let i = 0; i < h.length; i++) {
      const a = h[i]!;
      const b = h[(i + 1) % h.length]!;
      if ((a[1] <= yc && b[1] >= yc) || (b[1] <= yc && a[1] >= yc)) {
        const x = a[1] === b[1] ? Math.min(a[0], b[0]) : a[0] + ((yc - a[1]) / (b[1] - a[1])) * (b[0] - a[0]);
        const x2 = a[1] === b[1] ? Math.max(a[0], b[0]) : x;
        lo = Math.min(lo, x);
        hi = Math.max(hi, x2);
      }
    }
    if (lo > hi) continue;
    const x0 = Math.max(0, Math.ceil(lo - 0.5));
    const x1 = Math.min(width - 1, Math.floor(hi - 0.5));
    if (x1 >= x0) inImage += x1 - x0 + 1;
  }
  return { inImage, total };
}
