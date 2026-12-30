# Equipment

Each type of equipment is a class in `openflow3d` (core) and a node `type` in scenario files. All of them are deterministic: the same seed gives the same run.

| Scenario `type` | Class | What it does |
|---|---|---|
| `track` | `Track` | Conveyor: accumulation, merges, diverts, routing by destination |
| `station` | `Station` | Processes one load at a time (or `capacity`) |
| `aisle` | `StorageAisle` | Shuttle storage with lifts and double-deep slots |
| `sorter` | `LoopSorter` | Tilt-tray or cross-belt loop sorter |
| `workstation` | `Workstation` | Goods-to-person pick station with paired ports |
| `fleet` | `Fleet` | AMRs, AGVs or forklifts on a waypoint graph |
| `palletizer` / `depalletizer` | `Palletizer` / `Depalletizer` | Build pallets from cases, or break them into cases |
| `dock` | `TruckDock` | Inbound or outbound truck door |
| `source` / `sink` | `Source` / `Sink` | Where loads enter and leave |
| (code only) | `Buffer` | A waiting area with no travel time |
| `lift` | `VerticalLift` | A vertical conveyor lift between conveyor levels (in the scenario format since 1.4) |
| `stacker` | `StackerCrane` | Unit-load stacker crane, one per aisle, from `openflow3d/equipment-extra` (experimental; [equipment-extra.md](equipment-extra.md)) |
| `cubegrid` | `CubeGrid` | Cube-grid storage: stacked bins, robots on top, ports at the edge, from `openflow3d/equipment-extra` (experimental) |
| `tugger` | `TuggerTrain` | Tugger (milk-run) trains on a fixed route, on a timetable or when full, from `openflow3d/equipment-extra` (experimental) |

Constructors check their numbers: a speed, time, capacity or position that is
negative, zero where that makes no sense, or not finite throws an error naming
the node and the option (`"st": processTime must be a finite number, 0 or more (got -1)`).
They check the rest of their options the same way:

- **Counts are whole numbers.** Capacities, carriers, ports, crew sizes, cases per layer, `limit` and the like throw on 2.5 rather than rounding it.
- **Choices are spelt right.** `policy`, `style`, `kind`, `traffic`, `operator`, `route` and `mode` throw on a value they don't know (`"x": policy must be one of "wait", "recirculate" (got "recirc")`).
- **Every piece of equipment has an `id`.** A missing, empty or non-string `id` throws (`Sink: id must be a non-empty string (got nothing)`), for fleet pickups and drop-offs too, rather than leaving the equipment out of `sim.nodes` with no word.
- **Required parts are there.** A station's `position` and `processTime`, a source's and a buffer's `output`, a drop-off's `output`, a chute's `node`, a lift's `levels` and a crew's `home` throw when left out, at build time rather than at the first load.
- **Distributions are valid.** A dock's `interval`, an order stream's `lines`, random failures' `mtbf` and `mttr`, and every distribution in a scenario go through `checkDist(d, { nonNegative: true })`: they are times or counts, so a distribution that can draw below 0 (`{ uniform: [-10, -5] }`, a `triangular` or `choice` below 0) throws too. `sample()` itself throws on an invalid distribution (`{ exp: -1 }`, `{ lognormal: [0, 1] }`) instead of returning NaN; for general use it lets `uniform`, `triangular` and `choice` describe negative quantities, while a plain number, `const` and `exp` are never negative. `rng.chance(NaN)` throws.
- **Your functions' answers are checked.** A `processTime`, `pickTime`, crew `work` or source `interval` function that returns NaN or a negative number throws, naming the equipment and the load. A source `interval` function that returns 0 a thousand times in a row throws too (it would run the source every microsecond); a few zeros in a row, for loads that arrive together, are fine. A source keeps at least 1 µs between arrivals: a gap shorter than that (0 included) is kept as 1 µs, and a constant `interval` below 1 µs throws. A vertical lift's `output` function that returns something other than a node (or nothing) throws when the lift is built.
- **Callbacks are functions.** `onDone` (station), `onStored` and `onRetrieved` (storage aisle), `picks` and `orderDone` (workstation), `make`, `output` and `route` throw when built if given as anything but a function, rather than failing at the first load.
- **Flags are true or false.** A crew's `returnHome`, a workstation's `holdSource` (or a function) and `passThrough` and a sorter chute's `reject` throw on a string such as `"no"`, which would otherwise count as true. In a scenario file, `validateScenario` reports it first, with the path.
- **Nested options have the right shape.** A dock's `trailer`, an aisle's `shuttle` and `lift`, a crew's `walkGraph` (`waypoints` an object of points, `lanes` a list of `[from, to]`) and each fleet lane (`[from, to]` or `[from, to, "one-way"]`) throw when they are not, naming the field.
- **Sizes are bounded.** A storage aisle takes at most 200 `levels` and 5,000 `bays`, and at most 100,000 for `bufferCapacity`, `queueCapacity` and `liftLoads` (the scenario limits), and its front may not be longer than 100 km; a typo is an error, not an out-of-memory crash. A station's `capacity` must be a whole number: each place is drawn, so unlike a source's or a buffer's it can't be `Infinity`.
- **Option names are spelt right.** An option a piece of equipment doesn't know (also inside `shuttle`, `lift`, `carriage`, `carry`, a crew's `walkGraph`, a palletizer's `pallet` and a depalletizer's `case`, and on fleet pickups and drop-offs, sorter inducts and chutes) raises a warning, with a suggestion when one is close (`Source "s": unknown option "limt" is ignored (did you mean "limit"?)`).
- **Sizes are positive.** A palletizer's `pallet` and a depalletizer's `case` sizes (`length`, `width`, `height`) throw when built if not finite and above 0.
- **Order sizes are bounded in a scenario file.** No number in an order stream's `lines` (a `choice`'s weights aside) may be above 10 000 (`SCENARIO_LIMITS.maxOrderLines`), and `skus.count` is at most 10 000 000 (`SCENARIO_LIMITS.maxSkus`): the run makes one object per line and keeps a table of every SKU, so an extra zero is an error, not a run out of memory.
- **Orders are checked.** `PickRelease.add(order)` throws unless the order has a finite `createdAt` and a non-empty list of `lines`, each `{ order, sku }` with `sku` a string and `order` the order itself (as `OrderStream` makes them), naming the field (`add: lines[0].order must be the order itself`).
- **Ids are unique.** Every node, source and piece of equipment in one simulation needs its own id; a second one throws `Duplicate node id`.
- **Option names are spelt right.** `Simulation`, `Timeline` (and its `checkpoints`), `Track`, `Monitor`, `OrderStream` and `PickRelease` raise a warning for an option key they don't know, with the likely one (`Timeline: unknown option "sed" is ignored (did you mean "seed"?)`). A warning, not an error, so options from a newer version still build. `ShiftingBottleneck` is an analysis, not part of a model, so its unknown options are errors (`unknown option "intervall" (did you mean "interval"?)`), as for `replicateScenario`.

Things that are probably mistakes but needn't stop a run raise a **warning** instead: `sim.warn(message)` keeps each distinct message once in `sim.warnings` and announces it to `sim.on('warning', ...)` listeners (or `console.warn` when there are none). Warnings so far: a load whose `dest` names no node; a load whose `dest` is a node no exit of its track leads to, or whose every way there is down (it takes the first exit that is up, once per track and destination); an inbound dock with no output; a failure scheduled in the past; a storage `fill` asking for more than fits; a load too big for a storage aisle's slots; a vertical lift with no outlet; for fleets: a lockup (and a corridor with no passing place), every waypoint taken by a vehicle, a pickup no vehicle can reach or deliver from, and a vehicle waiting for a failed one on its only way; a misspelt option key; a `KpiRecorder` KPI that returned NaN; and a decision replay that ended with recorded decisions unused (see [agents](agents.md)). A listener that throws doesn't stop the run or the other listeners: its first error goes to `console.error`. Other events: `availability` (see failures), `processed` (a station finished a load), `activity` (a person, a vehicle or a station started a piece of work; [the record of every task](operations.md#what-everyone-did) is made of these), `ordered` (an `OrderStream` created an order) and `end` (a `sim.run()` call returned). `sim.on` throws for an event name it doesn't know (`"warnings"`) or a listener that isn't a function.

Some equipment exposes **sub-nodes** that conveyors lead into:
- sorter inducts;
- workstation ports `<id>.source` and `<id>.order`;
- fleet pickups.

Give their ids wherever a node id is expected.

## Conveyors

```json
{ "type": "track", "id": "spiral", "style": "belt",
  "path": { "start": [0, 0.8, 0], "segments": [{ "arc": [1.5, 1080, 6] }, { "climb": [4, -0.5] }] },
  "exits": ["next"] }
```

