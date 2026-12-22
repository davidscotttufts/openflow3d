// Long simulations that let the Vitest worker answer while they run.
//
// A test that runs seconds of solid computation holds its worker's event loop for all that
// time, and on a loaded machine Vitest's own messages to the worker then time out ("Timeout
// calling onTaskUpdate") though the test passes. These run the same steps, in the same order,
// as sim.run and runScenario, but turn the event loop about every 50 ms of wall-clock time.
// Only when they pause depends on the clock; what is simulated does not.
//
// The rule (checked by test/yielding.test.ts): a test file that runs simulations (runScenario,
// runOperations, a timeline's seek, sim.run or sim.advanceTo, tryChanges, calibrate, delayImpact
// and the like) imports these helpers and uses them wherever one stretch of synchronous work can
// take more than about 2 s here (CI runners are slower and busy). Use the yielding run helpers,
// `await pace()` between the steps of a loop, or `await breathe()` between library calls that
// can't run in slices. A file that is measured fast instead goes on that test's allow-list
// (`nice -n 15 npx vitest run --maxWorkers=1 <file> --reporter=verbose` prints each test's time).
import { Simulation, type SimulationOptions, type Timeline } from '../../src/core/index.js';
import { assertScenario, buildScenario, type BuiltScenario } from '../../src/scenario/index.js';
import { assertOperations, buildOperations, type BuiltOperations, type OperationsBuildOptions } from '../../src/operations/index.js';
import type { ScenarioSpec } from '../../src/scenario/spec.js';

/** Lets the event loop turn once. */
export const breathe = () => new Promise<void>((r) => setTimeout(r, 0));

const SLICE_MS = 50;
const STEPS = 64;

/**
 * For a loop of many short pieces of work: `await pace()` between them lets the event loop
 * turn if SLICE_MS has passed since it last did, and costs next to nothing otherwise.
 */
export function pacer(): () => Promise<void> | undefined {
  let last = performance.now();
  return () => {
    if (performance.now() - last <= SLICE_MS) return undefined;
    return breathe().then(() => {
      last = performance.now();
    });
  };
}

/** sim.advanceTo(t), turning the event loop every SLICE_MS or so. */
export async function advanceYielding(sim: Simulation, t: number): Promise<number> {
  let n = 0;
  let last = performance.now();
  while (sim.time + sim.dt / 2 < t) {
    n += sim.advanceTo(t, STEPS);
    if (performance.now() - last > SLICE_MS) {
      await breathe();
      last = performance.now();
    }
  }
  return n;
}

/** sim.run(duration): the same steps, then 'end'. */
export async function runYielding(sim: Simulation, duration: number): Promise<number> {
  if (!(typeof duration === 'number' && Number.isFinite(duration) && duration >= 0)) throw new RangeError(`runYielding: duration must be a finite number of seconds, 0 or more, got ${duration}`);
  const n = await advanceYielding(sim, sim.time + duration);
  sim.run(0); // no steps; emits 'end' as sim.run does
  return n;
}

/** runScenario, yielding as it runs. */
export async function runScenarioYielding(input: unknown, opts: SimulationOptions & { duration?: number } = {}): Promise<{ sim: Simulation; built: BuiltScenario }> {
  const spec = assertScenario(input);
  const { duration, ...simOpts } = opts;
  const sim = new Simulation({ seed: spec.seed, dt: spec.dt, streams: spec.streams, ...simOpts });
  const built = buildScenario(sim, spec);
  await runYielding(sim, duration ?? spec.duration ?? 3600);
  return { sim, built };
}

/** runOperations, yielding as it runs: the same build, then the same steps. */
export async function runOperationsYielding(
  scenario: unknown,
  operations: unknown,
  opts: SimulationOptions & Pick<OperationsBuildOptions, 'activities' | 'floor'> & { duration?: number } = {},
): Promise<{ sim: Simulation; built: BuiltOperations }> {
  assertOperations(operations, scenario);
  const spec = scenario as ScenarioSpec;
  const { duration, activities, floor, ...simOpts } = opts;
  const sim = new Simulation({ seed: spec.seed, dt: spec.dt, streams: spec.streams, ...simOpts });
  const built = buildOperations(sim, spec, operations, { activities, floor });
  await runYielding(sim, duration ?? spec.duration ?? 3600);
  return { sim, built };
}

/** timeline.seek(t), forward in pieces so the event loop can turn (a backward seek is passed on whole). */
export async function seekYielding(tl: Timeline<unknown>, t: number): Promise<Simulation> {
  const pace = pacer();
  while (tl.sim.time + tl.sim.dt / 2 < t) {
    tl.seek(Math.min(t, tl.sim.time + 10));
    await pace();
  }
  return tl.seek(t);
}

/** timeline.warmAll(): warm in slices until every checkpoint is ready, as warmAll does, turning the event loop between them. */
export async function warmAllYielding(tl: Timeline<unknown>): Promise<void> {
  while (!tl.warm(SLICE_MS)) await breathe();
}
