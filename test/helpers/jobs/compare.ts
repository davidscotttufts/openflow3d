// The two-variant comparison of test/scenarios.test.ts, run in a child process by that test
// (test/helpers/child.ts): two half-hour goods-to-person runs, seconds of work under load.
import { goodsToPersonSpec } from '../../../examples/scenarios/goods-to-person.js';
import { compareScenarios } from '../../../src/scenario/index.js';

export function twoVsFourStations() {
  const cmp = compareScenarios(
    [
      { name: '2 stations', scenario: goodsToPersonSpec({ stations: 2 }) },
      { name: '4 stations', scenario: goodsToPersonSpec({ stations: 4 }) },
    ],
    { duration: 1800 },
  );
  return { kpis: cmp.kpis, runs: cmp.runs.map((r) => ({ values: r.values })), table: cmp.table() };
}
