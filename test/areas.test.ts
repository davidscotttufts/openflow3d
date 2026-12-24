// openflow3d/areas: the file and its checks, polygons, figures against thresholds, live values, and time in areas from tracks.
import { describe, expect, it } from 'vitest';
import { Box3, Mesh } from 'three';
import { LiveAreas, areasAt, figureStatus, insidePolygon, polygonArea, polygonCentroid, timeInAreas, validateAreas, type AreasFile } from '../src/areas/index.js';
import { AreasLayer } from '../src/areas/three.js';
import type { TracksRecording } from '../src/tracks/index.js';

const file: AreasFile = {
  areas: 1,
  list: [
    { id: 'aisles', name: 'Aisles', polygon: [[0, -2], [10, -2], [10, 2], [0, 2]], figures: { oee: { unit: '%', good: 85, bad: 65 }, scrap: { unit: '%', better: 'lower', good: 1, bad: 3, staleAfter: 60 } } },
    { id: 'desk', polygon: [[-2, -2], [1, -2], [1, 2], [-2, 2]], figures: { count: { label: 'Orders' } } },
  ],
};

describe('areas file', () => {
  it('checks the file', () => {
    expect(validateAreas(file)).toEqual([]);
    const bad = validateAreas({ areas: 1, list: [{ id: 'a', polygon: [[0, 0], [1, 1], [2, 2]] }, { id: 'a', polygon: [[0, 0], [1, 0]], figures: { x: { good: 1, bad: 5 }, y: { better: 'up' } } }] });
    expect(bad.map((i) => `${i.path}: ${i.message}`)).toEqual([
      'list[0].polygon: has no area (its corners are on one line)',
      'list[1].id: "a" is used by another area',
      'list[1].polygon: must be 3 to 2000 corners [x, z]',
      'list[1].figures.x: good must be at or above bad when higher is better',
      'list[1].figures.y.better: must be "higher" or "lower"',
    ]);
  });

  it('polygons: inside (edges count), area, centre, overlaps', () => {
    const sq: [number, number][] = [[0, 0], [4, 0], [4, 2], [0, 2]];
    expect(insidePolygon(2, 1, sq)).toBe(true);
    expect(insidePolygon(4, 1, sq)).toBe(true);
    expect(insidePolygon(5, 1, sq)).toBe(false);
    expect(polygonArea(sq)).toBe(8);
    expect(polygonCentroid(sq)).toEqual({ x: 2, z: 1 });
    // An L shape: 4×4 minus a 2×2 corner.
    const L: [number, number][] = [[0, 0], [4, 0], [4, 2], [2, 2], [2, 4], [0, 4]];
    expect(polygonArea(L)).toBe(12);
    expect(insidePolygon(3, 3, L)).toBe(false);
    expect(areasAt(file, 0.5, 0)).toEqual(['aisles', 'desk']);
  });

  it('figures against thresholds, both ways', () => {
    const oee = file.list[0]!.figures!.oee!;
    const scrap = file.list[0]!.figures!.scrap!;
    expect([90, 85, 70, 65, 60].map((v) => figureStatus(oee, v))).toEqual(['good', 'good', 'warning', 'warning', 'bad']);
    expect([0.5, 1, 2, 3, 4].map((v) => figureStatus(scrap, v))).toEqual(['good', 'good', 'warning', 'warning', 'bad']);
    expect(figureStatus({ good: 10 }, 5)).toBe('warning');
    expect(figureStatus({ bad: 10 }, 15)).toBe('good');
    expect(figureStatus({}, 5)).toBe('none');
    expect(figureStatus(oee, undefined)).toBe('none');
  });
});

