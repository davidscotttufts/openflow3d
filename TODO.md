# To do

Open work for openflow3d, as of December 16, 2026. The current state is in [STATUS.md](STATUS.md), and longer-term plans in [ROADMAP.md](ROADMAP.md).

## Grading rounds

- [x] Round 7 (main 5a2c92c): all six areas graded, every finding fixed (#112–#118)
- [x] Round 8 (main 4d8be21): all six areas graded with break-the-code checks, every finding fixed (#119–#124)
- [x] Round 9: all six areas graded again, every finding fixed (#126–#130, #136), plus slimmer page scripts (#131) and the demo page (#137)
- [ ] Round 10: not started, by the maintainer's decision; 1.0.0-rc.7 and 1.0.0-rc.8 release what is on main
- [ ] Stop when a round finds no real bugs, only nits and the items under "Needs the maintainer"

## Known limitations

- [ ] The synth module's Chrome figure ("262 of 326 loads visible") and the browser rows of docs/performance.md haven't been re-measured in a real browser with a GPU
- [ ] A 90° corner between two belts passes about 71% of a full belt's rate and an arc of 1 m radius 84%, because loads turn as rigid boxes about their centre (docs/equipment.md, "Capacity")
- [ ] In a full recirculating ring whose loads differ in size, two loads can briefly overlap at a right-angle corner: 4 of 48,000 one-second samples over 40 ring layouts, all in one layout and at one corner (3 before the junction rule changed). The same layouts lock up in 3 of 40 cases when the ring is filled faster than its stations empty it
- [x] Loads overlapping at a buffer's output and at a 2-place station: both were layouts whose places were too tight for the loads, or a buffer drawn over its output track. Stations and buffers now warn
- [ ] Operations files work with `run`, `check` and `validate`, not yet with `prove`, `compare` or `build`. `check` doesn't trace the destinations of booked trucks' loads and picked orders beforehand; a load that can't be routed still shows in the run

## Needs the maintainer

- [ ] Check the MCP Apps view in Claude Desktop and one other real MCP Apps host (ROADMAP phase 4)
- [ ] Run the paid assistant benchmark: `npm run bench:agents -- --provider anthropic --tasks all --tries 3 --max-usd 10`, then publish its correct, caught and silent-failure rates (ROADMAP phase 4)
- [ ] Test the WebGPU renderer on a machine with a GPU (graded B without one)
- [ ] Publish `openflow3d-gym` to PyPI, and attach a versioned results file to a release
- [ ] Find a site for the first published calibration against real data
- [x] npm `latest` moved from 1.0.0-rc.2 to 1.0.0-rc.8 (December 16). Release candidates publish to `next` only, so each later one needs `npm dist-tag add openflow3d@<version> latest` to become the default
- [x] Bundle headroom: trimming three.js in the standalone build left `openwop-viewer.js` at 274.9 of 285 KiB (10.1 KiB left) and `openflow3d.js` at 303.9 of 310 KiB (6.1 KiB left)
