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

1. the proof's own digest matches its content;
2. the scenario's digest matches (it is the scenario the proof is about);
3. the reference run ends in the recorded state, with the KPIs the proof records for it;
4. proving the scenario again with the same settings gives the same evidence (leave this out with `--quick`).

The digest is not a signature. Anyone who edits a proof can compute a new digest, so step 1 only catches
a proof changed by mistake. Edited figures are caught by re-running: step 3 for the reference run, step 4
for everything else. So `verify --quick` says the proof is "consistent; not re-run": its other seeds,
checks, figures and verdict were not checked. Only a full `verify` re-runs them. A proof with no reference
run (an empty fingerprint) is refused, and so is a proof with a part missing or of the wrong shape: a KPI
that is not an object with a name and numbers, a check with no detail, a limit that is not text.

Both checks also refuse, before anything runs:

- a proof whose verdict does not follow from its own checks (the verdict is the worst of them);
- a proof that lists an equipment record the scenario's equipment notes do not name;
- a proof whose settings are out of bounds: a duration over 30 days, a warm-up not shorter than the
  duration, more than 1000 seeds, a seed out of range, or a confidence level other than 0.9, 0.95 or 0.99
  (`proveScenario` refuses other levels too).

A proof that names equipment records is proved again in full only with those records. `openflow3d verify`
loads the generic library for it, or the one `--equipment` names. In code, give them as `equipment`.
Without them, `verifyProof` re-runs everything else, but its result has `rerun: false`: the equipment
checks, and the verdict that rests on them, were not proved again. When the records given lack ones the
proof names (a proof made with your own library, verified with the generic one), the full check fails and
says which records are missing; `verify` adds that it loaded the generic library, so give yours with
`--equipment`.

`openflow3d build --proof` makes the quick check (steps 1 to 3) before it writes the page, and says so. The
page shows the evidence in a panel. Its heading says "not re-run yet" until the viewer presses the button,
which repeats step 3 in their browser: then it says the reference run was re-run and is the same, or
`fail`. A proof the panel cannot read (say, a hand-edited page) shows as one `fail` line, and the rest of
the page works. The figures over the other seeds, the checks and the verdict stay the proof's own; the panel says
that the button re-runs one seed and `openflow3d verify` re-runs them all. The scenario runs on the
viewer's machine: the check does not ask your server anything.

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
the KPI's own confidence interval (the check's detail gives both: "allowed ±5%, ±7.2% with the
interval"). `tolerance` is a number; text such as `"0.05"` is refused. For an outside figure of 0 the
tolerance and the difference are absolute, not shares. The proof records the figures it was given, and says that it takes them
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
const check = verifyProof(scenario, proof); // { ok, problems, notes, rerun }
// A proof that names equipment records: verifyProof(scenario, proof, { equipment: records })
```

`scenarioDigest`, `runFingerprint`, `canonicalJson` and `sha256Hex` are in `openflow3d`. The MCP tool is
`prove_scenario` ([ai.md](ai.md)).
