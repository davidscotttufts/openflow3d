// The two-approach merge ring: loads a1 ahead of a2 on one approach, b on the other; b holds the merge
// against a1, a2 is past its entry against b, a2 waits behind a1. Searched for deliberately (static
// conditions over size triples, and seeded runs built to provoke it) and never found: merge entries
// against a bigger load lie earlier on both approaches, so the two conditions it needs pull opposite
// ways. The search found other two-approach lockups and overlaps instead; their fixes are pinned here.
import { describe, expect, it } from 'vitest';
import { type RingResult } from './helpers/merge-ring.js';
import { inChild } from './helpers/child.js';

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

function run(args: string[]): Promise<RingResult[]> {
  return new Promise((resolve, reject) => {
    const child = spawn(proc.execPath, [tsxCli!, fileURLToPath(new URL('./helpers/merge-ring-run.ts', import.meta.url)), ...args], { stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    let err = '';
    child.stdout.on('data', (d: unknown) => (out += String(d)));
    child.stderr.on('data', (d: unknown) => (err += String(d)));
    child.on('error', reject);
    child.on('close', (code: number) => (code === 0 ? resolve(JSON.parse(out.trim().split('\n').at(-1)!)) : reject(new Error(`merge-ring-run exited ${code}: ${err.slice(-2000)}`))));
  });
}

// The pinned cases run in a child process, like the search below: each is seconds of solid
// computation, and in the test worker they held it long enough under load for Vitest's own
// messages to time out ("Timeout calling onTaskUpdate"), and one test ran past 60 s.
// 300 s per test is room for a machine at load average 50 or more, or CI.
const PINNED_TIMEOUT = 300_000;
const pinned = async (...ids: number[]): Promise<RingResult[]> => {
  if (!tsxCli) throw new Error('tsx (a devDependency) is not installed: run `npm ci` (or point OF3D_TSX at tsx/esm/api)');
  return run([`cases=${ids.join(',')}`, '240']);
};

describe.skipIf(!tsxCli && !proc.env.OF3D_REQUIRE_BUILD)('two-approach merges found wanting by the ring search', () => {
  it('a load waiting its turn ("alternate") does not wait for an approach its own track holds back', async () => {
    // b1 yielded to a, a was held by b2 (bigger, so past its entry against a), and b2 waited behind b1.
    const [r] = await pinned(149);
    expect(r!.late).toBeGreaterThan(10);
    expect(r!.overlaps).toBe(0);
  }, PINNED_TIMEOUT);

  it('on an approach turning more than 90°, a load keeps out of the way of every load ahead of it, not just the next', async () => {
    // The third load stood where the front one would travel once on the exit, so the front could never leave.
    const ids = [98, 191, 471];
    const rs = await pinned(...ids);
    rs.forEach((r, k) => {
      expect(r.late, `case ${ids[k]}`).toBeGreaterThan(10);
      expect(r.overlaps).toBe(0);
    });
    expect(rs).toHaveLength(3);
  }, PINNED_TIMEOUT);

  it('a load stopped at its merge entry does not count as in the way of the other approach', async () => {
    // Merge entries and the exit-lane check were sampled differently; at the entry they disagreed and both approaches waited.
    const [r] = await pinned(189);
    expect(r!.late).toBeGreaterThan(10);
  }, PINNED_TIMEOUT);

  it('a short approach whose start lies in the merge takes no load while the other approach holds it', async () => {
    // The new load appeared on top of a load waiting on the other approach.
    const [r] = await pinned(83);
    expect(r!.overlaps).toBe(0);
  }, PINNED_TIMEOUT);
});

describe('two-approach ring: static check', () => {
  it('static check: the ring needs two conditions that no size triple meets at once', async () => {
    for (const seed of [11, 12, 13, 14, 15]) {
      // In a child process, like the pinned cases: each seed is a second or more of solid work.
      const s = await inChild<{ tried: number; possible: number; closest: number }>(new URL('./helpers/merge-ring.ts', import.meta.url), 'ringStatic', 5, 40, seed);
      expect(s.tried).toBeGreaterThan(100);
      expect(s.possible).toBe(0);
      expect(s.closest).toBeLessThan(0);
    }
    // A few seconds alone; 21 s at load average 100, so the budget needs room.
  }, PINNED_TIMEOUT);
});

describe.skipIf(!tsxCli && !proc.env.OF3D_REQUIRE_BUILD)('two-approach ring search (seeded, in a child process)', () => {
  it('cases built to provoke the ring: no ring, no lockup, no overlap', async () => {
    if (!tsxCli) throw new Error('tsx (a devDependency) is not installed: run `npm ci` (or point OF3D_TSX at tsx/esm/api)');
    // OF3D_RING_CASES=500 runs the full search (about 12 minutes; 0 rings, lockups or overlaps as of this change); the default 20 keeps the suite quick.
    const n = Number(proc.env.OF3D_RING_CASES ?? 20);
    const results = await run([String(n), '240']);
    expect(results).toHaveLength(n);
    expect(results.filter((r) => r.ringSamples > 0)).toEqual([]);
    expect(results.filter((r) => r.late < 3 || r.overlaps > 0)).toEqual([]);
  }, 1_800_000);
});
