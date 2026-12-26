# Design: multi-level shuttles, deep racks and front lanes at several heights

Status: proposal for the 1.x line, nothing built yet. Every change below is
additive. New scenario fields are optional, new API is new exports or new
optional members, and a scenario that uses none of them gives bit-identical
results (`openflow3d run --json` byte for byte, as #372 checked).

## Today

`StorageAisle` (src/core/equipment/storage.ts): one shuttle per level, one or
two lifts (`liftLoads` per trip), per-level in/out buffers, and in/out feeds at
one height (`transferHeight`). #372 adds `inSide`, `feedX`, `frontCrosswise`
and a `lift` node with ends `<lift>.L<k>.in/.out`. `depth` is 1 or 2. In a
double-deep aisle a blocker moves to the first free slot on its level
(`<id>.relocations`), and one slot per level is kept free. Motion is
trapezoidal (src/core/motion.ts), with `handlingTime` at each end of a move.
Defaults: shuttle 2 m/s, 2 m/s², 3 s; lift 3 m/s, 2 m/s², 1.5 s
(docs/defaults.md). `explain_bottleneck` sees only busy time, so a shuttle
that is idle because its out-buffer is full looks the same as one with no
work.

## 1. Shuttles that serve several levels

New optional fields on `shuttle`, which is the handler object today:

- `levels: k`: each shuttle serves a band of k adjacent levels, counted from
  the bottom; the top band may be shorter. Or give `bands: [[0, 3], [4, 7]]`
  as explicit inclusive level ranges, which must cover every level once.
- `change: "lift" | "climb"`: how a shuttle moves between the levels of its
  band. `"lift"` rides a shuttle lift at the front. By default that is the
  aisle's own lift (`changeLift: "own"`), so totes and shuttles compete for
  it; `changeLift: "separate"` adds one dedicated shuttle lift per aisle.
  `"climb"`: it climbs the rack where it stands.
- `climbSpeed`, `climbAccel` (for `"climb"`) and `changeTime`, the seconds to
  get on or off the lift or to latch onto a new level.

A banded shuttle waits on: (a) work on any level of its band (nearest level
first, store and retrieve alternating as today); (b) for `"lift"`, the lift:
a trip that carries the shuttle and no totes, a third trip kind `shuttle`
next to in/out, which `StoragePolicy.lift` may also return; (c) for
`"climb"`, nothing else, with one shuttle per band. Several shuttles per band
need level locks (stage 5). It changes level empty. Buffers stay per level,
and `pickInboundLevel` weighs a level by its band's queue.

Absent, every band is one level, no change step is scheduled and today's
code runs. `shuttleUtilisation(level)` and failure target
`<aisle>/shuttle/<level>` name the shuttle serving that level. New:
`shuttleCount`, `shuttleBand(i)`, `shuttleStates()` (x and y of each
shuttle). `ShuttleDecision` gains an optional `levels` list for policies.

## 2. Racks more than one load deep

- `depth` is widened from `1 | 2` to a whole number from 1 to 8. The JSON
  enum `[1, 2]` becomes an integer range, so old files stay valid.
- **Rehandling.** To reach position d the shuttle first moves the loads in
  positions 0..d−1, front first, one trip each, to a free slot on the level:
  `rehandleTo: "first"` (default, today's scan) or `"nearest"` (shortest
  travel, ties to the lower index, as [L16b] assumes). Each blocker costs its travel, 2 × `handlingTime`,
  and `deepTime` × its position at both ends. To stay deadlock-free, new loads
  never take a level's last depth−1 free places (depth 2: today's rule).
