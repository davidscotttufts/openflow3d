# To do

Open work for openflow3d, as of December 30, 2026 (1.8.1). The current state is in [STATUS.md](STATUS.md), and longer-term plans in [ROADMAP.md](ROADMAP.md).

## Grading rounds

- [x] Rounds 7 to 9: every finding fixed (#112–#130, #136), plus slimmer page scripts (#131) and the demo page (#137)
- [x] Round 10 (main 7e9015a): every area graded, every finding fixed (#183–#185, #187–#202)
- [x] Round 11: every finding fixed (#203–#209)
- [x] Round 12, with the features of #210–#217: every finding fixed (#218–#227, #239, #240)
- [x] Round 13 (main 81bae89, before rc.9): seven areas graded, every finding fixed or listed below (#272–#275, #278, #280)
- [x] Round 14 (main 3a64c9b, rc.10, before 1.0.0): four areas graded (engine B+, operations and live data B, 3D view B, AI and docs A−), every real bug fixed (#304, #310); the minor findings are under "After 1.0"
- [x] Round 15 (main after the 1.1, wave 5 and extra-equipment merges, before 1.1.0): three graders (core A− to B, wave 5 B to A−, extra equipment A, the editor palette B), every bug and docs finding fixed (#338)
- [x] Round 17 (the 1.3 work, before 1.3.0): twin artifact, host mounting and the Studio formats graded A or A−, the twin and round 17 areas B until line-wrapped base64 was accepted; every blocker fixed in the 1.3 train (#366, #377)
- [x] Round 18 (the 1.4 work, before 1.4.0): storage aisles mostly A (front lanes B until the in-only front was refused), routes, pass-through and lift groups A, A− and A, the brick library B− to A until #393, cross-cutting A and B; every blocker fixed in the 1.4 train (#391–#394, #396)
- [x] Round 19 (the 1.5 work, before 1.5.0): fit A−, rig A, plan B, `liftRoles` A, checks, editor, model slot and references A, bundlers B, results A; on regrade bundlers A−, plan decoding A and the GLB cap C until #407 (zero-copy primitives were skipped); every blocker fixed (#406, #407)
- [x] Round 16 (delivery 2, before 1.2.0): stacking A, weight and balance A−, round A−; every finding fixed (#345)
- [ ] Stop when a round finds no real bugs, only nits and the items under "Needs the maintainer"

## After the 1.8.1 release

- [x] Grading round 31 (regrade after #463 and #464, storage aisles A and path tracer A): low findings only, recorded in STATUS.md; the docs gap (docs/equipment.md, "Which job a lift takes next", didn't say that with `liftLoads` 2 or more a trip's oldest load may leave after younger ones from the same trip) is fixed in 1.8.1
- [ ] Info: the path tracer on WebGPU reports only the second device attempt's reason. In `src/photoreal/engine.ts` (about line 564) `start(true).catch(() => start(false))` drops the first attempt's error, so `PhotorealUnsupportedError` names why the retry without the larger limits failed, not why the first request did
- [ ] Info: `worker.js` is at its budget exactly (97.5 of 97.5 KiB): the next addition to it needs trimming elsewhere in it or a raise approved by the maintainer

## After the 1.8.0 release

- [x] Grading round 30 (regrade after #461, A): minor findings only; the docs' heap figure (WebGL 2's alone) is fixed in 1.8.0, the WebGPU fallback is the item below (recorded in STATUS.md)
- [x] Path tracer on WebGPU: in `src/photoreal/engine.ts` (about lines 533–545) the retry without the larger device limits never runs. If requesting them fails, three.js quietly falls back to WebGL, and the render dies with a raw "Uniform storageTexture not implemented" error instead of a clear unsupported error. It can't happen on real hardware, as the limits are copied from the adapter; fix it by detecting the fallback and throwing `PhotorealGpuError` (fixed in #463: three.js's fallback is turned off, so the retry without the larger limits runs; no device at all throws `PhotorealUnsupportedError` naming WebGPU's reason, as the docs' Errors table and the other WebGPU start failures do, not `PhotorealGpuError`, which is for errors while tracing)
- [ ] Grading round 27 (regrade after #457, A−): its low findings are the items below; record their fixes in STATUS.md
- [x] Storage aisles with `liftLoads` 4 and `feedBeside` (`"both"`, and `"split"` too: 0.307 m): a lift handing a load across to the in-buffer on the other side moves it about 5 m (1.7 m across, then 3.5 m along to the buffer's lift end) in its 1.5 s handling time: steps of up to 0.31 m between 0.05 s samples with `"both"` and 0.307 m with `"split"` (`feedX` 0.2, seed 21, 7200 s; 0.29 at `feedX` 0.5, under 0.3 with `liftLoads` 3 or less). Give a long hand-over more time, or set loads down nearer the lift. Fixed: a long move blends in a steady speed, peaking at 4.6 m/s in the same time (largest step 0.285 m over `liftLoads` 3 to 6)
- [x] Storage aisles with `liftLoads` 4 and `queueCapacity` 3: the output track's first load overlaps the out-feed's last place for 0.35 s (7 samples at 0.05 s), with or without `feedX`. Older than 1.7.0; see `src/core/equipment/storage.ts` around lines 1369–1371. Fixed: the next load out waits at the outfeed's far end, and the queue moves on out as a lift books places (0 overlaps, slow outputs too)
- [ ] The command line's `openflow3d usd` has no `--operations`, so `--embed-scenario` there still writes the scenario alone (the API's `exportAnimatedUSD` writes the operations)
- [ ] Rigs on instances: the view's own instanced slots (an aisle's loads, shuttles and lifts) are still not rigged by the view; `applyRigInstance` is for copies a host draws itself
- [ ] `three-gpu-pathtracer` (0.0.28), `three-mesh-bvh` (0.9.18), `spark` (2.4.0) and `web-ifc` (0.0.79) stay behind for API reasons (`openflow3d/photoreal` needs the WebGL 2 path tracer, outside `PATH_TRACER_RANGE` from 0.0.29)
- [ ] Size headroom: `openflow3d-editor.js` (30.1 of 30.1 KiB), `worker.js` (97.5 of 97.5) and `live-worker.js` (101.9 of 102) have about 0.1 KiB or less left: the next change to them needs a smaller script or a raise approved by the maintainer

## After the 1.7.1 release

- [x] Path tracer on a real GPU: checked on an Apple M5 with WebGL 2 and WebGPU (#459), and the findings of that check (#460) and of the independent regrade (#461) fixed; see "Known limitations" and docs/photoreal.md, "Tested on real hardware"
- [x] Grading rounds 28 and 29 (the real-GPU check, partly failed with 3 findings; the independent GPU regrade, B): recorded in STATUS.md, fixed in #460 and #461

## After the 1.7.0 release

- [x] Grading round 25: the final soak of 1.7.0 before `v1.7.0` is tagged; record it in STATUS.md (done: round 25 in STATUS.md, fixed in #456)
- [x] Storage aisles with `feedX` near the lifts (0 to about 0.3; "split" too, as in 1.6.0): the in-feed's next load moves up into the lift's place while the lift (with a load) is still within a load's height of the transfer height, as at level 0 with `firstLevel` 0.6 and `transferHeight` 0.8. Sampled every 0.05 s over 1200 s with `queueCapacity` 3: 1951 to 2984 infeed+lift overlaps with "both", 2022 with "split". The in-feed's loads also overlap each other there (73 to 144; about 950 to 1300 with `liftLoads: 2`). `queueCapacity: 1` avoids both. Fix: hold the in-feed's queue back from a place a lift's carriage stands in (a deferred `shifting`), or put the feed beside the lift rather than in its line. With `feedX` 0.5 or more the lifts stand in the level buffers (`bufferX` doesn't follow `feedX`): start the buffers behind the lift. `liftLoads` above 1 with `feedX` is the same case. Worse in 1.7.0 in one mix (final soak): "both", `liftLoads: 2`, `bufferBeside`, arms and `feedX` 0.2 or 0.5 go from about 900 to 3,260 infeed+lift overlaps per 7200 s (seed 13), and infeed+outfeed and out-buffer+outfeed overlaps (3 to 13 each) appear in 20 `feedX` layouts that had none (loads now wait on the feeds' places behind the two lifts' carriages, and the level buffers start behind the lift: 0 overlaps of any kind over the 432-run soak matrix; fixed in 1.7.1, #456; see the CHANGELOG)
- [x] After #456: one lift at `feedX` still had the feeds' first place in its own (1,553 to 2,467 overlaps per 7200 s); the documented track end didn't allow for the carriage offset; the offset's "1.4 m" was 2.1 m at `liftLoads` 4; a lift took a still-rolling out-buffer load with rack-line buffers (steps up to 0.39 m) and racks three deep with arms pulled a still-rolling in-buffer load (10 overlaps) (all fixed in 1.7.1, #457; see the CHANGELOG)

## After the 1.6.0 release

- [x] Storage aisles with `liftRoles: "both"`: a lift reaching the buffer on the far side crosses the other lift's line (22 overlaps in 600 s at the lifts, lift-to-lift 29 → 56 with rack-line buffers); older than the buffers (v1.5.1 has 98 at the lifts without them) (a lift reaches across only while the other's line is clear at that height; lifts prefer their own side: cookbook 492 → 454 lines/h, split 453)
- [x] Telescopic arms with failures and no rack-line buffers: lift+shuttle overlaps 65 → 80 (the lift doing a down lift's work crossed beside the buffers and through the shuttles' line; now by the lifts, once the other has stopped)
- [x] The validator quotes rounded numbers ("must be ≤ 20 (got 20)" for 20.0001, `validate.ts` number formatting)
- [x] `bufferBeside` range message can be impossible ("10.5 to 10 m" with `slotDepth: 20`); the schema's minimum 0 is looser than the real floor; the API has no 10 m cap while the docs give one
- [x] Gallery: labels overlap on small stations in the 2D plan page; the compose page's USDZ download handler is repeated inside another button's handler
- [x] Storage aisles with `liftRoles: "both"` and `feedX`: two lifts waited for each other for ever (a lift coming down to the in-feed's height and the lift that could clear it); `feedBeside` loads crossing to the other side through the buffers and the in-feed (11 and 37 overlaps); `liftLoads: 2` loads passing through each other on the lift (579 lift and 990 in-feed overlaps over 3600 s); `feedBeside` checked the same in code as in a scenario
- [x] The maintainer: `next` is still 1.2.0: move it to 1.6.0 (`npm dist-tag add openflow3d@1.6.0 next`, needs an npm login) or remove it (done: `next` removed on 2026-12-29; npm shows only `latest`)

## After the 1.5.1 release

- [x] The maintainer: `next` is still 1.2.0: move it to 1.5.1 (`npm dist-tag add openflow3d@1.5.1 next`, needs an npm login) or remove it (done: `next` removed on 2026-12-29; npm shows only `latest`)

## After the 1.5.0 release

- [x] The maintainer: `next` is still 1.2.0: move it to 1.5.0 (`npm dist-tag add openflow3d@1.5.0 next`, needs an npm login) or remove it; the docs install `@latest`. This replaces the 1.4.0 and 1.3.0 items below (done: `next` removed on 2026-12-29; npm shows only `latest`)
- [ ] Older `meshFromGlb` messages can still print "undefined" or "NaN" for a missing or bad value; make them name the field and the value as the new ones do
- [ ] `openflow3d-editor.js` is at its budget (30.0 of 30 KiB): the next editor change needs a smaller editor or a raise approved by the maintainer
- [ ] The bundler fix (`sideEffects` and the entries that register the storage-aisle modules) is tested with Vite and esbuild only: add Rollup to `test/bundle-entries.test.ts`
- [ ] Storage aisles: with an in-feed queue longer than one, loads moving up the queue still pass under a lifted load before it is clear (as before #409); pallets in a short in-feed queue overlap the same way
- [ ] Storage aisles: loads going out can overlap at a level's out-buffer while a lift takes one off it, and while a lift carries a load from the in-feed across to the far lift (about 800 samples in 600 s in `test/storage-front.test.ts`'s retrieving runs); give them the same clearance rule
- [x] Films outdoors: lamps for a plant with no building round it (at night it is black), and a darker rain colour by day (asked by the OpenFlow3D Studio session)

## After the 1.4.0 release (the maintainer)

- [x] `next` is still 1.2.0: move it to 1.4.0 (`npm dist-tag add openflow3d@1.4.0 next`, needs an npm login) or remove it; the docs install `@latest`. This replaces the 1.3.0 item below (done: `next` removed on 2026-12-29; npm shows only `latest`)

## After the 1.3.0 release (the maintainer)

- [x] `next` is still 1.2.0: move it to 1.3.0 (`npm dist-tag add openflow3d@1.3.0 next`, needs an npm login) or remove it; the docs install `@latest` (done: `next` removed on 2026-12-29; npm shows only `latest`)

## After the 1.2.0 release (the maintainer)

- [x] `next` moved to 1.2.0 by the maintainer (25 December 2026); `latest` and `next` are both 1.2.0
- [x] The repository variable `NPM_PRERELEASE_TAG` is removed (25 December 2026): a later release candidate goes to `next`

## Assistant benchmark

Next benchmark round (each changes a task, so the published rates of 22 December 2026 stay as run until the next paid run, which needs the maintainer's yes):

- [x] `shared-crew` grades work only (from reaching a station to finishing), so a crew that walks home measures 45 s like the reference; regraded offline: the final run's silent Haiku attempt is correct, the rest unchanged
- [x] "keeping up" names stations placed one after another (each load worked at every one) when work piles up, with the spur fix

Done:

- [x] Round 1: ambiguous tasks fixed, station-output and fleet-traffic checks (#270)
- [x] Round 2: the crew band, a fleet-lockups check, run-time warnings to the model, lane and exit text in the schema (#276)
- [x] Round 3: station-places check, spur hint, KPI and capacity text in the schema (#279)
- [x] The final paid run, by the maintainer with their own key, on main 2e41da8 (22 December 2026): Sonnet 5.5 87 of 87 correct (stopped at its cost limit before `palletizer`), Haiku 5.5 88 of 90 correct, 1 flagged, 1 silent
- [x] Publish the rates with their intervals and the JSON files that recorded them (docs/ai.md, "Results"; `bench/agents/published/`)

## Left open by round 13

Release readiness (`release` area):

- [x] `check:docs` type-checks every ```` ```ts ```` and ```` ```tsx ```` block, not only ```` ```ts run ```` ones: fragments get their surrounding declarations from `<!-- ts-prelude -->` comments, and ```` ```ts no-check ```` marks a block that is partial on purpose (one, in docs/assistant.md). Pages with code but still no runnable example need a browser, a GPU, a broker or workers: accessibility, api, assets, capacity, embedding, learning, live, react

Other areas, left as they are on purpose (each PR says why):

- [x] `handover` writes its HTML to stdout without `-o` (kept for redirects; a terminal now gets a hint on stderr); `stock-scan --now` takes seconds or a clock time HH:MM[:SS] (`clockSeconds`)
- [x] LiveConveyor accepts negative and fractional `counter` values by default (bridge maps use `counter` for signed or scaled analog values, so they stay); an `analog` message kind now carries those, and `counters: 'strict'` checks counters (negative and fractional invalid, a fall counted as a reset)

## After 1.0

- [x] ROADMAP v1.z wave 5 (tracks from location systems with replay and follow, paths and heat maps from them, areas with live figures, building systems and rules, layers, and the floor demo page): in 1.1.0 (#322–#325, #327–#329, #332, #338)

- [x] Round 14 minor findings, for 1.0.x: the SKU, dock and self-loop warnings, the sorter carrier check, the `run --csv` end row, the empty `mean` KPI documented, and the LiveSite and drop-folder fixes (1.0.1, released in 1.1.0)

- [x] `LiveSite.planAgainstActual()` uses the reported loads for the work done up to `now` and forecasts from the site as it is (1.1.0)

Each changes counters, results or the frozen API, so it waited for 1.0 (docs/api.md); all are in 1.1.0:

- [x] A missing `three`: `isMissingThree` and `missingThreeMessage` for apps that load a drawing entry with `import()` (docs/api.md). A wrapper per entry point would need top-level await and every export listed again, changing how bundlers load them, so it isn't done; the CLI words it already
- [x] A "blocked divert" counter on `Track` (`<id>.divertBlocked`, named by the sanity checks) (loads that waited at a divert for an exit that was full), so the assistant and the sanity checks can say why a station is starved. It adds a counter to every run's output (#276)
- [x] A public hook to change a `Source`'s rate during a run (`setRate`, `override`), used by `openflow3d/cosim` and `openflow3d/sd`
- [x] Pick areas: an option to wait, up to a set time, for a full batch before a tour starts (`batchWait`)
- [x] Stepwise variants (`…Async` and `…Steps`; step by step, with a progress callback and a way to stop, for a page or a worker) of `tryChanges`, `delayImpact`, `planAgainstActual`, `proveScenario` and `forecastTrucks`, which today run all their replications in one call

## Known limitations

- [x] The synth module's Chrome figure and the browser rows of docs/performance.md: measured again in Chrome on an Apple M5, 17 December 2026
- [x] A 90° corner between two belts passes about 71% of a full belt's rate and an arc of 1 m radius 84%: the geometric limit, not a loss in the model (docs/equipment.md, "Capacity")
- [x] A full recirculating ring no longer locks up or overlaps at a corner (docs/equipment.md, "Junctions"; `test/ring-corner.test.ts`)
- [x] Run the path tracer's (`openflow3d/photoreal`) manual check on a real GPU: done on an Apple M5, 30 December 2026 (docs/photoreal.md, "Tested on real hardware"). CI still has no GPU
- [x] Path tracer on a real GPU: the three problems the M5 check found are fixed and checked again on the M5 (docs/photoreal.md, "Tested on real hardware", "What was fixed"):
  - the same still twice is now identical, pixel for pixel: the blue-noise texture is made under a seeded `Math.random`, the traced meshes and lights get uuids in the order made (the tracer sorts by them), and the first render in a page no longer draws some surfaces in another material's colour (a throwaway 16 × 16 tracer first)
  - stills no longer come back black: openflow3d waits for the GPU after each draw, chooses `tiles` from the size, throws `PhotorealSizeError` past the device's limits and `PhotorealBlackFrameError` instead of handing over a black frame
  - every frame of a film starts its samples as the first does: the tracer's reset left its strata unshuffled, so frames after the first were darker (they were the wrong ones, not frame 0)
- [x] Path tracer, second real-GPU check (an independent regrade on the M5, both backends): its three findings are fixed (docs/photoreal.md, "What was fixed"):
  - genuinely dark scenes (lights at intensity 0, environment 0) render black without a false `PhotorealBlackFrameError`: only lights that give light count
  - WebGPU at 8192 × 8192 no longer returns a black image: it asks the adapter for its largest buffers, checks the size (`PhotorealSizeError`), turns GPU validation errors into `PhotorealGpuError` and checks for black frames (which found, and now fixes, 1-sample WebGPU renders coming back empty)
  - a moving film's frames equal the stills at their times exactly: each frame builds its BVH afresh rather than refitting, and traced meshes get uuids from the mesh they copy

## Needs the maintainer, or hardware and people the project doesn't have

- [ ] Check the MCP Apps view in a second real MCP Apps host and add it to the table in docs/ai.md (Claude Desktop 19.56994.1 passed on 22 December 2026; ROADMAP v1.x phase 4, v1.z wave 1)
- [x] Rerun the paid assistant benchmark (above)
- [ ] Planned, each needing something real (ROADMAP v1.z waves 1 and 3, "Later and ideas"):
  - an IP camera, to check live video and lining up (docs/cameras.md, "Checking with a real camera")
  - a VR headset, for XR (tested against a fake WebXR device only)
  - a PLC or soft PLC, for the bridges and for plant emulation, and a recorded site feed for mirror and shadow mode (a soft-PLC kit for the Modbus bridge, and for plant emulation with the soft PLC as the controller, is ready to run: bench/plc/README.md; neither yet run against a real soft PLC)
  - five people to try the layout editor, with task times
  - a pilot site, for calibration against an anonymised site log, and a case study
  - a test fleet manager, for fleet write-back beyond simulated vehicles (and the owner's yes before any real site)
- [x] Test the WebGPU renderer on a machine with a GPU: done on an Apple M5 (docs/usd-webgpu.md). CI still has no GPU
- [x] npm `latest` moved from 1.0.0-rc.2 to 1.0.0-rc.8 (December 16). Release candidates publish to `next` only
