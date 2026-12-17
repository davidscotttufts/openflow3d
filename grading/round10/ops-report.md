# Round 10: site operations (main at 7e9015a, worktree r10-ops)

Status: paused at the lead's request. Grades are provisional where marked (p).
All broken files are restored: `git diff` is empty, `git status` shows only `_grade/`. No process of mine is running.
Scripts are in `grading/round10/probes/ops/`; run them from the worktree root with `nice -n 15 node _grade/<file>`.

## Grades

| Feature | Grade | Evidence | Break made, and test that caught it |
|---|---|---|---|
| Booked trucks and doors, unload then load | C | Inbound door matches hand calculation (arrive 600, dock 660, left 1260, 1 late). Finding 2: a "both" door with staging undercounts `unloaded` by 1 | closure ends 600 s early: caught, yard.test. Lateness ignored: caught, truck-arrivals.test |
| Yards | A | 5-truck, 2-door site matches hand calculation: doors, call times, mean wait 134 s, 1 late | `leaveBy` order removed: caught, yard.test |
| Pick areas | B | Walks and tour times match hand calculation (mean 14 m). `short` never longer than the other two in 400 random tours; longer than the true best in 3, as docs allow | best-of-three choice removed: SURVIVED (finding 6) |
| Shipping, waves, staging, pallets per order | A | 60 random sites: orders, unplanned, shipped, stranded, moved, late and truck room all add up; same seed twice identical; seek = straight run on the 6 sites tried | lead time ignored: caught, ship-plan.test. Pallet logic itself not broken |
| Drivers, charging, swaps, away | B (p) | 25 random sites: charge within 0-1, spare count constant, no duplicate drivers, no overlapping tasks, no move begun while away. Finding 8 (docs) | spare charged at once: caught, managed-fleet.test. `away` ignored in `ready`: not caught by the two files run (finding 6) |
| Activity log | A | Rows match hand calculation; run identical with and without activities and floor log | travel leg wrong: caught, activities.test |
| Record links | C | Finding 1: 312 of 378 palletised orders lose their pallet | truck link removed: caught, links.test |
| Stock holds | C | Finding 3: a timed hold releases stock another hold keeps for good | `until` ignored: caught, stock-view.test |
| CSV import (trucks, orders, arrivals) | A | About 15 hostile files: midnight, offsets, 29 Feb, BOM, semicolons, quotes, duplicates, `__proto__`, unix times. Every bad row named with its line | day start: caught. Offset sign: caught. Both operations-import.test |
| Truck forecast | A | State at `now` = direct run at 3 times. Never comes 0.227 against 0.238 calculated; late 0.328 against 0.338 (600 runs) | reseed removed: caught, truck-forecast.test |
| Plan against actual | B | `behind` = direct run at 5 checks on 2 sites. Inherits finding 2 | `promised` replaced by `truck`: SURVIVED (finding 6) |
| Work by hour | A | Needed, possible, done match a hand-made site (138 s); night shifts right across midnight; `carried` adds up | needed from start, not from asked: caught, work-by-hour tests |
| Find problems | A | Worst late truck is the same as in why-late for every seed compared | shortage against done, not possible: caught, find-problems.test |
| Why late | B | Lost less spare = lateness on all 10 late runs of 24. Wrong at "both" doors through finding 2 | manoeuvre time dropped: caught, why-late.test |
| Try changes | B | KPI means of both plans = direct runs, 3 seeds | added people there all day: SURVIVED (finding 6) |
| Sweeps | A | `sweepSite` values = direct runs (360, 390) | operations dropped: caught, operations-sweep.test. `optimizeSite` not run |
| Compare sites | B (p) | A site against itself gives 0 everywhere | default streams changed: not caught by operations-compare.test (finding 6) |
| Maintenance | C | Finding 4: trucks booked at a yard never listed, though the docs say they are | share of fleet out: caught, maintenance.test |
| Handover | B | Finding 5: order of tasks isn't the documented one | short hours ignored: caught. First tasks reversed: SURVIVED |
| Staffing | A | Hours listed and shifted right across midnight | own hours ignored: caught, staffing.test |
| Proofs | A | Verifies; fails with a changed operations file | digest constant: caught, operations-proof.test |
| Validator | A | 5,706 damaged files: no crash, and all 436 accepted ones built and ran 20 s | capacity limit doubled: caught, operations-file.test |
| CLI commands | B (p) | 11 commands run on the examples, plus bad flags: clear errors. No break made | none |

