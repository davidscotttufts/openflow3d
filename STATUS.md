# Status

Where openflow3d stands, December 26, 2026 (release 1.3.0). Plans are in [ROADMAP.md](ROADMAP.md), open work in [TODO.md](TODO.md) and changes in [CHANGELOG.md](CHANGELOG.md).

## Summary

- **Release:** 1.3.0 (December 26, 2026), a minor release, published to the `latest` tag when `v1.3.0` is pushed and the publish run is approved. It is backwards compatible with 1.2.0: the twin artifact and backend tools, mounting inside a host app, believable load motion and opt-in motion timing, imported plant models and tiles, equipment positions, binary FMUs, analog live values, and, from the OpenFlow3D Studio session, the timeline, physical camera, project manifest, brick library and rig formats (#347 to #377). One example moves a load between two places at the end of some runs; see "Results change" in the CHANGELOG's 1.3.0 section. 1.2.0 (December 25, 2026) is delivery 2, in the experimental `openflow3d/delivery`: stacking rules and a per-pallet check (#342), weight and balance per stop (#343), round timing, time windows, duty hours and cost (#344) and round 16's fixes (#345). No KPI or counter of the examples changes, and `simulateDelivery` without the new options gives the same results; see "Results change" in the CHANGELOG's 1.2.0 section. 1.1.0 (December 24, 2026), a minor release, was backwards compatible with 1.0.0 and added the 1.0.1 fixes (#313, #314), the API additions that waited for 1.0 (`Source.setRate`, `<track>.divertBlocked`, pick areas' `batchWait`, step-by-step runs, `isMissingThree`; #315, #317–#321), wave 5's experimental entry points `openflow3d/tracks`, `openflow3d/areas`, `openflow3d/building` and `openflow3d/layers` with the floor demo (#322–#325, #327–#329, #332), the extra equipment in the editor, capacity workers, a no-bundler script and built pages (#326, #333, #334), rack geometry options (#330, #335) and round 15's fixes (#338). No KPI of the examples changes; see "Results change" in the CHANGELOG's 1.1.0 section. 1.0.0 (December 23, 2026) was the first stable release. The core API and the scenario format are stable and follow semantic versioning (docs/api.md); entry points marked experimental there may still change in a minor release. Since rc.10, 1.0.0 had round 14's fixes (#304, #310), the docs import check (#309) and the roadmap's wave 5 (#306); no results of valid scenarios change. rc.10 added stacker cranes, cube-grid storage and tugger trains (`openflow3d/equipment-extra`), OpenUSD layout import (`openflow3d/usd/import`), the training course, the CodeQL fixes and the supply-chain hardening. What changes results since rc.8 is listed under "Results change" in the CHANGELOG.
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

Sizes in 1.3.0, December 26, 2026 (`node scripts/build-standalone.mjs`): `scene-extra.js` has a budget of 292 KiB and `scene-extra-site.js` 420 KiB, both raised once with the maintainer's approval for the 1.3 view additions. The core budgets were raised about 5% for the 1.1 work. Within 2 KiB of their budgets: `openflow3d-equipment-extra.js`, `openflow3d-editor.js`, `scene-extra.js` and `bundle-page.js`. The `scene-extra.js` budget was raised 287 → 288 for the storage-aisle front moves, then 288 → 292 KiB for the motion view option (one-time maintainer approval 2026-12-25 for motion); with the unreleased motion work it is 288.1 KiB.

| Bundle | Size (gzipped) | Budget | Headroom |
|---|---|---|---|
| `openflow3d.js` | 310.7 KiB | 325 KiB | 14.3 KiB |
| `openflow3d-tools.js` | 39.9 KiB | 42 KiB | 2.1 KiB |
| `openflow3d-equipment-extra.js` | 14.8 KiB | 15 KiB | 0.2 KiB |
| `openflow3d-editor.js` | 28.3 KiB | 30 KiB | 1.7 KiB |
| `scene.js` | 272.9 KiB | 285 KiB | 12.1 KiB |
| `scene-extra-site.js` | 411.8 KiB | 415 KiB | 3.2 KiB |
| `scene-extra.js` | 286.7 KiB | 292 KiB | 5.3 KiB |
| `scene-evidence.js` | 276.2 KiB | 287 KiB | 10.8 KiB |
| `scene-cameras.js` | 288.0 KiB | 298 KiB | 10.0 KiB |
| `scene-cinema.js` | 350.9 KiB | 358 KiB | 7.1 KiB |
| `scene-operations.js` | 314.5 KiB | 330 KiB | 15.5 KiB |
| `scene-operations-cinema.js` | 390.5 KiB | 405 KiB | 14.5 KiB |
| `openwop-viewer.js` | 283.2 KiB | 295 KiB | 11.8 KiB |
| `mcp-app.js` | 285.1 KiB | 295 KiB | 9.9 KiB |
| `view.js` | 285.0 KiB | 295 KiB | 10.0 KiB |
| `worker.js` | 74.3 KiB | 84 KiB | 9.7 KiB |
| `live-worker.js` | 80.5 KiB | 84 KiB | 3.5 KiB |
| `worker-extra.js` | 92.4 KiB | 100 KiB | 7.6 KiB |
| `bundle-page.js` | 6.4 KiB | 7.5 KiB | 1.1 KiB |

Pages that show proofs or equipment records load `scene-evidence.js`; other pages load the smaller `scene.js` (#109). Pages built with `--cinema` load `scene-cinema.js`, with `--operations` `scene-operations.js` (or `scene-operations-cinema.js` with both), and with `--cameras` `scene-cameras.js`. With stacker cranes, cube storage or tugger trains, a page loads `scene-extra.js`, or `scene-extra-site.js` if it also has cameras, a film or an operations file. A page made with `build --bundle` starts with `bundle-page.js`, the lock screen that checks and opens the bundle. `live-worker.js` is fetched on demand by `WorkerTimeline`. None carries the scenario validator: `openflow3d build` validates a scenario before it writes the page. The `openflow3d.js` budget has been raised three times, from 285 to 300, then 305 (#88), then 310 for round 7's correctness fixes, then 325 for the 1.1 work (24 December 2026), then 335 to run the storage-aisle stages in the browser (26 December 2026, measured size plus about 1.5%; the page scripts and workers were raised the same way), each time by the maintainer's decision; #234 then took 2 KiB out of it with the same surface.
