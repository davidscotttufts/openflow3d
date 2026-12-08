# Divert by destination

[divert.json](divert.json): one line with two exits, `to-a` and `to-b`, leading
to the sinks `lane-a` and `lane-b`. Each load's `dest` picks the lane.

```
in → main ─┬─ to-a → lane-a
           └─ to-b → lane-b
```

- The source draws `dest` at random from `["lane-a", "lane-b"]`; give a real
  mix by repeating entries, or one source per product.
- `dest` may name any node: a sink, a station, a dock. The track picks the exit
  fewest hops from it.
- Arrivals here are every 12 s (`interval`), not random: use `rate` for Poisson
  arrivals, which bunch up and may now and then find no room.
- More lanes: add more exits (in priority order) and more tracks.