## Findings

### 1. Bug: an order on a pallet isn't linked to its pallet, and the pallet forgets all but its first order
`src/operations/links.ts:133`. `describe` copies `load.data.cases` when the pallet is first seen, but a pallet built at a door grows afterwards (`staging.ts`, `stack`).

Command: `nice -n 15 node _grade/b.mjs` (the ship-waves example with `pallets: { orders: 6 }`, 20 loads a truck, full day)
```
6 north-2 orders loaded 60 order loads linked 10 pallets 1,1,1,1,1,1,1,1,1,1
6 south-1 orders loaded 79 order loads linked 14 pallets 1,1,1,1,1,1,1,1,1,1,1,1,1,1
orders whose pallet is not found 312 of 378
```
Without pallets: 0 of 378.
Expected: 60 order loads for north-2 and up to 6 on each pallet; docs/operations.md:318 says "A pallet knows the cases stacked on it".
Fix: keep the live `cases` list, or read it again in `step` for pallets still on the floor. Test: `related({ order })` for the second order on a pallet.

### 2. Bug: a door that unloads then loads counts one load too few as unloaded
`src/operations/dock-door.ts:280-282`. In the step that takes off the last load, `emptied()` turns the door to loading and `loadNext()` puts a staged load on before `unloading - this.loads.length` is worked out, so the difference is 0. It needs a staging area with a load ready.

Command: `nice -n 15 node _grade/b2.mjs`
```
staging true  [ 'A booked to bring 5 unloaded 4 loaded 4', 'B booked to bring 8 unloaded 7 loaded 8' ] sink 13
 plan done 23 booked 23 (5+4+8+8=25)
staging false [ 'A booked to bring 5 unloaded 5 loaded 4', 'B booked to bring 8 unloaded 8 loaded 8' ] sink 13
 plan done 25 booked 25 (5+4+8+8=25)
```
The sink got all 13 loads, so the loads are right and the record is wrong. It also spoils:
- `planAgainstActual`: 23 in place of 25.
- `whyLate`: `nice -n 15 node _grade/s.mjs` gives `"step":"unload","from":1060,"to":1110,"least":40,"lost":10` for 5 loads of 10 s that lost nothing.
- By reading only, not run: the truck lists and the inspector, which show the same field.

Expected: `unloaded` 5 and 8.
Fix: count unloaded loads before `this.loadNext()`. Test: a "both" door with staged loads waiting.

### 3. Bug: when a timed hold ends, it releases stock that another hold keeps for good
`src/operations/build.ts:112` and `:118`. `aisle.available()` leaves out loads already held, so the second hold never gets them, and the first hold's `until` frees them.

Command: `nice -n 15 node _grade/m.mjs hold`
```
[recount share 1 until 100, damaged SKU-0001]  t50 held 9 of 9   t150 held 0 of 9
[damaged SKU-0001, recount share 1 until 100]  t50 held 9 of 9   t150 held 9 of 9
```
(Hold lists shortened here; the script prints them in full.)
Expected: 9 held at t150 in either order. docs/operations.md:337 says `skus` takes all loads of those items, "or for good". No warning is given.
Fix: keep every hold on a load, and release it when the last one ends; or apply holds without `until` first, then by latest `until`.

### 4. Bug: maintenance doesn't list trucks booked at a yard
`src/operations/maintenance.ts:168` reads only `docks.*.appointments`.