- `shuttle.deepTime`: extra seconds per position deeper for the telescope
  (default 0, today's timing; [EK16] use 4 s single-deep, 16.8 s five-deep).
- **Placement.** `placement: "front-first"` (default, today's scan),
  `"by-class"` (reads `load.attrs.class`, A/B/C: fast movers front and near
  the lift, slow movers to the rear positions) or `"same-sku"` (one SKU per
  lane, so any load in it can come from the front). `StoragePolicy.store`
  still overrides; `StoreOption.address.deep` gives it the depth.
- **Results.** `<id>.relocations` stays; new `<id>.rehandleTime` (shuttle
  seconds moving blockers) and `<id>.rehandlesPerRetrieval`. Each move is
  already a `relocate` activity, so the Gantt shows it.

## 3. Front lanes at several heights

`front: [{ height, role: "in" | "out" | "both", side?, feedX?, queueCapacity?, output? }]`.
The lanes are named F1..Fk. When `front` is absent there is one implicit lane
F1 at `transferHeight` with role `both`, which is today's aisle exactly.

- The aisle lift serves each lane at its height. Inbound trips start at the
  lane with the oldest waiting load (ties: lower lane). Outbound trips end at
  the lane leading to the load's `dest`, else the first out/both lane with an
  `output`. Optional hook `StoragePolicy.frontLane(obs)`.
- Named ends as for the lift node: tracks feed `"<aisle>.F<k>.in"` and leave
  from `"<aisle>.F<k>.out"` (port ids; the bare aisle id still means F1). A
  `lift` node in front of the rack joins `<lift>.L<j>.out` to
  `<aisle>.F<k>.in` by a short track. Static checks: lane outside the rack's
  height, lane with no feed or output for its role, two lanes on one side
  closer than a tote height.
- Compose: fragment ports may name `"<aisle>.F<k>.in/.out"`, with heights
  matched like the lift's.

## 4. What limits the aisle

New `aisle.limits(from?)` and a result block `aisles[<id>]`. It appears only
when asked: a KPI of kind `limitedBy`, the `aisle_limits` tool, or
`explain_bottleneck`, which gains an aisle section. The run output is
unchanged otherwise. For each shuttle, lift and front lane, time is split into
**busy**, **blocked** (finished but cannot hand off: out-buffer full for a
shuttle, out-lane full for a lift), **starved** (nothing to do: no stored load
asked for and no inbound load), **waiting** (banded shuttle waiting for the
lift; deep retrieval walled in) and **down**. These are counted where the
dispatcher already decides to do nothing, so it needs no extra events.

`limitedBy` is the group (`shuttles`, `lifts`, `front`, `work`) with the
largest share of time in which every member of the group is busy or blocked
downstream. This is the active-period idea of the shifting-bottleneck method
already in src/core/bottleneck.ts [RNT02], applied to groups. It is `work`
when the starved share is highest. With it come the mean and maximum
utilisation per group, and `headroom`: how much higher the group's throughput
could go, worked out from busy time per load. A separate helper in
openflow3d/operations (`aisleHeadroom`, its own file) reruns the scenario with
one group made instant at a time, to check the estimate.

A user's aisle met a published per-level rate only because the lifts held it
back; with lifts unconstrained it ran about 3× faster. `limitedBy` would have
said `lifts`, with shuttles mostly blocked. §5 checks the shuttle defaults.

## 5. Validation against published cycle times

Shuttle and lift are checked separately, each one a single resource that is
always fed, so the other side never holds it back. The tests go in
`test/storage-cycle.test.ts`.

**References.** FEM 9.860 [FEM9860] and VDI 2692 [VDI2692] define single
and dual command cycles for shuttle and lift (FEM separately for tote lifts
and vehicle lifts). Their texts are not open, so the tests follow open papers
that use them. VDI 2692 works out lift and shuttle separately and lets the
lift cycle set system throughput [E20b]. [EK16] give a closed form: shuttle
double cycle 4L/(3v) + 3v/a + transfers (+ rehandle); lift single cycle
H/v + 2v/a + transfers; each tier an M/M/1/K queue behind its buffer. Tests
use these next to exact sums over the slots. Later stages draw on papers on
multi-tier shuttles [E20b], multiple-deep racks [E20a, KMZL24, L16b] and two
lifts [CV12].

**Hand-computed cases** (defaults; trapezoid t(d) = d/v + v/a when d ≥ v²/a,
else 2√(d/a)):

- S1, a single retrieval 10 m from the handover: 2 × 6 s travel + 2 × 3 s
  = 18 s.
- S2, a dual cycle (store at 6 m, then retrieve at 10 m): 4 × 3 s +
  t(6) + t(4) + t(10) = 12 + 4 + 3 + 6 = 25 s.
- S3, a 1 m move that never reaches full speed: 2√(1/2) = 1.414 s.
- S4, the mean single cycle over a random bay of the default aisle (20 bays,
  15 m): 16.29 s, so 221 cycles an hour. With 80 bays (60 m): 38.8 s, 93 an
  hour. The test checks the simulated mean within 3 standard errors, as
  test/equipment-extra-stacker.test.ts does for its crane formulas.
- S5, [L16]'s rack (60 × 0.5 m) at 3.4 s: mean double cycle 37.4 s, inside
  [L16]'s 27.5 to 39.5 s.
- L1, a lift store to level 4 (2.6 m, 1.8 m above the transfer height):
  2 × 1.5 s + 2 × 1.897 s = 6.79 s. L2, a 12 m trip: 12/3 + 3/2 = 5.5 s.
  L3, the mean lift single cycle over 8 levels: 6.32 s, 570 an hour.
- Each test also runs one aisle with a saturated in-feed and instant lifts, and
  one with instant shuttles. Throughput must match the formula within 5%.

**Are today's defaults plausible?** Figures from open papers (no product data):

| Figure | Default | Papers |
|---|---:|---|
| Shuttle speed | 2 m/s | 2–4 [L16]; 2 [KSF18, EK16] |
| Shuttle accel | 2 m/s² | 1–3 [L16]; 2 [KSF18, EK16] |
| Shuttle transfer | 3 s | 3.4 [L16]; 4 [KSF18, EK16]; 16.8 at 5 deep [EK16] |
| Lift speed | 3 m/s | 1.5–3 [L16]; 2 [KSF18]; 5 [EK16] |
| Lift accel | 2 m/s² | 1.5–2.25 [L16]; 2.5 [KSF18]; 7 [EK16] |
| Lift transfer | 1.5 s | 1.5 [L16]; 2 [KSF18]; 2.8 [EK16] |

Speed and acceleration are inside the published ranges. The shuttle transfer
time is at the low end: 3.4 to 4 s is more typical, so the proposal is to
move it to 3.5 s (an "adjusted" row, after a yes). The overall cycle is
plausible too. With [L16]'s parameters (60 columns of 0.5 m, 2 m/s, 2 m/s²,
3.4 s) the model's mean double cycle is 37.4 s (S5, computed by hand over
every pair of slots). [L16] reports 27.5 to 39.5 s, which is 182 to 262 totes
an hour per shuttle. A published product figure is up to 120 totes an hour
per shuttle. L4 reproduces [KSF18]: about 454 totes an hour per lift on
single cycles and 519 on dual cycles, with their parameters and geometry.
Published product figures: lifts 2.5 to 4.5 m/s at 2.5 to 6 m/s²; climbing
robots 1 to 1.5 m/s climbing, the starting range for `climbSpeed`.

