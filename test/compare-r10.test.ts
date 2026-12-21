// Round 10, tools finding 9: with two seeds, two equal differences gave an interval of ± 0, and the
// difference was called significant. With whole counts that happened in about 1 in 12 comparisons of a
// model with itself, not 1 in 20.
import { expect, it } from 'vitest';
import { pairResults } from '../src/scenario/index.js';

const runs = (seed: number, value: number) => ({ seed, kpis: [{ name: 'Rejects', value }] });

it('two seeds that differ by the same amount are not called significant, and the note says why', () => {
  const [d] = pairResults([runs(1, 10), runs(2, 12)], [runs(1, 11), runs(2, 13)]);
  expect(d!.diff.mean).toBe(1);
  expect(d!.significant).toBe(false);
  expect(d!.note).toMatch(/two seeds can not say/);
});

it('three seeds with the same difference still are', () => {
  const [d] = pairResults([runs(1, 10), runs(2, 12), runs(3, 9)], [runs(1, 11), runs(2, 13), runs(3, 10)]);
  expect(d!.significant).toBe(true);
  expect(d!.note).toBeUndefined();
});

// Round 10, a break no test noticed: a wrong t value for six seeds (df 5) passed every test.
it('tCritical gives the published two-sided values', async () => {
  const { tCritical } = await import('../src/scenario/index.js');
  const table: [number, number, number][] = [
    [1, 0.95, 12.706], [2, 0.95, 4.303], [4, 0.95, 2.776], [5, 0.95, 2.571], [6, 0.95, 2.447], [9, 0.95, 2.262], [29, 0.95, 2.045],
    [5, 0.9, 2.015], [5, 0.99, 4.032], [9, 0.99, 3.25], [9, 0.9, 1.833],
  ];
  for (const [df, level, t] of table) expect(tCritical(df, level)).toBeCloseTo(t, 3);
});
