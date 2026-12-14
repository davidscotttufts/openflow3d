# To do

Open work for openflow3d, as of December 14, 2026. The current state is in [STATUS.md](STATUS.md), and longer-term plans in [ROADMAP.md](ROADMAP.md).

## Finishing now

- [x] Step-cost fix (#106)
- [x] Scenario-tools and CLI fixes (#107)
- [x] Re-state the README's step-time figure: "about 1.2 ms" for 20,000 loads becomes "about 2.5 ms" (lines 25 and 228; wording in #106's description)

## Grading rounds

- [x] Round 7 (main 5a2c92c): all six areas graded, every finding fixed (#112–#118)
- [x] Round 8 (main 4d8be21): all six areas graded with break-the-code checks, every finding fixed (#119–#124)
- [ ] Round 9: re-grade all six areas on main to confirm round 8's fixes
- [ ] Stop when a round finds no real bugs, only nits and the items under "Needs the maintainer"

## Small fixes in files owned elsewhere

These are diffs proposed in PR descriptions for whoever maintains README.md. #116 and #121 applied the earlier view, strings and walk-view items.

- [ ] README: the `@next` MCP line. `@next` (1.0.0-rc.6) has all 20 tools; `latest` (rc.2) has the old five-tool server (#123)
- [ ] README: the runtime size figure, 300 → 307 KiB, and the walk-view Shift+S line (#121)
- [ ] README: the determinism rule about taking every random number from `sim.rng` (#120)
- [ ] README: level of detail works on load slots only (#98)

## Known limitations

- [ ] Storage aisles with `queueCapacity` above 3 draw the infeed queue over the feeder belt (#103's note)
- [ ] The synth module's Chrome figure ("262 of 326 loads visible") and the browser rows of docs/performance.md haven't been re-measured in a real browser with a GPU
- [ ] There is no MQTT PINGRESP timeout (never documented as present)
- [x] `openflow3d prove -o` can overwrite its input scenario (now refused, as are `equip -o` and `size` outputs over the brief)
- [ ] The JSON Schema accepts an empty id that the validator refuses (`minLength: 1` would change the exported type of `scenarioJsonSchema`, so it waits for an API decision)
- [x] A test that times a Buffer's long queue (`test/equipment-gaps.test.ts`, "stays fast with a long queue") uses a wall-clock ratio and failed once under load at 4.009 against 4; replace it with a count

## Needs the maintainer

- [ ] Check the MCP Apps view in Claude Desktop and one other real MCP Apps host (ROADMAP phase 4)
- [ ] Run the paid assistant benchmark: `npm run bench:agents -- --provider anthropic --tasks all --tries 3 --max-usd 10`, then publish its correct, caught and silent-failure rates (ROADMAP phase 4)
- [ ] Test the WebGPU renderer on a machine with a GPU (graded B without one)
- [ ] Publish a release to npm (`openflow3d`) and PyPI (`openflow3d-gym`) with the AI work, and attach a versioned results file
- [ ] Find a site for the first published calibration against real data
- [x] Decide on the bundle budgets: `openflow3d.js` raised to 310 KiB for round 7's fixes (maintainer's decision, December 13). `scene-evidence.js` raised to 287 KiB in the same round (maintainer's decision, December 14)
- [ ] `scene-evidence.js` is at 286.9 of 287 KiB after round 8, and `scene.js` and `openwop-viewer.js` are within 1.1 KiB: the next feature there needs trims or a budget decision
- [ ] Publish 1.0.0-rc.7 with rounds 7 and 8's fixes, and decide when `latest` moves off rc.2
