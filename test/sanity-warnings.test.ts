// The "station outputs", "fleet traffic", "fleet lockups" and "station places" sanity checks (src/ai/checks.ts):
// each warns on the scenarios that showed the mistake in an assistant benchmark run
// (test/fixtures/agents-bench/round1, round2 and round3) and stays quiet on every benchmark reference and every
// bundled example. They only read the run, so no figure of any run changes.
import { describe, expect, it } from 'vitest';
import { inChild } from './helpers/child.js';

const mod = (m: string) => import(m) as Promise<any>;
const { readdirSync, readFileSync, statSync } = await mod('node:fs');
const { join } = await mod('node:path');

type Found = { file: string; runs: { seed: number; checks: { name: string; status: string; detail: string }[] }[] }[];
const job = new URL('./helpers/jobs/sanity-warnings.ts', import.meta.url);
const F = 'test/fixtures/agents-bench/round1/';
const warned = (r: Found[number], name: string) => r.runs.every((x) => x.checks.some((c) => c.name === name && c.status === 'warn'));
const quiet = (r: Found[number]) => r.runs.flatMap((x) => x.checks.filter((c) => c.status !== 'pass').map((c) => `${r.file} seed ${x.seed}: ${c.name} ${c.status}: ${c.detail}`));

/** Every scenario JSON (version 1, with nodes) under the bundled examples and the cookbook. */
function examples(): string[] {
  const out: string[] = [];
  const walk = (d: string) => {
    for (const f of readdirSync(d) as string[]) {
      const p = join(d, f);
      if (statSync(p).isDirectory()) {
        if (f !== 'node_modules') walk(p);
      } else if (p.endsWith('.json')) {
        try {
          const j = JSON.parse(readFileSync(p, 'utf8'));
          if (j && j.version === 1 && Array.isArray(j.nodes)) out.push(p);
        } catch {
          // not JSON we can read: not a scenario
        }
      }
    }
  };
  walk('examples');
  walk('docs/cookbook');
  return out.sort();
}

