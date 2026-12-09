// The two-approach merge ring: loads a1 ahead of a2 on one approach, b on the other; b holds the merge
// against a1, a2 is past its entry against b, a2 waits behind a1. Searched for deliberately (static
// conditions over size triples, and seeded runs built to provoke it) and never found: merge entries
// against a bigger load lie earlier on both approaches, so the two conditions it needs pull opposite
// ways. The search found other two-approach lockups and overlaps instead; their fixes are pinned here.
import { describe, expect, it } from 'vitest';
import { ringCases, ringStatic, runRingCase, type RingResult } from './helpers/merge-ring.js';

const mod = (m: string) => import(m) as Promise<any>;
const { spawn } = await mod('node:child_process');
const { existsSync } = await mod('node:fs');
const { fileURLToPath } = await mod('node:url');
const proc = (globalThis as any).process;

const cases = ringCases(500);
// Lets Vitest's worker answer between runs (each takes a second or so of solid computation).
const breathe = () => new Promise((r) => setTimeout(r, 0));

describe('two-approach merges found wanting by the ring search', () => {
  it('a load waiting its turn ("alternate") does not wait for an approach its own track holds back', () => {
    // b1 yielded to a, a was held by b2 (bigger, so past its entry against a), and b2 waited behind b1.
    const r = runRingCase(cases[149]!);
    expect(r.result.late).toBeGreaterThan(10);
    expect(r.result.overlaps).toBe(0);
  }, 60_000);

  it('on an approach turning more than 90°, a load keeps out of the way of every load ahead of it, not just the next', async () => {
    // The third load stood where the front one would travel once on the exit, so the front could never leave.
    for (const i of [98, 191, 471]) {
      await breathe();
      const r = runRingCase(cases[i]!);
      expect(r.result.late, `case ${i}`).toBeGreaterThan(10);
      expect(r.result.overlaps).toBe(0);
    }
  }, 60_000);

  it('a load stopped at its merge entry does not count as in the way of the other approach', () => {
    // Merge entries and the exit-lane check were sampled differently; at the entry they disagreed and both approaches waited.
    const r = runRingCase(cases[189]!);
    expect(r.result.late).toBeGreaterThan(10);
  }, 60_000);

  it('a short approach whose start lies in the merge takes no load while the other approach holds it', () => {
    // The new load appeared on top of a load waiting on the other approach.
    const r = runRingCase(cases[83]!);
    expect(r.result.overlaps).toBe(0);
  }, 60_000);

  it('static check: the ring needs two conditions that no size triple meets at once', async () => {
    for (const seed of [11, 12, 13, 14, 15]) {
      await breathe();
      const s = ringStatic(5, 40, seed);
      expect(s.tried).toBeGreaterThan(100);
      expect(s.possible).toBe(0);
      expect(s.closest).toBeLessThan(0);
    }
  }, 60_000);
});

// tsx's command line, next to its esm/api entry (OF3D_TSX points at another copy, as in bench-pins.test.ts).
const tsxCli = ((): string | null => {
  const api = proc.env.OF3D_TSX ? new URL(proc.env.OF3D_TSX) : new URL('../node_modules/tsx/dist/esm/api/index.mjs', import.meta.url);
  const cli = fileURLToPath(new URL('../../cli.mjs', api));
  return existsSync(cli) ? cli : null;
})();

function search(n: number, seconds: number): Promise<RingResult[]> {
  return new Promise((resolve, reject) => {
    const child = spawn(proc.execPath, [tsxCli!, fileURLToPath(new URL('./helpers/merge-ring-run.ts', import.meta.url)), String(n), String(seconds)], { stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    let err = '';
    child.stdout.on('data', (d: unknown) => (out += String(d)));
    child.stderr.on('data', (d: unknown) => (err += String(d)));
    child.on('error', reject);
    child.on('close', (code: number) => (code === 0 ? resolve(JSON.parse(out.trim().split('\n').at(-1)!)) : reject(new Error(`merge-ring-run exited ${code}: ${err.slice(-2000)}`))));
  });
}

describe.skipIf(!tsxCli && !proc.env.OF3D_REQUIRE_BUILD)('two-approach ring search (seeded, in a child process)', () => {
  it('cases built to provoke the ring: no ring, no lockup, no overlap', async () => {
    if (!tsxCli) throw new Error('tsx (a devDependency) is not installed: run `npm ci` (or point OF3D_TSX at tsx/esm/api)');
    // OF3D_RING_CASES=500 runs the full search (about 12 minutes; 0 rings, lockups or overlaps as of this change); the default 20 keeps the suite quick.
    const n = Number(proc.env.OF3D_RING_CASES ?? 20);
    const results = await search(n, 240);
    expect(results).toHaveLength(n);
    expect(results.filter((r) => r.ringSamples > 0)).toEqual([]);
    expect(results.filter((r) => r.late < 3 || r.overlaps > 0)).toEqual([]);
  }, 1_800_000);
});
