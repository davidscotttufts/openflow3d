# Coming from SimPy

[SimPy](https://simpy.readthedocs.io) is a general discrete-event library: you
write processes as generators and model everything else yourself. openflow3d is
narrower — material flow — and gives you the equipment, the routing and the 3D
view ready-made, in TypeScript, in the browser.

| SimPy | openflow3d |
|---|---|
| `env = simpy.Environment()` | `const sim = new Simulation({ seed })` — seeded, so runs repeat exactly |
| `env.run(until=3600)` | `sim.run(3600)` or `sim.advanceTo(t)`; `Timeline` for seeking back and forth |
| `env.timeout(d)` in a process | `sim.schedule(d, fn)`; most timing lives inside equipment (`processTime`, speeds, accelerations) |
| `simpy.Resource(env, capacity=2)` | `Station` (`capacity`, `processTime`), `Workstation` (source + order ports), vehicles in a `Fleet` |
| `simpy.Store` / `Container` | conveyors (`Track`) hold loads in order with real spacing; `StorageAisle` slots; station buffers |
| A process moving an item between resources | Equipment hands loads over: `track.connect(next)`; a `router` picks the exit |
| `random.expovariate(1/8)` | `s.rng.exp(8)` (mean 8), `s.rng.next()`; distributions in scenario JSON (`{ "exp": 8 }`, `{ "uniform": [a, b] }`) |
| Your own counters and lists | `sim.metrics`: counters, rates per hour, means; `utilisation()`; `utilisationReport(sim)` |
| Replications with different seeds | `replicateScenario` (mean and confidence interval), `ScenarioPool.replicate` (in parallel), `capacitySweep({ seeds })` |
| Plotting afterwards (matplotlib) | Live 3D (`FlowView`), heat maps, bottleneck callouts, KPI panels and `CapacityCurve` |

## A SimPy model, ported

```python
# SimPy: totes arrive every ~8 s and wait for one of two pickers (20–40 s each).
def tote(env, pickers):
    with pickers.request() as req:
        yield req
        yield env.timeout(random.uniform(20, 40))

def arrivals(env, pickers):
    while True:
        yield env.timeout(random.expovariate(1 / 8))
        env.process(tote(env, pickers))

env = simpy.Environment(); pickers = simpy.Resource(env, capacity=2)
env.process(arrivals(env, pickers)); env.run(until=3600)
```

```ts run
// openflow3d: the same system, with a conveyor in front of the pickers.
import { Path, Simulation, Sink, Source, Station, vec3 } from 'openflow3d';

const sim = new Simulation({ seed: 1 });
const done = new Sink(sim, { id: 'done' });
const pick = new Station(sim, { id: 'pick', position: vec3(4, 0.8, 0), capacity: 2, processTime: (_l, s) => 20 + s.rng.next() * 20, output: done });
const feed = sim.track({ id: 'feed', path: Path.line(vec3(0, 0.8, 0), vec3(3.4, 0.8, 0)) }).connect(pick);
new Source(sim, { id: 'arrivals', output: feed, interval: (s) => s.rng.exp(8) });
sim.run(3600);
console.log(pick.utilisation(), sim.metrics.count('done.consumed'), sim.metrics.count('arrivals.blocked'));
// 0.999, 241 done, 215 blocked (seeds 1–5: 237–244 done, 148–224 blocked):
// two pickers at 30 s (240 an hour) can't keep up with 450 totes an hour
```

The difference: totes now take up space. A full conveyor blocks the one before
it, which is usually what limits a real warehouse, and you can watch it happen
in 3D with one more line (`new FlowView({ container, source: sim })`).

Arrivals behave differently too. In SimPy every tote joins an unbounded queue at
the resource. Here a `Source` puts each tote on its conveyor; when the
conveyor has no room at its start, that tote waits at the source, and arrivals
that come while it waits are **dropped** and counted in `<source id>.blocked`
(`sim.metrics.count('arrivals.blocked')` above). So when the line can't keep up,
the extra demand shows up as blocked arrivals rather than as an ever-growing
queue; give the source a longer conveyor, or compare `arrivals.blocked` against
the arrivals offered, to see how much demand was turned away.
