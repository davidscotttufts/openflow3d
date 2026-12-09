# To do

Open work for openflow3d, as of December 9, 2026. The current state is in [STATUS.md](STATUS.md), and longer-term plans in [ROADMAP.md](ROADMAP.md).

## Finishing now

- [ ] Merge the step-cost fix (perf-step-cost): rebase onto #100 and #103's guards, re-measure 20,000 loads, update performance.md, why-openflow3d.md and ROADMAP.md with measured figures, and give the machine and load for each figure
- [ ] Merge the scenario-tools and CLI fixes (fix-tools-round6)
- [ ] Re-state the README's step-time figure (README line about "1.2 ms" for 20,000 loads) to match the new measurements

## Grading round 7 (paused until the maintainer says go)

- [ ] Grade the core engine and equipment (not graded since round 5)
- [ ] Grade #97, #99 and #102: gallery selection, walk-view racks and mezzanine, proofs, line sizing, equipment records, the OpenWOP pack, the proof digest check
- [ ] Re-grade every area fixed after round 6 (#96, #98, #101, the tools fixes and the step-cost fix) to confirm the fixes
- [ ] Fix what round 7 finds, each with a test that fails on the old code
- [ ] Stop when a round finds no real bugs, only nits and the items under "Needs the maintainer"

## Small fixes in files owned elsewhere

These are diffs proposed in #98's description, for whoever maintains the view and README:

- [ ] `src/three/view.ts`: `PCFSoftShadowMap` → `PCFShadowMap`. three r187 removed the soft variant and already draws PCF, so every page stops logging a deprecation warning
- [ ] `onKeyDown`: lower-case single-character keys, so K, N, P, H and S work with Caps Lock or Shift
- [ ] Walk view: document that S walks back there and doesn't read the summary (docs/accessibility.md and keyboardHelp)
- [ ] README: level of detail works on load slots only
- [ ] A `warmingUp(done, total, pct)` Strings entry, so the warm-up progress line can be translated

## Known limitations

- [ ] Storage aisles with `queueCapacity` above 3 draw the infeed queue over the feeder belt (#103's note)
- [ ] The synth module's Chrome figure ("262 of 326 loads visible") hasn't been re-measured in a real browser
- [ ] There is no MQTT PINGRESP timeout (never documented as present)
- [ ] A test that times a Buffer's long queue (`test/equipment-gaps.test.ts`, "stays fast with a long queue") uses a wall-clock ratio and failed once under load at 4.009 against 4; replace it with a count

## Needs the maintainer

- [ ] Check the MCP Apps view in Claude Desktop and one other real MCP Apps host (ROADMAP phase 4)
- [ ] Run the paid assistant benchmark: `npm run bench:agents -- --provider anthropic --tasks all --tries 3 --max-usd 10`, then publish its correct, caught and silent-failure rates (ROADMAP phase 4)
- [ ] Test the WebGPU renderer on a machine with a GPU (graded B without one)
- [ ] Publish a release to npm (`openflow3d`) and PyPI (`openflow3d-gym`) with the AI work, and attach a versioned results file
- [ ] Find a site for the first published calibration against real data
- [ ] Decide on the bundle budget before the next sizeable core feature (`openflow3d.js` is at 303.3 of 305 KiB)
