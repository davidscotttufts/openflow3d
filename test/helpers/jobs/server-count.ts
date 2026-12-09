// The server-count optimisation of test/phase3b.test.ts, run in a child process by that test
// (test/helpers/child.ts): 24 to 84 four-hour simulations, seconds of solid work.
import { type DecisionVariable, evaluateBatch, optimize } from '../../../src/ai/index.js';

/** The cheapest server count by trying every count, and optimize's pick and history. */
export function cheapestServers(queue: unknown) {
  const servers: DecisionVariable = { name: 'servers', path: 'nodes[id=servers].capacity', type: 'int', min: 1, max: 8 };
  // Cost: €40 per server-hour of capacity vs €1 per minute a customer spends in the system, per hour of arrivals.
  const objective = (k: Record<string, number>, v: Record<string, unknown>) => 40 * (v.servers as number) + (60 * k['Time in system']!) / 60;
  const opts = { seeds: [1, 2, 3], duration: 4 * 3600, objective };
  const all = evaluateBatch(queue, [servers], [[1], [2], [3], [4], [5], [6], [7], [8]], opts);
  const truth = all.reduce((a, b) => (b.objective.mean < a.objective.mean ? b : a)).values.servers as number;
  const res = optimize(queue, [servers], { ...opts, budget: 60, seed: 2 });
  return { truth, best: res.best.values.servers as number, tried: res.history.map((h) => h.values.servers as number) };
}
