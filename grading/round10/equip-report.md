# Round 10: EQUIPMENT (full report)

Worktree: `<scratch>/r10-equip` (HEAD 7e9015a). Run every command below from there. Scripts are in `_grade/` and import `dist/`.

No load was lost or duplicated in any random run of the unmodified code, and no two vehicles came within 0.5 m (centres). Three behaviour bugs, two API gaps, and several breaks that no test I ran noticed, some of which lose loads.

## Grades

| Feature | Grade | Evidence | Break → test that caught it |
|---|---|---|---|
| Sources, sinks, buffers, stations | A | 150 random dock→depalletizer→lift→station→buffer→palletizer→fleet→dock chains, most with failures: cases conserved; 90 s chunks and an `activity` listener gave the same metrics as one straight run (`mix.mjs 150`) | Capacity off by one → equipment-gaps, equipment-r3; source drops its pending load → equipment-r3; station and buffer pitch warnings → junction-capacity |
| Storage aisles | B | 120 random aisles with failures and holds: conserved, never two loads in a slot, no held load picked (`stor.mjs`). Requests left over were in double-deep aisles with walled-in loads, as documented. Finding 4 | Walled-in rule → equipment-gaps; hold → stock-view. Two survived (finding 6) |
| Loop sorter | B | 120 random loops with failures: conserved, none to a wrong chute (`sort.mjs`) | Chute choice → equipment-gaps, -r3; carrier passing → -r3, -r7. Lap limit survived |
| Palletizer, depalletizer, workstation | B | Chains above; 150 random workstations: units picked = units ordered, all 40 orders done (second half of `lift.mjs`) | Close one case early and case count → equipment.test; workstation record end → machine-activities. `finished` check survived |
| Truck docks | B | Conserved. Finding 3 | Capacity → equipment.test, turnaround; dwell → equipment-r9, turnaround; inbound fit → -r4, -r9; settling → machine-activities. `rowsFull` survived |
| Fleet: assignment, failures, handovers | C | 60 random grids with vehicle failures and 150 without: no loss, duplicate or overlap (`fleet.mjs`, `nofail.mjs`). Finding 1 | Claim kept on failure → equipment-gaps, managed-fleet; detours → -r3; handover → equipment.test |
| Fleet traffic: `untangleAfter`, rescue, PIBT | C | Over 400 random grids the new default delivered 45,262 loads, against 34,053 with it off (`cmp.mjs`). `bench/pibt-grid.ts` gives the docs' figures. Finding 2 | Mesh rule, both ways → fairer-defaults; PIBT cycle check → pibt, -r3; going straight to serial rescue → bench-pins |
| Crews | B | `via`, `until`, `cancel`, away and breaks correct in the cases tried (`crew.mjs`). Finding 5 | `then`, `via` → pick-area; away → try-changes; breaks → managed-fleet; skills → equipment-gaps |
| Vertical lift | C | 120 random lifts conserve loads (`lift.mjs`). Finding 1 | Level choice → lift.test; carriage size → validation |
| Activity records of machines | B | Aisles and lifts: every time present and in order. Sorters and workstations: checked only that every record ends. A listener did not change results for aisles, lifts or the chain | Vehicle's `dropped` → activities; workstation end → machine-activities. Lift's `dropped` survived |
| Delivery | A | 400 random plans match my own counting of unloads, rehandles and pallet moves (`deliv.mjs`); CLI gives 117 → 28 and 13 → 7 as documented. `src/delivery` is unchanged since rc.7 | Overlap test → 18 failures in delivery.test |
| Equipment records | A | Bad values, range edges, applying twice, changed digest and wrong node type behave (`rec.mjs`). Finding 7 | Validity range → equipment-records |

## Findings

### 1. Bug: fleets and vertical lifts silently deliver to the wrong destination while the right one is down

- **Where:** `src/core/equipment/fleet.ts:549-552` (`dropoffFor`, `?? reach[0]`); `src/core/equipment/lift.ts:218` (`levelOf`, the first-outlet fallback after line 237). `closestTo` and `distancesTo` leave out failed nodes, so a destination that is only down looks unreachable.
- **Run:** `node _grade/wrong.mjs`. Ten loads, all for B; the station before B is down from 60 s to 180 s.

