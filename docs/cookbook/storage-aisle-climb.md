# Storage aisle with climbing shuttles, two per band

[storage-aisle-climb.json](storage-aisle-climb.json): the invented aisle of
[storage-aisle-bands.json](storage-aisle-bands.json) (8 levels, one lift, a pick station
taking 200 orders an hour) with two bands of four levels and two shuttles in each
(`"shuttle": { "levels": 4, "perBand": 2, "change": "climb", "climbSpeed": 1, "climbAccel": 1, "changeTime": 3 }`).

- A shuttle with nothing to do on its level climbs the rack where it stands to a level
  of its band with work (a trapezoid at 1 m/s and 1 m/s², then 3 s to latch on). It
  needs no lift, so the lift only carries loads.
- No two shuttles are ever on one level: each holds a lock on its level and on every
  level it climbs past, so the two in a band never pass each other.
- `openflow3d run storage-aisle-climb.json --limits` prints what limits the aisle, the
  level changes and the rates per level and per shuttle. With these invented figures:

  | Shuttle | Lines / h | Limited by |
  |---|---:|---|
  | `{ "levels": 2, "changeTime": 5 }` (riding the lift) | 149 | lifts, 84% (40% of the run moving shuttles) |
  | `{ "levels": 4, "change": "climb", ... }` (one per band) | 159 | shuttles, 73% |
  | this file (two per band) | 159 | work: shuttles 48% busy |

- Try `"perBand": 4` (a shuttle on every level again, as storage-aisle.json) or a slower
  climb (`"climbSpeed": 0.5`). With `recordEnergy` (or `openflow3d energy`) each metre
  climbed upwards costs `energy.shuttle.perMetreUp`, 1,200 J by default. See
  docs/equipment.md, "Shuttles that serve several levels".
- Run it with the CLI (`openflow3d run`, `openflow3d check`), or make a page of it
  (`openflow3d build`): each shuttle is drawn, climbing the rack between levels.
