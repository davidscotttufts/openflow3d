# Performance

## Measured

In the browser: Chrome 159 on an Apple M5 laptop, 17 December 2026, `examples/browser/stress.html?loops=200&per=100` (200 conveyor loops, 20,000 moving loads, every one simulated and drawn), in a 1512 × 861 window on a 2× screen. The laptop was busy (load average 7 to 10), so read these as a low bound. Typical value, with the range over 25 one-second samples after the first two in brackets:

| | 20,000 loads |
|---|---|
| Frame rate | 36 fps (26 to 50) |
| Simulation, per step | about 8 ms (7 to 10) |
| Sync (poses into instance buffers), per frame | 12 ms (10 to 15) |
| Render, per frame | 4.4 ms (3.6 to 6.2) |
| Draw calls | 250 |

With 5,000 loads (`?loops=50&per=100`) the same machine drew 55 fps, with 3.1 ms of simulation, 3.6 ms of sync and 5.0 ms of rendering a frame. The same 20,000-load layout takes about 2.4 ms a step in Node.

**This replaces an older table** that gave 122 fps. Its frame rate and simulation time were from before a fix to the stress page, which had let loads pass through each other, and from before loads kept their gap on bends. The version of 8 December, run side by side, has the same sync and render times as now and a step about a third as long: the rest is the cost of keeping loads apart on bends and at junctions. Batching (below) is what keeps the draw calls low: the same page took 1,974 before it.

Headless (`npm run bench`, Node 22, Apple M5 laptop, re-measured 9 December 2026 on a busy machine, load average 6 to 40, each run next to one of 5a126db, the commit that first published these rows):

| Loads queueing on conveyors | Simulation step | Reading every pose |
|---|---|---|
| 8,720 (`npm run bench`) | 0.7 ms | 0.3 ms |
| 20,000 (`LINES=200 PER=100 npm run bench`) | 2.5 ms | 1.1 ms |

On the same machine and load, 5a126db took 0.46 ms and 2.1 to 2.5 ms, so the 0.45 ms and 1.2 ms published before were from a quieter run and can't be reached here now. The 20,000-load step is as fast as at 5a126db, while keeping the curve and corner spacing added since; the 8,720-load step, where the loops are nearly full, is about 0.25 ms slower, the cost of that spacing for loads queued close together. Before the fix for that (December 2026) the same steps took 8.4 ms and 23 ms here: the spacing was worked out by sampling boxes along straight track too, hundreds of times for every 5 cm the queue reached. `test/step-cost.test.ts` now counts that work.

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

- **The live simulation in a worker.** With 20,000 loads, syncing poses into instance buffers takes longer than a simulation step, and it has to stay on the main thread. It would also have to wait for poses to be copied over. It may be worth it for layouts near that size on a slower machine; below about 5,000 loads it isn't needed.
- **WebGPU by default.** `new FlowView` and the built pages stay on WebGL2, which has the headroom shown above. `createFlowView` from the npm package can use three's WebGPU renderer (see [OpenUSD and WebGPU](usd-webgpu.md)), but the no-bundler scripts leave it out, because three.js's WebGPU build would roughly double their size.
