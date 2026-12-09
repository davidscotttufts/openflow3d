// Phase 3: a trained dispatch policy against today's rule (bench/dispatch.ts has the full study).
//
// The figures in docs/learning.md come from bench/dispatch.ts. They changed once
// without anyone noticing (#32's lockup rescue untangled the built-in rule's
// reserve-traffic deadlocks, so the rule got better and the trained policy's
// margin shrank; then the rescue was made to switch method when PIBT can't
// untangle a lockup, so no held-out seed stays stuck). The tests below pin those figures, so any engine change that
// moves them fails here and the docs are updated with it. The whole bench
// row (training included) is pinned in test/bench-pins.test.ts, which runs it
// in a child process.
import { describe, expect, it } from 'vitest';
import { evaluateBatch } from '../src/ai/index.js';
import { HELD_OUT, corridorScenario, linear, variant } from '../bench/dispatch.js';
import { runScenarioYielding } from './helpers/yielding.js';

// Weights trained by bench/dispatch.ts before #32 (CMA-ES on seeds 1-5, reserve traffic).
const TRAINED = [-4.454, -3.191, 5, 2.513];
const seeds = [101, 102, 103];
const perSeed = (s: unknown) => evaluateBatch(s, [], [[]], { seeds, duration: 7200, objective: 'Delivered / h' })[0]!.perSeed;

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
  it('the built-in rule on reserve traffic, 30 held-out seeds: every lockup is untangled (64-74 loads/h on each seed)', async () => {
    const s = variant(corridorScenario(), 'reserve');
    const rows: number[][] = [];
    for (const seed of HELD_OUT) {
      // runScenario, letting the test worker answer as it runs: 30 four-hour runs.
      const { sim } = await runScenarioYielding(s, { seed });
      rows.push([seed, Math.round(sim.metrics.count('out.consumed') / 4), sim.metrics.count('amr.deadlocks')]);
    }
    expect(rows).toEqual([
      [101, 67, 3], [102, 68, 1], [103, 71, 0], [104, 69, 1], [105, 64, 4], [106, 73, 1], [107, 74, 0], [108, 71, 1], [109, 68, 3], [110, 67, 0],
      [111, 70, 3], [112, 70, 1], [113, 68, 5], [114, 70, 0], [115, 70, 0], [116, 71, 1], [117, 70, 0], [118, 64, 4], [119, 67, 1], [120, 70, 0],
      [121, 72, 1], [122, 70, 0], [123, 69, 0], [124, 70, 3], [125, 72, 0], [126, 68, 0], [127, 66, 1], [128, 70, 0], [129, 71, 0], [130, 69, 2],
    ]);
  }, 300_000);
});