```
lift all 10 loads are for B; delivered { A: 4, B: 6 } warnings [] route.unreachable 0
fleet all 10 loads are for B; delivered { A: 4, B: 6 } warnings [] route.unreachable 0
track all 10 loads are for B; delivered { A: 4, B: 6 } warnings [
  'Track "t": every way to destination "B" is down (failed equipment), so it takes the first exit that is up ("checkA"); it may queue in front of the failure'
] route.unreachable 4
```

- **From a scenario file:** `node _grade/wrongscen.mjs` → `A 4 B 6 warnings []`.
- **Expected:** at least the warning and counter `Track` gives. docs/equipment.md:191 says a fleet load goes to the drop-off nearest its destination among those the vehicle can reach. For lifts, docs/equipment.md:311 documents the first-outlet fallback, but not that a temporary failure triggers it.
- **Fix:** if the destination is only down, wait, or choose by distance ignoring failures. Otherwise warn and count `route.unreachable` as `Track` does. Add a test with a failure beyond the drop-off and beyond the lift's outlet.
- **Age:** the fleet fallback dates from a5b55cb and is in rc.6, so it is not new this round.

### 2. Bug: `traffic: "pibt"` can stop for good when a pickup is a dead end

- **Where:** `src/core/equipment/fleet.ts:1319` (`planPibt`); `fleet.ts:1153` (`watchTraffic` starts a rescue only for `"reserve"`).
- **Layout:** a 4 × 3 grid of two-way lanes, 4 m apart, with the pickup and the drop-off each one waypoint off the grid: 14 waypoints.
- **Run:** `node _grade/pibtlock.mjs 5` (seed 2, 5 vehicles, 4 h; last six lines shown).

```
delivered in 4 h 1 deadlocks 238
0 toPickup w01 false dockIn false
1 toPickup w10 false w00>w01>dockIn false
2 toDropoff dockIn false w01>w11>w21>w31>dockOut true
3 toPickup w11 false w01>dockIn false
4 toPickup w00 false w01>dockIn false
```

(Columns: vehicle, state, waypoint, moving, route, loaded.) With 6 vehicles (`node _grade/pibtlock.mjs`):

```
119 "f": vehicles locked up (on their way to a pickup or drop-off, none got closer for 60 s)
delivered in 4 h 1 deadlocks 239
```

- **Over 8 seeds of an hour** (`node _grade/spur.mjs`, as `deliveries@time of the last one`):

```
reserve 5 54@3520 52@3570 58@3570 59@3590 60@3560 60@3570 52@3590 67@3600
reserve 6 64@3590 58@3560 56@3530 52@3550 63@3600 64@3600 59@3600 56@3590
reserve 7 60@3580 58@3550 55@3570 54@3580 57@3570 76@3530 50@3520 53@3600
pibt 5 16@580 1@60 1@30 3@110 2@80 8@320 2@60 12@550
pibt 6 7@300 1@60 2@80 3@110 2@80 2@100 2@60 10@440
pibt 7 3@110 1@70 2@80 3@100 2@80 3@140 2@70 9@390
```

  All 24 PIBT runs stopped within 10 minutes. With 2, 3 and 4 vehicles PIBT kept delivering on all 8 seeds (88 to 136 loads). To rerun those, set the vehicle list in `spur.mjs` to `[2,3,4,6]`.
- **Cause (from the code and the final positions):** vehicle 0 waits at the mouth of the dead end and has been on its way longest, so it plans first. It can't push the loaded vehicle out of the dead end, so it stays and claims its own waypoint, which is the loaded vehicle's only way out. Its age keeps growing, so the order never changes. The step-aside fallback finds no refuge, because the vehicles behind fill the neighbouring waypoints.
- **Expected:** deliveries go on, as with `"reserve"`, or the docs state the limit. docs/equipment.md:156 recommends PIBT for grid-like layouts that aren't packed full, and :183 recommends it for a layout that keeps locking up. The default's lockup warning says "try traffic: "pibt"". The PIBT lockup warning gives no advice.
- **Fix:** start the serial rescue for `"pibt"` as well, or plan a vehicle leaving a dead end before one waiting to enter it. Until then, document the limit and correct the advice in the docs and the warning. Add this layout as a test.

