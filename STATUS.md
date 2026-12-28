# Status

Where openflow3d stands, December 28, 2026 (release 1.6.0). Plans are in [ROADMAP.md](ROADMAP.md), open work in [TODO.md](TODO.md) and changes in [CHANGELOG.md](CHANGELOG.md).

## Summary

- **Release:** 1.6.0 (December 28, 2026), a minor release, published to the `latest` tag when `v1.6.0` is pushed and the publish run is approved. It is backwards compatible with 1.5.1: storage-aisle buffers in the rack line (`bufferBeside`) and telescopic shuttle arms (`shuttle.armSpeed`), lift groups in compose fragments, `sky.lamps` and darker rain by day in films, and fixes from grading rounds 21 and 22. 1.5.1 (December 28, 2026) was a patch release.
- **New in rc.7 and rc.8:** delivery routes (`openflow3d/delivery`), a load conservation check, a resource-state recorder and `<GanttChart>`; films of a simulation (`openflow3d/cinema`, experimental) and a full belt that carries its ideal rate (#146).
- **New in rc.9, entry points:** every one is experimental, opt-in, outside `openflow3d.js`, and leaves the scenario format unchanged.
  - Running a site: `openflow3d/operations` (booked trucks, yards, doors, person-to-goods picking, waves, forklifts with drivers and batteries, an activity log, forecasts, why-late, try-changes, the delayed-truck what-if, screens in `openflow3d/operations/react`, labels and heat in `openflow3d/operations/three`, `LiveSite` for a live warehouse event feed, stock scans against the book).
  - Live data and control: `openflow3d/live` (`LiveConveyor`, mirror and shadow from PLC states), `openflow3d/live/node` (read-only Modbus TCP, OPC UA PubSub and an OPC UA client; a webhook and a CSV drop folder), `openflow3d/emulate` (the model plays the plant for control code under test), `openflow3d/fleet-control` (VDA 5050 orders to simulated vehicles, off by default), `openflow3d/cosim` and `openflow3d/cosim/node` (co-simulation on FMI 3.0 lines, the topple check).
  - Viewing and sharing: `openflow3d/editor` (with `/three` and `/react`), `openflow3d/xr`, `openflow3d/share` (and the `openflow3d-share` relay), `openflow3d/cameras`, `openflow3d/splat`, `openflow3d/photoreal`, `openflow3d/usd` (animated OpenUSD), and `WorkerTimeline` in `openflow3d/worker` (the live view's simulation in a worker).
  - Modelling and planning: `openflow3d/compose` (fragments with ports, three-way merge), `openflow3d/sd` (system dynamics), `openflow3d/kinematics` (six-axis arms), `openflow3d/network` and `openflow3d/network/worker` (capacity curves, demand forecasts), `openflow3d/energy` (electricity and CO₂), `openflow3d/ifc` (building import), `openflow3d/interop` (AAS and NGSI-LD), `openflow3d/bundle` (signed and encrypted model bundles, server-run mode), `openflow3d/assistant` and `openflow3d/assistant/react` (an assistant panel with your own model).
  - In existing entry points: gamma, Weibull, beta, Erlang and empirical distributions; a Sankey diagram (`flowSankey`, `<FlowSankey>`); masks, depth and randomisation in `openflow3d/synth`; cited default figures with low and high presets (docs/defaults.md).
  - On the command line: `studio` and `batch` (with a `Dockerfile`), `usd`, `import-ifc`, `compose`, `merge`, `capacity`, `plan-capacity`, `export-aas`, `export-ngsi-ld`, `import-aas`, `import-ngsi-ld`, `bundle`, `live-bridge`, `opcua-browse`, `fleet-control`, `emulate`, `cosim`, `stock-scan`, `energy` and `delay-impact`. The MCP server has 27 tools (20 in rc.8); 1.1.0 adds `tracks_summary` and `area_status` (29).
- **AI roadmap:** phases 0–6 are implemented. One item stays open: checking the MCP Apps view in two real hosts. Claude Desktop 19.56994.1 passed all 12 checks on 22 December 2026; a second host is not yet checked (docs/ai.md, "3D in the chat"). The assistant benchmark's rates are published (docs/ai.md, "Results"): after one real run on rc.8 and three rounds of fixes (#270, #276, #279), the final run on main 2e41da8 had Sonnet 5.5 87 of 87 correct (29 tasks; stopped at its cost limit) and Haiku 5.5 88 of 90 correct, 1 flagged, 1 silent.
- **Quality loop:** every feature is graded A to F by independent graders who haven't seen the fixes. The gaps are fixed with a test that fails on the old code. Sixteen rounds have run; round 16 graded delivery 2 (stacking A, weight and balance A−, round A−), all fixed in #345; round 15 graded main after the 1.1, wave 5 and extra-equipment merges with three graders (core A− to B, wave 5 B to A−, extra equipment A, the editor palette B), all fixed in #338; round 14 graded rc.10 in four areas (engine B+, operations and live data B, 3D view B, AI and docs A−) and every real bug it found is fixed in #304 and #310. Rounds 10 to 13 are fixed in rc.9 (#183–#209, #219–#227, #239, #240, #272–#275). Round 13 graded main 81bae89 for rc.9 in seven areas (engine, data and interop, operations, live data and control, 3D view, AI, and release readiness); see the table below.
- **Tests:** in 401 files in 1.3.0 (December 26); 1.2.0 had 4,113 in 395, 1.1.0 4,034 in 389, 1.0.0 3,920 in 366, rc.10 3,898 in 363, rc.9 3,770 in 350, rc.8 1,923 in 186. `npm run check` (typecheck, build, tests, API and docs checks) gates every merge.
- **Results:** the example scenarios' KPIs (the golden snapshot) only change by a decision recorded in the CHANGELOG. Since rc.8 they changed with the fairer defaults (#182: separate random streams, merges that take turns, aisles in turn, grids that untangle), round 10's equipment fixes (#183), round 11's double-deep fix (#207, no bundled example has a double-deep aisle) and the cited default figures (#251: ten library defaults and four figures of the example site that lay outside every published range). Proofs made with rc.8 for scenarios with a divert, a merge, a pick release or a fleet no longer verify, and say why; nor do those whose evidence gains a line from the new sanity checks or the `connected` check's longer text. The full list is under "Results change" in the CHANGELOG's rc.9 section. 1.1.0 changes no KPI and no counter 1.0.0 had; runs with loads held at a divert gain `<id>.divertBlocked`, and a 1.0.0 proof whose evidence gains a line (the divert sentence in a warning check, or a new `check` warning) no longer verifies (the CHANGELOG's 1.1.0 section). 1.2.0 changes no KPI and no counter, and 1.1.0 proofs still verify (the CHANGELOG's 1.2.0 section).

## Grading rounds

| Round | Graded on | Fixed in |
|---|---|---|
| 7 | main 5a2c92c | #112–#118 |
| 8 | main 4d8be21, with a check that breaks the code on purpose and sees a test fail | #119–#124 |
| 9 | main after round 8's fixes | #126–#130, #136; also #131 (slimmer pages) and #137 (demo page) |
| 10 | main 7e9015a | #183–#185, #187–#202 |
| 11 | main after round 10 | #203–#209 |
| 12 | main with the features of #210–#217 | #218–#227, #239, #240 |
| 13 | main 81bae89, before rc.9 | #272 (3D view), #273 (live data and control), #274 (engine and data), #275 (operations, network and AI), #278 and #280 (release readiness) |
| 15 | main after #334 (the 1.1, wave 5 and extra-equipment merges), before 1.1.0 | #338 (proof fingerprint and `divertBlocked`, `setRate` floor, `isMissingThree` messages, LiveSite `order.loaded`, drop-folder retries, tracks headings and colours, areas at `now`, building readings, exact site coordinates, the editor's extra equipment) |
| 14 | main 3a64c9b (rc.10), before 1.0.0 | #304 (worker seek, help line, docs), #310 (live conveyor restarts, fleet lost orders, editor references, camera USD names and stream secrets, order stream ids, failure targets, SD starting loops) |
| 17 | the 1.3 work before 1.3.0: every feature A or A−, the twin and round 17 areas B until line-wrapped base64 was accepted | #366, #377 (the storage aisle's results change recorded, line-wrapped base64, FMU `modelIdentifier` checked) |
| 18 | the 1.4 work before 1.4.0: storage aisles mostly A (front lanes B until the in-only front was refused), routes/pass/lift groups A/A−/A, brick library B−…A until #393, cross-cutting A/B | #391, #392, #393, #394, #396 |
| 19 | the 1.5 work before 1.5.0: fit A−, rig A, plan B, `liftRoles` A, checks A, editor A, model slot A, references A, bundlers B, results A; regrade bundlers A−, plan decoding A, GLB cap C until #407 (zero-copy primitives skipped) | #406, #407 |
| 20 | 1.5.1 before release: in-feed clearance C (loads going out with `liftRoles: "both"` not counted), rain in films A− | #412 |
| 21 | 1.6 work: `check_scenario` KPIs A, compose lift groups B+, darker rain A, `sky.lamps` A−; regrade A, A, A−, A | #419, #421 |
| 22 | rack-line buffers and telescopic arms B− (loads overlapping at the buffers, a too-small `bufferBeside` accepted); regrade A− | #423 |
| 16 | main after #344 (delivery 2), before 1.2.0: stacking A, weight and balance A−, round A− | #345 (kingpin against the tractor's axles, `suggestRoundOrder` exhaustive for up to 5 free stops, `fixedSeconds` at its mean in the timeline, every bad window reported, clock strings to `"168:00"`, NaN and Infinity in messages, `tolerance` paths, the delivery exports documented) |

Round 13's grades: engine A or B on every feature; data and interop A to C (event-log column choice and the IFC clash check were C, fixed in #274); operations A to C (the network example was stale, fixed in #275); live data and control A to C (fleet write-back's subset rule and `LiveSite` with a finished truck at a door were C, fixed in #273); 3D view A or B; AI A to C (the schema's descriptions and an MCP docs claim were C, fixed in #275); release readiness A to D (the roadmap ticks were D, the publish workflow's draft release, the docs checks and this file C). What it left open is in [TODO.md](TODO.md).

## Measured

- Waiting times within 0.5% of queueing theory for M/M/1, M/D/1, M/G/1, M/M/2 and tandem queues (docs/validation.md). Re-run with rc.8: every table identical.
- Dispatch study, 30 held-out seeds, corridor with reservation traffic: 69.4 → 71.4 loads/h, +2.0 [0.6, 3.3]; with PIBT traffic 52.8 → 85.2, +32.4 [25.4, 39.3], 1.6 times as much. At 10, 25 and 50 vehicles on invented grids (`bench/dispatch-scale.ts`, 20 held-out seeds, a null control): +1–8% at 10 and 25 vehicles, no gain at 50.
- PIBT grid: 1.19×, 1.19×, 1.03× and 0.93× the loads of reservation at 8, 16, 24 and 32 vehicles, now that reservation untangles standoffs by default (it delivers 1.6× to 7.5× what it did). PIBT's fleet-wide stall is at most 4.4 s. A single vehicle stands still for up to 24, 58, 124 and 194 s.
- Fulfilment centre: 3 simulated hours in 11.5 s on one core.
- Simulation step: about 0.7 ms for 8,720 loads and 2.5 ms for 20,000, measured after #106 brought it back from an 18× slowdown. `test/step-cost.test.ts` counts path lookups per step, so a regression like that fails the build.
- Live view with the simulation in a worker: in Chrome a 20,000-load page went from 12 to 46 fps (docs/performance.md).
- Shadow mode: one false alarm in 160 healthy 6-hour runs, and every stoppage caught within 30 minutes, 78 of 80 at exactly 30, the limit (pinned by a test).
- Every example and cookbook scenario conserves loads on seeds 1 to 3 (#132).
- Real data: fitting and calibration on two openly licensed logs (BPI Challenge 2019, and a warehouse picking data set), in docs/real-data.md.

## Bundle sizes

Sizes in 1.6.0, December 28, 2026 (`node scripts/build-standalone.mjs`). For 1.6.0, budgets were raised once each with the maintainer's approval: `scene-cinema.js` 372 → 378.5 and `scene-extra-site.js` 435 → 442 for lamps, `openflow3d-editor.js` 30 → 30.1 and `worker-extra.js` 114.5 → 115.5 for the rack-line buffers. In 1.5.1: For the 1.5.1 in-feed fix, four budgets were raised once, with the maintainer's approval, to measured size plus about 1.5%: `worker.js` 95.5 → 97.5, `live-worker.js` 100 → 102, `plan.js` 90 → 92 and `scene-operations-cinema.js` 413 → 419.5 KiB. In 1.5.0: For lifts that work both ways, five budgets were raised once, with the maintainer's approval, to measured size plus about 1.5%: `scene.js` 291 → 296, `scene-extra.js` 305 → 310, `scene-cameras.js` 306.5 → 311.5, `openwop-viewer.js` 304.5 → 309.5 and `scene-operations.js` 335 → 340.5 KiB. The new `plan.js` (global `OpenFlow3DPlan`, for `openflow3d/plan`) has a budget of 90 KiB, its measured size plus about 1.5% (one-time maintainer approval). The 1.4.0 budgets were raised once each the same way for the storage-aisle stages in the browser (#388), lift groups in the worker scripts and built pages (#391) and the 1.4 grading fixes (#394), and the core budgets about 5% for the 1.1 work. Within 1 KiB of their budgets: `openflow3d-tools.js`, `openflow3d-equipment-extra.js`, `openflow3d-editor.js`, `scene-cinema.js`, `scene-operations-cinema.js`, `worker.js`, `live-worker.js`, `worker-extra.js` and `plan.js`. `openflow3d-editor.js` has about 0 KiB left (30.0 of 30 KiB): any addition to it needs a smaller editor or a raise.

| Bundle | Size (gzipped) | Budget | Headroom |
|---|---|---|---|
| `openflow3d.js` | 337.2 KiB | 340.5 KiB | 3.3 KiB |
| `openflow3d-tools.js` | 42.2 KiB | 43 KiB | 0.8 KiB |
| `openflow3d-equipment-extra.js` | 14.8 KiB | 15 KiB | 0.2 KiB |
| `openflow3d-editor.js` | 30.0 KiB | 30.1 KiB | 0.1 KiB |
| `scene.js` | 292.9 KiB | 296 KiB | 3.1 KiB |
| `scene-extra-site.js` | 436.6 KiB | 442 KiB | 5.4 KiB |
| `scene-extra.js` | 306.7 KiB | 310 KiB | 3.3 KiB |
| `scene-evidence.js` | 296.0 KiB | 298.5 KiB | 2.5 KiB |
| `scene-cameras.js` | 308.1 KiB | 311.5 KiB | 3.4 KiB |
| `scene-cinema.js` | 373.6 KiB | 378.5 KiB | 4.9 KiB |
| `scene-operations.js` | 336.6 KiB | 340.5 KiB | 3.9 KiB |
| `scene-operations-cinema.js` | 415.3 KiB | 419.5 KiB | 4.2 KiB |
| `openwop-viewer.js` | 306.4 KiB | 309.5 KiB | 3.1 KiB |
| `mcp-app.js` | 307.1 KiB | 309.5 KiB | 2.4 KiB |
| `view.js` | 307.2 KiB | 309.5 KiB | 2.3 KiB |
| `worker.js` | 96.7 KiB | 97.5 KiB | 0.8 KiB |
| `live-worker.js` | 101.1 KiB | 102 KiB | 0.9 KiB |
| `worker-extra.js` | 115.0 KiB | 115.5 KiB | 0.5 KiB |
| `bundle-page.js` | 6.4 KiB | 7.5 KiB | 1.1 KiB |
| `plan.js` | 91.0 KiB | 92 KiB | 1.0 KiB |

Pages that show proofs or equipment records load `scene-evidence.js`; other pages load the smaller `scene.js` (#109). Pages built with `--cinema` load `scene-cinema.js`, with `--operations` `scene-operations.js` (or `scene-operations-cinema.js` with both), and with `--cameras` `scene-cameras.js`. With stacker cranes, cube storage or tugger trains, a page loads `scene-extra.js`, or `scene-extra-site.js` if it also has cameras, a film or an operations file. A page made with `build --bundle` starts with `bundle-page.js`, the lock screen that checks and opens the bundle. `plan.js` is `openflow3d/plan` as one script with a global, `OpenFlow3DPlan`, for pages without a bundler. `live-worker.js` is fetched on demand by `WorkerTimeline`. None carries the scenario validator: `openflow3d build` validates a scenario before it writes the page. The `openflow3d.js` budget has been raised three times, from 285 to 300, then 305 (#88), then 310 for round 7's correctness fixes, then 325 for the 1.1 work (24 December 2026), then 335 to run the storage-aisle stages in the browser (26 December 2026, measured size plus about 1.5%; the page scripts and workers were raised the same way), then 340.5 for the 1.4 grading fixes (27 December 2026, measured size plus about 1.5%), each time by the maintainer's decision; #234 then took 2 KiB out of it with the same surface.
