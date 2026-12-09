// Order release: which aisle serves a line when every retrieval queue is equally
// short. 'first' (default) keeps the order of `from`; 'rotate' spreads the work.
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
async function liftBusy(spec: unknown, seconds: number) {
  const sim = new Simulation({ seed: 3, dt: (spec as { dt?: number }).dt });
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
  it("'rotate' spreads lift work over every aisle; 'first' (the default) is unchanged", async () => {
    const first = await liftBusy(withChoice(), 1200);
    // The default concentrates work: the last aisle's lift barely moves.
    expect(first.lifts[7]).toBeLessThan(0.02);
    expect(first.lifts[0]).toBeGreaterThan(0.5);
    // Explicit 'first' is the default, number for number.
    expect((await liftBusy(withChoice('first'), 1200)).kpis).toEqual(first.kpis);
    const rot = await liftBusy(withChoice('rotate'), 1200);
    for (const b of rot.lifts) expect(b).toBeGreaterThan(0.15);
    expect(Math.max(...rot.lifts) / Math.min(...rot.lifts)).toBeLessThan(1.6);
    // Spreading the work keeps up about as well (within 5% here; over seeds 1-5 it ranges from -10% to +2%).
    expect(rot.kpis['Order lines / h']).toBeGreaterThanOrEqual(0.95 * (first.kpis['Order lines / h'] as number));
  }, 120_000);

  it('is checked by the validator and by PickRelease', () => {
    expect(validateScenario(withChoice('rotate'))).toEqual([]);
    const bad = validateScenario(withChoice('random'));
    expect(bad.map((i) => i.path)).toContain('demand[0].release.aisleChoice');
    expect(bad.find((i) => i.path.endsWith('aisleChoice'))!.message).toMatch(/must be "first".*or "rotate"/);
    const sim = new Simulation({ seed: 1 });
    expect(() => new PickRelease(sim, { storage: [], stations: [{ id: 's', canAccept: () => true } as never], aisleChoice: 'random' as never })).toThrow(/aisleChoice/);
  });
});
