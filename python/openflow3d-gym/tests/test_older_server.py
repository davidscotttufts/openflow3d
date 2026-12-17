"""The package works with a server that doesn't know operations files yet (openflow3d 1.0.0-rc.8 and earlier)."""

import pytest

from openflow3d_gym import Openflow3dEnv, Openflow3dParallelEnv, evaluate


class OldServer:
    """Answers like a server from before operations files: it refuses the parameter."""

    def __init__(self):
        self.calls = []

    def call(self, method, **params):
        assert "operations" not in params, f'{method}: unknown param "operations"'
        self.calls.append(method)
        return {"env": 1, "maxChoices": 4, "featureCount": 2, "features": ["a", "b"], "agents": ["f"]}


@pytest.mark.parametrize("env", [Openflow3dEnv, Openflow3dParallelEnv])
def test_create_without_operations(env):
    server = OldServer()
    env({}, drive=["f"], server=server)
    assert server.calls == ["create"]


def test_evaluate_without_operations():
    server = OldServer()
    evaluate({}, [], [[1]], seeds=[1], server=server)
    assert server.calls == ["evaluate"]