- `style`: `roller` (the default) or `belt`.
- `spacing`: the clear gap between queued loads, in metres (0 to 100). Default 0.05; 0 packs loads nose to tail.
- `curveSpacing`: `true` (the default, from `SimulationOptions.curveSpacing`) keeps `spacing` as a real gap in 3D where loads queue on a bend: on an arc, at a sharp corner between two straight segments (as a DXF import or a `to` path makes), and with `spacing` 0. A load stops the extra distance its corners need to clear the load ahead, and any load further ahead its corners could reach round the bend, and it leaves room for the load ahead to swing round the bend as it moves on. `false` spaces loads by distance along the path only, so on a bend neighbouring boxes overlap by a few centimetres (more at a sharp corner).
- `supports`: `legs` (the default), `hangers` (up to the view's `ceiling`, 6 m by default; a belt at or above the ceiling gets none there, with a console warning) or `none`. Legs that would hit a lower belt, a table, an operator or a vehicle lane are moved along the belt, or left out.
- **Capacity:** a full belt carries 3600 × `speed` / (load length + `spacing`) loads an hour, less what rounding to the time step takes: with 0.6 m totes, `spacing` 0.1 and the default `dt` of 0.02 s, about 1% at 0.5 m/s, 3% at 1 m/s and 8% at 2 m/s (a smaller `dt` loses less). At 0.5 m/s the ideal is 2,571 an hour. Belts joined end to end in a straight line carry the same. Junctions and turns carry less. In right-angle tests at 1 m/s with 10 m belts, a divert passed about 95% of the belt's rate with every load going straight on and 81% with every other load turning off, a merge 94% with one busy approach and 83% with two taking turns, and a 90° corner between two belts 71%. That is the most a right-angle corner can pass: loads turn on the spot there, so two of them need their length plus their width from centre to centre (1 m for a 0.6 × 0.4 m tote), and a corner passes at most 3600 × `speed` / (length + width) an hour, whatever the `spacing`, as long as that is smaller than the width. An arc passes more: with those totes 80% at a radius of 0.5 m, 84% at 1 m, 90% at 2 m and 93% at 3 m, within 2% of what keeping the gap on the bend allows. A short belt after a merge or divert lowers this: with 3 m, the divert passes 80% and the merge 78%.
- **Junctions:** a track takes a load from a source, or from a track whose only exit it is, once the load ahead is its length plus `spacing` on. Where tracks merge or divide, or equipment (a station, an aisle, a dock) leads in, it takes a load only when the whole load fits, plus what it needs to clear the junction. Where only belts and sources lead in, that room may also be room that will open up: the load goes in if it would still come to rest clear of the junction with everything ahead of it queued to the end of the belt. So a queue never leaves a load standing across a merge or divert, and a moving belt isn't held back. Tracks in a loop keep the stricter rule, because a loop filled that tightly locks up sooner. A load from outside joins a loop of tracks only while the loop keeps enough free length for its loads to go round; a full one can stand still for good, because the loads at its exits may all be for another exit. So an infeed waits when the loop is nearly full (the first load always gets in). This holds where a track leads into the loop; equipment that puts its loads straight onto a loop isn't held back, so lead it in over a track. Loads near a junction move only where they are clear in 3D, and approaches to a merge take turns through the crossing. The crossing is worked out for each pair of load sizes, so a small load waits clear of a big one on the other approach; and the load behind one that turns onto its exit keeps clear of where that load will stand once turned (a load wider than it is long sticks out further back after a right-angle turn). An approach that turns more than 90° onto the exit leans over the exit beyond its start; its loads then also keep out of the way of loads still to come along the exit behind them, and a load waits to leave a merge while one on another approach stands in its way further along. Where the exit turns soon after the merge, or an approach ends in a bend, the back of a long load swings sideways as it goes round; loads on the approaches also keep out of that swing. The same holds at a divert whose exits bend at once: a load turning onto one exit swings its back corner over the end of the feeder, so the next load, bound for another exit, waits out of that swing, and loads just after the divert wait for one further along another exit to swing clear. A seeded fuzz of 15 such diverts (`test/core-round7.test.ts`: two or three arcs 30° to 70° apart, belts at different speeds, mixed and wide loads) runs with no overlaps and no lockups. A track that turns back more than 150° onto its exit runs back over it: connecting it raises a warning that says how to fix the layout (end the feeder with an arc so it meets the exit at 150° or less, or join it further along from the side), and until then its loads can touch loads on the exit or hold up the other approaches for long. The merge keeps loads apart over the last 3 m of each approach, or further back where the biggest loads seen so far on the approaches could touch (two narrow-angle feeders carrying loads wider than the belt take turns from where those loads first meet). Two approaches whose belts overlap before the last 3 m (feeders within about 10° of each other) raise a warning, as their loads will touch: spread them apart, or join one into the other first. With three or more approaches, a load held back by one approach also waits clear of the others, so the approaches can't each hold the merge against the next for ever. Four layouts are outside what the merge can keep apart, and each raises a warning when it is built or when the first load big enough arrives: a turn over 150°; an approach whose start lies beside its exit, so loads moving along the exit pass within reach of loads at that start; an approach that passes so close to its exit away from the junction that its loads reach over the exit; and a track that ends where another starts without leading into it (an infeed joining a main line just where a spur leaves it), whose waiting loads sit on the other's first metre. Connect such an infeed to the spur too, and it is part of that junction: where two approaches share two exits, their merge zones overlap at the fork and count as one, so the first load into either keeps both until it is through. There a load passing the corner of one approach can still graze a load waiting near the end of the other by up to about 1 cm for a few hundredths of a second, because the edge of the merge zone is found in 5 cm steps: a fuzz of 50 such rings over 600 s each (`test/helpers/junction-ring.ts`) showed it twice. `loadOverlaps` reports it; flow isn't affected and no warning is raised. A load on an approach also keeps clear of where a load that just turned onto the other exit is about to swing. Junctions turning up to 150° are collision-free with any load sizes unless one of these warnings is raised. A seeded fuzz of 60 random merges (`test/merge-fuzz.test.ts`: up to 150°, two or three approaches, mixed belt speeds, sizes and policies) runs with no overlaps and no lockups apart from the layouts that warn. A wider one (`test/merge-fuzz-wide.test.ts`) runs 2 to 5 approaches turning 5° to 175°, straight or ending in an arc, exits that are straight or turn, belt speeds of 0.3 to 2 m/s, loads up to 1.2 × 0.8 m (wider than the belt), all three policies, and in half the layouts a divert at the end of the exit (a spur turning 15° to 90° off, at its own speed): every layout either warns or runs with no overlaps and no lockups. A second search (`test/merge-ring.test.ts`) looked for a two-approach ring (two loads on one approach, one on the other, each waiting for the next) and found none: entries against a bigger load lie earlier on both approaches, so the two conditions it needs pull opposite ways. That search runs two approaches of mixed lengths, speeds and very mixed sizes (up to 0.9 × 0.7 m) under every policy.
- **Merge policy:** `mergePolicy` on the track the others lead into says who goes first when loads wait on two approaches at once. `"first-come"` (the default up to 1.0.0-rc.8) keeps the merge for the approach whose load got there first; on a saturated merge its loads keep coming, so another approach can wait a long time (at 0°/90° with mixed sizes and a load offered every 0.5 s on each, 345 loads against 0 in 5 minutes). `"alternate"` (the default) makes the approaches take turns, in proportion to each feeder's `mergeWeight` (default 1; weight 2 gets two turns for every one), which gives 140 against 138 in the same case (`test/merge-policy.test.ts` pins both figures). Taking turns costs a saturated merge some capacity, because its loads can't follow each other closely (see Capacity above). `"priority"` lets the feeder with the higher `mergePriority` (default 0) go first whenever its loads wait or are coming up to the end; the others get the gaps. Under every policy a load already in another approach's way finishes crossing first, so the policies never lock a merge up. Where two approaches share two exits with different policies, each load follows the policy of the exit it takes. A `Source` that outputs onto a track that other tracks also lead into waits while a load coming off one of them, or one that just turned off at a divert there, would touch its load.
- **Merge clearance:** `mergeClearance` (m, 0 to 1, default 0) on the track the others lead into keeps that much extra clear gap around loads in its merge zone: a load waiting on one approach stops that much further short of a load on another approach, or of one that has just landed on the merge. Use it where loads are drawn turning as they come in, whose corners swing beyond their box: a 0.6 × 0.4 m tote turning on the spot reaches 0.06 m past its length. In the scenario format too. What changes: timing (the gaps a merge accepts).
- **Swept merge clearance:** `mergeSweep: true` on the track the others lead into keeps each load in its merge zone clear as a square as wide as its diagonal D = √(length² + width²), all it sweeps turning on the spot, instead of its box: a side load then enters the merge (D − length) / 2 earlier (0.06 m for a 0.6 × 0.4 m tote); `mergeClearance` adds to that on every side. A side load meeting a load that has just landed on the exit enters the merge zone (D + W) / 2 before the junction, where W is the landed load's width (`test/motion-timing.test.ts` checks this to the 5 cm the zone is found in). Default `false`. What changes: timing.
- **Arrivals that find no room:** a source keeps one arrival waiting while its output has no room, and drops the arrivals that come meanwhile (counted in `<source>.blocked`; the check "arrivals turned away" warns). A track takes the next load from a source once the one ahead is its length plus `spacing` on: 0.81 s for a 0.6 m tote at the default 0.8 m/s and 0.05 m. Random arrivals bunch, so at 360 an hour (one every 10 s on average) about three arrivals in a thousand come as the third within that time and are dropped, on a line with plenty of room. To keep them, put a station with a `capacity` (the places to wait) and `processTime: 0` between the source and the belt as a queue; the "station places" check leaves such a station out. A faster first belt or a smaller `spacing` there makes fewer drops but doesn't stop them at higher rates: over five one-hour runs of 0.6 m totes onto a 10 m belt, 900 arrivals an hour dropped 84 with nothing in front, 30 with the belt at 1.6 m/s instead of 0.8, and none with a queue of 10 places; 1800 an hour dropped 665, 193 and none. Many dropped arrivals mean the line after the source is full.
- **A track with no exits** keeps every load that reaches its end: it fills, then holds up whatever feeds it. `staticChecks` warns about a track with no `exits` that something leads into (`settings`). An aisle's outfeed doesn't count as leading in unless an order stream releases from that aisle (`release.from`), as that is the only way loads leave an aisle in a scenario. Give it exits, a sink if loads should leave the model.

**Motion timing** (opt-in: each is off by default, and off changes nothing: every example scenario gives the same KPIs, events and run fingerprint, and proofs made by 1.2 still verify). Each changes timing, so a scenario that sets one has a different digest and its results differ:

- **Right-angle transfer:** `transferTime` (s, 0 to 600 in the scenario format) makes the end of a track a transfer with a stopper: each load stops there and, once its exit can take it, is lifted and turned for that long before it leaves at 90° onto its exit. `transferAccel` (m/s², above 0, up to 50) adds braking into the stopper and speeding up out of it, as the time they lose against running through: v / (2a) braking from the track's speed v, and w / (2a) speeding up to the exit's speed w. The next load waits behind. On a saturated belt into a free exit, a cycle is (length + `spacing`) / v + v / (2a) + `transferTime` + w / (2a), so it passes 3600 / cycle loads an hour (0.6 m totes, 0.05 m gap, 0.5 m/s into 2 m/s, 2 s and 1 m/s²: 4.55 s, 791 an hour), within one time step a cycle.
- **Timed hand-over:** `handoverTime` (s, 0 to 600, or `"length"`) on a track: a load takes that long to roll off its end onto the next node (a track, a station, any equipment), starting once that node can take it. The load holds the track's end meanwhile, so the next load waits behind it, and it moves on only if the next node can still take it when it is over (a station starts work then). `"length"` is the time its length takes at the slower of the two belts' speeds (the track's own speed into equipment). A saturated belt into a faster one passes 3600 / ((length + `spacing`) / v + h) an hour; into a station with process time p, 3600 / (p + h). It adds to a transfer's time on the same track.
- An `arc` takes an optional third number, a rise: a spiral is one arc of several turns.
- `climb` makes inclines and declines.

## Loop sorter

```json
{ "type": "sorter", "id": "sorter", "style": "tilt-tray", "speed": 2, "pitch": 1.2, "maxLaps": 3,
  "path": { "start": [25, 0.8, -4], "segments": [{ "straight": 35 }, { "arc": [5, 180] }, { "straight": 35 }, { "arc": [5, 180] }] },
  "inducts": [{ "id": "induct", "at": 1, "capacity": 2 }],
  "chutes": [{ "at": 46, "to": "chute-1" }, { "at": 86, "to": "chute-reject", "reject": true }] }
```

How it works:
- The path must be a closed loop: one whose end is more than 5 cm from its start throws when the sorter is built. `maxLaps` is a whole number (or Infinity).
- Carriers are evenly spaced round the loop.
- A load waits at its induct until an empty carrier passes. By default it waits on the loop; give the induct `place: [dx, dz]` (an offset from the induct point, e.g. the end of the feed conveyor beside the loop) so loaded carriers don't pass through it.
- At induction it is given the chute fewest hops from its destination.
- If that chute is full as the load passes, it goes round again (`<id>.recirculated` counts each time).
- A lap ends where the load was inducted. After `maxLaps` laps, or if no chute reaches its destination, it goes to the reject chute. So a load whose chute stays full goes round again `maxLaps` times. If the reject chute lies between that chute and the induct, the load passes its chute `maxLaps` + 1 times; the last pass is not counted in `recirculated`, because the load leaves at the reject chute on the same lap.
- **Without a reject chute**, a load that no open chute can take is not put on the loop, where it would ride for ever and fill the sorter. It waits at its induct, holding up the loads behind it there, until a chute can take it (for example, once a failed chute is repaired). Each such load is counted once in `<id>.noChute`. A load already on the loop whose chute fails goes round until the chute is repaired. Give the sorter a reject chute to clear such loads instead.

Failures:
- `"<sorter>/chute/<i>"` fails one chute.
- The sorter's own id stops the loop.

Utilisation is the share of carriers that are loaded.

## Workstation

```json
{ "type": "workstation", "id": "ws1", "position": [10, 0.9, 4], "orderPorts": 2, "pickTime": { "triangular": [3, 4, 7] },
  "sourceOutput": "tote-return", "orderOutput": "orders-out", "operator": "human" }
```

- **Ports:** source loads (product totes) arrive at `ws1.source`, order loads at `ws1.order`.
- **Picking:** the operator picks from the source into each order that needs it. Each order's `data.need` is a map of SKU to units; the source's SKU is `data.sku`.
- **Leaving:**
  - A source leaves when no order at the station needs it.
  - An order leaves when its `need` lists no SKU with more than 0 units (so `{ "A": 0 }` is already complete). An order that arrives complete leaves at once, also while a source is held.
- **Without data:** each pair gets one pick.
- **In code:** the matching rules can be replaced with the `picks` and `orderDone` options.
- **Robot arm:** `operator: "robot"` draws a robot arm, and the arm swings while picking.
- **Changing a source's rate during a run:** `source.setRate(2)` makes arrivals twice as often from the next gap drawn (an arrival already scheduled keeps its time; `rateFactor` reads it back, 1 being the source's own rate). `source.override({ interval, make })` draws the gaps or describes the loads another way from now on, and `source.override(null)` goes back to the source's own; `setRate` still divides the gaps. `openflow3d/cosim` (`rateFactor`) and `openflow3d/sd` drive sources through these.
- **Holding a source:** with `holdSource: true`, a source that no order at the station needs stays put while an order that needs its SKU is on its way (any load whose `dest` is the station, or `<id>.order`, and whose `need` lists the SKU). It is held for at most `maxHold` seconds (default 120). In code, `holdSource` can also be a function. With several source ports, a held source doesn't hold up the others: the operator picks from any source an order at the station needs, oldest first.
- **Checked quantities:** with the built-in `picks` or `orderDone`, an order whose `data.need` is not an object, or lists a quantity that is not a finite number (NaN, `"3"`), throws when it reaches the order port, naming the station, the load and the SKU.
- **Failures:** the station's id is a failure target. While it is down, no new pick starts and the ports take nothing; a pick under way finishes. Picking resumes on repair.
- **Totes from an order release:** a `release.to` may list workstations as well as stations. A tote for a workstation goes to `<id>.source` and keeps that `dest` until the workstation is finished with it (nothing more is picked from it); that counts as its line picked, and then its `dest` is set as for a station (cleared, or its aisle with `returnTo: "origin"`) before it leaves by `sourceOutput`. In code, `PickReleaseOptions.stations` takes a `Workstation` too (the type `ReleaseTarget`).

### Workstations on a through lane

```json
{ "type": "workstation", "id": "ws1", "position": [7, 0.8, 0], "pickTime": 8, "orderOutput": "mid", "passThrough": true }
```

Stations stand along a line that goes on only through each station's own lanes: a tote for the second station goes through the first, and the picker there leaves it alone. With `passThrough: true` (default `false`), a load that enters a port is worked on only when its `dest` is the workstation (`ws1`), that port (`ws1.order` or `ws1.source`), or not set. Any other load **passes**:

- It leaves by that port's own output (`orderOutput` or `sourceOutput`) as soon as the output can take it: no pick, no visit, no `processed` event, no busy time. Its `data.need` is not checked and `holdSource` does not see it.
- It takes a place at the port while it is there, since the lane is real: with the port full, the next load waits on the track in front, as every load does. It does not go round or jump the queue. With more than one place (`orderPorts` above 1), a load that passes may leave before one waiting for its pick.
- A workstation that is down lets nothing pass. Routing costs are as before.
- At a port with no output, a load that passes is removed, with a warning (`"ws1.order": a passing load has no output and is removed`). Give each port that a track feeds an output if loads bound elsewhere can reach it.
- Counted in `<id>.passed`, `<id>.passed.order` and `<id>.passed.source`, and in the load's history as `passed`. Passing loads are not in `<id>.orders`, `.sources`, `.picks` or `.lines`.

A tote bound for `ws1` that `ws1` finished goes on by `mid` with its `dest` still `ws1.order`, so it passes `ws2`. Stock totes for a workstation from an order release keep `dest` at `<id>.source` until it is finished with them (above), so the stations in a row pick only from their own. With `returnTo: "any"` a finished tote has no `dest` and the next workstation works on it: use `"origin"` when workstations stand in a row on the stock lane. Example: [docs/cookbook/pass-through.json](cookbook/pass-through.md).

## Station

```json
{ "type": "station", "id": "buffer", "position": [20, 0, 5], "capacity": 40, "columns": 4, "slotPitch": 1.3, "processTime": 600, "operator": "none" }
```

- `columns` lays the loads out in a grid: that many across, the rest in rows. A load keeps its position until it leaves.
- A station whose `position` is on the floor (y below 0.1) is a marked floor area, like the pallet buffer in this example: no table and no machine housing.
- `operator: "none"` is a machine, drawn closed with no person. `operatorAt: [x, z]` places the operator in the station's frame. Workstations take `operatorAt` too.
- **Utilisation** is the share of time at least one load is at the station and not yet processed. Without a crew that is processing time. **With a `crew`** it also includes the time each load waits for a person to be free and to walk there; that part is in the stat `<id>.operatorWait` (per load). The people's own busy time is `crew.utilisation()` (or `<crew>/person/<i>`).
- With a `crewSkill`, the crew must have someone with that skill, or the station throws when it is built.
- **Entry motion:** `entryTime` (s, 0 or more; up to 600 in the scenario format) and `entrySpeed` (m/s, above 0; up to 10) make each load take `entryTime` + length / `entrySpeed` seconds to move into its place before work starts. It holds its place meanwhile (it counts against `capacity`) but the station isn't busy yet, and a crew is called only once it is in. A station of capacity 1 fed without a gap then finishes 3600 / (process time + entry) loads an hour. Default: none. What changes: timing.
- **Tracks into a station:** while the station can't take it, the next load waits on its track clear of each load at the station (at that load's own size and position) and of where those loads will leave along the station's `output`. With `capacity` above 1, a load counts the places the loads ahead of it on the track will take, so the one behind waits too. Lay the track out to end a load length short of the station (half a load where the station turns the load across the track, as in the goods-to-person and fulfilment-centre examples), and the `output` to start as far past it: then the next load waits right beside the one being processed. A track that ends at the station's position makes each load wait that far back and come up after the station frees, which costs throughput (598 → 545 loads an hour for a 6 s process fed at 1 m/s with 0.6 m loads, pinned in `test/equipment-r7.test.ts`). With `capacity` above 1, end the track clear of the grid of places, not only of the station's position: a track that ends among them makes each load brush a held load for a moment as it arrives.
- **Routing through stations:** a station's `output` counts as its exit for routing by destination, so a load for a node beyond two parallel stations goes to one that is up, and a failed station is routed around. A way through a station counts 1000 extra hops, so a load is sent through one only when no way around leads to its destination. `new Simulation({ routeThroughStations: false })` routes as 1.0-rc.5 and earlier did: routing stops at a station.