Two modelling gaps would make shuttles look fast even when the figures are
right, and stage 1 tests both. (a) Aisle length: the default aisle is 15 m,
while the papers use 30 to 100 m [L16, KSF18, EK16]. A per-level rate quoted
for a long aisle is about 2.4× slower than the default 15 m aisle gives (S4).
That alone comes close to the 3× the user saw. (b) Dead time: [KSF18] adds
0.5 s of positioning and switching per motion for both shuttle and lift, and
compares its model against VDI 2692. openflow3d has none. Proposal: an
optional `deadTime` on `shuttle` and `lift`, default 0 in 1.x so results
stay bit-identical. docs/defaults.md lists 0.5 s as the published figure, so
the low/high band presets can use it.

## 6. Defaults, compatibility and footprint

- **Defaults.** Each new field defaults to today's behavior: `levels` 1,
  `depth` 1, `deepTime` 0, `placement` front-first, `rehandleTo` first,
  one implicit front lane. New figures with no open source (`climbSpeed`,
  `climbAccel`, `changeTime`) go into docs/defaults.md marked "assumption";
  test/defaults-sources.test.ts then keeps them in step with the code.
- **Determinism.** No new randomness; ties break by index; new events only
  when new fields are set. Each stage checks `run --json` byte for byte on the
  examples and cookbook scenarios #372 used.
- **Energy.** Climbing: shuttle `busy` watts plus a new
  `energy.shuttle.perMetreUp`, about 1,200 J/m (a 40 kg shuttle is 390 J/m of
  potential energy, at about a third efficiency overall; an assumption). Riding
  the lift: lift `busy` watts and one lift `perLoad`. A rehandle counts one
  shuttle `perLoad`, so it shows in energy too.
- **Where code goes.** New files under src/core/equipment
  (`storage-bands.ts`, `storage-deep.ts`, `storage-front.ts`,
  `storage-limits.ts`), called from storage.ts (1,450 lines) only when a field
  is set: an estimated +3 to 5 KiB gz on openflow3d.js (315.8 of 325). As for
  the lift in #372, scenarios using them run in worker-extra.js, not
  live-worker.js (82.9 of 84). No budget is raised without a separate yes.
- **Editor and view.** Editor fields come from the schema; lane ends get the
  lift's rename and removal handling. The view reads `shuttleStates()` for
  height and draws lanes with the track renderer. Nothing goes into budgeted
  page scripts (scene-extra-site.js has 0.2 KiB left); new mesh code is a
  lazily loaded module, loaded only for aisles with the new fields.