### 3. Bug: an outbound truck can stay far past `maxDwell`

- **Where:** `src/core/equipment/dock.ts:229` (`canAccept`), `:446` (`late`), `:460` (`(full || late || this.finished) && !settling`). A late truck still accepts loads, and it can't leave while one is moving to its place. If loads come faster than they settle, it leaves only when full.
- **Run:** `node _grade/dock2.mjs`. The truck docks at 10 s, `maxDwell` is 60.

```
a load every 5 s; docked at 10, maxDwell 60; left at 145 loads 26 dwell 134.7
a load every 8 s; docked at 10, maxDwell 60; left at 220 loads 26 dwell 209.7
a load every 12 s; docked at 10, maxDwell 60; left at 119 loads 9 dwell 108.3
a load every 20 s; docked at 10, maxDwell 60; left at 71 loads 3 dwell 60.0
```

- **Expected:** docs/equipment.md:229: a truck takes loads "until it is full, or until `maxDwell` seconds have passed". It should leave at 60 s plus at most the settling time of the load already moving in.
- **Fix:** return false from `canAccept` once `maxDwell` has passed since `loadingSince`. `this.finished` goes through the same line, so check `DockDoor`'s leave time for the same thing; I did not test it.

### 4. Gap: `StorageAisle.freePlaces` (new) goes negative during a relocation

- **Where:** `src/core/equipment/storage.ts:563` (`freeUnreserved`), `:641` (`freePlaces`). `src/operations/stock.ts:80` passes it on as `free`.
- **Run:** `node _grade/free.mjs`. One level, 2 bays, double-deep, 7 of 8 places full; one deep load requested and one load arriving.

```
0.5 free 0 empty slots 1 shuttle 0
4.0 free -1 empty slots 2 shuttle 0
7.0 free 0 empty slots 1 shuttle 1
10.0 free 1 empty slots 2 shuttle 1
19.5 free 0 empty slots 1 shuttle 1
21.5 free 0 empty slots 2 shuttle 1
23.5 free 1 empty slots 1 shuttle 2
```

  (The last number is `a.relocations`.)
- **Cause:** the load on the shuttle still counts in `storedCount`, its new slot is reserved, and its old slot can be reserved for the arriving load: three places counted for two.
- **Expected:** 0 or more: "Places with nothing in them and nothing on its way to them".
- **Fix:** count slots that are empty and not reserved, or take the load out of `storedCount` while it is on the shuttle. `canAccept` uses the same figure, so an aisle may also turn a load away briefly; I did not measure that.

### 5. Gap: crew options accept mistakes silently

All from `node _grade/crew.mjs`.

| Where in `src/core/equipment/crew.ts` | Case | Output | Expected and fix |
|---|---|---|---|
| `:485` (`then`) | Person 0 has skill `a`, person 1 has `b`. A task needing `a` is followed by a `then` task with `needs: 'b'` | `then unqualified => a:0,b:0` | `needs` is documented as a skill the person must have. Check it for this person, then throw or put the task in the queue |
| `:288` (`shiftsOf` uses `find`) | Two `hours` entries for person 0: `[[0,100]]` and `[[200,300]]` | `duplicate hours => [ true, false ]`, no warning | Throw on a second entry for the same person |
| `:269` (`away`) | `away: [{ person: 0, from: 3, till: 9 }]` | `away misspelt => warnings: ` (none) | A missing `to` means away to the end, so the typo removes the person for good. Call `warnUnknownKeys` on each entry of `away` and `hours` |
| `:277` (`hours`) | `hours` given as an object | `THROWS (opts.hours ?? []).entries is not a function or its return value is not iterable` | Check for a list and name the crew and option |
| `:269` (`away`) | `away` given as an object | `THROWS (opts.away ?? []).forEach is not a function` | Same |

