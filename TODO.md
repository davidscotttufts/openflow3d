# To do

Open work for openflow3d, as of December 22, 2026. The current state is in [STATUS.md](STATUS.md), and longer-term plans in [ROADMAP.md](ROADMAP.md).

## Grading rounds

- [x] Rounds 7 to 9: every finding fixed (#112–#130, #136), plus slimmer page scripts (#131) and the demo page (#137)
- [x] Round 10 (main 7e9015a): every area graded, every finding fixed (#183–#185, #187–#202)
- [x] Round 11: every finding fixed (#203–#209)
- [x] Round 12, with the features of #210–#217: every finding fixed (#218–#227, #239, #240)
- [~] Round 13 (main 81bae89, before rc.9): seven areas graded. Live data and control fixed (#273); the 3D view (#272), engine and data (#274) and operations, network and AI (#275) are in review. What it left open is below
- [ ] Stop when a round finds no real bugs, only nits and the items under "Needs the maintainer"

## Release 1.0.0-rc.9

- [ ] Merge #272, #274, #275 and #276, then this file's and STATUS.md's figures again if they moved (tests, bundle sizes)
- [ ] CHANGELOG: one entry each where merges left two ("Proofs remember their random streams" is listed twice, the second adding "divert"; #272 removes the other two pairs), and a "Results change" section that lists every change to default results since rc.8 (#182, #183, #207, #251) with what to set to keep the old figures
- [ ] Set the version and the CHANGELOG date, update README ("On main, not yet on npm" becomes "in 1.0.0-rc.9"; the MCP tool count note), STATUS and this file, then push the tag `v1.0.0-rc.9`, which runs `publish.yml` (to `next`). Approved once; any later release needs a new approval
- [ ] Publish the draft GitHub release that `publish.yml` makes, so its SBOM is public (SECURITY.md, "Verifying a release"). Then move `latest` if wanted: `npm dist-tag add openflow3d@1.0.0-rc.9 latest`

## Assistant benchmark

- [x] Round 1: ambiguous tasks fixed, station-output and fleet-traffic checks (#270)
- [~] Round 2: the crew band, a fleet-lockups check, run-time warnings to the model, lane and exit text in the schema (#276, in review). Offline regrade of the round 1 run: silent 3 → 0
- [ ] The maintainer reruns the paid benchmark on rc.9 with their own key (`npm run bench:agents -- --provider anthropic --tasks all --tries 3 --max-usd 10`; at least `three-packers`, `two-pickers`, `amr-shuttle-run`, `fleet-sizing`, `amr-breakdown` and `single-forklift`), then review each `silent` and `flagged` attempt, fix what is the benchmark's or the library's fault, and repeat until nearly every attempt is `correct` or `caught`
- [ ] Publish the rates with their intervals and the JSON file that recorded them (ROADMAP v1.x phase 4, v1.z wave 1)

## Left open by round 13

Release readiness (`release` area):

- [ ] A missing `three` gives a raw `ERR_MODULE_NOT_FOUND`, also from the CLI (`openflow3d usd`), and from importing `openflow3d/{three,synth,cinema,xr,splat,photoreal,cameras,usd,operations/three,editor/three}`; it should say "needs the optional peer three: npm install three". The container image (`Dockerfile`, `npm ci --omit=dev`) has no `three`, so its `usd` command fails this way; docs/cameras.md says the USD export "runs in Node", true only with three installed
- [ ] `check:docs` runs only ```` ```ts run ```` blocks: 22 of 59 docs pages and every docs/cookbook page have none, and their plain ```` ```ts ```` blocks are never type-checked (how docs/cinema.md's import of an internal name got through). A typecheck-only block kind, or a typecheck of every block with the declarations it needs
- [ ] Shipped source maps (`dist/**/*.js.map`) point at `src/`, which is not in the package, and carry no `sourcesContent`: ship `src/`, inline the sources, or leave the maps out
- [ ] `openflow3d <command> --help` is refused as an unknown option; it should print that command's part of the help
- [ ] `openflow3d --help`, plan-capacity: "--hours: operating hours of a period without its own" stops short; it should end "without its own `hours` column". #275 edits the same line, so fix it after #275 merges

Other areas, left as they are on purpose (each PR says why):

- [ ] `handover` writes its HTML to stdout without `-o` (kept for redirects); `stock-scan --now` takes seconds only (it has its own parser)
- [ ] LiveConveyor accepts negative and fractional `counter` values: bridge maps use `counter` for signed or scaled analog values, so they stay; a separate analog field would let counters be checked
- [ ] `examples/onnx/corridor.json` (a shared two-way corridor) locks up once on seed 3, not on seed 1 that the example checks use; with #276 the new fleet-lockups check would warn there, correctly

## After 1.0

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

- [ ] Check the MCP Apps view in Claude Desktop and one other real MCP Apps host (ROADMAP v1.x phase 4, v1.z wave 1)
- [ ] Rerun the paid assistant benchmark (above)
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
