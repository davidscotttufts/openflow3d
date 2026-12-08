// Phase 3: a trained dispatch policy against today's rule (bench/dispatch.ts has the full study).
//
// The figures in docs/learning.md come from bench/dispatch.ts. They changed once
// without anyone noticing (#32's lockup rescue untangled the built-in rule's
// reserve-traffic deadlocks, so the rule got better and the trained policy's
// margin shrank). The tests below pin those figures, so any engine change that
// moves them fails here and the docs are updated with it.
import { describe, expect, it } from 'vitest';
import { evaluateBatch } from '../src/ai/index.js';
import { pairedComparison, runScenario } from '../src/scenario/index.js';
import { HELD_OUT, corridorScenario, linear, studyRow, variant } from '../bench/dispatch.js';

// Weights trained by bench/dispatch.ts before #32 (CMA-ES on seeds 1-5, reserve traffic).
const TRAINED = [-4.454, -3.191, 5, 2.513];
const seeds = [101, 102, 103];
const perSeed = (s: unknown) => evaluateBatch(s, [], [[]], { seeds, duration: 7200, objective: 'Delivered / h' })[0]!.perSeed;
const r1 = (x: number) => Math.round(x * 10) / 10;

describe('trained dispatch on a corridor where dispatch binds', () => {
  it('beats the built-in rule on every held-out seed', () => {
    const rule = perSeed(variant(corridorScenario(), 'reserve'));
    const trained = perSeed(variant(corridorScenario(), 'reserve', linear(TRAINED)));
    trained.forEach((t, i) => expect(t).toBeGreaterThan(rule[i]!));
    expect(Math.min(...trained)).toBeGreaterThan(70);
  }, 120_000);

  it('PIBT keeps the corridor moving (no freeze) even with the built-in rule', () => {
    for (const x of perSeed(variant(corridorScenario(), 'pibt'))) expect(x).toBeGreaterThan(5);
  }, 120_000);
});

describe('the published dispatch figures (docs/learning.md)', () => {
  it('the built-in rule on reserve traffic: lockups are untangled on most seeds, three stay stuck', () => {
    const s = variant(corridorScenario(), 'reserve');
    const rows = HELD_OUT.map((seed) => {
      const { sim } = runScenario(s, { seed });
      return [Math.round(sim.metrics.count('out.consumed') / 4), sim.metrics.count('amr.deadlocks')];
    });
    expect(rows).toEqual([[3, 229], [68, 1], [71, 0], [69, 1], [32, 122], [73, 1], [74, 0], [71, 1], [32, 134], [67, 0]]);
  }, 300_000);

  it('the earlier trained weights against the rule over seeds 101-110: +18.9 [1.0, 36.8] loads/h, significant', () => {
    const s = corridorScenario();
    const d = pairedComparison(variant(s, 'reserve'), variant(s, 'reserve', linear(TRAINED)), { seeds: HELD_OUT }).find((x) => x.kpi === 'Delivered / h')!;
    expect([d.base.mean, d.variant.mean, d.diff.mean, d.diff.low, d.diff.high].map(r1)).toEqual([55.8, 74.7, 18.9, 1, 36.8]);
    expect(d.significant).toBe(true);
  }, 300_000);

  // The whole bench row, training included (about 40 s on a laptop).
  it('corridor, reserve, as bench/dispatch.ts prints it: 55.8 -> 67.3, +11.5 [-9.3, 32.3], not significant', () => {
    const r = studyRow('corridor', 'reserve');
    expect(r.weights.map((w) => Math.round(w * 1000) / 1000)).toEqual([1.89, 1.082, -4.072, 1.654]);
    const d = r.trained.find((x) => x.kpi === 'Delivered / h')!;
    expect([d.base.mean, d.variant.mean, d.diff.mean, d.diff.low, d.diff.high].map(r1)).toEqual([55.8, 67.3, 11.5, -9.3, 32.3]);
    expect(d.significant).toBe(false);
  }, 600_000);
});
