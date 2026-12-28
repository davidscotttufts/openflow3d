# Scenario cookbook

Small, valid scenario files for the layouts that come up again and again. Copy
the one closest to your plant, change ids, positions, rates and times, and
check it:

```sh
npx openflow3d check docs/cookbook/spur-station.json    # validate, run, sanity-check
npx openflow3d run docs/cookbook/spur-station.json      # KPIs
npx openflow3d build docs/cookbook/spur-station.json -o spur.html
```

Every file here passes `openflow3d check` with no failures (a test runs them
all). Each has a short page saying when to use it and what to change.

| Pattern | File | Use it for |
|---|---|---|
| [Spur to a station](spur-station.md) | [spur-station.json](spur-station.json) | A station beside a main line: loads for it turn off, the rest go on |
| [Merge](merge.md) | [merge.json](merge.json) | Two feeds joining one line |
| [Divert](divert.md) | [divert.json](divert.json) | One line splitting into lanes by destination |
| [Recirculating loop](loop.md) | [loop.json](loop.json) | Loads that find their spur full go round again |
| [Storage aisle](storage-aisle.md) | [storage-aisle.json](storage-aisle.json) | A shuttle aisle feeding a pick station, orders released from stock |
| [Storage aisle with front lanes](storage-aisle-lanes.md) | [storage-aisle-lanes.json](storage-aisle-lanes.json) | An aisle fed and emptied at three heights, with loads passing between lanes unstored |
| [Storage aisle with a shuttle per two levels](storage-aisle-bands.md) | [storage-aisle-bands.json](storage-aisle-bands.json) | The pick-station aisle with 8 levels, each shuttle serving two and changing level by the lift |
| [Storage aisle with climbing shuttles, two per band](storage-aisle-climb.md) | [storage-aisle-climb.json](storage-aisle-climb.json) | The pick-station aisle with two bands of four levels, two shuttles in each climbing the rack, never two on one level |
| [Storage aisle three loads deep](storage-aisle-deep.md) | [storage-aisle-deep.json](storage-aisle-deep.json) | The pick-station aisle with racks three loads deep, the loads in front moved aside to the nearest free place |
| [Storage aisle with two lifts that work both ways](storage-aisle-lifts-both.md) | [storage-aisle-lifts-both.json](storage-aisle-lifts-both.json) | The pick-station aisle, taller, with two lifts that each store and retrieve, the oldest job first |
| [AMR fleet](amr-fleet.md) | [amr-fleet.json](amr-fleet.json) | Mobile robots carrying loads from a conveyor end to a drop point |
| [Dock](dock.md) | [dock.json](dock.json) | Inbound trucks unloaded onto a conveyor that loads outbound trucks |
| [Crew and stations](crew-stations.md) | [crew-stations.json](crew-stations.json) | Fewer people than stations: one operator walking between two |
| [Stations along a line](stations-along-line.md) | [stations-along-line.json](stations-along-line.json) | Several stations along one conveyor, each on its own spur |
| [Order totes with two stops](order-stops.md) | [order-stops.json](order-stops.json) | A load that visits a pick station, then the way out (`route`) |
| [Stations on a through lane](pass-through.md) | [pass-through.json](pass-through.json) | Pick stations in a row on one lane, totes for the next passing through (`passThrough`) |
| [Lifts that share traffic](lift-groups.md) | [lift-groups.json](lift-groups.json) | Two lifts down to the same floor, loads spread between them by a rule instead of all taking the nearest |

Stacker cranes, cube-grid storage and tugger trains (`openflow3d/equipment-extra`, experimental) have their examples in [examples/equipment-extra/](../../examples/equipment-extra/), described in [equipment-extra.md](../equipment-extra.md).

Not a scenario: [delivery/](delivery/make-plan.mjs) holds an invented
multi-stop delivery load plan (`plan.json`, `plan.csv`) and the seeded script
that writes it, for `openflow3d deliver` (see [delivery routes](../delivery.md)).

## Rules that every pattern follows

- **Units:** metres, seconds, rates per hour; y is up, so conveyors usually run
  at `y = 0.8` (the dock's belt is at 0.15, near the floor) and floor equipment
  at `y = 0`.
- **A track hands loads on at its end.** Everything in `exits` takes loads at
  the end of the track's path, so put a station (or the start of the next
  track) there. A station 10 m along a 40 m line is not connected to it: cut
  the line at the station and add a spur (see
  [stations along a line](stations-along-line.md)). `openflow3d check` warns
  ("connected") when a fed station is more than 3 m from the track's end.
- **Routing:** a load with a `dest` takes the exit fewest hops from it; a load
  without one takes the first exit that is up. If nothing leads from where a
  load enters to its `dest` (on any track, single-exit ones included), `check`
  fails ("reachable"). It names the track or fleet that had no way on, or, when
  the run never sent a load that way, the source, its entry and the destination.
- **KPIs:** give every scenario some (`rate`, `count`, `mean`, `utilisation`);
  `check` warns when there are none.
- **Check the counters, not just the KPIs:** `openflow3d run --json` lists every
  counter above zero (`*.blocked`, `*.unreachable`, `<station>.processed`); one
  that is missing is 0. Statistics (`*.timeInSystem`, `*.fill`) are under `stats`.
