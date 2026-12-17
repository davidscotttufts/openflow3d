# Round 10: engine core, full report

Graded: main at 7e9015a, worktree `<scratch>/r10-core`.
Run every command below from that worktree; the scripts are in `_grade/`. They import the worktree's built `dist/`, which I used as supplied (I did not rebuild it to confirm it matches `src/`). The vitest runs use `src/`.

The core is solid except for one serious bug: rings with two infeeds lock up for good under the new default merge policy. A one-line fix cleared it in my tests.

## Grades

| Feature | Grade | Evidence | Break I made -> test that caught it |
|---|---|---|---|
| Clock, events, `schedule`/`at` | A | 80 fuzzed runs gave the same state in one call or in pieces | Reversed tie order -> basics/determinism |
| Random numbers, streams, `reseed`, `atDrawn` | B | Reseeding is repeatable and keeps order rates (29.7 against 30 expected); finding 5 | No redraw -> truck-forecast; default `shared` -> fairer-defaults |
| Tracks: spacing, corners, capacity | A | The 11 documented capacity figures I re-ran are within 1 point | Ignored `spacing` -> flow; `bendGap` = 0 -> 7 tests in core-round3/4/5 |
| Merges and merge policies | C | Finding 1. Away from rings, shares are right | `alternate` never yields -> merge-policy, fairer-defaults |
| Diverts and junctions | C | 271 fuzzed networks without failures were clean; findings 2, 3, 8 | `queueRoom` off -> junction-capacity; `clearOfTurn` off -> ring-corner |
| Recirculation and rings | C | Finding 1 | `leavesRoom` off -> ring-corner |
| Routing by destination, through stations | A | Failed and full exits routed as documented | Ignored `down` -> engine-round2; station detour allowed -> recirculate-stations |
| Metrics, statistics, conservation | A | 200 random comparisons with brute force matched; no load lost in any fuzz | Wrong quantile -> phase0, core-hardening; wrong rate window -> core-round3; removals uncounted -> conservation |
| Timeline and checkpoints | A | 15 example and cookbook scenarios: seek = straight run, also from a checkpoint | Wrong checkpoint -> determinism |
| Failures | A | 200 sets of 6 overlapping windows gave the right downtime | Windows don't stack -> core-hardening, core-round3 |
| Demand, `PickRelease`, `aisleChoice` | B | Daily profile right over 200 days; findings 4, 7 | Rotation stopped -> aisle-choice; thinning off -> core-round4; `ordered` not sent -> links |
| Policies and decision points | B | Code fine; docs contradict themselves (finding 6) | Policy draws from `sim.rng` -> phase1 |
| Recorders and exports | A | Same results with observers attached; state times add up to the run | States mislabelled -> states; KPI rows skipped -> scenarios |

## Findings

### 1. Bug, serious: a ring with two infeeds locks up for good under `alternate` (the default) and `priority`

**Where:** `src/core/track.ts:734`, in `winsMerge` (the "g can't come yet anyway" check); it interacts with `leavesRoom`, `track.ts:335`.

**Cause:** a load on the ring yields to an infeed load whose turn it is. `leavesRoom` is holding that infeed load back because the ring is nearly full. Each waits for the other, beside an empty belt and idle stations.

**Run:**
```sh
MP=first-come node _grade/rings.mjs 200 290 900
MP=alternate  node _grade/rings.mjs 200 290 900
MP=priority   node _grade/rings-pri.mjs 200 290 900   # same rings, infeeds with mergePriority 1
node _grade/ring124.mjs                               # state of two locked rings
node _grade/ring-mp.mjs                               # the same two rings under each policy
```
Arguments: first seed, last seed, seconds. 91 random rings, one or two infeeds, three stations, mixed load sizes. "Locked" = nothing left in the last 120 s.

| Policy | Locked, of 91 | With the fix below |
|---|---|---|
| `first-come` | 0 | not run |
| `alternate` | 6 (seeds 205, 234, 235, 253, 281, 282) | 0 |
| `priority`, infeeds ranked higher | 41 | 0 |

