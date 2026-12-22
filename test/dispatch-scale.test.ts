// bench/dispatch-scale.ts: learned dispatch at 10, 25 and 50 vehicles. The full
// study takes about an hour and is not pinned (its figures are in
// bench/results/dispatch-scale.json and docs/learning.md). These tests run the
// CI-sized `--quick` study and check its shape and that it repeats exactly, not
// its figures.
import { describe, expect, it } from 'vitest';
import { LAYOUTS, QUICK, measuredRun, paired, parseArgs, scaleScenario, scaleStudy, withPolicy } from '../bench/dispatch-scale.js';
import { runScenario, validateScenario } from '../src/scenario/index.js';

const mod = (m: string) => import(m) as Promise<any>;
const { spawn } = await mod('node:child_process');
const { existsSync } = await mod('node:fs');
const { fileURLToPath } = await mod('node:url');
const proc = (globalThis as any).process;

// tsx's command line, next to its esm/api entry (OF3D_TSX points at another copy, as in bench-pins.test.ts).
const tsxCli = ((): string | null => {
  const api = proc.env.OF3D_TSX ? new URL(proc.env.OF3D_TSX) : new URL('../node_modules/tsx/dist/esm/api/index.mjs', import.meta.url);
  const cli = fileURLToPath(new URL('../../cli.mjs', api));
  return existsSync(cli) ? cli : null;
})();

function runQuick(): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = spawn(proc.execPath, [tsxCli!, fileURLToPath(new URL('../bench/dispatch-scale.ts', import.meta.url)), '--quick', '--json'], { stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    let err = '';
    child.stdout.on('data', (d: unknown) => (out += String(d)));
    child.stderr.on('data', (d: unknown) => (err += String(d)));
    child.on('error', reject);
    child.on('close', (code: number) => (code === 0 ? resolve(out.trim()) : reject(new Error(`bench/dispatch-scale.ts exited ${code}: ${err.slice(-2000)}`))));
  });
}

describe('bench/dispatch-scale.ts layouts', () => {
  it('builds a valid grid for each size, with the fleet, pickups, drop-offs and homes it says', () => {
    for (const v of [10, 25, 50] as const) {
      const s = scaleScenario(v, 'pibt');
      expect(validateScenario(s)).toEqual([]);
      const fleet = (s.nodes as any[]).find((n) => n.type === 'fleet');
      const L = LAYOUTS[v];
      expect(fleet.vehicles).toBe(v);
      expect(fleet.traffic).toBe('pibt');
      expect(Object.keys(fleet.waypoints)).toHaveLength(L.cols * L.rows);
      expect(fleet.pickups).toHaveLength(L.pickups);
      expect(fleet.dropoffs).toHaveLength(L.dropoffs);
      expect(new Set(fleet.homes).size).toBe(v);
      // No two stops or homes on one waypoint.
      const at = [...fleet.pickups.map((p: any) => p.at), ...fleet.dropoffs.map((d: any) => d.at), ...fleet.homes];
      expect(new Set(at).size).toBe(at.length);
      // Demand adds up to the layout's figure.
      const rate = (s.nodes as any[]).filter((n) => n.type === 'source').reduce((a, n) => a + n.rate, 0);
      expect(rate).toBeCloseTo(L.demand, 6);
    }
  });

  it('refuses a size, demand or argument it does not know, naming it', () => {
    expect(() => scaleScenario(12 as any)).toThrow(/vehicles must be 10, 25 or 50, not 12/);
    expect(() => scaleScenario(10, 'reserve', 0)).toThrow(/demand must be > 0/);
    expect(() => parseArgs(['--size', '30'])).toThrow(/--size must be 10, 25 or 50, not "30"/);
    expect(() => parseArgs(['--traffic', 'fast'])).toThrow(/--traffic must be reserve or pibt/);
    expect(() => parseArgs(['--qick'])).toThrow(/unknown argument "--qick"/);
    expect(parseArgs(['--quick'])).toEqual({ json: false, quick: true, sizes: [10], traffics: ['reserve', 'pibt'] });
    expect(parseArgs(['--size', '50', '--traffic', 'pibt', '--json'])).toEqual({ json: true, quick: false, sizes: [50], traffics: ['pibt'] });
  });

  it('loads reach the drop-off their destination names, and a run measures what it says', () => {
    // Every sink gets loads: without the destination, every load would go to the first drop-off.
    for (const v of [10, 25] as const) {
      const { sim } = runScenario(scaleScenario(v, 'reserve'), { seed: 1, duration: 600 });
      for (let k = 0; k < LAYOUTS[v].dropoffs; k++) expect(sim.metrics.count(`out${k}.consumed`)).toBeGreaterThan(0);
      expect(sim.metrics.count('amr.unreachable')).toBe(0);
    }
    const r = measuredRun(scaleScenario(10, 'reserve'), 1, 600);
    expect(r.perHour).toBeGreaterThan(0);
    expect(r.offeredPerHour).toBeGreaterThanOrEqual(r.perHour);
    for (const k of ['busy', 'stillShare'] as const) expect(r[k]).toBeGreaterThan(0), expect(r[k]).toBeLessThanOrEqual(1);
    expect(r.still).toBeGreaterThan(0);
    expect(r.lockups).toBeGreaterThanOrEqual(0);
    // A policy changes the run; the same seed repeats it.
    expect(measuredRun(scaleScenario(10, 'reserve'), 1, 600)).toEqual(r);
    expect(measuredRun(withPolicy(scaleScenario(10, 'reserve'), 'fleet.random'), 1, 600)).not.toEqual(r);
  }, 30_000);

  it('pairs differences by seed', () => {
    const p = paired([10, 12, 14], [12, 14, 16]);
    expect([p.base, p.variant, p.diff, p.low, p.high]).toEqual([12, 14, 2, 2, 2]);
    expect(p.significant).toBe(true);
    expect([p.better, p.worse]).toEqual([3, 0]);
    expect(paired([10, 12], [11, 13]).significant).toBe(false); // two seeds, the same difference: no interval
    const q = paired([10, 12, 14], [11, 11, 15]);
    expect(q.significant).toBe(false);
    expect(q.low).toBeLessThan(0);
  });
});

