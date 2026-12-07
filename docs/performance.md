# Performance

## Measured

Measured on an Apple-silicon laptop in Chrome, using `examples/browser/stress.html?loops=200&per=100` (200 conveyor loops, 20,000 moving loads):

| | Before batching | With batching |
|---|---|---|
| Frame rate | 113 fps | 122 fps |
| Simulation per frame | 0.07 ms | 0.07 ms |
| Sync (poses into instance buffers) | 3.9 ms | 3.9 ms |
| Render | 4.9 ms | 1.2 ms |
| Draw calls | 1,974 | 261 |

Headless (`npm run bench`), one simulation step with about 12,800 loads takes about 0.2 ms.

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

const pool = new ScenarioPool(() => new Worker(new URL('openflow3d/dist/standalone/worker.js', import.meta.url)), 4);
const [a, b] = await pool.all([baseline, withTwoMoreStations], { duration: 8 * 3600 });
const reps = await pool.replicate(baseline, [1, 2, 3, 4, 5], { duration: 8 * 3600 });
pool.close();
```

- **Results:** each result has the scenario's KPIs, the simulated time and the run's wall-clock time. Pass `counters: true` to get every counter too.
- **Determinism:** runs are deterministic, so a seed gives the same KPIs in any worker.
- **Speed:** in Chrome, four 4-hour runs of the distribution-centre example finished in about 0.6 s in total.
- **Your own worker script:** call `serveRuns()` from `openflow3d/worker` in it instead of using the bundled one.

## Not done, and why

- **The live simulation in a worker.** At about 0.07 ms per frame, the simulation is under 1% of the frame, so moving it off the main thread wouldn't help today.
- **A WebGPU renderer.** WebGL2 has the headroom shown above, and three.js's WebGPU build would roughly double the bundle size.
