# Storage aisle with two lifts that work both ways

[storage-aisle-lifts-both.json](storage-aisle-lifts-both.json): the pick-station
aisle of [storage-aisle.json](storage-aisle.json), invented figures, made taller
(12 levels) with two slower lifts (1.5 m/s, 2 s to hand a tote over), so the lifts
are what limits it. Orders (600 an hour, one line each) release totes to `pick`;
picked totes ride `back` into the aisle and are stored again, so as many go in as
come out.

```
aisle → out → pick → back → aisle
```

- `"liftRoles": "both"`: each lift stores and retrieves, taking the oldest waiting
  job (a tie goes to the retrieval); of two idle lifts the one nearer the job goes.
  A lift that has just set a tote down on a level often takes one out of the rack
  on its way back down instead of returning empty.
- With `"liftRoles": "split"` (the default) lift 0 only stores and lift 1 only
  retrieves. The same run then picks 453 lines an hour against 492 with `"both"`;
  both lifts are busy over 90% of the time either way, and demand is above what
  either can do, so the open orders grow.
- See docs/equipment.md, "Lifts that work both ways".
