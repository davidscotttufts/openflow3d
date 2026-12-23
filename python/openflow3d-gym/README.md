# openflow3d-gym

[Gymnasium](https://gymnasium.farama.org) and [PettingZoo](https://pettingzoo.farama.org)
environments for [openflow3d](https://github.com/davidscotttufts/openflow3d)
scenarios: train or test an agent that dispatches forklifts and AMRs, assigns
people to tasks, or releases orders to pick stations.

The simulation runs in Node (the `openflow3d-env` server from the `openflow3d`
npm package); this package talks to it over stdio, so an environment step costs
one round trip and episodes are exactly repeatable for a given seed.

It needs Python 3.10 or later and Node. Install both packages in your project's folder:

```sh
npm install openflow3d@latest                    # the simulator and openflow3d-env
pip install openflow3d-gym                     # this package
pip install "openflow3d-gym[pettingzoo]"       # with multi-agent support
```

Run Python from that folder: the server is started with
`npx --no-install openflow3d-env`. The example below uses the
[distribution centre](https://github.com/davidscotttufts/openflow3d/blob/main/examples/scenarios/distribution-centre.json)
scenario; any openflow3d scenario file works.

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
- **Choices past `max_choices`** (default 16) are cut off: the agent sees
  only the first `max_choices`. `info["choices_available"]` counts a
  decision's real choices, `info["choices_cut"]` the ones left out, and a
  warning says so. A policy deployed inside openflow3d (`fleet.linear`,
  `fleet.mlp`) scores every choice, so set `max_choices` high enough that
  nothing is cut while training.
- **Rewards** count what the scenario delivers by default: loads into sinks,
  loads onto outbound trucks and order lines picked; pass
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

To work from a clone of the openflow3d repository instead: `npm ci && npm run build`,
`pip install -e python/openflow3d-gym`, and set `OPENFLOW3D_ENV` to the path of
`bin/openflow3d-env.mjs`.

Apache-2.0.
