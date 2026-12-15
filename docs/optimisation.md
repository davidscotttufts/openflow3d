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
item by position and `[id=x]` picks the item with that id. A key with a dot
or bracket in it is quoted, `counters["a.b"]`. An id with `]` or `"` in it is
quoted the same way, `[id="a]b"]`. These are the paths `diffScenarios`
writes, so any path in a diff can be fed back as a variable path. (The one
exception is an order change, `{ path: "nodes", order: true }`, whose `before`
and `after` are the ids in order: the engine steps equipment in list order, so
reordering nodes can change results, and `diffScenarios` reports it.)

**Types.** `int` and `float` take `min` and `max`; an `int` variable's
bounds must be whole numbers (`min: 0.4` is an error that suggests `1`, since
rounding a value inside the range could fall outside it). `choice` takes `choices`,
which may be any JSON value, including a policy name.

**Applying values.** `applyVariables(scenario, vars, values)` returns a copy
with the values set. A list of values must have one per variable. A number
outside a variable's `min`–`max` (or a choice index outside `choices`) is an
error, not clamped; integers and choice indices are rounded. By name, a choice
may also be given as its value; any other value that isn't a number is an
error naming the variable. A path that doesn't exist throws an error that
names it, and paths and values may not use the keys `__proto__`, `constructor`
or `prototype`. Variable names must be unique. `CmaEs` needs `sigma` > 0.
`evaluateBatch` refuses a `duration` over 30 days
(`SCENARIO_LIMITS.maxDuration`).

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
candidate's values. `evaluateBatch` reports it as computed. `optimize` and
`surrogateSearch` minimise it; pass `maximize: true` to them to maximise
instead (`evaluateBatch` ignores `maximize`, though it must still be `true` or `false`). `seeds` must list at least one
seed, each a distinct whole number (the same seed twice is the same run twice,
which would narrow the interval falsely). An option these functions don't take
(`budjet`, `objectiv`), or a variable key other than `name`, `path`, `type`,
`min`, `max` and `choices` (`mni`), is an error naming it, not a silent default.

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

Scores are minimised. A NaN score (a run whose objective couldn't be
computed) ranks last, as +Infinity would, and never becomes `es.best`; a
score that isn't a number at all throws.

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

## Surrogate-assisted search

When each run is slow, let a fast stand-in model decide what to simulate.
`surrogateSearch` works in rounds:

1. Simulate a spread of starting candidates.
2. Fit a Gaussian process to the results.
3. Let the Gaussian process screen thousands of points.
4. Simulate the point with the highest expected improvement, then repeat from step 2.

```ts
const r = surrogateSearch(scenario, vars, { objective, seeds: [1, 2, 3], budget: 60 });
r.best;     // simulated, never predicted
r.looRmse;  // leave-one-out error of the last Gaussian process
```

The surrogate only chooses which candidate to simulate next. Every value
reported comes from the full simulation.

The budget must cover at least two candidates (2 × seeds runs), because a
surrogate needs two points to fit; a smaller budget throws. A variable with a
single choice (or `min` equal to `max`) is held fixed; if every variable is
fixed, the one candidate is simulated and returned.

On a queue with two variables, server count (integer) and conveyor speed, it
was tested against a 64-point grid. It found the grid's best server count, at
or below the grid's best cost, after simulating 20 candidates.

To use another model, such as a neural network run through ONNX Runtime, pass
`fit: (X, y) => ({ predict })`. `fitGaussianProcess` is also available on its
own; it refuses a point or value that isn't a finite number (`X[1][0] is NaN`)
and points of different lengths, rather than returning a model that predicts NaN.