- **Compact schema.** It is 39,837 of 40,000 characters after #372, and the
  aisle node has `additionalProperties: false`. Plan: move the aisle's
  existing field descriptions (about 450 characters) into a per-type schema
  served by `scenario_schema({ type: "aisle" })`, and leave one pointer
  sentence. Then add bare entries: `depth` as an integer from 1 to 8,
  `front: {type: "array"}`, `placement` and `rehandleTo` enums, and a
  `shuttle` handler with `levels`, `bands`, `change` and `deepTime` (about 250
  characters): net about −200, to about 39,640. To reach the 39,500 target,
  do the same for the `lift` node's descriptions. The validator in
  src/scenario/validate.ts checks the details with JSON paths, as it does for
  the lift. A test keeps the compact schema under the 39,500 target and checks
  that the per-type part has every field.

## 7. Stages

1. **See the limit, check the figures.** No format change. Add
   `aisle.limits()`, the busy/blocked/starved/waiting split, the `limitedBy`
   KPI and the explain_bottleneck section, plus the cycle-time tests in §5.
   Optional `deadTime`; propose 3.5 s shuttle transfer (a default change
   needs a yes and a CHANGELOG note of moved results). Tests: S1–S5, L1–L4; a
   lift-bound aisle reports `lifts`, a shuttle-bound one `shuttles`; the
   split sums to the run time; byte-identical `run --json`.
2. **Per-type schema, then deep racks.** `scenario_schema({type})`, `depth`
   up to 8, `deepTime`, `rehandleTo`, `placement`, and the rehandle results.
   Tests: a hand-computed triple-deep retrieval with two blockers; no deadlock
   on a full level (property test over seeds); by-class placement cuts
   rehandles against front-first; depth 2 is bit-identical to today.
3. **Front lanes at several heights.** `front`, the `F<k>` ends, compose
   ports, static checks, and the `frontLane` hook. Tests: a lift trip time
   from lane F3 to level 6, computed by hand; three lanes fed through a `lift`
   node; renames in the editor; compose height matching.
4. **Banded shuttles, `change: "lift"`.** Tests: a level change ridden by
   hand-computed lift time; tote trips and shuttle trips share the lift;
   `limitedBy` shows `lifts` when shuttle changes swamp it; one-level bands
   are bit-identical.
5. **`change: "climb"`, and several shuttles per band** with level locks.
   Tests: climb time against trapezoid motion; no two shuttles on one level;
   climb energy.

## References

Titles are left out where only the DOI was checked.

[CV12] Carlo, H. J., Vis, I. F. A. (2012). *Int. J. Production Economics* 140, 844–853 (two lifts). https://doi.org/10.1016/j.ijpe.2012.06.035<br>
[E20a] Eder, M. (2020). *Int. J. Adv. Manuf. Technol.* 107, 859–873 (multiple-deep). https://doi.org/10.1007/s00170-019-04831-7<br>
[E20b] Eder, M. (2020). *Int. J. Adv. Manuf. Technol.* 110, 3241–3256 (shuttles serving several tiers). https://doi.org/10.1007/s00170-020-06033-y<br>
[EK16] Eder, M., Kartnig, G. (2016). *FME Transactions* 44, 174ff. https://doi.org/10.5937/fmet1602174E<br>
[FEM9860] FEM 9.860 (2017), cycle time calculation for automated vehicle storage and retrieval systems (scope only; text not open). https://www.vdmashop.de/en/material-handling/377/fem-9.860guideline-cycle-time-calculation-for-automated-vehicle-storage-and-retrieval-systems-english<br>
[KMZL24] Kosanić, N., Marolt, J., Zrnić, N., Lerher, T. (2024). *Int. J. Production Research* 62, 2606–2639 (multiple-deep). https://doi.org/10.1080/00207543.2023.2221750<br>
[KSF18] Kriehn, T., et al. (2018). *FME Transactions* 46, 320ff (simulation against VDI 2692). https://doi.org/10.5937/fmet1803320K<br>
[L16] Lerher, T. (2016). Multi-tier shuttle-based storage and retrieval systems. *FME Transactions* 44, 285–290. https://doi.org/10.5937/fmet1603285L<br>
[L16b] Lerher, T. (2016). *Int. J. Production Research* 54, 2519–2540 (double-deep). https://doi.org/10.1080/00207543.2015.1061717<br>
[RNT02] Roser, C., Nakano, M., Tanaka, M. (2002). Shifting bottleneck detection. *Proc. Winter Simulation Conference*, 1079–1086. https://doi.org/10.1109/WSC.2002.1166360; active period method, WSC 2001: https://doi.org/10.1109/WSC.2001.977398<br>
[VDI2692] VDI 2692 Part 1 (2015), automated vehicle storage and retrieval systems for small unit loads (contents only). https://www.din.de/en/wdc-beuth:din21:229905200/toc-2298023/download
