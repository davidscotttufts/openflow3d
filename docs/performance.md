# Performance

## Measured

**A correction (December 2026).** The stress page used to list each loop's loads back to front, but a conveyor keeps its loads front first. So loads weren't held behind one another and passed through each other, and the queueing work was skipped. With the page fixed, every load keeps its distance (the smallest gap over 10 simulated minutes on all 200 loops is the conveyor's 0.02 m spacing). A simulation step for all 20,000 loads now takes about 1.2 ms (Node, Apple-silicon laptop; see the table below). That is about seventeen times the 0.07 ms below, and it is the real cost of 20,000 loads queueing. Side by side in Chrome on the same, busy machine, simulation per frame went from 0.5 ms to 5 ms, while sync and render didn't change. The table below is from before the fix, and will be re-measured on an idle machine.

Measured on an Apple-silicon laptop in Chrome, using `examples/browser/stress.html?loops=200&per=100` (200 conveyor loops, 20,000 moving loads):

| | Before batching | With batching |
|---|---|---|
| Frame rate | 113 fps | 122 fps |
| Simulation per frame | 0.07 ms | 0.07 ms |
| Sync (poses into instance buffers) | 3.9 ms | 3.9 ms |
| Render | 4.9 ms | 1.2 ms |
| Draw calls | 1,974 | 261 |

Headless (`npm run bench`, Node 22, Apple-silicon laptop, re-measured December 2026 after the correction above):

| Loads queueing on conveyors | Simulation step | Reading every pose |
|---|---|---|
| 8,720 (`npm run bench`) | 0.45 ms | 0.41 ms |
| 20,000 (`LINES=200 PER=100 npm run bench`) | 1.2 ms | 2.3 ms |

At 60 fps with one step per frame, 20,000 queueing loads use about 7% of the frame for the simulation. The browser figures in the table above are from before the correction; the simulation row there is now about 1 ms.

## The profiling overlay

```ts
const view = new FlowView({ container, source, stats: true });
view.stats; // { fps, simMs, syncMs, renderMs, steps, loads, drawCalls, triangles }
```

## Batching

Equipment that doesn't move is merged into a few meshes. Meshes with the same material are merged within each 40 m square, and instanced parts with the same geometry and material are concatenated, also per square. Each 40 m square remains its own object, so the camera still skips the squares it can't see.

- **When it applies:** `batch: 'auto'` (the default) batches layouts with more than 150 pieces of equipment. `batch: true` or `batch: false` overrides that.
- **What is left alone:** equipment with moving parts (aisles, sorters, fleets, docks), transparent materials and skinned models.
- **Picking:** hovering over batched equipment still names the right node, because each merged mesh keeps a map from triangle (or instance) to node id.

## Runs in workers

Long runs, what-if sweeps and seed replications can run in Web Workers so the page stays responsive:

```ts
import { ScenarioPool } from 'openflow3d/worker';

const pool = new ScenarioPool(() => new Worker(import.meta.resolve('openflow3d/standalone/worker.js')), 4);
const [a, b] = await pool.all([baseline, withTwoMoreStations], { duration: 8 * 3600 });
const reps = await pool.replicate(baseline, [1, 2, 3, 4, 5], { duration: 8 * 3600 });
pool.close();
```

- **Results:** each result has the scenario's KPIs, the seed it ran with, the simulated time and the run's wall-clock time. Pass `counters: true` to get every counter too.
- **Size:** at most twice the CPUs (`navigator.hardwareConcurrency`, or Node's `availableParallelism()`); more workers only use more memory. A misspelt run option (`durration`) is an error, not a silent default.
- **Determinism:** runs are deterministic, so a seed gives the same KPIs in any worker.
- **Speed:** in Chrome, four 4-hour runs of the distribution-centre example finished in about 0.6 s in total.
- **Your own worker script:** call `serveRuns()` from `openflow3d/worker` in it instead of using the bundled one. It works in browser workers and in Node `worker_threads`.
- **In Node:** `new ScenarioPool(nodeWorker(file), 4)` runs the same worker script on `worker_threads` (`file` from `createRequire(import.meta.url).resolve('openflow3d/standalone/worker.js')`).
- **Failures:** a worker that crashes (an `error` or `messageerror` event, or a Node thread that exits) is replaced, and only the run it had is rejected. `{ timeout: ms }` on a run rejects it after that much wall-clock time and replaces its worker (at most 2^31 − 1 ms, the longest timer JavaScript has; `Infinity` means no limit). A run's `duration` is held to `SCENARIO_LIMITS.maxDuration` (30 days) in the pool and again in the worker. A hand-written adapter that only forwards `message` events can't report a crash, so give such runs a `timeout`.
- **Warm-up:** `{ warmup: s }` measures the scenario's KPIs after the first `s` seconds (see [Statistics](statistics.md#warm-up)).

## Not done, and why

- **The live simulation in a worker.** At about 1.2 ms per step for 20,000 queueing loads, the simulation is still a small part of the frame next to syncing poses into instance buffers, so moving it off the main thread wouldn't help much today.
- **WebGPU by default.** `new FlowView` and the built pages stay on WebGL2, which has the headroom shown above. `createFlowView` from the npm package can use three's WebGPU renderer (see [OpenUSD and WebGPU](usd-webgpu.md)), but the no-bundler scripts leave it out, because three.js's WebGPU build would roughly double their size.
