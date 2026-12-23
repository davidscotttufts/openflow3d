# Lesson 6: Proofs

**Goal:** hand over figures with their evidence, and check someone else's.

A proof (`proveScenario`, `openflow3d prove`) is one deterministic JSON file:
the scenario's digest, a reference run anyone can repeat, the sanity checks on
every seed, each KPI with its 95% interval, and figures worked out from the
scenario alone without the engine. Its verdict is `pass`, `warn` (usable, with
the caveats listed) or `fail`.

## Prove a scenario

```ts run
import { proveScenario, verifyProof } from 'openflow3d/ai';

const mod = (m: string) => import(m) as Promise<any>;
const { readFileSync } = await mod('node:fs');
const cookbook = (name: string) => JSON.parse(readFileSync(`docs/cookbook/${name}.json`, 'utf8'));

const spur = cookbook('spur-station');
const proof = proveScenario(spur, { seeds: [1, 2, 3] });
console.log(proof.verdict); // warn
for (const c of proof.checks.filter((c) => c.status !== 'pass')) console.log(c.status, c.name, c.detail);
// warn precision Shipped / h is 88.67 ± 21.03%; Packed / h is 96 ± 11.28%: wider than ±10%. Use more seeds …
for (const k of proof.kpis) console.log(`${k.name}: ${k.mean.toFixed(2)} ± ${(k.half ?? NaN).toFixed(2)}`);
if (proof.verdict !== 'warn') throw new Error('expected warn: three seeds are too few for ±10%');
```

Three seeds leave the intervals wider than ±10% of the means, so the proof
warns: the figures are usable, but not precise enough to quote.

## Check a proof

`verifyProof` (`openflow3d verify`) re-runs the reference run and the other
seeds and compares everything. An edited proof, or a proof of another
scenario, is refused:

```ts run
const ok = verifyProof(spur, proof);
console.log(ok.ok); // true

const edited = structuredClone(proof);
edited.kpis[1]!.mean = 120; // a nicer figure
const caught = verifyProof(spur, edited);
console.log(caught.ok, caught.problems[0]);
if (!ok.ok || caught.ok) throw new Error('the proof should verify, and the edited one should not');
```

The digest inside a proof is not a signature: it catches accidents, and the
re-run catches the rest. To sign, see [signed bundles](../bundles.md).

## Exercise

Prove `spur-station.json` again on seeds 1–10. Does the precision warning go
away? What is the verdict now, and why?

<details>
<summary>Answer</summary>

**The precision check passes** (Packed / h is 96.5 ± 4.4), **but the verdict
is still `warn`**: with ten seeds the proof sees more days, and on seed 6 one
arrival found no room on the main line and was dropped ("arrivals turned
away"). A warning names its seed, so you can run that seed and look. Check it:

```ts run
const ten = proveScenario(spur, { seeds: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10] });
const notPass = ten.checks.filter((c) => c.status !== 'pass').map((c) => c.name);
console.log(ten.verdict, notPass); // warn [ 'arrivals turned away' ]
if (ten.verdict !== 'warn' || notPass.join() !== 'arrivals turned away') throw new Error('expected only "arrivals turned away"');
```

</details>

Read more: [proofs](../proof.md), [validation](../validation.md) (the engine
against queueing theory).

Next: [Lesson 7: The 3D view](07-3d-view.md)
