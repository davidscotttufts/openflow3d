// Phase 6: ID images to masks, boxes and COCO (the pure parts; the WebGL pass is checked in a browser).
import { describe, expect, it } from 'vitest';
import { cocoDataset, idColour, idOf, regionsFromIds } from '../src/synth/labels.js';

/** An RGBA image from a grid of ids (−1 = background), top row first. */
function image(grid: number[][]): Uint8Array {
  const h = grid.length;
  const w = grid[0]!.length;
  const px = new Uint8Array(w * h * 4);
  grid.forEach((row, y) =>
    row.forEach((id, x) => {
      const [r, g, b] = id < 0 ? [0, 0, 0] : idColour(id);
      px.set([r, g, b, 255], (y * w + x) * 4);
    }),
  );
  return px;
}

describe('ID images', () => {
  it('colours round-trip, black is background', () => {
    for (const n of [0, 1, 255, 256, 65535, 1_000_000]) expect(idOf(...idColour(n))).toBe(n);
    expect(idOf(0, 0, 0)).toBe(-1);
  });

  it('boxes match masks, RLE is COCO column-major, partly hidden objects keep their visible area', () => {
    const grid = [
      [-1, -1, -1, -1, -1],
      [-1, 7, 7, -1, -1],
      [-1, 7, 7, 3, 3],
      [-1, -1, -1, 3, 3],
    ];
    const r = regionsFromIds(image(grid), 5, 4);
    expect(r.map((x) => x.id)).toEqual([3, 7]);
    const seven = r[1]!;
    expect(seven.bbox).toEqual([1, 1, 2, 2]);
    expect(seven.area).toBe(4);
    // Column-major: column 0 is 4 background; column 1 has bg, 7, 7, bg; column 2 the same; then 8 background.
    expect(seven.rle).toEqual({ size: [4, 5], counts: [5, 2, 2, 2, 9] });
    // Decoding the RLE gives the mask back.
    const mask: number[] = [];
    seven.rle.counts.forEach((n, i) => mask.push(...Array(n).fill(i % 2)));
    expect(mask.reduce((a, b) => a + b, 0)).toBe(seven.area);
    // readPixels order (bottom row first) gives the same regions.
    const flipped = image([...grid].reverse());
    expect(regionsFromIds(flipped, 5, 4, { bottomUp: true })).toEqual(r);
    expect(regionsFromIds(image(grid), 5, 4, { minArea: 5 })).toEqual([]);
  });

  it('assembles a COCO dataset', () => {
    const regions = regionsFromIds(image([[0, 1], [0, 1]]), 2, 2);
    const ds = cocoDataset([{ file: 'f0.png', width: 2, height: 2, objects: [{ ...regions[0]!, category: 'tote' }, { ...regions[1]!, category: 'case', extra: { load: 9 } }] }]);
    expect(ds.categories).toEqual([{ id: 1, name: 'case' }, { id: 2, name: 'tote' }]);
    expect(ds.annotations.map((a) => [a.category_id, a.bbox, a.area])).toEqual([[2, [0, 0, 1, 2], 2], [1, [1, 0, 1, 2], 2]]);
    expect(ds.annotations[1]!.attributes).toEqual({ load: 9 });
    expect(ds.images[0]).toEqual({ id: 1, file_name: 'f0.png', width: 2, height: 2 });
  });
});