### 6. Gap: breaks that no test I ran noticed

Each is one edit in `src/`, then the tests listed, then restored. "Effect" is from the same edit in `dist/`, since restored.

| File | Exact change | Effect | Tests run |
|---|---|---|---|
| `storage.ts:1213` | delete `this.slots[to] = blocker;` | 8 loads stored and all requested, deep ones first: 6 come out instead of 8 (`relo.mjs`) | storage, core-r9, equipment set, scenarios, conservation, machine-activities, stock-view, proof |
| `palletizer.ts:165` | `&& !this.placing && !this.finished &&` → `&& !this.placing &&` | 8 cases, 2 a pallet, output blocked for 60 s: 1 pallet leaves instead of 4, though 4 are counted (`obs.mjs`) | equipment set, engine-round2, links, machine-activities, scenarios, collide, conservation, r7-tools, conservation-proof-fail, evidence, porting, sweep |
| `dock.ts`, `const full` in `step` | `(n > 0 && this.rowsFull(n))` → `false` | A trailer that holds 22 of a size, `capacity` 26, exactly 22 loads: the truck never leaves (`obs.mjs`) | equipment set, appointments, turnaround, engine-round2, core-round3, collide, machine-activities, find-problems, truck-forecast, links |
| `sorter.ts:325` | `c.laps >= this.maxLaps)` → `c.laps > this.maxLaps)` | `maxLaps` 2 on a 32.6 m loop at 1 m/s: rejected at 108.7 s instead of 76.1 s, one lap late (`obs.mjs`) | equipment set, validation, scenarios, conservation |
| `lift.ts`, `fetch` | delete `this.fetching.dropped = true;` | Not checked | machine-activities, activities, lift, links |
| `storage.ts`, `chooseFreeSlot` | `if (frontFree && !this.reserved[back]) return front;` → `if (frontFree) return front;` | None seen: 40 runs never put a load behind a front load already there (`obs.mjs`). My check may be too weak. Left out of my first report | storage, core-r9, equipment set, scenarios, conservation, proof |

"Equipment set" is equipment, equipment-gaps and equipment-r3, -r4, -r4b, -r5, -r7, -r8, -r9. I did not run the full suite, so another test may catch some of these.

**Fix:** one test for each of the first four; `relo.mjs` and `obs.mjs` hold ready cases.

### 7. Nits

- **`src/scenario/equipment.ts:193`:** a record with `class: "toString"` passes the class check, because the lookup finds the inherited property. `node _grade/rec.mjs` → `$.behaviour: Cannot read properties of undefined (reading 'a')`. Use `Object.hasOwn`.
- **docs/equipment.md, Lockups (left out of my first report):** the one-at-a-time rescue is said to get "through any lockup with a free waypoint to move into". `node _grade/t148.mjs 148` (default traffic, 5 vehicles on a 5 × 2 grid with lanes missing, drop-off in a dead end) delivered 0 of 8 loads in an hour with waypoints free. It warned at 475 s that there was no free waypoint, then shuffled vehicles with no new kind of warning in the part I read. Working it through by hand, I think this layout can't be untangled at all, so this is about the wording, not a bug in the rescue. I have not proved that.

## Not covered

- The full test suite.
- `openflow3d/operations` (`DockDoor`, yards, `ManagedFleet`, pick areas), except where its tests caught a break.
- 3D drawing, and overlap of loads in queues, in trailers or on forks. My overlap check covered vehicle centres only.
- `Timeline` seek. I compared chunked runs with straight runs instead.
- The docs' "174 runs on 58 random meshes" figures, and the exact 4 × 3 grid figures (324 against 203, 309 against 113). My version, 10 seeds at 4 m spacing, gave 272 against 182 with 4 vehicles and 251 against 91 with 8; one seed at 3 m gave 316 against 204 and 303 against 122.
- `capacity.md`, policies on equipment, `holdSource` edge cases, and the delivery CSV and 3D code.

## State of the worktree

`src/` is at HEAD, and the `dist/` files I patched were restored from copies. Only `_grade/` is untracked.