## Loads with stops in sequence

```json
{ "type": "source", "id": "orders-in", "output": "in", "rate": 60,
  "load": { "kind": "order", "route": [["ws1.order", "ws2.order"], "ship"] } }
```

An order tote comes in, goes to one of several pick stations, is picked into, and leaves at a way out: one load that visits two places in order. `route` (on a scenario load, or `LoadInit.route` in code) lists 1 to 16 stops instead of `dest`; giving both is an error.

- **A stop** is a node id, or a list of ids from which one is drawn when the load is made, as `dest` does. Each stop is drawn on its own, all when the load is made, from the stream `dest` uses (nothing is chosen at the first stop), and nothing is drawn without `route`.
- **Which nodes:** stations and workstation ports (`<id>.order`, `<id>.source`) anywhere; a sink, or any other node `dest` allows, only as the last stop. Others are refused with the path (`nodes[0].load.route[0]: must be a station or a workstation port: other nodes only as the last stop`).
- **While it travels**, `load.dest` is its current stop, so routing, sorters, lifts and `holdSource` work as with `dest`.
- **When a stop is over:** at a station when processing ends; at a workstation's order port when the order is complete (not after each pick); at its source port when nothing more is picked from it; at a sink when it is consumed. `dest` moves to the next stop before the load is handed on, so the first divert after already sees it. A stop is over only at the node it names: a station the load merely passes does not count. After the last stop `dest` stays where it is.
- If a stop is down, the load waits or is routed as with that `dest`: it does not skip the stop or draw again.
- **Counted**, for a load made by source `orders-in`, with k from 1: counter `orders-in.stop<k>` (loads that finished stop k; for a sink, were consumed), stat `orders-in.leg<k>` (seconds from the end of the stop before, or from creation, to entering stop k) and stat `orders-in.at<k>` (seconds from entering stop k to its end; none for a sink). Both stats are recorded when the stop is over. The history gets `{ at: "ws1.order", event: "stop" }`.
- **In code:** `load.route` (read-only) and `load.stop` (the index of the current stop; `route.length` once the last is over).

