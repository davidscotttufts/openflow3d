# Storage aisle and a pick station

[storage-aisle.json](storage-aisle.json): a shuttle aisle filled to 80% with totes
of 60 SKUs. Orders (150 an hour, one line each) release totes from the aisle to
the `pick` station; after picking they ride `back` into the aisle and are
stored again.

```
aisle → out → pick → back → aisle
         (orders release totes from the aisle to pick)
```

- The aisle's front is at its `position`. Its outfeed queue runs from x = −0.8
  towards −x at z = +0.4, and its infeed queue the same at z = −0.4 (in the
  aisle's frame), so `out` starts at [-2.6, 0.8, 0.4] heading −x, and `back`
  ends at [-2.6, 0.8, -0.4] heading +x into the aisle.
- `demand` makes the orders; `release.wip` is how many totes each station may
  have sent to it and not yet picked (on the way or at the station).
- KPIs: `release.lines` (lines picked), `orders.completed`, station
  utilisation. See examples/scenarios/goods-to-person.json for a full
  three-station loop.
