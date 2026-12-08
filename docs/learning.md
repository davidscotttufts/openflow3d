# Learning agents

openflow3d models can train and test reinforcement-learning agents, and a
trained policy can then run inside openflow3d itself, in the browser, in Node
or in worker threads, with no Python.

## The environment

`ScenarioEnv` (from `openflow3d/ai`) turns a scenario into an environment
that is stepped one decision at a time.

```ts
const env = new ScenarioEnv(scenario, { drive: ['forklifts'], horizon: 3600 });
let s = env.reset(1);                         // seed 1, run to the first decision
while (!s.truncated) {
  const d = s.decisions[0];                   // { id, owner, point, features, mask, choices, view }
  s = env.step({ [d.id]: chooseRow(d) });     // a row of d.features
}
```

**Driven decisions.** `drive` lists the equipment whose decisions the agent
makes:

- fleets decide `assign`: which vehicle goes to which pickup;
- crews decide `chooseTask`: what a free person does next;
- order releases decide `station`: where the next line goes.

Everything else keeps its own rules.

**Observations.** Each decision lists its choices as rows of features, padded
to `maxChoices` (default 16, at most 4096), with a mask that marks the real rows:

| Decision | One row per | Features |
|---|---|---|
| `assign` | vehicle–pickup pair | distance, oldest wait, loads waiting, loads unclaimed |
| `chooseTask` | waiting task | priority, seconds waited, walking distance |
| `station` | station with room | totes assigned |

This "score each choice" layout stays the same size however many vehicles or
stations a layout has. A policy that learns to score one row works on any
layout.

**Rewards.** By default the reward counts what the scenario delivers: loads
into sinks, loads onto outbound trucks, and order lines picked. To change it,
pass counters with weights and a cost per second:
`reward: { counters: { 'out.consumed': 1 }, perSecond: -0.01 }`. Weights and
`perSecond` must be finite numbers; anything else is refused when the
environment is made. An episode (`horizon`) is at most 30 days.

**Repeatability.** The same seed and the same answers always give the same
episode. If several decisions wait at once, they come one after another with
no simulated time in between.

## From Python

`openflow3d-env` serves environments as JSON lines over stdio, and one process
can hold many environments. The Python package `openflow3d-gym` (in
`python/openflow3d-gym`) wraps it as a Gymnasium environment and a PettingZoo
parallel environment. It passes `gymnasium.utils.env_checker.check_env` and
`pettingzoo.test.parallel_api_test`, which run in CI.

A line the server can't use (not JSON, `null`, a number, a list, `params`
that aren't an object) gets an error reply, `{"id": …, "error": {"message"}}`,
and the server keeps serving the other environments. One server holds at most
256 environments at a time (close the ones you are done with), and `evaluate`
runs at most 30 days per run. A request may run for 600 s of wall-clock time:
one that runs longer is stopped, and so are the environments the server holds,
which the error lists (create them again). These limits, and the size and
nesting depth of a request, can be changed with `OPENFLOW3D_ENV_MAX_*`
environment variables (see [SECURITY.md](../SECURITY.md)). In the PettingZoo environment every agent with
a decision waiting must answer it: a missing action raises a `ValueError` that
names the agent, rather than ending the episode.

```python
from openflow3d_gym import Openflow3dEnv
env = Openflow3dEnv("distribution-centre.json", drive=["forklifts"], horizon=3600)
obs, info = env.reset(seed=1)   # obs["features"], obs["mask"]
```

## Running a trained policy in openflow3d

Two kinds of policy score each choice from those same features, and both are
plain JSON:

- `fleet.linear`, `crew.linear` and `release.linear` take a weighted sum,
  `{ "weights": [...] }`.
- `fleet.mlp`, `crew.mlp` and `release.mlp` run a small ReLU network,
  `{ "net": { "layers": [{ "w": [[...]], "b": [...], "act": "relu" }, ...] } }`.
  Each `w` has one row per output, and the last layer has one output: the score.
  A network has at most 64 layers and 1,000,000 weights and biases: it is
  scored for every choice of every decision.

The choice with the highest score wins. Both take an optional `scale` that
multiplies each feature before scoring.

```json
{ "type": "fleet", "id": "forklifts", "policy": { "name": "fleet.mlp", "params": { "net": { "layers": [...] } } } }
```

Because they are named in the scenario file, these policies also run in
`ScenarioPool` workers, the MCP server and `openflow3d run`. They use only
additions, multiplications and `max`, so the same weights give the same
decisions in every JavaScript engine. The validator builds them, so a network
with the wrong shape is reported with its path.

