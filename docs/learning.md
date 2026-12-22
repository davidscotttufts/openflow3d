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

A decision with more real choices than `maxChoices` keeps only the first
`maxChoices`; the rest are cut off and the agent never sees them. Each
decision's `available` (Python: `info["choices_available"]`, with
`info["choices_cut"]`) counts its real choices, and the simulation warns
once per owner. A policy deployed as `fleet.linear` or `fleet.mlp` scores
every choice, not just the first `maxChoices`, so set `maxChoices` high
enough that nothing is cut while training; otherwise the deployed policy
meets choices it never saw.

A decision with nothing to choose (no free vehicle can reach a pickup, no task
waiting, every station full) is never offered: the built-in rule handles it
(with nothing to choose, it does nothing) and the episode goes on. So every
decision the agent sees has at least one real row in its mask, and
`invalidAction: 'error'` can always be satisfied by a masked choice.

An action that is not a real choice (out of range, or a row the mask rules
out) takes the first choice by default (`invalidAction: 'first'`), so a
fixed-size action space always works but a masking bug goes unnoticed. Set
`invalidAction: 'error'` while developing an agent: such an action then
throws, naming the decision. An action that is not a whole number is always
an error.

**Rewards.** By default the reward counts what the scenario delivers: loads
into sinks, loads onto outbound trucks, and order lines picked. Every sink
counts 1, a sorter's reject sink too, so a rejected load earns the same as a
delivered one. If rejects matter, give the counters yourself and leave the
reject sink out or give it a negative weight. To change it,
pass counters with weights and a cost per second:
`reward: { counters: { 'out.consumed': 1 }, perSecond: -0.01 }`. Weights and
`perSecond` must be finite numbers, and each counter must be one the scenario
records (checked like KPI counters, with a "did you mean"); anything else is
refused when the environment is made, as are a `drive` id that names no fleet,
crew or order release and an unknown option. An episode (`horizon`) is at most 30 days.

**Repeatability.** The same seed and the same answers always give the same
episode. If several decisions wait at once, they come one after another with
no simulated time in between.

**With an operations file.** `SiteEnv` is the same for a scenario that is run
with booked trucks, people picking, shifts or charging ([operations](operations.md)):

```ts
import { SiteEnv } from 'openflow3d/operations';
const env = new SiteEnv({ scenario, operations }, { drive: ['pickers'] });
```

Rewards can then count what that file adds (`racks.tours`, `door1.noShows`),
and `kpis()` gives the KPIs of both files. From Python, pass `operations=`.

## From Python

`openflow3d-env` serves environments as JSON lines over stdio, and one process
can hold many environments. The Python package `openflow3d-gym` (in
`python/openflow3d-gym`) wraps it as a Gymnasium environment and a PettingZoo
parallel environment. It passes `gymnasium.utils.env_checker.check_env` and
`pettingzoo.test.parallel_api_test`, which run in CI.

A line the server can't use (not JSON, `null`, a number, a list, `params`
that aren't an object) gets an error reply, `{"id": …, "error": {"message"}}`,
and the server keeps serving the other environments. So does a param a
method doesn't take (`horizn` for `horizon`), a `__proto__` key anywhere in a
request, a `scenario` or `operations` path that isn't a regular file (a
device such as `/dev/zero`, a pipe or a folder) or is over the request-size
limit, and an `env` that isn't the whole number `create` returned (`"1"` is
not `1`; closing an environment that isn't open is an error too). One server holds at most
256 environments at a time (close the ones you are done with), and `evaluate`
runs at most 30 days per run. A request may run for 600 s of wall-clock time:
one that runs longer is stopped, and so are the environments the server holds,
which the error lists (create them again). These limits, and the size and
nesting depth of a request, can be changed with `OPENFLOW3D_ENV_MAX_*`
environment variables (see [SECURITY.md](../SECURITY.md)). The size of a request
is counted in bytes (UTF-8) as the line arrives, and only that much of a line
is ever kept: a longer one, even hundreds of MB with no newline, gets an error
reply and the server carries on. A `reset` seed is a whole number from 0 to
2^32 − 1, as for `evaluate`; `drive` is a list of ids (`["forklifts"]`, not
`"forklifts"`). In the PettingZoo environment every agent with
a decision waiting must answer it: a missing action raises a `ValueError` that
names the agent, rather than ending the episode. So does an action for an agent
the environment doesn't have (a typo such as `"forklfits"`).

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