describe('bench/dispatch-scale.ts --quick', () => {
  it('has a row per traffic mode with every arm, paired difference and standstill measure, and repeats exactly', () => {
    const a = scaleStudy(QUICK, [10]);
    expect(a.config).toEqual(QUICK);
    expect(a.rows.map((r) => [r.vehicles, r.traffic])).toEqual([
      [10, 'reserve'],
      [10, 'pibt'],
    ]);
    for (const r of a.rows) {
      expect(r.weights).toHaveLength(4);
      expect(r.training.runs).toBeLessThanOrEqual(QUICK.budget);
      for (const arm of [r.rule, r.trained, r.nullControl, r.shuffled]) {
        expect(arm.perSeed).toHaveLength(QUICK.heldOut.length);
        for (const k of ['perHour', 'offeredPerHour', 'busy', 'stillShare', 'stillMax', 'stallMax', 'lockups'] as const) expect(Number.isFinite(arm[k])).toBe(true);
      }
      for (const d of [r.trainedVsRule, r.nullVsRule, r.shuffledVsRule]) {
        expect(d.low).toBeLessThanOrEqual(d.diff);
        expect(d.high).toBeGreaterThanOrEqual(d.diff);
        expect(d.better + d.worse).toBeLessThanOrEqual(QUICK.heldOut.length);
      }
      expect(r.trainedVsRule.base).toBe(r.rule.perHour);
      expect(r.trainedVsRule.variant).toBe(r.trained.perHour);
    }
    expect(JSON.stringify(scaleStudy(QUICK, [10]))).toBe(JSON.stringify(a));
  }, 30_000);

  it.skipIf(!tsxCli && !proc.env.OF3D_REQUIRE_BUILD)('the command line prints the same study as JSON', async () => {
    if (!tsxCli) throw new Error('tsx (a devDependency) is not installed: run `npm ci` (or point OF3D_TSX at tsx/esm/api)');
    expect(await runQuick()).toBe(JSON.stringify(scaleStudy(QUICK, [10])));
  }, 30_000);
});
