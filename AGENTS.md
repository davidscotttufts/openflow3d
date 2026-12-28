# AGENTS.md

Instructions for coding agents (Claude Code, Codex, Copilot, Cursor and others) working in this
repository. People are welcome to read it too; the human-facing guide is
[docs/agents-harness.md](docs/agents-harness.md).

## What this is

openflow3d is a deterministic, interactive 3D material-flow simulation for the browser and Node:
conveyors, storage aisles with shuttles and lifts, sorters, workstations, fleets (AMRs, AGVs,
forklifts), docks, palletizers and walking crews. A plant is described as **scenario JSON**
(`schema/scenario-v1.json`), simulated headless or in a Web Worker, and drawn with three.js. The
same scenario and seed always give the same run.

The npm package is `openflow3d` (`@latest` is 1.5.1; 1.0.0 was the first stable release). It ships four binaries:

| Binary | File | What it does |
|---|---|---|
| `openflow3d` | `bin/openflow3d.mjs` | `validate`, `check` (validate + run + sanity checks), `run`, `compare`, `prove` and `verify` (the evidence for a scenario's figures, see docs/proof.md), `size` (stations for a demand), `equip` (set nodes from OpenEBF equipment records), `schema`, `build` (one self-contained HTML page), `import` (DXF → scenario; `--list-layers`), `assets inspect`, `assets optimize`, `models add` (write a models.json entry), `deliver` (rehandles of a multi-stop delivery load plan, see docs/delivery.md), `energy` (electricity and CO₂ of a run, see docs/energy.md), `live-bridge` (read a PLC over Modbus TCP, OPC UA PubSub or the OPC UA client into controller messages, see docs/live-bridges.md), `opcua-browse` (list an OPC UA server's nodes), `compose` (one scenario from fragment files with ports) and `merge` (three-way merge of two edits of a scenario), see docs/compose.md; `export-aas`, `export-ngsi-ld`, `import-aas`, `import-ngsi-ld` (equipment records as AAS and NGSI-LD, see docs/interop.md); `capacity` and `plan-capacity` (capacity curves for network planning and staffing from a forecast, see docs/network.md); `bundle keys|create|verify|open` (signed, optionally encrypted model bundles; `build --bundle` makes a page that asks for the key, see docs/bundles.md); `studio` (a local web app over a folder: editor, runs, 3D view, replications, saving; 127.0.0.1 with a session token, server in `bin/studio.mjs`, page in `bin/studio/`), `batch` (a jobs file of scenarios and seeds on worker threads, results as JSON and CSV; `bin/batch.mjs`, runs in `bin/jobs-run.mjs`; the `Dockerfile` runs it in a container; see docs/studio.md); `fleet-control` (a fleet's decisions as VDA 5050 orders; dry run unless `--live --i-understand-this-moves-real-vehicles`, see docs/fleet-control.md); `emulate` (the model plays the plant for control code under test, see docs/emulate.md); `cosim` (serve a scenario as a co-simulation participant over stdio or local TCP, or write its FMI 3.0 modelDescription.xml, see docs/cosim.md); `import-operations`, `forecast-trucks`, `plan-actual`, `handover`, `work-by-hour`, `try-changes`, `why-late`, `delay-impact`, `find-problems`, `maintenance` (a site with its operations file, see docs/operations.md) and `stock-scan` (a scan export against the book, see docs/stock-scan.md); `usd` (`--animate`: a stretch of a run as animated OpenUSD, see docs/usd-webgpu.md); `import-ifc` (a building model as a plan and backdrop, see docs/ifc.md); `import-usd` (an OpenUSD layout as a plan, nodes and backdrop, see docs/usd-webgpu.md). `node bin/openflow3d.mjs --help` lists every command with its options |
| `openflow3d-mcp` | `bin/openflow3d-mcp.mjs` | MCP server (stdio): schema, validate, run, compare, sweeps, checks, optimise, `agent_step` |
| `openflow3d-env` | `bin/openflow3d-env.mjs` | JSON-lines environment server for reinforcement learning (used by `python/openflow3d-gym`) |
| `openflow3d-share` | `bin/openflow3d-share.mjs` (server in `bin/share-relay.mjs`) | Relay for shared viewing (`openflow3d/share`, docs/share.md): Server-Sent Events and POST, Node standard library only, listens on 127.0.0.1 |

All four run the **built** library in `dist/`, so run `npm run build` before using them from a clone.

## Repository layout

| Path | Contents |
|---|---|
| `src/core/` | Engine: `simulation.ts`, `rng.ts`, tracks and paths, `equipment/` (one file per equipment type), policies, metrics, failures. No DOM, no three.js |
| `src/scenario/` | Scenario spec (`spec.ts`), validator (`validate.ts`), JSON Schema source (`schema.ts`), builder (`build.ts`), DXF/layout import (`layout.ts`, `graph.ts`), replications, sweeps, comparisons |
| `src/three/` | three.js renderer: `view.ts` (`FlowView`), `models.ts` (model slots, `MODEL_SLOTS`), `people.ts`, lighting, heat maps, USD export, WebGPU |
| `src/react/`, `src/r3f/` | React component and react-three-fiber scene |
| `src/ai/` | Agents, recording/replay, outside deciders, language-model decider, `ScenarioEnv`, optimiser, surrogate, sanity checks |
| `src/data/` | Event logs (XES/OCEL), distribution fitting, calibration, shadow mode |
| `src/assets/` | `inspectGltf`, `writeGlb`, `boxMesh` (no three.js) |
| `src/cinema/` | films of a simulation (`openflow3d/cinema`, experimental): camera paths, docking trucks, cutaway, yard and hall, people, sky, look, themes and model files by key, cinema scripts. `script.ts`, `theme.ts`, `look.ts` and `physical.ts` (a shot's physical camera and its optics) hold no three.js (the CLI loads them). Everything is a pure function of t: never add up frame times. docs/cinema.md |
| `src/operations/` | how a site is run (`openflow3d/operations`, experimental): booked trucks (`dock-door.ts`, a `TruckDock` through its protected hooks), yards, pick areas, shipping plans, fleets with drivers and batteries (`managed-fleet.ts`, a `Fleet` through its protected hooks), and their file beside the scenario; `LiveSite` (`live-site.ts`, with `wms-*.ts`) keeps a site current from a warehouse event feed (docs/live-site.md). Only `three.ts` (`openflow3d/operations/three`) imports three.js. New operations features go here, not in the scenario format. docs/operations.md |
| `src/photoreal/` | path-traced stills and films (`openflow3d/photoreal`, experimental) through the optional peer three-gpu-pathtracer, loaded only by `load.ts` with import() when a render starts (never statically, never in a page script). `options.ts` (checks and frame times) holds no three.js; `trace.ts` copies the scene for the path tracer (instanced meshes baked, people posed, the source untouched); `surfaces.ts` is the surface table; `engine.ts` wraps the path tracer. Frame k of a film is `start + k / fps`, computed from k. docs/photoreal.md |
| `src/editor/` | the layout editor (`openflow3d/editor`, experimental): `model.ts` and `edits.ts` hold the state, edits, undo and redo with no DOM (tested in Node); `three.ts` (`openflow3d/editor/three`) is the page part over a `FlowView`; `react/` the component. Its no-bundler script is `openflow3d-editor.js`. docs/editor.md |
| `src/energy/` | electricity and CO₂ of a run (`openflow3d/energy`, experimental): the model and default figures (`model.ts`), the meter that reads the engine step by step (`meter.ts`), runs and comparisons (`run.ts`). It only reads: no simulation result changes. docs/energy.md |
| `src/fleet-control/` | fleet write-back (`openflow3d/fleet-control`, experimental): `FleetController` (the only thing that publishes VDA 5050 orders and instant actions; every guard, the audit log, the stop switch), `FleetOrderBridge` (a `Fleet`'s decisions to orders), `SimulatedVda5050Vehicle` and `MemoryBroker` (for tests and examples), `connectVda5050Mqtt` (MQTT over WebSocket that can publish). Browser-safe, no Node modules. Never let a change weaken a guard or the off-by-default rule without a test. docs/fleet-control.md |
| `src/live/` | live controller data (`openflow3d/live`, experimental): `LiveConveyor` drives (mirror) or checks (shadow) conveyors, machines and stations from PLC gateway messages, a mapping file from tag names to scenario ids, recordings and `ControllerReplay`. No three.js. docs/live-conveyor.md. `node/` (`openflow3d/live/node`, Node only) holds the controller-protocol bridges: a read-only Modbus TCP poller on `node:net` (fetched at run time, never imported statically), an OPC UA PubSub JSON bridge over `connectMqtt`, a read-only OPC UA client on the optional peer dependency node-opcua (a devDependency here; loaded with a dynamic `import()` only when a client starts, never imported statically), the bridge map and simulated PLCs, and (`feeds.ts`) a webhook receiver on `node:http` and a CSV drop folder watcher for `LiveSite`; never import it from a page script. docs/live-bridges.md |
| `src/compose/` | scenarios from fragments (`openflow3d/compose`, experimental): fragment and site files with ports (`spec.ts`, `schema.ts`), `composeScenario` (`compose.ts`; placing and renaming in `transform.ts`), and `mergeScenarios` (`merge.ts`), a three-way merge of scenario JSON. No DOM. The scenario format is unchanged. docs/compose.md |
| `src/project/` | the project manifest (`openflow3d/project`, experimental): one `project.json` that names the scenario and every side file by relative path and kind (`spec.ts`, `schema.ts` → `schema/project-v1.json`), the path and URL rules (`path.ts`: relative, inside the folder, no credentials), `validateProject` and `projectFiles` (`validate.ts`), and `checkProject` (`check.ts`), which runs each kind's own validator on what the caller's `read` gives. No DOM, no three.js, and it never opens a file or URL itself. A side file's contents are its own format's business: keep the manifest to path and kind. docs/project.md |
| `src/library/` | bricks and libraries (`openflow3d/library`, experimental): a brick is a compose fragment with parameters, typed ports and model references (`spec.ts`, `schema.ts` → `schema/library-v1.json`); its checks and `instantiateBrick` (`brick.ts`; `${param}` and `bind` pointers in `template.ts`, expressions through the parser in `src/sd/expr.ts`, never eval); libraries read through the caller's `read` (`library.ts`); the placement solver (`solver.ts`: `place`, `nearestSnap`, `applyPlacement`, pure functions that edit a compose site); a library in a signed bundle (`bundle.ts`, on `src/bundle/`, no crypto of its own); path and URL rules (`ref.ts`). No DOM, no three.js, in no page bundle; it opens no file or URL. Models are references, never bytes. No code of a brick runs. The scenario and compose formats are unchanged. docs/library.md |
| `src/rig/` | rigs (`openflow3d/rig`, experimental): a file beside a model that says which named parts move and what drives them. The file, its limits and schema (`spec.ts`, `schema.ts` → `schema/rig-v1.json`), the checks (`validate.ts`: errors in `validateRig`, warnings in `rigWarnings`), parts against a model's node names (`parts.ts`, `checkRig`), drivers (`driver.ts`), and `evaluateRig` (`evaluate.ts`), a pure function of the rig, the time and the signals: never keep state between calls. `signals.ts` reads equipment state the core already offers (it imports `src/core`, read only: a signal the engine has no figure for is listed in docs/rig.md, not added to the core). No three.js except `three.ts` (`openflow3d/rig/three`: `applyRig`, `restoreRig`), which is in no page script. docs/rig.md |
| `src/sd/` | system dynamics (`openflow3d/sd`, experimental): the expression parser (`expr.ts`, never eval), the model file's checks and compilation (`model.ts`, `schema.ts` → `schema/sd-v1.json`), Euler and RK4 (`solver.ts`), and `attachSd` (`couple.ts`), which syncs a model with a simulation and sets sources' rates and crews' headcounts. docs/system-dynamics.md |
| `src/network/` | capacity curves for network planning (`openflow3d/network`, experimental): the curve over volume × staffing (`curve.ts`), demand generators and their scaling (`demand.ts`), the facility capacity file in JSON and CSV (`format.ts`, schema in `schema.ts`), forecasts and `planCapacity` (`forecast.ts`), workers (`workers.ts`, and `worker.ts`, the script, `openflow3d/network/worker`). Reads results only: no simulation changes. docs/network.md |
| `src/interop/` | equipment records as an AAS environment (`aas.ts`) and NGSI-LD entities (`ngsi-ld.ts`), and back, with structure checks (`openflow3d/interop`, experimental). No DOM; reads `src/scenario/equipment.ts`, changes no result. docs/interop.md |
| `src/bundle/` | signed model bundles (`openflow3d/bundle`, experimental): the file format and its checks (`format.ts`), WebCrypto only (`crypto.ts`: Ed25519, AES-256-GCM, PBKDF2-SHA256), keys, `createBundle` and `openBundle`. `open.ts` and `format.ts` hold no engine code: the page lock screen (`src/standalone/bundle-unlock.ts`, `bundle-page.js`) uses them alone. The CLI part is `bin/bundle-cli.mjs`; the server-run example is `examples/server-run/`. docs/bundles.md |
| `src/emulate/` | plant emulation for virtual commissioning (`openflow3d/emulate`, Node only, experimental): `PlantEmulator` takes over the conveyors, diverters and stations a bridge map's `emulate` section names, serves sensors and accepts commands; `ModbusEmulatorServer` (on `node:net`, fetched at run time), `MqttEmulatorLink`, faults, test cases and JUnit XML. Uses the opt-in `Track.hold` hook. Never import it from a page script. docs/emulate.md |
| `src/splat/` | a captured Gaussian splat as a backdrop in a `FlowView` (`openflow3d/splat`, experimental). `align.ts` (point-pair solver), `sidecar.ts` (the alignment file and its schema), `data.ts` (.ply/.splat readers, the invented test hall) and `select.ts` (crop and caps) hold no three.js. `backdrop.ts` adds it to the view's scene, never to its equipment, with raycasts switched off. The optional peer @sparkjsdev/spark is loaded only by `load.ts` with import() (never statically, never in a page script). docs/splat.md |
| `src/assistant/` | the assistant panel (`openflow3d/assistant`, experimental): `assistant.ts` is the tool-calling loop over the host's `chat` function (no DOM, no SDK, no key), `tools.ts` the MCP server's simulation tools without node:fs (kept equal to them by test/assistant-tools.test.ts), `worker.ts` the tools in a worker; `react/` has `<AssistantPanel>`. Example adapters and a key-holding proxy are in `examples/assistant/`. docs/assistant.md |
| `src/cosim/` | co-simulation (`openflow3d/cosim`, experimental): the model description (`model.ts`), the participant interface and base class (`participant.ts`), openflow3d as a participant driving `Simulation` from outside (`sim-participant.ts`; no engine code), the master (`master.ts`), JSON-RPC lines (`rpc.ts`), the FMI 3.0 XML writer, the FMU modelDescription.xml reader (`fmu-description.ts`, `xml.ts`), the reference tank and the topple check. `node.ts` (`openflow3d/cosim/node`, Node only) holds stdio, child process and local TCP, and binary FMUs (`fmu.ts`, `zip-read.ts`; the FFI layer `fmu-koffi.ts` loads the optional peer koffi with import() only when an FMU is opened, never statically; `loadFmu` refuses without `allowNativeCode: true`). docs/cosim.md |
| `src/cameras/` | the site's cameras in the twin (`openflow3d/cameras`, experimental): the cameras file beside the scenario (`spec.ts`, `validate.ts`, `schema.ts` → `schema/cameras-v1.json`), coverage and blind spots (`coverage.ts`), the camera coverage tool for assistants (`tool.ts`), editing, sharing rules for sensitive cameras (`share.ts`), live video (`live-*.ts`: WHEP, HLS, MJPEG, recorded) and lining a real picture up (`align*.ts`), USD and XR. The files without three.js (`spec`, `model`, `validate`, `schema`, `coverage`, `share`, `edits`, `tool`) also run in Node; the entry is loaded on demand and nothing of it is in `openflow3d.js`. Sensitive cameras stay out of exports, pages, shared sessions and assistants unless the host allows them: never weaken that without a test. docs/cameras.md |
| `src/delivery/` | multi-stop delivery load plans (`openflow3d/delivery`): checks and CSV (`plan.ts`), pallets built bottom up (`geometry.ts`), unloading stop by stop with rehandles counted (`unload.ts`), `improve.ts`, timing presets, and drawing with three.js passed in (`three.ts`). In no page bundle. docs/delivery.md |
| `src/ifc/` | building import from IFC2x3 and IFC4 (`openflow3d/ifc`, experimental): `importIfc` (`read.ts`) into a plan beside a layout, the clash check (`check.ts`), outlines and a 3D backdrop. The optional peer web-ifc is loaded only by `load.ts` with import() (never statically, never in a page script). docs/ifc.md |
| `src/equipment-extra/` | stacker cranes, cube-grid storage and tugger trains (`openflow3d/equipment-extra`, experimental): the engine classes (`stacker.ts`, `cubegrid.ts`, `tugger.ts`), their scenario nodes registered with the core through `src/scenario/kinds.ts` on import (`build.ts` builds, `kinds.ts` adds the checks with JSON paths, `schema.ts` → `schema/scenario-extra-v1.json`), the renderers (`three.ts`, `openflow3d/equipment-extra/three`, registered with `registerRenderer`) and what a page needs (`pages.ts`, used by `scene-extra.js`). Not in `openflow3d.js` or the core page scripts. docs/equipment-extra.md |
| `src/fit/` | fit tools (`openflow3d/fit`, experimental): a plant's 3D model measured against a layout, on plain triangles. Meshes (`mesh.ts`; the GLB reader is `src/assets/glb-triangles.ts`), the grid index with casts (`surface.ts`), rest on a surface (`rest.ts`), centre in guides (`centre.ts`), height fit (`heights.ts`), conveyor-like surfaces (`surfaces.ts`), the gap report (`report.ts`) and a scenario's items (`scenario.ts`, the only file that reads `src/scenario`). No three.js, no DOM. Suggestions are returned as data and never applied: keep it so. docs/fit.md |
| `src/kinematics/` | six-axis robot arms (`openflow3d/kinematics`, experimental): forward and inverse kinematics with joint limits (`arm.ts`, `math.ts`), timed moves (`motion.ts`, `profile.ts`), pick-and-place cycles and task times for the robot pick cell (`cell.ts`), trajectories as CSV (`csv.ts`), the arm file (`schema.ts` → `schema/arm-v1.json`). No DOM. docs/kinematics.md |
| `src/timeline/` | a timeline file of keyframed values on tracks (`openflow3d/timeline`, experimental): the format (`spec.ts`, `schema.ts` → `schema/timeline-v1.json`), curves with the cubic Bézier solve (`curve.ts`), `validateTimeline` with JSON paths (`validate.ts`), `evaluateTimeline` and exact frame times (`evaluate.ts`), and edits that return a new timeline (`edits.ts`). A track's address is only text here: the consumer applies the values. No three.js, no DOM, in no page bundle. Everything is a pure function of t: never keep state between calls. docs/timeline.md |
| `src/plan/` | a 2D plan of a running plant for film renderers (`openflow3d/plan`, experimental): `recordPlan` (`record.ts`: builds with `assembleScenario`, never the validator, runs once from 0, records into typed arrays, a `maxLoadSteps` cap), `drawPlan` (`draw.ts`: any 2D context, only paths, fill, stroke, arc, rect, fillText, save/restore, setTransform and globalAlpha), `describePlan`, the byte codec (`codec.ts`). No three.js, no DOM, no clock, no randomness, no network; the standalone `plan.js` is scanned for them by test/plan.test.ts. Drawing is a pure function of t: never keep state between calls. docs/plan.md |
| `src/share/` | shared viewing (`openflow3d/share`, experimental): the protocol and its checks (`protocol.ts`), `ShareSession` with the shared clock and the presenter lock (`session.ts`), transports (`transports.ts`) and `attachView` (`view.ts`). Only shared state travels, never positions. The relay is `bin/share-relay.mjs` (`openflow3d-share`). docs/share.md |
| `src/usd/` | animated OpenUSD export (`openflow3d/usd`, experimental): `exportAnimatedUSD`, `exportAnimatedUSDZ` and `estimateAnimatedUSD` (`animated.ts`, from the same code the 3D view draws with), USDZ packing (`zip.ts`) and the node tags both directions share (`tags.ts`). Needs three.js, but no page: it runs in Node. The still USDZ export is `src/three/usd.ts`. `import/` (`openflow3d/usd/import`, experimental) reads a USDA layer or USDZ package back: the strict parser (`usda.ts`), the package reader (`unzip.ts`) and `importUsd` (`read.ts`); no three.js, no dependency, never opens a file or URL itself. docs/usd-webgpu.md |
| `src/xr/` | a `FlowView` in VR or AR (`openflow3d/xr`, experimental), loaded on demand: the session (`session.ts`), the panel, and the logic for moving, turning, the table, the clock and the menu (`logic.ts`, plain TypeScript without three.js or WebXR, tested in Node). Tested against a fake WebXR device, not a real headset. docs/xr.md |
| `src/embed/`, `src/worker/`, `src/standalone/`, `src/synth/` | iframe embedding, worker pool, standalone bundles, synthetic camera data (`openflow3d/synth`: ID pass, masks, depth, COCO and randomisation, docs/synth.md) |
| `bin/` | CLI, MCP server (`mcp-tools.mjs` holds the tools), env server, page builder (`build-scene.mjs`) |
| `schema/scenario-v1.json` | Generated JSON Schema (from `src/scenario/schema.ts`, via `npm run scenarios`) |
| `api/exports.json` | The reviewed public API surface (`npm run api`) |
| `examples/scenarios/` | Example scenarios: `.ts` sources and generated `.json` (edit the `.ts`, then `npm run scenarios`) |
| `docs/cookbook/` | Small checked scenario patterns (spur, merge, divert, loop, aisle, AMR, dock, crew, stations along a line) |
| `examples/assets/` | Sample GLB models and `models.json` (slot → file) |
| `docs/` | User documentation, one topic per file (see below) |
| `test/` | vitest tests; `test/fixtures/` (DXF, workers) |
| `python/openflow3d-gym/` | Gymnasium / PettingZoo wrapper around `openflow3d-env` |
| `scripts/` | Build, bundle budgets, API surface, docs site, snippet checks, `kpi-snapshot.mjs`, `sbom.mjs` (release SBOM), `check-workflows.mjs` (workflow hardening) |
| `.claude/skills/` | Task procedures with helper scripts (plain Markdown; any agent can follow them, see below) |

## Set-up and commands

Node 20.16 or newer (CI uses 22 and 24); `nodeWorker` and `serveRuns` need `process.getBuiltinModule`, which arrived in 20.16.

```sh
npm ci                     # install
npm run build              # tsc → dist/, then standalone bundles with gzip budgets
npm run check              # typecheck + build + tests + API check + doc snippets: the gate for every change
npm test                   # vitest only (tests of the built library skip unless dist/ is built and newer than src/)
npm run typecheck
npm run scenarios          # regenerate examples/scenarios/*.json and schema/scenario-v1.json
npm run api -- --write     # update api/exports.json after changing exports
npm run api -- --check     # what `check` runs
npm run docs               # docs site into site/docs/
npm run models             # regenerate the sample GLBs (scripts/make-sample-models.mjs)
node scripts/kpi-snapshot.mjs   # KPIs of every example scenario (see "Invariants")
npx vitest run test/cli.test.ts # one test file
```

Using the CLI from a clone (after `npm run build`):

```sh
node bin/openflow3d.mjs validate examples/scenarios/*.json
node bin/openflow3d.mjs check docs/cookbook/*.json
node bin/openflow3d.mjs run examples/scenarios/goods-to-person.json --duration 1800
node bin/openflow3d.mjs compare examples/scenarios/goods-to-person.json examples/scenarios/goods-to-person-5-stations.json --seeds 1-10
node bin/openflow3d.mjs build examples/scenarios/goods-to-person.json -o scene.html --models examples/assets/models.json
node bin/openflow3d.mjs import plan.dxf --list-layers
node bin/openflow3d.mjs import plan.dxf -o plan.json
node bin/openflow3d.mjs models add load:tote tote.glb --models models.json --units mm --up z
node bin/openflow3d.mjs assets inspect examples/assets/*.glb
```

From npm instead of a clone, prefix with `npx -p openflow3d@latest` (e.g. `npx -p openflow3d@latest openflow3d validate s.json`).

## Invariants (do not break these)

1. **Determinism.** The same scenario and seed give the same run on every machine.
   - Use `sim.rng` (or a named stream); never `Math.random()` or `Date.now()` in `src/core` or `src/scenario`.
   - Iterate in insertion order. Policies draw from `ctx.rng`, never `sim.rng`.
   - Add a test that runs your change twice and compares.
2. **Default results must not change.** A change that is not meant to change behaviour must leave every
   example's KPIs identical. Check it:

   ```sh
   git fetch && git worktree add ../of3d-before origin/main
   (cd ../of3d-before && npm ci && npm run build) && node ../of3d-before/scripts/kpi-snapshot.mjs > /tmp/kpis-before.txt
   npm run build && node scripts/kpi-snapshot.mjs > /tmp/kpis-after.txt
   diff /tmp/kpis-before.txt /tmp/kpis-after.txt   # must print nothing
   git worktree remove --force ../of3d-before
   ```

   Take the "before" snapshot in a separate worktree, not with `git stash`: the stash is shared by every
   worktree of a clone, so agents working side by side can pop each other's changes.

   New behaviour goes behind an option whose default reproduces the old run bit for bit.
3. **Public API: additions only.** After changing exports run `npm run build && npm run api -- --write`;
   `git diff api/exports.json` may only add lines. A removal or changed signature is a major version
   (see [docs/api.md](docs/api.md)).
4. **Core stays headless.** `src/core` and `src/scenario` import no DOM and no three.js.
5. **Bundle budgets.** `scripts/standalone-budgets.mjs` holds gzip budgets per standalone bundle
   (`openflow3d.js`, `openflow3d-tools.js`, `openflow3d-editor.js`, `scene.js`, `scene-extra.js`, `scene-evidence.js`, `scene-cameras.js`, `scene-cinema.js`,
   `scene-operations.js`, `scene-operations-cinema.js`, `openwop-viewer.js`, `mcp-app.js`, `view.js`, `worker.js`, `live-worker.js`, `bundle-page.js`, `plan.js`); `npm run build`
   prints each one's headroom and fails when one is exceeded, and a test warns when one is within 2 KiB.
6. **Generated files are committed and must be up to date.** If you touch `src/scenario/schema.ts` or an
   example `.ts`, run `npm run scenarios` and commit `schema/scenario-v1.json`. The same goes for
   `src/cinema/schema.ts` (`schema/cinema-v1.json`), `src/operations/schema.ts` (`schema/operations-v1.json`), `src/compose/schema.ts` (`schema/compose-v1.json`), `src/project/schema.ts` (`schema/project-v1.json`), `src/library/schema.ts` (`schema/library-v1.json`), `src/rig/schema.ts` (`schema/rig-v1.json`), `src/network/schema.ts` (`schema/capacity-curve-v1.json`), `examples/cinema/film.ts` (its two JSON files), and every other file `scripts/gen-scenarios.mjs` writes (`schema/sd-v1.json`, `cameras-v1.json`, `controller-states-v1.json`, `controller-map-v1.json`, `bridge-map-v1.json`, `arm-v1.json`, `bundle-v1.json`, `wms-events-v1.json`, `wms-map-v1.json`, `splat-alignment-v1.json`, `emulator-tests-v1.json`, `cosim-model-v1.json`, `scenario-extra-v1.json`, `timeline-v1.json`, `tiles-v1.json`, and `examples/splat/hall-alignment.json`). CI fails on a diff.
7. **Slow tests need explicit timeouts.** CI is about 3× slower than a laptop: `it('…', () => { … }, 60_000)`.
   Tests that run `dist/`, `bin/` or helper scripts guard with `distFresh()` from `test/helpers/dist.ts`; CI sets
   `OF3D_REQUIRE_BUILD=1`, which turns their skip into a failure.
8. **No customer or vendor-confidential data** in examples, tests or docs. Default figures are generic or cite a public source.
9. **Workflows stay hardened.** In `.github/workflows`, pin every action to a full commit SHA with its version
   in a comment (`uses: actions/checkout@<sha> # v5.1.0`; find the SHA with
   `git ls-remote https://github.com/<owner>/<action> refs/tags/<tag>`), keep the top-level `permissions` read-only
   and grant writes per job, and never trigger on pull_request_target. The npm publish keeps `--provenance`,
   `id-token: write` and the SBOM (`scripts/sbom.mjs`). `node scripts/check-workflows.mjs` checks all of it, in CI
   and in `test/security-evidence.test.ts`.

## Code style

- TypeScript, strict, ES modules with `.js` extensions in relative imports (`from './rng.js'`).
- Two-space indentation, single quotes, semicolons, trailing commas; lines may be long (follow the file you edit).
- Public API gets a JSDoc comment. Times are seconds, distances metres, angles in scenario JSON degrees.
- Errors are thrown, not swallowed, and name the node id and the field (`nodes[3].exits[0]: unknown node "snk"`).
- New visible text in the renderer goes in `Strings` (`src/three/strings.ts`); new controls need an accessible name and keyboard access.
- Docs: plain English, short sentences, British spelling (utilisation, optimisation). A ```` ```ts run ```` block in `docs/*.md`
  is type-checked and executed by `npm run check:docs`.

## Where things are documented

| Topic | Doc |
|---|---|
| First scenario in code | [docs/tutorial.md](docs/tutorial.md) |
| Training course and quiz (runnable lessons; the quiz key is checked against the engine) | [docs/course/README.md](docs/course/README.md), `test/course-quiz.test.ts` |
| Equipment and scenario node types | [docs/equipment.md](docs/equipment.md), [schema/scenario-v1.json](schema/scenario-v1.json); stacker cranes, cube-grid storage, tugger trains: [docs/equipment-extra.md](docs/equipment-extra.md) |
| Scenario patterns to copy | [docs/cookbook/README.md](docs/cookbook/README.md) |
| Importing CAD / layouts | [docs/import.md](docs/import.md) |
| Editing a layout by hand | [docs/editor.md](docs/editor.md) |
| Scenarios from fragments; merging two edits | [docs/compose.md](docs/compose.md) |
| A project's files in one manifest | [docs/project.md](docs/project.md) |
| Bricks, libraries, ports that click into place | [docs/library.md](docs/library.md) |
| Moving parts of a model: rigs | [docs/rig.md](docs/rig.md) |
| The studio, batch runs and the container | [docs/studio.md](docs/studio.md) |
| 3D models and slots | [docs/assets.md](docs/assets.md) |
| Policies | [docs/policies.md](docs/policies.md) |
| Simulation agents (forklifts, crews: not coding agents), replay, language-model deciders | [docs/agents.md](docs/agents.md) |
| An assistant panel on a page, with your own model | [docs/assistant.md](docs/assistant.md) |
| Reinforcement learning | [docs/learning.md](docs/learning.md) |
| Optimisation | [docs/optimisation.md](docs/optimisation.md) |
| Statistics, replications, warm-up | [docs/statistics.md](docs/statistics.md) |
| Distributions (times and counts in scenarios), fitting them | [docs/distributions.md](docs/distributions.md), [docs/data.md](docs/data.md) |
| Capacity sweeps | [docs/capacity.md](docs/capacity.md) |
| Capacity curves for network planning, forecasts | [docs/network.md](docs/network.md) |
| Proofs, sizing, equipment records | [docs/proof.md](docs/proof.md), [docs/sizing.md](docs/sizing.md), [docs/equipment-records.md](docs/equipment-records.md) |
| MCP server | [docs/ai.md](docs/ai.md) |
| Pages, embedding, video | [docs/embedding.md](docs/embedding.md) |
| The React kit; resource states (Gantt); where loads went (Sankey) | [docs/react.md](docs/react.md), [docs/gantt.md](docs/gantt.md), [docs/sankey.md](docs/sankey.md) |
| Cameras, XR, OpenUSD and WebGPU, synthetic data | [docs/cameras.md](docs/cameras.md), [docs/xr.md](docs/xr.md), [docs/usd-webgpu.md](docs/usd-webgpu.md), [docs/synth.md](docs/synth.md) |
| Building import from IFC; robot arms | [docs/ifc.md](docs/ifc.md), [docs/kinematics.md](docs/kinematics.md) |
| Measuring a 3D model against a layout: fit tools | [docs/fit.md](docs/fit.md) |
| Timelines of keyframed values | [docs/timeline.md](docs/timeline.md) |
| Stock scans against the book | [docs/stock-scan.md](docs/stock-scan.md) |
| Default figures and their sources; validation against queueing theory; fitting real data | [docs/defaults.md](docs/defaults.md), [docs/validation.md](docs/validation.md), [docs/real-data.md](docs/real-data.md) |
| Performance and frame rates; accessibility | [docs/performance.md](docs/performance.md), [docs/accessibility.md](docs/accessibility.md) |
| Coming from SimPy; how openflow3d compares | [docs/from-simpy.md](docs/from-simpy.md), [docs/why-openflow3d.md](docs/why-openflow3d.md) |
| Support and security | [docs/support.md](docs/support.md), [SECURITY.md](SECURITY.md) |
| Live data, calibration | [docs/live.md](docs/live.md), [docs/live-conveyor.md](docs/live-conveyor.md), [docs/live-bridges.md](docs/live-bridges.md), [docs/emulate.md](docs/emulate.md), [docs/fleet-control.md](docs/fleet-control.md), [docs/live-site.md](docs/live-site.md), [docs/data.md](docs/data.md) |
| API policy | [docs/api.md](docs/api.md) |
| Contributing | [CONTRIBUTING.md](CONTRIBUTING.md) |

## How to …

### Validate a scenario

```sh
node bin/openflow3d.mjs validate my.json --strict   # schema + references + KPI wiring
node bin/openflow3d.mjs check my.json               # + a run with sanity checks (unreachable routes, unused stations, …)
```

Or the MCP tools `validate_scenario` then `check_scenario`. Never quote a figure from a scenario that has
not passed both. Compare variants with `openflow3d compare a.json b.json --seeds 1-10` (paired, 95% CI).

### Add equipment

Follow "Writing your own" in [docs/equipment.md](docs/equipment.md) for a custom class. A **built-in** type needs all of:
a class in `src/core/equipment/`; a spec in `src/scenario/spec.ts`; validation in `src/scenario/validate.ts`;
a schema in `src/scenario/schema.ts` (then `npm run scenarios`); a builder in `src/scenario/build.ts`; a renderer
in `src/three/`; exports (then `npm run api -- --write`); tests (including a run-twice determinism test); a section
in `docs/equipment.md`.

### Add a policy

Implement the decision interface (`FleetPolicy`, `CrewPolicy`, `ReleasePolicy`, `StoragePolicy`, `SorterPolicy`;
see [docs/policies.md](docs/policies.md)) and register it in `src/core/policies.ts` with
`registerPolicy(name, kind, makeFromParams, description)`, named `<kind>.<name>`. Draw randomness from `ctx.rng`.
Return `undefined` to defer to the built-in rule. Add it to the table in `docs/policies.md` and a test that compares
it with the built-in rule over several seeds (`pairedComparison`).

### Add an MCP tool

In `bin/mcp-tools.mjs`: add the definition to `TOOLS` (name, description that says when to use it, `inputSchema`),
range checks to `RANGES`, and the handler to `toolHandlers`. In `bin/openflow3d-mcp.mjs` put the name in `CHEAP`
(main thread, instant) or `LONG` (may return an MCP task). Add a row to the table in `docs/ai.md` and tests in
`test/mcp.test.ts` (CI runs it after the build). Results must stay deterministic and carry `provenance`.

### Add or check a 3D model

See [docs/assets.md](docs/assets.md) and the `port-3d-models` procedure below. Slot names are in `MODEL_SLOTS`
(`src/three/models.ts`); conventions: metres, +Y up, length along +X, standing on y = 0. `openflow3d assets inspect`
and `openflow3d models add` check a file and write its models.json entry (`scale`, `up`, `offset`).

## Task procedures (skills)

`.claude/skills/<name>/SKILL.md` are step-by-step procedures with tested helper scripts. Claude Code loads them
as skills; other agents can read and follow them as plain Markdown.

| Procedure | Use it to |
|---|---|
| [openflow3d-setup](.claude/skills/openflow3d-setup/SKILL.md) | Go from nothing to a running scenario, a page and the MCP server |
| [import-layout](.claude/skills/import-layout/SKILL.md) | Turn a DXF/DWG/CAD plan into a validated scenario and page |
| [port-3d-models](.claude/skills/port-3d-models/SKILL.md) | Bring GLB/FBX/OBJ/STEP/IFC/USD/SketchUp/game-engine models into model slots |
| [build-scenario](.claude/skills/build-scenario/SKILL.md) | Describe a plant in words → scenario JSON → validate → compare variants |
| [ai-experiments](.claude/skills/ai-experiments/SKILL.md) | Policies, RL training, optimisation, recording/replay, language-model deciders |

`test/agent-harness.test.ts` checks that every command, path and slot name these files mention exists.
Run it after editing them: `npx vitest run test/agent-harness.test.ts`.

## Before you finish a change

1. `npm run check` passes.
2. KPI snapshot unchanged (unless the change is meant to change results, and says so).
3. `git diff api/exports.json` only adds lines.
4. Generated files regenerated and committed (`npm run scenarios`).
5. Docs updated for anything user-visible; `CHANGELOG.md` entry for API or behaviour changes.
