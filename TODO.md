# To do

Open work for openflow3d, as of December 23, 2026 (1.0.0-rc.10). The current state is in [STATUS.md](STATUS.md), and longer-term plans in [ROADMAP.md](ROADMAP.md).

## Grading rounds

- [x] Rounds 7 to 9: every finding fixed (#112–#130, #136), plus slimmer page scripts (#131) and the demo page (#137)
- [x] Round 10 (main 7e9015a): every area graded, every finding fixed (#183–#185, #187–#202)
- [x] Round 11: every finding fixed (#203–#209)
- [x] Round 12, with the features of #210–#217: every finding fixed (#218–#227, #239, #240)
- [x] Round 13 (main 81bae89, before rc.9): seven areas graded, every finding fixed or listed below (#272–#275, #278, #280)
- [ ] Stop when a round finds no real bugs, only nits and the items under "Needs the maintainer"

## After the 1.0.0-rc.10 release (the maintainer)

- [ ] Approve the publish run for `v1.0.0-rc.10` (Actions → Publish → Review deployments → `npm-publish`); it publishes to npm under `latest` and makes a draft GitHub release with the package, its provenance, GitHub's attestation and the SBOM
- [ ] Publish that draft GitHub release, so its files are public (SECURITY.md, "Verifying a release"); releases are immutable once published
- [ ] `next` still points at 1.0.0-rc.8: move it (`npm dist-tag add openflow3d@1.0.0-rc.10 next`, needs an npm login) or leave it; the docs install `@latest`

## Assistant benchmark

Next benchmark round (each changes a task, so the published rates of 22 December 2026 stay as run until the next paid run):

- [ ] `shared-crew`: "mean crew work per tote" counts walking to a task as work, because a person's busy time includes walking. A crew that walks home between totes (`returnHome: true`, a fair reading of the prompt) measures 49.2 s against the 43–48 s band (seeds 1–30; the reference gives 45.2 s), so the final run graded a correct Haiku attempt silent. Grade work only (busy time less walking time, or work counted at the crew stations), keep the band around 45 s so 30 s and 60 s still fail, regrade the published scenarios with `bench/agents/regrade.ts`, and correct the comment above the task in `bench/agents/tasks.ts` ("walking is not counted")
- [ ] A sanity check, or a sharper "keeping up" detail, for pick stations placed one after another on a release loop: loads released to one station are worked at every station they pass (Haiku, `gtp-multi-line` try 1: 578 totes released, each worked at all three stations). It was flagged by "keeping up", but nothing named the cause

Done:

- [x] Round 1: ambiguous tasks fixed, station-output and fleet-traffic checks (#270)
- [x] Round 2: the crew band, a fleet-lockups check, run-time warnings to the model, lane and exit text in the schema (#276)
- [x] Round 3: station-places check, spur hint, KPI and capacity text in the schema (#279)
- [x] The final paid run, by the maintainer with their own key, on main 2e41da8 (22 December 2026): Sonnet 5.5 87 of 87 correct (stopped at its cost limit before `palletizer`), Haiku 5.5 88 of 90 correct, 1 flagged, 1 silent
- [x] Publish the rates with their intervals and the JSON files that recorded them (docs/ai.md, "Results"; `bench/agents/published/`)

## Left open by round 13

Release readiness (`release` area):

- [ ] A missing `three` still gives a raw `ERR_MODULE_NOT_FOUND` from importing `openflow3d/{three,synth,cinema,xr,splat,photoreal,cameras,usd,operations/three,editor/three}` (the CLI's `openflow3d usd` names it since #278). The container image (`Dockerfile`, `npm ci --omit=dev`) has no `three`, so its `usd` command fails; docs/cameras.md says the USD export "runs in Node", true only with three installed
- [ ] `check:docs` runs only ```` ```ts run ```` blocks: 22 of 59 docs pages and every docs/cookbook page have none, and their plain ```` ```ts ```` blocks are never type-checked (how docs/cinema.md's import of an internal name got through). A typecheck-only block kind, or a typecheck of every block with the declarations it needs
- [ ] `openflow3d --help`, plan-capacity: "--hours: operating hours of a period without its own" stops short; it should end "without its own `hours` column"

Other areas, left as they are on purpose (each PR says why):

- [ ] `handover` writes its HTML to stdout without `-o` (kept for redirects); `stock-scan --now` takes seconds only (it has its own parser)
- [ ] LiveConveyor accepts negative and fractional `counter` values: bridge maps use `counter` for signed or scaled analog values, so they stay; a separate analog field would let counters be checked
- [ ] `examples/onnx/corridor.json` (a shared two-way corridor) locks up once on seed 3, not on seed 1 that the example checks use; with #276 the new fleet-lockups check would warn there, correctly

## After 1.0

- [ ] Round 14 minor findings, for 1.0.x:
  - a static warning when an order stream's `skus.count` is above the SKUs stocked in its `release.from` aisles (orders for unstocked SKUs never finish);
  - `run --csv` should add an end-of-run row (it writes only at multiples of `every`);
  - `check`: warn on an inbound dock with no `output`, and on a station or track that leads to itself;
  - a `mean` KPI with no samples reads 0: document it, or give no value;
  - a sorter with too many carriers is caught only at build time;
  - LiveSite: refuse a departure before its arrival and `loaded` progress at an inbound door; retry a drop-folder file after a read error

- [ ] `LiveSite.planAgainstActual()`: use the loads the feed reports unloaded and loaded (and departures) for the work done up to `now`, and forecast from the site as it is, as `forecastTrucks` does; today it uses only the real arrival times (documented)

Each changes counters, results or the frozen API, so it waits for 1.0 (docs/api.md):

- [ ] A "blocked divert" counter on `Track` (loads that waited at a divert for an exit that was full), so the assistant and the sanity checks can say why a station is starved. It adds a counter to every run's output (#276)
- [ ] A public hook to change a `Source`'s rate during a run. `openflow3d/cosim` (`rateFactor`) and `openflow3d/sd` set it today by replacing the source's private options
- [ ] Pick areas: an option to wait, up to a set time, for a full batch before a tour starts. Today a picker takes up to `batch` waiting orders and goes at once
- [ ] Stepwise variants (step by step, with a progress callback and a way to stop, for a page or a worker) of `tryChanges`, `delayImpact`, `planAgainstActual`, `proveScenario` and `forecastTrucks`, which today run all their replications in one call

## Known limitations

- [x] The synth module's Chrome figure and the browser rows of docs/performance.md: measured again in Chrome on an Apple M5, 17 December 2026
- [x] A 90° corner between two belts passes about 71% of a full belt's rate and an arc of 1 m radius 84%: the geometric limit, not a loss in the model (docs/equipment.md, "Capacity")
- [x] A full recirculating ring no longer locks up or overlaps at a corner (docs/equipment.md, "Junctions"; `test/ring-corner.test.ts`)
- [ ] The path tracer (`openflow3d/photoreal`) is tested without a GPU; its manual check on a real GPU is in docs/photoreal.md

## Needs the maintainer, or hardware and people the project doesn't have

- [ ] Check the MCP Apps view in a second real MCP Apps host and add it to the table in docs/ai.md (Claude Desktop 19.56994.1 passed on 22 December 2026; ROADMAP v1.x phase 4, v1.z wave 1)
- [x] Rerun the paid assistant benchmark (above)
- [ ] Correct the pending publisher for `openflow3d-gym` on pypi.org (project `openflow3d-gym`, owner `davidscotttufts`, repository `openflow3d`, workflow `publish-gym.yml`, no environment); then rerun the failed upload of the `gym-v0.1.0` tag and check https://pypi.org/project/openflow3d-gym/
- [ ] Planned, each needing something real (ROADMAP v1.z waves 1 and 3, "Later and ideas"):
  - an IP camera, to check live video and lining up (docs/cameras.md, "Checking with a real camera")
  - a VR headset, for XR (tested against a fake WebXR device only)
  - a PLC or soft PLC, for the bridges and for plant emulation, and a recorded site feed for mirror and shadow mode
  - five people to try the layout editor, with task times
  - a pilot site, for calibration against an anonymised site log, and a case study
  - a test fleet manager, for fleet write-back beyond simulated vehicles (and the owner's yes before any real site)
- [x] Test the WebGPU renderer on a machine with a GPU: done on an Apple M5 (docs/usd-webgpu.md). CI still has no GPU
- [x] npm `latest` moved from 1.0.0-rc.2 to 1.0.0-rc.8 (December 16). Release candidates publish to `next` only
