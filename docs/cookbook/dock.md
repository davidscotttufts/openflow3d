# Inbound and outbound dock

[dock.json](dock.json): an inbound truck every 30 minutes brings 20 pallets;
they are unloaded onto `belt`, which feeds the outbound door. Outbound trucks
arrive every 20 minutes and leave when full (20 pallets) or after 30 minutes.

```
in-dock → belt → out-dock
```

- Trucks back up to a door along the dock's −x direction: `yaw` turns that
  out of the building (the outbound door has `yaw: 180`, so its trucks stand
  to the east).
- Loads that leave on a truck are counted by the dock (`<dock>.loads`,
  `<dock>.trucks`), not by a sink; `<dock>.fill` is a statistic, each
  departing truck's fill from 0 to 1.
- With forklifts between the doors, put a fleet pickup and drop-off in between
  (see [AMR fleet](amr-fleet.md) and examples/scenarios/distribution-centre.json).
