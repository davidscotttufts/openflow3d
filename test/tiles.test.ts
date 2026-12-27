// The headless half of whole-plant tiles (src/three/tiles.ts, no three.js):
// the manifest's checks and schema, distances, and which tiles to hold.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { checkSchema } from './helpers/json-schema-lite.js';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Loose = any;
import {
  type TileEntry,
  type TileManifest,
  checkTileManifest,
  distanceToBox,
  farShown,
  readTileManifest,
  selectTiles,
  tileLimits,
  tileManifestJsonSchema,
  tilesBounds,
} from '../src/three/tiles.js';

/** An invented plant: a row of `n` 50 m tiles along x. */
const row = (n: number): TileEntry[] => Array.from({ length: n }, (_, i) => ({ id: `t${i}`, url: `t${i}.glb`, bounds: { min: [i * 50, 0, 0], max: [i * 50 + 50, 10, 50] } }));
const good = (): TileManifest => ({ version: 1, tiles: row(3), far: { url: 'far.glb', distance: 400, near: 300 }, enter: 30, exit: 45, maxTiles: 4, covers: ['c1'], note: 'invented' });

describe('the tile manifest', () => {
  it('passes a good manifest, and the JSON Schema agrees', () => {
    expect(checkTileManifest(good())).toEqual([]);
    expect(checkSchema(tileManifestJsonSchema as never, good())).toEqual([]);
    expect(readTileManifest(good())).toEqual(good());
  });

  it('names every problem with its path', () => {
    const bad = {
      version: 2,
      tiles: [
        { id: 't0', url: 'a.glb', bounds: { min: [0, 0, 0], max: [1, 1, 1] } },
        { id: 't0', url: '', bounds: { min: [2, 0, 0], max: [1, 1, 1] } },
        { id: 't2', url: 'c.glb', bounds: { min: [0, 0], max: [1, 1, 1] }, extra: 1 },
        null,
      ],
      enter: 50,
      exit: 20,
      maxTiles: 0,
      far: { url: 'f.glb', near: 9 },
      covers: [3],
      colour: 'red',
    };
    const paths = checkTileManifest(bad).map((i) => `${i.path}: ${i.message}`);
    for (const want of [
      /^colour: unknown key/,
      /^version: must be 1/,
      /^tiles\[1\]\.id: "t0" is used twice/,
      /^tiles\[1\]\.url: must be a non-empty string/,
      /^tiles\[1\]\.bounds: min must not be above max/,
      /^tiles\[2\]\.extra: unknown key/,
      /^tiles\[2\]\.bounds\.min: must be \[x, y, z\]/,
      /^tiles\[3\]: must be an object/,
      /^exit: must be >= enter \(50\)/,
      /^maxTiles: must be a whole number/,
      /^far\.distance: is required/,
      /^covers: must be a list of node ids/,
    ])
      expect(paths.some((p) => want.test(p)), `${want} in\n${paths.join('\n')}`).toBe(true);
    expect(() => readTileManifest(bad)).toThrow(/tile manifest: colour: unknown key/);
    // What the schema can say, it says too.
    const schema = checkSchema(tileManifestJsonSchema as never, bad);
    expect(schema.length).toBeGreaterThan(5);
    expect(checkTileManifest(null)).toEqual([{ path: '', message: 'a tile manifest must be an object' }]);
    expect(checkTileManifest({ version: 1, tiles: [], far: { url: 'f', distance: 10, near: 20 } })[0]!.path).toBe('far.near');
  });

  it('covers has the same bounds in the checks and the schema (round 17)', () => {
    const long = 'x'.repeat(201);
    expect(checkTileManifest({ ...good(), covers: [long] }).map((i) => i.path)).toEqual(['covers']);
    expect(checkTileManifest({ ...good(), covers: Array.from({ length: 100_001 }, (_, i) => `n${i}`) }).map((i) => i.path)).toEqual(['covers']);
    expect(checkTileManifest({ ...good(), covers: ['x'.repeat(200)] })).toEqual([]);
    const c = (tileManifestJsonSchema as Loose).properties.covers;
    expect([c.maxItems, c.items.maxLength]).toEqual([100_000, 200]);
  });

  it('schema/tiles-v1.json is the schema the code exports', () => {
    const onDisk = JSON.parse(readFileSync(`${process.cwd()}/schema/tiles-v1.json`, 'utf8'));
    expect(onDisk).toEqual(JSON.parse(JSON.stringify(tileManifestJsonSchema)));
  });
});

