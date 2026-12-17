"""A PettingZoo parallel environment: one agent per driven fleet, crew or release."""

from __future__ import annotations

import functools

import numpy as np
from gymnasium import spaces
from pettingzoo import ParallelEnv

from .env import _check_limits, _choice_index, _cut_info
from .server import EnvServer, _operations


class Openflow3dParallelEnv(ParallelEnv):
    """Each driven piece of equipment is an agent.

    Every step, each agent with a decision waiting answers it (a choice index);
    agents with nothing to decide get an all-zero mask and their action is
    ignored. All agents share the reward. A crew with several people free
    decides for them one at a time.
    """

    metadata = {"name": "openflow3d_v0", "render_modes": []}

    def __init__(self, scenario, drive, reward=None, horizon=None, max_choices=16, server: EnvServer | None = None, invalid_action: str = "first", operations=None):
        if invalid_action not in ("first", "error"):
            raise ValueError(f'invalid_action must be "first" or "error", not {invalid_action!r}')
        _check_limits(horizon, max_choices)
        if isinstance(drive, str):
            raise TypeError(f"drive must be a list of ids, such as [{drive!r}], not a single string")
        self._own = server is None
        self._server = server or EnvServer()
        info = self._server.call("create", scenario=scenario, **_operations(operations), drive=drive, reward=reward, horizon=None if horizon is None else float(horizon), maxChoices=int(max_choices), invalidAction=invalid_action)
        self._env = info["env"]
        self.max_choices = info["maxChoices"]
        self.feature_count = info["featureCount"]
        self.possible_agents = list(drive)
        self.agents: list[str] = []
        self._decisions: list[dict] = []

    @functools.lru_cache(maxsize=None)
    def observation_space(self, agent):
        return spaces.Dict(
            {
                "features": spaces.Box(-np.inf, np.inf, shape=(self.max_choices, self.feature_count), dtype=np.float64),
                "mask": spaces.MultiBinary(self.max_choices),
            }
        )

    @functools.lru_cache(maxsize=None)
    def action_space(self, agent):
        return spaces.Discrete(self.max_choices)

    def _first(self, agent):
        return next((d for d in self._decisions if d["owner"] == agent), None)

    def _observe(self, agent):
        d = self._first(agent)
        if d is None:
            return {"features": np.zeros((self.max_choices, self.feature_count)), "mask": np.zeros(self.max_choices, dtype=np.int8)}
        return {"features": np.asarray(d["features"], dtype=np.float64), "mask": np.asarray(d["mask"], dtype=np.int8)}

    def _infos(self):
        return {a: {"action_mask": self._observe(a)["mask"], **_cut_info(self._first(a), self.max_choices)} for a in self.agents}

    def reset(self, seed=None, options=None):
        if seed is None:
            seed = int(np.random.default_rng().integers(1, 2**31 - 1))
        r = self._server.call("reset", env=self._env, seed=int(seed))
        self._decisions = r["decisions"]
        self.agents = [] if r["truncated"] else list(self.possible_agents)
        infos = self._infos()
        # Reward earned before the first decision (reset returns no reward).
        for a in infos:
            infos[a]["reset_reward"] = float(r["reward"])
        return {a: self._observe(a) for a in self.agents}, infos

    def step(self, actions):
        if not self.agents:
            # The episode is over (PettingZoo: nothing left to step); reset() starts the next.
            return {}, {}, {}, {}, {}
        if not isinstance(actions, dict):
            raise TypeError(f"actions must be a dict of agent -> choice index, not {type(actions).__name__}")
        # An agent that isn't one of this environment's (a typo, say) would otherwise be silently ignored.
        unknown = [a for a in actions if a not in self.possible_agents]
        if unknown:
            raise ValueError("unknown agent " + ", ".join(repr(a) for a in unknown) + "; the agents are " + ", ".join(repr(a) for a in self.possible_agents))
        answers = {}
        missing = []
        for a in self.agents:
            d = self._first(a)
            if d is None:
                continue
            if a not in actions or actions[a] is None:
                missing.append(f"{a} (decision {d['id']})")
            else:
                answers[str(d["id"])] = _choice_index(actions[a])
        # An agent with a decision waiting must answer it: leaving it out is a bug in the caller, not the end of the episode.
        if missing:
            raise ValueError("no action for " + ", ".join(missing) + "; every agent with a decision waiting needs one (see infos[agent]['action_mask'])")
        r = self._server.call("step", env=self._env, actions=answers)
        self._decisions = r["decisions"]
        live = list(self.agents)
        obs = {a: self._observe(a) for a in live}
        rewards = {a: float(r["reward"]) for a in live}
        terms = {a: bool(r["terminated"]) for a in live}
        truncs = {a: bool(r["truncated"]) for a in live}
        infos = {a: {"action_mask": obs[a]["mask"], **_cut_info(self._first(a), self.max_choices)} for a in live}
        if r["terminated"] or r["truncated"]:
            self.agents = []
        return obs, rewards, terms, truncs, infos

    def close(self):
        try:
            self._server.call("close", env=self._env)
        except Exception:
            pass
        if self._own:
            self._server.close()
