// openflow3d/synth wave 2, the pure parts: COCO compressed RLE, masks from ID
// images, PNG, depth quantising and packing, silhouettes, and the randomiser.
import { describe, expect, it } from 'vitest';
import { DEPTH_PASS_MAX_MM, depthFromPacked, encodePng, maskFromRle, packDepthMm, quantiseDepth, rleArea, rleCompress, rleDecompress, rleFromMask, silhouettePixels } from '../src/synth/encode.js';
import { idColour, regionsFromIds } from '../src/synth/labels.js';
import { colourTemperature, randomiseFrame, type RandomiseSpec } from '../src/synth/randomise.js';

// Node modules through a variable: the project has no Node type declarations.
const mod = (m: string) => import(m) as Promise<any>;
const { crc32, deflateSync, inflateSync } = await mod('node:zlib');

/** A small PNG reader for the tests: checks every CRC and undoes filter 0. */
function readPng(png: Uint8Array): { width: number; height: number; bitDepth: number; colourType: number; samples: number[] } {
  expect([...png.subarray(0, 8)]).toEqual([137, 80, 78, 71, 13, 10, 26, 10]);
  const dv = new DataView(png.buffer, png.byteOffset, png.byteLength);
  let p = 8;
  let ihdr: Uint8Array | null = null;
  const idat: Uint8Array[] = [];
  let ended = false;
  while (p < png.length) {
    const len = dv.getUint32(p);
    const type = String.fromCharCode(...png.subarray(p + 4, p + 8));
    const data = png.subarray(p + 8, p + 8 + len);
    expect(dv.getUint32(p + 8 + len)).toBe(crc32(png.subarray(p + 4, p + 8 + len)));
    if (type === 'IHDR') ihdr = data;
    if (type === 'IDAT') idat.push(data);
    if (type === 'IEND') ended = true;
    p += 12 + len;
  }
  expect(ended).toBe(true);
  const h = new DataView(ihdr!.buffer, ihdr!.byteOffset, 13);
  const width = h.getUint32(0);
  const height = h.getUint32(4);
  const bitDepth = ihdr![8]!;
  const colourType = ihdr![9]!;
  const channels = { 0: 1, 2: 3, 6: 4 }[colourType]!;
  const all = new Uint8Array(idat.reduce((a, d) => a + d.length, 0));
  idat.reduce((o, d) => (all.set(d, o), o + d.length), 0);
  const raw: Uint8Array = inflateSync(all);
  const row = (width * channels * bitDepth) / 8;
  const samples: number[] = [];
  for (let y = 0; y < height; y++) {
    expect(raw[y * (row + 1)]).toBe(0);
    const r = raw.subarray(y * (row + 1) + 1, (y + 1) * (row + 1));
    if (bitDepth === 8) samples.push(...r);
    else for (let i = 0; i < r.length; i += 2) samples.push((r[i]! << 8) | r[i + 1]!);
  }
  return { width, height, bitDepth, colourType, samples };
}

/** An RGBA ID image from a grid of ids (−1 = background), top row first. */
function image(grid: number[][]): Uint8Array {
  const w = grid[0]!.length;
  const px = new Uint8Array(w * grid.length * 4);
  grid.forEach((row, y) =>
    row.forEach((id, x) => {
      const [r, g, b] = id < 0 ? [0, 0, 0] : idColour(id);
      px.set([r, g, b, 255], (y * w + x) * 4);
    }),
  );
  return px;
}

