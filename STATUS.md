# Status

Where openflow3d stands, December 14, 2026 (main at de4e335). Plans are in [ROADMAP.md](ROADMAP.md), open work in [TODO.md](TODO.md) and changes in [CHANGELOG.md](CHANGELOG.md).

## Summary

- **Release:** 1.0 release candidate. npm has `1.0.0-rc.6` on the `next` tag, with all of the AI work (roadmap v1.x, phases 0–6). The `latest` tag still points at `1.0.0-rc.2`. Rounds 7 and 8's fixes are on main but not yet in a release.
- **AI roadmap:** phases 0–6 are implemented. Two items stay open: checking the MCP Apps view in two real hosts, and a published benchmark of assistant-built scenarios (see TODO.md).
- **Quality loop:** every feature is graded A to F by independent graders who haven't seen the fixes. The gaps are fixed with a test that fails on the old code, and the loop repeats. Eight rounds have run. From round 8, an A also needs a check that breaks the code on purpose and sees a test fail. Every round-8 finding has a fix on main (#119–#124); round 9 will confirm them.
- **Tests:** 1,659 on main, all passing. `npm run check` (typecheck, build, tests, API and docs checks) gates every merge.
- **Results:** the example scenarios' KPIs (the golden snapshot) only change by a decision recorded in the CHANGELOG. The latest such change was #117 (round 7's divert fix): order cycle times moved slightly in four examples, with throughput and orders completed unchanged. Round 8 changed no results.

## Grades from round 8

Graders worked on main at 4d8be21 (after round 7's fixes, #112–#118). Every grade below A has a fix on main in the PR shown. **These fixes haven't been regraded yet.**

| Area | A | Below A (round 8) | Fixed in |
|---|---|---|---|
| Core engine | Event queue, tracks, routing, sources and sinks, stations, storage aisles, `Buffer`, JSON Schema, determinism, failures | Validator C+ (unbounded order sizes, unchecked types, unknown KPI parts), scenario KPIs B− (warm-up off by a step), docs B, merges and metrics B+, clock, RNG, paths, diverts and timeline A− | #120 |
| Equipment | Station feed guards, vertical lift and buffer | Fleets B (lock-up watch switched off by one failed vehicle), failures B, crew B, workstations, palletizer and records B+, conveyors, sorter and docks A− | #119 |
| AI phases 0–6 | Model decider, decision driver, CMA-ES, env server, bottleneck analysis | Assistant benchmark B (its tools were a stale copy of the MCP tools), surrogate search B+, `evaluateBatch`, `ScenarioEnv` and statistics A− | #122 |
| Renderer and UI | LOD and `renderAt`, USDZ export | `KpiPanel` C (hang), markers and `LineChart` B−, keyboard, picking and translation B, `dispose`, inspector and bundles B+, 12 others A− | #121 |
| Scenario tools and CLI | none | `verifyProof` C (a forged verdict passed), `build --proof` B− (unbounded duration), evidence panel, compare, CLI parsing and OpenWOP pack B, `verify` and the plugin target B+, prove, size, import, check and tools bundle A− | #124 |
| MCP, data, live | Protocol, tasks, every per-call limit, queue caps, sandbox, tool checks, page builder, MCP Apps view, event logs, `fitDistribution`, `calibrate`, `startFromState`, WebSocket | README install line C, SECURITY.md and docs, shadow mode, MQTT, `LiveFleet` and VDA 5050 A− | #123 |

Round 7 (main 5a2c92c, fixed in #112–#118) found the same kinds of gaps at a lower level: the MCP duration cap (C) and queue bounds (C+), `fitDistribution` (B−) and forged proofs passing a quick verify. Round 8 graded the MCP and data fixes A; it found a different forgery, through a full `verifyProof` without equipment records, now fixed in #124.

## Measured

- Waiting times within 0.5% of queueing theory for M/M/1, M/D/1, M/G/1, M/M/2 and tandem queues (docs/validation.md). Re-run row for row.
- Dispatch study, 30 held-out seeds, corridor with reservation traffic: 69.2 → 75.2 loads/h, +6.0 [3.9, 8.0]. With PIBT traffic: +33.6 [20.0, 47.2].
- PIBT grid: 1.85×, 5.14×, 7.73× and 4.10× the loads of reservation at 8, 16, 24 and 32 vehicles. The fleet-wide stall is at most 4.4 s. A single vehicle stands still for up to 24, 58, 124 and 194 s.
- Fulfilment centre: 3 simulated hours in 11.5 s on one core.
- Simulation step: about 0.7 ms for 8,720 loads and 2.5 ms for 20,000, measured after #106 brought it back from an 18× slowdown. `test/step-cost.test.ts` counts path lookups per step, so a regression like that now fails the build.
- Shadow mode: one false alarm in 160 healthy 6-hour runs, and every stoppage caught at exactly 30 minutes, the limit (#118, pinned by a test).
- Queueing tables in docs/validation.md re-run from source in round 8: identical.

## Bundle sizes

Sizes on main de4e335, with every round-8 fix merged. Three bundles are within 1.1 KiB of their budgets, so the next feature that lands in them needs trims or a decision:

| Bundle | Size (gzipped) | Budget |
|---|---|---|
| `openflow3d.js` | 307.5 KiB | 310 KiB |
| `scene-evidence.js` | 286.9 KiB | 287 KiB |
| `openwop-viewer.js` | 284.1 KiB | 285 KiB |
| `scene.js` | 283.9 KiB | 285 KiB |
| `mcp-app.js` and `view.js` | 255.7 KiB | 285 KiB |
| `worker.js` | 65.6 KiB | 80 KiB |
| `openflow3d-tools.js` | 35.3 KiB | 40 KiB |

Pages that show proofs or equipment records load `scene-evidence.js`; other pages load the smaller `scene.js` (#109). The `openflow3d.js` budget has been raised three times, from 285 to 300, then 305 (#88), then 310 for round 7's correctness fixes, each time by the maintainer's decision. `scene-evidence.js` was raised from 285 to 287 KiB for the same round: most of its extra size is the SHA-256 code the evidence check needs.
