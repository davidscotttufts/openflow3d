// Phase 3: a trained dispatch policy against today's rule (bench/dispatch.ts has the full study).
import { describe, expect, it } from 'vitest';
import { evaluateBatch } from '../src/ai/index.js';
import { corridorScenario, linear, variant } from '../bench/dispatch.js';

// Weights trained by bench/dispatch.ts (CMA-ES on seeds 1-5, default traffic).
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
