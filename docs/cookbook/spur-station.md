# Spur to a station

[spur-station.json](spur-station.json): a 20 m main line cut in two at x = 10 m.
At the cut, `main1` has two exits, `spur` and `main2`; the spur turns off to the
`pack` station, the rest of the line goes on to `ship`.

```
in → main1 ─┬─ main2 → ship
            └─ spur → pack → packed
```

- Loads draw `dest` from `["pack", "ship"]`: each takes the exit that leads to
  its destination (`spur` reaches `pack`; only `main2` reaches `ship`).
- The station sits 0.6 m past the spur's end, where the spur hands loads over.
- Change the share by listing a destination more than once
  (`["pack", "ship", "ship"]`), or give the source a single `dest`.
- Without destinations, loads would all take the first exit that is up, so
  the station would get everything: route by `dest`.
