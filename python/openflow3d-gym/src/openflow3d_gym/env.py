"""A Gymnasium environment: one decision per step."""

from __future__ import annotations

import warnings
from typing import Any

import gymnasium as gym
import numpy as np
from gymnasium import spaces

from .server import EnvServer, _operations


def _choice_index(action) -> int:
    """An action as a choice index: a whole number (a 0-d array of one is fine); 1.7 or "1" is an error, not truncated."""
    a = np.asarray(action)
    if a.shape != () or a.dtype == np.bool_:
        raise ValueError(f"action must be one choice index (a whole number), not {action!r}")
    if np.issubdtype(a.dtype, np.integer):
        return int(a)
    if np.issubdtype(a.dtype, np.floating) and np.isfinite(a) and float(a).is_integer():
        return int(a)
    raise ValueError(f"action must be a whole number (a choice index), not {action!r}")


def _cut_info(d, max_choices: int) -> dict[str, int]:
    """How many real choices a decision had and how many were cut off past ``max_choices`` (with a warning)."""
    if d is None:
        return {"choices_available": 0, "choices_cut": 0}
    available = int(d.get("available", len(d["choices"])))
    cut = max(0, available - max_choices)
    if cut:
        warnings.warn(f"a {d['point']} decision of {d['owner']} had {available} choices but max_choices is {max_choices}; the agent never sees the last {cut} (info['choices_cut']). Raise max_choices to offer them all.", stacklevel=3)
    return {"choices_available": available, "choices_cut": cut}


MAX_CHOICES = 4096  # as the server (src/ai/env.ts)
MAX_HORIZON = 2_592_000  # 30 days, SCENARIO_LIMITS.maxDuration


def _check_limits(horizon, max_choices) -> None:
    """Clear errors for a horizon or max_choices the server would reject or misuse."""
    if isinstance(max_choices, bool) or not isinstance(max_choices, (int, np.integer)) or not 1 <= max_choices <= MAX_CHOICES:
        raise ValueError(f"max_choices must be a whole number from 1 to {MAX_CHOICES}, not {max_choices!r}")
    if horizon is not None and (isinstance(horizon, bool) or not isinstance(horizon, (int, float, np.integer, np.floating)) or not np.isfinite(horizon) or not 0 < horizon <= MAX_HORIZON):
        raise ValueError(f"horizon must be a finite number of seconds > 0 and at most {MAX_HORIZON} (30 days), not {horizon!r}")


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

    A decision with more than ``max_choices`` real choices offers only the
    first ``max_choices``: ``info["choices_available"]`` counts them all,
    ``info["choices_cut"]`` the ones left out, and a warning says so.

    ``invalid_action`` says what an action that is not a real choice (masked
    out or out of range) does: ``"first"`` (default) takes the first choice,
    ``"error"`` raises ``EnvServerError``. An action that is not a whole number
    (``1.7``) always raises ``ValueError``. ``horizon`` must be finite and > 0,
    ``max_choices`` at least 1.

    ``operations`` is the operations file the scenario is run with (a dict or a
    path): booked trucks, people picking, shifts. Rewards can count what it adds.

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
        operations: dict | str | None = None,
    ):
        super().__init__()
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
            **_cut_info(d, self.max_choices),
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
        r = self._server.call("step", env=self._env, actions={str(d["id"]): _choice_index(action)})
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
