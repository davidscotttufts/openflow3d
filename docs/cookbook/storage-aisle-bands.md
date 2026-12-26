# Storage aisle with a shuttle per two levels

[storage-aisle-bands.json](storage-aisle-bands.json): the invented aisle of
[storage-aisle.json](storage-aisle.json) with 8 levels and 4 shuttles, each serving two
adjacent levels (`"shuttle": { "levels": 2, "changeTime": 5 }`). Orders (200 an hour)
release totes to one pick station; picked totes come back and are stored again.

- A shuttle with nothing to do on its level and work on the other level of its band
  rides the aisle's one lift there: 5 s to get on, the lift's trip, 5 s to get off.
  Loads and shuttles share that lift.
- `openflow3d run storage-aisle-bands.json --limits` shows what that costs: the lift
  limits the aisle, and part of its time goes to moving shuttles (the level changes
  and their share of the run are printed). Per level the rates are half the per-shuttle
  rates.
- Try `"levels": 1` (a shuttle per level, as storage-aisle.json) or `"bands": [[0, 3], [4, 7]]`,
  or a second lift (`"lifts": 2`). See docs/equipment.md, "Shuttles that serve several
  levels".
- Run it with the CLI (`openflow3d run`, `openflow3d check`), or make a page of it
  (`openflow3d build`): each shuttle is drawn, riding the lift between levels.
