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

<!-- ts-prelude
import type { ScenarioSpec, Timeline } from 'openflow3d';
import { FlowView } from 'openflow3d/three';
declare const container: HTMLElement;
declare const source: Timeline;
declare const scenario: ScenarioSpec, baseline: ScenarioSpec, withTwoMoreStations: ScenarioSpec;
-->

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

## Live view with the simulation in a worker

`WorkerTimeline` (`openflow3d/worker`) runs a scenario's simulation in a Web Worker while the page only draws. Give it to `FlowView` as its source, in place of `scenarioTimeline(scenario)`:

```ts
import { FlowView } from 'openflow3d/three';
import { WorkerTimeline } from 'openflow3d/worker';

const worker = new Worker(new URL('openflow3d/standalone/live-worker.js', import.meta.url));
const source = new WorkerTimeline(scenario, { worker });
const view = new FlowView({ container, source });
// view.play(), view.speed, view.seek(t) and the keyboard work as with any timeline.
```

**When to use it.** For very large sites, where a simulation step and writing every load's pose into the instance buffers no longer fit in one frame together. Below about 5,000 loads it isn't needed: both take about 1 ms a frame. From about 20,000 loads, taking the step off the page saves a third to a half of the page's work each frame in Node, and in Chrome it took a 20,000-load page from 12 to 46 frames a second (figures below). Writing poses into the instance buffers still happens on the page, so it doesn't make that part cheaper; it is now the page's main cost, and the next limit.

