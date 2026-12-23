# Lesson 4: Comparing designs

**Goal:** compare two designs fairly, and tell a real difference from luck.

[stations-along-line.json](../cookbook/stations-along-line.json) has three pack
stations on spurs along one line; 180 cartons an hour are shared between them,
and each takes 45 s. The question: what does a faster middle station buy?

## One seed, side by side

`compareScenarios` runs every variant with the same seed and duration, so the
differences come from the design:

```ts run
import { compareScenarios, pairedComparison } from 'openflow3d';

const mod = (m: string) => import(m) as Promise<any>;
const { readFileSync } = await mod('node:fs');
const cookbook = (name: string) => JSON.parse(readFileSync(`docs/cookbook/${name}.json`, 'utf8'));

const base = cookbook('stations-along-line');
const faster = cookbook('stations-along-line');
faster.nodes.find((n: { id: string }) => n.id === 'pack2').processTime = 35;

const c = compareScenarios([
  { name: 'as is', scenario: base },
  { name: 'pack2 at 35 s', scenario: faster },
]);
console.log(c.table());
// KPI         as is (baseline)  pack2 at 35 s
// Packed / h               177    180 (+1.4%)
// pack2 busy              0.90  0.72 (-19.6%)  …
if (c.runs.length !== 2) throw new Error('expected two runs');
```

## Over several seeds, paired

One seed can flatter either design. `pairedComparison` runs both on the same
seeds and looks at the difference seed by seed (common random numbers), which
needs far fewer runs than comparing two separate means:

```ts run
const diffs = pairedComparison(base, faster, { seeds: [1, 2, 3, 4, 5] });
for (const d of diffs) console.log(`${d.kpi}: ${d.diff.mean.toFixed(3)} ± ${d.diff.half.toFixed(3)}`);
// Packed / h: 0.800 ± 1.287 · pack2 busy: -0.153 ± 0.020 · pack1 and pack3 busy: 0.000
```

A difference whose interval excludes 0 is real at the 95% level; one whose
interval spans 0 may be luck. `openflow3d compare a.json b.json --seeds 1-5`
prints the same, with `*` beside the real ones.

## Exercise

Over seeds 1–5, by how much does the faster `pack2` change "pack2 busy"
(to two decimals), and is the change in "Packed / h" real at the 95% level?

<details>
<summary>Answer</summary>

**pack2 busy falls by 0.15** (± 0.02, so the fall is real), but
**"Packed / h" rises by only 0.8 ± 1.3: the interval spans 0, so it is not a
real difference.** The line already keeps up with its 180 cartons an hour; a
faster station takes pressure off pack2 but cannot pack cartons that never
arrive. Check it:

```ts run
const busy = diffs.find((d) => d.kpi === 'pack2 busy')!;
const thru = diffs.find((d) => d.kpi === 'Packed / h')!;
const real = thru.diff.mean - thru.diff.half > 0 || thru.diff.mean + thru.diff.half < 0;
console.log(busy.diff.mean.toFixed(2), real); // -0.15 false
if (busy.diff.mean.toFixed(2) !== '-0.15' || real) throw new Error('expected -0.15 and no real change in throughput');
```

</details>

Read more: [statistics and replications](../statistics.md),
[capacity sweeps](../capacity.md) to find where a design stops keeping up.

Next: [Lesson 5: Sizing a line](05-sizing.md)
