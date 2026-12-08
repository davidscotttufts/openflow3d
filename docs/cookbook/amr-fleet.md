# AMR fleet between two points

[amr-fleet.json](amr-fleet.json): a belt ends at the fleet's pickup `pickup`
(waypoint `a`); two AMRs carry each load over a square of two-way lanes to the
drop-off `drop` (waypoint `c`), which hands it to the sink `ship`.

```
in → belt → pickup (a) ═ AMRs ═ drop (c) → ship
```

- A fleet's pickups are nodes that tracks lead into: list the pickup's id as
  the track's exit, and end the track next to the pickup's waypoint.
- Lanes are two-way unless marked `"one-way"`; vehicles take the shortest path.
- `homes` says where the vehicles start.
- A pickup no vehicle can reach counts in `<fleet>.unreachable`, which
  `check` reports as a failure.
- KPIs: deliveries per hour, `<fleet>.moves`, fleet utilisation.