Example: [docs/cookbook/order-stops.json](cookbook/order-stops.md). With workstations in a row, combine it with [`passThrough`](#workstations-on-a-through-lane): a tote picked at `ws1` is bound for the way out and passes `ws2`.

## Fleet (AMRs, AGVs, forklifts)

```json
{ "type": "fleet", "id": "amr", "kind": "amr", "vehicles": 4, "speed": 1.5, "handlingTime": 4,
  "waypoints": { "a": [0, 0, 0], "b": [5, 0, 0], "c": [5, 0, 5] },
  "lanes": [["a", "b"], ["b", "c", "one-way"]],
  "homes": ["a"],
  "pickups": [{ "id": "in", "at": "a", "capacity": 4 }],
  "dropoffs": [{ "id": "out", "at": "c", "output": "sink" }] }
```

- **Tasks:** a load waiting at a pickup is assigned to the nearest idle vehicle. The vehicle carries it to the drop-off whose output is fewest hops from the load's destination.
- **Paths:** the shortest path over the lanes.
- **Traffic:** a vehicle reserves the next waypoint before driving to it, so two vehicles never share a waypoint.
  - A vehicle blocked for `patience` seconds looks for a route around.
  - An idle vehicle in the way moves aside.
  - `"traffic": "pibt"` switches to a central planner for dense fleets
    (priority inheritance with backtracking). Each step it picks the next
    waypoint for every stopped vehicle together. A vehicle may push a
    lower-priority vehicle out of its way, and that vehicle may push in turn.
    Priority goes to the vehicle waiting longest, then one carrying a load.
    On an 8 × 6 grid over 20 seeds of an hour it delivered 19% more than the
    default with 8 and with 16 vehicles, 3% more with 24 and 7% less with 32
    (`bench/pibt-grid.ts`). The default plans with PIBT there too, whenever
    vehicles stand in each other's way (`untangleAfter`, below): it delivers
    586, 700, 517 and 360 loads an hour with 8, 16, 24 and 32 vehicles, where
    it delivered 376, 162, 69 and 82 without that, and it never locked up.
    With PIBT the fleet as a whole never went more than 4.4 s without some
    vehicle starting a move (the default: up to 13 s). Single vehicles still
    wait their turn: the longest any one on its way to a pickup or drop-off
    stood still was 24 s (8 vehicles), 58 s (16), 124 s (24) and 194 s (32),
    against 48, 61, 110 and 174 s with the default. Use it for grid-like
    layouts that aren't packed full. On a single two-way corridor and on a one-way loop,
    the default did better (`bench/dispatch.ts`). There, two vehicles that
    meet face to face fall back to the default's step-aside manoeuvre.
  - **Lockups.** With the default, a dense fleet can lock up: vehicles on
    their way to a pickup or drop-off stand still, or step aside and back,
    and none gets closer. The fleet notices when none has got closer (or
    loaded or unloaded) for `deadlockAfter` seconds (default 60, or 6 ×
    `patience`), counts it in `<id>.deadlocks`, raises a warning, and plans
    with PIBT for that long to untangle it (twice as long after each further
    lockup) before reserving again. If it locks up again while untangling,
    the next rescue switches method: reserving, with a vehicle that gives
    way stepping into a refuge that no other vehicle stands on or is heading
    for. If that locks up too, the vehicles go one at a time: the first
    (loaded ones first) drives its shortest path while the others wait,
    except those in its way, which move to the nearest free waypoint off its
    path (any vehicles between slide along with them); then the next. That
    gets through most lockups with a free waypoint to move into, and once it
    has worked, later lockups go straight to it. A lockup it can't undo (no
    free waypoint off any vehicle's path) raises a warning, and the fleet
    tries PIBT again. On a single corridor with dead-end spurs (a drop-off
    and homes off the aisle), PIBT can shuffle vehicles back and forth for
    good; a seeded fuzz of 300 such layouts with fewer vehicles than spurs
    (`bench/lockup-fuzz.ts`, pinned in `test/bench-pins.test.ts`) always
    recovers: deliveries never stop for 15 minutes. Waiting for a failed vehicle is not a
    lockup: a vehicle whose route runs through a failed one, or through a vehicle
    already left out, is left out of the watch until the repair, and the other vehicles are still watched, so a lockup elsewhere
    is still found and untangled. A failed vehicle in no one's way doesn't stop it. A layout that keeps locking up wants `"traffic": "pibt"`, fewer
    vehicles or more lanes. Under PIBT a lockup is untangled one vehicle at a
    time straight away, and then PIBT carries on.
  - **Docks in a dead end.** When PIBT plans (always, or while the default
    untangles), a vehicle at a pickup or drop-off in a dead end moves first:
    whoever wants in stands on its only way out.
- **Where loads wait and go down:** by default, loads wait on the pickup waypoint, queued along −x, and are set down on the drop-off waypoint.
  - `place: [dx, dz]` on a pickup or drop-off moves that spot off the waypoint, e.g. beside the lane. A vehicle loading or unloading there turns to face it.
  - `queueHeading` (degrees, 0 = +x, 90 = +z) on a pickup is the direction further waiting loads queue in, away from the place. Loads lie along it.
- **Carrying:** `carry: { "ahead": 1.85, "height": 0.15 }` sets where a carried load sits relative to the vehicle. The default is 1.1 m ahead and 0.15 m up for a forklift, and on the deck (0.38 m up) otherwise. For a forklift, set `place` `carry.ahead` metres from the waypoint, so the load sits on the forks when it is picked up.
- **Simplifications:** speed is constant, and turns take no time.
- **Homes:** each vehicle starts on its own waypoint: the `homes` in order (a repeated home is used once), then the other waypoints in order.
- **Unreachable pickups and drop-offs:** a pickup that no free vehicle can reach over the lanes, or from which no lane leads to any drop-off, is skipped, so it doesn't hold up the others: no vehicle is sent to collect a load it could never deliver. A load at a pickup that no vehicle at all can reach, or with no lane on to a drop-off, is counted once in `<id>.unreachable`, with a warning. If only the free vehicles can't reach it, it waits for a busy one, and isn't counted. A load goes to the drop-off nearest its destination among those the vehicle can reach, also while the way on from there is down: it waits there for the repair. If no drop-off leads to its destination, it goes to the first, with a warning; a `dropoff` policy that names one it can't reach is counted and warned about, and the load goes to the nearest one it can.
- **Layout checks:** two waypoints in the same place throw (in a scenario file, `validateScenario` names the waypoint), and so does a lane from a waypoint to itself. `layoutProblems(sim)` reports two pickups whose waiting loads stand in one place (the same waypoint, `place` less than 0.5 m apart). As many vehicles as waypoints raises a warning when the fleet is built: no vehicle could ever move. A lockup on lanes that form a plain corridor (no waypoint with more than two neighbours, no loop) also warns that there is no passing place: vehicles meeting face to face there can never get by, whatever the traffic rule, so add a lay-by or a loop.
- **Busy grids (`untangleAfter`):** with `"reserve"` traffic, vehicles meeting face to face wait `patience` seconds, then detour or step aside, and on a busy grid this keeps them waiting much of the time: on a 4 × 3 grid with two pickups and two drop-offs, 4 vehicles delivered about as much as 2. So where the lanes form a mesh, the fleet plans with PIBT for 4 × `patience` seconds whenever one vehicle has stood behind others for `untangleAfter` seconds (default: `patience`), counted in `<id>.untangles`; on that grid 4 vehicles then deliver 324 loads an hour where they delivered 203, and 8 deliver 309 where they delivered 113.
  - A mesh has at least one independent loop for every four waypoints: lanes less waypoints plus one, for lanes that all connect. In 174 runs on 58 random meshes, deliveries rose 6% in all with 2 vehicles, 24% with 3 and 61% with more; 9 runs lost more than 3%, the worst 13%.
  - On other lanes it is off by default, because it mostly costs deliveries there: up to 15% on a two-way ring and 6% on a corridor with side bays.
  - In code, `untangleAfter` (seconds) turns it on for any lanes and `Infinity` turns it off.
- **Failures:** `"<fleet>/vehicle/<i>"` stops one vehicle where it is. It keeps its waypoints and any load it carries; a pickup it was on its way to (or loading at) goes back to the pool, and another vehicle takes it.
  - A vehicle whose route runs through a failed vehicle takes a way around it if there is one (`<id>.detours`), with either traffic rule and during a lockup rescue. Under PIBT the planner also steers vehicles round failed ones where it can. If there is no way round, the vehicle waits for the repair: counted once per wait in `<id>.blockedByFailure`, with a warning naming both vehicles and the waypoint. When another vehicle fails or is repaired, a waiting vehicle looks again for a way round. A failed vehicle standing on the waypoint a vehicle is heading for is waited for like any busy waypoint, without a warning.
- **Utilisation:** per vehicle under `"<fleet>/vehicle/<i>"`; the fleet's id gives the average.

## Palletizer and depalletizer

```json
{ "type": "palletizer", "id": "pal-1", "position": [30, 0, 11], "perLayer": 4, "layers": 3, "cycleTime": 4,
  "output": "pick-1", "pallet": { "dest": "out-1" } }
{ "type": "depalletizer", "id": "depal", "position": [2.5, 0, -4], "cycleTime": 5, "cases": 12,
  "case": { "kind": "case", "dest": ["pal-1", "pal-2", "pal-3"] }, "output": "in-belt" }
```

- **Palletizer:** builds a pallet from `perLayer × layers` cases, then sends it on as one load. The pallet's `data.cases` lists the case ids.
- **Depalletizer:** sends a pallet's cases on one by one. Then the empty pallet leaves through `palletOutput`, or is removed. How many cases: the pallet's `data.cases` (a list, one entry per case, as the palletizer writes it, or a whole number), else `cases` (default 12). A pallet whose `data.cases` is an empty list sends no cases; any other kind of `data.cases` throws when the pallet arrives. Without an `output`, cases are removed as they come off. In code, `make` is called once per case: a case made while the output is full waits until it has room.
- **Counts:** `perLayer`, `layers` and `cases` are whole numbers, 1 or more. The `pallet` and `case` sizes are checked when built.
- **Layers:** the palletizer lays each layer out to suit the case size. If `perLayer` cases don't fit on one layer, the stack gets more layers.
- **Cases bigger than the pallet:** a case whose footprint doesn't fit the pallet's (either way round) is stacked anyway, overhanging, with a warning (`overhang: 'warn'`, the default). With `overhang: 'refuse'` the palletizer doesn't take it: the case waits where it is, counted once per size in `<id>.oversize`, with a warning, as a storage aisle does with a load too big for its slots. The pallet being built isn't closed early.
- **Random destinations:** a `dest` given as a list draws one entry at random for each load.

## Truck dock

```json
{ "type": "dock", "id": "in-dock", "position": [0, 0, -4], "mode": "inbound", "interval": 1800, "capacity": 20, "handlingTime": 45, "output": "depal" }
{ "type": "dock", "id": "out-1", "position": [30, 0, 20], "yaw": -90, "mode": "outbound", "interval": 2700, "capacity": 26, "maxDwell": 2400 }
```

For trucks with booked times, a yard shared by several doors, or a truck that is
unloaded and loaded again, see [operations](operations.md).

- **Arrivals:** trucks arrive every `interval` seconds (a number or a distribution, checked when the dock is built). Each interval counts as at least 1 s, so `interval: 0.5` brings one truck a second. If the door is busy, they wait in the yard. Draws come from the stream `demand:<id>`, or from `sim.rng` with `streams: 'shared'`, like sources.
- **Inbound:** a truck is unloaded one load every `handlingTime` seconds onto `output`. Without an output the unloaded loads are removed (still counted in `<id>.loads`) and the dock raises a warning.
- **Outbound:** a truck takes loads until it is full, or until `maxDwell` seconds have passed (it then leaves as soon as the last load is in place). It is full at `capacity` loads, or sooner when the trailer is full. Loads go in rows across the trailer and up, from the front. A load joins the last row if it is the same size and the row has room; otherwise it starts a new row behind it, if the trailer is deep enough. So with loads of one size a truck takes `dock.fits(size)` of them. With mixed sizes, a truck is also full as soon as it turns a load away for lack of room: that load is next, and nothing gets in ahead of it.
- **A truck that never fills:** with no `maxDwell`, a truck that has taken no load for an hour and isn't full raises a warning (once per dock), since it would wait at the door for ever.
- **Packing:** loads are packed inside the trailer (`trailer`, default 13.6 × 2.45 × 2.6 m) by their own size: across, then up in layers, then deeper. A truck never takes more than fits. A load bigger than the trailer fits 0 times (`dock.fits(size)`): an outbound truck won't take it (it waits where it is, with a warning), and an inbound `load` that big throws when the dock is built.
- **Positioning:** trucks back up to the door along the dock's −x direction, so use `yaw` to point them out of the building.
- **Moving loads:** while a truck is docked, the door's shutter is open and a ramp leads from the trailer floor (1.2 m) down to the hall floor.
  - An outbound load moves from where it was handed over (the end of a belt, a forklift's forks), over the sill, to its place. The truck leaves only once every load is in place.
  - The next inbound load moves out over the ramp during the time before it is handed on. It ends at `unloadTo` (an [x, z] offset in the dock's frame, +x into the hall; default the foot of the ramp). Set `unloadTo` to where the output holds it, so it doesn't jump.
  - `dock.isMoving(load)` is true while a load is on its way in or out, so it may be in the air.
- **Pallets waiting for forklifts:** they stand on the floor. The forks slide into the pallet's openings, so forks and a waiting pallet overlap while a forklift is loading.
- **Checks:** `interval` is a number above 0 or a distribution that averages more than 0 s (`{ const: 0 }` throws, as `0` does); `trailer` is `{ length?, width?, height? }`; `dock.fits(size)` throws unless `length`, `width` and `height` are all numbers above 0.
- **Statistics:** `<id>.trucks`, `<id>.loads`, `<id>.fill` and `<id>.dwell`. `fill` is the share of the truck's room used: of `capacity`, or of the loads that fit if fewer. With mixed sizes, it is of `capacity`, or of the trailer's length the rows take up if that is more.

## Storage aisle

```json
{ "type": "aisle", "id": "aisle1", "position": [0, 0, 0], "levels": 8, "bays": 20, "depth": 2, "lifts": 2,
  "bufferCapacity": 2, "queueCapacity": 3, "slotDepth": 0.65, "frontLength": 3, "output": "to-picking" }
```

- **Storing:** infeed → lift → the level's in-rack buffer → shuttle → slot. **Retrieving** (`aisle.retrieve(load)` or `retrieveWhere`): slot → shuttle → out-buffer → lift → outfeed → `output`.
- **Sizes:** `levels`, `bays` (per side), `depth` (1 or 2 loads per bay per side; up to 8 in Node, see "Racks more than one load deep"), `bayPitch`, `slotDepth`, `firstLevel`, `levelHeight`, `transferHeight`, `frontLength` (lift to first bay). `frontLength` is at least as long as the lifts and in-rack buffers plus 0.5 m; a shorter one, 0 included, is raised to that without a warning.
- **Loads that don't fit:** a load fits a slot if its length and width are within `bayPitch` × `slotDepth` (either way round) and its height within `levelHeight` (`aisle.fits(size)`). The aisle won't take one that doesn't: it waits where it is, counted once per size in `<id>.oversize`, with a warning. `fill` throws for one.
- **Checked options:** `yaw` must be finite and `output` a node; `shuttle` and `lift` must be objects, `onStored` and `onRetrieved` functions; `levels`, `bays` and the capacities are bounded (see the checks at the top). `aisle.fits(size)` throws for a size that isn't one. In `shuttle` and `lift`, an option given as `undefined` keeps its default.
- **Feed side and place** (in the scenario format since 1.4): `inSide` (1 or −1, default −1) is the side of the aisle, on its local z, that the in-feed, in-buffers and in-lift are on; the out ones are on the other side. `feedX` (metres along the front from the aisle's start) is where the lift(s) stand. The feeds' places queue towards the start behind the carriages, so loads never wait in a lift's place: the first is 0.7 × ceil((carriage half-length + 0.27) / 0.7) m before `feedX`, where the carriage half-length is 0.4 m for one load and 0.325 × (`liftLoads` − 1) + 0.35 m for more, so 0.7 m with `liftLoads` 1, 1.4 m with 2 or 3, 2.1 m with 4 or 5 and 2.8 m with 6. A load moves onto a lift as it takes it: sideways onto one lift, along onto two (they stand in the feeds' line). The level buffers start behind the lift, as far from it as without `feedX`. Left out, the feeds' first place is at −0.8 and the lift 0.8 m further in (`liftLoads` 1). Since 1.7.1, for one lift and two; in 1.7.0 and earlier the first place was the lift's own, and from about `feedX` 0.5 the lifts stood in the buffers. `frontCrosswise` (default false): a load that fits a bay only crosswise stands crosswise in the feeds and on the lifts too, so nothing in the aisle turns it. Left out, the aisle is built exactly as before.
- **Buffers in the rack line** (`bufferBeside`, since 1.6): metres from the aisle's centre to each level's in- and out-buffer conveyors. Given, they stand in the rack line, as on racks whose shuttles hand loads to buffers beside them: the in-buffer's front place is opposite where the shuttle stops (`handoverX`), and the shuttle sets a retrieved load down on the out-buffer opposite its stop too, so it hands loads over straight across. The buffers carry loads along the rack line at conveyor speed (0.5 m/s) between there and the lifts, where loads cross to and from the lifts' line, clear of the shuttle's stop: a lift sets loads down at the in-buffer's lift end (one lift at a time, once the last ones have moved off it), and the out-buffer's front place is at its lift end (`bufferX`). A lift takes an out-buffer's load once it has rolled up to its place there (since 1.7.1; before, it took it still rolling from the shuttle's stop, which with a long carriage moved it up to 4 m in the handling time). It must be from aisleWidth / 2 + slotDepth / 2 (a buffer's load clear of the shuttle's lane; 0.825 m by default) to aisleWidth / 2 + depth × slotDepth (the rack's back), and at most 10 m, in a scenario and in code alike; a rack whose slotDepth puts the lane's edge beyond 10 m can't have buffers in the rack line. With `liftRoles: "both"`, a lift reaching the buffer on the other side crosses the front by the lifts, through the other lift's line, as the in-feed does. `aisle.beside` tells whether it is set; `aisle.inBufferPlace(i)` and `aisle.outBufferPlace(i)` give place `i` as `[x, z]` in the aisle's frame. Unset (the default), the buffers are 0.4 m from the centre and the shuttle takes from, and gives to, the place 0.7 m nearer the lift.
- **Feeds in the rack line** (`feedBeside`, unreleased): with `bufferBeside`, `true` puts the in- and out-feeds and the aisle's lifts in the rack line too, as far from the centre as the buffers, as on racks whose lifts stand beside the aisle in line with the level buffers. A load then goes straight along the rack line from the feed and the lift to the buffer, and back, never across the front; only the shuttle's own hand-over at its stop crosses. It needs `bufferBeside`, in a scenario and in code alike (the aisle throws the validator's message), and must be `true` or `false`. `aisle.feedBeside` tells whether it is set. Default `false`: the feeds and lifts 0.4 m from the centre.
- **Telescopic arms** (`shuttle.armSpeed`, since 1.6): m/s the shuttle's arms reach out and back empty, at most 20. Given, a pull waits while the arms reach out to the load and the finger beyond it drops (0.13 s), and after a push the finger lifts and the arms come back empty; the handling time is unchanged, so only the motion within it changes. A shuttle with arms starts its pull once the in-buffer's load has rolled up to its place (since 1.7.0; on racks more than two deep, since 1.7.1). `aisle.armAt(level, t?)` returns `{ reach, fingerNeg, fingerPos }`: the arms' signed reach on the aisle's local z (0 retracted) and whether the finger at the arms' −z and +z end is down (both while a load rides the deck). Null without `armSpeed`.
- **A lift down** (two lifts, `"split"`): the other lift does its work too, once the one that went down has finished its trip and stopped (it then parks at the bottom). Loads it hands to or from the other side cross the front by the lifts, through the stopped lift's line, never along its own side's buffers or feed; and it takes a load off the in-feed, or a level's out-buffer, only when no load ahead of it is still being taken by the other lift. Since 1.7.0; before, loads crossed beside the buffers and through the shuttles' line, and could pass through each other at the in-feed.
- **Queues:** `bufferCapacity` in-rack buffer places per level and direction (default 2); `queueCapacity` infeed and outfeed places at the front (default 3). The queues are drawn 0.7 m apart from their first place, x = −0.8 in the aisle's frame without `feedX` (with it, as above), so end the feeding track, and start the output track, 0.4 + 0.7 × (`queueCapacity` − 1) m before the first place or further out: at x = −2.6 for 3 places without `feedX`, −4.7 for 6; with `feedX` −0.8, `liftLoads` 2 and 3 places, at −4.0 (the first place at −2.2). A track that reaches further in is drawn under the queue; results are the same. The infeed takes a load only once the one ahead of it has moved up to its place, and while a load a lift has just taken off it is clear of the new load's place: a load's length (plus 2 cm) away along the floor, or a load's height (plus 2 cm) above or below it. With the feeds behind the lifts that never holds a load back; it does for a front lane whose `distance` puts its first place under the lift. On the outfeed the next load to leave waits furthest out, by the output's start, and the later ones nearer the lift; when a lift sets off to fetch loads for it, the loads queued there move on out to leave it room by the lift, and a load leaving moves straight on to the output (unreleased: before, the next to leave waited by the lift and the output took it from there, past the others, while a load in the last place still reached 0.2 m into the output's start).
- **Initial stock:** `aisle.fill(count, make?)` stores `count` new loads in random free slots and returns them. `count` must be a whole number; asking for more than there are free slots fills them all and raises a warning.
- **Double-deep:** a load goes to the deep position only past an empty front one. Retrieving a deep load first moves the front load to another slot on the level (`<id>.relocations`). If the level has no free slot to move it to, the deep load waits (counted once in `<id>.relocationBlocked`) and the shuttle serves other requests; it never passes through the front load. That happens when the level was full to start with (`place`, `fill`), and also in ordinary running when the level's free slots are all held for loads already on their way in from the infeed; the deep load is then served once one of those loads is stored or another slot frees up. New loads never take the last free slot on a level of a double-deep aisle, and they never go in front of a requested deep load, so this wait does not turn into a deadlock. A double-deep aisle so takes one load per level fewer from its infeed than it has slots; `freePlaces` still counts every empty slot.

### Multi-load lifts

`liftLoads` (default 1) is how many loads a lift carries per trip: load-handling devices × loads each. The first load
taken in goes to the lift's far place, along the aisle, and gets off first: a trip takes a further load only if it
goes to the same level or a higher one (since 1.7.0). Going out, the load nearest the outfeed goes
furthest along it, and leaves first. So the loads on a lift never pass through each other.

- **Inbound:** a trip drops loads at each of their levels on the way up.
- **Outbound:** a trip collects from several levels, nearest first, before returning to the transfer level.
- **Timing:** `lift.handlingTime` is spent once per stop, because the devices work in parallel. A load moved in that
  time starts and stops smoothly, peaking at 1.5 times its mean speed; a long move (a lift setting four or more loads
  down along a buffer on its far side, several metres) blends in a steady speed so as to peak at 4.6 m/s, or moves
  steadily all the way when its mean speed is more (unreleased). The time is the same either way.

### Lifts that work both ways

`liftRoles` (since 1.5; core option and scenario field) says what an aisle's lifts do. `"split"` (the default, the
aisle as before): with `lifts: 2`, lift 0 only stores and lift 1 only retrieves. `"both"`: every lift stores and
retrieves, as the two lifts of a real aisle do between floors. Left out, the aisle is built and runs exactly as before.

```json
{ "type": "aisle", "id": "aisle", "position": [0, 0, 0], "levels": 12, "bays": 16, "lifts": 2, "liftRoles": "both",
  "output": "out" }
```

- **Which job a lift takes next.** Each idle lift takes the oldest waiting job: a store waits from when its load
  entered the infeed (or its front lane), a retrieval from when its load reached its level's out-buffer; a job on the
  other lift's side (a retrieval for lift 0, a store for lift 1) counts as 20 s younger, so each lift mostly works its
  own side and reaches across when that side has nothing older. On a tie, the
  retrieval, if one can go now; else the store. Of two idle lifts, the one nearer the job's height (the feed's or the
  lane's height, or the level) goes first; on a tie, lift 0. A trip out of the rack starts at the level whose load
  has waited longest and, with `liftLoads` above 1, collects from the nearest levels after it. Its loads leave in the
  order they reach the outfeed, not by age: with `liftLoads` 2 or more, a trip's oldest load may leave after younger
  ones from the same trip (the load on the lift nearest the outfeed goes furthest along it and leaves first). The
  rule draws no random numbers. A `StoragePolicy.lift` hook still decides: its `alternate` is what this rule would do.
- **Where the lifts stand.** As with `"split"`: lift 0 on the in side, lift 1 on the other; each hands loads to and
  from both feeds (the 3D view draws a lift where it stands; `liftStates()` gives `role: "both"` for each).
- **Reaching across the other lift's line.** A lift that takes a load from, or hands one to, the other side (the
  other lift's feed or level buffer) moves it across the front by the lifts, through the other lift's line. It does
  that only once the other lift's carriage is a load's height (plus 2 cm) or more from that height and won't pass it,
  and no load waiting to come in stands in the other lift's places there; till it moves on, the other lift doesn't
  move into that height. The other lift standing there idle, or itself waiting to reach across, moves out of the way.
  A lift carrying loads doesn't come down onto a load waiting to come in, or moving up to its place: it waits, no
  new load comes in at that height meanwhile, and the other lift (once back, if it is down) takes the waiting ones; a
  lift waiting so is moved aside like an idle one, so the two never wait for each other for ever. With `"split"`,
  while one lift does a down lift's work and waits to reach across the other's line, the other starts no new trip, so
  it is idle and moved aside.
  So no two loads share space at the lifts. A lift takes only the first load of the in-feed, a front lane or a level's
  out-buffer (the next would pass through it). With the feed at the lifts (`feedX` given), no load comes in to the
  other lift's places while a lift is on a trip across its line (since 1.7.0); since 1.7.1 loads wait
  behind the lifts' carriages, out of those places, so in `test/storage-front.test.ts`'s run of stores only the in-feed
  takes 180 loads in 600 s (130 in 1.7.0, 175 in 1.6.0 when loads passed through each other).
- **Front lanes.** Every lift serves every lane both ways the lane's role allows. A lane's `lift: k` may name either
  lift for any role; that lift then serves the lane in and out. A named lift that is down hands its lanes to the other.
- **With one lift** the option changes only the rule: the lift takes the oldest job, not in and out in turn.
- **Everything else is as with `"split"`:** a lift that is down leaves the work to the other; shuttles that change
  level book the first idle lift in index order, before loads; a lift for shuttles only (`changeLift`) carries
  shuttles only; `limits()` splits each lift's own time as before (`lift/0`, `lift/1`); lift groups, the browser
  script, every worker script and the 3D view work the same.
- **When it helps.** With only stores (or only retrievals), the second lift takes half that work instead of standing
  idle. With a balanced load in and out, each lift working its own side is about as fast as `"split"`: the cookbook
  aisle below picks 454 lines an hour against 453 with `"split"`, both lifts busy 97% of the time against 91% and 98%.
  Reaching across the other lift's line costs waiting at the lifts, which eats what a trip that stores on the way up and
  retrieves on the way down saves. (Before 1.7.0 it picked 492, with loads passing through each
  other at the lifts.)
- **Checks.** The validator and the aisle refuse a value other than `"split"` or `"both"`
  (`nodes[0].liftRoles: must be "split" or "both"`).

See [docs/cookbook/storage-aisle-lifts-both.md](cookbook/storage-aisle-lifts-both.md): a taller pick-station aisle
whose two lifts are what limits it.

### Front lanes at several heights

`front` (since 1.4; core option `front` and the scenario field of the same name) gives an aisle several in- and
out-lanes at different heights, in place of its one infeed and outfeed at `transferHeight`. Left out, the aisle is
built exactly as before.

```json
{ "type": "aisle", "id": "aisle", "position": [0, 0, 0], "levels": 10, "bays": 16, "lifts": 2,
  "front": [
    { "height": 0.8, "role": "in" }, { "height": 2.8, "role": "in" }, { "height": 4.8, "role": "in" },
    { "height": 0.8, "role": "out", "output": "low-out" }, { "height": 2.8, "role": "out", "output": "mid-out" },
    { "height": 4.8, "role": "out", "output": "ship-out" } ] }
```

- **Lanes and their ends.** The lanes are named F1, F2, … in order. Each is `{ height, role, lift?, inSide?, distance?,
  queueCapacity?, output? }`: `height` in metres in the aisle's frame (as `transferHeight`), from 0 to the top of the
  rack; `role` `"in"`, `"out"` or `"both"`. Tracks feed an in or both lane through the node `"<aisle>.F<k>.in"` (the
  aisle's own id is F1's in end); an out or both lane hands loads to its `output`, else the aisle's. In compose
  fragments `"<aisle>.F<k>.in"` and `"<aisle>.F<k>.out"` can be ports; only heights are matched there.
- **Which lift serves a lane.** By role: with two lifts the in lift (0) serves the in lanes and the out lift (1) the
  out lanes; one lift serves them all. `lift: k` names the lift; it has to be able to (lift 1 can't serve an in
  lane, and with two lifts a both lane names none: each lift serves its own direction). A named lift that is down hands its lanes to the other lift if that one can serve them. With `liftRoles: "both"`
  every lift serves every lane, and a both lane may name either lift (see "Lifts that work both ways").
- **Side and place.** A lane's places are on its lift's side by default: the in side (`inSide` of the aisle) for in
  and both lanes, the other side for out lanes; a both lane takes loads in on one side and sets them down on the
  other. The lane's `inSide` (1 or −1) puts it on the other side. `distance` (metres, default the feed's distance) is
  how far the lane's first place is from the lift; later places queue away from it, 0.7 m apart, `queueCapacity`
  of them (default the aisle's). Two lanes on one side must be at least 0.3 m apart in height. `aisle.locate(load)` gives
  a load's place on its lane (`infeed` or `outfeed`, `index`) and `aisle.laneOf(load)` the lane ("F2"); `aisle.front`
  lists the lanes (`name`, `height`, `role`, `lift`, `port`, `output`, `waiting`, `passedTo`). An in lane takes a
  load as the infeed does: once the one ahead has moved up, and while a load a lift has just taken off the lane is
  clear of the new load's place (along the floor or in height).
- **Lift time uses the lane's height.** A lift goes from where it is to the lane's height, takes loads over in
  `lift.handlingTime`, and goes on to their levels (one stop per level, in one sweep); out of the rack, it collects
  from the levels nearest first and sets the loads down at their lane. No lane is needed at `transferHeight`: the
  lifts wait there at the start and then wherever their last trip ended.
- **Which lane a load leaves at.** The out lane whose output is fewest hops from the load's `dest` (ties: the lower
  lane), else the first out lane with an output.
- **Passing through without being stored.** A load that comes in at one lane with a `dest` that another lane leads
  to (not the aisle itself) rides the lift from its lane to that lane and leaves without being stored: lift time
  only, no shuttle time. It is counted in `<aisle>.passThrough` and `<aisle>.passThrough.F<a>-F<b>`, in each lane's
  `passedTo` and in `limits().passThrough`; it is logged `passed`, not `retrieved`. A `StoragePolicy.passThrough(obs,
  ctx)` hook is asked once per such load, `{ aisle, load, from, to }` with lane names; returning `false` stores it.
- **What limits it.** `limits()` lists each lane end in the `front` group (`F<k>.in`, `F<k>.out`) in place of
  `infeed` and `outfeed`; an in end waits while it holds loads, an out end is blocked while its output won't take
  the first load.
- **Checks.** The validator reports, with paths, a lane outside the rack's height, a wrong role, a lift the aisle
  doesn't have or that can't serve the lane's role ("F2 can't be reached"), an output on an in lane, two lanes
  too close on one side, a front with no out or both lane on an aisle that retrieves (it has an output, or an order
  release takes stock from it), a front with no in or both lane on an aisle something sends loads to, and loads
  sent to the aisle's own id (F1's in end) when F1 is an out lane. The aisle throws when it has an output and no out
  or both lane, and when it is asked for a load with none. Static checks warn of an in lane nothing feeds, an out lane with no output, and a `lift`
  node that brings loads to an in lane at that lane's height (the lifting may be counted twice: the aisle's own lift
  already reaches that height).
