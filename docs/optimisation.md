# Optimisation

How many stations, how many forklifts and how deep a buffer? When the answer
depends on cost as well as performance, let an optimiser search for it. In
openflow3d you describe the things that may change as decision variables. Each
candidate runs over the same seeds, which keeps comparisons fair and tight.
A small optimiser runs anywhere, including in a web page. Python optimisers can
drive the same evaluations.

```ts
import { optimize, evaluateBatch, CmaEs, applyVariables } from 'openflow3d/ai';
```

## Decision variables

```ts
const vars = [
  { name: 'servers', path: 'nodes[id=pack].capacity', type: 'int', min: 1, max: 8 },
  { name: 'amrs', path: 'nodes[id=amr].vehicles', type: 'int', min: 4, max: 20 },
  { name: 'release', path: 'demand[0].release.policy', type: 'choice', choices: ['release.leastAssigned', 'release.roundRobin'] },
];
```

**Paths.** A `path` is a list of keys separated by dots. `[n]` picks a list
item by position and `[id=x]` picks the item with that id.

**Types.** `int` and `float` take `min` and `max`. `choice` takes `choices`,
which may be any JSON value, including a policy name.

**Applying values.** `applyVariables(scenario, vars, values)` returns a copy
with the values set. Values are clamped to their bounds, and integers and
choices are rounded. A path that doesn't exist throws an error that names it.

## Evaluating candidates

```ts
const results = evaluateBatch(scenario, vars, [[3, 8, 0], [4, 8, 0], [4, 10, 1]], {
  seeds: [1, 2, 3, 4, 5],
  objective: (kpis, v) => 40 * v.servers + 25 * v.amrs + kpis['Order time (min)'] * 10,
});
// results[i]: { values, objective: { mean, half, low, high, … }, perSeed, kpis }
```

**Common random numbers.** Every candidate sees the same seeds, so differences
are paired: compare `perSeed` values seed by seed, or use `pairedComparison`
(see [statistics](statistics.md)).

**Objective.** The objective is a KPI name, or a function of the KPIs and the
candidate's values. It is minimised; pass `maximize: true` to maximise
instead.

## The built-in optimiser

`optimize(scenario, vars, { objective, seeds, budget })` searches with
`CmaEs`, a separable CMA-ES with no dependencies:

- **Budget.** `budget` counts runs, that is candidates × seeds.
- **Repeats.** A candidate already tried is not run again, which matters for
  integers.
- **Convergence.** The search stops early once 30 generations in a row bring
  no new candidate.

**Test result.** On a queue with Poisson arrivals and 1 to 8 servers, priced at
€40 per server against time in system, it finds the same best server count as
trying every count (tested). It needs about six evaluations.

Use `CmaEs` directly for ask-and-tell. Its own seed makes the search
repeatable.

```ts
const es = new CmaEs(vars, { seed: 1 });
for (let g = 0; g < 30; g++) {
  const cands = es.ask();                                   // values in variable units
  es.tell(evaluateBatch(scenario, vars, cands, opts).map((r) => r.objective.mean));
}
es.best; // { x, score }
```

## From Python: Optuna and pymoo

`openflow3d-env` has an `evaluate` method, and `openflow3d_gym.evaluate`
calls it (see [learning](learning.md)).

```python
import optuna
from openflow3d_gym import EnvServer, evaluate

VARS = [{"name": "servers", "path": "nodes[id=pack].capacity", "type": "int", "min": 1, "max": 8}]
server = EnvServer()

def objective(trial):
    s = trial.suggest_int("servers", 1, 8)
    [r] = evaluate("scenario.json", VARS, [[s]], seeds=[1, 2, 3], objective="Order time (min)", server=server)
    return 40 * s + 10 * r["objective"]["mean"]

study = optuna.create_study(sampler=optuna.samplers.TPESampler(seed=1))
study.optimize(objective, n_trials=30)
```

For several objectives with pymoo, return more than one value per candidate.
Evaluate a whole population in one call:
`evaluate(..., candidates=pop.get("X").tolist())`. Read each KPI from
`r["kpis"][name]["mean"]`.