`examples/onnx/` is a checked example, run in CI. `train.py` fits a small
scikit-learn network to the dispatch rule trained with 1.0.0-rc.8 (below) and exports it with
skl2onnx; `run.mjs` lets it dispatch the AMRs of the corridor layout through
ONNX Runtime. Over 3 held-out seeds (931 decisions) it makes the same choice
every time as the same weights as JSON, its scores are within 2 × 10⁻⁵ of
them, and each run repeats exactly. The same script gives the same figures in
Chrome (checked by hand, 17 December 2026). It delivers 75.0 to 78.0 loads/h, where
the built-in rule delivers 67.3 to 70.5.

```sh
npm run build && npm install --no-save onnxruntime-web
node examples/onnx/run.mjs
```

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

It trains `fleet.linear` weights with CMA-ES on seeds 1–5 (a budget of 600
runs), then compares them with the built-in rule on 30 held-out seeds,
101–130, pairing runs by seed. The number of held-out seeds was set before
any of these results were run. Results:

| Layout, traffic | Built-in rule | Trained | Difference [95% interval] |
|---|---|---|---|
| Corridor, reserve | 69.4 loads/h | 71.4 loads/h | +2.0 [0.6, 3.3] |
| Corridor, pibt | 52.8 loads/h | 85.2 loads/h | +32.4 [25.4, 39.3] |
| Loop, reserve | 245.0 s in system | 244.9 s | −0.1 [−0.2, 0.0] |
| Loop, pibt | 284 s in system | 279 s | −5.3 [−9.5, −1.2] |

A random choice does no better than the rule on the corridor, and on the loop
it is slightly worse (+4.6 s and +5.5 s in system, both significant).

**Corridor, reserve.** The trained weights `[-0.211, -0.208, -3.876, -1.068]`
deliver about 3% more than the rule: more on 23 of the 30 seeds, less on seven. The rule delivers 65–73 loads/h on each of the 30 seeds: the fleet's
lockup rescue (see `traffic` in [equipment](equipment.md)) gets it going again
every time. Mean time in system also falls, from 1206 s to 605 s, but don't
read that as a win: it counts delivered loads only. The corridor is overloaded
(demand is about 118 loads/h), so a throughput objective can leave some
pickups full while it serves others.

**How much training finds depends on its own luck.** With 1.0.0-rc.8, whose
default random streams were shared, the same training ended at the weights
`[-5, -0.471, 4.357, -1.597]`, which favour near pickups with many loads
waiting. This page then gave +6.0 [3.9, 8.0] loads/h. Those weights are still
better: compared with today's defaults, on the same held-out seeds, they give
69.4 → 75.8 loads/h, +6.4 [5.4, 7.4]. The interval is half as wide as it was,
because both runs of a pair now see the same arrivals. So five training seeds
and 600 runs don't reliably find the best weights here. Train more than once,
with other optimiser seeds, and choose on seeds you don't report.

**Corridor, pibt.** With PIBT traffic the rule delivers less than with
reservation, 52.8 loads/h, and the trained weights `[0.02, -0.871, 2.196, 4.664]`
1.6 times as much: more on 26 of the 30 seeds, and the most of any row here.
This page used to say 13.2 and 42.3 loads/h, about three times as much. Both
ran into lockups at the drop-off, which is in a dead end; a vehicle there now
moves first, and a lockup that still happens is untangled.

**Loop.** Every trip is one lap, so dispatch can't change throughput. The
trained weights cut the time in system by 1.9% with PIBT traffic, and by
nothing that matters with reserve traffic.

> Earlier versions of this page reported, for corridor/reserve, +36.7
> [18.4, 55.0] loads/h (about 2×) and later +11.5 [−9.3, 32.3], not
> significant. Both came from a built-in rule that locked up for good on
> some seeds. The lockup rescue now switches method when PIBT doesn't untangle
> a lockup, so no held-out seed stays stuck, and the rule is much stronger.

So a learned policy is worth training where dispatch shapes congestion, and
gains little where travel is fixed. Choose its objective with care: on an
overloaded layout, throughput and fair service pull apart. Training takes
a few minutes per case on a laptop; the whole study took 12 minutes on a busy one.
`test/bench-pins.test.ts` pins the corridor/reserve row above, training
included, and `test/dispatch.test.ts` the rule's per-seed deliveries and
lockups, so a change to the engine that moves them fails a test and
this page is updated with it.

