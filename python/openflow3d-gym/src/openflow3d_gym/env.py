"""A Gymnasium environment: one decision per step."""

from __future__ import annotations

from typing import Any

import gymnasium as gym
import numpy as np
from gymnasium import spaces

from .server import EnvServer


class Openflow3dEnv(gym.Env):
    """An openflow3d scenario where the agent makes the driven decisions.

    Each step answers one decision: the action is a choice index (a row of
    ``observation["features"]``); ``observation["mask"]`` (also
    ``info["action_mask"]``) marks the real choices. When several decisions wait
    at once, they come one per step with no simulated time in between. Rewards
    count loads delivered (or the scenario's ``reward`` counters).

    ``reset(seed=s)`` runs the scenario with seed ``s``, so episodes are exactly
    repeatable. Reward earned before the first decision (Gymnasium's ``reset``
    returns none) is in ``info["reset_reward"]``. The time limit (``horizon``
    seconds) ends an episode with ``truncated=True``.

    ``invalid_action`` says what an action that is not a real choice (masked
    out or out of range) does: ``"first"`` (default) takes the first choice,
    ``"error"`` raises ``EnvServerError``.

    The feature Box is unbounded on purpose: features are raw quantities
    (metres, seconds waited, load counts, priorities) with no natural upper
    limit, and priorities can be negative. Normalise them in the agent (for
    example with ``VecNormalize``) rather than relying on the bounds.
    """

    metadata = {"render_modes": []}

    def __init__(
        self,
        scenario: dict | str,
        drive: list[str],
        reward: dict | None = None,
        horizon: float | None = None,
        max_choices: int = 16,
        server: EnvServer | None = None,
        invalid_action: str = "first",
    ):
        super().__init__()
        if invalid_action not in ("first", "error"):
            raise ValueError(f'invalid_action must be "first" or "error", not {invalid_action!r}')
        self._own = server is None
        self._server = server or EnvServer()
        info = self._server.call("create", scenario=scenario, drive=drive, reward=reward, horizon=horizon, maxChoices=max_choices, invalidAction=invalid_action)
        self._env = info["env"]
        self.max_choices = info["maxChoices"]
        self.feature_count = info["featureCount"]
        self.feature_names = info["features"]
        self.observation_space = spaces.Dict(
            {
                "features": spaces.Box(-np.inf, np.inf, shape=(self.max_choices, self.feature_count), dtype=np.float64),
                "mask": spaces.MultiBinary(self.max_choices),
            }
        )
        self.action_space = spaces.Discrete(self.max_choices)
        self._decisions: list[dict] = []
        self._t = 0.0

    def _obs(self) -> dict[str, np.ndarray]:
        if not self._decisions:
            return {"features": np.zeros((self.max_choices, self.feature_count)), "mask": np.zeros(self.max_choices, dtype=np.int8)}
        d = self._decisions[0]
        return {"features": np.asarray(d["features"], dtype=np.float64), "mask": np.asarray(d["mask"], dtype=np.int8)}

    def _info(self) -> dict[str, Any]:
        d = self._decisions[0] if self._decisions else None
        return {
            "action_mask": self._obs()["mask"],
            "t": self._t,
            "decision": None if d is None else {"owner": d["owner"], "point": d["point"], "view": d["view"], "choices": d["choices"]},
            "waiting": len(self._decisions),
        }

    def reset(self, *, seed: int | None = None, options: dict | None = None):
        super().reset(seed=seed)
        if seed is None:
            seed = int(self.np_random.integers(1, 2**31 - 1))
        r = self._server.call("reset", env=self._env, seed=int(seed))
        self._decisions, self._t = r["decisions"], r["t"]
        info = self._info()
        info["reset_reward"] = float(r["reward"])
        return self._obs(), info

    def step(self, action):
        if not self._decisions:
            return self._obs(), 0.0, False, True, self._info()
        d = self._decisions[0]
        r = self._server.call("step", env=self._env, actions={str(d["id"]): int(action)})
        self._decisions, self._t = r["decisions"], r["t"]
        return self._obs(), float(r["reward"]), bool(r["terminated"]), bool(r["truncated"]), self._info()

    def kpis(self) -> dict[str, float]:
        return {k["name"]: k["value"] for k in self._server.call("kpis", env=self._env)}

    def close(self):
        try:
            self._server.call("close", env=self._env)
        except Exception:
            pass
        if self._own:
            self._server.close()
