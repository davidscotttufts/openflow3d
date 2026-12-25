# Learning agents

openflow3d models can train and test reinforcement-learning agents, and a
trained policy can then run inside openflow3d itself, in the browser, in Node
or in worker threads, with no Python.

## The environment

`ScenarioEnv` (from `openflow3d/ai`) turns a scenario into an environment
that is stepped one decision at a time.

<!-- ts-prelude
import type { ScenarioSpec } from 'openflow3d';
import { DecisionDriver, ScenarioEnv, modelDecider, runDecisions, type EnvDecision } from 'openflow3d/ai';
import type { OperationsSpec } from 'openflow3d/operations';
declare const scenario: ScenarioSpec;
declare const operations: OperationsSpec;
declare const driver: DecisionDriver;
declare const bytes: Uint8Array;
declare const ort: any; // onnxruntime-web
declare function chooseRow(d: EnvDecision): number;
-->

```ts
const env = new ScenarioEnv(scenario, { drive: ['forklifts'], horizon: 3600 });
let s = env.reset(1);                         // seed 1, run to the first decision
while (!s.truncated) {
  const d = s.decisions[0]!;                  // { id, owner, point, features, mask, choices, view }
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
parallel environment; install it with `pip install openflow3d-gym` (on PyPI since 0.1.1). It passes `gymnasium.utils.env_checker.check_env` and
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
npm run build && npm ci --prefix examples/onnx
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
every time. (On some seeds, seed 3 of `examples/onnx/corridor.json` for one, a lockup happens once before the rescue clears it, and the scenario's sanity checks warn about it with "fleet lockups"; that warning is right, and a layout with passing places or one-way lanes would not need the rescue.) Mean time in system also falls, from 1206 s to 605 s, but don't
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


## Dispatch at 10, 25 and 50 vehicles

Does that gain hold for a bigger fleet? `bench/dispatch-scale.ts` asks it on
invented grid layouts sized for 10, 25 and 50 AMRs, under both traffic modes.

**The layouts.** A grid of two-way lanes 3 m apart, with about four waypoints
per vehicle: 8 × 5 for 10 vehicles, 12 × 8 for 25 and 16 × 12 for 50. There
are 6, 12 and 20 pickups in the left 60% of the grid, near and far from 2, 4
and 6 drop-offs on the right edge. Each pickup's loads go to one drop-off. The
pickups have three arrival rates, so the busiest get four times the loads of
the quietest. Demand is an assumed figure, set a little above what the
built-in rule delivers: 620, 1,050 and 1,000 loads/h. Vehicles drive at
1.5 m/s and take 4 s to pick up or drop a load. So the fleet is busy and some
demand always goes undelivered, as on the corridor above.

**The method.** It is the same as for the corridor, scaled down to fit a
shared laptop. CMA-ES trains `fleet.linear` weights over (distance, oldest
wait, waiting, unclaimed) on seeds 1–3, maximising loads delivered, with a
budget of 300 one-hour runs and optimiser seed 1. Then the built-in rule, the
trained weights and two controls run on 20 held-out seeds, 101–120. Runs are
paired by seed with common random numbers, and the interval is the 95%
Student t interval of the per-seed differences. The seed lists and the budget
were set before any results were run.

The two controls:

- **Null control:** `fleet.random`, as in the corridor study: a policy with
  nothing learned in it. If the comparison called it a gain, the method would
  be finding gains in noise.
- **Shuffled weights:** the trained weights in another order. This shows
  whether the gain comes from what was learned, or from any policy that is
  not the rule.

Results, in loads/h on the held-out seeds:

| Vehicles, traffic | Offered | Rule | Trained | Difference [95% interval] | Significant? | Seeds better / worse | Null control (random) | Shuffled weights |
|---|---|---|---|---|---|---|---|---|
| 10, reserve | 631 | 524.1 | 561.1 | +37.0 [29.6, 44.4] (+7.1%) | yes | 20 / 0 | −3.2 [−12.5, 6.1], no | −62.1, worse |
| 10, pibt | 632 | 610.3 | 618.9 | +8.6 [4.5, 12.7] (+1.4%) | yes | 18 / 2 | −2.2 [−4.3, −0.1], worse | −39.7, worse |
| 25, reserve | 1,056 | 898.3 | 968.0 | +69.7 [57.1, 82.3] (+7.8%) | yes | 20 / 0 | −4.3 [−17.0, 8.3], no | −118.5, worse |
| 25, pibt | 1,057 | 967.9 | 1,012.8 | +44.9 [33.0, 56.8] (+4.6%) | yes | 19 / 1 | −7.3 [−16.9, 2.2], no | −129.6, worse |
| 50, reserve | 1,022 | 901.1 | 878.0 | −23.1 [−89.9, 43.7] (−2.6%) | no | 9 / 11 | −54.6 [−85.3, −24.0], worse | −5.0, no |
| 50, pibt | 1,023 | 923.0 | 789.7 | −133.3 [−183.7, −82.8] (−14.4%) | yes, worse | 0 / 20 | −84.8 [−134.0, −35.6], worse | −173.6, worse |

How long vehicles on their way to a pickup or drop-off stood still, and
lockups:

| Vehicles, traffic | Share of the way standing still, rule → trained (difference) | Longest one vehicle stood still, rule / trained | Lockups (all arms) |
|---|---|---|---|
| 10, reserve | 44.2% → 42.9% (−1.4 points [−1.8, −0.9]) | 47 s / 47 s | 0 |
| 10, pibt | 35.9% → 34.8% (−1.1 [−1.4, −0.7]) | 40 s / 32 s | 0 |
| 25, reserve | 47.0% → 45.8% (−1.2 [−1.8, −0.6]) | 73 s / 92 s | 0 |
| 25, pibt | 43.9% → 42.8% (−1.1 [−1.6, −0.6]) | 69 s / 71 s | 0 |
| 50, reserve | 57.2% → 60.0% (+2.8 [−1.9, 7.6]) | 303 s / 410 s | 0 |
| 50, pibt | 55.6% → 62.4% (+6.7 [3.3, 10.1]) | 432 s / 670 s | 0 |

The fleet-wide stall (no vehicle starting a move) was at most 7 s in every
run.

**What this shows.**

- At 10 and 25 vehicles, the trained weights deliver more than the rule on
  almost every held-out seed: 1–8% more. The gain is smaller with PIBT,
  where the rule is already better. Vehicles also stand still a little less.
  The trained weights are much alike in all four cases: −1.8 to −2.7 on
  distance, +1.9 to +2.9 on oldest wait, −2.1 to −2.8 on loads waiting and
  +2.6 to +4.5 on loads not yet claimed.
- **At 50 vehicles the gain vanishes.** With reservation traffic the trained
  weights are no better than the rule. With PIBT they are clearly worse: 14%
  fewer loads, less on all 20 held-out seeds, and vehicles stand still more.
  On the training seeds they had looked better: +75.7 loads/h (reserve) and
  +9.7 (PIBT) against the rule on the same three seeds. So training fitted
  the luck of three seeds and did not carry over. The 50-vehicle grid is
  congested: over half the time on the way is spent standing still, the
  rule's vehicles are busy only about 60% of the time, and runs vary much
  more from seed to seed (the rule delivers 711 to 1,018 loads/h,
  against 863 to 931 at 25 vehicles). Three training seeds aren't enough
  there.
- **The null control finds no gain.** `fleet.random` was never significantly
  better than the rule; at 10 vehicles with PIBT and at 50 vehicles it was
  significantly worse, which is a real difference, not a false gain. The
  shuffled weights are much worse at 10 and 25 vehicles (6–13% fewer loads),
  so the gain there comes from the learned weights, not from leaving the rule.
- No run of any arm had a lockup the fleet detected.

**What it does not show.** Each case was trained once, with one optimiser
seed, one budget and three training seeds. The corridor study above found
that training's own luck matters, so a second training run could end
elsewhere. Whether more training seeds would rescue the 50-vehicle case is
not tested. The four features say nothing about traffic, which may be
why a linear score can't help where congestion sets the pace; that is a guess,
not a result. The objective is throughput on an overloaded layout, so the
trained weights may serve some pickups less (not measured here; see the
corridor study for the same caution). And these are invented grids with
assumed demand: other layouts can behave differently.

Each case took 1–6 minutes on a busy laptop (about 17 minutes for all six).
The full run is not pinned in the tests; its JSON, with the commit, engine
version, date and seeds, is in `bench/results/dispatch-scale.json`.
`test/dispatch-scale.test.ts` runs `--quick` (10 vehicles, short runs) and
checks the shape of the output and that it repeats exactly.

```sh
npx tsx bench/dispatch-scale.ts                                   # all six cases, as a table
npx tsx bench/dispatch-scale.ts --json --size 50 --traffic pibt   # one case, as JSON
npx tsx bench/dispatch-scale.ts --quick --json                    # CI-sized
```
