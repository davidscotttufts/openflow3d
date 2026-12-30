# openflow3d

**A whole warehouse, simulated and rendered live in a browser tab.**

[![OpenSSF Scorecard](https://api.scorecard.dev/projects/github.com/davidscotttufts/openflow3d/badge)](https://scorecard.dev/viewer/?uri=github.com/davidscotttufts/openflow3d)
[![OpenSSF Best Practices](https://www.bestpractices.dev/projects/18628/badge)](https://www.bestpractices.dev/projects/18628)

[![A fulfilment centre simulated live, in four shots: eight shuttle aisles and ten pick stations on one loop; a mixed crew of men and women of different heights and builds, with humanoid robots; robot arms building pallets while a forklift works; trailers backed onto the docks](docs/media/hero.gif)](https://davidscotttufts.github.io/openflow3d/)

### [▶ Open the live fulfilment centre](https://davidscotttufts.github.io/openflow3d/)

8 shuttle aisles (96 shuttles, 16 lifts), 10 goods-to-person stations on one 130 m loop, a tilt-tray sorter, palletizers, forklifts and trucks: over 6,000 loads, each one simulated in your browser and drawn at frame rate. Take the guided tour, change the order rate, or break an aisle and watch the work reroute. Click **Measure its capacity** and the page runs a 12-simulation capacity study on your machine's cores (about 12 seconds on a recent laptop). Nothing runs on a server.

### [▶ Watch the film: from the yard to the trailer](https://davidscotttufts.github.io/openflow3d/film.html)

[![Scenes from a film of one simulated distribution centre: a truck reverses onto a dock, the roof lifts off the building, a person picks an order, a robot builds a pallet, a forklift loads the trailer, and the whole site with trucks at its docks](docs/media/film.webp)](https://davidscotttufts.github.io/openflow3d/film.html)

A 102-second film of one simulation, made with [`openflow3d/cinema`](docs/cinema.md) (experimental, in `openflow3d@latest`). [Open it live](https://davidscotttufts.github.io/openflow3d/cinema.html) to take the camera or change the operation. <sub>Truck, forklift and pallet models: CC BY 4.0, [credits](https://davidscotttufts.github.io/openflow3d/film.html#credits).</sub>

openflow3d is an open-source (Apache-2.0) **discrete-event simulation engine and real-time 3D renderer, built as one thing**, for conveyors, automated storage, shuttles, lifts, sorters, robots, workstations and the loads moving between them.

> **Status: 1.0 release candidate.** The public API is frozen (see [API and versioning](docs/api.md)). Changes are in the [changelog](CHANGELOG.md), later plans in the [roadmap](ROADMAP.md).

## The problem it solves

Material-flow simulation has been a specialist's desktop tool. Models are built in desktop applications licensed per seat, and what reaches the people deciding (the buyer, the operations director, the board) is a video or a slide. They can't pause it, ask "what if we lose an aisle?", or check the numbers. Asking means going back to the one person with the licence, and waiting.

openflow3d puts the model itself where people look: **the simulation runs in the page that shows it.** A link is the deliverable. Whoever opens it gets the real model: running, seekable, clickable and repeatable, with no install.

## What's in it

| | Measured |
|---|---|
| **Scale** | 20,000 loads moving and queueing on 200 conveyor loops in one tab; one simulation step for all of them takes about 2.5 ms on an Apple-silicon laptop ([stress demo](https://davidscotttufts.github.io/openflow3d/stress.html?loops=200&per=100), [performance](docs/performance.md)) |
| **Speed** | 3 simulated hours of the fulfilment centre (6,000+ loads) in about 16 s on one core; a 12-run capacity sweep in about 12 s across Web Workers in the browser |
| **Correctness** | Waits within 0.5% of queueing theory for M/M/1, M/D/1, M/G/1, M/M/2 and tandem queues, 20 seeds × 4,000 h each ([validation](docs/validation.md)) |
| **Repeatability** | Same scenario and seed, same run, on every machine, to the event. Seek to any second, backwards too |
| **Footprint** | The engine and its 3D view in one script about 335 KiB gzipped; the core has no runtime dependencies |

- **Answers, not just pictures.** [Capacity sweeps](docs/capacity.md) find the knee of the throughput curve and the binding resource. Bottleneck callouts label the busiest parts in 3D. Heat maps show conveyor congestion and equipment use. Failures, planned or random, reroute work the way real controls do.
- **From the drawing to a running model.** `openflow3d import plan.dxf` turns a CAD plan into a runnable scenario, and `conveyorGraph` does the same for the loose conveyor pieces of a planning export ([import](docs/import.md)). A whole layout is one JSON file with a schema, so editors complete it and the validator points at mistakes by path.
- **Live, too.** Show real AGVs and AMRs from VDA 5050 over MQTT or WebSocket next to the model ([live data](docs/live.md)).
- **Everywhere a page goes.** An npm package (with React and react-three-fiber components), a single offline HTML file that runs under a strict content security policy, an iframe you control from your own page, frame-exact video capture, and OpenUSD (USDZ) export for Omniverse and Blender.
- **AI-ready.** `openflow3d-mcp` lets Claude, Copilot and other assistants validate, run, compare and size scenarios ([AI assistants](docs/ai.md)).
- **For everyone.** Keyboard control, screen-reader announcements, reduced motion, translatable text, and a lighter quality mode for phones.

**How it compares:** commercial simulation suites, integrator tools and open-source engines, side by side, with sources: [Why openflow3d](docs/why-openflow3d.md).

**Flow logic, not physics.** Loads follow conveyor paths and equipment rules the way real material-handling controls behave, which keeps runs fast and repeatable.

## Install

```sh
npm install openflow3d@latest three
```

`three` is needed only for the 3D view (`openflow3d/three`, `openflow3d/react`, `openflow3d/r3f`); the core simulation has no dependencies.

With TypeScript, add `@types/three` too (`npm install -D @types/three`, the same version as `three`): the 3D entry points' type declarations refer to it. It is an optional peer dependency, so nothing asks for it when you use only the core. The package ships [docs/api.md](docs/api.md), [docs/editor.md](docs/editor.md), [docs/embedding.md](docs/embedding.md) and [docs/react.md](docs/react.md) under `node_modules/openflow3d/docs/`; the rest of the docs are [online](https://davidscotttufts.github.io/openflow3d/docs/).

**ES modules only.** Every entry point (`openflow3d`, `openflow3d/three`, `openflow3d/assets`, ...) is an ES module with an `import` condition and no `require` one, so `require('openflow3d')` and `require.resolve('openflow3d/assets')` fail. A CommonJS script or host loads it with a dynamic import, which works in any CommonJS file:

```js
// CommonJS (a .cjs file, or a package without "type": "module")
async function main() {
  const { runScenario } = await import('openflow3d');
  const { inspectGltf } = await import('openflow3d/assets');
  // ...
}
main();
```

To find an entry's file from CommonJS, where `require.resolve` can't, read the `exports` map in `node_modules/openflow3d/package.json` (the package does not export `package.json` itself); in an ES module, `import.meta.resolve('openflow3d/assets')` gives it. A CommonJS build is not shipped: it would be a second build of every entry, kept in step with the first.

**New here?** [Open the starter in StackBlitz](https://stackblitz.com/github/davidscotttufts/openflow3d/tree/main/examples/starter?file=src/main.ts) (nothing to install), then the [5-minute tutorial](docs/tutorial.md). To learn it properly, take the [training course](docs/course/README.md): ten short lessons from a first scenario to proofs, operations, live data and the assistant tools, with exercises and a [certification quiz](docs/course/quiz.md). Coming from SimPy? See [the mapping](docs/from-simpy.md).

**Live demos and docs:** https://davidscotttufts.github.io/openflow3d/ (the fulfilment centre), with more in the [examples gallery](https://davidscotttufts.github.io/openflow3d/gallery.html): goods-to-person, a distribution centre, a 20,000-load stress test, the React kit, react-three-fiber, embedding, and the [docs](https://davidscotttufts.github.io/openflow3d/docs/).

## A first simulation

```ts
import { Path, Simulation, Sink, Source, Station, vec3 } from 'openflow3d';

const sim = new Simulation({ seed: 1 });

const done = new Sink(sim, { id: 'done' });
const exit = sim.track({ id: 'exit', path: Path.line(vec3(6, 0, 0), vec3(9, 0, 0)) }).connect(done);
const pick = new Station(sim, { id: 'pick', position: vec3(6, 0, 0), processTime: 6, output: exit });
const feed = sim
  .track({ id: 'feed', path: Path.from(vec3(0, 0, -3)).straight(2).arc(1.5, 90).straight(1).build(), speed: 0.8 })
  .connect(pick);
new Source(sim, { id: 'arrivals', output: feed, interval: (s) => s.rng.exp(5) });

sim.run(3600); // one simulated hour

console.log(sim.metrics.count('pick.processed'), 'picks');
console.log(pick.utilisation(), 'utilisation');
sim.forEachLoad((load, pose) => {
  /* draw load at pose.x, pose.y, pose.z, rotated by pose.yaw */
});
```

## See it in 3D

```ts
import { FlowView } from 'openflow3d/three'; // three.js is a peer dependency

const view = new FlowView({ container: document.getElementById('app')!, source: sim, speed: 10 });
view.on('select', (load) => console.log('selected', load?.id));
view.setView('plan'); // 'orbit' | 'plan' | 'ride' | 'walk'
view.speed = 100;     // simulated seconds per real second
```

The renderer draws conveyors, racks, shuttles, lifts and stations from the simulation itself, with no separate layout file. Every load is one instance of a single instanced mesh, so 5,000 moving loads still render at full frame rate. You can:

- click a load to select it, and the camera follows it;
- hover over a load or a piece of equipment for a tooltip;
- click a person, a vehicle, a shuttle or a lift (`view.riders`) and `ride` along with it, seeing what it sees;
- open any clicked asset on its own with `openGallery()`, to rotate, pan and zoom it;
- switch views with `setView`, using `ride` to travel along with the selected load or rider and `walk` to walk the floor at eye height (arrows or WASD, drag to look, click the floor to go there; equipment and anything added to `view.walkWorld`, such as walls, stops you; stairs and decks given to `view.walker.setSurfaces` take you up and down).

Pass a `Timeline` as the `source` to make `seek(t)` work in both directions. `renderAt(t)` draws an exact frame for video capture. Seeking is deterministic: `seek(t)` gives the same run as running from the start to `t`, and paused (`pause()`, or `autoplay: false`) the view holds that time, so `view.pause(); view.renderAt(t)` gives the same still picture every time, for screenshots and picture comparisons. A plain `Simulation` source seeks forward only.

Loads can be drawn turning smoothly through corners and easing across joins and into stations with the view option `motion: loadMotion({ chordHeadings: true, easedJoins: true, stationEntry: true })` or `view.setMotion(...)` (off by default; visual only, the simulation is untouched: see [docs/motion.md](docs/motion.md)).

## React

```tsx
import { ControlBar, KpiPanel, LoadInspector, OpenFlowView, ScenarioSliders, useScenario } from 'openflow3d/react';

function Twin() {
  const scenario = useScenario((sim, v) => buildMyLayout(sim, v), { stations: 3 }, { seed: 7 });
  return (
    <OpenFlowView source={scenario.timeline} speed={10} style={{ height: 600 }}>
      <ControlBar restart style={{ position: 'absolute', top: 12, left: 12 }} />
      <KpiPanel style={{ position: 'absolute', top: 70, left: 12 }}
        kpis={[{ label: 'Picks / hour', value: (s) => s.metrics.ratePerHour('picks', s.time), chart: true }]} />
      <div style={{ position: 'absolute', top: 12, right: 12, width: 280 }}>
        <ScenarioSliders params={[{ key: 'stations', label: 'Stations', min: 1, max: 6 }]}
          values={scenario.values} onChange={scenario.set} />
        <LoadInspector />
      </div>
    </OpenFlowView>
  );
}
```

`<OpenFlowView>` works with React 18 and 19 and doesn't need react-three-fiber. Changing `source` rebuilds the view; `speed`, `models`, `heat`, `bottlenecks`, `motion` and `initialView` update the live view. Other props (theme, lighting, quality, strings and so on) are read when the view is built, so give the component a new `key` to apply a change. Components inside it find the view through context. Each one also takes a `view` prop, and can be restyled with `--of3d-*` CSS variables or your own `className`.

If your app already uses react-three-fiber, drop `<FlowScene source={sim} />` from `openflow3d/r3f` into your own `<Canvas>`. Every component and prop is in [React and react-three-fiber](docs/react.md).

**Demos:** `npm run demo` writes the fulfilment-centre showcase to `site/index.html` and a goods-to-person demo to `site/goods-to-person.html` (which accepts `?levels=20&bays=150&stations=5`), `site/cinema.html` (a distribution centre filmed: a truck docks, the building opens, pallets are built and loaded; see [docs/cinema.md](docs/cinema.md)), plus `site/stress.html` with 5,000 moving loads, `site/react.html` (the React kit) and `site/r3f.html` (react-three-fiber).

`examples/headless.mjs` runs a fuller system: a storage aisle feeding two pick stations, with returning totes. Run it with `npm run build && node examples/headless.mjs`.

## Your own 3D models

Swap built-in shapes for glTF/GLB models through model slots, such as `load:tote`, `operator`, `aisle.shuttle` or `node:<id>`. Load slots support level of detail, every slot supports animations that follow simulation time, and the view has lighting presets:

```ts
import { loadModels } from 'openflow3d/three';

const models = await loadModels({ 'load:tote': '/models/tote.glb', operator: { src: '/models/picker.glb', animation: {} } });
new FlowView({ container, source, models, lighting: 'studio' });
```

`npx openflow3d assets inspect model.glb` checks a file and `assets optimize` compresses it. See [docs/assets.md](docs/assets.md).

## Use it with Claude Code or another coding agent

A clone of this repository is ready for coding agents: [AGENTS.md](AGENTS.md) and [CLAUDE.md](CLAUDE.md) say how the project works and what a change must keep, [.mcp.json](.mcp.json) declares the MCP server, and `.claude/skills/` has step-by-step procedures with helper scripts. Ask the agent to bring your own plant in: `openflow3d import plan.dxf` (see `--list-layers`) turns a CAD plan into a scenario, `openflow3d check` catches modelling mistakes before you trust a figure, and `openflow3d models add` brings in your 3D models. See [Working with coding agents](docs/agents-harness.md) and the [scenario cookbook](docs/cookbook/README.md).

These commands are on npm in 1.8.1 (`openflow3d@latest`), or use a clone (`git clone https://github.com/davidscotttufts/openflow3d && cd openflow3d && npm install && npm run build`).

## Embed it, or render a video

```sh
npx openflow3d build scenario.json -o scene.html --models models.json
```

This writes one HTML file that works offline under a strict content security policy. Its `window.render(t)` draws exactly time `t`, so `examples/capture/capture.mjs` can turn it into a video with Playwright and ffmpeg. Timelines can keep checkpoints, so seeking backward is fast.

To control a scene inside your own page, frame it and use `openflow3d/embed`:

```ts
import { connectScene } from 'openflow3d/embed';

const scene = connectScene(document.querySelector('iframe')!);
const { title, duration } = await scene.ready;
scene.setHeat('utilisation');
await scene.render(600); // draws exactly t = 600 s
scene.onFrame((f) => console.log(f.time, f.kpis), 500);
```

Call `connectScene` before the iframe starts loading (before setting its `src` or `srcdoc`), so it is listening when the scene announces itself.

See [docs/embedding.md](docs/embedding.md).

## Scenarios and what-ifs

A scenario is a JSON file: the layout (conveyors, stations, storage aisles, sources, sinks), the demand, planned or random failures, and the KPIs to report. `schema/scenario-v1.json` gives editors completion and checks; `validateScenario` reports every problem with the path to it:

```text
nodes[3].exits[1]: unknown node "mian2" (did you mean "main2"?)
failures[0].target: "aisle" has levels 0–7
```

```ts
import { runScenario, compareScenarios } from 'openflow3d';

const { sim, built } = runScenario(json, { duration: 3600 });
for (const k of built.kpis) console.log(k.name, k.value(sim));

// Same seed and duration for every variant, so differences come from the design.
console.log(compareScenarios([{ name: 'A', scenario: a }, { name: 'B', scenario: b }]).table());
```

From the command line (after `npm run build`):

```sh
npx openflow3d validate examples/scenarios/*.json
npx openflow3d run examples/scenarios/goods-to-person.json --csv kpis.csv --history loads.csv
npx openflow3d compare examples/scenarios/goods-to-person.json examples/scenarios/goods-to-person-5-stations.json
```

`run` ends with a load count: every load created has left or is still in the system (`--strict` exits 1 when it doesn't hold). `openflow3d prove` repeats that check, and others, on every seed ([proofs](docs/proof.md)).

`openflow3d studio my-plant/` opens a local web app over a folder of scenarios: the layout editor, runs with a Gantt chart, the 3D view with heat maps, replications and comparisons, saving back to the files. `openflow3d batch jobs.json` runs a list of scenarios over many seeds in parallel and writes JSON and CSV; the `Dockerfile` puts it in a container ([studio and batch runs](docs/studio.md)). New in rc.9.

The building blocks are also usable from code:

| Piece | What it does |
|---|---|
| `Dist` | A number or a distribution: `{ uniform }`, `{ exp }`, `{ normal }`, `{ triangular }`, `{ lognormal }`, `{ choice }`, `{ gamma }`, `{ weibull }`, `{ beta }`, `{ erlang }`, `{ empirical }` ([distributions](docs/distributions.md)). |
| `RateProfile` | Arrivals per hour over the day (points joined by straight lines), sampled as a Poisson process. |
| `OrderStream` | Orders over time, with lines per order and a Zipf SKU mix. |
| `PickRelease` | Goods-to-person release: sends a tote with the line's SKU to the open station with the least work, up to a WIP cap. Redirects work when a station or shuttle level fails. `returnTo: 'origin'` sends picked totes back to their own aisle, so several aisles can share a loop. |
| `failures(sim)` | `schedule(target, at, duration)`, `random(target, { mtbf, mttr })` or `set(target, down)` for any node, `"aisle/shuttle/3"` or `"aisle/lift/0"`. Routing avoids failed conveyors; a surviving lift serves both directions. |
| `monitor(sim)` | Moving-average congestion (conveyors) and utilisation (stations, shuttles, lifts) for heat maps. `view.setHeat('congestion' \| 'utilisation' \| null)` draws them. |
| `KpiRecorder`, `toCSV`, `historyCSV`, `summary` | KPI time series and load histories as CSV or JSON (`recordHistory: true` keeps every load event). |
| `recordStates`, `statesCSV` | Each station, shuttle, lift, vehicle and person's state over time (busy, blocked, travel, starved, idle, off, down); `openflow3d run --states` writes it and `<GanttChart>` in `openflow3d/react` draws it ([resource states](docs/gantt.md)). |
| `flowSankey`, `sankeyLayout` | Where loads went, from a run's load histories or an event log: boxes per piece of equipment, kind or zone, links between them, small flows put together, and where to draw them; `<FlowSankey>` in `openflow3d/react` draws it ([where loads went](docs/sankey.md)). In `openflow3d/data`. |

**Capacity sweeps:** `capacitySweep` runs a scenario at a range of offered loads and seeds, finds the knee and names the bottleneck; `CapacityCurve` (in `openflow3d/react`) draws it. See [Capacity sweeps](docs/capacity.md).

**How many stations?** `openflow3d size` answers from two figures you know, with the model behind the answer and its proof ([sizing](docs/sizing.md)). `openflow3d equip` sets speeds, cycle times and failure rates from [equipment records](docs/equipment-records.md) that say where each figure comes from. Replications, confidence intervals and warm-up are in [statistics](docs/statistics.md); the rules a run makes its choices by (which vehicle, which slot, which order next) can be swapped, see [policies](docs/policies.md). Every built-in default figure is listed with a published range and its source in [default figures](docs/defaults.md), and [fitting real data](docs/real-data.md) runs the fitting and calibration tools on published event logs.

**AI assistants:** `openflow3d-mcp` is an MCP server, so Claude, Copilot and others can validate, run, compare and size scenarios. `claude mcp add openflow3d -- npx -y -p openflow3d@latest openflow3d-mcp` adds it with all its tools (29 in 1.2.0; `tracks_summary` and `area_status` came in 1.1.0). See [AI assistants](docs/ai.md).

## Equipment

Besides conveyors, stations and storage aisles, scenarios can use:
- loop sorters (tilt-tray and cross-belt);
- goods-to-person workstations with paired ports;
- fleets of AMRs, AGVs or forklifts on a waypoint graph;
- palletizers and depalletizers;
- inbound and outbound truck docks.

`examples/scenarios/distribution-centre.json` uses them all, and `examples/scenarios/fulfilment-centre.json` puts them beside eight shuttle aisles and ten pick stations on one loop. See [docs/equipment.md](docs/equipment.md).

## Performance

20,000 moving loads run in one tab, and one simulation step for all of them takes about 2.5 ms. Static equipment is batched into a few draw calls, and `stats: true` shows a profiling overlay. `ScenarioPool` from `openflow3d/worker` runs scenarios, sweeps and replications in Web Workers, and `WorkerTimeline` runs a live view's simulation in a worker while the page only draws (new in rc.9). See [docs/performance.md](docs/performance.md).

## Experimental: AI, data and synthesis

These entry points are new and may change between releases. They are on npm in 1.8.1 (`openflow3d@latest`).

- `openflow3d/ai`: agents for people and vehicles; recording and exact replay of every decision; outside deciders (a person, a language model, a learning agent); and sanity checks for a model before you trust its figures ([agents](docs/agents.md), [learning](docs/learning.md), [optimisation](docs/optimisation.md)).
- `openflow3d/data`: event logs for process-mining tools, distributions fitted to real logs, calibration and shadow mode against a live system ([live data](docs/data.md)).
- `openflow3d/live`: conveyors, machines and stations driven or checked by live PLC states over MQTT or any feed, with a mapping from a site's own tag names, mirror and shadow modes, drift alarms and recorded streams to replay ([live conveyor and PLC states](docs/live-conveyor.md)).
- `openflow3d/fleet-control`: the other way round: the simulation's dispatch decisions sent as VDA 5050 orders over MQTT, off by default and a dry run first, behind an allow-list, a geofence, rate and length limits, a watchdog and a stop switch, with simulated vehicles to close the loop; `openflow3d fleet-control` on the command line. Built and tested only against simulated vehicles: use it with test fleet managers and simulators, and on a real site only with the owner's approval ([fleet write-back](docs/fleet-control.md)). New in rc.9.
- `openflow3d/live/node`: read those states straight from the controllers, in Node: a read-only Modbus TCP poller, an OPC UA PubSub (JSON over MQTT) bridge and a read-only OPC UA client (with the optional package node-opcua), with a bridge map from registers and fields to tags, and `openflow3d live-bridge` on the command line ([live bridges](docs/live-bridges.md)). Also a webhook receiver and a CSV drop folder watcher for warehouse event feeds ([a live site](docs/live-site.md)).
- `openflow3d/emulate`: the other way round, for virtual commissioning: the model plays the plant for control code under test over Modbus TCP or OPC UA PubSub, with injected faults and test cases that check the controller's response in time (`openflow3d emulate`, [plant emulation](docs/emulate.md)).
- `openflow3d/synth`: labelled images of the 3D view (ids, COCO datasets, class masks, depth, visibility, randomised lights, materials and camera) for training camera detection and segmentation models ([synthetic data](docs/synth.md)).
- `openflow3d/delivery`: multi-stop delivery load plans, unloaded stop by stop, with rehandles counted per stop, pallet and compartment; `openflow3d deliver` on the command line ([delivery routes](docs/delivery.md)).
- `openflow3d/energy`: the electricity a run uses and its CO₂, by kind and by piece of equipment, per load and per order line, with a power curve and its peak, from a grid carbon intensity and price by hour of day; generic default figures to replace with your own; `openflow3d energy` on the command line ([energy and CO₂](docs/energy.md)). New in rc.9.
- `openflow3d/sd`: system dynamics beside a simulation: a small stock-and-flow model in a file of its own, solved by Euler or Runge–Kutta on the simulation's clock, that sets a source's arrival rate or a crew's headcount over weeks and reads back throughput and queues ([system dynamics](docs/system-dynamics.md)). New in rc.9.
- `openflow3d/equipment-extra`: stacker cranes (unit-load AS/RS), cube-grid storage and tugger (milk-run) trains as scenario nodes, the cranes' mean cycle times checked against the Bozer–White formulas, the grid's digging and robot cycles against a documented model, and the trains against the milk-run round-time, capacity and lead-time relations, and their 3D in `openflow3d/equipment-extra/three` ([stacker cranes, cube-grid storage and tugger trains](docs/equipment-extra.md)). Experimental; new in 1.0.0-rc.10.
- `openflow3d/fit`: measure a plant's 3D model against a simulated layout on plain triangles: the height a load rests at (over the gaps between rollers), the middle between side guides, track heights fitted to the model, and a gap report with a suggested change for every place that is off; suggestions are data and nothing is applied ([docs/fit.md](docs/fit.md), experimental).
- `openflow3d/kinematics`: six-axis robot arms with joint limits: forward and inverse kinematics, joint and straight-line move times, pick-and-place cycles, trajectories as CSV for robot tools, an arm file, and task times for the robot pick cell ([robot arms](docs/kinematics.md)). New in rc.9.
- `openflow3d/timeline`: a timeline file of keyframed values on tracks, each animating one property by an address your code understands: clips, keys and curves, checks with JSON paths, values as a pure function of time, exact frame times, and edits that return a new timeline ([timelines](docs/timeline.md)). Since 1.4.0.
- `openflow3d/plan`: a 2D plan of a running plant seen from above, for film renderers with no GPU or DOM: record a run once, then draw any frame at any time onto a 2D canvas, with loads gliding between samples, equipment coloured by state, and a sentence for screen readers ([a 2D plan](docs/plan.md)). Experimental; unreleased.
- `openflow3d/network`: the capacity curve of a building for network-planning tools: throughput, service level, lead time, the binding resource, labour hours and cost per unit at each volume and staffing level, written as a facility capacity file (JSON and CSV) that other tools read, and their demand forecasts read back into the least staffing per period; `openflow3d capacity` and `openflow3d plan-capacity` on the command line ([capacity curves for network planning](docs/network.md)). New in rc.9.
- `openflow3d/cinema`: films of a simulation that seek and capture frame by frame: camera paths and tours, trucks that reverse onto a dock, a dollhouse cutaway, a yard and a furnished hall, people, sky and weather, your own theme and models; `openflow3d build --cinema film.json` on the command line ([cinema](docs/cinema.md)).
- `openflow3d/operations`: how a site is run, as a file beside the scenario: booked trucks with no-shows and times to leave by, a yard shared by several doors, doors that unload and load the same truck, people picking orders from racks, and orders released in waves for the truck they were promised, and forklifts that need drivers and charging; `openflow3d run --operations` on the command line ([operations](docs/operations.md)); inventory scan exports (robots, drones, RFID, handheld counts) checked against the book stock, place by place, with `openflow3d stock-scan` ([stock scans](docs/stock-scan.md)). `LiveSite` keeps the screens and forecasts on what a site's warehouse, yard and labour systems report ([a live site](docs/live-site.md)). New in rc.9.
- `openflow3d/compose`: a scenario built from fragment files with named ports (a pick cell, an infeed), each placed, turned and joined in a site file, into one ordinary scenario with ids like `cell:pack`; and a three-way merge of two people's edits of one scenario that lists every conflict with its path; `openflow3d compose` and `openflow3d merge` on the command line ([composing and merging](docs/compose.md)). New in rc.9.
- `openflow3d/project`: a project manifest, one `project.json` that names the scenario and every side file (cinema script, operations, cameras, models.json and more) by relative path and kind, with `checkProject` to check them all through a `read` function you give ([docs/project.md](docs/project.md)). Experimental.
- `openflow3d/library`: bricks, ready-made parts (a straight conveyor, a curve, a merge) with parameters, typed ports and model references, kept in libraries; a placement solver that clicks one brick's port onto another's and edits a compose site, which composes into an ordinary scenario; a library can be carried in a signed bundle ([bricks and libraries](docs/library.md)). Experimental.
- `openflow3d/rig`: a rig file beside a model that says which named parts move (a lift's carriage, a door) and what drives them: a constant, keys, a named signal such as a simulated lift's height, or a path; `evaluateRig` gives the pose at any moment and `openflow3d/rig/three` puts it on three.js objects ([docs/rig.md](docs/rig.md)). Experimental.
- `openflow3d/interop`: equipment records as an Asset Administration Shell (AAS 3.0 JSON) for AAS servers and as NGSI-LD entities for context brokers, and back unchanged; a scenario's nodes and their connections as NGSI-LD; `openflow3d export-aas` and `export-ngsi-ld` on the command line ([AAS and NGSI-LD](docs/interop.md)). New in rc.9.
- `openflow3d/splat`: a captured Gaussian splat of the real building as a backdrop behind the simulation, lined up with the layout from three or more picked points (error shown in metres), saved in a small sidecar file, cropped and capped; needs the optional package `@sparkjsdev/spark` ([splat backdrop](docs/splat.md)). New in rc.9.
- `openflow3d/cameras`: the site's cameras in the twin, from a file beside the scenario: look through any camera and back, every camera in a grid, the floor each one sees with blind spots behind racks and walls, which cameras see which lift or vehicle, and a `camera_coverage` tool for assistants; security cameras are kept out of exports, built pages, shared sessions and assistants unless the host allows them ([cameras](docs/cameras.md)). New in rc.9.
- `openflow3d/usd`: a stretch of a run as an animated OpenUSD stage (`.usda` or `.usdz`) for usdview, Omniverse, Blender or Houdini: loads, vehicles, shuttles and lifts with a time sample per frame, frame-exact with the 3D view; `openflow3d usd --animate` on the command line ([animated export](docs/usd-webgpu.md#animated-export-time-sampled)). New in rc.9.
- `openflow3d/usd/import`: an OpenUSD layout (`.usda`, or `.usdz` with a text layer) as a plan, the scenario nodes its prims carry and a 3D backdrop, with `openflow3d import-usd`; a stage exported with `--embed-scenario` gives its scenario back ([importing an OpenUSD layout](docs/usd-webgpu.md#importing-an-openusd-layout)). Experimental; new in 1.0.0-rc.10.
- `openflow3d/cosim`: run openflow3d in step with other simulation tools, on FMI 3.0 Co-Simulation lines: drive them or be driven, with Jacobi or Gauss-Seidel coupling that lands on events, over stdio or local TCP from any language, and an FMI 3.0 modelDescription.xml; physics checks such as cartons tipping on a curve run beside the flow, not in it; `openflow3d cosim` on the command line ([co-simulation](docs/cosim.md)). New in rc.9. Binary FMI 2.0 and 3.0 co-simulation FMUs load as participants in Node with `loadFmu` (needs the optional package koffi; the FMU's binary is native code and runs with the process's rights, so it must be allowed explicitly).
- `openflow3d/ifc`: a building model (IFC2x3 or IFC4) as a plan to lay out in (walls, columns and racks as obstacles, doors with dock doors marked, rooms as named zones) and as a 3D backdrop, with `openflow3d import-ifc` on the command line; needs the optional package web-ifc ([building import from IFC](docs/ifc.md)). New in rc.9.
- `openflow3d/xr`: a `FlowView` in a VR headset (stand in the site, teleport, point at things, ride along) or on a real table in AR, loaded only when a page asks for it ([VR and AR](docs/xr.md)). New in rc.9; not yet tried on a real headset.
- `openflow3d/bundle`: signed, tamper-evident model bundles, optionally encrypted with a key sent separately; `openflow3d bundle` and `openflow3d build --bundle` on the command line, and a server-run example that never ships the model. What a browser runs can be inspected: see what each mode protects ([bundles](docs/bundles.md)). New in rc.9.
- `openflow3d/editor`: a drag-and-drop layout editor over the 3D view in plan: a palette of every node type, tracks drawn with straight runs and arcs, a properties panel from the scenario schema, undo and redo, problems tied to the item, and Run to play the edited layout in place; its model has no DOM (`LayoutModel`), the page part is `openflow3d/editor/three`, the component `<LayoutEditor>` in `openflow3d/editor/react`, and `openflow3d-editor.js` serves pages without a bundler ([layout editor](docs/editor.md)). New in rc.9.
- `openflow3d/share`: several people watch one simulation together, across machines: one shared clock, a presenter whom the others follow (camera, view, selection, heat map), late joiners brought to the shared time; only shared state travels, never positions; over a BroadcastChannel, any WebSocket, or the `openflow3d-share` relay ([shared viewing](docs/share.md)). New in rc.9.
- `openflow3d/assistant`: an assistant panel in a page, beside the 3D view or the layout editor, that uses the MCP server's simulation tools through a model call you supply (no SDK and no key in the library); changes it proposes wait for the user to accept them; `<AssistantPanel>` in `openflow3d/assistant/react` ([assistant panel](docs/assistant.md)). New in rc.9.
- `openflow3d/photoreal`: path-traced stills and films of a `FlowView` at any time t, with physically based surfaces (rough metal racks, painted steel, rubber belts, cardboard, concrete) and hall or daylight lighting, through the optional package three-gpu-pathtracer ([photoreal](docs/photoreal.md)). New in rc.9; not yet tried on a real GPU.

## Accessibility and translation

The view can be used from the keyboard: play, speed, step, select loads, switch views and pan. It announces what happens to screen readers, and I reads a summary. It also respects reduced-motion settings. All of its text can be translated through `strings`. See [docs/accessibility.md](docs/accessibility.md).

## Concepts

| Piece | What it does |
|---|---|
| `Simulation` | Fixed-step clock (default 20 ms), timed events, a seeded RNG, routing and metrics. Each step runs the events that are due, then the equipment, then conveyor movement. |
| `Path` | 3D polyline built from straights, arcs and climbs. `pointAt(s)` gives position and heading; `tangentAt(s)` gives direction. |
| `Track` | A conveyor segment. Loads move at the conveyor speed, queue without overlapping, and leave into one of its exits. |
| Routing | A load with a `dest` takes the exit with the fewest hops to that node (counted in graph edges, not metres; ties go to the earlier exit). With `policy: 'recirculate'`, a load whose exit is full takes the next-fewest-hops exit with room, such as going round a loop. You can also supply a custom `router`. |
| `Source` / `Sink` | Create loads at intervals, and remove them while recording throughput and time in system. |
| `Station` | Holds up to `capacity` loads for their processing time, then releases them. Tracks utilisation. |
| `StorageAisle` | A rack on both sides of an aisle, with one shuttle per level, one or two lifts, in-rack buffers, and infeed and outfeed queues. Moves use acceleration-aware travel times. Call `retrieve(load)` or `retrieveWhere(fn)` to request loads out. |
| `Timeline` | Seekable playback: `seek(t)` steps forward, or rebuilds from the seed to go backward. Gives the same state for the same `t`, which frame-by-frame video rendering needs. |
| `Metrics` | Counters, rolling rates per hour, running statistics and utilisation. |
| `FlowView` (`openflow3d/three`) | Real-time 3D view: play, pause, speed, seek, selection, follow camera, plan/orbit/ride views, tooltips, heat maps. Custom equipment visuals plug in through `renderers`. |

**Coordinates:** y is up, units are metres, and `yaw` is in radians from +x toward +z.

**Determinism rule:** inside a scenario, take every random number from `sim.rng` and never from `Math.random()` or the wall clock.

## Development

```sh
npm install
npm run check      # typecheck + tests + build + API check
npm run demo       # browser demos into site/
npm run docs       # documentation site into site/docs/ and the gallery
npm run scenarios  # regenerate examples/scenarios/*.json and schema/
npm run models     # regenerate the sample models in examples/assets/
```

See [CONTRIBUTING.md](CONTRIBUTING.md).

## Support and security

Community support, best effort, through GitHub issues: see [Support](docs/support.md) for where to ask and what to include. Paid support is not currently offered. Report vulnerabilities privately ([SECURITY.md](SECURITY.md)). Releases are published to npm with provenance (check with `npm audit signatures`) and carry an SBOM on their GitHub release once the maintainer publishes it (the release workflow makes it as a draft); see "Verifying a release" in SECURITY.md.

## Licence

[Apache-2.0](LICENSE)
