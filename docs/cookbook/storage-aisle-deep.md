# Storage aisle three loads deep

[storage-aisle-deep.json](storage-aisle-deep.json): the invented aisle of
[storage-aisle.json](storage-aisle.json) with racks three loads deep (`"depth": 3`), loads moved
aside to the nearest free place (`"rehandleTo": "nearest"`) and 1.5 s more per position deeper at
each end of a move (`"shuttle": { "deepTime": 1.5 }`). Orders (200 an hour) release totes to one
pick station; picked totes come back and are stored again.

- To take out a tote with others in front of it, the shuttle first moves those, front first, one
  trip each. The KPI "Loads moved aside" counts them (`aisle.relocations`, with the loads pushed
  back to make room), and `openflow3d run --json` adds `aisle.rehandleTime` (shuttle seconds spent
  on them) and `aisle.rehandlesPerRetrieval`.
- New totes never take a level's last two free places, so the totes in front of the deepest one
  always have somewhere to go.
- Try `"rehandleTo": "first"` (the default: the first free place from the front of the aisle),
  `"placement": "same-sku"` (one SKU per lane), `"depth": 2` or `"depth": 5`. See
  docs/equipment.md, "Racks more than one load deep".
- Run it with the CLI (`openflow3d run`, `openflow3d check`), or make a page of it
  (`openflow3d build`): the racks are drawn three deep.
