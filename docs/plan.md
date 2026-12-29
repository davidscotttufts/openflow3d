# A 2D plan of a running plant

`openflow3d/plan` draws a plant from above, as it runs: conveyors as lines, equipment as boxes coloured by what it
is doing, and every load where the simulation has it. It is made for film renderers and other places with no GPU
and no DOM: a slide tool that draws each frame of a film on a 2D canvas, a server that makes thumbnails, a report.

The module is **experimental (v1.x)**: it may change in a minor release. It adds a new entry point only; the
core API and the scenario format are unchanged. It has no three.js, no DOM, no scenario validator and no clock,
and reads nothing from the network.

It works in two steps:

1. `recordPlan(scenario, { from, to, sampleEvery })` builds the scenario, runs it once from time 0, and keeps a
   sample every `sampleEvery` seconds from `from` to `to`: where each load is and how it looks, and each piece of
   equipment's state and busy time. The result, a `PlanTrack`, is plain data in typed arrays.
2. `drawPlan(ctx, track, t, options)` draws the plan at time `t` onto a 2D canvas context. Between samples it
   places each load between where it was at each. It keeps no state, so any frame can be drawn at any time, in
   any order, backwards too.

`describePlan(track, t)` says the same in a sentence for screen readers.

## Quick start

```ts run
import { readFileSync } from 'node:fs';
import { decodePlanTrack, describePlan, drawPlan, encodePlanTrack, planBounds, recordPlan, type PlanContext } from 'openflow3d/plan';

const scenario = JSON.parse(readFileSync('docs/cookbook/spur-station.json', 'utf8'));
// Run from 0 to 120 s; keep 60 s to 120 s, five samples a second.
const track = recordPlan(scenario, { from: 60, to: 120, sampleEvery: 0.2 });

// In a page: const ctx = canvas.getContext('2d'). Here, a context that only counts what is drawn.
let calls = 0;
const count = () => void calls++;
const ctx: PlanContext = {
  fillStyle: '', strokeStyle: '', lineWidth: 1, globalAlpha: 1, font: '', textAlign: '', textBaseline: '',
  save: count, restore: count, setTransform: count, beginPath: count, moveTo: count, lineTo: count,
  closePath: count, rect: count, arc: count, fill: count, stroke: count, fillText: count,
};
// Frame 0 to 299 of a 30 fps film of 10 s, from 100 s: each a pure function of its time.
for (let frame = 0; frame < 300; frame++)
  drawPlan(ctx, track, 100 + frame / 30, { width: 1280, height: 720, devicePixelRatio: 2, heat: true });

console.log(describePlan(track, 110));
console.log(planBounds(track).map((v) => v.toFixed(1)).join(' '));

// Cache the recording; it decodes to a track that draws the same.
const bytes = encodePlanTrack(track);
const again = decodePlanTrack(bytes);
console.log(bytes.length > 0, describePlan(again, 110) === describePlan(track, 110));
```

## Recording

```ts no-check
recordPlan(scenario, { from, to, sampleEvery, seed?, maxLoadSteps?, build? }): PlanTrack
```

- The run always starts at 0, so what is drawn at `from` is what a full run has there. `seed` defaults to the
  scenario's. The same scenario and options give an identical track, and identical bytes from `encodePlanTrack`.
- A sample is taken at the simulation step nearest to `from + k × sampleEvery`. `sampleEvery` must be at least the
  scenario's step (`dt`, default 0.02 s).
- **It does not validate the scenario.** Validate it first (`validateScenario` from `openflow3d`, or
  `openflow3d validate`): a host such as a slide tool does it once, when the film is approved. `recordPlan` runs
  only `checkPlanScenario`, a light check of the structure (an object with `version: 1`, nodes with their own ids
  and types, positions and paths in the right form), which keeps the validator out of the bundle.
- **A cost cap.** `maxLoadSteps` (default 50,000,000, `PLAN_MAX_LOAD_STEPS`) bounds the work: the loads in the
  system added up over every step from 0 to `to`. When the steps alone are more than the cap, `recordPlan` throws
  before it runs; otherwise it throws as soon as the run passes the cap. A renderer can so bound its warm-up.
  Stored loads count too: an aisle holding 1,500 totes adds 1,500 a step.
- **With an operations file.** `build` says how the run is built, in place of the scenario alone. Give
  `(sim, s) => buildOperations(sim, s, operations)` (`openflow3d/operations`) and the plan shows the booked trucks,
  shifts and orders of that file, the same run as `runOperations` (pick areas have no outline in the plan). The
  plan entry point itself stays without the operations code.

  ```ts no-check
  import { buildOperations } from 'openflow3d/operations';
  const track = recordPlan(scenario, { from: 0, to: 3600, sampleEvery: 10, build: (sim, s) => buildOperations(sim, s, operations) });
  ```