describe('COCO compressed RLE', () => {
  it('matches pycocotools on a known mask and round-trips', () => {
    // pycocotools' rleToString of counts [5, 2, 2, 2, 9] (checked against a port of its C code).
    expect(rleCompress([5, 2, 2, 2, 9])).toBe('52207');
    expect(rleDecompress('52207')).toEqual([5, 2, 2, 2, 9]);
    // Long runs, zero runs and differences of both signs.
    let seed = 7;
    const rnd = () => ((seed = (Math.imul(seed, 1103515245) + 12345) >>> 0) / 2 ** 32);
    for (let k = 0; k < 300; k++) {
      const counts = Array.from({ length: 1 + Math.floor(rnd() * 40) }, () => Math.floor(rnd() * [3, 40, 5000, 2_000_000][k % 4]!));
      expect(rleDecompress(rleCompress(counts))).toEqual(counts);
    }
  });

  it('masks from an ID image: RLE decodes to exactly the ID pixels, area is the pixel count, box fits the mask', () => {
    const grid = [
      [-1, 4, 4, -1, -1, 9],
      [-1, 4, 4, 2, 2, 9],
      [4, -1, -1, 2, 2, -1],
      [-1, -1, 9, 9, -1, -1],
    ];
    const w = 6;
    const h = 4;
    const regions = regionsFromIds(image(grid), w, h, { minArea: 0 });
    expect(regions.map((r) => r.id)).toEqual([2, 4, 9]);
    for (const r of regions) {
      const compressed = { size: r.rle.size, counts: rleCompress(r.rle.counts) };
      const mask = maskFromRle(compressed);
      const fromIds: number[] = grid.flat().map((id) => (id === r.id ? 1 : 0));
      expect([...mask]).toEqual(fromIds);
      expect(rleArea(compressed)).toBe(r.area);
      expect(fromIds.reduce((a, b) => a + b, 0)).toBe(r.area);
      // The box is the smallest one around the mask.
      const xs: number[] = [];
      const ys: number[] = [];
      mask.forEach((v, i) => v && (xs.push(i % w), ys.push(Math.floor(i / w))));
      expect(r.bbox).toEqual([Math.min(...xs), Math.min(...ys), Math.max(...xs) - Math.min(...xs) + 1, Math.max(...ys) - Math.min(...ys) + 1]);
      // rleFromMask gives back the same string.
      expect(rleFromMask(mask, w, h)).toEqual(compressed);
    }
    // A mask that is all background or all object.
    expect(maskFromRle(rleFromMask(new Uint8Array(6), 3, 2)).every((v) => v === 0)).toBe(true);
    expect(rleArea(rleFromMask(new Uint8Array(6).fill(1), 3, 2))).toBe(6);
  });

  it('refuses bad input, naming it', () => {
    expect(() => rleCompress([1, -2])).toThrow(/counts\[1\]/);
    expect(() => rleDecompress('5\u0090')).toThrow(/not part of a COCO RLE string/);
    expect(() => maskFromRle({ size: [2, 2], counts: [1, 2] })).toThrow(/add up to 3 pixels but the mask is 2 × 2 = 4/);
    expect(() => rleFromMask(new Uint8Array(5), 3, 2)).toThrow(/3 × 2 = 6 bytes/);
  });
});

describe('PNG', () => {
  it('writes 8-bit RGB, RGBA and grey and 16-bit grey that read back exactly, same bytes every time', () => {
    const rgb = Uint8Array.from({ length: 5 * 3 * 3 }, (_, i) => (i * 37) & 255);
    const a = encodePng({ width: 5, height: 3, channels: 3, bitDepth: 8, data: rgb });
    expect(readPng(a)).toEqual({ width: 5, height: 3, bitDepth: 8, colourType: 2, samples: [...rgb] });
    expect(encodePng({ width: 5, height: 3, channels: 3, bitDepth: 8, data: rgb })).toEqual(a);
    const rgba = Uint8Array.from({ length: 2 * 2 * 4 }, (_, i) => i * 9);
    expect(readPng(encodePng({ width: 2, height: 2, channels: 4, bitDepth: 8, data: rgba })).samples).toEqual([...rgba]);
    const d16 = Uint16Array.from([0, 1, 255, 256, 9000, 65535]);
    const g = readPng(encodePng({ width: 3, height: 2, channels: 1, bitDepth: 16, data: d16 }));
    expect([g.bitDepth, g.colourType]).toEqual([16, 0]);
    expect(g.samples).toEqual([...d16]);
    // A caller's compressor (a browser's) is used instead of zlib's.
    let used = 0;
    const own = encodePng({ width: 1, height: 1, channels: 1, bitDepth: 8, data: Uint8Array.of(7) }, { deflate: (d) => (used++, new Uint8Array(deflateSync(d))) });
    expect(used).toBe(1);
    expect(readPng(own).samples).toEqual([7]);
  });

  it('refuses bad images, naming the problem', () => {
    expect(() => encodePng({ width: 2, height: 2, channels: 1, bitDepth: 8, data: new Uint8Array(3) })).toThrow(/needs 4 samples, the data has 3/);
    expect(() => encodePng({ width: 2, height: 2, channels: 1, bitDepth: 16, data: new Uint8Array(4) })).toThrow(/16-bit image needs a Uint16Array/);
    expect(() => encodePng({ width: 2, height: 2, channels: 2 as never, bitDepth: 8, data: new Uint8Array(8) })).toThrow(/channels must be 1/);
    expect(() => encodePng({ width: 1, height: 1, channels: 1, bitDepth: 8, data: new Uint8Array(1) }, { level: 3 } as never)).toThrow(/unknown option "level"/);
  });
});

