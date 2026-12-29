# API and versioning

openflow3d follows [semantic versioning](https://semver.org) from 1.0.0.

## What is public

The public API is everything exported from the package's entry points, and nothing else:

| Entry point | What it holds |
|---|---|
| `openflow3d` | Simulation engine, equipment, scenarios (spec, validation, builder, comparison), metrics and export |
| `openflow3d/three` | `FlowView`, renderers, models, lighting, themes, heat maps, strings, render hook, believable load motion (`loadMotion`, the `motion` view option, [motion.md](motion.md)) |
| `openflow3d/three/imported` | Imported models that draw nodes in place of their built-in shapes (`importModel`, `covers`), whole-plant models in tiles with a far model (`loadPlantTiles`, `schema/tiles-v1.json`) and merging meshes by material (`mergeByMaterial`) ([assets.md](assets.md#imported-models-covering-equipment)). **Experimental (v1.x)** |
| `openflow3d/react` | `<OpenFlowView>` and the UI kit (React 18 and 19) |
| `openflow3d/r3f` | `<FlowScene>` for react-three-fiber |
| `openflow3d/assets` | GLB writing and inspection |
| `openflow3d/embed` | The `of3d:1` iframe protocol (`connectScene`, `serveEmbed`) |
| `openflow3d/worker` | `ScenarioPool`, `WorkerTimeline` (a live view's simulation in a worker, [performance.md](performance.md#live-view-with-the-simulation-in-a-worker)) and their worker sides (`serveRuns`, `serveLive`) |
| `openflow3d/ai` | Agents, decision driver and replay, language-model adapter, optimisation (CMA-ES, surrogate search), sanity checks, scenario diff. **Experimental (v1.x):** may change in a minor release, with a CHANGELOG note |
| `openflow3d/data` | Event logs (OCEL 2.0, XES), distribution fitting, calibration, observed state, shadow mode, trajectories. **Experimental (v1.x)** |
| `openflow3d/synth` | ID render pass, masks and COCO labels; full training frames with compressed RLE masks, class masks, depth, visibility and seeded randomisation. **Experimental (v1.x)** |
| `openflow3d/live` | Conveyors and machines driven or checked by live controller data: `LiveConveyor` (mirror and shadow modes), the message format and mapping file with their JSON Schemas, recordings and replay ([live-conveyor.md](live-conveyor.md)). **Experimental (v1.x)** |
| `openflow3d/live/node` | Controller-protocol bridges for `LiveConveyor`, Node only: a read-only Modbus TCP poller (`ModbusPoller`), an OPC UA PubSub JSON bridge over MQTT (`OpcUaPubSubBridge`), a read-only OPC UA client (`OpcUaClientBridge`, `opcuaClient`, `opcuaBrowse`; needs the optional package node-opcua, loaded only when used), the bridge map with its JSON Schema, and simulated PLCs for tests (`SimulatedModbusPlc`, `SimulatedOpcUaPlc`) ([live-bridges.md](live-bridges.md)); a webhook receiver and a CSV drop folder watcher for warehouse event feeds (`webhookReceiver`, `dropFolderWatcher`, [live-site.md](live-site.md)). Its own entry point because browsers cannot open TCP connections. **Experimental (v1.x)** |
| `openflow3d/fleet-control` | Fleet write-back: the simulation's dispatch decisions as VDA 5050 (2.0) orders and instant actions over MQTT, behind safety guards (off by default, dry-run first, allow-list, geofence, rate and length limits, watchdog, stop switch, approval hook, audit log): `FleetController`, `FleetOrderBridge`, an in-process broker and simulated vehicles for tests ([fleet-control.md](fleet-control.md)). Built and tested only against simulated vehicles. Browser-safe; not in `openflow3d.js`. **Experimental (v1.x)** |
| `openflow3d/emulate` | The plant emulator for virtual commissioning, Node only: the model plays the plant for control code under test (`PlantEmulator`) over a Modbus TCP server (`ModbusEmulatorServer`) and OPC UA PubSub JSON over MQTT (`MqttEmulatorLink`), in lockstep, real time or a scan cycle; sensor faults, jams and motor faults; test cases with expected controller responses and a JUnit XML report (`runEmulatorTests`) ([emulate.md](emulate.md)). A test tool: never point it at a plant network. **Experimental (v1.x)** |
| `openflow3d/delivery` | Multi-stop delivery load plans: validation, CSV, pallet build order, stop-by-stop rehandles, stacking rules, weight and balance per stop, the round's timing against time windows, duty-hour limits and cost from your inputs, an improvement heuristic, three.js boxes (three passed in). **Experimental (v1.x)** |
| `openflow3d/energy` | The electricity a run uses and its CO₂: a meter (`recordEnergy`) that adds up each piece of equipment's energy from its states, busy time, distance and loads, with default figures to replace, carbon and price by hour of day, runs and comparisons by seed ([energy.md](energy.md)). **Experimental (v1.x)** |
| `openflow3d/sd` | System dynamics: a stock-and-flow model in a file of its own (`schema/sd-v1.json`, `validateSdModel`), a safe expression parser, Euler and RK4 solvers (`runSd`, `SdSolver`), CSV, and `attachSd`, which runs a model beside a simulation on the same clock, setting sources' arrival rates and crews' headcounts and reading measures back ([system-dynamics.md](system-dynamics.md)). **Experimental (v1.x)** |
| `openflow3d/tracks` | What really happened on the floor: tag positions from a location system (a generic JSON message, `schema/tag-positions-v1.json`, or omlox Locations), checked per message (`LiveTracks`, with live cards per tag), a tag map (`schema/tag-map-v1.json`), recordings (`schema/tracks-v1.json`) checked for gaps, jumps and stale tags, and paths, occupancy and dwell grids and movement figures from them; `recordSimTracks` records a simulation's people and vehicles the same way, and `compareMovement` sets planned beside real ([tracks.md](tracks.md)). **Experimental (v1.x)** |
| `openflow3d/tracks/three` | Tracks drawn in a three.js scene: paths, a grid on the floor and a marker per tag (`TracksLayer`) ([tracks.md](tracks.md)). **Experimental (v1.x)** |
| `openflow3d/areas` | Areas on the plan with live figures: polygons in a file of their own (`schema/areas-v1.json`) with figures and good/bad thresholds, values from any feed (`schema/area-figures-v1.json`, or `set`) with status, age and history (`LiveAreas`), and time spent in each area from tracks (`timeInAreas`) ([areas.md](areas.md)). **Experimental (v1.x)** |
| `openflow3d/areas/three` | Areas drawn on the floor of a three.js scene, coloured by status (`AreasLayer`) ([areas.md](areas.md)). **Experimental (v1.x)** |
| `openflow3d/building` | A building's sensors (doors, heating and cooling, lighting, weather) and rules over them in a small JSON language (`schema/building-v1.json`), with conditions that must hold for a time, checked on the clock to the second (`BuildingRules`, readings from a checked message, `schema/building-readings-v1.json`, any bridge, or a simulation's clock), each alert with the energy, CO₂ and cost it wasted ([building.md](building.md)). **Experimental (v1.x)** |
| `openflow3d/building/three` | Sensors as markers in a three.js scene, coloured by state and ringed while an alert stands (`SensorMarkers`) ([building.md](building.md)). **Experimental (v1.x)** |
| `openflow3d/layers` | Layers of a 3D view shown and hidden together (`LayerSet`, `flowViewLayers`, a button bar `layerBar`), a solid or see-through mode for a building model (`setBuildingMode`), a measuring tool (`measureTool`, `floorPoint`, `measure`), and the site on the earth: plan metres to latitude and longitude and back (`schema/site-v1.json`), with a ground image of your own (`groundImage`) ([layers.md](layers.md)). **Experimental (v1.x)** |
| `openflow3d/fit` | Fit tools on plain triangles: `meshFromGlb`, `buildSurfaceIndex`, the height a load rests at (`restHeight`, `restAlong`), the middle between side guides (`guideCentre`, `centreAlong`), `fitHeights`, and `gapReport`, which lists where a layout and a model differ with a suggested change for each as data; no three.js, in no page script ([fit.md](fit.md)). **Experimental (v1.x)** |
| `openflow3d/timeline` | A timeline file of keyframed values on tracks (`schema/timeline-v1.json`): each track animates one property by an address the consumer understands, with clips (offset, speed, loop, hold), keys and curves (step, linear, the cinema's eases, cubic Bézier). `validateTimeline` gives issues with JSON paths, `evaluateTimeline` is a pure function of time, `timelineFrames` gives exact frame times, and the edits (`addKey`, `moveKey`, `removeKey`, `moveClip` and others) return a new timeline ([timeline.md](timeline.md)). No three.js, no DOM, not in `openflow3d.js`. **Experimental (v1.x)** |
| `openflow3d/plan` | A 2D top-down plan of a running plant for film renderers and other places with no GPU or DOM: `recordPlan` runs a scenario once from 0 and keeps load positions, equipment states and busy time from `from` to `to` in typed arrays (a `PlanTrack`, capped by `maxLoadSteps`), `drawPlan` draws it at any time onto any 2D canvas context as a pure function of t (loads between samples, fit, palette, labels, heat, reduced motion, devicePixelRatio), `describePlan` says it in a sentence, `encodePlanTrack` / `decodePlanTrack` cache it, and `planBounds`, `planView`, `planBusyShare` and `checkPlanScenario` help. No three.js, no DOM, no validator, no clock; the standalone script is `plan.js` (global `OpenFlow3DPlan`) ([plan.md](plan.md)). **Experimental (v1.x)** |
| `openflow3d/kinematics` | Six-axis robot arms: forward and inverse kinematics with joint limits (closed form for spherical-wrist arms, damped least squares for Denavit–Hartenberg arms), synchronised joint moves (trapezoid or S-curve), straight-line tool moves, pick-and-place cycles, trajectories as CSV, the arm file (`schema/arm-v1.json`), and task times for the robot pick cell ([kinematics.md](kinematics.md)). No DOM, not in `openflow3d.js`. **Experimental (v1.x)** |
| `openflow3d/equipment-extra` | Stacker cranes, cube-grid storage and tugger trains as scenario node types, each checked against a textbook cycle-time formula: importing it registers them with the validator and the builder (`registerNodeKind`); `openflow3d/equipment-extra/three` registers their renderers (`registerRenderer`). Not in `openflow3d.js`; pages built with them get `scene-extra.js` ([equipment-extra.md](equipment-extra.md)). **Experimental (v1.x)** |
| `openflow3d/twin` | The twin artifact an OpenWOP host stores for its 3D viewer (`openwop-viewer.js`): the type ids `TWIN_ARTIFACT_TYPES` (`community.openflow3d.canvas.twin3d`, and the legacy `canvas.twin3d`), `validateTwinArtifact` (every problem with a path) and its JSON Schema (`schema/twin-artifact-v1.json`, `twinArtifactJsonSchema`). Importing it registers openflow3d/equipment-extra's node kinds. No DOM, no three.js ([twin.md](twin.md)). **Experimental (v1.x)** |
| `openflow3d/network` | Capacity curves of a building for network-planning tools: throughput, service level, lead time, the binding resource, labour hours and cost per unit over volume × staffing (`capacityCurve`), the facility capacity file in JSON and CSV (`schema/capacity-curve-v1.json`), demand forecasts read back (`readDemandForecast`) and the least staffing per period (`planCapacity`); no DOM ([network.md](network.md)). `openflow3d/network/worker` is the script of its workers. **Experimental (v1.x)** |
| `openflow3d/cinema` | Films of a simulation: camera paths and tours, a physical camera for a shot (focal length, sensor, f-stop, focus, shutter angle, roll) with its optics as plain functions, trucks that dock, cutaway, people, sky and weather, quality presets, cinema scripts ([cinema.md](cinema.md)). **Experimental (v1.x)** |
| `openflow3d/operations` | How a site is run, as a file beside the scenario: booked trucks, yards, doors that unload and load the same truck, people picking from racks, orders planned onto trucks, drivers and charging for fleets ([operations.md](operations.md)); inventory scans against the book stock ([stock-scan.md](stock-scan.md)); a site kept current from a warehouse event feed, with the event format and mapping file and their JSON Schemas, recordings and replay (`LiveSite`, [live-site.md](live-site.md)). `openflow3d/operations/three` draws the racks; `openflow3d/operations/react` has the screens; `openflow3d/operations/worker` is for a worker script. **Experimental (v1.x)** |
| `openflow3d/editor` | The layout editor's model: edits, undo and redo, snapping, connections, problems tied to items, export; no DOM ([editor.md](editor.md)). `openflow3d/editor/three` is the editor in a page (`mountLayoutEditor`); `openflow3d/editor/react` has `<LayoutEditor>`. **Experimental (v1.x)** |
| `openflow3d/compose` | Scenarios built from fragments with named ports, placed and joined in a site file (`composeScenario`, `validateComposeFile`, `schema/compose-v1.json`), and a three-way merge of two edits of a scenario with its conflicts (`mergeScenarios`); Node and browser, no DOM ([compose.md](compose.md)). **Experimental (v1.x)** |
| `openflow3d/project` | The project manifest: one `project.json` that names a project's scenario and side files by relative path and kind (`validateProject`, `projectFiles`, `schema/project-v1.json`), and `checkProject(project, read)`, which checks each file with its own validator through a `read` function the caller gives; it opens no file. Node and browser, no DOM ([project.md](project.md)). **Experimental (v1.x)** |
| `openflow3d/library` | Bricks (a compose fragment with parameters, typed ports and model references), libraries of them read through a `read` function the caller gives (`loadLibrary`, `validateLibrary`, `validateBrick`, `schema/library-v1.json`), `instantiateBrick`, `node` parameters that name nodes of the site (`nodeParam`, `isNodeParam`, `nodeRefIssues`, `composeBricks`), where figures come from (`basis`, `figures`, `brickProvenance`, `libraryProvenance`), and a placement solver that edits a compose site (`place`, `nearestSnap`, `applyPlacement`, `removeInstance`); a library carried in a signed bundle (`bundleLibrary`, `openLibraryBundle`). Node and browser, no DOM; it opens no file ([library.md](library.md)). **Experimental (v1.x)** |
| `openflow3d/rig` | The rig file: which named parts of a model move and what drives them (`validateRig`, `rigWarnings`, `checkRig` against a model's node names, `schema/rig-v1.json`), `evaluateRig`, a pure function giving joint values and each part's move, and `simulationSignals`, which reads what the engine's equipment already offers; Node and browser, no DOM, no three.js ([rig.md](rig.md)). **Experimental (v1.x)** |
| `openflow3d/rig/three` | A rig's pose on three.js objects: `applyRig`, `restoreRig`, `partPaths`, and on copies drawn as instances, `applyRigInstance`, `instancedParts`; in no page script ([rig.md](rig.md)). **Experimental (v1.x)** |
| `openflow3d/kinematics/three` | A robot arm drawn as plain links, posed by a motion at a time: `armLinks`, `ArmLinks`; in no page script ([kinematics.md](kinematics.md)). **Experimental (v1.x)** |
| `openflow3d/xr` | VR and AR walkthroughs of a `FlowView` (WebXR): `enterXR`, `exitXR`, `xrSupport` ([xr.md](xr.md)). Loaded on demand, not in `openflow3d.js`. **Experimental (v1.x)** |
| `openflow3d/splat` | A captured Gaussian splat of the real building as a backdrop in a `FlowView`: `loadSplatBackdrop` (crop, opacity, plan-view fade, caps, never picked), `solveAlignment` (point pairs to scale, rotation and translation, residuals in metres), the alignment sidecar (`readSplatAlignment`, `makeSplatAlignment`, `schema/splat-alignment-v1.json`), `.ply`/`.splat` readers and `syntheticHall`. Draws through the optional peer `@sparkjsdev/spark`, loaded with import() only when a backdrop is loaded ([splat.md](splat.md)). **Experimental (v1.x)** |
| `openflow3d/cameras` | A site's cameras, from a cameras file beside the scenario: drawing and Camera View in a `FlowView` (`attachCameras`, `openCameraGrid`), coverage, blind spots and who sees what (`cameraCoverage`, `visibilityMatrix`), the `camera_coverage` tool, editing, XR and USD; live video with a Simulation, Live, Blend and Split switch (`attachLiveVideo`, `whepSource`, `hlsSource`, `mjpegSource`, `fileSource`, `hostSource`) and lining a camera up with its real picture (`solveCameraPose`, `calibrateLens`, `applyAlignment`); sensitive cameras and all video left out of everything that leaves the page ([cameras.md](cameras.md)). Loaded on demand, not in `openflow3d.js`. **Experimental (v1.x)** |
| `openflow3d/share` | Watching one simulation together: `ShareSession` (shared clock, presenter, presence), `attachView`, transports (`broadcastChannelTransport`, `callbackTransport`, `relayTransport`) and `parseShareMessage` ([share.md](share.md)). The `openflow3d-share` binary is its relay. **Experimental (v1.x)** |
| `openflow3d/interop` | Equipment records as an Asset Administration Shell environment (AAS metamodel 3.0, JSON) and as NGSI-LD entities, and back (`toAas`, `fromAas`, `toNgsiLd`, `fromNgsiLd`); a scenario's nodes and connections as NGSI-LD; structure checks (`validateAas`, `validateNgsiLd`) ([interop.md](interop.md)). No DOM. **Experimental (v1.x)** |
| `openflow3d/bundle` | Signed, tamper-evident model bundles: `generateSigningKeys`, `createBundle` (optionally AES-256-GCM encrypted under a random key or a passphrase), `openBundle`, `verifyBundle`, `bundleInfo` and typed errors (`BundleTamperedError`, `BundleUntrustedError`, `BundleWrongKeyError`, `BundleVersionError`). WebCrypto only, Node and browsers ([bundles.md](bundles.md)). **Experimental (v1.x)** |
| `openflow3d/usd` | Animated OpenUSD export: `exportAnimatedUSD` (a `.usda` stage with a time sample per frame for every load and moving part, frame-exact with the 3D view), `exportAnimatedUSDZ`, `estimateAnimatedUSD` and the USDZ zip writer `packUSDZ` ([usd-webgpu.md](usd-webgpu.md#animated-export-time-sampled)). Needs three.js, not a page; runs in Node. **Experimental (v1.x)** |
| `openflow3d/usd/import` | OpenUSD layout import: `importUsd` (a USDA layer or a USDZ package with a USDA root layer: the scenario nodes its prims carry, plan obstacles and a backdrop of its static meshes, every problem with its prim path), `UsdImportError`, `USD_IMPORT_LIMITS` ([usd-webgpu.md](usd-webgpu.md#importing-an-openusd-layout)). No three.js and no dependency; binary USDC is refused with the `usdcat` command. **Experimental (v1.x)** |
| `openflow3d/assistant` | An assistant on the page's scenario: a tool-calling loop over your own model call (`Assistant`, no SDK, no key), the MCP server's simulation tools in a browser-safe form, proposals the user accepts, limits, Stop, and tools in a worker (`workerToolRunner`) ([assistant.md](assistant.md)). `openflow3d/assistant/react` has `<AssistantPanel>`. **Experimental (v1.x)** |
| `openflow3d/photoreal` | Path-traced stills and films of a FlowView: `renderPhotoreal`, `renderPhotorealFilm`, the surface table and lighting presets ([photoreal.md](photoreal.md)). Needs the optional package three-gpu-pathtracer, loaded on demand. **Experimental (v1.x)** |
| `openflow3d/ifc` | Building import from IFC2x3 and IFC4: `importIfc` (a plan of walls, columns, racks, doors with dock doors, zones and storeys beside a layout, and a 3D backdrop), `backdropGlb`, `backdropObject` (three passed in), `buildingIssues` ([ifc.md](ifc.md)). Needs the optional package web-ifc (`>=0.0.79 <0.1.0`, tested with 0.0.79; `IfcReaderVersionError` otherwise). **Experimental (v1.x)** |
| `openflow3d/cosim` | Co-simulation on FMI 3.0 Co-Simulation lines: `SimParticipant` (openflow3d as a participant), `CoSimulation` (Jacobi and Gauss-Seidel, event-aware), model descriptions with their JSON Schema, JSON-RPC over any line channel, `modelDescriptionXml`, an FMU modelDescription.xml reader (`parseFmuModelDescription`), and the `ToppleCheck` physics check ([cosim.md](cosim.md)). **Experimental (v1.x)** |
| `openflow3d/cosim/node` | The co-simulation transports over stdio, a child process and local TCP (`spawnParticipant`, `serveTcp`, `connectTcp`), and binary FMI 2.0 and 3.0 co-simulation FMUs as participants (`loadFmu`; needs the optional package koffi, `>=3.5.0 <4.0.0`, loaded only when an FMU is opened; the FMU's binary is native code, so `allowNativeCode: true` is required), Node only ([cosim.md](cosim.md)). **Experimental (v1.x)** |
| `openflow3d/standalone/*` | The prebuilt script bundles (`openflow3d.js`, `openflow3d-editor.js`, `worker.js`, `scene.js`, ...) and their `.LEGAL.txt` licence notices, to serve as files |

The entry points that draw import three.js, an optional peer dependency: `openflow3d/three`, `openflow3d/three/imported`, `openflow3d/synth`, `openflow3d/cinema`, `openflow3d/xr`, `openflow3d/splat`, `openflow3d/photoreal`, `openflow3d/cameras`, `openflow3d/usd`, `openflow3d/operations/three`, `openflow3d/editor/three` and `openflow3d/equipment-extra/three`. Install it beside openflow3d (`npm install three`). Without it, Node and bundlers stop at the import with their own error (`ERR_MODULE_NOT_FOUND` / "Cannot find package 'three'"), before any openflow3d code runs, so openflow3d cannot word that message itself; the CLI's `usd` command does. The container image (`Dockerfile`) leaves three out.

An app that loads a drawing entry point with `import()` can word it (since 1.1): `isMissingThree(error)` (from `openflow3d`) tells a missing three.js from other errors, in Node and in Chromium, Firefox and Safari (not a bundler's dev server that fails to fetch a pre-bundled file, whose message names only a URL), and `missingThreeMessage(what)` gives the message with the install command for `THREE_RANGE`, the supported versions.

```js
import { isMissingThree, missingThreeMessage } from 'openflow3d';

try {
  const { FlowView } = await import('openflow3d/three');
  // …
} catch (e) {
  if (isMissingThree(e)) showError(missingThreeMessage('The 3D view'));
  else throw e;
}
```

A wrapper in each drawing entry point can't do this for a static import without top-level await and listing every export again, which would change how bundlers load those entry points, so openflow3d doesn't.

Every export and its kind is listed in [`api/exports.json`](../api/exports.json), and each export's type (function signatures, class and interface members, type aliases) in [`api/signatures.json`](../api/signatures.json). CI fails if the built package differs from either file (`npm run api -- --check`), and names the signatures that changed. The order of an object type's properties and of a union's parts is not part of a type (the compiler that writes the .d.ts files picks it), so the check compares lines in one such order. A change to the API, including a changed parameter or a removed field, therefore always shows up in review.

These are also part of the contract and change only with a major version:
- the scenario format (`version: 1`) and its JSON Schema: within 1.x it gains only optional fields whose absence leaves results as they were, so every scenario file stays valid and gives the same results (the API check lets the schema constant gain members, and nothing else);
- the `window.render(t)` capture contract;
- the `of3d:1` embed messages;
- the `ui-plugin/1` OpenWOP viewer;
- the CLI's commands and flags.

**Determinism is part of the contract.** Within a major version, the same scenario and seed give the same results. If a fix changes results (for example, a routing or traffic fix), it is released as a minor version and listed under "Changed results" in the changelog.

### Calling the tools from a backend

A host's server calls the simulation tools with `runSimulationTool(name, args, limits)` from `openflow3d/assistant`, with no MCP server: validate is `validate_scenario`, check is `check_scenario`, run is `run_scenario`, and show is a twin artifact checked with `validateTwinArtifact` (`openflow3d/twin`). `provenance: true` in the limits adds the MCP server's `provenance` block (`ToolProvenance`) to each result; without it, results are unchanged. In Node, `workerToolRunner(nodeWorker(file))` runs them in a worker thread, off the event loop. See [ai.md](ai.md#from-a-backend).

## What isn't

Anything reached by a deep import (`openflow3d/dist/...`), private or `#`-prefixed members, and the exact look of rendered frames (colours, meshes, lighting). Pixel-identical frames are guaranteed for a given version, not across versions.

## Experimental

These may change in a minor version. Each change is noted in the changelog:
- `openflow3d/r3f`;
- `openflow3d/worker`;
- the cinema script format (`cinema: 1`, `schema/cinema-v1.json`) and `openflow3d build --cinema`;
- the operations file format (`operations: 1`, `schema/operations-v1.json`) and the `--operations` flag;
- the compose file format (`compose: 1`, `schema/compose-v1.json`) and the `compose` and `merge` commands;
- the project manifest format (`project: 1`, `schema/project-v1.json`);
- the library and brick file format (`format: "openflow3d-library"`, `version: 1`, `schema/library-v1.json`);
- the rig file format (`rig: 1`, `schema/rig-v1.json`);
- the renderer toolkit in `openflow3d/three` for writing your own `EquipmentRenderer`: `sweep`, `rectProfile`, `orientedBox`, `writeMatrix`, `boxMatrix`, `unitBox` and `applyYawPitch`.

## Adding to the API during the release candidate

The 1.0 API is frozen: during the release candidate nothing in it is removed or
changed. Something new may still be added, if it leaves everything else as it is:

- a large feature is a new entry point of its own, marked **Experimental (v1.x)** in the table above, as `openflow3d/delivery` and `openflow3d/cinema` are;
- it stays out of `openflow3d.js` and the existing page bundles, unless a page asks for it;
- frozen formats (the scenario format) don't get new fields for it: it has a file or option of its own;
- `git diff api/` shows only added lines, and the example scenarios' results don't change.

## Deprecation

Something to be removed is first marked `@deprecated` in a minor release, with the replacement named in its doc comment and in the changelog. It is removed no sooner than the next major release.

## Changing the API (contributors)

1. Make the change.
2. Run `npm run build && npm run api -- --write`.
3. Commit the updated `api/exports.json` and `api/signatures.json` with an entry in `CHANGELOG.md`:
   - an addition is a minor version, and so is a reworded `description` in a JSON Schema constant, which the check leaves out;
   - a removal or a changed signature is a major version.