- **What a recording will cost, beforehand.** `estimatePlan(scenario, options)` takes the same options and says
  what `recordPlan` would make: `samples`, `loadSamples` (the load positions kept), `peakLoads`, `bytes` (the
  track's typed arrays, 15 bytes a load position, close to what `encodePlanTrack` writes), and `loadSteps`, the
  work the cap counts, with `overLimit` when it is over `maxLoadSteps`. It runs the same run without keeping the
  samples and without the cap, so it takes about as long, with little memory: a host can raise `maxLoadSteps` to
  `loadSteps`, or record less, knowing the size. A full store (thousands of loads stored from the start) passes
  the default cap within minutes, although the run itself is quick: ask `estimatePlan` first.
- Equipment from `openflow3d/equipment-extra` (stacker cranes, cube-grid storage, tugger trains) is not in this
  entry point: such a scenario fails to build.

A `PlanTrack` holds:

| Field | What |
|---|---|
| `times`, `from`, `to`, `sampleEvery` | When each sample was taken |
| `offsets`, `ids`, `xz`, `yaw`, `style` | Per sample, its loads in id order: id, x and z in metres (Float32), heading in 256 steps a turn, index into `styles` |
| `styles`, `kinds` | Each look of load: kind, the scenario's colour (or null), length and width |
| `tracks`, `trackIds` | Conveyor polylines, [x0, z0, x1, z1, …] |
| `nodes` | Equipment: a box (stations, aisles, workstations, palletizers, docks, lifts), a point (sinks, crews) or lines (a sorter's loop, a fleet's lanes) |
| `states`, `busy` | For equipment with states (`live: true`): per sample `idle`, `busy`, `blocked` or `down` (`PLAN_STATES`), and busy seconds per part so far |
| `done` | Loads that had left the system by each sample |

Vehicles and people are not recorded: loads they carry are drawn where they are carried.

## Drawing

```ts no-check
drawPlan(ctx, track, t, options?): void
```

`ctx` is any object with the 2D context calls the plan uses: `beginPath`, `moveTo`, `lineTo`, `closePath`,
`rect`, `arc`, `fill`, `stroke`, `fillText`, `save`, `restore`, `setTransform`, and the properties `fillStyle`,
`strokeStyle`, `lineWidth`, `globalAlpha`, `font`, `textAlign`, `textBaseline` (the `PlanContext` type). A real
`CanvasRenderingContext2D`, an `OffscreenCanvas`'s, or a recording stub will do.

| Option | Default | What |
|---|---|---|
| `width`, `height` | 640, 360 | The drawing's size in CSS px |
| `fit` | true | Fit the layout's bounds (`planBounds`) into the drawing, centred; false draws at `scale` px a metre from the bounds' corner |
| `margin` | 16 | CSS px kept round the layout |
| `scale` | 10 | CSS px a metre, with `fit: false` |
| `devicePixelRatio` | 1 | Device px a CSS px: every size is multiplied by it through `setTransform` |
| `palette` | `PLAN_PALETTE` | Colours: `background` (null leaves the canvas as it is), `track`, `node`, `nodeEdge`, `lane`, `busy`, `blocked`, `down`, `heat`, `text`, and `loads` (by kind). Loads with a colour in the scenario keep it. The defaults are neutral greys; pass your own |
| `labels` | true | Each piece of equipment's id, at its middle |
| `fontSize` | 11 | Label size, CSS px |
| `font` | `sans-serif` | Label font family, as CSS gives it (`"Barlow, sans-serif"`). Give one the page has loaded, so the same film draws the same labels on every machine |
| `heat` | false | Shade equipment by its busy share since `from` (`planBusyShare`) |
| `reducedMotion` | false | Draw the nearest sample: loads jump from sample to sample instead of gliding |
| `lineWidths` | `{ track: 3, node: 1.5, lane: 1 }` | Line widths in CSS px |

What is drawn at `t`:

- Loads: at a sample time, exactly where the simulation had them. Between two samples, a load in both is placed
  between its two places, and turned between its two headings; a load in only one of them (it arrived or left)
  shows for the half of the interval nearer that sample. Before `from` and after `to`, the first and last samples.
- Equipment: coloured by its state at the nearest sample (outline in `busy`, `blocked` or `down`).
- `drawPlan` keeps nothing between calls: the same arguments draw the same calls, whatever was drawn before.

`planView(track, options)` gives the mapping it uses (CSS px = `offsetX + scale × x`, `offsetY + scale × z`), for
drawing your own marks on top.

## Describing

`describePlan(track, t)` gives one or two sentences at the nearest sample, the same on every machine (no locale):

> Spur to a station, 0:10:00: 6 loads in the system; 1 of 1 equipment busy (pack). 28 loads left the system since
> 0:00:00, about 168 an hour.

## Caching

`encodePlanTrack(track)` gives the track as bytes (`{ base64: true }`: as base64 text), and `decodePlanTrack` reads
either back. The same track always gives the same bytes. Typed arrays are stored little-endian, as they are on
every machine JavaScript runs on today; a big-endian machine refuses.

## In a page without a bundler

`dist/standalone/plan.js` is the module as one script with a global, `OpenFlow3DPlan` (about 268 KiB, 88 KiB
gzipped: most of it is the simulation engine). It holds no `Date.now`, `performance.now`, `Math.random`, `fetch`,
storage or DOM call (`test/plan.test.ts` checks it).

## Cost

`bench/plan.ts` measures it on a counting canvas stub (no native canvas, so the times are `drawPlan`'s own, not the
rasteriser's): `npx tsx bench/plan.ts`. On a laptop, 1,000 moving loads draw in about 0.3 ms a frame and the
largest example (6,000 loads, most of them stored) in about 0.7 ms; recording 120 s of the 1,000 loads takes about
1.3 s, and its 30 s at 5 samples a second are about 2.3 MB.
