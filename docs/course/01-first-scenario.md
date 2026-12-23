# Lesson 1: A first scenario

**Goal:** run a scenario file headless and read its KPIs and counters.

A scenario is JSON: nodes (sources, conveyors, stations, sinks), how loads
arrive, and the KPIs to report. The [cookbook](../cookbook/README.md) has small
ones to start from. This lesson uses [spur-station.json](../cookbook/spur-station.json):
cartons on a main line, half of them turning off to a pack station.

## Run it

```ts run
import { runScenario } from 'openflow3d';

// The blocks run from the repository's root, so they can read the cookbook.
const mod = (m: string) => import(m) as Promise<any>;
const { readFileSync } = await mod('node:fs');
const cookbook = (name: string) => JSON.parse(readFileSync(`docs/cookbook/${name}.json`, 'utf8'));

const spur = cookbook('spur-station');
const { sim, built } = runScenario(spur); // the file's own seed (1) and duration (3600 s)
for (const k of built.kpis) console.log(k.name, k.value(sim));
// Shipped / h 93 · Packed / h 94 · Pack busy 0.66
console.log(sim.metrics.count('pack.processed'), sim.metrics.count('ship.consumed'));
if (sim.metrics.count('pack.processed') !== 94) throw new Error('expected 94 cartons packed');
```

The same from the command line: `npx openflow3d run docs/cookbook/spur-station.json`
(add `--json` to see every counter). The same scenario, seed and duration always
give the same figures, on any machine.

## The smallest line, written in code

```ts run
const line = {
  version: 1,
  nodes: [
    { type: 'source', id: 'in', output: 'belt', interval: 20 },
    { type: 'track', id: 'belt', path: { start: [0, 0.8, 0], segments: [{ straight: 6 }] }, exits: ['pack'] },
    { type: 'station', id: 'pack', position: [7, 0.8, 0], processTime: 15, output: 'out' },
    { type: 'sink', id: 'out' },
  ],
  kpis: [{ name: 'Packed', count: 'out.consumed' }],
};
const small = runScenario(line, { seed: 1, duration: 600 });
console.log(small.built.kpis[0]!.value(small.sim)); // 29
if (small.built.kpis[0]!.value(small.sim) !== 29) throw new Error('expected 29');
```

A load every 20 s for 600 s is 30 arrivals; the last one is still on the belt
or at the station when the run stops.

## Exercise

In `spur-station.json`, the source sends 180 cartons an hour (`rate`). Raise it
to 240 and run seed 1 for an hour. How many cartons an hour are packed?

<details>
<summary>Answer</summary>

**128 packed an hour**, and the pack station is busy 88% of the time (it was 66%).
Check it by running the edit:

```ts run
const busier = cookbook('spur-station');
busier.nodes.find((n: { id: string }) => n.id === 'in').rate = 240;
const b = runScenario(busier);
console.log(b.built.kpis.map((k) => `${k.name} ${k.value(b.sim).toFixed(2)}`).join(', '));
if (b.sim.metrics.count('packed.consumed') !== 128) throw new Error('expected 128');
```

</details>

Read more: [scenarios and what-ifs](../../README.md#scenarios-and-what-ifs),
the [cookbook's rules](../cookbook/README.md#rules-that-every-pattern-follows),
and the [5-minute tutorial](../tutorial.md) for building a line in code.

Next: [Lesson 2: Validation and checks](02-validate-and-check.md)
