# openflow3d-gym

[Gymnasium](https://gymnasium.farama.org) and [PettingZoo](https://pettingzoo.farama.org)
environments for [openflow3d](https://github.com/davidscotttufts/openflow3d)
scenarios: train or test an agent that dispatches forklifts and AMRs, assigns
people to tasks, or releases orders to pick stations.

The simulation runs in Node (the `openflow3d-env` server from the `openflow3d`
npm package); this package talks to it over stdio, so an environment step costs
one round trip and episodes are exactly repeatable for a given seed.

```sh
npm install openflow3d          # the simulator
pip install openflow3d-gym      # this package (add [pettingzoo] for multi-agent)
```

```python
from openflow3d_gym import Openflow3dEnv

env = Openflow3dEnv("distribution-centre.json", drive=["forklifts"], horizon=3600)
obs, info = env.reset(seed=1)
done = False
while not done:
    # obs["features"]: one row per choice (distance, oldest wait, waiting, unclaimed)
    # obs["mask"]: which rows are real choices
    action = int(obs["features"][:, 0].argmin()) if obs["mask"].any() else 0
    obs, reward, terminated, truncated, info = env.step(action)
    done = terminated or truncated
```

- **Actions** are choice indices. Each decision lists its choices as rows of
  features: vehicle–pickup pairs for fleets, waiting tasks for crews, stations
  for order release. Use `obs["mask"]` (or `info["action_mask"]`) for masking.
  An action outside the mask takes the first choice; pass
  `invalid_action="error"` to raise instead (useful while debugging masking).
  A decision with nothing to choose (every station full, no reachable pickup)
  is never offered: the built-in rule handles it. So the mask of a decision
  always has at least one real choice, and in `Openflow3dParallelEnv` an agent
  with an all-zero mask simply has nothing to decide this step.
- **Observations** are raw features (metres, seconds, counts, priorities), so
  the Box is unbounded; normalise in your agent.
- **Rewards** count loads delivered into sinks by default; pass
  `reward={"counters": {"out.consumed": 1}, "perSecond": -0.01}` to change it.
  Reward earned before the first decision is in `info["reset_reward"]` after
  `reset`.
- **Seeds:** `reset(seed=s)` runs the scenario with seed `s`.
- **Many environments per process:** pass one `EnvServer()` to several environments.
- **Multi-agent:** `Openflow3dParallelEnv` makes each driven fleet, crew or
  release an agent with a shared reward.
- **Deploying a trained policy:** a linear scorer or a small ReLU network over
  the same features runs inside openflow3d itself, with no Python, as the
  scenario policy `{"name": "fleet.mlp", "params": {"net": {...}}}` (see the
  openflow3d docs, `docs/learning.md`).

Set `OPENFLOW3D_ENV` to the path of `bin/openflow3d-env.mjs` to use a local checkout.

Apache-2.0.
