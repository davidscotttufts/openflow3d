// The published benchmark figures, pinned: docs/learning.md (bench/dispatch.ts)
// and docs/equipment.md (bench/pibt-grid.ts). Both changed once without anyone
// noticing (#32's lockup rescue made waypoint reservation better), so an
// engine change that moves them must fail here and update the docs with it.
//
// Each bench takes tens of seconds of solid computation. It runs in a child
// process (tsx), awaited, so the test worker stays responsive to Vitest under
// load instead of blocking its thread.
import { describe, expect, it } from 'vitest';

const mod = (m: string) => import(m) as Promise<any>;
const { spawn } = await mod('node:child_process');
const { existsSync } = await mod('node:fs');
const { fileURLToPath } = await mod('node:url');
const proc = (globalThis as any).process;

// tsx's command line, next to its esm/api entry (OF3D_TSX points at another copy, as in pool-node.test.ts).
const tsxCli = ((): string | null => {
  const api = proc.env.OF3D_TSX ? new URL(proc.env.OF3D_TSX) : new URL('../node_modules/tsx/dist/esm/api/index.mjs', import.meta.url);
  const cli = fileURLToPath(new URL('../../cli.mjs', api));
  return existsSync(cli) ? cli : null;
})();
const requireTsx = !!proc.env.OF3D_REQUIRE_BUILD;
// These run for minutes. With the rest of the suite beside them, Vitest's own messages to
// the worker time out on a two-core CI runner ("Timeout calling onTaskUpdate") though every
// test passes. So they run only when asked, in their own CI step: OF3D_BENCH_PINS=1.
const wanted = !!proc.env.OF3D_BENCH_PINS;

function bench(script: string, args: string[]): Promise<any> {
  return new Promise((resolve, reject) => {
    const child = spawn(proc.execPath, [tsxCli!, fileURLToPath(new URL(`../bench/${script}`, import.meta.url)), ...args], { stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    let err = '';
    child.stdout.on('data', (d: unknown) => (out += String(d)));
    child.stderr.on('data', (d: unknown) => (err += String(d)));
    child.on('error', reject);
    child.on('close', (code: number) => {
      if (code !== 0) return reject(new Error(`bench/${script} exited ${code}: ${err.slice(-2000)}`));
      try {
        resolve(JSON.parse(out.trim().split('\n').at(-1)!));
      } catch {
        reject(new Error(`bench/${script} printed no JSON: ${out.slice(-500)}`));
      }
    });
  });
}

const r1 = (x: number) => Math.round(x * 10) / 10;
const r2 = (x: number) => Math.round(x * 100) / 100;

describe.skipIf(!wanted || (!tsxCli && !requireTsx))('published benchmark figures', () => {
  it('bench/dispatch.ts, corridor, reserve, 30 held-out seeds: 69.4 -> 71.4 loads/h, +2.0 [0.6, 3.3], significant', async () => {
    if (!tsxCli) throw new Error('tsx (a devDependency) is not installed: run `npm ci` (or point OF3D_TSX at tsx/esm/api)');
    const r = await bench('dispatch.ts', ['--json', 'corridor', 'reserve']);
    expect(r.weights.map((w: number) => Math.round(w * 1000) / 1000)).toEqual([-0.211, -0.208, -3.876, -1.068]);
    const d = r.trained.find((x: { kpi: string }) => x.kpi === 'Delivered / h');
    expect([d.base.mean, d.variant.mean, d.diff.mean, d.diff.low, d.diff.high].map(r1)).toEqual([69.4, 71.4, 2, 0.6, 3.3]);
    expect(d.significant).toBe(true);
  }, 600_000);

  it('bench/pibt-grid.ts: PIBT delivers 1.19× to 0.93× what reservation does with its untangling; fleet-wide and per-vehicle standstills', async () => {
    if (!tsxCli) throw new Error('tsx (a devDependency) is not installed: run `npm ci` (or point OF3D_TSX at tsx/esm/api)');
    const rows = await bench('pibt-grid.ts', ['--json']);
    expect(rows.map((r: { vehicles: number; reserve: number; pibt: number; ratio: number; lockups: number }) => [r.vehicles, Math.round(r.reserve * 20), Math.round(r.pibt * 20), r2(r.ratio), r.lockups])).toEqual([
      // vehicles, loads delivered over the 20 runs (reserve, pibt), ratio, reserve lockups
      [8, 11729, 13922, 1.19, 0],
      [16, 14003, 16616, 1.19, 0],
      [24, 10344, 10625, 1.03, 0],
      [32, 7200, 6698, 0.93, 0],
    ]);
    for (const r of rows) expect(r.stallPibt).toBeLessThan(10);
    // docs/equipment.md: fleet-wide, no vehicle started a move for at most 4.4 s; per vehicle on its way, the longest standstill.
    expect(Math.max(...rows.map((r: { stallPibt: number }) => r.stallPibt))).toBeCloseTo(4.4, 5);
    // docs/equipment.md: "(the default: up to 13 s)".
    expect(Math.max(...rows.map((r: { stallReserve: number }) => r.stallReserve))).toBeCloseTo(12.5, 5);
    expect(rows.map((r: { stillPibt: number; stillReserve: number }) => [Math.round(r.stillPibt), Math.round(r.stillReserve)])).toEqual([
      [24, 48],
      [58, 61],
      [124, 110],
      [194, 174],
    ]);
  }, 600_000);

  it('bench/lockup-fuzz.ts: 300 random corridors with spurs and fewer vehicles than spurs all recover from every lockup', async () => {
    if (!tsxCli) throw new Error('tsx (a devDependency) is not installed: run `npm ci` (or point OF3D_TSX at tsx/esm/api)');
    const r = await bench('lockup-fuzz.ts', ['--json', '--cases', '300']);
    // Before the one-at-a-time rescue, about one case in eight locked up for good.
    expect(r.stuck).toEqual([]);
    expect([r.cases, r.lockedUpCases, r.lockups, r.maxGap]).toEqual([300, 133, 1537, 760]);
  }, 600_000);
});
