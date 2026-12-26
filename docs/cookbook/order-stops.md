# Order totes with two stops

[order-stops.json](order-stops.json): order totes come in, each goes to one of
two pick stations, is picked into once, and leaves at the way out. Stock totes
come to each station's source port on their own lanes.

```
orders-in → in → a ──→ b ──→ c ──────→ ship
                 ↓     ↓                ↑
                d1    d2                │
                 ↓     ↓                │
         ws1.order    ws2.order         │
                 ↓     ↓                │
                r1    r2                │
                 ↓     ↓                │
                e1 ──→ e2 ──────────────┘
                       └─→ back → a
```

- Each order tote has a **route** of two stops instead of a `dest`:
  `"route": [["ws1.order", "ws2.order"], "ship"]`. The first stop is drawn from
  the two order ports when the tote is made; the second is the way out. When
  the order is complete at its station, the tote's `dest` moves on to `ship`
  before it leaves, so at `e2` it turns to the sink, not round the ring.
- With a plain `dest` of the two order ports, a tote is picked into and then
  heads for the same port again, for ever (none shipped); with `"dest": "ship"`
  it goes straight out (none picked). The route makes it one load that visits
  both.
- The counters show it: `orders-in.stop1` is `ws1.orders + ws2.orders`, and
  `orders-in.stop2` is `ship.consumed`. The stats `orders-in.leg1`,
  `orders-in.at1` and `orders-in.leg2` give the time to the station, at it,
  and from it to the way out. Over one hour (seed 1): 54 shipped, 26 picked at
  `ws1`, 30 at `ws2`, each picked into once.
- The stations finish an order with one pick (the totes carry no
  `data.need`), and a stock tote that no order there needs leaves at once and
  is removed (no `sourceOutput`). Stock is what limits this plant.
- To add a station: add a spur and a workstation, and add its order port to
  the first stop. To send totes to a second station after the first, add a
  stop: `[["ws1.order", "ws2.order"], "pack", "ship"]`.

See "Loads with stops in sequence" in [equipment.md](../equipment.md#loads-with-stops-in-sequence).
