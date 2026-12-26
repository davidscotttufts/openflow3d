# Design: multi-level shuttles, deep racks and front lanes at several heights

Status: proposal for the 1.x line, nothing built yet. Every change below is
additive. New scenario fields are optional, new API is new exports or new
optional members, and a scenario that uses none of them gives bit-identical
results (`openflow3d run --json` byte for byte, as #372 checked). No default
changes in 1.x (§7).

## Today

`StorageAisle` (src/core/equipment/storage.ts): one shuttle per level, one or
two lifts (`lifts: 2` is one inbound and one outbound), per-level in/out
buffers, and in/out feeds at one height (`transferHeight`). #372 adds
`inSide`, `feedX`, `frontCrosswise` and a `lift` node with ends
`<lift>.L<k>.in/.out`. `depth` is 1 or 2. In a double-deep aisle a blocker
moves to the first free slot on its level (`<id>.relocations`), and one slot
per level is kept free. Motion is trapezoidal (src/core/motion.ts), with
`handlingTime` at each end of a move. Defaults: shuttle 2 m/s, 2 m/s², 3 s;
lift 3 m/s, 2 m/s², 1.5 s (docs/defaults.md). `explain_bottleneck` sees only
busy time, so a shuttle that is idle because its out-buffer is full looks the
same as one with no work.

## Order of work, and why

Front lanes at several heights are what stops real layouts from being
modelled at all: a rack whose in and out lifts each reach three lane heights
cannot be entered today except by approximation. Banded shuttles, deep racks
and climbing shuttles change how accurate a model is, not whether it can be
built. So the order is: see the limit and check the figures (no format
change), then front lanes, then the accuracy refinements. §8 lists the
stages.

## 1. What limits the aisle

New `aisle.limits(from?)` and a result block `aisles[<id>]`. It appears only
when asked: a KPI of kind `limitedBy`, the `aisle_limits` tool, or
`explain_bottleneck`, which gains an aisle section. The run output is
unchanged otherwise. For each shuttle, lift and front lane, time is split into
**busy**, **blocked** (finished but cannot hand off: out-buffer full for a
shuttle, out-lane full for a lift), **starved** (nothing to do: no stored load
asked for and no inbound load), **waiting** (banded shuttle waiting for the
lift; deep retrieval walled in) and **down**. These are counted where the
dispatcher already decides to do nothing, so it needs no extra events.

Each group (`shuttles`, `lifts`, `front`, `work`) gets a score: the share of
time in which every member of the group is busy or blocked downstream. This
is the active-period idea of the shifting-bottleneck method already in
src/core/bottleneck.ts [RNT02], applied to groups; `work` scores the starved
share. With it come the mean and maximum utilisation per group, and
`headroom`: how much higher the group's throughput could go, worked out from
busy time per load. A separate helper in openflow3d/operations
(`aisleHeadroom`, its own file) reruns the scenario with one group made
instant at a time, to check the estimate.

**Close calls.** `limitedBy` is a list, highest score first. When the second
group's score is within `margin` of the first, both are reported, and the
text says so: "lifts and shuttles, 81% vs 80%". A third group within the
margin of the first is added the same way. `margin` is an option on the KPI
(`{ kind: "limitedBy", margin: 0.05 }`), on `aisle.limits({ margin })` and
on the tool, in utilisation fractions; default 0.05 (5 percentage points).
With one clear group the list has one entry, so a caller that reads
`limitedBy[0]` always gets the top group.

## 2. Rates per level and per shuttle

When shuttles serve bands of levels (§4), a rate quoted per level is lower
than a shuttle's rate: with two levels per shuttle, each level gets half of
its shuttle's cycles. A model with one shuttle per level, compared with a
published per-level rate for a banded system, therefore overstates
throughput, by about 2× with two levels per shuttle and k× with k. This is
a general caution for anyone checking a model against a quoted figure: first
make sure both sides count the same thing.

So results and docs report both. `aisles[<id>]` carries `perLevel`
(retrievals and storages per hour, mean over levels, and the range) and
`perShuttle` (the same per shuttle), each field's description saying which
it is. Without bands the two are equal. docs/defaults.md and the cycle-time
tests (§6) state every quoted rate as per level or per shuttle. A test runs a
two-level band at a saturated feed and checks `perShuttle` ≈ 2 × `perLevel`,
with the test names saying which figure is which.

**Worked example** (one shuttle, always fed): 4 m/s, 2 m/s², 3 s transfer,
30 m aisle, uniform random slots. The closed form in [EK16] for a double
cycle (store, then retrieve) is 4L/(3v) + 3v/a + 4 transfers
= 120/12 + 12/2 + 4 × 3 = 10 + 6 + 12 = 28 s, so about 128 double cycles an
hour: 128 retrievals and 128 storages per hour per shuttle. (Summing the
exact trapezoid over every pair of slots gives 27.7 s, 130 an hour; the
closed form treats short moves as if they reached full speed.) If that
shuttle serves two levels, the same system is 64 + 64 per level per hour.

A short model aisle can be a second cause of a model running faster
than a quoted rate: the default aisle is 15 m, while the papers use 30 to
100 m [L16, KSF18, EK16], and a long aisle's per-level rate is about 2.4×
slower than the default aisle gives (S4). Check the counting first, then the
aisle length.

## 3. Front lanes at several heights

`front: [{ height, role: "in" | "out" | "both", lift?, inSide?, distance?, queueCapacity?, output? }]`.
The lanes are named F1..Fk. When `front` is absent there is one implicit lane
F1 at `transferHeight` with role `both`, which is today's aisle exactly.

**Main case: the aisle's own lifts reach every lane.** For example two lifts
per aisle, one in and one out, each reaching every lane height. Tracks feed
`"<aisle>.F<k>.in"` and leave from `"<aisle>.F<k>.out"` (port ids; the bare
aisle id still means F1), joined by plain track. No separate `lift` node.
Each lane says:

- **Which lift serves it.** By role (default): an `in` lane is served by the
  in lift, an `out` lane by the out lift, a `both` lane by every lift whose
  role fits the trip; with `lifts: 1` the one lift serves all. Or named per
  lane, `lift: k` (index into the aisle's lifts). A named lift whose role
  does not fit the lane's role is an error.
- **Its side**, `inSide` (+1 or −1 on the aisle's local z, as the aisle's own
  field; default the side of its lift), and **its distance from the rack**,
  `distance` in metres along the aisle's x from the lift's handover to the
  lane's first place (default as today's `feedX`).
- **Reach.** Every lift that serves a lane must reach that lane's height:
  the lift's travel runs from the lowest lane or level to the highest, and
  validation fails if a lane is outside the rack's height range or its lift
  cannot reach it. The lift's trip time to and from a lane uses the lane's
  height, so a lane higher up costs less travel to upper levels.

Inbound trips start at the lane with the oldest waiting load (ties: lower
lane). Outbound trips end at the lane leading to the load's `dest`, else the
first out/both lane with an `output`. Optional hook
`StoragePolicy.frontLane(obs)`.

**No lane at the transfer height.** Lanes need not include `transferHeight`:
a rack whose conveyors meet its lifts only above and below the level where
loads enter the rack is the expected case, and `front` replaces the implicit
F1 entirely. Several lanes on each side are allowed.

**Passing through without being stored.** A load that enters at one lane and
whose `dest` is reached from another lane (or that a policy routes onward)
rides the lift from lane to lane and leaves without going into the rack:
`passThrough` in the results counts these per lane pair, they take lift time
but no shuttle time, and `limitedBy` counts them against the lift. A lane's
role then means which way loads cross it: an `in` lane only takes loads in,
an `out` lane only gives them, a `both` lane does either. A load is passed
through only if its `dest` is reachable from an out or both lane; otherwise
it is stored as today. Optional `StoragePolicy.passThrough(load, obs)` can
force storage (for example to buffer).

**Secondary case: a `lift` node in front of a single-height front.** When the
aisle keeps one front height and a separate `lift` node (from #372) brings
loads up or down to it, `<lift>.L<j>.out` joins `<aisle>.F1.in` by a short
track, as #372 allows today.

**Static checks.** Lane outside the rack's height; lane with no feed or
output for its role; two lanes on one side closer than a tote height; a lane
whose lift cannot reach it. And a warning: a `lift` node feeding a front lane
at the same height as one of the aisle lift's levels, "the lifting may be
counted twice: the aisle's own lift already reaches this height".

Compose: fragment ports may name `"<aisle>.F<k>.in/.out"`, with heights
matched like the lift's.

## 4. Shuttles that serve several levels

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
Rates are reported per level and per shuttle (§2).

## 5. Lift capacity

**Today** (storage.ts): `liftLoads` is one number, the loads a lift carries
per trip (its doc already reads it as load-handling devices × loads each),
bounded 1 to `SCENARIO_LIMITS.maxCapacity`. An inbound trip takes up to
`liftLoads` infeed loads, each with its own target level, and drops them
level by level going up. An outbound trip claims up to `liftLoads` loads
(and no more than the outfeed's free room), nearest level first, and visits
their levels in one sweep. So loads for different levels already share a
trip. `lift.handlingTime` is spent once per stop, all loads at that stop
moving together, as if each had its own device; each extra stop costs its
travel plus one `handlingTime`. The carriage length follows `liftLoads`.

**Proposed**, for lifts with two load devices each carrying several totes:

- `lift.devices: n` and `lift.loadsPerDevice: m`. The maximum per trip is
  n × m. Given, they replace `liftLoads`; `liftLoads` alone stays as today
  (read as n = `liftLoads`, m = 1). Giving both forms is an error unless
  they agree.
- `lift.mixLevels: "trip" | "device" | "none"`: whether loads for different
  levels share a trip. `"trip"` (default, today) lets any load go anywhere;
  `"device"` keeps each device's loads to one level, so one trip serves at
  most n levels; `"none"` makes a trip serve one level.
- Time at a stop: devices work in parallel, and a device moves its loads for
  that level in one transfer (`handlingTime`), as today. New
  `lift.stopTime` (default 0) adds seconds per stop after the first, for
  positioning that the trapezoid does not cover; with `deadTime` (§7) it is
  the lift's whole fixed time.
- Throughput tests: a two-device lift with two totes each, all four for one
  level, against one stop by hand; the same four split over two levels with
  `"device"`, two stops.

## 6. Validation against published cycle times

Shuttle and lift are checked separately, each one a single resource that is
always fed, so the other side never holds it back. The tests go in
`test/storage-cycle.test.ts`, and each states whether its rate is per level
or per shuttle (§2).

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
  15 m): 16.29 s, so 221 cycles an hour per shuttle. With 80 bays (60 m):
  38.8 s, 93 an hour. The test checks the simulated mean within 3 standard
  errors, as test/equipment-extra-stacker.test.ts does for its crane
  formulas.
- S5, [L16]'s rack (60 × 0.5 m) at 3.4 s: mean double cycle 37.4 s, inside
  [L16]'s 27.5 to 39.5 s.
- S6, the worked example in §2 (4 m/s, 2 m/s², 3 s, 30 m): closed form
  28 s, exact 27.7 s; about 128 to 130 retrievals and as many storages per
  hour per shuttle.
- L1, a lift store to level 4 (2.6 m, 1.8 m above the transfer height):
  2 × 1.5 s + 2 × 1.897 s = 6.79 s. L2, a 12 m trip: 12/3 + 3/2 = 5.5 s.
  L3, the mean lift single cycle over 8 levels: 6.32 s, 570 an hour.
- Each test also runs one aisle with a saturated in-feed and instant lifts,
  and one with instant shuttles. Throughput must match the formula within
  5%.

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
time is at the low end: 3.4 to 4 s is more typical. The overall cycle is
plausible too: with [L16]'s parameters the model's mean double cycle is
37.4 s (S5), and [L16] reports 27.5 to 39.5 s, 182 to 262 totes an hour per
shuttle. A published product figure is up to 120 totes an hour per shuttle.
L4 reproduces [KSF18]: about 454 totes an hour per lift on single cycles and
519 on dual cycles, with their parameters and geometry. Published product
figures: lifts 2.5 to 4.5 m/s at 2.5 to 6 m/s²; climbing robots 1 to
1.5 m/s climbing, the starting range for `climbSpeed`. [KSF18] adds 0.5 s of
positioning and switching per motion (dead time) for both shuttle and lift,
and compares its model against VDI 2692; openflow3d has none. §7 says how
these figures are offered without changing defaults.

## 7. Defaults, compatibility and footprint

- **No default changes in 1.x.** Each new field defaults to today's
  behavior: `levels` 1, `depth` 1, `deepTime` 0, `placement` front-first,
  `rehandleTo` first, one implicit front lane, `deadTime` 0, `stopTime` 0.
  The published figures come as a named preset instead: aisle field
  `shuttlePreset: "literature"` sets shuttle transfer 3.5 s and `deadTime`
  0.5 s on shuttle and lift, wherever the scenario does not give them. The
  same figures are exported as a documented object
  (`AISLE_FIGURES.literature`) and listed in docs/defaults.md with their
  sources. Making them the default would move every storage result, so it
  belongs to a major version and is the maintainer's decision.
- **New figures with no open source** (`climbSpeed`, `climbAccel`,
  `changeTime`) go into docs/defaults.md marked "assumption";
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
  (`storage-front.ts`, `storage-bands.ts`, `storage-deep.ts`,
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
  sentence. Then add bare entries: `front: {type: "array"}`, `depth` as an
  integer from 1 to 8, `placement` and `rehandleTo` enums, `shuttlePreset`,
  and a `shuttle` handler with `levels`, `bands`, `change` and `deepTime`
  (about 280 characters): net about −170, to about 39,670. To reach the
  39,500 target, do the same for the `lift` node's descriptions. The
  validator in src/scenario/validate.ts checks the details with JSON paths,
  as it does for the lift. A test keeps the compact schema under the 39,500
  target and checks that the per-type part has every field.

## 8. Stages

1. **See the limit, check the figures.** No format change. `aisle.limits()`,
   the busy/blocked/starved/waiting split, the `limitedBy` KPI with its
   `margin`, the explain_bottleneck section, `perLevel` and `perShuttle`
   rates, and the hand-computed cycle tests in §6. Tests: S1–S6, L1–L4; a
   lift-bound aisle reports `lifts`, a shuttle-bound one `shuttles`, and one
   tuned so both are within 5 points reports both; the split sums to the run
   time; byte-identical `run --json`.
2. **Per-type schema, then front lanes at several heights.**
   `scenario_schema({type})`; `front` with `lift`, `inSide` and `distance`
   per lane, the `F<k>` ends, compose ports, static checks (including the
   counted-twice warning) and the `frontLane` hook; `lift.devices`,
   `loadsPerDevice`, `mixLevels` and `stopTime` (§5); `shuttlePreset`.
   Tests: two aisle lifts, in and out, each serving three lanes, with a lift
   trip from lane F3 to level 6 computed by hand; a lane its lift cannot
   reach fails validation; a `lift` node at an aisle level warns; the
   two-device lift cases in §5; renames in the editor; compose height
   matching; no `front` is bit-identical.
3. **Banded shuttles, `change: "lift"`.** Tests: a level change ridden by
   hand-computed lift time; tote trips and shuttle trips share the lift;
   `limitedBy` shows `lifts` when shuttle changes swamp it; the per-level
   versus per-shuttle test in §2; one-level bands are bit-identical.
4. **Deep racks, two deep first.** `rehandleTo`, `placement`, `deepTime` and
   the rehandle results on today's `depth: 2`, then `depth` up to 8. Tests:
   by-class placement cuts rehandles against front-first at depth 2; a
   hand-computed triple-deep retrieval with two blockers; no deadlock on a
   full level (property test over seeds); depth 2 with defaults is
   bit-identical to today.
5. **`change: "climb"`, and several shuttles per band** with level locks.
   Tests: climb time against trapezoid motion; no two shuttles on one level;
   climb energy.

## Appendix: racks more than one load deep (stage 4)

- `depth` is widened from `1 | 2` to a whole number from 1 to 8. The JSON
  enum `[1, 2]` becomes an integer range, so old files stay valid.
- **Rehandling.** To reach position d the shuttle first moves the loads in
  positions 0..d−1, front first, one trip each, to a free slot on the level:
  `rehandleTo: "first"` (default, today's scan) or `"nearest"` (shortest
  travel, ties to the lower index, as [L16b] assumes). Each blocker costs its
  travel, 2 × `handlingTime`, and `deepTime` × its position at both ends. To
  stay deadlock-free, new loads never take a level's last depth−1 free places
  (depth 2: today's rule).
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
