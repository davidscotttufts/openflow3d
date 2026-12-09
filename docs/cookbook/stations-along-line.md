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
  spur. 180 cartons an hour split three ways is 60 an hour per station; at
  45 s each that is 2700 s of work an hour, so the stations are about 75% busy
  on average (over one hour, seeds 1–3: 67–89% each).
- The spurs turn 45° and back at a corner, and loads queue around it while a
  station is busy. A track keeps its `spacing` (default 0.05 m) as a real clear
  gap on bends too (`curveSpacing`, on by default), so queued cartons stay
  apart on the corner with no extra spacing. `"curveSpacing": false` on a track
  measures the gap along the belt only, and boxes then touch on corners.
- To add a station: cut the last piece again, add a spur and a station, and
  add it to the source's `dest` list.
- To send loads that no station takes to the end of the line, add a sink after
  the last piece and include it in `dest`.
