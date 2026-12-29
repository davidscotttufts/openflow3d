# Optimisation

How many stations, how many forklifts and how deep a buffer? When the answer
depends on cost as well as performance, let an optimiser search for it. In
openflow3d you describe the things that may change as decision variables. Each
candidate runs over the same seeds, which keeps comparisons fair and tight.
A small optimiser runs anywhere, including in a web page. Python optimisers can
drive the same evaluations.

<!-- ts-prelude
import type { ScenarioSpec } from 'openflow3d';
import { CmaEs, evaluateBatch, surrogateSearch, type DecisionVariable, type EvaluateOptions } from 'openflow3d/ai';
declare const scenario: ScenarioSpec;
declare const vars: DecisionVariable[];
declare const opts: EvaluateOptions;
declare const objective: (kpis: Record<string, number>, values: Record<string, unknown>) => number;
-->

```ts
import { optimize, evaluateBatch, CmaEs, applyVariables, type DecisionVariable } from 'openflow3d/ai';
```

## Decision variables

```ts
const vars: DecisionVariable[] = [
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
  objective: (kpis, v) => 40 * Number(v.servers) + 25 * Number(v.amrs) + (kpis['Order time (min)'] ?? 0) * 10,
});
// results[i]: { values, objective: { mean, half, low, high, … }, perSeed, kpis }
```

The same on a small invented line, with one variable:

```ts run
import { applyVariables, evaluateBatch, type DecisionVariable } from 'openflow3d/ai';

// Totes every 20 s to a pack station that takes about 50 s a tote: how many packers?
const line = {
  version: 1,
  nodes: [
    { type: 'source', id: 'in', output: 'pack', interval: { exp: 20 } },
    { type: 'station', id: 'pack', position: [0, 0.8, 0], capacity: 1, processTime: { exp: 50 }, output: 'out' },
    { type: 'sink', id: 'out' },
  ],
  kpis: [{ name: 'Time in system (s)', mean: 'out.timeInSystem' }],
};
const packers: DecisionVariable = { name: 'packers', path: 'nodes[id=pack].capacity', type: 'int', min: 1, max: 8 };
const three = applyVariables(line, [packers], [3]) as typeof line; // a copy with the value set
console.log(three.nodes[1]!.capacity, line.nodes[1]!.capacity); // 3 1

// A packer costs as much as 40 s of a tote's time in the system.
const ranked = evaluateBatch(line, [packers], [[3], [4], [5]], {
  seeds: [1, 2, 3],
  duration: 4 * 3600,
  objective: (kpis, v) => 40 * Number(v.packers) + (kpis['Time in system (s)'] ?? 0),
});
for (const r of ranked) console.log(r.values, r.objective.mean.toFixed(1), '±', r.objective.half.toFixed(1));
// { packers: 3 } 168.5 ± 1.4
// { packers: 4 } 208.7 ± 0.5
// { packers: 5 } 248.8 ± 1.4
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

**Warm-up.** `warmup: 600` leaves the first 600 seconds of each run out of
the figures, as in `compareScenarios`: the scenario's KPIs cover (warmup,
duration], so a candidate is judged on the system once it is working, not on
its empty start. The runs themselves are the same. It must be less than the
duration; `evaluateBatch`, `optimize`, `surrogateSearch`, `sweepSite` and
`optimizeSite` all take it. Default 0.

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