Command: `nice -n 15 node _grade/an.mjs maint` (truck-yard, door1 out for the whole 8 hours)
```
yard dock out all day: trucks listed 0 tooFew false
T01 may only go to door1: 0 false
```
Expected: T01, which can go to no other door, is listed and the day is `tooFew`. docs/operations.md:610 says a truck booked at a dock that is out of use is listed.
Fix: include yard appointments whose every possible door is out at the booked time; or say in the docs that yards aren't covered.

### 5. Nit: handover lists a failed door before a blocked truck
`src/operations/handover.ts:158-161` pushes both kinds in one loop over the doors. A yard truck past its `leaveBy` is likewise added after `orders` (by reading; not run with a shipping plan).

Command: `nice -n 15 node _grade/t.mjs`
```
tasks2 [{"kind":"down","what":"d1"},{"kind":"blocked","what":"B","door":"d2"},{"kind":"late","what":"D","to":500},...
```
Expected: blocked first (docs/operations.md:456, "in this order").
Fix: sort the tasks by kind at the end. Test: one failed and one blocked door.

### 6. Gap: breaks that no test I ran noticed
Each was made alone, tested, then restored.

| File | Exact change | Tests run, all passed |
|---|---|---|
| `pick-area.ts:401` | `this.length(b) < this.length(a) - 1e-9 ? b : a` to `a` | pick-area (12) |
| `plan-actual.ts:100` | `r.promised === b.id` to `r.truck === b.id` | truck-forecast, plan-actual, truck-arrivals (26) |
| `try-changes.ts:77` | `...out.map(` to `...[].map(`, so an added person is there all day | staffing, try-changes, and the other .ts tests naming `tryChanges` (28) |
| `handover.ts` | `tasks.reverse();` added after `const behind = new Set<string>();` | handover (8) |
| `managed-fleet.ts:229` | `!x.low && this.away(v.index) === null` to `!x.low` | managed-fleet, staffing (31). NOT run: try-changes, why-late, handover, which also mention `away` |
| `compare-sites.ts:69` | `opts.streams ?? 'separate'` to `?? 'shared'` | operations-compare (8). NOT run: CLI tests |

The last two may be caught by the files not run. At `managed-fleet.ts:378` a second `away` check covers fleets with drivers, so the test needed is for a fleet without.

### 7. Not settled: trucks that stay well after `leaveBy`
In `_grade/fz.mjs`, 25 trucks in 60 random sites left 60 to 451 s after the later of `leaveBy` and docking. `ship-plan.ts` `finished` keeps a truck while any of its loads is staged. Finishing what was staged by `leaveBy` fits the docs; taking loads staged after it would not. I haven't checked which it was, so this is not a finding yet.

### 8. Nit: docs contradict themselves on battery swaps
docs/operations.md:253-254 lists "batteries that are swapped" as not modelled, while "Changing batteries" in the same section documents `swap`, which works.
Fix: delete the phrase.

## Not covered
- `optimizeSite`, `SiteEnv`, `inspect`, zones, follow and whereabouts; the staffing worker.
- `openflow3d build`, `prove` and `verify` through the CLI with operations (proofs checked in code only).
- `schema/operations-v1.json` against the validator.
- Figures of the 3D and React parts (another grader).
- `maxRows` and `maxRecords` overflow; links in a run with `loadHistory: 0`.
- Breaks for pallets per order, waves, `hold`, `optimizeSite` and the CLI.
- `find-problems`: blocked, congested and idle figures were not checked by hand.
- Most docs code samples: only the `ts run` sample (a near copy) and the shell commands were run.

## To do when woken
1. Settle finding 7: count loads staged after `leaveBy` on trucks docked before it.
2. Run the test files left out for the last two breaks in finding 6.
3. Break the pallet, wave and CLI logic; check the schema against the validator; run `optimizeSite`.