describe('LiveAreas', () => {
  const msg = (seq: number, values: unknown[]) => ({ areaFigures: 1, source: 'mes', seq, values });
  it('takes values, checks sequence, keeps age, status and history', () => {
    const live = new LiveAreas(file, { history: 3 });
    const seen: number[] = [];
    live.onUpdate((c) => void seen.push(c.length));
    expect(live.apply(msg(1, [{ area: 'aisles', figure: 'oee', t: 0, value: 90 }, { area: 'aisles', figure: 'scrap', t: 0, value: 2 }])).result).toBe('applied');
    expect(live.apply(msg(1, [])).result).toBe('duplicate');
    expect(live.apply(msg(0, [])).result).toBe('outOfOrder');
    // Unknown figures and older values are dropped, the rest kept.
    expect(live.apply(msg(2, [{ area: 'aisles', figure: 'nope', t: 5, value: 1 }, { area: 'aisles', figure: 'oee', t: -1, value: 1 }, { area: 'aisles', figure: 'oee', t: 30, value: 60 }]))).toEqual({ result: 'applied', applied: 1 });
    expect(live.dropped).toBe(2);
    expect(live.figure('aisles', 'oee')).toEqual({ area: 'aisles', figure: 'oee', label: 'oee', unit: '%', value: 60, at: 30, age: 0, status: 'bad', stale: false });
    // Scrap is 30 s old; stale after 60 s.
    expect(live.figure('aisles', 'scrap')).toMatchObject({ age: 30, status: 'warning', stale: false });
    expect(live.figure('aisles', 'scrap', 100)).toMatchObject({ age: 100, stale: true });
    expect(live.figure('desk', 'count')).toMatchObject({ label: 'Orders', status: 'none', stale: true });
    expect(live.areaStatus('aisles')).toBe('bad');
    // At 100 s scrap is stale but OEE (70 s old, 300 s allowed) is not; at 400 s both are.
    expect(live.areaStatus('aisles', 100)).toBe('bad');
    expect(live.areaStatus('aisles', 400)).toBe('none');
    expect(seen).toEqual([2, 1]);
  });

  it('keeps only the last values, and refuses bad input', () => {
    const live = new LiveAreas(file, { history: 3 });
    for (let t = 0; t < 5; t++) live.set('desk', 'count', t, t * 10);
    expect(live.history('desk', 'count')).toEqual([{ t: 2, value: 20 }, { t: 3, value: 30 }, { t: 4, value: 40 }]);
    expect(live.history('desk', 'count', { from: 3 })).toEqual([{ t: 3, value: 30 }, { t: 4, value: 40 }]);
    expect(live.apply({ areaFigures: 1, source: 'x', values: [{ area: 'desk', figure: 'count', t: 'a', value: 1 }] })).toMatchObject({ result: 'invalid', reason: expect.stringMatching(/values\[0\]/) });
    expect(() => live.figure('desk', 'nope')).toThrow(/has no figure "nope"/);
    expect(() => new LiveAreas({ areas: 1, list: [] } as AreasFile, { history: 0 })).toThrow(/history/);
  });
});

describe('time in areas from tracks', () => {
  // Walks from x = -1 (at the desk) to x = 9 along z = 0 in 10 s, waits 10 s, back to x = -1 in 10 s; a 30 s gap; then 4 s at x = 20.
  const r: TracksRecording = { tracks: 1, points: { P1: [[0, -1, 0], [10, 9, 0], [20, 9, 0], [30, -1, 0], [60, 20, 0], [64, 20, 0]] } };
  it('counts seconds and entries per area, by hand', () => {
    const [aisles, desk] = timeInAreas(r, file, { step: 0.25 });
    // Aisles x 0–10: out from x = 0 at 1 s to 10 s (9 s), 10 s waiting, back to x = 0 at 29 s (9 s) = 28 s; one entry.
    expect(aisles!.seconds).toBeCloseTo(28, 6);
    expect(aisles!.entries).toBe(1);
    // Desk x −2–1: 0–2 s out and 28–30 s back = 4 s; two entries (seen inside first, then came back).
    expect(desk!.seconds).toBeCloseTo(4, 6);
    expect(desk!.entries).toBe(2);
    expect(desk!.byTag).toEqual({ P1: desk!.seconds });
    // A window.
    expect(timeInAreas(r, file, { from: 10, to: 20, step: 0.25 })[0]!.seconds).toBeCloseTo(10, 6);
  });
});

describe('drawing', () => {
  it('lies on the floor where the polygon is, and colours by status', () => {
    const layer = new AreasLayer(file);
    const fill = layer.group.getObjectByName('area:aisles') as Mesh;
    fill.updateMatrixWorld(true);
    const box = new Box3().setFromObject(fill);
    expect(box.min.toArray().map((v) => Math.round(v * 100) / 100)).toEqual([0, 0.02, -2]);
    expect(box.max.toArray().map((v) => Math.round(v * 100) / 100)).toEqual([10, 0.02, 2]);
    layer.setStatus('aisles', 'bad');
    expect((fill.material as unknown as { color: { getHexString(): string } }).color.getHexString()).toBe('d23f3f');
    expect(() => layer.setColor('nope', '#fff')).toThrow(/no area/);
    layer.dispose();
    expect(layer.group.children.length).toBe(0);
  });
});

describe('schema files', () => {
  it('are up to date (npm run scenarios)', async () => {
    const { areasJsonSchema, areaFiguresJsonSchema } = await import('../src/areas/schema.js');
    const { readFileSync } = await ((m: string) => import(m) as Promise<{ readFileSync: (u: URL, e: string) => string }>)('node:fs');
    const read = (f: string) => JSON.parse(readFileSync(new URL(`../schema/${f}`, import.meta.url), 'utf8'));
    expect(read('areas-v1.json')).toEqual(JSON.parse(JSON.stringify(areasJsonSchema)));
    expect(read('area-figures-v1.json')).toEqual(JSON.parse(JSON.stringify(areaFiguresJsonSchema)));
  });
});