- **Where it runs.** Everywhere: Node (`openflow3d`), `openflow3d.js`, every worker script (`worker.js`,
  `live-worker.js`, `worker-extra.js`) and the page scripts (`openflow3d build`, `view.js`), with the same results
  for a seed. The 3D view draws each lane's places at its height, on its in side and (out and both lanes) its out
  side, in place of the one infeed and outfeed.

See [docs/cookbook/storage-aisle-lanes.md](cookbook/storage-aisle-lanes.md): two lifts, three lanes a side, a
crossdock flow passing through.

### Shuttles that serve several levels

`shuttle.levels` or `shuttle.bands` (since 1.4; core option and scenario field) give each shuttle a band of adjacent
levels, in place of one shuttle per level. Left out (or one level each), the aisle is built and runs exactly as before.

```json
{ "type": "aisle", "id": "aisle", "position": [0, 0, 0], "levels": 8, "bays": 12, "output": "out",
  "shuttle": { "levels": 2, "changeTime": 5 } }
```

- **Bands.** `levels: k`: each shuttle serves k adjacent levels, counted from the bottom; the top band may be shorter
  (7 levels, `levels: 3`: bands 0–2, 3–5 and 6). Or `bands: [[0, 3], [4, 7]]`, inclusive level ranges that cover
  every level once, in any order. Give one or the other. Shuttles are numbered from the bottom band;
  `aisle.shuttleBands` lists them (`band`, the `level` each is on now, its `changes`). Each starts on its band's
  lowest level.
- **Changing level by the lift.** `change: "lift"` (the default). A shuttle with no work it can start on its level,
  and work on another level of its band, books the aisle's lift: the first idle lift in index order (with `lifts: 2`,
  the in lift when both are idle), and a lift serves a waiting shuttle before loads, bookings in the order they were
  made. The shuttle drives empty to the front of its level (its handover) while the lift comes to that level; it gets
  on (`changeTime`, default 5 s, an assumption: docs/defaults.md), the lift carries it to the other level, it gets off
  (`changeTime`) and carries on. The lift carries no loads on that trip, so loads and shuttles share the lift's time.
  A level change by hand: travel to the front, `changeTime`, the lift's trapezoid between the two levels,
  `changeTime`, then the work on the new level (test/storage-bands.test.ts).
- **A lift for shuttles only.** `changeLift: { speed?, accel?, transferTime?, position? }` (since 1.4, with
  `change: "lift"`): a dedicated lift at one end of the aisle that carries shuttles changing level and never loads.
  Shuttles book it instead of the aisle's lifts, bookings in the order they were made, and the aisle's lifts then
  carry loads only. `speed` and `accel` default to the aisle's `lift`, `transferTime` (getting on or off it) to
  `changeTime`; `position: "front-end"` (the default) stands it by the load lifts, so a shuttle drives to its handover as
  above, `"far-end"` beyond the rack's far end, so a shuttle drives to the end of its level (`frontLength + rackLength`
  along the aisle) and starts its next work from there. It starts at the lowest level and goes to a shuttle's level
  while the shuttle drives to it. By hand (test/storage-change-lift.test.ts): a store at bay 0, then a retrieval on the
  other level: back 10 m (6 s), on (2 s), the shuttle lift's trapezoid over 6 m at 1.5 m/s and 1 m/s² (5.5 s), off
  (2 s), then the retrieval; the load lift spends nothing on it. In the test's aisle (8 levels, a shuttle per two,
  `changeTime` 15 s, a retrieval every 5 s) the load lift goes from limiting the aisle at 334 retrievals an hour,
  shared, to 504 with a shuttle lift, where the shuttles limit. It is refused with `change: "climb"` (a climbing
  shuttle needs no lift) and without `levels` or `bands`; with one level per shuttle nothing changes level and the
  aisle is today's. It can't be failed. The 3D view draws it as two pairs of masts by the rack's inner faces and a
  carriage under the shuttle it carries (`aisle.shuttleLiftState()`).
- **Climbing the rack.** `change: "climb"` (since 1.4): the shuttle climbs the rack where it stands, empty, with no
  trip to the front and no lift. The climb is a rest-to-rest trapezoid at `climbSpeed` (default 1 m/s) and
  `climbAccel` (default 1 m/s²) over the height between the levels; then it latches onto the new level
  (`changeTime`). Both defaults are assumptions (docs/defaults.md; makers quote 1 to 1.5 m/s for climbing robots,
  and 1 is the low end). By hand: a store at bay 0, a climb of 6 m at 1 m/s and 1 m/s² (6/1 + 1/1 = 7 s), latch
  4 s, then the retrieval from bay 0 (test/storage-climb.test.ts). `aisle.climbedTo(level)` gives the metres
  climbed upwards by shuttles arriving at that level.