Every locked ring has two infeeds. Output for one, and for the two rings in `ring-mp.mjs`:
```
205 {"policy":"recirculate","mp":"alternate","n":2,"speed":1.34,"spacing":0.01,"w":9.4,"h":7.7} overlapSecs 0 null lastOut 533 unheld 0 []

first-come [[124,"out",573,"last out at",1500],[170,"out",857,"last out at",1499]]
alternate [[124,"out",303,"last out at",727],[170,"out",354,"last out at",614]]
priority [[124,"out",573,"last out at",1500],[170,"out",857,"last out at",1499]]
```
(`priority` in those two has every track at the same priority, so it acts as first come.)

`ring124.mjs`: `124 k 303 nothing moved 1200->3600 s: true`. Belt `a` is empty, all three stations are idle, and the front load of `e` waits at 10.18 of 11.04 m for infeed `i`, whose front load waits at 5.08 of 6 m. Seed 170 is the same with belt `a3` empty, `a2` waiting for infeed `j`.

**Expected:** the ring keeps moving. CHANGELOG "Unreleased": "A full ring of conveyors keeps moving ... 12 stood still before and none does now". docs/equipment.md:64: "the policies never lock a merge up".

**Compared with rc.8:** `MP=first-come node _grade/rings8.mjs 200 290 900` (rc.8's default policy) flags 21 of 91, for stalls, overlaps or both. So the ring fix is a real improvement under `first-come`; the new default brings part of the problem back.

**Suggested fix (tested):** in `winsMerge`, straight after the "g can't come yet anyway" check:
```ts
if (e.loop().length && !e.loop().includes(g) && !g.leavesRoom(e, w, g.path.length + 1)) continue;
```
I built this into `_grade/dist2`: `rings-fix.mjs` (alternate) and `rings-prifix.mjs` (priority) both end `done 200 290 bad 0`. I did not run the repo's tests with the fix, nor measure its effect on throughput.

**Test gap:** `test/ring-corner.test.ts` only has rings with one infeed. Add two-infeed rings under `alternate` and `priority`.

### 2. Bug: loads overlap, with no warning, where a spur leaves and an infeed joins at the same point

**Where:** `src/core/track.ts:204` (`connect`, where feeders are registered and layout warnings raised) and `junctionClear`.

**Cause:** the infeed is connected only to the main line, so it and the spur are neither feeders nor exits of each other. Nothing compares their loads, though the infeed's end and the spur's start are the same point.

**Run:** `node _grade/min.mjs` (main line along x, spur out at +z, infeed from -z, all meeting at x = 8; 0.6 x 0.4 m totes)
```
four-way, infeed connects to both=false samples with overlap 103 of 600 [11,"spur@0.02","infeed@5.53"] warnings 0
four-way, infeed connects to both=true samples with overlap 0 of 600 undefined warnings 0
```
Random versions: `BOTH=1 NJ=2 node _grade/net.mjs 1 60 300` ends `done 1 60 bad 56 warned 0`. On rc.8 (`net8.mjs`, same arguments) it is 59 of 60, so this is not new.

**Expected:** no overlap, or a warning. docs/equipment.md:63: "Junctions turning up to 150 degrees are collision-free with any load sizes unless one of these warnings is raised."

**Suggested fix (not tested):** count the other exits of a track's fellow feeders as part of the junction in the clearance checks; or have `connect` warn and suggest connecting the infeed to both exits or moving one of them along.

### 3. Bug: wide loads overlap at a divert while their way is down

**Where:** `src/core/track.ts:1040` (`nextFor`), used by `clearOfTurn` at `track.ts:812`.

**Cause:** when no exit leads to the destination, `Simulation.route()` falls back to the first exit that is up, but `nextFor` returns null. `clearOfTurn` then skips its check, and the load behind moves into the space the front load turns through.

**Run:** `node _grade/fail-turn.mjs`
```
0.6x0.4 m down 60-120 s overlapping samples 0 of 1800 undefined sent to q 25
0.6x0.6 m down 60-120 s overlapping samples 0 of 1800 undefined sent to q 23
0.4x0.6 all up overlapping samples 0 of 1800 undefined sent to q 0
0.4x0.6 m down 60-120 s overlapping samples 243 of 1800 ["63.0","spur@0.02","in@7.56"] sent to q 33
0.6x0.8 all up overlapping samples 0 of 1800 undefined sent to q 0
0.6x0.8 m down 60-120 s overlapping samples 242 of 1800 ["63.8","spur@0.00","in@7.35"] sent to q 23
```
Only loads wider than they are long are affected here. In the fuzz with failures, `node _grade/net.mjs 400 520 400 1`, 5 of 121 networks overlap (403, 415, 438, 492, 518), each with the "every way to destination ... is down" warning.

**Expected:** no overlap, as with everything up.

**Suggested fix (not tested):** give `nextFor` the same fallback as `route()`: `return best ?? exits.find((e) => !e.down) ?? null;`

### 4. Gap: `aisleChoice: "rotate"` is uneven when only some aisles hold the item

**Where:** `src/core/demand.ts:496`.

**Cause:** the starting aisle moves on by one each time, whether or not it has the SKU. Turns that start at an aisle without it all pass to the next aisle that has it.

**Run:** `node _grade/rotate.mjs` (four aisles, one SKU, 120 orders/h for 2 h)
```
rotate SKU in aisles 0,1 totes retrieved per aisle 167 61 0 0
rotate SKU in aisles 0,1,2,3 totes retrieved per aisle 57 57 57 57
rotate SKU in aisles 0,2 totes retrieved per aisle 114 0 114 0
```
**Expected:** about 114 and 114 in the first case. docs/policies.md says the rotation "spreads the work over every aisle".

**Suggested fix (not tested):** among equally short queues, take the aisle that least recently served a line; or say in the docs that the spread is even only when every aisle stocks the item.

### 5. Gap: `atDrawn` forgets a draw of `Infinity`, so `reseed` never draws it again

**Where:** `src/core/simulation.ts:487` (`if (t === Infinity) return;` in `setDrawn`, before the entry is added to `drawn`).

**Run:** `node _grade/drawn.mjs` (first draw gives Infinity, later draws give 50; reseed at 10 s, run to 110 s)
```
Infinity first, then 50: draw calls 1 ran 0
```
**Expected:** 2 draw calls, ran 1. The doc comment says `draw` is called "again by `reseed` if that comes before the time".

**Suggested fix (not tested):** add the entry to `drawn` without an event, and let `reseed` skip the cancel when there is none. Or document that Infinity is final. No built-in caller I read is affected.

**Nit, same function:** bad arguments give raw errors: `atDrawn(5)` -> `draw is not a function`; `atDrawn(() => 5)` -> `number 5 is not iterable (cannot read property Symbol(Symbol.iterator))`. `schedule` and `at` name the argument.

### 6. Gap: docs left over from the old defaults

| Where | Says | Should say |
|---|---|---|
| docs/policies.md:106 | "The default, `"first"`, keeps the order of `from`" | `"first"` keeps the order of `from`; the default is `"rotate"`, as the paragraph above it says |
| docs/policies.md:121 | "order arrivals and process times share the simulation's main random stream" | only with `streams: "shared"`; by default arrivals have their own stream |
| docs/statistics.md:7 | "Everything random in a simulation goes through `sim.rng`" | by default demand and failures use named streams, as line 44 says |

Related nit: the samples in docs/from-simpy.md and docs/tutorial.md draw arrivals with `s.rng.exp(8)`, which is `sim.rng`. `SourceOptions.interval` advises the source's own `rng`: `(_s, rng) => rng.exp(8)`.

### 7. Test gap: held stock counted as available goes unnoticed

**Where:** `src/core/demand.ts:437`. Exact change under "Surviving breaks" below.

**Effect if it regressed:** a line whose only totes are held would count as stocked: no "passed over" warning, and it would use up the lookahead.

**Suggested fix:** a test with all totes of one SKU held, checking the warning and that later lines are still released.

### 8. Nit: loads longer than a belt can overlap across it, with no warning

**Where:** `frontLimit` in `src/core/track.ts`, which looks only at the next belt.

**Run:** `SHORT=1 node _grade/net.mjs 1 150 300`
```
66 hits 5 [158.5,["72->k@t2:0.00 1.2x0.8","86->k@t3:0.08 1.2x0.8"]] lastOut 298 layoutWarn 0 0 []
79 hits 2 [180.5,["88->k@t3:0.12 1.2x0.3","98->k@t2:0.00 1.2x0.3"]] ...
108 hits 1 [240,["78->k@t3:0.15 1.2x0.4","79->S2@t1:7.98 1.2x0.4"]] ...
118 hits 1 [98,["61->k@t4:0.14 1.2x0.3","72->k@t3:0.00 1.2x0.3"]] ...
125 hits 7 [64.5,["37->k@t2:0.00 1.2x0.3","45->k@t3:0.03 1.2x0.3"]] ...
done 1 150 bad 5 warned 0
```
All five involve 1.2 m loads; a simple straight line with a 1 m middle belt (in `min.mjs`) did not reproduce it. rc.8 does it too (seeds 66, 79, 118). With the belts between junctions at least 3 m long, 150 of 150 networks are clean.

**Suggested fix:** warn when a load longer than the belt comes onto it.

### 9. Nit: docs figures slightly off

| Where | Docs | Measured |
|---|---|---|
| docs/from-simpy.md:50 | 215 blocked; seeds 1-5: 148-224 | 214; 147-223 (done 237-244, as stated) |
| docs/tutorial.md:83 | 48-97 turned away over seeds 1-3 | 87, 60, 90 |

Run: `node --experimental-strip-types --no-warnings _grade/doc-from-simpy.ts`, and the same for `_grade/doc-tutorial.ts`.

## Surviving breaks

**One real survivor.** `src/core/demand.ts:437`:
```diff
- (l.holder as StorageAisle).heldFor(l) === undefined
+ (l.holder as StorageAisle).heldFor(l) !== null
```
Passed stock-view (9 tests), and operations-file, r4-backlog and aisle-choice. I did not run the rest of the suite against it.

**Survived some files, caught by another:**

| Change | Passed | Caught by |
|---|---|---|
| demand.ts, `rng.next() * this.peak <= this.rateAt(x)` -> `rng.next() <= 1` | flow, phase2, core-hardening, basics | core-round4 |
| export.ts, `this.next += this.every;` -> `this.next += 2 * this.every;` | core-hardening, core-round3/4/5 | scenarios |

**Inconclusive:** track.ts, `if (front.s < len - EPS) break;` -> `len - 0.3` (loads leave a belt 0.3 m early) passed flow.test.ts, the only file I ran it against.

## Not checked

- `connect.ts` (MQTT, WebSocket), `live.ts`, `vda5050.ts`, `learned.ts`, `proximity.ts`, and `collide/` beyond using `loadOverlaps`.
- Crew shifts (`shifts.ts`), and warm-up beyond running its docs sample. I made no break for warm-up.
- The long runs behind docs/validation.md, and the 16-seed and fleet-grid figures in the changelog.
- Rings with arcs, three or more infeeds, or equipment feeding the ring directly.
- The first-come merge figures (345 against 0), left to merge-policy.test.ts.
- The full test suite. Each break was run only against the files I expected to catch it.

## State of the worktree

`src/` is at HEAD; `git status` shows only `_grade/`. That folder holds the scripts, `dist2` (built with the fix for finding 1) and `dist8` with `rc8src` (rc.8, for comparison).
