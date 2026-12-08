# Recirculating loop

[loop.json](loop.json): a loop made of two tracks, `loop-a` and `loop-b`. At the
end of `loop-a`, loads for `pack` turn into the spur; when the spur is full they
take `loop-b`, go round and try again.

```
in → infeed → loop-a ─┬─ spur → pack → done
                ↑     └─ loop-b ─┐
                └────────────────┘
```

- `"policy": "recirculate"` on `loop-a` is what sends a load round instead of
  waiting for room on the spur (the default, `"wait"`, holds the line).
- Each lap counts in `route.recirculated`; the KPI "Laps" shows it.
- `loop-b` ends where `loop-a` starts, as does `infeed`: two tracks feeding
  one is a merge.
- A sorter (`type: "sorter"`) is the equipment version of this pattern, with
  carriers and chutes (docs/equipment.md).