To export from PyTorch, write each `nn.Linear`'s `weight.tolist()` as `w` and
`bias.tolist()` as `b`.

## Other runtimes

`modelDecider({ score })` turns any model that scores rows into a decider for
`runDecisions`. Use it for ONNX Runtime, TensorFlow.js or a remote service:

```ts
const session = await ort.InferenceSession.create(bytes, { executionProviders: ['wasm'] });
const decide = modelDecider({ score: async (f, rows, cols) => (await session.run({ x: new ort.Tensor('float32', f, [rows, cols]) })).y.data });
await runDecisions(driver, decide, 3600);
```

With a runtime that computes the same way every time, runs repeat exactly. One
example is ONNX Runtime on its CPU or WebAssembly backend with one thread. A
float32 model won't match the float64 `fleet.mlp` bit for bit.

## Choosing a benchmark

Pick a layout where the driven decision limits throughput. In the
distribution-centre example, truck arrivals set the pace in the first hour.
There, nearest-vehicle dispatch and random dispatch deliver the same loads over
10 seeds, so a learned forklift policy has nothing to win. Compare candidates
against the built-in rule with `pairedComparison` over several seeds (see
[statistics](statistics.md)).

## A layout where dispatch binds

`bench/dispatch.ts` sets up two layouts, each with 3 AMRs, 4 pickups at
different distances and one drop-off:

- **corridor:** one two-way aisle with side spurs. Here the choice of trip
  decides how often vehicles meet head-on.
- **loop:** the same stops on a one-way loop. Vehicles never meet; this is
  the control.

It trains `fleet.linear` weights with CMA-ES on seeds 1–5, then compares them
with the built-in rule on seeds 101–110, pairing runs by seed. Results:

| Layout, traffic | Built-in rule | Trained | Difference [95% interval] |
|---|---|---|---|
| Corridor, reserve | 55.8 loads/h | 67.3 loads/h | +11.5 [−9.3, 32.3], not significant |
| Corridor, pibt | 16.5 loads/h | 61.7 loads/h | +45.2 [23.7, 66.8] |
| Loop, reserve | 258 s in system | 252 s | −6.0 [−14.3, 2.3], not significant |
| Loop, pibt | 317 s in system | 306 s | −11.8 [−25.8, 2.3], not significant |

On the corridor with PIBT traffic, the trained weights deliver almost four
times as many loads as the built-in rule, steadily across seeds. A random
choice does no better than the rule.

With reserve traffic the trained weights still deliver more on average, but
not significantly over 10 seeds. The built-in rule locks up on some seeds:
vehicles wait on each other's reservations in the two-way aisle. The fleet
detects a lockup (counter `amr.deadlocks`) and untangles it with PIBT for a
while (see `traffic` in [equipment](equipment.md)). On 4 of the 10 seeds one
rescue clears it and the rule then delivers 68–73 loads/h; on 3 seeds the
vehicles keep locking up and the rule delivers 3–32 loads/h. The trained
weights avoid most lockups, so the mean favours them, but the spread across
seeds is wide.

Training is noisy as well. The weights the study trained before the lockup
rescue existed, `[-4.454, -3.191, 5, 2.513]`, deliver 74.7 loads/h on the same
held-out seeds, +18.9 [1.0, 36.8] over the rule, which is significant. The
weights trained now, `[1.89, 1.082, -4.072, 1.654]`, generalise less well
from the 5 training seeds. Train on more seeds, or with a larger budget,
before relying on a reserve-traffic result.

> Earlier versions of this page reported +36.7 [18.4, 55.0] loads/h (about
> 2×) for corridor/reserve. That figure came from before the fleet's lockup
> rescue: the built-in rule then locked up for good, partway through the run,
> on 7 of 10 seeds. The other
> three rows are unchanged.

The earlier weights favour near pickups and loads that have waited longest.
Fewer trips cross the aisle, so fewer vehicles meet head-on.

On the loop every trip is one lap. There, dispatch changes neither throughput
nor, significantly, time in system.

So a learned policy is worth training where dispatch shapes congestion, and
not where travel is fixed. Training takes about 40 s per case on a laptop.
`test/bench-pins.test.ts` pins the corridor/reserve row above, training
included, and `test/dispatch.test.ts` the per-seed lockups and the earlier
weights' result, so a change to the engine that moves them fails a test and
this page is updated with it.

