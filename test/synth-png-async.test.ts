// encodePngAsync: PNGs compressed by a compressor that answers with a promise (a browser's CompressionStream).
import { inflateSync, deflateSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { encodePng, encodePngAsync, type PngImage } from '../src/synth/index.js';

const img: PngImage = { width: 3, height: 2, channels: 3, bitDepth: 8, data: Uint8Array.from({ length: 18 }, (_, i) => i * 13) };
const img16: PngImage = { width: 2, height: 2, channels: 1, bitDepth: 16, data: Uint16Array.from([0, 1, 65535, 300]) };
/** The IDAT chunk's bytes of a PNG with one IDAT. */
function idat(png: Uint8Array): Uint8Array {
  const dv = new DataView(png.buffer, png.byteOffset);
  const len = dv.getUint32(33);
  return png.subarray(41, 41 + len);
}

describe('encodePngAsync', () => {
  it('gives encodePng\'s bytes with the same compressor, sync or async', async () => {
    const z = (d: Uint8Array) => new Uint8Array(deflateSync(d, { level: 9 }));
    for (const im of [img, img16]) {
      const want = encodePng(im);
      expect(Buffer.from(await encodePngAsync(im, { deflate: async (d) => z(d) })).equals(Buffer.from(want))).toBe(true);
      expect(Buffer.from(await encodePngAsync(im, { deflate: z })).equals(Buffer.from(want))).toBe(true);
    }
  });
  it('uses CompressionStream when there is one: the same picture inside', async () => {
    expect(typeof globalThis.CompressionStream).toBe('function');
    const png = await encodePngAsync(img);
    expect(Buffer.from(inflateSync(idat(png))).equals(Buffer.from(inflateSync(idat(encodePng(img)))))).toBe(true);
    expect(Buffer.from(png.subarray(0, 33)).equals(Buffer.from(encodePng(img).subarray(0, 33)))).toBe(true);
  });
  it('refuses what encodePng refuses, under its own name', async () => {
    await expect(encodePngAsync({ ...img, channels: 2 as 3 })).rejects.toThrow(/^encodePngAsync: channels/);
    await expect(encodePngAsync(img, { deflate: 1 as never })).rejects.toThrow(/encodePngAsync: deflate must be a function/);
    await expect(encodePngAsync(img, { deflate: async () => 'x' as never })).rejects.toThrow(/encodePngAsync: deflate must return a Uint8Array/);
  });
  it('encodePng says to use encodePngAsync for a compressor that answers with a promise', () => {
    expect(() => encodePng(img, { deflate: (async (d: Uint8Array) => d) as never })).toThrow('encodePng: deflate returned a promise; use encodePngAsync');
  });
});
