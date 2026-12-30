# openflow3d roadmap

openflow3d is an open-source library for **deterministic, interactive 3D material-flow simulation in the browser**: conveyors, storage systems, shuttles, lifts, robots, workstations and the loads moving between them, rendered in real time with three.js. Use it to build digital twins, sales demos, training tools and sizing studies that run from a single web page.

## Principles

- **Deterministic and seedable.** The same scenario and seed always produce the same run, so demos repeat exactly, scenarios can be compared fairly, and any moment can be rendered frame by frame.
- **Framework-agnostic core.** The simulation engine has no rendering or UI dependencies. The three.js renderer and the React wrapper are separate, optional layers, and the wrapper works with React 18 and 19.
- **Flow logic, not physics.** Loads follow conveyor paths and equipment rules, the way real material-handling controls behave. Rigid-body physics is for effects, never for flow.
- **Thousands of loads at 60 fps.** Instanced rendering, cheap per-step updates, and a fast mode that runs many simulation steps per frame.
- **Embeddable anywhere.** It ships as an npm package, as a single self-contained HTML file with no network access, and as a frame-by-frame render target for video pipelines.
- **Apache-2.0**, with no vendor-specific content. Equipment is generic; brand-specific models plug in as assets.

## Status

`[ ]` planned · `[~]` in progress · `[x]` done

---

## v0.1: Core simulation engine

*Why: everything else depends on a correct, repeatable engine.*

**Done in 0.1.0.** Full double-deep handling (moving the front load out of the way) followed in 0.4.0.

- [x] Fixed-step simulation clock, independent of frame rate
- [x] Event queue for timed work (stable ordering for equal times)
- [x] Seeded random number generator; every random choice goes through it
- [x] Path builder: straight runs, arcs, inclines and declines; length lookup table; `pointAt(s)` and `tangentAt(s)`
- [x] Track graph: connected conveyor segments with speed and minimum gap
- [x] Accumulation: loads queue behind each other and never overlap
- [x] Merges, diverts and junctions, with a recirculate-if-blocked policy for loops
- [x] Routing: next hop toward a destination, computed over the track graph
- [x] Load model: id, kind, dimensions, custom data, and a history of where it has been
- [x] Source (arrival process), Sink (consumption) and Station (process time, capacity, output routing)
- [x] Storage aisle: rack slots by level, side and depth; one shuttle per level; lifts; in-rack buffers; store and retrieve tasks; acceleration-aware travel times
- [x] Metrics: counters, equipment utilisation, rolling throughput, time-in-system
- [x] `seek(t)` and replay: rebuild from the seed and run to any time
- [x] Tests: determinism (same seed, same result), no overlaps, throughput within expected bounds, routing correctness

## v0.2: three.js renderer

*Why: make the engine visible and explorable.*

**Done in 0.2.0.** Import from `openflow3d/three`.

