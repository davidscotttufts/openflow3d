# To do

Open work for openflow3d, as of December 9, 2026. The current state is in [STATUS.md](STATUS.md), and longer-term plans in [ROADMAP.md](ROADMAP.md).

## Finishing now

- [x] Step-cost fix (#106)
- [x] Scenario-tools and CLI fixes (#107)
- [x] Re-state the README's step-time figure: "about 1.2 ms" for 20,000 loads becomes "about 2.5 ms" (lines 25 and 228; wording in #106's description)

## Grading round 7 (running)

- [ ] Grade the core engine and equipment (not graded since round 5)
- [ ] Grade #97, #99, #102, #104 and #109: gallery selection, walk-view racks and mezzanine, proofs, line sizing, equipment records (also in pages and for assistants), the OpenWOP pack, the proof digest check, the split evidence runtime
- [ ] Re-grade every area fixed after round 6 (#96, #98, #101, #103, #106, #107) to confirm the fixes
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
- [x] `openflow3d prove -o` can overwrite its input scenario (now refused, as are `equip -o` and `size` outputs over the brief)
- [ ] The JSON Schema accepts an empty id that the validator refuses (`minLength: 1` would change the exported type of `scenarioJsonSchema`, so it waits for an API decision)
- [x] A test that times a Buffer's long queue (`test/equipment-gaps.test.ts`, "stays fast with a long queue") uses a wall-clock ratio and failed once under load at 4.009 against 4; replace it with a count

## Needs the maintainer

- [ ] Check the MCP Apps view in Claude Desktop and one other real MCP Apps host (ROADMAP phase 4)
- [ ] Run the paid assistant benchmark: `npm run bench:agents -- --provider anthropic --tasks all --tries 3 --max-usd 10`, then publish its correct, caught and silent-failure rates (ROADMAP phase 4)
- [ ] Test the WebGPU renderer on a machine with a GPU (graded B without one)
- [ ] Publish a release to npm (`openflow3d`) and PyPI (`openflow3d-gym`) with the AI work, and attach a versioned results file
- [ ] Find a site for the first published calibration against real data
- [x] Decide on the bundle budgets: `openflow3d.js` raised to 310 KiB for round 7's fixes (maintainer's decision, December 13). `scene-evidence.js` raised to 287 KiB in the same round (maintainer's decision, December 14); it is at 285.7
