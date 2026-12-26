# Two pick stations on a through lane

[pass-through.json](pass-through.json): the order line goes on only through
each station's own lanes. A tote for the second station goes through the
first, whose picker leaves it alone; there is no bypass.

```
orders-in → in → ws1.order → mid → ws2.order → ship
stock1 → s1 → ws1.source     stock2 → s2 → ws2.source
```

- Both workstations have `"passThrough": true`. A load that enters a port is
  worked on only when its `dest` is that workstation, that port, or not set
  (the stock totes have none). Any other load passes to the port's output with
  no pick, holding a place at the port while it waits for room.
- Order totes draw `dest` from `ws1.order` and `ws2.order`. A tote for `ws2`
  passes `ws1`; a tote `ws1` finished goes on by `mid` with its `dest` still
  `ws1.order`, so it passes `ws2` and ships. Every shipped tote was picked into
  once, at the station it was bound for. Over one hour (seed 1): 43 shipped,
  26 orders at `ws1` and 23 at `ws2`, with `ws1.passed` and `ws2.passed`
  counting the totes that went through.
- Without `passThrough`, `ws1` picks into every tote, those for `ws2` too; and
  if `ws1` has no stock, the first tote for `ws2` waits at `ws1` for ever.
- A passing load takes the port's place, so one station's queue holds up the
  totes for the next: the line is only as fast as its busiest station. The
  12 m infeed gives the order totes room to wait.
- Combine it with a [route](order-stops.md):
  `"route": [["ws1.order", "ws2.order"], "ship"]` makes a tote picked at `ws1`
  bound for `ship`, so it passes `ws2` the same way, and the stop counters
  tell how many finished each stop.

See "Workstations on a through lane" in [equipment.md](../equipment.md#workstations-on-a-through-lane).
