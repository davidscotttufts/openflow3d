# To do

Open work for openflow3d, as of December 20, 2026. The current state is in [STATUS.md](STATUS.md), and longer-term plans in [ROADMAP.md](ROADMAP.md).

## Grading rounds

- [x] Round 7 (main 5a2c92c): all six areas graded, every finding fixed (#112–#118)
- [x] Round 8 (main 4d8be21): all six areas graded with break-the-code checks, every finding fixed (#119–#124)
- [x] Round 9: all six areas graded again, every finding fixed (#126–#130, #136), plus slimmer page scripts (#131) and the demo page (#137)
- [ ] Round 10 (main 7e9015a): under way, paused for a handover. Details in the next section
- [ ] Stop when a round finds no real bugs, only nits and the items under "Needs the maintainer"

## Round 10: where it stopped

Engine core, equipment, and the 3D view and screens are graded in full, site operations and the tools mostly; two areas are not started. The reports (file, line, command, output, suggested fix for every finding) and the graders' scripts are on the branch `round10-notes`, in [`grading/round10/`](https://github.com/davidscotttufts/openflow3d/tree/round10-notes/grading/round10); its README says how to run them. The branch is for reading, not for merging.

**Pull requests**

| PR | Branch and commit | State | Left to do |
|---|---|---|---|
| [#183](https://github.com/davidscotttufts/openflow3d/pull/183) equipment | `round10-equipment` 71a71bf87c3a31077af4979631c19ce8aadb6538 | Complete, every finding fixed. CI had one failure: a test relied on a seed that no longer locks up twice, now pinned to another seed (December 20) | Merge when CI is green |
| [#184](https://github.com/davidscotttufts/openflow3d/pull/184) ring lockup | `round10-core` 1ddd644216e62e81bb2525b60530b33724a12616 | Complete for this one finding. Types, the new test and four related test files run | The bundled examples' results weren't compared: run `tools/golden.mts` and `tools/ops.mjs` from the notes branch. Merge when CI is green |
| [#185](https://github.com/davidscotttufts/openflow3d/pull/185) 3D view and screens | `round10-ui` 65d799faf4c42104ba6552eedf838e4ea2c34305 | Complete, all 17 findings fixed. Types, API, docs, bundle sizes and 592 tests run; `check:react18` only in CI | Read the diff, then merge when CI is green |

All three add a block at the same place in CHANGELOG.md, so the second and third to merge need main merged in and that conflict settled by keeping every block; #183 and #185 both change `api/signatures.json`, so then run `npm run api -- --write`, `npm run api -- --check` and `npm run build`. #184 must be in the next release: without it the new default merge policy can lock up a ring with two infeeds.

**Open findings, engine core** (`core-report.md`, numbers as there)

- [ ] 2, bug: loads overlap without a warning where a spur leaves and an infeed joins at the same point (`src/core/track.ts`, `connect` and `junctionClear`). Also in rc.8
- [ ] 3, bug: a load wider than it is long overlaps at a divert while its way is down (`track.ts`, `nextFor` against the fallback in `Simulation.route`)
- [ ] 4, gap: `aisleChoice: "rotate"` is uneven when only some aisles hold the item (`src/core/demand.ts`)
- [ ] 5, gap: `atDrawn` forgets a draw of `Infinity`, so `reseed` never draws it again; unclear errors for wrong arguments
- [ ] 6, docs: docs/policies.md and docs/statistics.md still describe the old defaults in three places
- [ ] 7, test: held stock counted as available in a pick release goes unnoticed
- [ ] 8 and 9, nits: loads longer than a belt can overlap across it; two figures in docs/from-simpy.md and docs/tutorial.md are slightly off

**Open findings, site operations** (`ops-report.md`; grades marked (p) are provisional)

- [ ] 1, bug: orders on a pallet aren't linked to it after the first one (`src/operations/links.ts`)
- [ ] 2, bug: a door that unloads and then loads counts one load too few as unloaded when staged loads wait (`src/operations/dock-door.ts`); plan against actual and why-late repeat it
- [ ] 3, bug: a timed stock hold that ends releases stock another hold keeps for good (`src/operations/build.ts`)
- [ ] 4, bug: maintenance doesn't list trucks booked at a yard (`src/operations/maintenance.ts`)
- [ ] 5 and 8, nits: the order of handover tasks; docs/operations.md contradicts itself on battery swaps
- [ ] 6, tests: six deliberate breaks that no test run against them noticed
- [ ] 7, not settled: whether trucks that stay long after `leaveBy` take loads staged after it

**Open findings, scenarios, CLI and tools** (`tools-report.md`)

- [ ] 7, decide before a release: some proofs made with rc.8 no longer verify on main, with a message that reads like tampering, also for scenarios with only diverts, which the CHANGELOG doesn't list. Main needs its own engine version, and the CHANGELOG and docs/proof.md the full list
- [ ] 1, bug: a sound model gets the proof verdict `fail` when its arrivals or service times vary a lot (`src/ai/proof.ts`, the tolerances)
- [ ] 2, bug: `--json` output is cut at 64 KiB through a pipe, seen on macOS (`bin/openflow3d.mjs`, `process.exit` after printing)
- [ ] 3 and 4, bugs: layout import wires to the first station or conveyor in reach, not the nearest, and loses a split without a warning (`src/scenario/layout.ts`)
- [ ] 5 and 6, bugs: `models add` moves unit-fit models off their place, and ones turned with `rotateY`
- [ ] 8, bug: a `ScenarioPool` run never settles after a replacement worker fails to start (`src/worker/pool.ts`)
- [ ] 9 to 15: gaps, stale figures in the docs and nits; three deliberate breaks that no test noticed, among them a wrong t value for six seeds

**Not finished**

- [ ] Site operations and tools: the "Not covered" lists in their reports
- [ ] Not graded: the AI area, and MCP, data, live, embedding and the Python gym
- [ ] Then fix, and grade again with graders who haven't seen the fixes, until only nits are left. `brief.md` has their rules

**After round 10**

- [ ] Release 1.0.0-rc.9. The maintainer approved one npm release after round 10: set the version and CHANGELOG date, update README, STATUS and this file, then push the tag `v1.0.0-rc.9`, which runs `publish.yml` (to `next`). Any later release needs a new approval
- [ ] `openflow3d-gym` on PyPI (approved): the tag `gym-v0.1.0` is pushed and its build passed, but PyPI refused the upload, most likely because the pending publisher on pypi.org has another project name. The maintainer corrects it there (project `openflow3d-gym`, owner `davidscotttufts`, repository `openflow3d`, workflow `publish-gym.yml`, no environment); then `gh run rerun 50060461014 --failed` and check https://pypi.org/project/openflow3d-gym/

## Known limitations

- [x] The synth module's Chrome figure and the browser rows of docs/performance.md: measured again in Chrome on an Apple M5, 17 December 2026 (36 fps with 20,000 loads on a busy machine, where the docs had said 122)
- [x] A 90° corner between two belts passes about 71% of a full belt's rate and an arc of 1 m radius 84%: worked out, and that is the geometric limit (the corner) or within 2% of it (the arc) for boxes that turn about their centre, not a loss in the model (docs/equipment.md, "Capacity"; `test/ring-corner.test.ts`)
- [x] In a full recirculating ring two loads could briefly overlap at a right-angle corner, and the ring could stand still for good: no overlaps and no lock-ups in 160 ring layouts now (there were lock-ups in 12). A load joins a ring from a track only while it leaves the others room to go round (docs/equipment.md, "Junctions"; `test/ring-corner.test.ts`)
- [x] Loads overlapping at a buffer's output and at a 2-place station: both were layouts whose places were too tight for the loads, or a buffer drawn over its output track. Stations and buffers now warn
- [x] Fairer defaults (#182): separate random streams, merges that take turns, aisles in turn, and grids that untangle standoffs; measured before and after in the CHANGELOG

## Needs the maintainer

- [ ] Check the MCP Apps view in Claude Desktop and one other real MCP Apps host (ROADMAP phase 4)
- [ ] Run the paid assistant benchmark: `npm run bench:agents -- --provider anthropic --tasks all --tries 3 --max-usd 10`, then publish its correct, caught and silent-failure rates (ROADMAP phase 4)
- [x] Test the WebGPU renderer on a machine with a GPU: done on an Apple M5; it found and fixed dark `studio` and `warehouse` lighting (docs/usd-webgpu.md). CI still has no GPU
- [ ] Correct the pending publisher for `openflow3d-gym` on pypi.org (see "After round 10"). Also attach a versioned results file to a release
- [ ] Find a site for the first published calibration against real data
- [x] npm `latest` moved from 1.0.0-rc.2 to 1.0.0-rc.8 (December 16). Release candidates publish to `next` only, so each later one needs `npm dist-tag add openflow3d@<version> latest` to become the default
- [x] Bundle headroom: trimming three.js in the standalone build left `openwop-viewer.js` at 274.9 of 285 KiB (10.1 KiB left) and `openflow3d.js` at 303.9 of 310 KiB (6.1 KiB left)
