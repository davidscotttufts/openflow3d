"""Gymnasium and PettingZoo environments for openflow3d scenarios.

The simulation runs in Node (the ``openflow3d-env`` server from the openflow3d
npm package); this package talks to it over stdio.
"""

from .server import EnvServer
from .env import Openflow3dEnv
from .evaluate import evaluate

__all__ = ["EnvServer", "Openflow3dEnv", "Openflow3dParallelEnv", "evaluate"]


def __getattr__(name):
    # PettingZoo is optional.
    if name == "Openflow3dParallelEnv":
        from .parallel import Openflow3dParallelEnv

        return Openflow3dParallelEnv
    raise AttributeError(name)