describe('limits', () => {
  it('defaults to 60 m in, 1.25 × out, 16 tiles; overrides win; bad ones throw', () => {
    expect(tileLimits()).toEqual({ enter: 60, exit: 75, maxTiles: 16 });
    expect(tileLimits({ enter: 20 })).toEqual({ enter: 20, exit: 25, maxTiles: 16 });
    expect(tileLimits({ enter: 20, exit: 30, maxTiles: 3 }, { maxTiles: 5 })).toEqual({ enter: 20, exit: 30, maxTiles: 5 });
    expect(() => tileLimits({}, { enter: 0 })).toThrow(/enter must be/);
    expect(() => tileLimits({ enter: 50 }, { exit: 40 })).toThrow(/exit must be a number >= enter/);
    expect(() => tileLimits({}, { maxTiles: 1.5 })).toThrow(/maxTiles/);
    expect(() => tileLimits({}, { maxTiles: 10001 })).toThrow(/maxTiles must be a whole number from 1 to 10000/); // round 17
    expect(tileLimits({}, { maxTiles: 10000 }).maxTiles).toBe(10000);
  });
});

describe('distances', () => {
  it('measures to the nearest point of a box, 0 inside', () => {
    const b = { min: [0, 0, 0] as [number, number, number], max: [10, 5, 10] as [number, number, number] };
    expect(distanceToBox({ x: 5, y: 2, z: 5 }, b)).toBe(0);
    expect(distanceToBox({ x: 13, y: 2, z: 5 }, b)).toBe(3);
    expect(distanceToBox({ x: 13, y: 9, z: 5 }, b)).toBe(5);
    expect(distanceToBox({ x: -3, y: -4, z: 5 }, b)).toBe(5);
    expect(tilesBounds(row(3))).toEqual({ min: [0, 0, 0], max: [150, 10, 50] });
    expect(tilesBounds([])).toBeNull();
  });
});

describe('selectTiles', () => {
  const lim = { enter: 20, exit: 40, maxTiles: 3 };
  const eye = (x: number) => ({ x, y: 5, z: 25 });

  it('loads tiles within enter, nearest first', () => {
    const s = selectTiles(row(6), eye(60), new Set(), lim);
    // Inside t1 (0), t0 is 10 m away, t2 40 m: beyond enter.
    expect(s.wanted).toEqual(['t1', 't0']);
    expect(s.load).toEqual(['t1', 't0']);
    expect(s.unload).toEqual([]);
  });

  it('keeps a held tile until it is beyond exit (hysteresis)', () => {
    const held = new Set(['t1', 't0']);
    // 30 m from t0: beyond enter, within exit, so it stays.
    expect(selectTiles(row(2), eye(80), held, lim)).toEqual({ wanted: ['t1', 't0'], load: [], unload: [] });
    // The same place without it held: it would not come in.
    expect(selectTiles(row(2), eye(80), new Set(['t1']), lim).wanted).toEqual(['t1']);
    // 41 m: it goes.
    expect(selectTiles(row(2), eye(91), held, lim)).toEqual({ wanted: ['t1'], load: [], unload: ['t0'] });
    // Coming back, it comes in at 20 m, not at 40.
    expect(selectTiles(row(2), eye(75), new Set(['t1']), lim).wanted).toEqual(['t1']);
    expect(selectTiles(row(2), eye(70), new Set(['t1']), lim).wanted).toEqual(['t1', 't0']);
  });

  it('holds at most maxTiles, the nearest, ties in manifest order', () => {
    // A 3 × 3 grid of 10 m tiles, the eye in the middle one: its four neighbours tie at 5 m.
    const grid: TileEntry[] = [];
    for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) grid.push({ id: `g${i}${j}`, url: '', bounds: { min: [i * 10, 0, j * 10], max: [i * 10 + 10, 3, j * 10 + 10] } });
    const s = selectTiles(grid, { x: 15, y: 1, z: 15 }, new Set(), { enter: 100, exit: 100, maxTiles: 5 });
    expect(s.wanted).toEqual(['g11', 'g01', 'g10', 'g12', 'g21']);
    // A held tile pushed out by nearer ones is unloaded, even within exit.
    const t = selectTiles(grid, { x: 15, y: 1, z: 15 }, new Set(['g00']), { enter: 100, exit: 100, maxTiles: 5 });
    expect(t.unload).toEqual(['g00']);
    expect(t.load).toHaveLength(5);
  });

  it('is deterministic and leaves its inputs alone', () => {
    const tiles = row(8);
    const held = new Set(['t3']);
    const a = selectTiles(tiles, eye(170), held, lim);
    const b = selectTiles(tiles, eye(170), held, lim);
    expect(a).toEqual(b);
    expect([...held]).toEqual(['t3']);
    expect(tiles).toEqual(row(8));
  });
});

describe('farShown', () => {
  it('comes beyond distance and goes inside near (default 0.85 × distance)', () => {
    const far = { distance: 300 };
    expect(farShown(301, false, far)).toBe(true);
    expect(farShown(280, false, far)).toBe(false);
    expect(farShown(280, true, far)).toBe(true);
    expect(farShown(254, true, far)).toBe(false);
    expect(farShown(250, true, { distance: 300, near: 240 })).toBe(true);
  });
});
