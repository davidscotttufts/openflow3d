---
name: ai-experiments
description: Run AI and decision experiments on openflow3d scenarios - custom or named dispatch policies, reinforcement-learning training through the Python Gymnasium/PettingZoo environment, parameter optimisation (CMA-ES, Optuna), recording and exact replay of decisions, and language-model deciders with call budgets. Use when someone wants to try a dispatching rule, train or evaluate an agent, tune layout parameters, let an LLM make fleet, crew or order-release decisions, or replay a run exactly.
---

# AI experiments: policies, learning, optimisation, replay, language models

Background: [docs/policies.md](../../../docs/policies.md), [docs/agents.md](../../../docs/agents.md) (simulation
agents and outside deciders), [docs/learning.md](../../../docs/learning.md),
[docs/optimisation.md](../../../docs/optimisation.md). Everything here needs `openflow3d/ai`, which is in a clone
after `npm run build` (check that the npm prerelease has it before relying on it there).

**Rule for every experiment:** the same scenario, seed and answers give the same run. Fix seeds, compare
against the built-in rule over the same seeds (paired), and save what a run decided so it can be replayed.

## 1. Pick the decision and a scenario where it matters

| Decision | Equipment | Policy kind | Driven by `drive: [id]` |
|---|---|---|---|
| which vehicle serves which pickup (`assign`), `dropoff`, `park`, `outranks` | `fleet` | `fleet.*` | yes (`assign`) |
| who takes a task, what a free person does next | `crew` | `crew.*` | yes (`chooseTask`) |
| which station gets the next order line | order `release` | `release.*` | yes (`station`) |
| storage slot, retrieval, lift and shuttle sequencing | `aisle` | `storage.*` | no (policies only) |
| chute | `sorter` | `sorter.*` | no |

A decision only matters where it limits throughput: first run the scenario and check the equipment is busy
(`node bin/openflow3d.mjs check s.json` warns about overloaded parts; MCP `explain_bottleneck` names the binding one). Dispatch
policies on an idle fleet change nothing.

## 2. Named and custom policies

Named policies go straight into scenario JSON: `"policy": "fleet.nearestLoad"` on the fleet, or
`"policy": { "name": "...", "params": {...} }`. List them with MCP `list_policies` or the table in docs/policies.md.

```sh
node bin/openflow3d.mjs compare base.json with-policy.json --seeds 1-20 --warmup 600
```

Custom policy in code: implement the decision (`FleetPolicy.assign` etc.), draw randomness only from
`ctx.rng`, return `undefined` to fall back to the built-in rule, and `registerPolicy('fleet.mine', 'fleet', make, 'description')`
to use it by name. Compare with `pairedComparison(base, variant, { seeds })`.

## 3. Reinforcement learning

TypeScript: `new ScenarioEnv(scenario, { drive: ['forklifts'], horizon: 3600 })`, `reset(seed)`, then
`step({ [decision.id]: rowIndex })`. Each decision is rows of features (one per choice) with a mask.

Python (Gymnasium and PettingZoo) from a clone; the package is not on PyPI:

```sh
npm run build
python -m venv .venv && . .venv/bin/activate
pip install -e "python/openflow3d-gym[test]"
export OPENFLOW3D_ENV="$PWD/bin/openflow3d-env.mjs"     # else it runs `npx --no-install openflow3d-env`
python -m pytest -q python/openflow3d-gym/tests          # the environment checks CI runs
```

```python
from openflow3d_gym import Openflow3dEnv
env = Openflow3dEnv("examples/scenarios/distribution-centre.json", drive=["forklifts"], horizon=3600)
obs, info = env.reset(seed=1)   # obs["features"], obs["mask"]; action = a row index
```

Train with any library (Stable-Baselines3, CleanRL, RLlib). Evaluate on **held-out seeds** against the
built-in rule. Bring the result back as JSON so it runs everywhere (CLI, workers, MCP, pages):
`fleet.linear` / `crew.linear` / `release.linear` (`{ "weights": [...] }`) or `fleet.mlp` / ... (`{ "net": { "layers": [{ "w", "b", "act" }] } }`;
PyTorch: each `nn.Linear`'s `weight.tolist()` and `bias.tolist()`). ONNX or remote models: `modelDecider({ score })`.

## 4. Optimisation

- MCP: `sweep_parameters` (given candidates, common seeds, CIs) and `optimize` (CMA-ES over decision variables,
  optional cost per unit).
- Code: `evaluateBatch(scenario, vars, candidates, { seeds, objective })`, `optimize(...)`, `surrogateSearch(...)`.
- Python: `openflow3d_gym.evaluate(...)` with Optuna or pymoo (docs/optimisation.md).

Variables are JSON paths: `{ "name": "servers", "path": "nodes[id=pack].capacity", "type": "int", "min": 1, "max": 8 }`.
Re-run the best candidate with **new** seeds before reporting it: the optimiser's own seeds flatter it.

## 5. Record and replay

```js
const log = emptyLog();
new Fleet(sim, { ...options, policy: recordPolicy(myPolicy, log) });   // record
// later, same scenario and seed:
new Fleet(sim2, { ...options, policy: replayPolicy(log, myPolicy) });  // exact replay; DivergenceError if the run differs
```

Save `log` with the scenario, seed and engine version. A replay that diverges means the model or engine changed.

## 6. Language-model deciders (budget rules)

Language models are slow and cost money per call. Follow these rules:

1. **Estimate before running.** Count the decisions the run would ask, without calling any model:

   ```sh
   node .claude/skills/ai-experiments/scripts/decision-budget.mjs s.json --drive forklifts --horizon 3600 --cap 120 --usd-per-call 0.002
   ```

   Multiply by seeds and variants and **tell the user the number of calls and the estimated cost; get their
   agreement before any run that calls a paid model.** Never start one from a loop or a sweep without that.
2. **Give the decider only sparse, high-value decisions** (order release, a supervisor's next task), not every
   vehicle move: rules (or a trained policy) for the volume, a model for a few agents.
3. **Always set budgets:** `languageModelDecider({ model, maxCalls, maxCallsPerSimHour })`. Over budget the
   built-in rule decides. Create the `DecisionDriver` with `reaskAfter: 30` (10-60 s), or each "wait" answer is
   asked again every step (one test made 6,934 calls in 600 simulated seconds).
4. **Start small:** 600 simulated seconds and one seed first; read `stats` (calls, cache hits, fallbacks, invalid
   answers, errors) and `callsPerSimHour()` before scaling up.
5. **Cache and replay:** save `llm.cache` after every run; rerun with `{ cache, offline: true }` to replay with no
   calls. Do all analysis and comparisons on replays. Use `timeBucket` or `shareKey` to share answers between
   near-identical situations.
6. **Keys stay out of the repo:** `model.complete(prompt)` is your function; read keys from the environment. Never
   write them into scenarios, logs, caches or commits.
7. In an MCP session the agent itself can be the decider: `agent_step` replays the run from the seed plus earlier
   choices and asks the next decision, with no server state.

## 7. Validate (before reporting any result)

- Determinism: run the baseline twice with the same seed; KPIs identical.
- Baseline: the built-in rule over the same seeds, paired (`compare --seeds`, `pairedComparison`); report the
  difference with its 95% interval, and say "no difference detected" when the interval includes 0.
- Held-out seeds for anything trained or tuned.
- For model deciders: calls, cache hits and fallbacks from `stats`, the budget used, and the cache file saved so
  the run replays offline.
