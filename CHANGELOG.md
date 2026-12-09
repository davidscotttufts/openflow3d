# Changelog

All notable changes. Versions follow [semantic versioning](docs/api.md).

## Unreleased

- **Results change: loads keep their spacing on bends.** `curveSpacing` is now on by default: a load queueing on an arc or a corner stops the extra distance its corners need to keep `spacing` clear of the load ahead. Before, loads were spaced by distance along the path only, so on a bend neighbouring boxes overlapped by 0.5–7 cm a side (goods-to-person-failures' `out` in 2170 of 3600 half-second samples). Scenarios whose loads queue on bends now give different numbers. With seed 1 over one hour, fulfilment-centre goes from 2009 to 2045 order lines/h and from 74.3 to 96.4 s order cycle time, and goods-to-person-failures from 731 to 728 lines/h and from 724 to 757 s. Over seeds 1–5 each shift is within one standard deviation. The other examples are unchanged. `new Simulation({ curveSpacing: false })` (or the track option) gives the old behaviour.
- Standalone: view.js and mcp-app.js are 36 KiB smaller gzipped (no glTF loader, meshopt or Draco decoder: their scenes never have models). scene.js and openwop-viewer.js are over 6 KiB smaller (no Draco loader, no live-fleet renderer; serveEmbed only in scene.js).
- openflow3d.js: `inspectGltf`, `formatReport`, `writeGlb` and `boxMesh` now come from openflow3d-tools.js in no-bundler pages (load it after openflow3d.js). openflow3d.js is 6 KiB smaller gzipped. `glbProblem` and `FILE_UNITS` stay. npm is unchanged.
- Build: the size report shows each standalone bundle's headroom and warns within 2 KiB of a budget. Budgets are in `scripts/standalone-budgets.mjs`.
- **Scene links for every host:** `show_scenario` returns a link to the hosted viewer (`https://davidscotttufts.github.io/openflow3d/view.html#s1=…&v=…`) that opens the scenario with the real engine in any browser; the scenario rides in the URL fragment (deflated, base64url; 1.2 to 3.9 KB for the examples), which browsers never send to the site. Its text is now a summary, the link and one sentence that follows the client's declared MCP Apps support: the user sees the view (don't recreate it), or may not (give them the link, don't write an approximate 3D version). The scene stays in `structuredContent` for the view, no longer about 10 KB of JSON in the assistant's context. In Claude Desktop an assistant that saw only that JSON wrote its own three.js approximation. The viewer refuses oversized, malformed, newer-format and invalid links with a message each, caps unpacking at 1 MiB, refuses prototype keys, shows everything from the link as text, and notes a link made by another engine version. `npm run demo` writes `site/view.html`; the encoder and decoder are one module (`src/standalone/link.ts`).
- **MCP: a page file where the chat shows no 3D view.** Without MCP Apps support, `show_scenario`'s text now names `build_scene_page` for a local file that works offline, beside the viewer link (and instead of it when the scenario is too large for a link). The new `build_scene_page` tool writes `openflow3d build`'s self-contained page (the real engine, offline, about 1 MB) to `scenes/<name>.html` under the working folder and returns its path and a `resource_link`. It is the server's only write, fenced: a plain `scenes` folder only, links never followed, only its own `.html` pages replaced, at most 20 pages a session (`OPENFLOW3D_MCP_MAX_PAGES`).
- **Gallery view:** `view.openGallery()` shows the last thing clicked (`view.picked`: equipment, a person or vehicle, or a load) on its own in a dialog over the page, to rotate, pan and zoom, with a Reset view button; Escape, Close or a click outside closes it. Equipment is built afresh (as it is now), so batching doesn't matter. `on('pick', fn)` reports clicks; `openGallery({ kind, id, label })` opens any asset; `Gallery` is the dialog on its own. The showcase has a Gallery view button.
- **Ride along with people, vehicles and machines:** click a person, a forklift or AMR, a shuttle or a lift carriage (or call `view.selectRider(id)`), then the ride view (`setView('ride')`, or `view.ride(id)`) looks out through its eyes: a driver's seat on a forklift, a camera on the front of an AMR, a person's eyes, the deck of a shuttle. Its own body is hidden while riding. `view.riders` lists them (fleet vehicles, crew members, station and workstation operators, aisle shuttles and lifts), `view.rider` is the selected one, and `view.on('rider', fn)` reports changes. Renderers add their own with `riders` on the visual they return (`Rider`). The showcase's "Ride a tote" button is now "Ride along".
- **MCP Apps view:** a tool result that arrives before the host has answered `ui/initialize` waits for it (it used to mount at once), and a later result with a different scene replaces the view, disposing the old one (it used to be ignored); an error result clears the view.
- **Open orders from the releases:** "keeping up" counts open orders with the new `PickRelease.openOrders` (orders given to the release and not yet completed) instead of summing every counter ending in `.created`, so a counter of the user's own with such a name is no longer taken for orders.
- **MCP server says where its files are:** `instructions`, the `show_scenario` description and every `path` description name the working folder that paths resolve against, and the new read-only `list_scenarios` tool lists the valid scenario files there (paths only, capped: 200 listed, 2000 files, 8 levels, 4 MB a file; dot folders and `node_modules` skipped, links not followed). In a Claude Desktop test the assistant asked the user for a folder instead of calling `show_scenario`.
- **Walk view:** `setView('walk')` (key 4, a Walk button in the control bars and the showcase) puts you on the floor at eye height (1.6 m). Arrows or W, A, S, D walk and turn, Shift hurries, dragging looks around, and clicking the floor walks you there. Fixed equipment stops you and you slide along it; things overhead and floor markings don't. Add walls or columns to `view.walkWorld`; `view.walkTo({ x, z }, yaw)` puts you somewhere, and `view.walkKey(key, down)` drives it from pages with `keyboard: false`. `Walker` is the same thing without three.js, and `walk: { eyeHeight, radius, pace, step }` tunes it.
- **Sanity checks see order backlogs:** "keeping up" (`check_scenario`, `openflow3d check`, `sanityChecks`) now also watches open orders (created, not completed: waiting for release, released or being picked), crew tasks waiting for a person and trucks waiting in dock yards, not only loads in the system. Goods-to-person at 5000 orders/h (4974 created, 529 completed) used to pass; it now warns. `FlowMonitor.backlogs` holds the samples. The goods-to-person examples now warn too: their demand (700 orders/h) is above what they complete (about 500/h), so their open orders grow all run.
- **Scenario diff reports order:** `diffScenarios` and `diff_scenarios` report a change in the order of nodes, demand or failures (one change at the list's path, `order: true`, with the ids in order), since the engine steps equipment in list order: reversing goods-to-person's nodes changes lines picked per hour from 870 to 887 and used to show as no change. A value nested over 1000 levels deep is a clear error instead of a stack overflow.
- **MCP checks nested names and files:** unknown keys inside variants (`seed`), decision variables (`mni`, with "did you mean") and `costs` (a name that is no variable, or a choice of non-numbers) are tool errors, and two variants may not share a name (their results and provenance hashes merged). `diff_scenarios` validates both sides as scenarios, and a `path` must hold a scenario (`version` and `nodes`), so no tool returns the content of another `.json` file under the working directory. Count limits (`OPENFLOW3D_MCP_MAX_SEEDS`, `_RUNS`, `_POINTS`, `_ACTIONS`, `_TASKS`, `_DEPTH`) must be whole numbers; the request size is measured in bytes of UTF-8 and shown with decimals below 10 MB; a JSON-RPC batch gets a message saying batches are not supported.
- **Live data:** an MQTT subscription the broker refuses (SUBACK 0x80) is reported through `onStatus('error', …)` naming the topics, and when every topic is refused the connection closes and stops reconnecting (it used to report `open` and wait for ever). An MQTT string over 65535 bytes (topic, client id, user name, password) throws instead of writing a wrapped length; `mqttSubscribe` checks its packet id. `vda5050Report` needs a `serialNumber` (vehicles without one all became `"vehicle"`), and a battery charge outside 0–100 is shown as unknown in it and in `LiveFleet.report`.
- **Shadow mode checks names:** `forecast` refuses a counter nothing records (with "did you mean"), unknown options, repeated or fractional seeds and a scenario that is not an object (`forecast(null)` was a raw TypeError); `ShadowTwin.observe` and its `start` values refuse a name that is not a forecast counter, so a typo can no longer silence the twin. By default the forecast now also watches every counter a KPI reads, not only sinks (on the distribution centre that was only `reject.consumed`).
- **Data inputs:** `calibrate` refuses unknown options and target keys, repeated seeds, and holdout seeds that are also fit seeds. `startFromState` names a fractional or out-of-range `slot` (it threw "Converting circular structure to JSON") and refuses unknown load and vehicle keys. `readEventLog` refuses a timestamp too large to be a time (`1e400` gave Infinity), an OCEL event without `type` and a malformed relationship. `toXes` replaces characters XML 1.0 cannot hold with U+FFFD and keeps tabs and newlines as character references. `labelFaults(null)`, `idColour(1.5)` and a `cocoDataset` frame without a valid width or height are clear errors.
- **README figures:** a simulation step for 20,000 queueing loads is quoted as about 1.2 ms (the re-measured benchmark), and the bundle as about 300 KiB gzipped.
- **People: outfits and hairstyles.** Each build now carries four outfits (men: overalls, T-shirt, denim shirt, work jacket; women: T-shirt, overalls, white T-shirt, denim shirt) and four hairstyles (short cuts and an afro; ponytail, bob, braid, short), all MakeHuman CC0. `dnaOf` gives each person one of each (`outfit`, `hairStyle`), so no longer every man wears overalls. `human-male.glb` and `human-female.glb` grow to about 1.5 MB each.
- **README GIF:** four captioned shots of the showcase (the whole site, a mixed crew of people and humanoid robots at the pick stations, palletizing robot arms, trucks at the docks) instead of one view of the loop. 2.3 MB.
- **Humanoid robots:** `peopleSlot(base, { robots })` mixes humanoid robots into the crew and stations (`examples/assets/robot.glb`, CC0, an original design on the MakeHuman rig, in three accent colours). They play the people's Walk, Work and Idle clips at the same pace. `robotPicker(share)` spreads them evenly through the stations and crew instead of clustering them. The showcase makes 30% of its people robots.
- **Showcase packers** face their benches again (the people model faces +x; the bench code still turned it as the old worker).
- **Operators at ease:** with `animation.states`, a station's or workstation's operator who has no load in front stands upright with arms down (the `idle` clip) instead of holding the first frame of the work clip.
- **Columns out of truck bays:** `layoutProblems(sim, { structure })` takes the building's columns and walls and reports any standing in a truck bay (the doorway, the trailer's place, the leveler inside) or a vehicle lane. The showcase building moves a column that would stand in a dock door to the nearer jamb.
- **Pick stations:** in the fulfilment centre, each spur now ends half a metre short of its station and the exit starts half a metre past it, so the next tote waits beside the one being picked instead of inside it (`loadOverlaps` finds none at the stations).
- **Vehicle clearance:** `vehicleClashes(sim)` checks each vehicle's body (forks and carried load not counted; `FORKLIFT_BODY`, `AMR_BODY`) against loads, fixed equipment and other vehicles at an instant; `layoutProblems(sim)` names layout mistakes that make clashes certain (a forklift pickup whose pallets wait under the forklift, a lane through equipment). A test drives the distribution centre for an hour with no clash.
- **Forklifts back out:** a forklift that has just set a load down and leaves the way it came reverses out facing the load and turns once clear (2 m), instead of swinging its counterweight through the load. Positions and timing are unchanged.
- **Distribution centre:** finished pallets wait a fork's reach in front of the forklift stop (`place: [0, -1.1]`), not under it.
- **Palletizer placement:** `Palletizer.placement` is the case being placed now: since when, for how long and where it was picked. The showcase's robot arm uses it with inverse kinematics: it takes that case from the infeed, lifts it clear of the stack as it is, and sets it down in its own slot, turned as the pattern lays it.
- **Varied people:** a model slot can list `variants` (other builds with the same rig and clip names), with `variant(key)` choosing one and `vary(copy, key)` dressing each copy; `PreparedModel.copyFor(key)` places one. Stations and workstations key by their id, crew members by crew and index, so the same layout always shows the same people. `animation.states` picks a clip by what a person is doing (walking, working, idle), and crews now animate.
- **`peopleSlot(base)`** (openflow3d/three): the `operator` slot for the MakeHuman people below, with `dnaOf(key)`; the files are in examples/assets.
- **Showcase people:** one MakeHuman figure (CC0) with "DNA": two builds, four skins, three heights, hair and clothes shades, spread by a stable key; Idle, Walk and Work clips. They replace the low-poly worker.
- **Conveyor merges without touching:** merges stay collision-free with different load sizes on each approach, with loads wider than they are long, and with an approach turning up to 150° onto its exit (crossings are worked out per pair of sizes, #40, #46). Merges with three or more approaches no longer lock up in a ring (#53). A junction turning back more than 150°, and feeders whose belts overlap before the merge (within about 10° of each other), raise a warning that says how to fix the layout. A seeded fuzz of 60 random merges checks all this.
- **Merge policies:** `mergePolicy` on the track the others lead into chooses who goes first: `"first-come"` (the default, unchanged), `"alternate"` (turns in proportion to each feeder's `mergeWeight`) or `"priority"` (`mergePriority`). A saturated 0°/90° merge that used to give 190 loads to one feeder and 8 to the other gives 99 and 98 with `"alternate"`. In scenario files too (#48).
- **Fleet lockups:** fleets notice when no vehicle gets closer to its pickup or drop-off for `deadlockAfter` seconds, count it in `<id>.deadlocks` and raise a warning. With the default `reserve` traffic they untangle it with a PIBT rescue, switching to reservation with clear refuges if that locks up too, so a corridor with dead-end spurs no longer stays stuck (#32, #50). Opt-in `untangleAfter` does the same early on busy grids (`<id>.untangles`). A vehicle routes around a failed one (`<id>.detours`) or waits for its repair (`<id>.blockedByFailure`), and a pickup with no lane to a drop-off is counted in `<id>.unreachable` instead of throwing mid-run (#38).
- **Routing through stations:** routing by destination looks through stations (`Station.outlets()`, a way through a station costs 1000 hops), so loads go round a failed parallel station instead of becoming unreachable. `new Simulation({ routeThroughStations: false })` keeps the old routing. Setting `node.down` directly now re-plans cached routes, like `failures(sim).set` (#32, #40).
- **Warnings for likely mistakes:** `sim.warn()`, `sim.warnings` and the `warning` event report unknown destinations, a destination no exit leads to, failures scheduled in the past, NaN KPI values, lockups and more without stopping the run. Every piece of equipment, and core classes, warn about misspelt option names with a "did you mean" (#32, #39, #40, #41). A throwing event listener no longer stops the run.
- **Input checks everywhere:** equipment and core inputs are validated when built, with errors naming the node and field: every piece of equipment needs a string `id` (it used to be left out of `sim.nodes`), counts must be whole numbers, distributions for times and counts can't go below 0, and `run`/`advanceTo`/`seek` refuse NaN. `Path.arc()` refuses angles beyond ±3600° instead of running out of memory (#32, #38, #40, #52).
- **Equipment fixes:** storage aisles refuse loads too big for their slots (`aisle.fits(size)`, `<id>.oversize`); a workstation holding a source for an inbound order still picks from its other ports; `PickRelease` `every: 0` no longer hangs; `TruckDock` draws from its own stream with `streams: 'separate'`; failures keep a target down while any cause is (#32, #38, #40).
- **Fix (`Monitor`):** a `Monitor`, and so `FlowView` heat and bottleneck callouts, created on a simulation that had already run reported utilisation near 100%; it now measures from its creation. `metrics.ratePerHour` no longer counts events after `now` (#32).
- **Order release:** `aisleChoice: "rotate"` spreads retrievals over every aisle when their queues are equally short (the default, `"first"`, is unchanged). In the fulfilment centre it evens out the aisle lifts (#44). That entry first quoted order cycle time falling from 74 s to 58 s; re-measured over seeds 1–5 (one hour, curve spacing on), throughput and cycle time are unchanged within the noise: 2041 ± 52 vs 2024 ± 79 lines/h and 83.4 ± 11.8 vs 83.4 ± 7.8 s for `"first"` vs `"rotate"`. With curve spacing off they don't reproduce either (1996 ± 74 vs 1990 ± 14 lines/h, 77.4 ± 6.1 vs 81.0 ± 5.3 s).
- **Scenario checks and statistics:** `SCENARIO_LIMITS` bounds seeds, `dt`, durations (at most 30 days), warm-ups and sizes, and the JSON Schema matches. `replicateScenario`, `pairedComparison`, `capacitySweep` and the pool refuse duplicate seeds, which used to give `± 0` and a false "significant". New `staticChecks(spec)` (unreachable destinations, a coarse time step), run by `openflow3d check` and `run`. `streams: "shared" | "separate"` in scenarios, statistics, the CLI and MCP (#33, #34).
- **CLI:** one-line errors (`--debug` for the stack), seeds range-checked and distinct, `--duration` at most 30 days; `import` reports malformed layout entries and exits 1 when nothing valid is left; `assets inspect` sizes quantized models correctly; `assets optimize` checks its input and output and reports a failed gltfpack (#33, #37).
- **Security:** decision-variable paths, names and values, and MCP arguments, can no longer reach object prototypes (`__proto__`, `constructor`, `prototype`); a scenario with a `"__proto__"` key is invalid (#34).
- **MCP server limits:** per-call caps on duration, seeds, runs, points and actions; a wall-clock limit per call (`OPENFLOW3D_MCP_MAX_SECONDS`, 600 s) and a heap limit per worker; request size and depth limits; a cap on working tasks, and `tasks/list`. Scenario-reading tools run on a worker, so a hostile scenario can't block `ping`. Bad task arguments are refused at once (#34, #35, #42).
- **MCP results:** tools measure after the call's `warmup` (the scenario's view-only `warmup` no longer changes figures), `check_scenario` checks KPI names, and every result carries `provenance`. **`list_policies` now returns `{ policies }`** (#34, #42).
- **`openflow3d-env` limits:** environments run on a worker thread, with limits on wall-clock time per request (`OPENFLOW3D_ENV_MAX_SECONDS`, 600 s), heap, request size, nesting depth and open environments (256); bad lines get an error reply and the server keeps serving (#43, #49).
- **AI and data checks:** `ScenarioEnv`, the Python gym, `CmaEs`, `languageModelDecider` (`timeoutMs`; retries count against the call budget), learned policies (`.mlp` capped at 64 layers and 1,000,000 weights), `fleetAgents`, `crewAgents`, `fitDistribution`, `calibrate`, `startFromState`, `ShadowTwin` (bad readings skipped and counted) and the live VDA 5050 helpers check their input. `ReplayCursor` warns or throws when a replay stopped early or left decisions unused; `sim.on('end')` fires after each `run()` (#34, #42, #43, #50).
- **Renderer and UI checks:** `FlowView`, `<FlowScene>`, the React kit, USD export, strings files and model options throw clear errors for bad arguments instead of failing later. `useScenario` passes on every `Timeline` option, and `<FlowScene>` follows `timeline.seek()` (#31, #37).
- **Numbers in the reader's language:** `Strings.locale` formats KPI numbers with `Intl.NumberFormat`; pages made by `build` follow their `lang`, so a `de` page shows `1.234` (#37).
- **Embedding:** `connectScene` follows a reloaded frame (re-subscribes, refreshes `info`, new `onReady`) and checks command arguments before sending; scenes answer unknown or bad messages with an `error` (#31, #37).
- **USD export:** skinned meshes (people, robots) are exported in their current pose, not the bind pose; NaN geometry throws naming the mesh (#31, #37).
- **Accessibility:** pages made by `build` pass an axe-core audit in the test suite, with the scene in `<main>` and the controls in a `<header>` (#37).
- **WebGPU:** `createFlowView({ backend: 'auto' })` falls back to WebGL when the WebGPU renderer fails to start (#37).
- **Models:** `ModelSpec` options are validated (`checkModelOptions`), truncated or corrupt GLBs say so (`glbProblem`), and quantized models are sized correctly (`inspectGltf` with `{ meshoptDecoder }`) (#31, #33).
- **API tracking:** `api/signatures.json` records each export's type, and `npm run api -- --check` fails on a changed signature (#33).
- **Bundle budget:** the standalone `openflow3d.js` budget is now 300 KiB gzipped (was 285), for the traffic planner, truck wells and pallet stacks, with room for collision and height checks.
- **Pallets show what is on them:** a pallet lists its stack in `pallet.data.stack` (`PalletStack`: case count, case size, layer pattern, deck height): the palletizer writes it when it closes a pallet and the depalletizer counts it down case by case. `palletPattern()` gives the layer pattern for a case size. `LoadLayer.skip` leaves out loads another layer draws; the showcase draws each pallet as the wooden pallet and exactly the cases on it, so pallets shrink as they are emptied.
- **SKU labels (showcase):** totes near the camera carry a printed label with their real SKU and a barcode on all four sides (`examples/browser/labels.ts`, one instanced mesh and a 128-cell label atlas reused as the camera moves).
- **People face their work:** station and workstation operators turn to face the load area (they used to keep the model's own heading), and a crew member working at a station faces that station instead of the way they last walked.
- **Truck docks at dock height:** a docked trailer's floor is now level with the hall floor, as at a real loading dock: the hall floor stands `DOCK_HEIGHT` (1.2 m, about 48 in) above the yard, and trucks back down an 8% approach into a well in front of each door, with a dock face, bumpers, a vehicle restraint that hooks the trailer's rear impact guard, and a dock leveler whose lip rests on the trailer floor. Loads now move straight in and out at floor level (they used to climb a ramp to a trailer 1.2 m up). The floor and grid are left open over each well; a renderer can ask for an opening with `object.userData.floorCut`. `TRUCK_WELL` gives the well's size for drawing yards.
- **Fix (docs site):** images in the docs (the README's hero GIF on the docs home page) were broken; `docs/media` is now copied into the site and image paths are rewritten.
- **Showcase models:** the fulfilment centre now has open-licensed models: a new semi-truck (separate tractor and 13.6 m trailer), forklifts, Euro totes, wrapped pallets, cartons and workers who animate at the pack benches. A textured concrete floor and corrugated cladding, dock shelters and levelers, high-bay lights, pallet racking, packing benches, roll cages, carton flow racks, a stretch wrapper, pallet jacks and robot arms at the palletizers. Credits are in NOTICE and on the page; the demo models and textures now total 3.8 MB.
- **Random streams:** `sim.stream(name)` gives a named random stream that depends only on the seed and the name, so a policy drawing from it never shifts arrivals or failures (common random numbers); `Rng.getState()`/`setState()`, `Rng.derive()`, `streamSeed()`. Phase 0 of the v1.x AI roadmap; every existing run is unchanged.
- **Statistics:** `Stat` has `variance` and `stdev`, and `quantile(q)` when values are kept (`stat.keep()`, or `new Simulation({ keepSamples: true })`); `metrics.statNames()`.
- **Replications:** `replicateScenario` (KPI means with Student-t confidence intervals), `pairedComparison` (variant minus baseline, paired by seed), `summarizeResults` and `pairResults` for `ScenarioPool` results, `summarize`, `tCritical`. docs/statistics.md.
- **Shifting bottlenecks:** `ShiftingBottleneck` applies the active-period method (sampled) and reports each part's sole and shifting share of time as the bottleneck.
- **Packaging fixes:**
  - `sideEffects` now lists the modules that register policies, so bundlers no longer drop them. Before this, the shipped `worker.js` rejected every named policy, and bundled apps saw none.
  - New export `openflow3d/standalone/*` for the prebuilt scripts.
  - Third-party licence notices ship as `.LEGAL.txt` beside each standalone bundle.
  - Source maps carry their sources, and stale maps are removed from `dist/standalone`.
  - `engines` is now Node >= 20.16 (`nodeWorker` and `serveRuns` use `process.getBuiltinModule`, new in 20.16).
  - `tsx` is a dev dependency, so `npm run bench` works.
- **CLI:** numeric flags are checked, and unknown flags and invalid layer patterns are rejected with clear errors. Before this, `--duration abc` ran with every KPI at 0.
- **Docs:**
  - `docs/api.md` lists the `ai`, `data`, `synth` and `standalone/*` entry points, with their stability.
  - Imports fixed in statistics.md and capacity.md.
  - Re-measured performance figures.
  - Phase 0 ticked in the ROADMAP.
- **Trained dispatch vs the built-in rule:** `bench/dispatch.ts` trains `fleet.linear` weights with CMA-ES and compares them on 30 held-out seeds (101–130). On a two-way corridor they deliver +4.3 loads/h with reservation traffic (95% interval 2.2 to 6.4, about 6%) and +33.6 loads/h with PIBT traffic (20.0 to 47.2). On a one-way loop, where every trip is one lap, time in system falls by 3.1 s (−5.8 to −0.4) with reservation and 7.2 s (−12.4 to −2.0) with PIBT. All four are significant. Earlier figures (about twice the loads, +36.7/h) came from a built-in rule that locked up for good on most seeds; the lockup rescue (#32, #50) now gets it going again every time, so the rule is much stronger. See docs/learning.md.
- **PIBT fixes:**
  - Priorities now count rounds since a vehicle's last goal, so the order stays stable.
  - Two vehicles face to face for longer than `patience` fall back to the step-aside manoeuvre.
  - Vehicles waiting in a refuge keep their place.
  - These stop PIBT freezing on corridors, and it does better on grids.
- **PIBT traffic planner:** `traffic: "pibt"` on a fleet (options and scenario files) plans every stopped vehicle's next hop together, with pushing and backtracking. On an 8 × 6 grid over 20 seeds of an hour it delivered 1.8× (8 vehicles), 5.1× (16), 7.7× (24) and 4.1× (32) the loads of waypoint reservation, and no vehicle stood still for more than 4 s (`bench/pibt-grid.ts`). An earlier version said up to 22×: reservation used to lock up for good on crowded grids, and the lockup rescue (#32, #50) now untangles it, so the gap is smaller. The default stays `"reserve"`.
- **Lift and shuttle sequencing:** `StoragePolicy.lift` and `StoragePolicy.shuttle` decide what an idle lift or shuttle does next. They see what the built-in rule would do. The new policy `storage.outboundFirst` serves retrievals before storage.
- **Synthetic camera data (`openflow3d/synth`, new entry point):** `renderIdPass(view)` renders the current frame as an ID image (scene in black as occluder, each load in its own colour) and returns each visible load's area, box and COCO RLE mask; `cocoDataset` assembles frames into COCO; `regionsFromIds` and `idColour` run without WebGL. docs/synth.md.
- **Surrogates and training data:** `surrogateSearch` (Bayesian optimisation: a Gaussian process screens points and picks by expected improvement; every reported value is simulated; plug in other models with `fit`) and `fitGaussianProcess` in `openflow3d/ai`; `TrajectoryRecorder`, `faultIntervals` and `labelFaults` in `openflow3d/data`.
- **Live data (`openflow3d/data`, new entry point):**
  - **Event logs:** `eventLog`, `toOcel` (OCEL 2.0 JSON) and `toXes`. PM4Py reads both.
  - **Logs in:** `readEventLog` reads CSV or OCEL. `interarrivals` and `durations` pull samples from the events.
  - **Fitting:** `fitDistribution` covers exponential, normal, lognormal, uniform and triangular, ranked by AIC, each with a KS test.
  - **Calibration:** `calibrate` fits the whole system to observed KPIs with CMA-ES and reports holdout error.
  - **Observed state:** `startFromState` takes storage contents, loads on conveyors, vehicle positions and parts that are down. It uses two new methods, `Track.place` and `Fleet.placeVehicle`.
  - **Shadow mode:** `forecast` plus `ShadowTwin` (CUSUM drift alarms).
  - Docs: docs/data.md.
- **Fix:** a scenario load spec (palletizer `pallet`, depalletizer `make`) no longer overrides equipment defaults it does not set: a pallet given only `{ dest }` is again a 1.2 × 0.8 m load of kind "pallet".
- **MCP tasks, worker pool and 3D in the chat:** tool calls run on up to four worker threads, so long runs never block other calls; with the MCP tasks extension, long tools return a task (`tasks/get`, `tasks/cancel`), and `notifications/cancelled` stops a plain call's run. New tool `show_scenario` with an MCP Apps view (`ui://openflow3d/player.html`, `text/html;profile=mcp-app`): one self-contained page (new standalone bundle `mcp-app.js`, about 269 KiB gzipped) that plays the scene from the tool result.
- **Assistant tools (MCP v2):** new tools `check_scenario`, `explain_bottleneck`, `kpi_series`, `diff_scenarios`, `sweep_parameters`, `optimize`, `list_policies` and `agent_step` (stateless: the run is replayed from the seed and earlier choices). Every result carries `provenance` (engine version, scenario hash). The server answers the stateless 2026-07-28 spec (`server/discover`, per-request protocol versions, `resultType`) as well as `initialize`. In `openflow3d/ai`: `FlowMonitor` and `sanityChecks` (conservation, Little's law as an exact identity, backlog growth, dropped arrivals, utilisation and KPI ranges, sinks reached), `mmcReference` (Erlang C) and `diffScenarios`. `Simulation.loadsCreated`.
- **Optimisation (`openflow3d/ai`):** decision variables (`{ name, path, type, min, max, choices }`, paths like `nodes[id=pack].capacity`), `applyVariables`, `evaluateBatch` (every candidate over the same seeds: common random numbers, with summaries and per-seed values), `CmaEs` (separable CMA-ES with ask and tell, integers and choices) and `optimize` (budgeted, repeats skipped). `openflow3d-env` has an `evaluate` method and `openflow3d_gym.evaluate` calls it, for Optuna and pymoo. docs/optimisation.md.
- **Learning agents:** `ScenarioEnv` (`openflow3d/ai`) steps a scenario decision by decision for reinforcement learning: driven fleets, crews and order releases, choices as padded feature rows with a mask, counter-based rewards, exact repeats per seed. `openflow3d-env` serves it as JSON lines over stdio (many environments per process); the Python package `python/openflow3d-gym` wraps it as Gymnasium and PettingZoo environments (tested with `check_env` and `parallel_api_test` in CI). Learned policies `fleet|crew|release.linear` and `.mlp` (weighted sums and small ReLU networks over the same features) can be named in scenario files and run in workers; the validator now builds each policy, so bad parameters are reported. `modelDecider` plugs in ONNX Runtime or any other scorer. `buildScenario(sim, spec, { policy })` sets policy objects by equipment id. docs/learning.md.
- **People factors:** `Crew` options `shifts`, `breaks`, `fatigue`, `learning`, `skills` (with `CrewTask.needs` and `Station` `crewSkill`) and `walkGraph` (walk along waypoints and lanes); people can be on a `break` or `off`. All in scenario files too. Without them nothing changes.
- **Near misses:** `ProximityMonitor` counts people and vehicles coming within a radius (`<id>.nearMiss`, stat `<id>.closestApproach`, `events`) and people entering vehicle lanes (`<id>.laneEntries`), without changing the run.
- **View markers:** `FlowView.setMarkers(fn)` pins text to points in the scene; `openflow3d/ai` has `agentMarkers`, `decisionMarkers`, `nearMissMarkers` and `combineMarkers`.
- **Faster routes:** fleets and walking graphs find shortest paths with a heap (same routes, tested against the old search on 200 random graphs with ties).
- **Agents (`openflow3d/ai`, new entry point):** `fleetAgents` and `crewAgents` make every vehicle and person an agent with seeded attributes and its own policy; free agents propose and an arbiter grants (with no policies of their own, identical to the plain fleet or crew). `recordPolicy` logs every decision with an observation digest; `replayPolicy` replays a log exactly and throws `DivergenceError` when a run departs from it. `DecisionDriver` with `runDecisions` hands fleet `assign`, crew `chooseTask` and release `station` decisions to an outside decider (asynchronous answers are applied on the next step). `languageModelDecider` puts a language model behind it: bring your own `complete()`, cached by model and prompt for exact offline replay, call budgets, fallback to the built-in rule. A crew with a policy now offers waiting tasks to idle people every step. docs/agents.md. Phase 2 (first part) of the AI roadmap.
- **Decision policies:** fleets, crews, order release, storage aisles and sorters take an optional `policy` that replaces any of their decisions (which vehicle or person takes a task, drop-off, parking, right of way, which station or aisle, store and retrieve slots, chute). Each decision gets a read-only view and its own random stream. Named policies (`fleet.nearestLoad`, `crew.fifo`, `release.roundRobin`, …, with the built-in rules as `fleet.nearestIdle` and so on) can be chosen in scenario files (`"policy": "name"` or `{ name, params }`) and are validated; `registerPolicy`, `makePolicy`, `policyNames`; `Fleet.distanceTo`, `PickRelease.stationIds`. docs/policies.md. Phase 1 of the AI roadmap; runs without a policy are unchanged.
- **Return to origin:** `PickRelease` option `returnTo: 'origin'` (scenario `release.returnTo`) sends a picked tote back to the aisle it came from instead of clearing its destination, so several aisles can share one conveyor loop. The default, `'any'`, is unchanged.
- **Fulfilment centre example:** `examples/scenarios/fulfilment-centre.json` (from `fulfilment-centre.ts`): 8 shuttle aisles (96 shuttles, 16 lifts, over 6,000 totes) and 10 pick stations on one 130 m loop, plus a case hall with trucks, a depalletizer, a tilt-tray sorter, palletizers and forklifts.
- **New front page:** the live demo is now that fulfilment centre, with live figures, an aisle failure to try, bottleneck callouts and a capacity sweep that runs in Web Workers in the page. The goods-to-person demo moved to `goods-to-person.html`.
- **Fix (stress demo):** each loop's loads were listed back to front, so they passed through each other and the queueing work was skipped. They now keep their spacing; simulation time per frame is about ten times higher as a result (see docs/performance.md, which now says so). The page opens close in, says what it shows, and has Close up / Whole field buttons.
- README rewritten around what the engine is for and what it has been measured to do.
- **Showcase, second pass:** a warehouse building (walls with dock doors, columns, roof steel; walls on the camera's side hide themselves) with a toggle, semi-trucks at the docks (CC BY 4.0 model, credited in NOTICE), the sample detailed models, a guided tour, a what-if order rate, an orders-per-hour sparkline, links that reopen the same moment, camera and settings, an Orbit/Pan mouse mode (Shift + drag or Shift + two-finger move always pans), and a resolution setting.

## 1.0.0-rc.5

- **Conveyor graphs:** `conveyorGraph` turns loose conveyor pieces from a planning or CAD export (any order and direction, gaps, stubs) into runs with flow direction, joins, pruning, cycle cuts and rounded corners; `graphToScenario` makes a scenario of them.
- The no-bundler script's size budget is 285 KiB gzipped (was 270), for live data and layout import.
- **OpenUSD:** `exportUSDZ(scene)` writes the scene as USDZ for Omniverse, Quick Look, Blender and other USD tools (instances expanded with shared geometry, per-instance colours, PBR materials; passes `usdchecker`); `flattenForExport` for other exporters.
- **WebGPU:** `createFlowView({ backend: 'auto' | 'webgpu' | 'webgl' })` runs the view on three's WebGPURenderer where the browser has it; `view.backend` says which. docs/usd-webgpu.md.
- **Live data:** `LiveFleet` draws vehicles from live reports (eased motion, fault beacons, loads, stale and dropped vehicles); `vda5050Report` and `vda5050Topic` read VDA 5050 v2 `state` messages; `connectMqtt` (MQTT 3.1.1 over WebSocket, read-only, no dependencies) and `connectWebSocket` bring them in. docs/live.md.
- **Layout import:** `openflow3d import plan.dxf -o scenario.json` makes a runnable scenario from an ASCII DXF plan (conveyor centre lines by layer, joined pieces, side merges split into junctions, station blocks; units from `$INSUNITS`). In code: `dxfToLayout`, `parseDxf`, and `layoutToScenario` from a neutral `Layout` for any other source. docs/import.md.
- **Validation:** docs/validation.md compares the engine with closed-form queueing results (M/M/1, M/D/1, M/G/1, M/M/2 and a Jackson tandem; 20 seeds × 4,000 h, 95% CIs; all within 0.5%), generated by `scripts/validation.mjs`; CI runs shorter versions (`test/validation.test.ts`).
- **Buffer:** a first-in, first-out waiting area with no travel time, for abstract queues; `stat('<id>.wait')` and `meanLength()`.

## 1.0.0-rc.4

- **Walking operators:** `Crew` is a pool of people who walk (along aisles by default) to where work is and do it; the nearest free person goes, and waiting work is taken by priority, then age. A `Station` with `crew` waits for a person before processing (`<id>.operatorWait`) and is drawn without its own operator; the crew's people are drawn walking. Walking time and distance are reported (`<crew>.walkTime`, `.walkDistance`, `walkShare()`), and each person is a busy source (`<crew>/person/<i>`). Scenarios: a `crew` node and the station `crew` field.
- **Fix:** the scenario validator rejected the station fields `slotPitch`, `columns`, `operator` and `operatorAt` that the schema allows.
- **Phones and tablets:** FlowView `quality` ('auto' | 'high' | 'low'); 'auto' drops antialiasing, shadows and high-DPI pixels on small touch screens and low-memory devices. `KpiPanel` becomes a bottom sheet below 640 px (`sheet`), showing the first figure until opened.
- **Getting started:** a StackBlitz starter (`examples/starter`), a 5-minute tutorial and a guide for SimPy users in the docs.
- **Bottleneck callouts:** FlowView's `bottlenecks` option (and `setBottlenecks`) labels the busiest parts and fullest conveyors in 3D while they are above a threshold (moving average; default 85%, at most 3), e.g. "lift 1 · 92% busy". `view.bottlenecks` lists them; `HeatLayer.anchor(id)` gives their positions. Scene pages: `openflow3d build --bottlenecks`. New string `bottleneck` for translations.
- **MCP server:** `openflow3d-mcp` (stdio) gives AI assistants `scenario_schema`, `validate_scenario`, `run_scenario`, `compare_scenarios` and `capacity_sweep`. See docs/ai.md.
- **Utilisation report:** `utilisationReport(sim, from?)` ranks every busy-reporting part (stations, shuttles, lifts, workstations, vehicles, sorters…) by busy share since a `markBusy(sim)` mark; `busyTotals(sim)` gives the raw seconds.
- **Capacity sweeps:** `capacitySweep({ loads, seeds, run })` runs a model at a range of offered loads and seeds (in parallel when `run` uses a `ScenarioPool`), and returns each point's throughput spread, utilisation and busiest resource, the knee, the capacity and the binding resource. `CapacityCurve` in `openflow3d/react` draws it, with a data table. See docs/capacity.md.
- **Camera:** `FlowView.setCamera(position, target)` places the 3D camera; `frameAll()` now fits the layout to the view's aspect instead of a bounding sphere. The capture example takes `--cam x,y,z,tx,ty,tz`.

## 1.0.0-rc.3

Geometry fixes, so nothing floats, stands inside equipment or passes through anything else, found by checking a full site for overlaps:
- **Collision module:** `CollisionWorld` (a floor grid with exact tests behind it) for placement and clearance checks. It handles oriented boxes against each other (separating axes, with heading and pitch), upright cylinders (people, legs), points and segments. It is deterministic and has no dynamics. `simulationWorld(sim)` holds a simulation's equipment as collision bodies; `loadOverlaps(sim)` lists loads that overlap right now.
- **Conveyor junctions:**
  - A track takes a load only when it has room for the whole load, plus whatever it needs to clear a divert or merge at its start (`junctionClear`).
  - Near the end, a load moves only where it is clear in 3D of the loads at the start of the exits.
  - Approaches to a merge whose paths cross take turns through the crossing (`mergeEntry`), so they can't deadlock.
  - Throughput at tight merges and diverts can drop a little, and a conveyor holds up to one load fewer.
- **Truck dock:** loads are packed inside the trailer by their own size: across, then up, then deeper. A truck never carries more than fits (`fits`). There is a new `trailer` size option.
- **Palletizer:** the layer pattern follows the case size; if `perLayer` cases don't fit on one layer, the stack gets more layers.
- **Station:**
  - `columns` lays a buffer out in a grid.
  - `operator: "none"` makes a machine, drawn closed with no person.
  - `operatorAt` places the operator.
  - Workstations take `operatorAt` too.
- **Fleets:**
  - Waiting loads at a pickup queue by their own lengths.
  - Pickups and drop-offs take `place` (where loads wait or go down, off the waypoint and the lane), and pickups take `queueHeading`. A vehicle turns to face the place while loading or unloading.
  - `carry` sets where a carried load sits, e.g. on a forklift's forks.
  - Fix: a fleet could deadlock when an idle vehicle stood on a pickup waypoint whose loads were already promised to vehicles it blocked. Now the idle vehicle takes over the job (`<fleet>.handovers`). Idle vehicles leave pickup and drop-off waypoints, and moving one aside prefers other waypoints.
- **Storage fix:** in double-deep aisles, retrievals leave free deep slots behind front loads, which can't be reached. A level could then look full, and an aisle could stop storing with room left. Now an idle shuttle on a level with no reachable free slot pushes a front load back into the deep slot behind it (`<aisle>.compactions`).
- **Sorter inducts:** a `place` option holds waiting loads beside the loop, at the end of the feed, instead of on the loop where loaded carriers pass through them.
- **Truck docks:**
  - Loads move in and out through the door instead of jumping: outbound loads from where they were handed over to their place in the trailer, and inbound loads over the ramp to `unloadTo`. `isMoving(load)` says when a load is on its way.
  - An outbound truck leaves only once every load is in place.
  - Drawing: a shutter closes the door when no truck is there; a ramp replaces the leveller plate, which shared its top with the trailer floor and flickered; the door is tall enough for the trailer.
- **Fleets:** pallets waiting for forklifts stand on the floor rather than at AMR deck height. A vehicle hands its load on before letting go of it, so the next holder can see where it was.
- **Stations:** a load keeps its position from arrival until it leaves, so loads no longer shuffle along a grid as others leave. A station at floor level (below 0.1 m) is drawn as a marked floor area, such as a pallet buffer, with no table or machine housing, and has no table in the collision world.
- **Conveyor model slots:** `track.roller` (real size, stretched across the bed only) and `track.support` (both legs in one model) replace the plain rollers and legs.
- **Multi-load lifts fit their loads:** a lift carrying several loads has a carriage (and masts) long enough for them, loads 0.65 m apart. Its front edge stays by the front queues; the in-rack buffers and shuttle hand-over move back to make room (new `liftX`, `liftHalf`, `bufferX`; `handoverX` and the minimum `frontLength` grow). One-load lifts are unchanged.
- **Better built-in conveyors:** round rollers that form the running surface (the bed sits below them), and H-frame supports with foot plates and cross braces.
- **Rollers follow inclines:** rollers lie in the slope of a rising or falling conveyor instead of staying level.
- **FlowView `renderWith(fn)`:** replaces the plain render step, e.g. with an EffectComposer for ambient occlusion; `fn` gets the renderer, scene and the camera in use.
- **Workstation fix:** a port counts finished loads still waiting for room downstream, so it no longer takes more than its capacity. Those loads stay in their port's slots.
- **Fix: failures of whole nodes are announced.** Failing or repairing a node that handles its own failures (a `Workstation`, for example) now emits `availability` and counts `failures`/`repairs`, like other targets, so hosts can move work to other stations.
- **Warm-up:** `FlowView`'s `startAt` runs the model forward before the first frame, so a view opens on a working system instead of an empty one. Scenarios take `warmup` (seconds), which the offline scene pages use; capture mode still starts at 0.
- **Vertical lift:** `VerticalLift` is a carriage lift between conveyor levels. Loads wait at a level's `LiftInlet` (connect tracks to `lift.inlet(k)`); the carriage fetches the longest-waiting ones (1–3 at a time when they leave at the same level), travels with trapezoid motion and hands them to the outlet nearest `load.dest`, unless `route` decides. It reports busy time, queue lengths and `<id>.moved`. `verticalLiftRenderer` draws the mast and carriage; the `lift.vertical` model slot replaces the mast.
- **Collision world:** `simulationWorld` includes palletizer and depalletizer frame posts, and its `vehicles` option sizes a fleet's lane strips to its vehicles.
- **Conveyor supports:**
  - Track `supports`: `"legs"` (the default), `"hangers"` up to the view's `ceiling` (default 6 m), or `"none"`.
  - Legs that would hit a lower belt, a table, an operator or a vehicle lane are moved along the belt, or left out.
- **Scenario files:** they accept the new options (`supports`, `columns`, `slotPitch`, `operator`, `operatorAt`, `trailer`, `carry`, `place`, `queueHeading`, induct `place`, dock `unloadTo`).

## 1.0.0-rc.2

Engine gaps found while building a full goods-to-person site on 1.0.0-rc.1:
- **Multi-load lifts:** `StorageAisle` `liftLoads`. A lift carries several loads per trip, dropping them level by level on the way in and collecting from several levels on the way out. The default of 1 leaves results unchanged.
- **Workstation failures:** a `Workstation` can now be a failure target, through the new `Failable` hook (`setDown`), which other non-node equipment can use too.
- **Holding a source:** `Workstation` `holdSource` and `maxHold` keep a source load while an order that needs it is on its way.
- **Hourly rates:** sorter, dock, palletizer and workstation counters are recorded with timestamps, so `ratePerHour` works on them. Counts are unchanged. `Metrics.mark` takes an optional count.

## 1.0.0-rc.1

Release candidate for the first stable release.

- **Stable API:** the public API is frozen and listed in `api/exports.json`, and CI checks it. The policy is in [docs/api.md](docs/api.md).
- **Accessibility:**
  - Keyboard control of the view.
  - A screen-reader summary (`view.summary()`, the S key) and announcements through a live region.
  - Reduced motion: follows `prefers-reduced-motion`; no autoplay and no camera easing.
  - Named, focusable canvas; `aria-pressed` on toggle buttons.
- **Translatable text:** every word the view, the standalone page and the React UI show is in `Strings` (`strings` option). For built pages, use `openflow3d build --strings strings.json`; a `lang` key sets the page language.
- **Docs site and gallery:** `npm run docs` builds `site/docs/` from the Markdown docs, plus a gallery of the examples.
- **Contribution guide.**

## 0.9.0

- **Profiling:** a profiling overlay and `view.stats`.
- **Static batching:** static equipment is batched by material within 40 m cells; draw calls went from 1,974 to 261 at 20,000 loads.
- **Worker runs:** `openflow3d/worker` adds `ScenarioPool` for headless runs in Web Workers.
- **Changed results:** fleet standoffs now resolve by priority and by stepping into a refuge, and loads are served oldest first. This fixed a head-on deadlock.

## 0.8.0

- **New equipment:** loop sorters, workstations with paired ports, fleets (AMR, AGV, forklift), palletizers and depalletizers, truck docks, roller and belt conveyors, and spirals.
- **Extension hooks** for custom equipment: `outlets()`, `busyTimes()` and failable parts.

## 0.7.0

- **Embedding:** the `of3d:1` embed protocol (`connectScene`, `serveEmbed`).
- **OpenWOP:** the viewer plugin (`build --target openwop-plugin`).
- **GPU capture:** `capture.mjs --gpu`.

## 0.6.0

- **Seekable timelines:** a seekable `Timeline` with checkpoints.
- **Capture contract:** `window.render(t)`.
- **Offline pages:** `openflow3d build` writes a single offline HTML page.

## 0.5.0

- **Models:** glTF/GLB model slots with LOD and meshopt.
- **Animation** driven by simulation time.
- **Lighting presets.**
- **Asset tools:** asset inspection and GLB writing.

## 0.4.0

- **Scenarios:** the scenario JSON format with validation and a schema.
- **Demand and failures:** order streams and failure injection.
- **Analysis:** heat maps, A/B comparison and CSV export.

## 0.3.0

- **React:** `<OpenFlowView>` and the UI kit for React 18 and 19, plus an optional react-three-fiber adapter.

## 0.2.0

- **Rendering:** the three.js renderer, with instanced loads, picking, the follow camera, and orbit, plan and ride views.

## 0.1.0

- **Simulation engine:** a deterministic, fixed-step engine with tracks, stations and storage aisles with shuttles and lifts.
