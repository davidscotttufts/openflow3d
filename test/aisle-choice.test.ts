// Order release: which aisle serves a line when every retrieval queue is equally
// short. 'rotate' (default) spreads the work; 'first' keeps the order of `from`.
import { describe, expect, it } from 'vitest';
import { Simulation } from '../src/core/index.js';
import { PickRelease } from '../src/core/demand.js';
import { buildScenario, validateScenario } from '../src/scenario/index.js';

const mod = (m: string) => import(m) as Promise<any>;
const { readFileSync } = await mod('node:fs');
const fc = JSON.parse(readFileSync(new URL('../examples/scenarios/fulfilment-centre.json', import.meta.url), 'utf8'));
const withChoice = (choice?: string) => ({ ...fc, demand: fc.demand.map((d: any) => ({ ...d, release: { ...d.release, ...(choice ? { aisleChoice: choice } : {}) } })) });

/**
 * Runs in 60 s pieces and lets the event loop turn between them: run whole, these three
 * runs held the test worker for over 10 s at a time on a loaded machine, long enough for
 * Vitest's own messages to the worker to time out ("Timeout calling onTaskUpdate").
 * advanceTo in pieces takes exactly the steps run() would; run(0) at the end sends 'end'.
 */
async function liftBusy(spec: unknown, seconds: number, seed = 3) {
  const sim = new Simulation({ seed, dt: (spec as { dt?: number }).dt });
  const built = buildScenario(sim, spec as never);
  for (let t = 60; t < seconds; t += 60) {
    sim.advanceTo(t);
    await new Promise((r) => setTimeout(r, 0));
  }
  sim.advanceTo(seconds);
  sim.run(0);
  const kpis = Object.fromEntries(built.kpis.map((k) => [k.name, k.value(sim)]));
  const lifts = Array.from({ length: 8 }, (_, i) => kpis[`aisle${i + 1} lift out busy`] as number);
  return { kpis, lifts };
}

describe('PickRelease aisleChoice', () => {
  it("'rotate' (the default) spreads lift work over every aisle; 'first' piles it on the first", async () => {
    const first = await liftBusy(withChoice('first'), 1200);
    // It concentrates work: the last aisle's lift barely moves.
    expect(first.lifts[7]).toBeLessThan(0.02);
    expect(first.lifts[0]).toBeGreaterThan(0.5);
    const rot = await liftBusy(withChoice(), 1200);
    // Explicit 'rotate' is the default, number for number.
    expect((await liftBusy(withChoice('rotate'), 1200)).kpis).toEqual(rot.kpis);
    for (const b of rot.lifts) expect(b).toBeGreaterThan(0.15);
    expect(Math.max(...rot.lifts) / Math.min(...rot.lifts)).toBeLessThan(1.6);
    // Spreading the work keeps up as well: over 12 seeds the difference is 2 ± 97 lines an hour of
    // about 1,900. One 20-minute run varies by 8% either way, so compare the means of four.
    const lines = (r: typeof first) => r.kpis['Order lines / h'] as number;
    let a = lines(first);
    let b = lines(rot);
    for (const seed of [4, 5, 6]) {
      a += lines(await liftBusy(withChoice('first'), 1200, seed));
      b += lines(await liftBusy(withChoice('rotate'), 1200, seed));
    }
    expect(b).toBeGreaterThanOrEqual(0.9 * a);
  }, 240_000);

  it('is checked by the validator and by PickRelease', () => {
    expect(validateScenario(withChoice('rotate'))).toEqual([]);
    const bad = validateScenario(withChoice('random'));
    expect(bad.map((i) => i.path)).toContain('demand[0].release.aisleChoice');
    expect(bad.find((i) => i.path.endsWith('aisleChoice'))!.message).toMatch(/must be "first".*or "rotate"/);
    const sim = new Simulation({ seed: 1 });
    expect(() => new PickRelease(sim, { storage: [], stations: [{ id: 's', canAccept: () => true } as never], aisleChoice: 'random' as never })).toThrow(/aisleChoice/);
  });
});
