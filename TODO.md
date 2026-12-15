# To do

Open work for openflow3d, as of December 15, 2026. The current state is in [STATUS.md](STATUS.md), and longer-term plans in [ROADMAP.md](ROADMAP.md).

## Grading rounds

- [x] Round 7 (main 5a2c92c): all six areas graded, every finding fixed (#112–#118)
- [x] Round 8 (main 4d8be21): all six areas graded with break-the-code checks, every finding fixed (#119–#124)
- [x] Round 9: all six areas graded again, every finding fixed (#126–#130, #136), plus slimmer page scripts (#131) and the demo page (#137)
- [ ] Round 10: not started, by the maintainer's decision; 1.0.0-rc.7 releases what is on main
- [ ] Stop when a round finds no real bugs, only nits and the items under "Needs the maintainer"

## Known limitations

- [ ] Storage aisles with `queueCapacity` above 3 draw the infeed queue over the feeder belt (#103's note)
- [ ] The synth module's Chrome figure ("262 of 326 loads visible") and the browser rows of docs/performance.md haven't been re-measured in a real browser with a GPU
- [ ] There is no MQTT PINGRESP timeout (never documented as present)
- [ ] The JSON Schema accepts an empty id that the validator refuses (`minLength: 1` would change the exported type of `scenarioJsonSchema`, so it waits for an API decision)

## Needs the maintainer

- [ ] Check the MCP Apps view in Claude Desktop and one other real MCP Apps host (ROADMAP phase 4)
- [ ] Run the paid assistant benchmark: `npm run bench:agents -- --provider anthropic --tasks all --tries 3 --max-usd 10`, then publish its correct, caught and silent-failure rates (ROADMAP phase 4)
- [ ] Test the WebGPU renderer on a machine with a GPU (graded B without one)
- [ ] Publish `openflow3d-gym` to PyPI, and attach a versioned results file to a release
- [ ] Find a site for the first published calibration against real data
- [ ] Tag and publish 1.0.0-rc.7 to npm (`next`), then decide when `latest` moves off 1.0.0-rc.2
- [ ] Bundle headroom: `openwop-viewer.js` is at 284.2 of 285 KiB (0.8 KiB left) and `openflow3d.js` at 308.3 of 310 KiB (1.7 KiB left). The next feature in either needs trims or a budget decision
