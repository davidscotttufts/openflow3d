# Three stations along a line, each on a spur

[stations-along-line.json](stations-along-line.json): a 30 m conveyor with three
pack stations along it, at 10, 20 and 30 m. The line is **cut at each station**
(`main1`, `main2`, `main3`), and each cut has two exits: the station's spur and
the next piece of line.

```
in → main1 ─┬─ main2 ─┬─ main3 ── spur3 → pack3 ─┐
            └ spur1   └ spur2                     │
               ↓         ↓                        │
             pack1     pack2 ─────────────────────┴→ ship
```

- This is the pattern to use for "stations along a line". One long track with
  all three stations as its exits is wrong: every exit takes loads at the end
  of the track, so the stations would all be fed from x = 30 m, whatever their
  positions say. `openflow3d check` warns about it ("connected").
- Loads draw their `dest` from the three stations: each turns off at its own
  spur. With 180 cartons an hour at 45 s each, the stations are about 80% busy.
- The spurs turn 45° and back at a corner, and loads queue around it while a
  station is busy. Spacing is measured along the belt, so on a corner two
  boxes at the default 0.05 m gap can touch; the spurs use `"spacing": 0.15`
  so queued cartons stay apart. Do the same on any queue that bends.
- To add a station: cut the last piece again, add a spur and a station, and
  add it to the source's `dest` list.
- To send loads that no station takes to the end of the line, add a sink after
  the last piece and include it in `dest`.
