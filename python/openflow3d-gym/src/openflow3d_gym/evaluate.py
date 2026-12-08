"""Evaluate scenario variants for optimisers such as Optuna or pymoo."""

from __future__ import annotations

from typing import Any, Sequence

from .server import EnvServer


def evaluate(
    scenario: dict | str,
    variables: Sequence[dict],
    candidates: Sequence[Sequence[Any] | dict],
    seeds: Sequence[int] = (1, 2, 3),
    duration: float | None = None,
    objective: str | None = None,
    server: EnvServer | None = None,
) -> list[dict]:
    """Run each candidate over the same seeds (common random numbers).

    ``variables`` are ``{"name", "path", "type", "min", "max", "choices"}``
    (see the openflow3d docs, ``docs/optimisation.md``); a candidate is a list
    of values in that order, or a dict by name. Returns, per candidate,
    ``{"values", "objective", "perSeed", "kpis"}`` where ``objective`` and each
    KPI are summaries ``{"mean", "sd", "half", "low", "high", "n", "level"}``.
    """
    own = server is None
    server = server or EnvServer()
    try:
        return server.call(
            "evaluate",
            scenario=scenario,
            variables=list(variables),
            candidates=[c if isinstance(c, dict) else list(c) for c in candidates],
            seeds=list(seeds),
            duration=duration,
            objective=objective,
        )
    finally:
        if own:
            server.close()