describe('depth', () => {
  it('the packing the depth shader writes decodes to millimetres, and 16-bit samples keep the scale', () => {
    const metres = [0.0004, 0.5, 9, 12.3456, 65.535, 70, 16000];
    const w = metres.length;
    const px = new Uint8Array(w * 4);
    metres.forEach((m, i) => px.set(packDepthMm(m), i * 4));
    const back = depthFromPacked(px, w, 1);
    metres.forEach((m, i) => expect(back[i]).toBeCloseTo(Math.max(0.001, Math.round(m * 1000) / 1000), 4));
    expect(packDepthMm(1e9).slice(0, 3)).toEqual([255, 255, 255]);
    expect(DEPTH_PASS_MAX_MM).toBe(2 ** 24 - 1);
    // bottomUp flips rows (WebGL reads the bottom row first).
    const two = new Uint8Array(8);
    two.set(packDepthMm(1), 0);
    two.set(packDepthMm(2), 4);
    expect([...depthFromPacked(two, 1, 2, true)]).toEqual([2, 1]);
    const q = quantiseDepth(Float32Array.from([0, 0.0004, 9, 1.2346, 65.535, 70]), 0.001);
    expect([...q.data]).toEqual([0, 1, 9000, 1235, 65535, 65535]);
    expect(q.clipped).toBe(1);
    expect([...quantiseDepth(Float32Array.from([70]), 0.002).data]).toEqual([35000]);
    expect(() => quantiseDepth(Float32Array.from([1]), 0)).toThrow(/scale must be metres per step/);
  });
});

describe('silhouettes', () => {
  it('counts the pixel centres inside a convex outline, within the image, and its whole area', () => {
    // A 4 × 3 pixel rectangle from (2, 1) to (6, 4): 12 centres; the corners come in any order.
    expect(silhouettePixels([[6, 4], [2, 1], [2, 4], [6, 1], [4, 2]], 10, 10)).toEqual({ inImage: 12, total: 12 });
    // Half outside the image on the left.
    expect(silhouettePixels([[-4, 0], [4, 0], [4, 2], [-4, 2]], 10, 10)).toEqual({ inImage: 8, total: 16 });
    expect(silhouettePixels([[1, 1], [2, 2]], 10, 10)).toEqual({ inImage: 0, total: 0 });
  });
});

