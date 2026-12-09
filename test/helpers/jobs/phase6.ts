// The surrogate-search comparison of test/phase6.test.ts, run in a child process by that test
// (test/helpers/child.ts): 60 to 200 simulations of four hours, seconds of solid work.
import { evaluateBatch, surrogateSearch, type DecisionVariable } from '../../../src/ai/index.js';

const queue = {
  version: 1,
  dt: 0.5,
  nodes: [
    { type: 'source', id: 'in', output: 'q', interval: { exp: 60 } },
    { type: 'track', id: 'q', path: { start: [-40, 0.8, 0], segments: [{ straight: 39.4 }] }, speed: 1, exits: ['servers'] },
    { type: 'station', id: 'servers', position: [0, 0.8, 0], capacity: 3, processTime: { exp: 150 }, output: 'out' },
    { type: 'sink', id: 'out' },
  ],
  kpis: [{ name: 'Time in system', mean: 'out.timeInSystem' }],
};
const vars: DecisionVariable[] = [
  { name: 'servers', path: 'nodes[id=servers].capacity', type: 'int', min: 1, max: 8 },
  { name: 'speed', path: 'nodes[id=q].speed', min: 0.25, max: 3 },
];
// €40 per server, €30 per m/s of conveyor speed, €1 per second in the system.
const opts = { seeds: [1, 2, 3], duration: 4 * 3600, objective: (k: Record<string, number>, v: Record<string, unknown>) => 40 * (v.servers as number) + 30 * (v.speed as number) + k['Time in system']! };

/** A 64-point grid's best, the surrogate search's pick, that pick simulated again, and a second search's pick. */
export function surrogateVsGrid() {
  const grid: number[][] = [];
  for (let s = 1; s <= 8; s++) for (const sp of [0.25, 0.5, 0.75, 1, 1.5, 2, 2.5, 3]) grid.push([s, sp]);
  const truth = evaluateBatch(queue, vars, grid, opts).reduce((a, b) => (b.objective.mean < a.objective.mean ? b : a));
  const r = surrogateSearch(queue, vars, { ...opts, budget: 60, seed: 1 });
  const again = evaluateBatch(queue, vars, [r.best.values], opts)[0]!;
  const repeat = surrogateSearch(queue, vars, { ...opts, budget: 60, seed: 1 });
  return {
    truth: { values: truth.values, objective: truth.objective.mean },
    simulations: r.history.length,
    best: { values: r.best.values, objective: r.best.objective.mean },
    looRmse: r.looRmse,
    again: again.objective.mean,
    repeat: repeat.best.values,
  };
}