**How it works.**
- The worker builds the same model from the same scenario and seed (`serveLive()` from `openflow3d/worker` in your own worker script, or the ready-made `openflow3d/standalone/live-worker.js`). The page builds it too, for its layout, but never steps it.
- Each frame the view asks for a time; the worker runs a little beyond it (`lead`, default 0.05 s of wall-clock time) and sends a pose snapshot at most every `publishEvery` ms (default 30). A snapshot holds only what the renderer needs, 40 bytes a load: id, position, heading, pitch, a style index (kind, size, colour, destination), a holder index, the time it was created and an alive flag.
- Snapshots come through a `SharedArrayBuffer` ring when the page is cross-origin isolated (served with `Cross-Origin-Opener-Policy: same-origin` and `Cross-Origin-Embedder-Policy: require-corp`), with no copies; otherwise as buffers handed back and forth (`transport: 'transfer'`, also no copies). `transport` chooses one by hand.
- Each snapshot also carries the moving parts of equipment, in a section of 64-bit numbers ahead of the load records, laid out node by node from the scenario (the page and the worker lay it out the same way; a worker script from another version is refused with an error that says so):
  - fleet vehicles: position, heading, state, down, waypoint and the load carried;
  - crew members: position, heading, state, which node asked for them and metres walked;
  - sorter trays: how far round the loop they are;
  - storage aisles: each level's shuttle, each lift's height, role and down flag, lift utilisation and the stock count;
  - truck docks: how far the truck has backed in;
  - robot workstations: whether the arm is picking;
  - on every node that has them: the number of loads held (`loads`, a palletizer's `stack`), occupancy, busy time and utilisation, and the `open`, `blocked`, `running` and `docked` flags.

  These are what FlowView's renderers, riders, hover text and model animations read each frame. The page puts them on the nodes it built, so the same renderers draw them. A fleet of 2,000 vehicles is 125 KiB a snapshot; the example fulfilment centre (`examples/scenarios/fulfilment-centre.json`) is 3.4 KiB.
- The view's simulation interpolates between the two snapshots either side of the time on show, so motion stays smooth when the worker steps at a different rate from the screen. Equipment moves the same way: positions and lift heights in straight lines, headings the short way round, sorter trays forward round the loop; states, flags and counts change at the newer snapshot.
- Everything else comes in `info`, every `infoEvery` ms (default 250): the scenario's KPIs, every counter, loads created and removed, failures, heat-map values and new warnings. Failures and heat values are put on the view's simulation, so heat maps and the colours of failed equipment work as usual; warnings are raised on it again.

**What is exact, and what is approximate or late.**
- **Results are exact:** the worker's run is the main-thread run, bit for bit (the same steps from the same seed). Poses at a snapshot's own time are the run's poses rounded to 32-bit floats, which is what instance buffers hold anyway.
- **Between snapshots, poses are interpolated:** straight lines, headings the short way round, for loads and equipment alike. A load that joins or leaves shows up or goes one snapshot early. A vehicle or person turning a corner between two snapshots cuts it.
- **`info` can be late** by up to `infoEvery` ms while playing; it is always for a step at or before the one on show, never ahead. After `await source.ready()` it is for the step on show.
- **`render(t)` stays exact,** but has to wait for the worker: `view.seek(t)`, `await source.ready()`, then `view.renderAt(t)` draws the snapshot taken at that step, the same picture as a main-thread timeline. A paused view's `seek` keeps showing what it had until the worker answers; `source.time` is already the time sought meanwhile, while the loads, the step and `info` are those of the picture before.
- **Seeking** (forward, or back from the latest checkpoint or the start) is stepped in the worker in slices of 8 ms, so the worker keeps answering the page, and nothing is sent until it gets there: one snapshot and its `info`. The page does no work while the worker fills, and a forward seek takes as long as the same seek on the main thread. Seeking back replays the run, as a `Timeline` does; with the `checkpoints` option the worker prepares checkpoints while idle and seeks back from the nearest.
- **Equipment is exact at a snapshot's own time:** after `seek(t)` and `await ready()`, vehicles, people, shuttles, lifts, sorter trays, trucks, robot arms, riders' eyes and the hover text are what a main-thread view draws at `t` (the tests compare every drawn object). One renderer depends on how many frames were drawn as well as on the time, in any view: a robot arm that stops picking eases back to rest a little each frame.
- **Not mirrored:** a load's `data` and `history`, simulation events (`sim.on(...)`, which don't fire on the page), anything else a node holds that the view does not draw (queues, order lists, a person's task beyond who asked for it), and fields that a custom model animation `drive` function reads beyond the busy time, occupancy and loads held. Read live figures from `source.info` (or listen with `source.on('info', ...)`).

**Commands.** `seek(t)`, `reset()` and the view's own play, pause and speed drive the worker. Without a view, `source.play(speed)`, `source.pause()` and `source.speed` run the worker on its own clock; while it runs, `ready()` resolves at the first snapshot at or past the time sought, with its `info`, and the picture moves on from there. A `snapshot` or `info` listener that throws is reported on the console and does not stop the other listeners or `ready()`. `source.on('error', fn)` hears a worker that fails (an error in the simulation, a crash, a message it could not read); the next frame then throws it, which stops the view, as an error in a main-thread run does. `source.dispose()` ends the worker.

In Node, or in a test, the worker side can run on a `MessageChannel` in the same thread (or in a `worker_threads` Worker: pass it as `worker`):

```ts run
import { scenarioTimeline } from 'openflow3d';
import { WorkerTimeline, serveLive, type WorkerLike } from 'openflow3d/worker';

const scenario = {
  version: 1,
  name: 'One conveyor',
  seed: 7,
  nodes: [
    { type: 'source', id: 'in', output: 'belt', interval: 2 },
    { type: 'track', id: 'belt', path: { start: [0, 0.8, 0], segments: [{ straight: 30 }] }, speed: 0.5, exits: ['out'] },
    { type: 'sink', id: 'out' },
  ],
};

// The worker side, on one end of a channel...
const channel = new MessageChannel();
channel.port2.start();
serveLive({
  addEventListener: (_type, fn) => channel.port2.addEventListener('message', (e) => fn(e)),
  postMessage: (m, transfer) => channel.port2.postMessage(m, transfer ?? []),
});
// ...and the page side on the other, as a worker.
channel.port1.start();
const worker: WorkerLike = {
  postMessage: (m: unknown, transfer?: Transferable[]) => channel.port1.postMessage(m, transfer ?? []),
  addEventListener: (type, fn) => type === 'message' && channel.port1.addEventListener('message', (e) => fn(e)),
  terminate: () => channel.port1.close(),
};

const live = new WorkerTimeline(scenario, { worker });
live.seek(120);
await live.ready();
const main = scenarioTimeline(scenario);
main.seek(120);
console.log(`${live.time} s: ${live.sim.loadCount} loads on show, ${live.info?.counters['out.consumed'] ?? 0} consumed`);
if (live.sim.loadCount !== main.sim.loadCount || live.info?.loadsCreated !== main.sim.loadsCreated) throw new Error('the worker run differs');
live.dispose();
```

### Measured

`npx tsx bench/live.ts` (after `npm run build`) runs `bench/live-scenario.ts`: closed conveyor loops of about 59 m, filled with 100 loads each, at 5,000, 20,000 and 50,000 loads. Each mode draws into the view's own instanced load layer (`LoadLayer.sync`, three.js in Node with no GPU), so "sync" is the real cost of writing poses into instance buffers; uploading and drawing them (the GPU's part, 4 to 5 ms at 20,000 loads in Chrome, above) is not included. Main-thread mode steps the simulation in the frame as FlowView does; worker mode runs it in a `worker_threads` thread on `dist/standalone/live-worker.js`. 60 frames a second at speed 1.

All figures in this section are from Node, not from a browser. Node 22, Apple M5 laptop, 21 December 2026, on a shared machine (load average about 10), so read these as rough; an earlier run the same day at load average 25 gave larger figures for both modes and the same conclusions. Snapshots carried the equipment section in this run. Median milliseconds of main-thread work per frame (95th percentile in brackets):

