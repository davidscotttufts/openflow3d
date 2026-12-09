# Two stations, one walking operator

[crew-stations.json](crew-stations.json): loads go to `pack1` or `pack2`, each at
the end of its own feed. Neither station has its own operator: both name the
crew `crew` (one person), who walks to whichever station has work.

```
in → main ─┬─ feed1 → pack1 ─┐
           └─ feed2 → pack2 ─┴→ done
        crew: 1 person, home between the stations
```

- `"crew": "crew"` on a station replaces its dedicated operator.
- Station utilisation then includes waiting for the person and the walk; the
  time from asking until the operator arrives (wait and walk together) is the
  statistic `<station>.operatorWait`.
- Try `"size": 2`, shifts, breaks or skills on the crew (docs/equipment.md).
