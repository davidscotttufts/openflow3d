/**
 * Step-by-step runs: an analysis that runs many simulations is written as a
 * generator that yields after each run. `drain` runs it in one call (the
 * one-call functions use it, so both give the same result); `runSteps` runs it
 * a step at a time, giving the page or worker a turn between runs, reporting
 * progress and stopping when asked.
 */

/** How far a step-by-step run has got: `done` of `total` simulation runs. `total` can grow while it runs, when a step finds more work (such as fixes to try). */
export interface StepProgress {
  done: number;
  total: number;
}

/** For the `…Async` functions. */
export interface StepOptions {
  /** Called after each simulation run. */
  onProgress?: (p: StepProgress) => void;
  /** Stops the run before the next simulation; the promise is rejected with the signal's reason, or an Error named "AbortError". */
  signal?: AbortSignal;
}

/** A step-by-step run: yields after each simulation, returns the result. */
export type Steps<T> = Generator<StepProgress, T, void>;

/** Runs every step at once and returns the result. */
export function drain<T>(steps: Steps<T>): T {
  for (;;) {
    const r = steps.next();
    if (r.done) return r.value;
  }
}

/** Runs the steps one at a time, giving the event loop a turn after each. */
export async function runSteps<T>(steps: Steps<T>, opts: StepOptions = {}, who = 'run'): Promise<T> {
  if (!opts || typeof opts !== 'object') throw new TypeError(`${who}: step options must be an object, { onProgress?, signal? }`);
  const bad = Object.keys(opts).find((k) => k !== 'onProgress' && k !== 'signal');
  if (bad) throw new TypeError(`${who}: unknown step option "${bad}" (onProgress, signal)`);
  const { onProgress, signal } = opts;
  if (onProgress !== undefined && typeof onProgress !== 'function') throw new TypeError(`${who}: onProgress must be a function`);
  if (signal !== undefined && (typeof signal !== 'object' || signal === null || typeof signal.aborted !== 'boolean')) throw new TypeError(`${who}: signal must be an AbortSignal`);
  for (;;) {
    if (signal?.aborted) {
      steps.return(undefined as never);
      throw signal.reason ?? Object.assign(new Error(`${who}: stopped`), { name: 'AbortError' });
    }
    const r = steps.next();
    if (r.done) return r.value;
    onProgress?.({ done: r.value.done, total: r.value.total });
    await new Promise<void>((ok) => setTimeout(ok, 0));
  }
}
