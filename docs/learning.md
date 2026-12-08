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
to `maxChoices` (default 16), with a mask that marks the real rows:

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
`reward: { counters: { 'out.consumed': 1 }, perSecond: -0.01 }`.

**Repeatability.** The same seed and the same answers always give the same
episode. If several decisions wait at once, they come one after another with
no simulated time in between.

## From Python

`openflow3d-env` serves environments as JSON lines over stdio, and one process
can hold many environments. The Python package `openflow3d-gym` (in
`python/openflow3d-gym`) wraps it as a Gymnasium environment and a PettingZoo
parallel environment. It passes `gymnasium.utils.env_checker.check_env` and
`pettingzoo.test.parallel_api_test`, which run in CI.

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
