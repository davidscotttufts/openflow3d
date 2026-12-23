# Lesson 3: Seeds and replications

**Goal:** know why one run is not an answer, and report a figure with its
confidence interval.

A seed fixes the random numbers: the same seed gives the same run, a different
seed a different but equally likely day. One run's figure is one day's figure.
Several seeds give a mean and a 95% confidence interval (the mean ± its half-width).

## The same line on three seeds

```ts run
import { replicateScenario, runScenario } from 'openflow3d';

const mod = (m: string) => import(m) as Promise<any>;
const { readFileSync } = await mod('node:fs');
const cookbook = (name: string) => JSON.parse(readFileSync(`docs/cookbook/${name}.json`, 'utf8'));

const spur = cookbook('spur-station');
const packed = [1, 2, 3].map((seed) => {
  const { sim } = runScenario(spur, { seed });
  return sim.metrics.count('packed.consumed');
});
console.log(packed); // [ 94, 101, 93 ]
if (packed.join() !== '94,101,93') throw new Error('expected 94, 101, 93');
```

## Replications with a confidence interval

```ts run
const r = replicateScenario(spur, { seeds: [1, 2, 3, 4, 5] });
for (const [i, name] of r.kpis.entries()) console.log(`${name}: ${r.summary[i]!.mean.toFixed(2)} ± ${r.summary[i]!.half.toFixed(2)}`);
// Shipped / h: 87.20 ± 7.04 · Packed / h: 94.60 ± 5.01 · Pack busy: 0.66 ± 0.03
const packedRow = r.summary[r.kpis.indexOf('Packed / h')]!;
if (Math.abs(packedRow.mean - 94.6) > 0.05) throw new Error(`expected a mean of 94.6, got ${packedRow.mean}`);
```

More seeds narrow the interval (roughly as 1/√n). A `warmup` leaves out the
first seconds, while a line that starts empty fills up: see
[statistics](../statistics.md). From the command line,
`npx openflow3d compare a.json b.json --seeds 1-10` replicates both and pairs
them by seed (next lesson).

## Exercise

Replicate `spur-station.json` over seeds 1–10. What is the mean of
"Packed / h", to one decimal, and is its half-width smaller than with five seeds?

<details>
<summary>Answer</summary>

**96.5 ± 4.4** packed an hour over ten seeds, against 94.6 ± 5.0 over five:
the interval is narrower, and the five-seed mean was inside it. Check it:

```ts run
const ten = replicateScenario(spur, { seeds: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10] });
const p10 = ten.summary[ten.kpis.indexOf('Packed / h')]!;
console.log(`10 seeds: ${p10.mean.toFixed(1)} ± ${p10.half.toFixed(1)}; 5 seeds: ± ${packedRow.half.toFixed(1)}`);
if (p10.mean.toFixed(1) !== '96.5' || !(p10.half < packedRow.half)) throw new Error('expected 96.5 and a narrower interval');
```

</details>

Read more: [statistics and replications](../statistics.md),
[distributions](../distributions.md).

Next: [Lesson 4: Comparing designs](04-comparing-designs.md)