- **Several shuttles in a band.** `perBand` (since 1.4, default 1): shuttles in each band, at most the levels of the
  smallest band. They start on the band's lowest levels, one each. No two are ever on one level: a shuttle holds a
  lock on its level and on the level it is going to, and a climbing shuttle also on every level in between, so
  climbing shuttles never pass each other; a shuttle only picks a level whose locks are free (the rule below, among
  those levels). A level no shuttle is on reports its band's first shuttle for `isShuttleDown`, `setShuttleDown` and
  the failure target. With `perBand` above 1, `shuttleBusyTime(level)` and `shuttleUtilisation(level)` count the time
  a shuttle worked on that level (a level change counted on the level it goes to), so the levels add up to the
  shuttles, and `limits().perShuttle` counts each shuttle's own storages and retrievals. Two shuttles in a 4-level
  band move well over 1.3 times what one does in the test's saturated aisle.
- **Energy.** A climb is shuttle `busy` watts while it climbs, plus `energy.shuttle.perMetreUp` (default 1,200 J per
  metre up, an assumption: a 40 kg shuttle gains about 390 J of potential energy a metre, at about a third efficiency
  overall) for each metre upwards, counted on the level it climbs to; climbing down costs only the watts. A ride on
  the lift is lift `busy` watts.
- **Which level next.** A shuttle stays on its level while the level has work that was waiting when the shuttle
  came, or work older than any elsewhere in its band; otherwise it goes to the level of its band whose oldest work
  (a load in the in-buffer, or the first request it can serve) has waited longest (ties: the nearer, then the lower).
  So it serves a level's work as a batch, and no level waits for ever. A policy's `shuttle` decision is asked for the
  level the shuttle is on.
- **Per level, per shuttle.** Buffers, retrieval queues and inbound level choice stay per level. `shuttleUtilisation`,
  `shuttleBusyTime`, `isShuttleDown`, `setShuttleDown(level)` and the failure target `"<aisle>/shuttle/<level>"` name
  the shuttle serving that level, so failing one level stops its band.
- **What limits it.** `limits()` has one member per shuttle in the `shuttles` group (`shuttle/<i>`, from the bottom
  band); a shuttle that has booked the lift and is waiting for it counts as `waiting`. Each lift member has
  `movingShuttles`, the seconds of its `busy` time spent fetching, carrying and setting down shuttles (a lift that
  reaches a shuttle's level before the shuttle counts the wait as `waiting`, as the shuttle lift does), and
  `levelChanges` gives the count and the lift time moving shuttles as a share of the run. When level changes take up
  the lift, `limitedBy` moves to `lifts`. `perShuttle` adds up each band's levels: with two levels per shuttle a level
  gets about half its shuttle's cycles, so `perShuttle` is about twice `perLevel`. A per-level figure set against a
  published per-shuttle rate makes a banded aisle look k times slower (or, the other way round, a one-shuttle-per-level
  model k times faster); count the same thing on both sides. `openflow3d run --limits` prints both, with the level
  changes. With `changeLift`, the shuttle lift is its own group, `limits().shuttleLift`, with one member
  `shuttle-lift` (busy fetching, carrying and setting down shuttles; waiting at a level for a shuttle still on its
  way; starved idle). It is ranked with the other three, so `limitedBy` names `"shuttle-lift"` when it holds the
  aisle back (ties keep the order shuttles, lifts, front, shuttle-lift); the `lifts` group is the load lifts only,
  their `movingShuttles` 0, and `levelChanges.liftShare` 0. `openflow3d run --limits` adds the shuttle lift's busy
  share.
- **Checks.** The validator reports, with paths, bands that overlap ("overlaps band 0 at level 2"), leave a level
  unserved, or go outside the levels; `levels` outside 1 to the aisle's levels; both `levels` and `bands`; a
  `change` other than `"lift"` or `"climb"`; a `changeTime` that isn't 0 to 3600 s; `climbSpeed` (above 0, at most
  20 m/s) or `climbAccel` (above 0, at most 50 m/s²) without `change: "climb"` or out of range; `perBand` above the
  smallest band's levels, or above 1 without `levels` or `bands`; `changeLift` with `change: "climb"` or without `levels` or `bands`, not an object, with an
  unknown field, or with `speed` (above 0, at most 20 m/s), `accel` (above 0, at most 50 m/s²), `transferTime` (0 to
  3600 s) or `position` (`"front-end"` or `"far-end"`) out of range. The aisle throws the same, naming the field.
- **Where it runs.** Everywhere, `changeLift` included: Node (the CLI and the npm package), `openflow3d.js`, every
  worker script and the page scripts (`openflow3d build`, `view.js`), with the same results for a seed; their
  validators and `openflow3d-tools.js`'s schema know every field. Energy still counts a shuttle per level. The 3D
  view draws each shuttle where it is (`aisle.shuttleStates()`, one per shuttle, from the bottom band): on its level,
  on the rack between levels while it climbs, in the lift while it rides one; a `WorkerTimeline` carries them.

See [docs/cookbook/storage-aisle-bands.md](cookbook/storage-aisle-bands.md): the pick-station aisle with 8 levels
and a shuttle per two. [docs/cookbook/storage-aisle-climb.md](cookbook/storage-aisle-climb.md): the same aisle with
two climbing shuttles per four levels.

### Racks more than one load deep

`depth` up to 8, `placement`, `rehandleTo` and `shuttle.deepTime` (since 1.4; core options and scenario fields). Left
out, the aisle is built and runs exactly as before: a double-deep aisle with none of the other three keeps the rules
above (**Double-deep**).

```json
{ "type": "aisle", "id": "aisle", "position": [0, 0, 0], "levels": 6, "bays": 12, "output": "out",
  "depth": 3, "rehandleTo": "nearest", "shuttle": { "deepTime": 1.5 } }
```

- **Lanes.** Each bay side is a lane of `depth` positions, 0 next to the aisle (`SlotAddress.deep`, which a `store`
  policy also gets in `StoreOption.address.deep`). The shuttle reaches position d only past empty positions 0 to
  d − 1, so a new load goes as deep into a lane as it can reach, and never in front of a load on its way in or (when
  storing) one asked for.
- **Retrieving.** To take out the load at position d, the shuttle first moves the loads in front of it, front first,
  one trip each, to free places on the same level: each costs the travel there and back to the lane, two transfers,
  and `deepTime` × its position at each end (picked from position j, set down at position k: `handlingTime + j ×
  deepTime`, then `handlingTime + k × deepTime`). A load in front that was asked for too comes out first. Each move is
  a `relocate` task (the Gantt shows it, and energy counts a shuttle `perLoad` for it). A hand-worked case,
  three deep with two loads in front, is in test/storage-deep.test.ts.
- **`rehandleTo`.** `"first"` (the default, the double-deep rule): the first free place on the level from the front of
  the aisle (bays from the front, then tiers, then sides), as deep as it reaches. `"nearest"`: the free place nearest
  along the aisle to the lane being emptied (shortest travel), ties to the lower slot. Deeper than two, a load moved
  aside may be set in front of one asked for when there is no other place (it is moved again when that one's turn
  comes); otherwise two requests, each with only the other's lane as room, would wait for ever.
- **`shuttle.deepTime`.** Extra seconds per position deeper, at each end of a move to or from a slot (the telescope
  reaching in). Default 0, the timing double-deep racks have always had; [EK16] works out about 3.2 s per position
  (a 4 s transfer single-deep, 16.8 s five-deep), listed in docs/defaults.md as the proposed value for 2.0.
- **`placement`.** `"front-first"` (default): the first lane from the front with room. `"by-class"`: by the load's
  `data.class`: `"A"` (fast movers) goes to the front-most position on offer, nearest the lift; `"C"` (slow movers) to
  the deepest, furthest from it; `"B"` and loads with none as front-first. `"same-sku"`: a lane whose loads all have
  the load's `data.sku`, else an empty lane, else front-first; one SKU per lane means any load of it can come from the
  front (`retrieveWhere` already prefers front positions). A lane with a load still on its way in takes nothing in
  front of it, so a SKU arriving faster than its loads are stored spreads over more lanes. A `store` policy still
  overrides placement.
- **No deadlock.** New loads never take a level's last `depth − 1` free places (double-deep: the last one), so the
  loads in front of the deepest load always have somewhere to go; the aisle so takes `depth − 1` loads per level fewer
  from its infeed than it has places. An idle shuttle whose level has no reachable free place, or (deeper than two) a
  request it cannot dig out, pushes a load back into empty positions behind it in its own lane (`<id>.compactions`),
  so the free places are where the shuttle can reach them; a load asked for is pushed back too when nothing else can
  be. A request whose loads in front have nowhere to go waits (`<id>.relocationBlocked`, and `waiting` in
  `limits()`) while the shuttle serves others. test/storage-deep.test.ts runs full aisles, 3 to 8 deep, over several
  seeds, asking for random loads (deep ones too) while new ones come in, and checks every request is served.
- **Results.** `<id>.relocations` (every load moved aside or pushed back) as before; with any of these fields also
  `<id>.rehandleTime`, the shuttle seconds spent on loads in front of a retrieval (from reaching the first of them to
  being back at the lane), and the statistic `<id>.rehandlesPerRetrieval` (one sample per retrieval, its mean the loads
  moved per retrieval).
- **Checks.** The validator reports, with paths, a `depth` that isn't a whole number from 1 to 8, an unknown
  `placement` or `rehandleTo`, and a `shuttle.deepTime` that isn't 0 to 3600 s; the aisle throws the same.
- **Where it runs.** Everywhere, as banded shuttles: Node (the CLI and the npm package), `openflow3d.js`, every
  worker script and the page scripts (`openflow3d build`, `view.js`), with the same results for a seed. The 3D view
  draws the racks at their full depth, every slot inside them. In TypeScript, `StorageAisleOptions.depth` stays
  `1 | 2` within 1.x (widening it would change the released type), so cast a deeper one: `depth: 3 as number as 2`;
  the compact scenario schema keeps `depth` to 1 or 2 likewise, and its full form (`scenario_schema` with type
  "aisle", schema/scenario-v1.json) allows up to 8.

[EK16] Eder, M., Kartnig, G. (2016). *FME Transactions* 44, 174ff. https://doi.org/10.5937/fmet1602174E

See [docs/cookbook/storage-aisle-deep.md](cookbook/storage-aisle-deep.md): the pick-station aisle three loads deep.

### What limits an aisle

`aisle.limits()` says which part of the aisle holds it back. `openflow3d run <scenario> --limits` prints it for every
aisle, and with `--json` adds it as `"aisles": { "<id>": … }`. Without `--limits` the output is the same as before.

```ts
import type { StorageAisle } from 'openflow3d';
declare const aisle: StorageAisle;

const l = aisle.limits();                    // or aisle.limits({ margin: 0.1 })
console.log(l.limitedBy, l.text);            // ['lifts', 'shuttles'] "lifts and shuttles, 81% vs 80%"
console.log(l.groups.lifts.members[0]);      // { id: 'lift/0', busy, blocked, starved, waiting, down, utilisation, active }
console.log(l.perLevel.retrievalsPerHour.mean, l.perShuttle.retrievalsPerHour.mean);
```

