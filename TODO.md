# To do

Open work for openflow3d, as of December 16, 2026. The current state is in [STATUS.md](STATUS.md), and longer-term plans in [ROADMAP.md](ROADMAP.md).

## Grading rounds

- [x] Round 7 (main 5a2c92c): all six areas graded, every finding fixed (#112–#118)
- [x] Round 8 (main 4d8be21): all six areas graded with break-the-code checks, every finding fixed (#119–#124)
- [x] Round 9: all six areas graded again, every finding fixed (#126–#130, #136), plus slimmer page scripts (#131) and the demo page (#137)
- [ ] Round 10: not started, by the maintainer's decision; 1.0.0-rc.7 and 1.0.0-rc.8 release what is on main
- [ ] Stop when a round finds no real bugs, only nits and the items under "Needs the maintainer"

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
- [ ] Publish `openflow3d-gym` to PyPI: add the pending publisher on pypi.org (steps in `.github/workflows/publish-gym.yml`), then push the tag `gym-v0.1.0`. Also attach a versioned results file to a release
- [ ] Find a site for the first published calibration against real data
- [x] npm `latest` moved from 1.0.0-rc.2 to 1.0.0-rc.8 (December 16). Release candidates publish to `next` only, so each later one needs `npm dist-tag add openflow3d@<version> latest` to become the default
- [x] Bundle headroom: trimming three.js in the standalone build left `openwop-viewer.js` at 274.9 of 285 KiB (10.1 KiB left) and `openflow3d.js` at 303.9 of 310 KiB (6.1 KiB left)
