"""Decisions with nothing to choose never reach the agent (the built-in rule handles them)."""

import os
import pathlib

import numpy as np
import pytest

from openflow3d_gym import EnvServer, Openflow3dEnv
from openflow3d_gym.server import EnvServerError

ROOT = pathlib.Path(__file__).resolve().parents[3]
os.environ.setdefault("OPENFLOW3D_ENV", str(ROOT / "bin" / "openflow3d-env.mjs"))
DC = str(ROOT / "examples" / "scenarios" / "distribution-centre.json")
FC = str(ROOT / "examples" / "scenarios" / "fulfilment-centre.json")


def first_valid(obs, info=None):
    return int(np.flatnonzero(obs["mask"])[0])


def test_release_driving_never_offers_an_empty_mask():
    # On the fulfilment centre, order release is often asked with every station full:
    # those decisions used to reach the agent with an all-zero mask (978 of 2054 steps).
    env = Openflow3dEnv(FC, drive=["release"], horizon=1800, invalid_action="error")
    obs, info = env.reset(seed=1)
    steps = 0
    while True:
        assert obs["mask"].any(), f"step {steps}: all-zero mask for {info['decision']}"
        assert info["decision"]["choices"], info["decision"]
        obs, r, term, trunc, info = env.step(first_valid(obs))
        steps += 1
        if term or trunc:
            break
    # With invalid_action="error" the episode can be finished by always taking a real choice.
    assert steps > 50
    assert env.kpis()["Orders completed"] > 0
    env.close()


def test_two_agents_release_and_forklifts_finish_an_episode():
    pytest.importorskip("pettingzoo")
    from openflow3d_gym import Openflow3dParallelEnv

    env = Openflow3dParallelEnv(FC, drive=["forklifts", "release"], horizon=1800, invalid_action="error")
    obs, infos = env.reset(seed=2)
    steps = 0
    while env.agents:
        actions = {}
        for a in env.agents:
            m = infos[a]["action_mask"]
            # An agent with a decision always has at least one real choice; one without has nothing to answer.
            if m.any():
                actions[a] = int(np.flatnonzero(m)[0])
        obs, rewards, terms, truncs, infos = env.step(actions)
        steps += 1
    assert steps > 50
    env.close()


def test_parallel_api_with_two_agents():
    pytest.importorskip("pettingzoo")
    from pettingzoo.test import parallel_api_test

    from openflow3d_gym import Openflow3dParallelEnv

    env = Openflow3dParallelEnv(FC, drive=["forklifts", "release"], horizon=600)
    parallel_api_test(env, num_cycles=200)
    env.close()


def test_server_errors_for_mistakes_that_used_to_pass_silently():
    with EnvServer() as server:
        # A reward counter nothing records gave 0 reward forever.
        with pytest.raises(EnvServerError, match=r'reward\.counters\["reject\.consumd"\].*nothing records'):
            Openflow3dEnv(DC, drive=["forklifts"], reward={"counters": {"reject.consumd": 1}}, server=server)
        # A drive id that names nothing is caught when the environment is made, not at reset.
        with pytest.raises(EnvServerError, match='no fleet, crew or order release with id "nope"'):
            Openflow3dEnv(DC, drive=["nope"], server=server)
        # A misspelt param is an error naming it.
        with pytest.raises(EnvServerError, match=r'unknown param "horizn" \(did you mean "horizon"\?\)'):
            server.call("create", scenario=DC, drive=["forklifts"], horizn=60)
        # close needs the id create returned: "1" used to return true and close nothing.
        env = server.call("create", scenario=DC, drive=["forklifts"])["env"]
        with pytest.raises(EnvServerError, match="env must be an environment id"):
            server.call("close", env=str(env))
        assert server.call("close", env=env) is True
        with pytest.raises(EnvServerError, match=f"No environment {env}"):
            server.call("close", env=env)
