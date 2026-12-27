# Lifts that share traffic

[lift-groups.json](lift-groups.json): an invented plant with two lifts from an upper
conveyor at 4.8 m down to 0.8 m, and one sink. A source sends 360 totes an hour
along `main`, which splits to lift a (`to-a`) and on to lift b (`on`, `to-b`).

```
upper → main ─┬─ to-a → lift a (L2 → L1) → lift-a-low → join ─┐
              └─ on → to-b → lift b (L2 → L1) → lift-b-low ───┴→ ship
```

- Without `liftGroups`, every tote takes the way with the fewest hops: lift a is
  100% busy, lift b is never used, 222 are shipped and 115 arrivals are turned away.
- With the group `down` (`"members": ["lift-a.L2.in", "lift-b.L2.in"]`, rule
  `shortestQueue`), each tote is given the lift with the fewest totes on their way
  to it, waiting at it or riding it, at `main`'s end: 347 shipped, 2 turned away,
  lift a 90% busy and lift b 65%. `down.assigned` (351) is the sum of
  `down.assigned.lift-a.L2.in` (204) and `down.assigned.lift-b.L2.in` (147).
- `"rule": "nearest"` gives the run without the group; `"roundRobin"` takes the
  lifts in turn.
- Members can be lift levels (`"<lift>.L<k>.in"`) and aisle front lanes
  (`"<aisle>.F<k>.in"`), mixed. Change the heights, positions and the rate to your
  plant's; `openflow3d run lift-groups.json --limits` prints what each lift was
  given, what waits at it and how busy it is. See docs/equipment.md, "Lifts that
  share traffic".
- It runs the same with the CLI (`openflow3d run`, `openflow3d check`), the npm
  package, `openflow3d.js`, the worker scripts and built pages (`openflow3d build`).
