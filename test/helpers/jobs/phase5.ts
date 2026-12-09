// The calibrations of test/phase5.test.ts, run in a child process by that test (test/helpers/child.ts):
// hundreds of eight-hour simulations, seconds of solid work.
import { Simulation } from '../../../src/core/index.js';
import { buildScenario } from '../../../src/scenario/index.js';
import { calibrate } from '../../../src/data/index.js';

/** Poisson arrivals (mean `interval` s) through a buffer conveyor to `servers` exponential servers (mean 150 s). */
export const queue = (interval = 60, servers = 3) => ({
  version: 1 as const,
  dt: 0.5,
  nodes: [
    { type: 'source', id: 'in', output: 'q', interval: { exp: interval } },
    { type: 'track', id: 'q', path: { start: [-40, 0.8, 0], segments: [{ straight: 39.4 }] }, speed: 2, exits: ['servers'] },
    { type: 'station', id: 'servers', position: [0, 0.8, 0], capacity: servers, processTime: { exp: 150 }, output: 'out' },
    { type: 'sink', id: 'out' },
  ],
  kpis: [
    { name: 'Served / h', rate: 'out.consumed' },
    { name: 'Time in system', mean: 'out.timeInSystem' },
  ],
});

/** The KPIs of `truth` averaged over four seeds: the "observed" system. */
function observe(truth: unknown) {
  const obs: Record<string, number> = { 'Served / h': 0, 'Time in system': 0 };
  for (const seed of [201, 202, 203, 204]) {
    const sim = new Simulation({ seed, dt: 0.5 });
    const b = buildScenario(sim, truth as never);
    sim.run(8 * 3600);
    for (const k of b.kpis) obs[k.name]! += k.value(sim) / 4;
  }
  return obs;
}

/** One arrival a minute observed; calibrate the arrival interval from 100 s. */
export function calibrateInterval() {
  const obs = observe(queue(60));
  const r = calibrate(queue(100), [{ name: 'interval', path: 'nodes[id=in].interval.exp', min: 30, max: 150 }], [{ kpi: 'Served / h', observed: obs['Served / h']! }], { duration: 8 * 3600, budget: 120 });
  return { values: r.values, targets: r.targets };
}

/** One arrival a minute and 100 s service observed; calibrate both from 100 s and 150 s. */
export function calibrateIntervalAndProcess() {
  // Truth: one arrival a minute, 100 s mean service on 3 servers (56% busy,
  // so time in system is steady enough to pin the process time).
  const truth = queue(60);
  (truth.nodes[2] as { processTime: { exp: number } }).processTime.exp = 100;
  const obs = observe(truth);
  const start = queue(100);
  (start.nodes[2] as { processTime: { exp: number } }).processTime.exp = 150;
  const r = calibrate(
    start,
    [
      { name: 'interval', path: 'nodes[id=in].interval.exp', min: 30, max: 150 },
      { name: 'process', path: 'nodes[id=servers].processTime.exp', min: 50, max: 200 },
    ],
    [
      { kpi: 'Served / h', observed: obs['Served / h']! },
      { kpi: 'Time in system', observed: obs['Time in system']! },
    ],
    { duration: 8 * 3600, budget: 600 },
  );
  return { values: r.values, targets: r.targets, spread: r.spread, loss: r.loss };
}