- **Time split.** Each shuttle (`shuttle/<level>`), lift (`lift/<i>`) and front place (`infeed`, `outfeed`) has its
  seconds split five ways, adding up to the time since the aisle was built:
  - **busy:** moving or handling a load;
  - **blocked:** holding a finished load it cannot hand on: the outfeed while `output` won't take its first load, or a
    lift at an outfeed place that is still taken. A shuttle or lift books the place it delivers to before it starts,
    so a shuttle is never blocked;
  - **starved:** idle with nothing to do;
  - **waiting:** idle with work it cannot start because something else holds it up: a shuttle with requests but a full
    out-buffer (waiting for the lift) or only walled-in deep loads; a lift with an infeed load but no level with
    in-buffer room (waiting for the shuttles), or with out-buffer loads but no room at the outfeed; the infeed while it
    holds loads (waiting for a lift); any of them when a policy chose to wait;
  - **down:** out of service (`setShuttleDown`, `setLiftDown`, failures).
  The outfeed is busy while its place clears (a load moving its own length away at the output's speed). The split is
  bookkeeping only: it adds no events and draws no random numbers, so a run is the same with or without it.
- **Groups and `limitedBy`.** Each group (`shuttles`, `lifts`, `front`) has a `score`: the busy plus blocked share of
  its most active member (loads on one level can use only that level's shuttle, and an in-lift and an out-lift carry
  different loads, so one saturated member already limits). `utilisation` gives the busy share's mean and maximum over
  the members. `limitedBy` lists the group with the highest score, and any other within `margin` of it (default 0.05,
  five percentage points), highest first, so `limitedBy[0]` is always the top group. When no group's score reaches
  `AISLE_WORK_THRESHOLD` (0.5) it is `['work']`: no part is busy or blocked even half the time, the aisle is mostly
  starved and would take more work.
- **Rates per level and per shuttle.** `perLevel` and `perShuttle` give storages and retrievals per hour (mean, lowest
  and highest), `storagesPerHour` and `retrievalsPerHour` the whole aisle's. With a shuttle per level the two are the
  same. When one shuttle serves several levels ("Shuttles that serve several levels"), each level gets only its share
  of that shuttle's cycles: before comparing a model with a quoted rate, check that both count the same thing.
- **Cycle times.** test/storage-cycle.test.ts checks shuttle and lift cycles against hand-computed figures (trapezoid
  t(d) = d/v + v/a when d ≥ v²/a, else 2√(d/a)). With the defaults: a retrieval 10 m from the handover takes
  2 × 6 s + 2 × 3 s = 18 s; the mean single cycle over the default 15 m aisle is 16.29 s, 221 an hour per shuttle; a
  lift's mean single cycle over 8 levels is 6.32 s, 570 an hour per lift. With 4 m/s, 2 m/s², 3 s and a 30 m rack, a
  double cycle (store, then retrieve) is 4L/(3v) + 3v/a + 4 transfers = 28 s by the closed form, 27.9 s summed exactly
  over every pair of slots: about 129 storages and 129 retrievals an hour per shuttle.

## Failures

`failures(sim)` takes equipment out of service by hand, on a schedule or at random. Targets are node ids, or parts such as `"<aisle>/shuttle/<level>"` (see each piece of equipment above). In a scenario, a source, a crew or a sink can't be a target (each would be counted as failing but change nothing): fail the track a source feeds or a sink is fed by, or a station.

<!-- ts-prelude
import { Buffer, Crew, Fleet, ProximityMonitor, Simulation, Station, Track, VerticalLift, failures, vec3, type FlowNode, type Vec3 } from 'openflow3d';
declare const sim: Simulation;
declare const station: Station;
declare const output: FlowNode;
declare const feed: Track;
declare const outs: FlowNode[];
declare const crew: Crew;
declare const forklifts: Fleet;
declare const home: Vec3;
declare const waypoints: Record<string, Vec3>;
declare const lanes: [from: string, to: string][];
-->

```ts
const f = failures(sim);
f.set('pick-1', true);                 // down now, until f.set('pick-1', false)
f.schedule('belt-3', 3600, 600);       // down from 1 h for 10 min
const h = f.random('aisle-1/lift/0', { mtbf: { exp: 7200 }, mttr: { exp: 300 } });
h.stop();                              // no more random failures (a repair under way still happens)
```

- **Random failures:** the target runs for a draw of `mtbf`, is down for a draw of `mttr`, and so on. Each draw counts as **at least 1 s**, so a distribution with much of its weight under 1 s fails a little less often than its mean says. Over a long run, availability approaches `mean(mtbf) / (mean(mtbf) + mean(mttr))`. `startAfter` (seconds, ≥ 0) is the earliest time of the first failure: the first up-time is drawn from `startAfter`, or from now if `random()` is called later in the run.
- **Validation:** `mtbf` and `mttr` must be valid distributions (`checkDist`), and a scheduled `duration` a finite number ≥ 0; anything else throws, naming the target.
- **One spelling per target:** a part's index is a whole number written plainly (`"a/shuttle/1"`). `"a/shuttle/01"`, `"a/shuttle/1.0"`, `"a/shuttle/"` and `"a/shuttle/1/x"` throw, in `failures(sim)` and in a scenario's `failures`, so one part can't have two names.
- **Several causes:** a target is down while any cause is: a failure by hand (`set(id, true)`, or `schedule` without a duration), an open scheduled window, or a random failure under way. Overlapping scheduled windows add up, and it comes back only when the last cause ends: a random repair inside a scheduled window, or of a target failed by hand, leaves it down. A repair by hand (`set(id, false)`) ends every cause at once; random failures then carry on with their next draw.
- **Random numbers:** random failures draw from the stream `failures:<target>`, and sources and order streams from `demand:<id>`, so adding a failure doesn't change arrivals (common random numbers across variants). With `new Simulation({ streams: 'shared' })` they all draw from `sim.rng`.
- **Reacting:** `sim.on('availability', ({ target, down }) => ...)`. `f.downtime(target)` and `f.log` record what happened.

## Buffer

A first-in, first-out waiting area with no travel time, for abstract queues
(an order pool, a waiting area). Loads move on to `output` the moment it has
room. Code only.

```ts
const pool = new Buffer(sim, { id: 'pool', output: station, capacity: 50, position: vec3(0, 0, 4), pitch: 0.7 });
```

- `capacity` (default unlimited) is how many loads it holds; when full it takes no more.
- Waiting loads are drawn in a line along +x from `position`, `pitch` metres apart.
- Figures: `pool.length` (waiting now), `pool.meanLength()` (time average), stat `<id>.wait` (seconds each load waited).

## Vertical lift

A carriage running up and down a mast between transfer levels. In a scenario it is the node type `lift` (since 1.4); in code, the class `VerticalLift`.

```json
{ "type": "lift", "id": "vl", "position": [0, 0, 0], "yaw": 0,
  "levels": [
    { "height": 0.8, "output": "out-l1" },
    { "height": 3.8, "output": "out-l2", "to": "L3" },
    { "height": 6.8, "output": "out-l3" }
  ],
  "carriage": { "loads": 1, "pitch": 0.7 }, "speed": 2, "accel": 2, "transferTime": 1.5, "queueCapacity": 2 }
```

- **Levels** are named `L1`, `L2`, … in list order, each at its own `height` (metres, world y; any order, but the static checks warn when they are not lowest first). `output` is where loads that leave at the level go; a level without one only takes loads on.
- **Named ends:** a track (or any node with an output) feeds level k through the node `"<lift>.L<k>.in"`: `"exits": ["vl.L1.in"]`. The lift itself is not a target; naming it says so. A load's `dest` is the other way round: the lift (`"vl"`), never a level end. In a compose fragment, `"<lift>.L<k>.in"` and `"<lift>.L<k>.out"` can be ports ([compose.md](compose.md), "A lift level as a port").
- **Where a load leaves**, at any of N levels: toward its `dest` (the level whose output is the dest, or the one fewest hops from it); a load without a dest leaves at its level's `to` (`"L3"`, which must have an output) if it has one, else at the first other level with an output.
- **Options** as the class's: `carriage` (`loads` 1–3, `pitch`), `speed`, `accel`, `transferTime`, `queueCapacity` (each level's inlet), `boardingWait`. Each is checked with its path (`nodes[4].levels[1].height: is 0.8 m, as levels[0] is; each level needs its own height`).
- **Figures:** `{ "utilisation": "vl" }` is the carriage's busy share, as for other equipment; counter `vl.moved`; the lift's id is a failure target.
- **Time for one load**, the carriage waiting at its level: `transferTime` on, the move, `transferTime` off. A move of d metres takes d / `speed` + `speed` / `accel` when d ≥ `speed`² / `accel`, else 2√(d / `accel`). With the defaults, 0.8 m → 6.8 m takes 1.5 + 4 + 1.5 = 7 s; one fetched from another level first adds that move (`test/scenario-lift.test.ts` checks six such trips between four levels).
- **Static checks** (`openflow3d check`): levels out of height order, a level nothing feeds that has no output, and a lift with no output at all.
- **Drawn** by the 3D view and the pages like a lift built in code. The layout editor shows its fields; it has no palette entry for it yet. A live view in a worker (`WorkerTimeline`) of a scenario with a lift needs `worker-extra.js` (`workerScriptFor(scenario, 'live')` says so): `live-worker.js` has no room for it, and its carriage does not move in a worker-driven view yet.
- Example: [examples/scenarios/lift-three-levels.json](../examples/scenarios/lift-three-levels.json), three conveyor levels joined by one lift.

In code:

```ts
const lift = new VerticalLift(sim, { id: 'vl', position: vec3(5, 0, 0), levels: [0.8, 4.3, 7.8],
  carriage: { loads: 2 }, speed: 2, accel: 2, transferTime: 1.5, queueCapacity: 2,
  output: (level) => outs[level] ?? null });
feed.connect(lift.inlet(0));
```

- **Levels:** `levels` lists the heights, all different, in any order; a level's number is its place in the list. `setOutput(level, node)` and `inlet(level)` throw on a level the lift doesn't have.
- **Inlets:** connect tracks to `lift.inlet(level)` (id `<id>.in<level>`); each holds `queueCapacity` loads.
- **Serving:** the carriage fetches from the inlet whose front load has waited longest, takes up to `carriage.loads` (1–3) that leave at the same level, one after another in the order they came (`transferTime` each), moves with trapezoid motion (`speed`, `accel`), and hands them to that level's outlet (`output(level)`, or `setOutput`). Saturated, with n loads a trip between two levels, it moves n × 3600 / (2 × travel + 2 × n × `transferTime`) loads an hour, where travel is h / `speed` + `speed` / `accel` over a height h it reaches full speed on (2√(h / `accel`) otherwise).
- **Boarding wait:** `boardingWait` (s, 0 or more) keeps a carriage with room left at the level it boards from for up to that long when nobody else waits there, so the next load can board too (counted afresh after each load boards); it counts as busy while it waits. Loads that come further apart than that go one a trip. Default: none (it sets off at once). What changes: timing (loads per trip, and so when they arrive). Code only, like the lift.
- **Where a load leaves:** `route(load, from, lift)` returns a level; by default, the outlet fewest hops from `load.dest`, also while the way on from there is down (the load waits for the repair). If no outlet leads to its destination, it takes the first one other than the level it came in at, with a warning. A `route` that names a level with no outlet throws, naming the lift, the load and the level, because the load could never leave and would block its inlet.
- **No outlet:** a lift with no outlet at any level raises a warning when a load waits at an inlet, since nothing could ever leave; set one with `setOutput` and it carries on.
- **Failures:** the lift's id is a failure target: inlets take nothing and the carriage stops after delivering what it carries.
- Figures: counter `<id>.moved`, `lift.tripCount`, `lift.utilisation()`.

### Lifts that share traffic

