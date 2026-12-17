# Status

Where openflow3d stands, December 17, 2026 (main at 7e9015a, release 1.0.0-rc.8). Plans are in [ROADMAP.md](ROADMAP.md), open work in [TODO.md](TODO.md) and changes in [CHANGELOG.md](CHANGELOG.md).

## Summary

- **Release:** 1.0 release candidate. 1.0.0-rc.8 is the current release, published to the `next` tag and, since December 16, npm's `latest` (until then 1.0.0-rc.2), with rounds 7, 8 and 9's fixes and the features below.
- **New in rc.7:** delivery routes (`openflow3d/delivery`, #133): a multi-stop load plan unloaded stop by stop, with rehandles counted per stop, pallet and compartment, and `openflow3d deliver` ([docs/delivery.md](docs/delivery.md)). A load conservation check (#132): `conservation(sim)`, a "loads conserved" check on every seed of a proof, and a count at the end of `openflow3d run` ([docs/proof.md](docs/proof.md)). A resource-state recorder and `<GanttChart>` (#134): `recordStates(sim)` logs each station, shuttle, lift, vehicle and person's state over time, `openflow3d run --states` writes it, and the React kit draws it ([docs/gantt.md](docs/gantt.md)). Smaller page scripts (#131). The showcase semi-truck's fifth wheel sits under the 1.2 m trailer floor (#138).
- **New in rc.8:** films of a simulation (`openflow3d/cinema`, experimental): a camera path, trucks that dock, a cutaway building, a yard and a furnished hall, people and a sky, all read from simulation time, with the caller's own theme and models, and `openflow3d build --cinema` ([docs/cinema.md](docs/cinema.md)). Not graded yet. A full belt now carries its ideal rate (#146), `connectMqtt` notices a dead link, and a real ONNX model is checked in CI (#144).
- **On main, not released:** how a site is run (`openflow3d/operations`, experimental): booked trucks, yards, doors that unload and load the same truck, people picking from racks, orders released in waves for the truck they were promised, and forklifts that need drivers and charging, in a file beside the scenario ([docs/operations.md](docs/operations.md)). It comes with a log of what every person, vehicle and machine did, why a truck was late, what to change, a forecast for the shift, and a viewer with a timeline, a truck board and labels on the floor. The CLI can check, compare, prove and build offline pages of such a site, and most MCP tools take it. Not graded yet.
- **AI roadmap:** phases 0–6 are implemented. Two items stay open: checking the MCP Apps view in two real hosts, and a published benchmark of assistant-built scenarios (see TODO.md).
- **Quality loop:** every feature is graded A to F by independent graders who haven't seen the fixes. The gaps are fixed with a test that fails on the old code. Nine rounds have run; every finding of rounds 7, 8 and 9 has a fix on main (#112–#130, #136). Round 10 is under way and paused for a handover: its fixes so far are in #183, #184 and #185, and [TODO.md](TODO.md) lists what is open, not graded yet, and how to go on.
- **Tests:** 2,230, all passing in CI (main after #182, December 17); rc.8 had 1,923 in 186 files; rc.7 had 1,861 in 182. `npm run check` (typecheck, build, tests, API and docs checks) gates every merge.
- **Results:** the example scenarios' KPIs (the golden snapshot) only change by a decision recorded in the CHANGELOG. The latest such change is the fairer defaults (#182, after rc.8): separate random streams, merges that take turns, aisles in turn, and grids that untangle; the one before was #117 (round 7's divert fix). #146 (belt capacity, rc.8) leaves them unchanged, but a model with busy belts can give other figures, and an older proof of one may need writing again.

## Grading rounds 7 to 9

| Round | Graded on | Fixed in |
|---|---|---|
| 7 | main 5a2c92c | #112–#118 |
| 8 | main 4d8be21, with a check that breaks the code on purpose and sees a test fail | #119–#124 |
| 9 | main after round 8's fixes | #126 tools, #127 MCP, live and data, #128 UI, #129 equipment, #130 AI, #136 core; also #131 (slimmer pages) and #137 (demo page) |

Round 7 found the MCP duration cap (C), queue bounds (C+), `fitDistribution` (B−) and forged proofs passing a quick verify. Round 8 found a forged verdict passing a full `verifyProof` without equipment records (C), a `KpiPanel` hang (C) and the validator (C+). Round 9's findings are in the CHANGELOG under 1.0.0-rc.7. None of round 9's fixes has been regraded.

Round 10 has found one regression that matters for a release: the merge policy that became the default in #182 can lock up a ring of conveyors with two infeeds. #184 fixes it. Version 1.0.0-rc.8 doesn't have the new default, so it isn't affected by this one.

## Measured

- Waiting times within 0.5% of queueing theory for M/M/1, M/D/1, M/G/1, M/M/2 and tandem queues (docs/validation.md). Re-run with rc.8: every table identical.
- Dispatch study, 30 held-out seeds, corridor with reservation traffic: 69.2 → 71.7 loads/h, +2.5 [1.2, 3.7]. With PIBT traffic: +29.1 [16.5, 41.7]. The weights trained with rc.8 still do better, +6.6 [5.6, 7.6]: five training seeds don't find the best every time.
  Round 10 found that lockups at a drop-off in a dead end held up both sides of this study. With #183 it reads 69.4 → 71.4 loads/h, +2.0 [0.6, 3.3], and with PIBT traffic 52.8 → 85.2, +32.4 [25.4, 39.3]: 1.6 times as much, not three.
- PIBT grid: 1.19×, 1.19×, 1.03× and 0.93× the loads of reservation at 8, 16, 24 and 32 vehicles, now that reservation untangles standoffs by default (it delivers 1.6× to 7.5× what it did). PIBT's fleet-wide stall is at most 4.4 s. A single vehicle stands still for up to 24, 58, 124 and 194 s.
- Fulfilment centre: 3 simulated hours in 11.5 s on one core.
- Simulation step: about 0.7 ms for 8,720 loads and 2.5 ms for 20,000, measured after #106 brought it back from an 18× slowdown. `test/step-cost.test.ts` counts path lookups per step, so a regression like that fails the build.
- Shadow mode: one false alarm in 160 healthy 6-hour runs, and every stoppage caught within 30 minutes, 78 of 80 at exactly 30, the limit (pinned by a test).
- Every example and cookbook scenario conserves loads on seeds 1 to 3 (#132).

## Bundle sizes

Sizes of the main branch on December 15, 2026, after the shader indentation came out (`npm run build`). `openwop-viewer.js` and `openflow3d.js` are within 2 KiB of their budgets, so the next feature that lands in either needs trims or a decision:

| Bundle | Size (gzipped) | Budget |
|---|---|---|
| `openflow3d.js` | 308.0 KiB | 310 KiB |
| `openwop-viewer.js` | 284.0 KiB | 285 KiB |
| `scene-cinema.js` (new in rc.8) | 352.0 KiB | 358 KiB |
| `scene-evidence.js` | 277.7 KiB | 287 KiB |
| `scene.js` | 274.1 KiB | 285 KiB |
| `view.js` | 255.2 KiB | 285 KiB |
| `mcp-app.js` | 254.9 KiB | 285 KiB |
| `worker.js` | 66.4 KiB | 80 KiB |
| `openflow3d-tools.js` | 37.6 KiB | 40 KiB |

Pages that show proofs or equipment records load `scene-evidence.js`; other pages load the smaller `scene.js` (#109). Since #131 neither carries the scenario validator: `openflow3d build` validates a scenario before it writes the page, which took about 9 KiB off each. Pages built with `--cinema` load `scene-cinema.js`, which is `scene-evidence.js` plus the cinema module; its budget went from 308 to 358 KiB for the scenery, look, themes and model files. The delivery module is in no page bundle. The state recorder is a tool in `openflow3d-tools.js` (+2.2 KiB there); `openflow3d.js` carries only a stub for it. The `openflow3d.js` budget has been raised three times, from 285 to 300, then 305 (#88), then 310 for round 7's correctness fixes, each time by the maintainer's decision. `scene-evidence.js` was raised from 285 to 287 KiB in the same round.
