# Proofs: a model that comes with its evidence

A simulation figure is only useful if the person deciding on it can trust it. `openflow3d prove` writes the
evidence for a scenario's figures as one file. Anyone who has the scenario can check that file by running
the scenario again: nothing has to be taken on trust, and a page built with the proof lets a viewer repeat
the check in their own browser.

```sh
openflow3d prove plant.json -o plant.proof.json      # 5 seeds by default
openflow3d verify plant.json --proof plant.proof.json
openflow3d build plant.json -o plant.html --proof plant.proof.json
```

## What a proof holds

| Part | What it shows |
|---|---|
| **Scenario digest** | SHA-256 of the scenario's canonical JSON. The figures belong to exactly this model; change a rate and the digest changes |
| **Reference run** | A seed, a duration and the fingerprint of the state the run ends in (the clock, load counts, every counter, every KPI). Run it anywhere and the fingerprint must match |
| **Determinism** | The reference run made twice, with the same fingerprint |
| **Checks, every seed** | Validation, KPI wiring, reachability and time step; then on every seed: loads conserved, Little's law, no growing backlog, no arrivals turned away, utilisation in range, every station and sink used. A check that fails on one seed of five is reported with that seed |
| **Figures** | Each KPI's mean over the seeds with its 95% confidence interval, and a warning when the interval is wider than ±10% of the mean |
| **Reference checks** | Figures worked out from the scenario alone, without the engine: the arrivals the sources are set to make, and for each station the work its process time allows (the utilisation law for a single-place station, a capacity bound for the rest) |
| **Outside figures** | Optional: KPIs compared with figures you supply from another simulator, a spreadsheet or a measurement (`--reference`) |
| **Equipment** | When nodes take their values from [equipment records](equipment-records.md): which record, which version, and whether its figures are measured, from a data sheet or an estimate |
| **Engine self-test** | Two small models with known answers, run on the machine that wrote the proof: a deterministic line (exact) and an M/M/1 queue at 80% load |
| **Limits** | What the proof does not show, in sentences |
| **Verdict** | `pass`, `warn` (usable, with the caveats listed) or `fail` (do not use the figures) |

A proof holds no time stamp and no machine name. The same scenario and options give the same proof, byte
for byte, with the same digest.

## Checking a proof

`openflow3d verify` does the work again:

1. the proof's own digest matches its content (it was not edited);
2. the scenario's digest matches (it is the scenario the proof is about);
3. the reference run ends in the recorded state;
4. proving the scenario again with the same settings gives the same evidence (leave this out with `--quick`).

A page built with `--proof` shows the evidence in a panel, with a button that repeats step 3 in the
viewer's browser. The scenario runs there, on their machine: the check does not ask your server anything.

## Outside figures

The reference checks use hand formulas, not a second simulator. To compare with something independent,
give figures from outside:

```json
[
  { "kpi": "Packed / h", "value": 182, "tolerance": 0.05, "source": "Line 3 shift reports, week 48" }
]
```

```sh
openflow3d prove plant.json --reference measured.json -o plant.proof.json
```

Each one becomes a check: the KPI's mean must be within the tolerance of the outside figure, allowing for
the KPI's own confidence interval. The proof records the figures it was given, and says that it takes them
as given.

## What a proof does not show

- That the scenario describes the real plant. Process times, rates and routing are the author's inputs; the
  proof shows the model is consistent with them, not that they are right. Outside figures and measured
  equipment records are how you close that gap.
- That a different engine version gives the same run. `verify` says when the versions differ.
- Anything about a seed or a duration it did not run.

## In code

```ts
import { proveScenario, verifyProof, proofReport } from 'openflow3d/ai';

const proof = proveScenario(scenario, { seeds: [1, 2, 3, 4, 5], warmup: 600 });
console.log(proofReport(proof).join('\n'));
if (proof.verdict === 'fail') throw new Error('do not quote these figures');
const check = verifyProof(scenario, proof); // { ok, problems, notes }
```

`scenarioDigest`, `runFingerprint`, `canonicalJson` and `sha256Hex` are in `openflow3d`. The MCP tool is
`prove_scenario` ([ai.md](ai.md)).
