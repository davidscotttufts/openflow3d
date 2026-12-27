# Storage aisle with front lanes at three heights

[storage-aisle-lanes.json](storage-aisle-lanes.json): an invented shuttle aisle, 10
levels, two lifts, with three in lanes (F1–F3) and three out lanes (F4–F6) at 0.8,
2.8 and 4.8 m. Orders (300 an hour) release totes to two pick stations, one on the
low lanes and one on the middle lanes; picked totes come back to F1 and F2 and are
stored again. A crossdock source sends totes for `ship` in at the top lane, F3:
the in lift carries them across to F6, which leads to `ship`, and they leave
without being stored.

```
pick-low  ← F4 (0.8 m)   F1 (0.8 m) ← pick-low
pick-mid  ← F5 (2.8 m)   F2 (2.8 m) ← pick-mid
ship      ← F6 (4.8 m)   F3 (4.8 m) ← crossdock   (F3 → F6: passes through)
```

- Each lane is `{ height, role, output? }`; tracks feed `"aisle.F<k>.in"`. The in
  lift serves the in lanes and the out lift the out lanes (`lift: k` names one).
- A retrieved tote leaves at the out lane nearest its destination; a tote whose
  destination another lane leads to passes through (`aisle.passThrough`,
  `aisle.passThrough.F3-F6`).
- Change the heights to your plant's conveyor levels; keep two lanes on one side
  at least 0.3 m apart. See docs/equipment.md, "Front lanes at several heights".
- Run it with the CLI (`openflow3d run`, `openflow3d check`), or make a page of it
  (`openflow3d build`): the lanes are drawn at their heights.