describe('station outputs, fleet traffic, fleet lockups and station places sanity checks', () => {
  it('warn on stations with no output and on fleets whose vehicles keep waiting for lanes', async () => {
    const files = ['H-shared-crew-3', 'S-amr-shuttle-run-1', 'S-amr-shuttle-run-2', 'S-amr-shuttle-run-3', 'H-amr-shuttle-run-2', 'S-fleet-sizing-2', 'S-fleet-sizing-3', 'H-fleet-sizing-3'].map((f) => `${F}${f}.json`);
    const got = await inChild<Found>(job, 'fileWarnings', files, [1, 2, 3]);
    const [crew, ...fleets] = got;
    expect(warned(crew!, 'station outputs'), JSON.stringify(crew)).toBe(true);
    expect(crew!.runs[0]!.checks.find((c) => c.name === 'station outputs')!.detail).toMatch(/no output.*without reaching a sink/);
    for (const f of fleets) expect(warned(f, 'fleet traffic'), JSON.stringify(f.runs[0])).toBe(true);
    expect(fleets[0]!.runs[0]!.checks.find((c) => c.name === 'fleet traffic')!.detail).toMatch(/waypoints every few metres.*homes/);
  }, 120_000);

  it('"fleet lockups" warns on loops of two-way lanes whose vehicles meet head-on and lock up', async () => {
    const R2 = 'test/fixtures/agents-bench/round2/';
    const [h2, h3] = await inChild<Found>(job, 'fileWarnings', [`${R2}H-amr-shuttle-run-2.json`, `${R2}H-amr-shuttle-run-3.json`], [1, 2, 3]);
    const lockups = (r: Found[number]) => r.runs.map((x) => x.checks.find((c) => c.name === 'fleet lockups')!.status);
    expect(lockups(h3!)).toEqual(['warn', 'warn', 'warn']);
    // #2 locks up on seed 1 only: its lanes are as wrong, its vehicles get past each other more often.
    expect(lockups(h2!)[0]).toBe('warn');
    expect(h3!.runs[0]!.checks.find((c) => c.name === 'fleet lockups')!.detail).toMatch(/locked up \d+ times.*two-way unless marked "one-way".*loop of one-way lanes/);
  }, 120_000);

  it('"station places" warns on picker stations given capacity 3 (taken for room to wait)', async () => {
    const R3 = 'test/fixtures/agents-bench/round3/';
    const [h2] = await inChild<Found>(job, 'fileWarnings', [`${R3}H-two-pickers-2.json`], [1, 2, 3]);
    expect(warned(h2!, 'station places'), JSON.stringify(h2!.runs[0])).toBe(true);
    expect(h2!.runs[0]!.checks.find((c) => c.name === 'station places')!.detail).toMatch(/^pickA \(capacity 3, 0\.\d+ loads in work on average\), pickB .* use fewer than one place on average: "capacity" is loads worked on at once .*not room to wait/);
  }, 120_000);

  it('"arrivals turned away" names a track whose stations share its end, and only then', async () => {
    const R3 = 'test/fixtures/agents-bench/round3/';
    const arrivals = ['arrivals turned away'];
    const got = await inChild<Found>(job, 'fileWarnings', ['S-two-pickers-1', 'H-two-pickers-1', 'H-two-pickers-3'].map((f) => `${R3}${f}.json`), [1], arrivals);
    const detail = (r: Found[number]) => r.runs[0]!.checks[0]!;
    for (const r of got) expect(detail(r).status, r.file).toBe('warn');
    expect(detail(got[0]!).detail).toMatch(/At the end of "belt" a load waits for its station and holds up those behind, even while another station is free: give each station its own short spur\.$/);
    expect(detail(got[2]!).detail).toContain('At the end of "infeed"');
    // The reference turns 2 arrivals away on seed 3 too, but each station has its own spur: no hint.
    const [ref] = await inChild<Found>(job, 'referenceWarnings', ['two-pickers'], [3], arrivals);
    expect(detail(ref!).status).toBe('warn');
    expect(detail(ref!).detail).not.toContain('spur');
  }, 120_000);

  it('stay quiet when the same layouts have waypoints every few metres and homes off the path', async () => {
    const got = await inChild<Found>(job, 'fileWarnings', [`${F}var-S-amr-2-fine-homes.json`, `${F}var-S-fleet-sizing-2-sub5.json`], [1, 2, 3]);
    for (const r of got) {
      expect(quiet(r)).toEqual([]);
      expect(r.runs.every((x) => x.checks.some((c) => c.name === 'fleet traffic' && c.status === 'pass'))).toBe(true);
    }
  }, 120_000);

  it('stay quiet on every benchmark reference (grading seeds)', async () => {
    // The fleet and station references on all three grading seeds; the 24-hour demand ones once.
    const got = [
      ...(await inChild<Found>(job, 'referenceWarnings', ['two-pickers', 'three-packers', 'mm1-time-in-system', 'shared-crew', 'crew-four-stations', 'amr-shuttle-run', 'single-forklift', 'fleet-sizing', 'amr-breakdown', 'gtp-single-line'], [1, 2, 3])),
      ...(await inChild<Found>(job, 'referenceWarnings', [], [1])),
    ];
    expect(got.flatMap(quiet)).toEqual([]);
  }, 240_000);

  it('stay quiet on every bundled example and cookbook scenario', async () => {
    const files = examples();
    expect(files.length).toBeGreaterThan(20);
    const got = await inChild<Found>(job, 'fileWarnings', files, [1]);
    expect(got.flatMap(quiet)).toEqual([]);
    // The fleet examples were checked: each has a passing "fleet traffic" and "fleet lockups".
    expect(got.filter((r) => r.runs[0]!.checks.some((c) => c.name === 'fleet traffic')).length).toBeGreaterThanOrEqual(8);
    expect(got.filter((r) => r.runs[0]!.checks.some((c) => c.name === 'fleet lockups')).length).toBeGreaterThanOrEqual(8);
  }, 240_000);
});