| Loads | Main thread: step + sync = frame | Worker mode, page's frame (transfer) | Worker mode, page's frame (shared) | Worker: steps per second flat out | Worker: pack one snapshot | Worker mode kept up with speed 1 |
|---|---|---|---|---|---|---|
| 5,000 | 0.8 + 0.8 = 1.6 (1.6) | 2.0 (2.7) | 1.2 (4.2) | 1,600 to 1,800 | 0.3 | yes |
| 20,000 | 3.1 + 3.1 = 6.2 (6.5) | 4.4 (4.9) | 4.1 (4.7) | 390 to 490 | 1.5 | yes (1 and 0 of 240 frames behind) |
| 50,000 | 8.8 + 8.6 = 17.3 (19.9) | 7.3 (7.4) | 7.8 (8.5) | 150 to 170 | 4.8 | nearly: 0.98 simulated seconds a second (3 of 240 frames behind in each) |

In worker mode the page's frame is almost all sync: taking snapshots and interpolating cost 0.06 to 0.2 ms. Sync in worker mode measured from slightly less to more than twice the main thread's sync (the page makes each load on show from its record, and the machine was shared); at 5,000 loads that cancels the saving, as expected below the size where a worker helps. From 20,000 loads the page's work drops by about a third, and at 50,000 to less than half (17 ms to 7 or 8 ms). The worker's limit is its own step plus packing a snapshot (every 30 ms); at 50,000 loads it has about three times the 50 steps a second that speed 1 needs. The two transports differ by less than the noise between runs here.

**Filling.** The benchmark's fill (a seek from 0 to 70 s) took 2.8 s in the worker and 3.2 s on the main thread at 5,000 loads, and 12.3 s and 13.8 s at 20,000 (Node, a later run the same day), with one snapshot and one `info` sent and the page free meanwhile. These Node figures are the fair comparison of fill times; see below for Chrome. `stress-worker.html` counts while it fills, then shows how long the fill took and the page's longest stall.

**Equipment.** The last part of `bench/live.ts` times the equipment section on its own: writing it in the worker, and putting it (interpolated) on the drawn nodes on the page. With 2,000 vehicles (`fleetStressScenario` in `bench/live-scenario.ts`, an AMR fleet on a ring) it is 125 KiB a snapshot and costs under 0.1 ms each side; the example fulfilment centre (`examples/scenarios/fulfilment-centre.json`: forklifts, eight aisles, a sorter, docks, palletizers) is 432 numbers and about 0.02 ms. That is small next to the loads, so the loads benchmark above is the one that matters. Drawing vehicles and people costs the page the same in both modes. `stress-worker.html?vehicles=500` shows a fleet in a worker.

### Measured in Chrome

Chrome, Apple M5, 21 December 2026, load average about 9, with browser automation attached; `stress-worker.html` from `npm run demo`, served with the cross-origin isolation headers. Frame rates are medians; times are per frame, from the view's stats box.

| Page | Frame rate | Simulation | Pose sync | Render |
|---|---|---|---|---|
| 20,000 loads, main thread (`?loops=200&per=100&mode=main`) | 12 fps | 69.9 ms | 21.8 ms | 5.8 ms |
| 20,000 loads, worker, shared transport | 46 fps | 0.2 ms | 18.9 ms | 7.0 ms |
| 5,000 loads, worker, transfer | 118 fps | | 2.8 ms | 4.9 ms |

- With the simulation in the worker, the page's frame is pose sync and rendering. At 20,000 loads pose sync (writing poses into the instance buffers, on the page) is the main cost, and the next thing to make faster.
- While the worker filled 20,000 loads, the page never stalled more than 110 ms.
- **Fill times in this session are not a fair comparison.** 5,000 loads filled in 16.0 s in the worker and 2.6 s on the page. But a plain CPU loop took 339 ms on the page and 1,687 to 1,810 ms in a worker in the same session. The slowdown comes from the measuring setup (most likely the automation's debugger attached to workers), not from openflow3d. The fair comparison is the Node one above: 12.3 s in the worker and 13.8 s on the main thread at 20,000 loads. A fill measurement in an ordinary Chrome without automation is still to do.

To measure it yourself: `npm run build && npm run demo`, serve `site/` over http (workers don't start from `file://` pages), and open `stress-worker.html?loops=200&per=100` (worker) and `stress-worker.html?loops=200&per=100&mode=main` (main thread). The stats box shows frame rate, simulation, sync and render times. Add `?transport=shared` on a server that sends the two cross-origin isolation headers above.

## Not done, and why

- **WebGPU by default.** `new FlowView` and the built pages stay on WebGL2, which has the headroom shown above. `createFlowView` from the npm package can use three's WebGPU renderer (see [OpenUSD and WebGPU](usd-webgpu.md)), but the no-bundler scripts leave it out, because three.js's WebGPU build would roughly double their size.
