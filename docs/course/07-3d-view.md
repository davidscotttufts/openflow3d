# Lesson 7: The 3D view

**Goal:** see a scenario in 3D, and know where the colours and labels come from.

The view (`FlowView` in `openflow3d/three`) draws the equipment from the
simulation itself and moves the loads as the simulation runs: there is no
separate 3D model to keep in step. Everything it colours or labels is a figure
you can also read headless, which is what this lesson does (a page needs a
browser; the blocks here run in Node).

## A page with nothing to install

```sh
npx openflow3d build docs/cookbook/stations-along-line.json -o line.html
```

`line.html` is one offline file: open it, drag to orbit, click a carton to
follow it, press `2` for the plan view. In your own page:

<!-- ts-prelude
import type { ScenarioSpec } from 'openflow3d';
declare const scenario: ScenarioSpec;
-->

```ts
import { Simulation, buildScenario } from 'openflow3d';
import { FlowView } from 'openflow3d/three';

const sim = new Simulation({ seed: 1 });
buildScenario(sim, scenario);
const view = new FlowView({ container: document.getElementById('app')!, source: sim, speed: 5, bottlenecks: { threshold: 0.8 } });
view.setHeat('utilisation'); // colour stations by how busy they are
```

## What the heat map shows

The heat map and the bottleneck labels read `monitor(sim)`: moving averages of
each station's utilisation and each conveyor's congestion, sampled every 5 s.

```ts run
import { Simulation, buildScenario, monitor } from 'openflow3d';

const mod = (m: string) => import(m) as Promise<any>;
const { readFileSync } = await mod('node:fs');
const cookbook = (name: string) => JSON.parse(readFileSync(`docs/cookbook/${name}.json`, 'utf8'));

const sim = new Simulation({ seed: 1 });
buildScenario(sim, cookbook('stations-along-line'));
const m = monitor(sim); // start it before the run
sim.run(1800);
const heat = [...m.heat('utilisation'), ...m.heat('congestion')].sort((a, b) => b[1] - a[1]);
console.log(heat.slice(0, 4).map(([id, v]) => `${id} ${v.toFixed(2)}`).join(', '));
// pack2 0.83, pack3 0.76, pack1 0.46, …
if (heat[0]?.[0] !== 'pack2') throw new Error('expected pack2 to be the busiest at 30 minutes');
```

`bottlenecks: { threshold: 0.8 }` labels up to three parts (by default) whose
moving average (utilisation for stations, congestion for conveyors) is at or
above 0.8 at that moment, busiest first.

## Exercise

At the 30-minute mark of seed 1, which stations would the view label with
`bottlenecks: { threshold: 0.8 }`?

<details>
<summary>Answer</summary>

**Only `pack2`** (0.83). `pack3` is at 0.76, under the threshold, and no
conveyor is that congested. Over the whole two hours pack2 is busy 0.90 (lesson 4's
table): the moving average follows the moment, the KPI the whole run. Check it:

```ts run
const labelled = heat.filter(([, v]) => v >= 0.8).map(([id]) => id);
console.log(labelled); // [ 'pack2' ]
if (labelled.join() !== 'pack2') throw new Error('expected only pack2');
```

</details>

Read more: [embedding and video](../embedding.md) (`renderAt` and films),
[3D models](../assets.md), [accessibility](../accessibility.md) (keyboard
controls and spoken summaries), [VR and AR](../xr.md).

Next: [Lesson 8: Operations](08-operations.md)