describe('randomiseFrame', () => {
  const spec: RandomiseSpec = {
    lights: { count: [1, 4], kelvin: [2500, 7500], existing: [0.5, 1.5] },
    materials: { loads: { hue: 20 }, equipment: { roughness: 0.3 } },
    camera: { volume: { min: { x: -5, y: 3, z: 8 }, max: { x: 5, y: 6, z: 12 } }, target: { min: { x: -1, y: 0, z: -1 }, max: { x: 1, y: 1, z: 1 } }, roll: 5, fov: [35, 60] },
    distractors: { count: [2, 5], volume: { min: { x: -3, y: 0, z: -3 }, max: { x: 3, y: 1, z: 3 } } },
  };
  const counts = { loads: 2, equipment: 3 };

  it('same seed and frame: the same values; another seed or frame: others', () => {
    const a = randomiseFrame(spec, 42, 3, counts);
    expect(JSON.stringify(randomiseFrame(spec, 42, 3, counts))).toBe(JSON.stringify(a));
    expect(JSON.stringify(randomiseFrame(spec, 43, 3, counts))).not.toBe(JSON.stringify(a));
    expect(JSON.stringify(randomiseFrame(spec, 42, 4, counts))).not.toBe(JSON.stringify(a));
    // Through JSON and back: identical (the metadata can make the frame again).
    expect(JSON.parse(JSON.stringify(a))).toEqual(a);
  });

  it('every value stays in its declared range, and each group has its own stream', () => {
    for (let f = 0; f < 50; f++) {
      const p = randomiseFrame(spec, 9, f, counts);
      expect(p.lights!.added.length).toBeGreaterThanOrEqual(1);
      expect(p.lights!.added.length).toBeLessThanOrEqual(4);
      expect(p.lights!.existingScale).toBeGreaterThanOrEqual(0.5);
      for (const l of p.lights!.added) {
        expect(l.kelvin).toBeGreaterThanOrEqual(2500);
        expect(l.kelvin).toBeLessThan(7500);
        expect(l.elevation).toBeGreaterThanOrEqual(20);
        expect(Math.hypot(...l.direction)).toBeCloseTo(1, 9);
        expect(l.colour).toEqual(colourTemperature(l.kelvin));
      }
      expect(p.materials!.loads).toHaveLength(2);
      expect(p.materials!.equipment).toHaveLength(3);
      for (const j of p.materials!.loads) expect(Math.abs(j.hue)).toBeLessThanOrEqual(20);
      for (const j of p.materials!.equipment) expect(Math.abs(j.roughness)).toBeLessThanOrEqual(0.3);
      const c = p.camera!;
      expect(c.position[0]).toBeGreaterThanOrEqual(-5);
      expect(c.position[0]).toBeLessThanOrEqual(5);
      expect(c.position[1]).toBeGreaterThanOrEqual(3);
      expect(c.position[2]).toBeGreaterThanOrEqual(8);
      expect(Math.abs(c.target[0])).toBeLessThanOrEqual(1);
      expect(Math.abs(c.roll)).toBeLessThanOrEqual(5);
      expect(c.fov).toBeGreaterThanOrEqual(35);
      expect(c.fov).toBeLessThanOrEqual(60);
      expect(p.distractors!.length).toBeGreaterThanOrEqual(2);
      expect(p.distractors!.length).toBeLessThanOrEqual(5);
      for (const d of p.distractors!) for (const s of d.size) expect(s).toBeGreaterThanOrEqual(0.2);
    }
    // Changing the distractors leaves the camera and lights as they were.
    const a = randomiseFrame(spec, 1, 0, counts);
    const b = randomiseFrame({ ...spec, distractors: { ...spec.distractors!, count: [9, 9] } }, 1, 0, counts);
    expect(b.camera).toEqual(a.camera);
    expect(b.lights).toEqual(a.lights);
    expect(b.distractors).toHaveLength(9);
    // Nothing asked: nothing drawn.
    expect(randomiseFrame({}, 1, 0)).toEqual({ seed: 1, frame: 0 });
  });

  it('colour temperature: warm is red-heavy, cool blue-heavy, 6600 K about white', () => {
    const [r1, , b1] = colourTemperature(2700);
    const [r2, , b2] = colourTemperature(10000);
    expect(r1).toBe(1);
    expect(b1).toBeLessThan(0.6);
    expect(b2).toBe(1);
    expect(r2).toBeLessThan(0.85);
    for (const v of colourTemperature(6600)) expect(v).toBeGreaterThan(0.95);
    expect(() => colourTemperature(500)).toThrow(/1000 to 40000/);
  });

  it('refuses bad specs, naming the field', () => {
    expect(() => randomiseFrame({ light: {} } as never, 1, 0)).toThrow(/unknown option "light" \(did you mean "lights"\?\)/);
    expect(() => randomiseFrame({ lights: { count: [3, 1] } }, 1, 0)).toThrow(/lights\.count must be \[min, max\] with min ≤ max/);
    expect(() => randomiseFrame({ lights: { count: [0.5, 1] } }, 1, 0)).toThrow(/lights\.count must be whole numbers/);
    expect(() => randomiseFrame({ lights: { elevation: [0, 120] } }, 1, 0)).toThrow(/lights\.elevation must lie within 0 to 90/);
    expect(() => randomiseFrame({ camera: { volume: { min: { x: 0, y: 0, z: 0 }, max: { x: 1, y: 1, z: 1 } } } as never }, 1, 0)).toThrow(/camera\.target must be/);
    expect(() => randomiseFrame({ camera: { volume: { min: { x: 2, y: 0, z: 0 }, max: { x: 1, y: 1, z: 1 } }, target: { min: { x: 0, y: 0, z: 0 }, max: { x: 0, y: 0, z: 0 } } } }, 1, 0)).toThrow(/camera\.volume\.min\.x \(2\) is more than max\.x/);
    expect(() => randomiseFrame({ materials: { loads: { hue: -1 } } }, 1, 0)).toThrow(/materials\.loads\.hue must be a number, 0 or more/);
    expect(() => randomiseFrame({ distractors: { volume: { min: { x: 0, y: 0, z: 0 }, max: { x: 1, y: 1, z: 1 } } } as never }, 1, 0)).toThrow(/distractors\.count is missing/);
    expect(() => randomiseFrame({ distractors: { count: [1, 1], volume: { min: { x: 0, y: 0, z: 0 }, max: { x: 1, y: 1, z: 1 } }, shapes: ['cone' as never] } }, 1, 0)).toThrow(/distractors\.shapes/);
    expect(() => randomiseFrame({}, 1.5, 0)).toThrow(/seed must be a whole number/);
    expect(() => randomiseFrame({}, 1, -1)).toThrow(/frame must be a whole number/);
  });
});

