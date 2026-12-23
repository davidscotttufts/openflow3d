# Lesson 2: Validation and checks

**Goal:** catch a broken scenario before running it, and check a run before
trusting its figures.

Three layers, cheapest first:

1. **Validate** (`validateScenario`, `openflow3d validate`): is the file well
   formed? Every problem comes with its JSON path and, for a misspelt id, a suggestion.
2. **Static checks** (`staticChecks`): can every load reach where it is sent?
   Is the time step fine enough?
3. **Run checks** (`openflow3d check`, `conservation`): after a run, were loads
   conserved, did the line keep up, was every sink used?

## Validate

```ts run
import { runScenario, staticChecks, validateScenario } from 'openflow3d';
import { conservation, conservationLine } from 'openflow3d/ai';

const mod = (m: string) => import(m) as Promise<any>;
const { readFileSync } = await mod('node:fs');
const cookbook = (name: string) => JSON.parse(readFileSync(`docs/cookbook/${name}.json`, 'utf8'));

const spur = cookbook('spur-station');
console.log(validateScenario(spur)); // [] : no problems

const typo = cookbook('spur-station');
typo.nodes[1].exits = ['spur', 'mian2'];
const issues = validateScenario(typo);
console.log(issues); // [{ path: 'nodes[1].exits[1]', message: 'unknown node "mian2" (did you mean "main2"?)' }]
if (issues[0]?.path !== 'nodes[1].exits[1]') throw new Error('expected the path of the typo');
```

## Can every load get where it is going?

A valid file can still send loads where nothing leads. Here the main line's
exit to `main2` is dropped, so the cartons for `ship` have no way there:

```ts run
const cut = cookbook('spur-station');
cut.nodes[1].exits = ['spur'];
console.log(validateScenario(cut)); // [] : well formed
const reach = staticChecks(cut).find((c) => c.name === 'reachable');
console.log(reach?.status, reach?.detail); // fail Loads are sent where they cannot get to: in's loads for "ship" enter at "main1", …
if (reach?.status !== 'fail') throw new Error('expected the reachable check to fail');
```

## Check a run

```ts run
const run = runScenario(spur);
const c = conservation(run.sim);
console.log(conservationLine(c)); // loads conserved: 188 created = 187 left + 1 in the system
if (!c.ok || c.created !== 188) throw new Error('expected 188 created, all accounted for');
```

`npx openflow3d check docs/cookbook/spur-station.json` does all three layers
and prints pass, warn or fail for each check; it exits 1 on a fail.

## Exercise

Take the [merge](../cookbook/merge.json) pattern. How many loads does it
create on seed 1 in its hour, and does the conservation check hold?

<details>
<summary>Answer</summary>

**331 created, and loads are conserved** (330 left through the sink, 1 still
in the system). Check it:

```ts run
const merge = runScenario(cookbook('merge'));
const m = conservation(merge.sim);
console.log(conservationLine(m));
if (!m.ok || m.created !== 331) throw new Error('expected 331 created, conserved');
```

Or `npx openflow3d run docs/cookbook/merge.json`: its last line is the same count.

</details>

Read more: [proofs: loads conserved](../proof.md#loads-conserved),
[the cookbook's rules](../cookbook/README.md#rules-that-every-pattern-follows).

Next: [Lesson 3: Seeds and replications](03-seeds-and-replications.md)
