// The wide merge fuzz (test/helpers/merge-fuzz-wide.ts): 2 to 5 approaches turning 5° to 175°,
// straight or ending in an arc, straight or turning exits, belt speeds of 0.3 to 2 m/s, loads up to
// 1.2 × 0.8 m, the three policies, and half of them ending in a divert. Every layout either raises a layout warning or runs with no
// overlaps and no lockups. Run in a child process, as it takes a minute or two.
import { describe, expect, it } from 'vitest';
import type { WideMergeResult } from './helpers/merge-fuzz-wide.js';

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

function fuzz(args: string[]): Promise<(WideMergeResult & { seed?: number })[]> {
  return new Promise((resolve, reject) => {
    const child = spawn(proc.execPath, [tsxCli!, fileURLToPath(new URL('./helpers/merge-fuzz-wide-run.ts', import.meta.url)), ...args], { stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    let err = '';
    child.stdout.on('data', (d: unknown) => (out += String(d)));
    child.stderr.on('data', (d: unknown) => (err += String(d)));
    child.on('error', reject);
    child.on('close', (code: number) => (code === 0 ? resolve(JSON.parse(out.trim().split('\n').at(-1)!)) : reject(new Error(`merge-fuzz-wide-run exited ${code}: ${err.slice(-2000)}`))));
  });
}

const bad = (rs: WideMergeResult[]) => rs.filter((r) => !r.warned.length && (r.overlaps > 0 || r.locked)).map((r) => ({ index: r.index, angles: r.angles, overlaps: r.overlaps, locked: r.locked }));

describe.skipIf(!tsxCli && !proc.env.OF3D_REQUIRE_BUILD)('wide merge fuzz (in a child process)', () => {
  it('36 seeded layouts and 6 that once failed: each warns, or runs with no overlaps and no lockups', async () => {
    if (!tsxCli) throw new Error('tsx (a devDependency) is not installed: run `npm ci` (or point OF3D_TSX at tsx/esm/api)');
    // Found by earlier runs of this fuzz (seeds 11 to 13): narrow-angle approaches with loads wider than the belt,
    // a load at the start of an approach lying in the merge zone, an exit load swinging round a turn into a waiting
    // load, and approaches whose start (or far end) lies beside the exit.
    const [seeded, pinned] = await Promise.all([fuzz(['36', '300', '11']), fuzz(['pick', '300', '11:59,11:94,11:110,12:48,12:80,13:38'])]);
    expect(seeded).toHaveLength(36);
    expect(bad(seeded)).toEqual([]);
    // Enough of them run unwarned to mean something.
    expect(seeded.filter((r) => !r.warned.length).length).toBeGreaterThanOrEqual(15);
    expect(bad(pinned)).toEqual([]);
    // Three of the pinned ones are layouts the merge can't keep apart: they now say so.
    expect(pinned.filter((r) => r.warned.length).map((r) => `${r.seed}:${r.index}`)).toEqual(['11:110', '12:48', '13:38']);
    for (const r of pinned) expect(r.delivered, `${r.seed}:${r.index}`).toBeGreaterThan(50);
  }, 600_000);
});
