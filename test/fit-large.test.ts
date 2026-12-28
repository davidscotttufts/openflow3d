// The fit tools on about a million triangles: an invented hall of 64 roller
// lines, 100 m each, with 1 mm of noise. Checks the answers, and that the
// work stays in seconds. Set OF3D_FIT_TIMES=1 to print the times.
import { describe, expect, it } from 'vitest';
import { boxMesh } from '../src/assets/index.js';
import { type FitItem, buildSurfaceIndex, gapReport, meshFromParts } from '../src/fit/index.js';
import { floor, noisy, rollerLine, seeded } from './helpers/fit-model.js';

describe('the fit tools on a million triangles', () => {
  it('index, casts and a gap report over 6 km of track', () => {
    const times: string[] = [];
    const timed = <T,>(label: string, f: () => T): [T, number] => {
      const t0 = performance.now();
      const v = f();
      const ms = performance.now() - t0;
      times.push(`${label}: ${ms.toFixed(0)} ms`);
      return [v, ms];
    };
    const lines = 64;
    const length = 100;
    const parts = [floor([-5, -8], [length + 5, lines * 1.5 + 5])];
    const items: FitItem[] = [];
    const off = (i: number): [number, number] => [(i % 4) * 0.03, (i % 3) * 0.035];
    for (let i = 0; i < lines; i++) {
      const z = i * 1.5;
      parts.push(...rollerLine({ z, length, height: () => 0.8, name: `l${i}` }));
      // Every sixteenth line has no track. The others are low by 0, 30, 60 or 90 mm and off to the right by 0, 35 or 70 mm.
      const [dv, dl] = off(i);
      if (i % 16 !== 15) items.push({ id: `t${i}`, kind: 'track', points: [[0.3, 0.8 - dv, z + dl], [length - 0.3, 0.8 - dv, z + dl]] });
    }
    // Not conveyors: a bench, a walkway overhead, a table.
    parts.push(boxMesh('bench', [10, 0, -6], [16, 0.9, -5.4]), boxMesh('walkway', [30, 2.3, -7], [60, 2.4, -6]), boxMesh('table', [70, 0, -6], [72, 0.75, -5]));
    const mesh = meshFromParts(noisy(parts, 0.001));
    expect(mesh.indices.length / 3).toBeGreaterThan(990_000);

    const [index, build] = timed(`index over ${mesh.indices.length / 3} triangles`, () => buildSurfaceIndex(mesh));
    expect(build).toBeLessThan(30_000);
    // About one triangle per cell in the plan, not one long list.
    expect(index.nx * index.nz).toBeGreaterThan(100_000);

    const rand = seeded(1);
    const [hits, casting] = timed('100 000 casts down', () => {
      let n = 0;
      for (let i = 0; i < 100_000; i++) if (index.down(rand() * length, rand() * lines * 1.5) !== null) n++;
      return n;
    });
    expect(hits).toBe(100_000);
    expect(casting).toBeLessThan(30_000);

    const [report, reporting] = timed(`gap report over ${items.length} tracks`, () => gapReport(index, items));
    expect(reporting).toBeLessThan(120_000);
    if (process.env.OF3D_FIT_TIMES) console.log(times.join('\n'));

    // Every track's offsets, and nothing else.
    expect(report.uncovered).toEqual([]);
    expect(report.truncated).toBe(false);
    let worstHeight = 0;
    let worstSide = 0;
    for (let i = 0; i < lines; i++) {
      if (i % 16 === 15) continue;
      const [dv, dl] = off(i);
      const mine = report.gaps.filter((g) => g.id === `t${i}`);
      expect(mine.map((g) => g.direction), `track ${i}`).toEqual([...(dv ? ['up'] : []), ...(dl ? ['left'] : [])]);
      for (const g of mine) {
        if (g.suggestion.change === 'move') worstHeight = Math.max(worstHeight, Math.abs(g.suggestion.by[1] - dv));
        else if (g.suggestion.change === 'shift') worstSide = Math.max(worstSide, Math.abs(g.suggestion.right + dl));
        else throw new Error(`track ${i}: a level track off by one amount needs a move, not ${g.suggestion.change}`);
      }
    }
    // With 1 mm of noise, the suggested moves are right to a millimetre.
    expect(worstHeight).toBeLessThan(0.001);
    expect(worstSide).toBeLessThan(0.001);
    // The four lines without a track, whole, and the two things that look like belts.
    expect(report.surfaces.map((s) => [Math.round(s.centre[2] * 10) / 10, Math.round(s.length), s.confidence])).toEqual([
      [22.5, 100, 0.8],
      [46.5, 100, 0.8],
      [70.5, 100, 0.8],
      [94.5, 100, 0.8],
      [-6.5, 30, 0.6],
      [-5.7, 6, 0.6],
    ]);
  }, 300_000);
});