- [x] Build a scene from a layout: floor, grid and lighting
- [x] Procedural meshes for conveyors (belt, side frames and legs), racks, shuttles, lifts, buffers and stations
- [x] Loads drawn as instanced meshes with per-load colour
- [x] Click any load to select it (instance → load id)
- [x] Highlight the selected load and follow it with the camera
- [x] Camera views: top-down plan, free orbit, and riding along with the selected load
- [x] Speed control from pause to 200× and beyond, with sub-stepping and a per-frame step cap so fast mode stays smooth
- [x] Labels and tooltips for equipment and loads
- [x] Performance budget: 5,000 moving loads at 60 fps on a typical laptop (measured: 5,000 moving loads at 120 fps, the display's refresh rate, at 100× on an Apple-silicon laptop; `site/stress.html`)
- [x] Clean disposal of GPU resources when a view is removed

## v0.3: React wrapper and UI kit

*Why: most host apps are React; give them a drop-in component.*

**Done in 0.3.0.** Import from `openflow3d/react` and `openflow3d/r3f`. CI renders the kit with React 18 (`npm run check:react18`); the tests use React 19.

- [x] `<OpenFlowView>` component that works with React 18 and 19, with no react-three-fiber requirement
- [x] Optional react-three-fiber adapter for apps that already use it
- [x] Control bar: play, pause, speed, seek, reset
- [x] Load inspector card: what it is, where it's going, where it has been, time in system
- [x] KPI panel with live charts (SVG, no chart library; crosshair and tooltip on hover)
- [x] Scenario sliders bound to engine parameters (`useScenario` rebuilds the run with the same seed, so runs compare fairly)

## v0.4: Scenarios and what-ifs

*Why: turn a demo into a decision tool.*

**Done in 0.4.0.** Order release (`PickRelease`) covers goods-to-person picking; other release strategies (batch, wave, zone) are left to user code.

- [x] Declarative scenario and layout format (JSON), with a schema and validation errors that point at the problem
- [x] Order and arrival generators: profiles, mixes, daily peaks
- [x] Failure and repair injection for any equipment, with automatic rerouting
- [x] Heat maps for congestion and utilisation
- [x] Scenario comparison: run A and B on the same seed and compare KPIs side by side
- [x] Export KPIs and load histories as CSV or JSON
- [x] Double-deep storage: store deep first; move the front load to reach a deep one
- [x] Command line: `openflow3d validate | run | compare | schema`

## v0.5: Real 3D assets

*Why: let teams swap procedural shapes for their own equipment models.*

**Done in 0.5.0.** See [docs/assets.md](docs/assets.md). Conveyors are still drawn procedurally from their paths: they bend to fit any layout, so they have no model slot.

- [x] glTF/GLB model slots that replace any procedural mesh
- [x] Level of detail for large sites
- [x] Asset pipeline guide and CLI: gltfpack, meshopt or Draco geometry, KTX2 textures
- [x] Hooks to play baked or skinned animations in sync with the simulation
- [x] PBR material and lighting presets

## v0.6: Deterministic rendering and embedding

*Why: the same scene should drive a live demo, an embed, and a rendered video.*

**Done in 0.6.0.** See [docs/embedding.md](docs/embedding.md). Checkpoints are spare runs parked at checkpoint times, not snapshots: a simulation's pending work holds closures and can't be serialised.

- [x] Frame-by-frame render contract: `window.render(t)` draws exactly time `t`
- [x] Checkpoints so seeking far into a run is fast
- [x] Single-file inline bundle: no network requests, works under strict inline-only content security policies, with a size budget
- [x] Offline scene builder: layout JSON → one self-contained HTML file
- [x] Headless capture example: Playwright frame capture piped to ffmpeg

## v0.7: Host integrations

*Why: make openflow3d available inside the tools that will use it first.*

Status: the openflow3d side is done (v0.7.0). The host-side changes are drafted in each host's own repository and wait for its maintainers' review.

**Embedding protocol (in openflow3d)**

- [x] `openflow3d/embed`: `connectScene(iframe)` controls a scene page in a sandboxed iframe over `postMessage` (play, pause, seek, speed, view, heat, select, controls, `render(t)` with a promise, frame and KPI updates, errors)
- [x] Scene pages answer it by default; `?embed` hides their own controls

**OpenWOP**

- [x] Decision: deliver the viewer as a sandboxed frontend-plugin pack rather than a lazy app chunk, so three.js never enters the app bundle (decision record drafted; no bundle-budget override needed)
- [x] `openflow3d build --target openwop-plugin`: plugin entry page that reads the artifact over `ui-plugin/1` `artifact.read` (about 973 KiB, under the 2 MiB limit, no network)
- [x] Mock host page (`examples/browser/openwop-host.html`) that exercises the handshake
- [x] Artifact type `canvas.twin3d` (schema) and a node pack that emits it (drafted in the host repository)
- [ ] Packs signed, registered and witnessed in a running host (host maintainers)
- [ ] Optional: power the existing CAD canvas's 3D view with the openflow3d renderer

**DeckTalk**

- [x] Decision record drafted: a `simulation` scene renderer in the reviewed renderer catalog, driven by the element's phase through `render(t)`
- [x] Measured capture speed at 1920×1080: 1.16 s per frame on SwiftShader, 0.14 s with hardware WebGL; `capture.mjs --gpu`
- [x] Renderer implemented after review: a Canvas 2D plan renderer built on `openflow3d/plan`, the decision record accepted on 29 December 2026 with the domain review; behind an off-by-default toggle in the host
- [x] Interactive simulation embeds in decks and presentations: "Explore in 3D" on the live presenter page opens openflow3d's own viewer page in a sandboxed frame with all network access blocked; films and exports stay 2D (off by default in the host)

## v0.8: Equipment library

*Why: cover the common building blocks of modern warehouses and factories.*

Status: v0.8.0 has all of these except walking operators. See [docs/equipment.md](docs/equipment.md).

- [x] Roller and belt conveyor variants (`style`); spirals (`arc` with a rise), inclines and declines (`climb`)
- [x] Tilt-tray and cross-belt loop sorters: inducts, chutes, recirculation, lap limit and reject chute, chute failures
- [x] Mobile robots (AMRs, AGVs) on a waypoint graph: shortest paths, waypoint reservation, rerouting when blocked, idle robots moving aside, vehicle failures
- [x] Robot-arm pick cell (workstation with `operator: "robot"`)
- [x] Palletizer and depalletizer
- [x] Forklifts and pallet handling (fleet `kind: "forklift"`)
- [x] Truck docks, inbound and outbound: arrivals, yard queue, unloading, loading, dwell limit
- [x] Workstations with paired ports (source load and order load), picking by each order's `need`
- [x] Generic hooks for new equipment: `outlets()` for routing, `busyTimes()` for heat and KPIs, `checkPart`/`setPartDown` for part failures
- [x] Example: a distribution centre from inbound truck to outbound truck
- [x] Human operator agents with walking and task times (`Crew`)

## v0.9: Performance and scale

*Why: whole-site twins need headroom.*

Status: v0.9.0. The stress page (`stress.html?loops=200&per=100`) draws 20,000 moving, queueing loads at about 36 fps in Chrome on a busy Apple M5 laptop (measured 17 December 2026; docs/performance.md has every figure, and why an older one of about 120 fps no longer holds).

- [x] Profiling overlay and `view.stats` (frame rate, simulation, sync and render times, steps, loads, draw calls, triangles)
- [x] Spatial batching: static equipment is merged by material within 40 m cells (frustum culling still works per cell), and picking still names the right node
- [x] 20,000+ loads at interactive frame rates
- [x] Headless runs in Web Workers: `ScenarioPool` (`openflow3d/worker`) runs scenarios, sweeps and seed replications in parallel without blocking the page; `worker.js` bundle (about 72 KiB gzipped)
- [x] Fleet traffic: standoffs resolve by stepping into a refuge, and loads are served oldest first
- [x] Live view with the simulation in a worker: not needed up to about 5,000 loads (about 1 ms of step and 1 ms of sync a frame). Loads and moving equipment come from the worker; in Chrome a 20,000-load page went from 12 to 46 fps (docs/performance.md)
  - [x] `WorkerTimeline` (`openflow3d/worker`): a timeline whose run steps in a worker, as a FlowView source; same results bit for bit, `seek` + `ready()` for exact frames; `serveLive()` and `live-worker.js` (77 KiB gzipped) on demand, nothing added to `openflow3d.js`
  - [x] Poses as 40-byte records through a SharedArrayBuffer ring (cross-origin isolated pages) or handed-back buffers, interpolated between the last two snapshots; KPIs, counters, failures, heat and warnings in `info` a few times a second
  - [x] Measured in Node (`bench/live.ts`, shared M5): the page's work per frame drops by a third at 20,000 loads (6 ms to 4 ms) and by more than half at 50,000 (17 ms to 7 or 8 ms); at 50,000 the worker manages 150 to 170 steps a second, three times what speed 1 needs
  - [x] Vehicles, crews, aisle shuttles and lifts, sorter trays, trucks and robot arms from the worker: a section of each snapshot laid out node by node, interpolated like the loads, exact at a snapshot's own time (every drawn object compared with a main-thread view); under 0.1 ms each side for 2,000 vehicles
  - [x] Browser figures (Chrome, automation attached): 20,000 loads at 46 fps in a worker against 12 fps on the main thread; pose sync on the page (19 ms) is now the main cost and the next limit. A fill time in Chrome without automation is still to measure
- [x] WebGPU renderer path: opt-in `createFlowView({ backend })`, loaded on demand so the WebGL bundle is unchanged (three.js's WebGPU build is about 1.9 MB unminified)
- [x] OpenUSD (USDZ) export of the scene: `exportUSDZ`

## v1.0: Stable release

*Why: a dependable API others can build on.*

Status: **1.0.0 released (23 December 2026)**, the first stable release, under the `latest` dist-tag. The core API and the scenario format are stable and follow semantic versioning ([docs/api.md](docs/api.md)); the entry points marked experimental there may still change in a minor release. Pushing a `vX.Y.Z` tag publishes a release from GitHub Actions (trusted publishing) once the maintainer approves the `npm-publish` environment. 1.1.0 (24 December 2026), a minor release, adds wave 5 below and the API additions that waited for 1.0 (TODO.md). 1.2.0 (25 December 2026), a minor release, adds delivery 2 to the experimental `openflow3d/delivery`: stacking rules, weight and balance per stop, and the round's timing, time windows, duty hours and cost.

- [x] API freeze and semantic versioning: the policy is in [docs/api.md](docs/api.md), every export is listed in `api/exports.json`, and CI checks it
- [x] Documentation site with live examples: `npm run docs` builds `site/docs/` and the examples gallery
- [x] Accessibility: keyboard control, reduced-motion mode, and screen-reader summaries and announcements ([docs/accessibility.md](docs/accessibility.md))
- [x] Translatable UI strings: `Strings`, and `build --strings`
- [x] CI: type check, tests, build, bundle-size and API checks, and docs build
- [x] npm package `openflow3d` with `openflow3d/three` and `openflow3d/react` entry points: `npm install openflow3d`
- [x] Contribution guide and examples gallery: [CONTRIBUTING.md](CONTRIBUTING.md) and `site/gallery.html`

## v1.x: AI, agents and learning

Every item here is opt-in and additive: new entry points (`openflow3d/ai`, `openflow3d/data`, `openflow3d/synth`; learned models run inside `openflow3d` and `openflow3d/ai`) and a separate Python package (`openflow3d-gym`), with optional fields on existing classes and scenarios. Each phase must keep every bundled example and the validation script producing identical results, add exports without changing any, stay inside the standalone bundle budgets (the AI entry points are not in them), and leave the determinism tests untouched. The principle: **the simulation owns time; agents own choices.**

### Phase 0: separate randomness and measure properly
- [x] Named random streams (`sim.stream(name)`, `policy:<owner>:<point>`) with saved and restored state; the root stream's sequence unchanged
- [x] Demand and failures on their own streams (`streams: "separate"`, opt-in at first and the default after 1.0.0-rc.8)
- [x] Variance and percentiles in statistics; a per-order cycle-time statistic (`orders.cycleTime`: mean, spread and percentiles over all orders, not a row per order)
- [x] Replication summaries with confidence intervals, and paired differences under common random numbers (`replicateScenario`, `pairedComparison`)
- [x] Shifting-bottleneck (active-period) metric (`ShiftingBottleneck`)

### Phase 1: every decision point pluggable
- [x] `Policy` types, decision-point kinds and a registry of today's heuristics as named defaults
- [x] Fleet hooks: which vehicle takes a task, drop-off, parking, yielding, priority
- [x] Crew hooks: which person takes a task, which task next
- [x] Order release, storage slot and retrieval, sorter chute hooks
- [x] Lift and shuttle sequencing hooks inside a storage aisle (`StoragePolicy.lift`, `.shuttle`, `storage.outboundFirst`)
- [x] Optional `policy: {name, params}` in scenario files, with schema and validation

### Phase 2: people, forklifts and AMRs as agents
- [x] `Agent` layer: id, kind, seeded attributes and an own policy per person or vehicle; proposals granted by a deterministic arbiter (default rules reproduce pool mode bit for bit)
- [x] Decision driver: advance to the next decision, pending (asynchronous) answers, decision log, replay and divergence detection
- [x] Language-model policy adapter: provider-agnostic, shared queries for similar agents, budget caps, recorded answers for exact replay
- [x] Human factors: shifts, breaks, fatigue and learning curves, skills; a walking graph for people
- [x] Near-miss and lane-crossing metrics between people and vehicles
- [x] Faster route search (heap Dijkstra, identical routes)
- [x] Optional multi-agent traffic planner (PIBT class), compared with the reservation rules over 20 seeds (fleet `traffic: "pibt"`)
- [x] Agent labels and decision overlays in the 3D view

### Phase 3: training and optimisation bridges
- [x] `openflow3d-env`: a JSON-over-stdio environment server, many instances per process
- [x] `openflow3d-gym` (Python): Gymnasium and PettingZoo environments, seeded through `reset(seed)` (vectorise with Gymnasium's own wrappers)
- [x] A layout where dispatch limits throughput, with a trained policy compared against the built-in rule over 30 held-out seeds (`bench/dispatch.ts`: on a corridor, +2.0 loads/h (3%) with reserve traffic, +6.4 with the weights trained for rc.8, and +32 loads/h (1.6×) with PIBT traffic; on a one-way loop throughput can't change)
  - [x] At 10, 25 and 50 vehicles on invented grids, both traffic modes (`bench/dispatch-scale.ts`): trained on 3 seeds, compared on 20 held-out seeds with paired intervals, a null control (`fleet.random`) and shuffled weights; +1–8% at 10 and 25 vehicles, no gain at 50 (worse with PIBT: training did not carry over); full run in `bench/results/dispatch-scale.json`
- [x] Policies that cross into workers: rule tables and small networks (`*.linear`, `*.mlp`)
- [x] Outside model runtimes (ONNX and others) through `modelDecider`; the built-in network runtime repeats exactly in every engine
- [x] Decision-variable schema and batch evaluation for ask-and-tell optimisers (Optuna, pymoo), plus a small in-browser optimiser

### Phase 4: assistant tools (MCP v2)
- [x] New tools: parameter sweeps, optimise, explain bottleneck, KPI series, scenario diff, list policies, and step/observe/act for agents (stateless replay)
- [x] Stateless MCP spec (`server/discover`, per-request versions; older clients still served)
- [x] Long runs as tasks (MCP tasks extension), a Node worker pool
- [x] Interactive 3D playback inside the chat (MCP Apps view, checked against a mock host)
- [~] Check the MCP Apps view in two real hosts: Claude Desktop 19.56994.1 passed on 22 December 2026; a second host not yet checked (docs/ai.md, "3D in the chat")
- [x] Built-in sanity checks (conservation, Little's law, queueing references)
- [x] A published benchmark of assistant-built scenarios: success and silent-failure rates per release (first published 22 December 2026, docs/ai.md, "Results")

### Phase 5: live twin, calibration and alarms
- [x] Start a simulation from observed state: vehicles, queues, storage contents (`startFromState`)
- [x] Event-log export (OCEL 2.0, XES), read back by PM4Py
- [x] Log import, distribution fitting and whole-system calibration
- [x] Shadow mode: the simulation predicts, live data observes, drift raises an alarm (`ShadowTwin`)

### Phase 6: surrogates and synthetic data
- [x] Surrogate models trained on runs, screening inside the optimiser (the full simulation confirms every pick); other models such as ONNX through `fit`
- [x] ID render pass and COCO labels for training camera models (`openflow3d/synth`)
- [x] Agent trajectory and fault-labelled event export

## v1.y: The operations view

*Why: people who run a warehouse ask "will this truck leave on time, and if not, what do I do?" The engine can already answer much of that; nothing shows it in those terms.*

Status: stages A to E are built. The engine's part is an entry point of its own, `openflow3d/operations` (experimental), with a file beside the scenario: the scenario format doesn't change ([docs/operations.md](docs/operations.md)). Everything is opt-in and additive, under the same rules as v1.x. Most screens of this kind work from arithmetic (loads booked against people and forklifts). Here each answer comes from runs that start at the current state, so it carries a spread and can be repeated. Stages are in build order: A and B come first because the later ones draw on them.

### Stage A: the work a warehouse floor does
- [x] Truck appointments: a list of trucks with booked time, direction, contents and a time to leave by, as data, with early, late and no-show arrivals, and a record of what happened to each
- [x] A group of doors with one yard queue, a door-choice rule, and doors closed for a reason and a time
- [x] One truck that unloads, then loads again for a later departure, so a slow unload delays the next load
- [x] Person-to-goods picking: pickers walk or ride rack aisles through a pick list (serpentine, return or a short route), on foot or at an order-picking truck's speed
- [x] Orders with a service level and a ship-by time, released in waves, then packed, staged by door and loaded
- [x] Forklifts and people as a joint need: a task takes a person *and* a truck, so three people with one forklift do one forklift's work. Battery charging for vehicles

### Stage B: one record of what happened
- [x] An activity ledger: every task with its order, actor, place, start, end, and travel and handling time, queryable at any time `t`, exported beside the event log (people, vehicles, stations, shuttles, lifts, sorters, palletizers, workstations and truck loading; docs/operations.md)
- [x] Links between records (truck → load → order → line → item → pallet), so selecting one finds the others (docs/operations.md)
- [x] A documented import for warehouse, yard and transport system exports (CSV), reporting the rows it could not match (booked trucks and order lines; docs/operations.md)

### Stage C: answers, not just figures
- [x] "Will it leave on time?": finish time per truck with its spread and the chance of missing the booking, from replications of the current state (`forecastTrucks`, `openflow3d forecast-trucks`; the state is that of a run, with the trucks that have really come from `arrivals`; the rest of a real site's state isn't taken in yet)
- [x] Needed against possible, by hour: people and forklifts the booked work needs, what the shift can do, and the backlog carried to the next hour (`workByHour`, `openflow3d work-by-hour`)
- [x] Try a change and compare (`tryChanges`, `openflow3d try-changes`): one more forklift from 17:00, a shift moved by an hour, a truck taken out of use. Same random draws, so the difference is the change
- [x] Knock-on chain (`whyLate`, `openflow3d why-late`): for a late truck, the steps that made it late, what waits on it, and the smallest tried change that fixes it
- [x] Findings (`findProblems`, `showProblem`, `openflow3d find-problems`): a ranked list of problems in a run (late, short, blocked, congested, idle), each with its evidence, time and place, and a link that takes the 3D view there
- [x] Planned maintenance and daily checks (`maintenanceCalendar`, `openflow3d maintenance`) as a calendar of equipment being unavailable, with the days that leave too few
- [x] A delayed truck, before it happens (`delayImpact`, `openflow3d delay-impact`, MCP `delay_impact`; docs/operations.md): a truck that comes later than it would have, keeping its booking, against the day as it is, in pairs of runs with the same luck
  - [x] A change kind for it: `{ "truck": "R06", "delay": 2700 }` or `"arrives"`, in `applyChanges`, `tryChanges` and the operations file (`delay` on an appointment)
  - [x] Doors: time with a truck at each, the trucks that waited and which are new, the door the late truck took
  - [x] Work and orders: waits by crew and fleet, orders and lines that ship late or miss their truck, with the truck
  - [x] The next loading schedule: every later departure before and after with its interval and chance of leaving late, the trucks pushed past their leave-by, and the knock-on chain at the doors
  - [x] A plain-language summary and the smallest fix tried (another booking, another door, more people or vehicles) that brings the schedule back
  - [x] `<DelayImpact>` side by side, with both door boards live; `delayTimelines` and `linkViews` for two 3D views of the same day; an invented example site (`forklift-dock`) and page (`examples/browser/delay.html`)

### Stage D: screens (`openflow3d/operations/react`, experimental)
- [x] Door board (`<DoorBoard>`, `doorMarkers`): a card per door (free, booked, loading, unloading, ready, blocked) with progress and time left, beside the 3D dock face carrying the same states
- [x] Inbound and outbound lists (`<TruckLists>`) side by side, joined where one truck serves both, with the late links marked
- [x] Staffing chart (`<StaffingChart>`, `staffing`, `staffingInWorker`) with shifts as bars that can be dragged; each drag reruns the comparison in a worker
- [x] Plan against actual (`planAgainstActual`, `<PlanChart>`): cumulative work finished, booked and forecast, with a "now" line and the time it is level again
- [x] Stock view (`stockState`, `<StockView>`, `stockColors`): rack fill by row, one item highlighted and the rest faded, damaged and held stock apart, free places
- [x] Wave progress (`orderProgress`, `<OrderProgressChart>`) by service level; planned, picked, packed, shipped
- [x] Inspector (`inspect`, `<Inspector>`) for trucks, people, vehicles and orders as well as loads, reading the ledger
- [x] Shift handover (`handover`, `handoverPage`, `openflow3d handover`): one printable page (where we are, what to do first, doors, late customers, next hours), built from the run
- [x] Equipment viewer (`<EquipmentCheck>`, `EquipmentViewer`, `equipmentModel`) with numbered points on the model that pair with a checklist

### Stage E: in the 3D view
- [x] Floor heat maps (`floorHeat`, `<FloorHeatBar>`, `recordFloor`) from where people and vehicles went: pick density by rack bay, traffic, and congestion (time spent waiting). Today's heat covers conveyors, stations, shuttles and lifts
- [x] Fade racks and buildings (`follow`, `seeThrough`) when following something inside them, so a picker stays visible between aisles
- [x] Labels (`taskLabels`, `showPaths`, `<SiteOverlay>`) that pin to a truck, person or door and follow it, with its current task and its planned path
- [x] Zone names on the floor (`zoneNames`, `zonesOf`) (storage, pack, receiving, yard) that show from far away and hide close up

### Left to other systems
- Being the system of record: bookings, check-in desks, rotas, messages to customers. The view reads them and proposes; it changes nothing there
- A map of trucks on the road. Arrival times come in as data

## v1.z: Closing the gaps

A review of what the leading simulation and digital-twin products offer (December 2026) found the features openflow3d lacks, the ones it has only in part, and the ones built but not yet proven outside tests. This plan closes each of them, in five waves. The usual rules hold: additions only to the API and scenario format until 1.0, new features in their own entry, results of existing models unchanged unless shown wrong, tests that fail without the change, and an independent grading round to close each wave. 1.0 waits until wave 1 has real evidence.

### Wave 0: ship what is built
Status (22 December 2026): rounds 12 and 13 are graded and their fixes merged; rc.9 releases them.

- [x] Finish grading round 12 and merge its fixes, the Modbus and OPC UA PubSub bridges, and the delayed-truck what-if (#239, #240)
- [x] Release 1.0.0-rc.9 with everything on `main`: the regrade of main (round 13) is done and its fixes are merged; the release commit sets the version, and `v1.0.0-rc.9` is tagged after it merges
- [x] Publish `openflow3d-gym` to PyPI: 0.1.1 on 23 December 2026 (`pip install openflow3d-gym`), from the protected `pypi-publish` environment with Trusted Publishing (#181, #305)
- [x] Headroom in the main bundle: move rarely used code into entries loaded on demand (#234; `openflow3d.js` 308.2 of 310 KiB, and every v1.z feature since is in an entry of its own, outside it)

### Wave 1: prove what exists
- [x] Run the assistant benchmark on current models and publish silent-failure rates with intervals: a first real run on 1.0.0-rc.8, three rounds of fixes (#270, #276, #279) and a final run on main 2e41da8, published with its JSON files (docs/ai.md, "Results"; Sonnet 5.5 0 silent of 87, Haiku 5.5 1 silent of 90, a fault of the benchmark that the next round fixes)
- [~] Check the in-chat 3D view (MCP Apps) in two real hosts; a compatibility table: Claude Desktop 19.56994.1 passed on 22 December 2026; a second host not yet checked (the table is in docs/ai.md, "3D in the chat")
- [ ] XR on a real headset: teleport, tabletop AR and controllers; a tested-devices table with frame rates (planned; needs a headset. Built and tested against a fake WebXR device)
- [~] Distribution fitting and calibration on real, openly licensed event logs; then on an anonymised site log, published as error figures only: two open logs done (BPI Challenge 2019 and a warehouse picking data set, docs/real-data.md, #250, #257); the anonymised site log is planned and needs a pilot site
- [ ] Mirror and shadow modes on a replayed real controller feed; the bridges against a real PLC or gateway on a bench (planned; needs an IP-reachable PLC or soft PLC and a recorded site feed. Tested today against simulated PLCs. A soft-PLC bench kit is ready to run: [bench/plc](bench/plc/README.md))
- [x] One recorded run with a real model as the in-run decision maker, replayed exactly in CI (#232, #269; `examples/ai/llm-recorded`)
- [x] Learned dispatch at 10, 25 and 50 vehicles, with paired intervals and a null control (#248; `bench/dispatch-scale.ts`, see Phase 3 above)
- [ ] Shared viewing across machines and a phone: lag and recovery measured (planned; the clock and recovery are tested in one process and over a local relay)
- [ ] The layout editor tried by five people: task times, the worst problems fixed (planned; needs five testers)
- [x] Energy figures, load-plan timings and other defaults taken from published data, each cited, shown as ranges (#249, #251; docs/defaults.md)

### Wave 2: close the engineering gaps
- [x] More distributions: gamma, Weibull, beta, Erlang and empirical, in fitting too (#231)
- [x] Stacker cranes, cube-grid storage and tugger trains, checked against textbook cycle-time formulas: `openflow3d/equipment-extra` (experimental), with stacker cranes against Bozer–White single and dual command, cube-grid storage against a documented digging and robot-cycle model with throughput saturating in robots, and tugger trains against the milk-run round time, capacity, lead time and Little's law ([docs/equipment-extra.md](docs/equipment-extra.md)). In the background worker and pooled runs (`worker-extra.js`, `workerScriptFor`), `openflow3d batch` and `studio`, MCP `scenario_schema` (`file: "scenario-extra"`), energy (`EXTRA_ENERGY_FIGURES`) and pages with a proof or equipment records; the hosted viewers refuse them with a clear message. Not yet: the global `openflow3d.js` and `openflow3d-tools.js`, the editor palette, the in-page assistant's schema, capacity-curve workers, and pages combining them with cameras, a film or an operations file (no room in those scripts)
- [x] Submodels: scenario fragments with namespaced ids and ports; merging two people's edits with conflict reports (`openflow3d/compose`, #230)
- [x] A Sankey flow diagram fed from the event log (`flowSankey`, `<FlowSankey>`, #229)
- [x] System dynamics: a stock-and-flow solver on the same clock, able to drive arrivals or staffing (`openflow3d/sd`, #233)
- [x] Robot-arm move times from 6-axis kinematics with joint limits; trajectories exported as CSV (`openflow3d/kinematics`, #237)
- [x] Building import: IFC walls, columns and doors, and OpenUSD layouts; documented conversion routes for other CAD formats (`openflow3d/ifc`, #252; `openflow3d/usd/import`, experimental, and the routes in docs/import.md)
- [x] Animated OpenUSD export (time-sampled), frame-exact (`openflow3d/usd`, #244)
- [x] Path-traced stills and films for presentations; WebGPU tested on real hardware (`openflow3d/photoreal`, #258; WebGPU on an Apple M5, #180. The path tracer itself was tried on an Apple M5 on 30 December 2026; the three problems it found are fixed, docs/photoreal.md)
- [x] A Gaussian-splat backdrop of the real building, aligned to the layout (`openflow3d/splat`, #260)
- [x] Signed, tamper-evident model bundles, encrypted with a key sent separately, and a server-run mode that never ships the model (the docs say plainly that what runs in a browser can be inspected) (`openflow3d/bundle`, #242)
- [x] An optional assistant panel in the React kit that uses the existing tools, with the user's own model endpoint (`openflow3d/assistant`, #245)
- [x] Equipment records as Asset Administration Shell (JSON) and NGSI-LD, export and import (`openflow3d/interop`, #235)
- [x] A generic warehouse event-feed adapter (webhook, MQTT, CSV) that keeps the operations screens and forecasts on live state (`LiveSite`, #247)
- [x] Capacity curves of the building (throughput and cost against staffing and volume) for network-planning tools, and their demand forecasts read back (`openflow3d/network`, #238)
- [x] Synthetic data: segmentation masks, depth, and randomised lighting, materials and camera (`openflow3d/synth`, #241)
- [x] A local studio command (editor, runs and screens together) and a container image for batch replications (`openflow3d studio`, `openflow3d batch`, `Dockerfile`, #243)
- [x] OPC UA beyond PubSub: a gateway guide, or an optional client (`opcuaClient`, read-only, #254)

### Wave 3: a two-way twin
- [x] Plant emulation for virtual commissioning: the simulation serves sensors and takes motor and divert commands over Modbus TCP and OPC UA PubSub, in step with the controller's clock (`openflow3d/emulate`, experimental; docs/emulate.md)
  - [x] Modbus TCP server (FC 1-6, 15, 16; local only by default, allow-list, limits) and OPC UA PubSub JSON over MQTT; one bridge map for both directions
  - [x] Lockstep, real-time and scan-cycle clocks; sensor, jam and motor faults; JSON test cases with deadlines and a JUnit report (`openflow3d emulate --test`)
  - [ ] Tried against a soft PLC or bench PLC (planned; needs a soft PLC or bench PLC run. The emulator direction of the bench kit is ready: a controller program, `bench/plc/controller.st`, and a checklist, `bench/plc/emulate-bench.mjs` (connect, outputs follow inputs, divert, fault and jam stops and recoveries), tested in CI against a JavaScript copy of the program; see [bench/plc](bench/plc/README.md#emulator-direction). Not yet run in a real soft PLC)
- [x] Co-simulation: a step interface for other tools to drive or be driven by openflow3d (`openflow3d/cosim`, docs/cosim.md)
  - [x] A step interface on FMI 3.0 Co-Simulation lines: initialisation, `doStep` with early return, typed variables, saved states, terminate; a model description with its JSON Schema (`schema/cosim-model-v1.json`)
  - [x] openflow3d as a participant (`SimParticipant`): inputs and outputs bound to track speed, running and divert, equipment down, source rate, counts, photo-eyes, loads entering a track, stations, counters and KPIs; saved states replayed exactly from the seed; no engine change
  - [x] Jacobi and Gauss-Seidel masters with event-aware stepping and rollback (`CoSimulation`); checked against a closed-form tank, deterministic
  - [x] Line-delimited JSON-RPC over stdio and local TCP (127.0.0.1, size limits), `openflow3d cosim`; Python and plain-JS participants using only their standard libraries
  - [x] An FMI 3.0 modelDescription.xml writer (`modelDescriptionXml`, `openflow3d cosim --xml`)
  - [x] FMU import through a native FMU runtime: FMI 2.0 and 3.0 co-simulation FMUs as participants (`loadFmu`, `openflow3d/cosim/node`), through the optional peer koffi, only with `allowNativeCode: true`; run in the tests with FMUs compiled from C (`test/fixtures/fmu/`), not yet with an FMU exported by a modelling tool (`OPENFLOW3D_TEST_FMU` runs one)
  - [ ] FMU export (openflow3d packaged as a binary FMU): planned
- [~] Fleet write-back: VDA 5050 orders to simulated vehicles, then to a test fleet manager; off by default, dry run first, an allow-list, rate limits and a stop switch
  - [x] Simulated vehicles and a local test broker (`openflow3d/fleet-control`, experimental; docs/fleet-control.md): dry run by default, allow-list, geofence, rate limits, watchdog, stop switch, audit log, no retries; `openflow3d fleet-control` refuses `--live` without an explicit flag
  - [ ] A test fleet manager (planned; needs a test fleet manager, and the owner's yes before any real site)
- [x] Physics checks for single cells through co-simulation (flow stays physics-free)
  - [x] `ToppleCheck` / `toppleCheck`: a rule-of-thumb tip-over and slide check of boxes on a curve or at a divert (quasi-static rigid box, stated assumptions), as a participant with a recommended speed
  - [x] An example curve cell (`examples/cosim/`): 2 m/s tips the tall cartons, 1.5 m/s doesn't, and the recommendation fed back to the curve slows it only as much as each carton needs
- [x] Stock positions read from scanning or RFID exports into the stock view (`openflow3d/operations`, docs/stock-scan.md)
  - [x] Scan exports of robots, drones, RFID portals and handheld counts as CSV or JSON, with a mapping file: columns or dotted fields, location codes by a pattern (`{aisle}-{bay}-{level}-{position}`, or `{side}` and `{deep}`), day-first dates and time zones, confidence, pallet numbers, image references kept as text; rows that can't be placed left out with their line and why; earlier passes and pallets read twice dropped (`readStockScan`, `validateScanMap`)
  - [x] Against the book (the simulated site's stock, or a warehouse system's export): match, missing, unexpected, wrong item, quantity mismatch, empty but booked, occupied but booked empty, low confidence, not scanned; location, item and unit accuracy with their definitions written down; the exceptions ranked (`reconcileStock`, `checkStockScan`)
  - [x] `<StockScanView>` (filter by status, click a place for scan and book), `scanColors` and `scanMarkers` in 3D, an example page
  - [x] A what-if from the scanned stock, labelled as such (`adoptScan`, the option `startStock`)
  - [x] `openflow3d stock-scan` (`--book`, `--adopt`, `--json`) and the MCP tool `stock_scan`; an invented robot export with deliberate differences for the goods-to-person example

### Wave 4: around the code
- [x] A support policy, a training course built from the cookbook, and a short certification quiz: the support policy (docs/support.md, SECURITY.md, #255); ten lessons from a first scenario to the assistant tools, each with code that `check:docs` runs, an exercise and its checked answer (docs/course/); a 22-question quiz on the docs site, marked in the browser with nothing sent, whose key a test works out again from the engine and the docs (`test/course-quiz.test.ts`)
- [x] Signed npm releases with provenance, a software bill of materials, an OpenSSF Scorecard and a threat model: provenance, the SBOM and hardened workflows (#255; see "Release evidence" below), the Scorecard workflow with its badge and docs/threat-model.md are done. Some Scorecard checks (Branch-Protection, Code-Review) wait on repository settings that only the maintainer can change (docs/threat-model.md, "CI and the repository")
- [ ] Published benchmark and calibration results, a case study and a conference paper (planned; the dispatch and real-data studies and the assistant benchmark's results are in the repository, the rest waits for a pilot site)

### Wave 5: what really happened on the floor

*Why: a review of operational digital twins (December 2026) found that buyers want to see the movement and the figures they already record (location tags, area KPIs, building sensors) on the 3D floor, and compare them with the plan. openflow3d mirrors controllers, warehouse events, vehicles and cameras, but keeps no history of where things went and reads nothing from tracking systems or buildings.*

Order: tracks first (5.1 and 5.2 are one feature), then areas, then building systems. Each is experimental, in its own entry point or file, with no change to the scenario format.

- [x] 5.1 Tracks from a location system (1.1.0; in `openflow3d/tracks` and `openflow3d/tracks/three`, [docs/tracks.md](docs/tracks.md); replay with `attachTracks` and `TracksPlayer`): positions of people, forklifts, tuggers and carts from real-time location tags, read from a generic JSON message over MQTT or WebSocket and from the open omlox hub format, beside `LiveFleet`'s VDA 5050 vehicles; a mapping from tag ids to people and vehicles; a card per tag (status, kind, battery, last seen) with follow; tracks recorded to a file with a JSON Schema, replayed on the timeline, and checked for gaps, jumps and stale tags
- [x] 5.2 Paths and heat maps from tracks (1.1.0; in `openflow3d/tracks` and `openflow3d/tracks/three`; per area with `timeInAreas` in `openflow3d/areas`; the window slider is in the floor demo, `floor.html`): spaghetti diagrams and occupancy and dwell heat maps from recorded tracks over a chosen time window (a from–to range on the timeline), per tag, kind or area; distance travelled, waiting time and utilisation from movement; the same views from a simulation run, so planned and real flow can be shown side by side and compared with figures
- [x] 5.3 Areas with live figures (1.1.0; in `openflow3d/areas` and `openflow3d/areas/three`, [docs/areas.md](docs/areas.md); areas are drawn with their own tool and `AreasEditor`, beside the scenario's layout editor, since they are a file of their own): areas drawn on the plan (polygons, in a file with a JSON Schema), each with figures from any feed (OEE, scrap, yield, first-time pass, counts), coloured by the chosen figure, with a history chart, a "last updated" age and thresholds; time in each area from tracks (5.1)
- [x] 5.4 Building systems and rules (1.1.0; in `openflow3d/building` and `openflow3d/building/three`, [docs/building.md](docs/building.md)): door, heating and cooling, lighting and weather readings from MQTT or the controller bridges, shown in the 3D view; simple rules that join them over time ("a dock door open longer than n minutes while the heating runs") into alerts with an estimated energy cost from `openflow3d/energy`
- [x] 5.5 Layers and the building (1.1.0; in `openflow3d/layers`, [docs/layers.md](docs/layers.md); the surroundings are a ground image you supply): a bar of layers to switch on and off (equipment, areas, tracks, paths, heat maps, labels, warehouse and yard data), a see-through building mode (colour, solid, transparent), a distance-measuring tool, and the site placed at real coordinates with a simple surroundings layer

## Later and ideas

- [x] Live data connectors (WebSocket, MQTT) for true digital-twin mode: vehicles and VDA 5050 (`LiveFleet`, `connectMqtt`); conveyor and PLC states (`LiveConveyor`, `openflow3d/live`)
  - [x] A message format for PLC gateways and MQTT bridges, as a JSON Schema: equipment and station states with reasons, photo-eyes and zones, scans, diverter and sorter decisions, counters; a source, sequence number and timestamp on each (`schema/controller-states-v1.json`)
  - [x] A mapping file from a site's own tag names to scenario ids, positions, exits, state and fault codes (`schema/controller-map-v1.json`, `validateControllerMap`)
  - [x] Mirror mode: the model follows the plant (equipment down and up with the reason, loads put where sensors see them, routes as reported); shadow mode: alarms when a zone or a fault differs for too long, and throughput drift through `ShadowTwin`
  - [x] Order by sequence number per source; duplicates, late, malformed and unknown messages counted and kept with the reason, never thrown; size caps (`CONTROLLER_LIMITS`)
  - [x] Over `connectMqtt` or any callback (`live.handler()`, `live.feed()`); recorded streams replayed deterministically (`ControllerReplay`), an invented example site with five minutes of data, a replay script and a 3D example page
  - [x] Modbus TCP bridge (`openflow3d/live/node`, `ModbusPoller`): read-only (function codes 1 to 4), on `node:net` with no dependency; a bridge map (`schema/bridge-map-v1.json`) from registers, coils and inputs to tags, with bits, 16- and 32-bit integers and floats in any word order, scale, offset and state codes; changes only, plus a heartbeat; transaction ids, exceptions, timeouts, frames in pieces and reconnects with backoff; a simulated PLC that can misbehave (`SimulatedModbusPlc`)
  - [x] OPC UA PubSub bridge (`OpcUaPubSubBridge`): JSON NetworkMessages and DataSetMessages (Part 14), reversible and non-reversible, status codes, timestamps, delta frames and metadata, matched by publisher, writer group, dataset writer and field or node id, over `connectMqtt`; recorded messages to replay
  - [x] OPC UA client (`opcuaClient`, `OpcUaClientBridge`): the binary protocol (`opc.tcp`) on the optional peer dependency node-opcua, loaded only when used; read-only (browse, read, subscribe); subscriptions with publishing and sampling intervals and a queue per node; node ids with the namespace index or URI (`opcuaNode` in the bridge map); security None, Basic256Sha256 and the AES policies with Sign or SignAndEncrypt; anonymous, user name and password, or certificate identities passed by the host and never shown; reconnects from scratch with backoff; `opcuaBrowse` and `openflow3d opcua-browse` to list a server's nodes; a simulated OPC UA PLC (`SimulatedOpcUaPlc`)
  - [x] `openflow3d live-bridge`: runs a bridge into a model in shadow or mirror mode and prints the alarms, or writes the messages for `replay.mjs`; an example simulated PLC for the invented parcel hub with a palletizer cell (Modbus TCP, and OPC UA with `--opcua`)
- [x] Shared multiplayer viewing (`openflow3d/share`, experimental): only the shared state travels, never positions
  - `ShareSession`: one clock for everyone (kept by the presenter or the smallest id, offsets measured by ping, commands applied in order), late joiners seek to the shared time, drift steered back within 100 ms of playback without jumps
  - Presenter mode (others follow camera, view, selection, heat map, labels) and free mode; follow the presenter, bring everyone here, hand over; refuses a room with another scenario
  - `attachView` for a `FlowView`, with the other viewers as markers where they look; who is there in `peers`
  - Presenter lock: no one else takes over or ends presenting; hand-over keeps it
  - Transports: `broadcastChannelTransport`, `callbackTransport` (any WebSocket or app channel), `relayTransport` and the `openflow3d-share` relay (Node only, no dependencies, stores nothing, localhost by default, optional access token from a file or the environment)
  - Strict message checks and limits, dropped messages counted; `examples/browser/share.html`, docs/share.md
- [x] VR/XR walkthroughs (`openflow3d/xr`, experimental; tested against a fake WebXR device, not yet on a real headset)
  - [x] `enterXR` / `exitXR` on the view's own WebGL renderer, loaded on demand; `xrSupport` says plainly when WebXR is missing; WebGPU views refused with a clear message
  - [x] VR at eye height: teleport (controller or hand ray, comfort fade), snap turn, no smooth motion by default, life size or tabletop
  - [x] AR tabletop: the site on a real table, placed by hit testing or in front of the viewer
  - [x] Picking and an inspector panel as with the mouse; riding along in steps; a menu for play, pause, speed, scale, ride and exit
  - [x] The simulation's own clock in XR frames (same picture as `renderAt(t)`); the view restored exactly on exit or dispose
- [x] The site's cameras in the twin (`openflow3d/cameras`, experimental; docs/cameras.md; #253, #259): a cameras file beside the scenario, views through each camera, a grid of every camera, floor coverage and blind spots, the MCP tool `camera_coverage`, editing, XR and USD; sensitive cameras kept out of exports, pages, shared sessions and assistants unless the host allows them
  - [x] Live video (WHEP, HLS, MJPEG, recorded, or the host's own) with a Simulation, Live, Blend and Split switch, and lining a camera's real picture up with the twin (pose, lens and distortion, time offset)
  - [ ] Checked against a real IP camera (planned; needs an IP camera. The tests and the example use the twin's own picture as a stand-in)
- AI scenario assistant ("what happens if order volume doubles at 2 pm?"): the MCP server is done; more in v1.x above
- [x] Drag-and-drop layout editor (import from DXF and JSON layouts is done: `openflow3d import`): `openflow3d/editor`, experimental (docs/editor.md)
  - [x] The editor's model as plain TypeScript with no DOM (`LayoutModel`, `applyEdit`): edits as data, undo and redo, grid snapping, joining track ends, merges and diverts, problems tied to the item and field, export; load and export with no change gives an equal scenario for every example
  - [x] In the browser (`mountLayoutEditor`, `<LayoutEditor>` in `openflow3d/editor/react`): a FlowView in plan view under the plan, a palette of every node type, tracks drawn with straight runs and arcs, a properties panel from the scenario schema, keyboard use, and Run to play the edited layout in the same place
  - [x] A script of its own for pages without a bundler (`openflow3d-editor.js`, on top of `openflow3d.js`) and an offline example page (`examples/browser/editor.html`)
- [x] Energy and CO₂ model (`openflow3d/energy`, experimental; docs/energy.md)
  - A power model per kind of equipment: watts busy, driving, idle and on standby, joules per load, per metre and per lift; generic default figures, marked as assumptions, overridable by kind, node and part, and checked with errors that name the problem
  - A meter (`recordEnergy`) that reads what the engine records (states, busy time, distance driven and walked, tasks begun) and changes no result
  - kWh in all, by kind and by equipment, per load and per order line; a power curve with its peak; the share used while nothing was being done
  - Grid carbon intensity and price as one figure or 24 by hour of day: kg CO₂ and cost, in all and over time
  - Battery vehicles of an operations fleet paid for at the charger, with its efficiency, and not counted twice; a warning when the battery model and the vehicle figures differ by more than 2×
  - `openflow3d energy` (summary, `--json`, `--csv`), the MCP tool `energy_report`, and `replicateEnergy` / `compareEnergy` for the energy effect of a change
- [x] Release evidence: provenance, an SBOM, a security policy and hardened workflows
  - [x] npm provenance on every publish, with `id-token: write` on the publish job only; how to check it with `npm audit signatures` (SECURITY.md)
  - [x] A CycloneDX SBOM from `npm sbom` (`scripts/sbom.mjs`), checked to hold the package's runtime dependencies only, attached to each GitHub release and made in CI on every pull request
  - [x] SECURITY.md: supported versions, private reporting, response targets, disclosure policy and scope; docs/support.md: community support and what to include, no paid offering yet
  - [x] Workflow hardening: actions pinned to commit SHAs, read-only top-level permissions with writes per job, no `pull_request_target`; checked by `scripts/check-workflows.mjs`
  - [x] OpenSSF Scorecard (`.github/workflows/scorecard.yml`): on push to main, weekly and on branch-protection changes, SARIF to code scanning, results published for the README badge
  - [x] A threat model (docs/threat-model.md): each surface's assets, trust boundaries, STRIDE threats, the code and tests that mitigate them, and residual risks; a test checks every file it names exists

## Non-goals

- Rigid-body physics as the basis for material flow
- CAD-grade modelling or engineering drawings
- Replacing a full game engine
