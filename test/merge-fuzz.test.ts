// Merges found wanting by a seeded fuzz (test/helpers/merge-fuzz.ts), and the fuzz itself as a
// regression test: every random layout either runs with no overlaps and no lockups, or is one whose
// feeders' belts overlap before the merge, which now raises a warning that says how to fix it.
import { describe, expect, it } from 'vitest';
import { Path, Simulation, vec3 } from '../src/core/index.js';
import { type MergeResult } from './helpers/merge-fuzz.js';
import { inChild } from './helpers/child.js';

const mod = (m: string) => import(m) as Promise<any>;
const { spawn } = await mod('node:child_process');
const { existsSync } = await mod('node:fs');
const { fileURLToPath } = await mod('node:url');
const proc = (globalThis as any).process;

describe('merge fuzz findings', () => {
  // The pinned cases run in a child process (runMergeCasesById in test/helpers/merge-fuzz.ts):
  // each is seconds of solid work, and in the test worker they held it long enough under load
  // for Vitest's own messages to it to time out. The cases and checks are unchanged.
  const pinned = (ids: number[], policy?: 'first-come') => inChild<MergeResult[]>(new URL('./helpers/merge-fuzz.ts', import.meta.url), 'runMergeCasesById', 60, ids, 300, policy);

  it('three approaches with mixed sizes no longer lock up holding the merge against each other in a ring', async () => {
    // Each front load was past its entry against one other approach and waiting for the third.
    const ids = [29, 31];
    const rs = await pinned(ids, 'first-come');
    expect(rs).toHaveLength(ids.length);
    rs.forEach((r, k) => {
      expect(r.late, `case ${ids[k]} (${r.angles.join('/')})`).toBeGreaterThan(10);
      expect(r.overlaps).toBe(0);
    });
  }, 300_000);

  it('a feeder at more than 90° keeps clear of exit loads behind it, at any belt speeds', async () => {
    // A load leaning over the exit stopped a hair short of an exit load's way, which the exit then moved into.
    const ids = [0, 4, 40, 45];
    const rs = await pinned(ids);
    expect(rs).toHaveLength(ids.length);
    rs.forEach((r, k) => {
      expect(r.overlaps, `case ${ids[k]} (${r.angles.join('/')})`).toBe(0);
      expect(r.late).toBeGreaterThan(10);
    });
  }, 300_000);

  it('feeders whose belts overlap before the merge get a warning that says how to fix the layout', () => {
    const warns = (degrees: number[], y = (_i: number) => 0) => {
      const sim = new Simulation();
      sim.on('warning', () => {});
      const out = sim.track({ id: 'out', path: Path.line(vec3(0, 0, 0), vec3(8, 0, 0)) });
      degrees.forEach((deg, i) => {
        const a = (deg * Math.PI) / 180;
        sim.track({ id: `f${i}`, path: Path.line(vec3(-Math.cos(a) * 3, y(i), -Math.sin(a) * 3), vec3(0, 0, 0)) }).connect(out);
      });
      return sim.warnings.filter((w) => w.includes('belts overlap'));
    };
    const [w] = warns([0, 6]);
    expect(w).toMatch(/^Tracks "f0" and "f1" both lead into "out", but their belts overlap 3\.0 m before it, so their loads will touch/);
    expect(w).toMatch(/To fix the layout, spread them so the belts only meet in the last 3 m \(about 11° apart\), or join one into the other first/);
    expect(warns([0, 15])).toEqual([]);
    expect(warns([-90, 0, 90])).toEqual([]);
    // One of them comes down from a metre above: the belts pass over each other.
    expect(warns([0, 6], (i) => i)).toEqual([]);
  });
});

// tsx's command line, next to its esm/api entry (OF3D_TSX points at another copy, as in bench-pins.test.ts).
const tsxCli = ((): string | null => {
  const api = proc.env.OF3D_TSX ? new URL(proc.env.OF3D_TSX) : new URL('../node_modules/tsx/dist/esm/api/index.mjs', import.meta.url);
  const cli = fileURLToPath(new URL('../../cli.mjs', api));
  return existsSync(cli) ? cli : null;
})();

function fuzz(n: number, seconds: number): Promise<MergeResult[]> {
  return new Promise((resolve, reject) => {
    const child = spawn(proc.execPath, [tsxCli!, fileURLToPath(new URL('./helpers/merge-fuzz-run.ts', import.meta.url)), String(n), String(seconds)], { stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    let err = '';
    child.stdout.on('data', (d: unknown) => (out += String(d)));
    child.stderr.on('data', (d: unknown) => (err += String(d)));
    child.on('error', reject);
    child.on('close', (code: number) => (code === 0 ? resolve(JSON.parse(out.trim().split('\n').at(-1)!)) : reject(new Error(`merge-fuzz-run exited ${code}: ${err.slice(-2000)}`))));
  });
}

describe.skipIf(!tsxCli && !proc.env.OF3D_REQUIRE_BUILD)('merge fuzz (60 seeded layouts, in a child process)', () => {
  it('every layout runs with no overlaps and no lockups, unless it warned that its belts overlap', async () => {
    if (!tsxCli) throw new Error('tsx (a devDependency) is not installed: run `npm ci` (or point OF3D_TSX at tsx/esm/api)');
    const results = await fuzz(60, 400);
    expect(results).toHaveLength(60);
    const bad = results.filter((r) => !r.beltsWarned && (r.overlaps > 0 || r.late < 5));
    expect(bad).toEqual([]);
    // The warned layouts are those with two feeders within about 10° of each other: 10 of the 60.
    const warned = results.filter((r) => r.beltsWarned);
    for (const r of warned) expect(Math.min(...r.angles.flatMap((a, i) => r.angles.slice(i + 1).map((b) => Math.abs(a - b))))).toBeLessThanOrEqual(10);
    expect(warned.map((r) => r.index)).toEqual([7, 12, 26, 35, 36, 37, 38, 52, 53, 55]);
  }, 600_000);
});
