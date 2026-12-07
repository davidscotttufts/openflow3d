# openflow3d

**Deterministic, interactive 3D material-flow simulation for the browser.**

openflow3d simulates conveyors, automated storage aisles, shuttles, lifts, workstations and the loads moving between them. It's built for digital twins, sales demos, training tools and sizing studies that run in a web page.

> **Status: v0.1, core engine.** The simulation engine is usable and tested. The three.js renderer (v0.2) and the React wrapper (v0.3) come next. See the [roadmap](ROADMAP.md).

## Why

- **Deterministic.** The same scenario and seed always give the same run. Demos repeat exactly, A/B comparisons are fair, and any moment can be rendered frame by frame for video.
- **Flow logic, not physics.** Loads follow conveyor paths and equipment rules, the way real material-handling controls behave.
- **No dependencies.** The core is plain TypeScript with no runtime dependencies. It runs in browsers, Node, workers and headless renderers.

## Install

The package isn't on npm yet. Until it is:

```sh
git clone https://github.com/davidscotttufts/openflow3d
cd openflow3d && npm install && npm run build
```

## A first simulation

```ts
import { Path, Simulation, Sink, Source, Station, vec3 } from 'openflow3d';

const sim = new Simulation({ seed: 1 });

const done = new Sink(sim, { id: 'done' });
const exit = sim.track({ id: 'exit', path: Path.line(vec3(6, 0, 0), vec3(9, 0, 0)) }).connect(done);
const pick = new Station(sim, { id: 'pick', position: vec3(6, 0, 0), processTime: 6, output: exit });
const feed = sim
  .track({ id: 'feed', path: Path.from(vec3(0, 0, -3)).straight(2).arc(1.5, 90).straight(1).build(), speed: 0.8 })
  .connect(pick);
new Source(sim, { id: 'arrivals', output: feed, interval: (s) => s.rng.exp(5) });

sim.run(3600); // one simulated hour

console.log(sim.metrics.count('pick.processed'), 'picks');
console.log(pick.utilisation(), 'utilisation');
sim.forEachLoad((load, pose) => {
  /* draw load at pose.x, pose.y, pose.z, rotated by pose.yaw */
});
```

`examples/headless.mjs` runs a fuller system: a storage aisle feeding two pick stations, with returning totes. Run it with `npm run build && node examples/headless.mjs`.

## Concepts

| Piece | What it does |
|---|---|
| `Simulation` | Fixed-step clock (default 20 ms), timed events, a seeded RNG, routing and metrics. Each step runs the events that are due, then the equipment, then conveyor movement. |
| `Path` | 3D polyline built from straights, arcs and climbs. `pointAt(s)` gives position and heading; `tangentAt(s)` gives direction. |
| `Track` | A conveyor segment. Loads move at the conveyor speed, queue without overlapping, and leave into one of its exits. |
| Routing | A load with a `dest` takes the exit closest to that node. With `policy: 'recirculate'`, a load whose exit is full takes another route that still reaches its destination, such as going round a loop. You can also supply a custom `router`. |
| `Source` / `Sink` | Create loads at intervals, and remove them while recording throughput and time in system. |
| `Station` | Holds up to `capacity` loads for their processing time, then releases them. Tracks utilisation. |
| `StorageAisle` | A rack on both sides of an aisle, with one shuttle per level, one or two lifts, in-rack buffers, and infeed and outfeed queues. Moves use acceleration-aware travel times. Call `retrieve(load)` or `retrieveWhere(fn)` to request loads out. |
| `Timeline` | Seekable playback: `seek(t)` steps forward, or rebuilds from the seed to go backward. Gives the same state for the same `t`, which frame-by-frame video rendering needs. |
| `Metrics` | Counters, rolling rates per hour, running statistics and utilisation. |

**Coordinates:** y is up, units are metres, and `yaw` is in radians from +x toward +z.

**Determinism rule:** inside a scenario, take every random number from `sim.rng` and never from `Math.random()` or the wall clock.

## Development

```sh
npm install
npm run check   # typecheck + tests + build
```

## Licence

[Apache-2.0](LICENSE)
