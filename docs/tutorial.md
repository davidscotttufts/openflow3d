# A conveyor line in 5 minutes

This builds the [starter](../examples/starter/) step by step: a conveyor line
with three pick stations, in 3D, with its bottleneck labelled. Open it in your
browser with nothing to install:
[Open in StackBlitz](https://stackblitz.com/github/davidscotttufts/openflow3d/tree/main/examples/starter?file=src/main.ts).

## 1. A simulation

```ts run
import { Path, type Router, Simulation, Sink, Source, Station, vec3 } from 'openflow3d';
const sim = new Simulation({ seed: 1 });
```

The seed makes the run repeatable: the same code and seed always give the same
run, frame for frame.

## 2. Stations and where totes go after them

```ts run
const H = 0.8; // conveyor height
const done = new Sink(sim, { id: 'done' });
const stations = [3, 6, 9].map((x, i) =>
  new Station(sim, {
    id: `pick${i + 1}`,
    position: vec3(x, H, 2.2),
    processTime: (_load, s) => 20 + s.rng.next() * 20, // 20–40 s
    output: sim.track({ id: `out${i + 1}`, path: Path.line(vec3(x, H, 2.9), vec3(x, H, 5)) }).connect(done),
  }),
);
```

A `Station` holds a tote for its process time, then hands it to its `output`.
A `Sink` takes totes out of the system and counts them in the counter `done.consumed` (read it with `sim.metrics.count('done.consumed')`).

## 3. The main line and its spurs

Conveyors (`Track`s) hand loads over at their ends. To pass three stations, cut
the main line at each one; at each cut a tote turns into the spur if its
station has room, or carries on:

```ts run
const xs = [3, 6, 9];
const spurs = xs.map((x, i) => sim.track({ id: `spur${i + 1}`, path: Path.line(vec3(x, H, 0), vec3(x, H, 1.6)) }).connect(stations[i]!));
const prefersSpur: Router = (load, track) => track.exits.find((e) => e.canAccept(load)) ?? null;
const segments = xs.map((x, i) =>
  sim.track({ id: `main${i + 1}`, path: Path.line(vec3(i ? xs[i - 1] : 0, H, 0), vec3(x, H, 0)), speed: 0.6, router: prefersSpur }),
);
segments.forEach((seg, i) => seg.connect(spurs[i]!, ...(segments[i + 1] ? [segments[i + 1]!] : [])));
```

A `router` (type `Router`) decides which exit a load takes at the end of a track; returning
`null` makes it wait there. `prefersSpur` takes the spur when its station has
room, else the next piece of line. Without a router, a load with no `dest`
takes the first exit that is up, and waits there when it is full: every tote
would queue for `spur1`.

## 4. Arrivals

```ts run
new Source(sim, { id: 'arrivals', output: segments[0]!, interval: (s) => s.rng.exp(8) });
```

A tote every 8 seconds on average (exponential gaps, like real arrivals).

## 5. Show it

<!-- ts-prelude
import type { Simulation } from 'openflow3d';
declare const sim: Simulation; // built above
-->

```ts
import { FlowView } from 'openflow3d/three';
const view = new FlowView({ container: document.getElementById('app')!, source: sim, speed: 5, bottlenecks: { threshold: 0.8 } });
```

The view draws the equipment from the simulation itself. Click a tote to follow
it; drag to orbit; press `2` for the plan view (`1` orbit, `3` ride, `4` walk).
`bottlenecks` labels the busiest stations and fullest conveyors (up to three by
default) while their moving average is 80% busy or full or more.

## 6. Ask "what if?"

- A tote every 8 s is 450 an hour, but three stations at 30 s on average
  can pick only 360 between them. Run it headless for an hour
  (`sim.run(3600)`): about 350 totes are picked, every station is 92–100%
  busy, and about 50–100 arrivals are turned away (`arrivals.blocked`; 60–90
  over seeds 1–3). Why is `pick1` the busiest?
- A fourth station at x = 12: throughput rises to about 410–460 an hour and
  turned-away arrivals fall to about 10 (seeds 1–3).
- Arrivals every 5 s (`rng.exp(5)`) instead: throughput stays near 355 an
  hour, and the extra demand only adds to `arrivals.blocked` (about 350).
- Run it headless and size it properly: see [Capacity sweeps](capacity.md).

Next: [Equipment](equipment.md) for storage aisles, shuttles, lifts, sorters
and AMR fleets, or [Scenarios](../README.md#scenarios-and-what-ifs) to describe
a layout in JSON. The [scenario cookbook](cookbook/README.md) has this layout
(stations on spurs along a line) and others as JSON files ready to copy.