Several lifts (or an aisle's front lanes) that lead to the same floor share the loads that could take any of them, by a rule (since 1.4). Without a group every load takes the way with the fewest hops, so one lift does all the work and the other stands idle. The choice is made at a divert, before a load reaches any lift, so it is not an option of a lift: a group stands beside the nodes, in the scenario's `liftGroups`.

```json
"liftGroups": [ { "id": "down", "members": ["lift-a.L2.in", "lift-b.L2.in"], "rule": "shortestQueue" } ]
```

- **Members:** two or more in ends that are ways to the same places: a lift's level (`"<lift>.L<k>.in"`) or an aisle's front lane (`"<aisle>.F<k>.in"`), mixed freely. A member belongs to one group. Which of an aisle's own lifts serves a lane stays the lane's `lift`.
- **Which loads:** those whose way by the usual rule goes through a member. All others are left alone, among them loads bound for a member's own lift or aisle (a load whose `dest` is the aisle is going to be stored there).
- **When:** once, at the first track with several exits from which two or more members can be reached and lead on to the load's `dest`. The load keeps its member and goes there first, then on to its `dest`. It is chosen again only if its member goes down before it has entered it (at a divert that still reaches another). If the chosen way is full, the load waits.
- **Who can be chosen:** members that are up, can be reached from there and lead to the load's `dest`.

| `rule` | Chooses |
|---|---|
| `"nearest"` | the fewest hops: the run is the one without the group |
| `"shortestQueue"` (default) | the fewest loads given and not yet off the lift (on the way, waiting, riding); ties: fewer hops, then list order |
| `"roundRobin"` | in turn, in list order, leaving out members that cannot be chosen |

- **A rule of your own:** `registerLiftGroupRule("liftGroup.<name>", make)` registers one by name, and `"rule": "<name>"` picks it (as `"nearest"` is short for `"liftGroup.nearest"`). `make` is called once per group and returns a function of `{ group, load, members: [{ id, assigned, hops }], all, today }` (the members that can be chosen, the group's whole list, the member the usual rule takes) and a `DecisionContext`; it answers a member's id, or null for `today`. An answer that is not one of `members` throws, naming the group and the load. `liftGroupRules()` lists them.
- **Figures:** counters `down.assigned` (loads given to the group) and `down.assigned.<member>` (to each; a load chosen again counts for the member it was given last, so `down.assigned` is their sum), `down.reassigned`, and the stat `down.wait` (seconds from entering the member to being on the carriage). `openflow3d run --limits` prints each group's members with loads given, loads waiting and the lift's busy share (`"liftGroups"` in `--json`); `liftGroupsOf(sim)` gives the groups, and `group.report()` the same figures. `aisle.limits()` is unchanged: a load that passes through an aisle's lift is in its `passThrough` already.
- **Checks**, each with its path: a member in two groups (`liftGroups[1].members[0]: "lift-b.L2.in" is already in liftGroups[0]; a member belongs to one group`), one that is not a lift level's or a front lane's in end, a group of fewer than two, a group id that is a node id, an unknown rule.
- **Where it runs:** the npm package, the CLI, `openflow3d.js`, every worker script (`worker.js`, `live-worker.js`, `worker-extra.js`) and every page script (built pages, `view.js`, `mcp-app.js`, `openwop-viewer.js`), with the same results for a seed. The 3D view draws the lifts as usual; a group has nothing of its own to draw.
- Example: [docs/cookbook/lift-groups.json](cookbook/lift-groups.json): two lifts, 360 loads an hour down to one sink. Without the group lift a is 100% busy, lift b unused, 222 loads shipped and 115 arrivals turned away; with `shortestQueue`, 347 shipped and 2 turned away, lift a 90% busy and lift b 65%.

In code, members are in ends: a lift's `inlet(level)` or an aisle lane's `port`, optionally named for the counters.

<!-- ts-prelude
declare const liftA: VerticalLift;
declare const liftB: VerticalLift;
-->

```ts
import { liftGroup, liftGroupsOf } from 'openflow3d';

liftGroup(sim, { id: 'down', members: [{ id: 'lift-a.L2.in', node: liftA.inlet(1) }, liftB.inlet(1)], rule: 'shortestQueue' });
sim.run(3600);
console.log(liftGroupsOf(sim)[0]!.report()); // { group, rule, assigned, reassigned, wait, members: [{ id, assigned, waiting, busy }] }
```

## Rates

Throughput counters are recorded with timestamps, so `sim.metrics.ratePerHour(name, now, window)` works on them (it counts the half-open window (now − window, now], so an event exactly at the window's start belongs to the window before; events after `now` don't count; times marked out of order are counted where they belong; `metrics.inc` and `mark` throw on a count that isn't a finite number). `toCSV` writes numbers to 15 significant digits, so 1e303 and 1e-7 come out as they are. A `KpiRecorder` whose `every` is under the step size records one row per step and warns. These counters are:
- the sorter's `sorted`, `rejected`, `recirculated` and `inducted`;
- the dock's `arrivals`, `loads` and `trucks`;
- the palletizer's `cases` and `pallets`;
- the workstation's `picks`, `lines`, `orders` and `sources`.

A track with two or more exits also counts `<id>.divertBlocked` (since 1.1): loads held at its end because the exit their route chose had no room, each load once however long it waits. The counter exists only once a load has been held, so other runs' counters are unchanged. The sanity checks (`openflow3d/ai`) name the tracks with the most such loads when arrivals are turned away or work piles up.

## Writing your own

A custom component is a class that implements `FlowNode` (`canAccept`, `accept`, `poseOf`) and, if it moves over time, `step()`. Register it with `sim.add(...)`. Four optional hooks connect it to the rest of the library:

| Hook | Used by |
|---|---|
| `outlets()`: the nodes it passes loads to | routing by destination (`sim.closestTo`) |
| `busyTimes(now)`: `[key, busy seconds]` per part | utilisation heat and `utilisation` KPIs |
| `checkPart` / `setPartDown`: named parts that fail on their own | `failures(sim)` and scenario `failures` |
| `Failable` (`id`, `down`, `setDown(down)`): equipment that isn't a `FlowNode` but fails as a whole | `failures(sim)` and scenario `failures` |

Routes by destination are cached. Built-in equipment re-plans them whenever its `down` changes, however it is set (`node.down = true` works like `failures(sim).set(id, true)` for routing). A custom node that changes its own `down` should call `sim.invalidateRoutes()`.

To draw it, add an `EquipmentRenderer` through the view's `renderers` option, or register it for every view with `registerRenderer(r)` (`openflow3d/three`).

To make it a scenario node type, register it with `registerNodeKind({ type, check, build })` (experimental): `check(node, path, c)` reports problems through `c.err(path, message)` and checks references with `c.ref`, and `build(sim, node, b)` returns the node, using `b.later` for connections. The validator and the builder ask the registry about any type they don't know; `openflow3d/equipment-extra` adds its node types this way ([equipment-extra.md](equipment-extra.md)).

## Equipment pose state

`equipmentPose(sim, id)` says where the moving parts of a piece of equipment are at `sim.time`, for a rig that drives a model's joints (forks, doors, trays, arms) from the simulation, or for your own drawing. It reads only: it changes nothing and draws no random number, so a run's events, KPIs and fingerprint are the same whether or not you call it, and after a `Timeline` seek to a time it gives what a run that stepped there gives. To see another time, seek the timeline and call it on `timeline.sim`. It returns one record per `kind`, null for equipment with no such state (a conveyor, a station), and throws for an unknown id.

Where the engine doesn't time a motion itself, the record shapes it from the phase the engine does time, and says so (`estimate`). Units: metres, seconds, radians; shares are 0–1.

| Id | `kind` | Fields |
|---|---|---|
| a fleet | `fleet` | `vehicles`: one vehicle record per vehicle, by index |
| `<fleet>/vehicle/<i>` | `forklift`, `amr` or `agv` (the fleet's `kind`) | `fleet`, `index`, `state` (`Vehicle.state`); `forkHeight` (m): the fork tops (forklift) or load deck (AMR, AGV) above the vehicle's floor position; `forkPhase`: `still`, `toLevel`, `atLevel`, `back`; `progress`: share of the loading or unloading time gone; `estimate` |
| a truck dock | `dock` | `phase`: `empty`, `arriving`, `docked`, `leaving`; `truck`: 0 away to 1 at the door (`truckPosition`); `doorOpen`: 0 shut to 1 open; `leveller`: true while deployed |
| a loop sorter | `sorter` | `style`; `discharge`: per carrier, −1 to 1 (+ to the right of travel); `tilt`: per tray, radians (`discharge` × 30°; 0 for cross-belt) |
| a storage aisle | `storage` | `shuttles`: per level, `{ level, x, handler }` with `x` (m) along the aisle in its frame; `lifts`: per lift, `{ y }` (m) |
| a stacker crane | `stacker` | `x`, `y` (m): the carriage in the crane's frame; `handler` |
| a workstation | `workstation` | `operator`; `phase`: `idle`, `reach`, `grip`, `lift`, `place`; `progress`: share of the phase gone; `unit` (from 0) and `units` of the pick under way; `estimate` (always true) |

A `handler` (a shuttle's telescopic arms, a stacker crane's forks) is `{ reach, extension, load, estimate }`: `reach` (m) across the aisle, + towards local +z; `extension`, |`reach`| as a share of the furthest it reaches (the centre of the deepest slot; 1.25 m for a stacker crane); `load`, the id of the load being handled, or null.

What is taken from the engine and what is an estimate:

- **Forks** (`estimate` true while loading or unloading). Driving or standing, `forkHeight` is the fleet's `carry.height`. The engine times loading and unloading as `handlingTime` seconds standing still and moves the load at the end; the forks go to the pick level (the pickup's place: the floor for a forklift, a stand at 0.38 m otherwise) or the put level (the start of the conveyor the drop-off hands to, else the floor) in the first 40% of that time, stay 20% (`atLevel`) and come back in the last 40%, smoothstep eased.
- **Dock door and leveller** (estimates for the door's travel). `truck` and `phase` are the engine's. The door is open (1) and the leveller deployed while a truck is docked, and shut with none. The engine doesn't time the door: it opens over the last `min(5 s, maneuverTime / 2)` of the truck's arrival and shuts over the first as long of its departure.
- **Sorter trays** (estimates). The engine hands a load to its chute in one step. From that moment the carrier's `discharge` goes to full over 0.2 s, holds 0.3 s and comes back over 0.5 s, towards the side the chute's conveyor leads off to (+ when it isn't a conveyor).
- **Shuttle arms** (`estimate` false). While a shuttle moves a load between its deck and a slot or buffer, `reach` follows that load across the aisle as the engine moves it; otherwise the arms are in. The engine doesn't time the arms' empty strokes, so they are back in at once after a put and start out at a pick.
- **Stacker forks** (`estimate` true). The engine times a pick or set-down as `handlingTime` seconds standing still; the forks go out in the first 40% (to 1.25 m towards a slot's side, 0.7 m to the P/D places), hold 20% and come back in the last 40%.
- **Workstation** (estimates). openflow3d times a pick as one block of `units × pickTime` and computes no joint angles at a station. Each unit's time is split into reach (35%), grip (15%), lift (15%) and place (35%). For joint angles, drive an arm from `openflow3d/kinematics` (docs/kinematics.md) through these phases.

```ts run
import { Timeline, equipmentPose } from 'openflow3d'; // Simulation and buildScenario are imported in the block below

// An invented dock: a truck backs up over 20 s, two pallets are unloaded a minute apart, and it leaves.
const scenario = {
  version: 1 as const,
  nodes: [
    { type: 'dock' as const, id: 'door', position: [0, 0, 0] as [number, number, number], mode: 'inbound' as const, interval: 1e6, capacity: 2, handlingTime: 60, maneuverTime: 20, output: 'out' },
    { type: 'sink' as const, id: 'out' },
  ],
};
const tl = new Timeline((sim: Simulation) => buildScenario(sim, scenario), { seed: 1 });
tl.seek(60);
console.log(equipmentPose(tl.sim, 'door')); // { kind: 'dock', phase: 'docked', truck: 1, doorOpen: 1, leveller: true }
tl.seek(10);
console.log(equipmentPose(tl.sim, 'door')?.kind); // 'dock': the door is still shut (doorOpen 0) while the truck backs up
```

The built-in 3D view doesn't draw these (its dock shutter and leveller lip switch with `docked`, and its forks stay at `carry.height`): drawing them would put this code in every page script, and some are at their size budget. A host that wants forks rising and doors opening reads `equipmentPose` each frame and moves its own model parts.

## Collision checks

`CollisionWorld` answers "would this hit anything?" for placement and clearance. It handles oriented boxes (heading and pitch), upright cylinders, points and segments, and it is deterministic, with no dynamics.

```ts run
import { CollisionWorld, Simulation, box, buildScenario, cylinder, simulationWorld, loadOverlaps } from 'openflow3d';

const world = new CollisionWorld();
world.add('table', box(1.2, 0.8, 0.9), { x: 0, y: 0, z: 0, yaw: Math.PI / 4 });
console.log(world.overlaps(cylinder(0.3, 1.75), { x: 0.5, y: 0, z: 0 })); // ['table']
world.pairs(); // overlapping pairs, in the order bodies were added

// An invented line: a belt into a station.
const sim = new Simulation({ seed: 1 });
buildScenario(sim, {
  version: 1,
  nodes: [
    { type: 'source', id: 'in', output: 'belt', interval: 5 },
    { type: 'track', id: 'belt', path: { start: [0, 0.8, 0], segments: [{ straight: 6 }] }, exits: ['pack'] },
    { type: 'station', id: 'pack', position: [6.6, 0.8, 0], processTime: 4, output: 'out' },
    { type: 'sink', id: 'out' },
  ],
});
sim.run(120);
const plant = simulationWorld(sim); // belts, tables, operators, pallet-cell posts and vehicle lanes as bodies, tagged by node id
console.log(plant.overlaps(cylinder(0.3, 1.75), { x: 3, y: 0, z: 0.4 }).length > 0); // true: a person there would stand in the belt
// simulationWorld(sim, { vehicles: { forklifts: { length: 3.4, width: 1.2 } } }): lane strips at a fleet's vehicle size
console.log(loadOverlaps(sim)); // pairs of loads that overlap right now: [] in a sound layout
```

## Crew (walking operators)

A `Crew` is a pool of people who walk to where work is and do it. Give stations
a `crew` instead of a dedicated operator, and fewer people than stations show
the real cost of shared staffing: operator waits at stations, and walking time.

```ts
const crew = new Crew(sim, { id: 'crew', home: vec3(10, 0, 6), size: 2, speed: 1.2 });
new Station(sim, { id: 'pack1', position: vec3(0, 0.8, 0), processTime: 30, crew, output });
crew.request({ at: vec3(4, 0, 9), work: 120, priority: 1 }); // any other manual task
```

- The nearest free person takes new work; a person who becomes free takes the
  highest-priority, then oldest, waiting task.
- `returnHome: true` sends a person with nothing to do back to `home`
  (default `false`: they wait where their last task ended). Someone walking
  home is still free: a new task turns them round from where they are.
- Walking is along aisles (`route: 'manhattan'`, x then z) or `'straight'`.
- Figures: `crew.utilisation()` (walking + working), `crew.walkShare()`,
  stats `<id>.walkTime`, `<id>.walkDistance`, `<id>.taskWait`, and
  `<station>.operatorWait`. Each person is `<id>/person/<i>` in
  `utilisationReport` and in utilisation KPIs.
- The `operator` model slot replaces the built-in figure.
- A task can have `via`, points to walk through on the way, and `then`, which gives
  the same person's next task. [Pick tours](operations.md#pick-areas) are made of these.
  `until` is for work whose end isn't known beforehand: it gets a function that ends the task, and `crew.due(person)` says when a break, the end of the shift or more urgent work is due. `crew.cancel(task)` takes back one that still waits.

### People factors

All optional; without them people work every hour at a constant pace.

```ts
new Crew(sim, {
  id: 'pickers', home, size: 6,
  shifts: [[6 * 3600, 14 * 3600], [14 * 3600, 22 * 3600]], // seconds of the day; people go off outside them
  breaks: { after: 2 * 3600, length: 15 * 60 },            // taken between tasks
  fatigue: 0.03,                                            // 3% slower per hour spent on tasks since the last break
  learning: { first: 1.6, halfLife: 25 },                   // new staff: 60% slower at first, the gap halving every 25 tasks
  skills: [['pick'], ['pick'], ['pick', 'pack']],           // per person, repeating
  walkGraph: { waypoints, lanes },                          // walk along marked walkways
});
new Station(sim, { id: 'pack1', position: vec3(0, 0.8, 0), processTime: 30, output, crew, crewSkill: 'pack' });
```

- `breaks` and `learning` need both their keys (a misspelt one, such as `afer`, warns and the missing key throws). `learning.first` is 1 to 10. `fatigue` is 0 to 1.
- `size` is at most 10 000 with `new Crew`, and at most 2 000 in a scenario file (`SCENARIO_LIMITS.maxCrew`, the same as vehicles in a fleet). Every person is simulated, so run time grows with the crew: one busy station for an hour took about 1–2 s with 2 000 people and about 7 s with 10 000 (measured on a laptop).
- `state` can be `break` or `off` as well as `idle`, `walking` and `working`.
- Metrics: counter `<id>.breaks`, stats `<id>.breakTime` and `<id>.offShift`.
- Utilisation counts all the time, so time off shift lowers it.
- Scenario files take the same fields on a crew node, and `crewSkill` on a station (with the lower `size` limit above). The validator names a misspelt key in `breaks` or `learning` (`nodes[0].breaks.afer: unknown key (did you mean "after"?)`).
- A shift whose start equals its end, also as a time of day (`[86400, 0]`), is rejected (it would have no length);
  use `[0, 86400]` or leave out `shifts` for round-the-clock work.
- `shifts: []` is rejected (it would mean no shifts, so always on), and so are
  shifts that cover the same time of day, such as `[[0, 7200], [3600, 9000]]`.
  Shifts may touch (`[[0, 28800], [28800, 57600]]`), and one may run past
  midnight (`[79200, 21600]`, 22:00 to 06:00).
- If the walk graph is in unconnected parts, a walk between parts goes in a
  straight line. `buildScenario` lists such graphs in `built.warnings`. A walk
  graph needs at least one waypoint.
- `fatigue` counts the time spent on tasks (walking to them and working)
  since the last break or the start of the shift. Idle time doesn't add to it.

### Near misses between people and vehicles

```ts
const safety = new ProximityMonitor(sim, { crews: [crew], fleets: [forklifts], radius: 1, laneWidth: 1.2 });
```

- Counts a near miss each time a person and a vehicle come within `radius`
  (centre to centre). Each one is recorded in `safety.events`, with its closest
  distance.
- Counts each time a person steps into a vehicle lane.
- Metrics: `safety.nearMiss`, `safety.laneEntries`, and stat
  `safety.closestApproach`.
- It only reads positions, so it never changes a run.
- Show near misses in the view with `nearMissMarkers` from `openflow3d/ai`
  (see [agents](agents.md)).
