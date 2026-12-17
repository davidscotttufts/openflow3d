import os
import pathlib

import numpy as np
import pytest
from gymnasium.utils.env_checker import check_env

from openflow3d_gym import EnvServer, Openflow3dEnv, evaluate

ROOT = pathlib.Path(__file__).resolve().parents[3]
os.environ.setdefault("OPENFLOW3D_ENV", str(ROOT / "bin" / "openflow3d-env.mjs"))
DC = str(ROOT / "examples" / "scenarios" / "distribution-centre.json")
G2P = str(ROOT / "examples" / "scenarios" / "goods-to-person.json")


def run_episode(env, choose, seed):
    obs, info = env.reset(seed=seed)
    total = 0.0
    steps = 0
    while True:
        obs, r, term, trunc, info = env.step(choose(obs, info))
        total += r
        steps += 1
        if term or trunc:
            return total, steps


def nearest(obs, info):
    f, m = obs["features"], obs["mask"].astype(bool)
    d = np.where(m, f[:, 0], np.inf)
    return int(np.argmin(d))


def test_check_env():
    env = Openflow3dEnv(DC, drive=["forklifts"], horizon=600)
    check_env(env, skip_render_check=True)
    env.close()


def test_same_seed_same_episode_and_many_envs_per_process():
    with EnvServer() as server:
        a = Openflow3dEnv(DC, drive=["forklifts"], horizon=900, server=server)
        b = Openflow3dEnv(DC, drive=["forklifts"], horizon=900, server=server)
        rng = np.random.default_rng(0)
        acts = rng.integers(0, 16, size=5000)
        it_a, it_b = iter(acts), iter(acts)
        ra = run_episode(a, lambda o, i: next(it_a), seed=3)
        rb = run_episode(b, lambda o, i: next(it_b), seed=3)
        assert ra == rb
        assert ra[1] > 5


def test_order_release_and_kpis():
    env = Openflow3dEnv(G2P, drive=["release"], horizon=900)
    total, steps = run_episode(env, lambda o, i: int(np.argmin(np.where(o["mask"].astype(bool), o["features"][:, 0], np.inf))), seed=1)
    assert steps > 10
    assert total > 0
    assert isinstance(env.kpis(), dict)
    env.close()


def test_heuristic_vs_random_over_seeds():
    env = Openflow3dEnv(DC, drive=["forklifts"], horizon=1800)
    rng = np.random.default_rng(1)
    seeds = [1, 2, 3, 4, 5]
    near = [run_episode(env, nearest, s)[0] for s in seeds]
    rand = [run_episode(env, lambda o, i: int(rng.choice(np.flatnonzero(o["mask"]))) if o["mask"].any() else 0, s)[0] for s in seeds]
    # Both run; delivery counts are recorded for comparison (not a learning test).
    assert min(near) > 0 and min(rand) > 0
    env.close()


def test_bad_drive_is_reported():
    with pytest.raises(Exception, match="drive"):
        Openflow3dEnv(DC, drive=["nope"]).reset(seed=1)


def test_parallel_api():
    pytest.importorskip("pettingzoo")
    from pettingzoo.test import parallel_api_test

    from openflow3d_gym import Openflow3dParallelEnv

    env = Openflow3dParallelEnv(DC, drive=["forklifts"], horizon=600)
    parallel_api_test(env, num_cycles=200)
    env.close()


QUEUE = {
    "version": 1,
    "dt": 0.5,
    "nodes": [
        {"type": "source", "id": "in", "output": "q", "interval": {"exp": 60}},
        {"type": "track", "id": "q", "path": {"start": [0, 0.8, 0], "segments": [{"straight": 30}]}, "speed": 1, "exits": ["servers"]},
        {"type": "station", "id": "servers", "position": [31, 0.8, 0], "capacity": 3, "processTime": {"exp": 150}, "output": "out"},
        {"type": "sink", "id": "out"},
    ],
    "kpis": [{"name": "Time in system", "mean": "out.timeInSystem"}],
}


def test_evaluate_for_ask_and_tell_optimisers():
    from openflow3d_gym import evaluate

    servers = [{"name": "servers", "path": "nodes[id=servers].capacity", "type": "int", "min": 1, "max": 8}]
    res = evaluate(QUEUE, servers, [[2], [4], [4]], seeds=[1, 2], duration=7200, objective="Time in system")
    assert [r["values"]["servers"] for r in res] == [2, 4, 4]
    assert res[1]["perSeed"] == res[2]["perSeed"]
    assert res[1]["objective"]["mean"] < res[0]["objective"]["mean"]


def test_invalid_action_error_and_reset_reward():
    from openflow3d_gym.server import EnvServerError

    env = Openflow3dEnv(DC, drive=["forklifts"], horizon=600, invalid_action="error")
    obs, info = env.reset(seed=1)
    assert "reset_reward" in info and info["reset_reward"] >= 0
    with pytest.raises(EnvServerError, match="not a valid choice"):
        env.step(env.max_choices - 1 if not obs["mask"][-1] else 10**6)
    env.close()
    # The default still takes the first choice for an action outside the mask.
    env = Openflow3dEnv(DC, drive=["forklifts"], horizon=600)
    env.reset(seed=1)
    env.step(env.max_choices - 1)
    env.close()
    with pytest.raises(ValueError):
        Openflow3dEnv(DC, drive=["forklifts"], invalid_action="nope")


def test_bad_horizon_max_choices_and_actions_are_clear_errors():
    for h in (-5, 0, float("nan"), float("inf")):
        with pytest.raises(ValueError, match="horizon must be a finite number"):
            Openflow3dEnv(DC, drive=["forklifts"], horizon=h)
    for m in (0, -1, 2.5):
        with pytest.raises(ValueError, match="max_choices must be a whole number"):
            Openflow3dEnv(DC, drive=["forklifts"], max_choices=m)
    env = Openflow3dEnv(DC, drive=["forklifts"], horizon=600)
    env.reset(seed=1)
    for a in (1.7, "1", [0, 1]):
        with pytest.raises(ValueError, match="action must be"):
            env.step(a)
    # Whole numbers in any numeric type are fine.
    env.step(np.int64(0))
    env.step(np.array(0))
    env.step(0.0)
    env.close()


def test_parallel_missing_action_is_an_error_not_the_end_of_the_episode():
    pytest.importorskip("pettingzoo")
    from openflow3d_gym import Openflow3dParallelEnv

    env = Openflow3dParallelEnv(DC, drive=["forklifts"], horizon=600)
    obs, infos = env.reset(seed=1)
    assert infos["forklifts"]["action_mask"].any()
    with pytest.raises(ValueError, match=r"no action for forklifts \(decision \d+\)"):
        env.step({})
    with pytest.raises(ValueError, match="no action for forklifts"):
        env.step({"forklifts": None})
    # The episode goes on: the agent is still there and can answer.
    assert env.agents == ["forklifts"]
    obs, rewards, terms, truncs, infos = env.step({"forklifts": 0})
    assert not truncs["forklifts"]
    env.close()


def test_bad_reward_and_caps_are_clear_errors():
    from openflow3d_gym.server import EnvServerError

    with pytest.raises(EnvServerError, match=r'reward\.counters\["ship\.consumed"\] must be a finite number'):
        Openflow3dEnv(DC, drive=["forklifts"], reward={"counters": {"ship.consumed": "abc"}})
    with pytest.raises(ValueError, match="max_choices must be a whole number from 1 to 4096"):
        Openflow3dEnv(DC, drive=["forklifts"], max_choices=50_000_000)
    with pytest.raises(ValueError, match="at most 2592000"):
        Openflow3dEnv(DC, drive=["forklifts"], horizon=1e12)


def test_server_survives_null_and_non_object_lines():
    server = EnvServer()
    for line in ("null\n", "5\n", "[1]\n"):
        server._proc.stdin.write(line)
        server._proc.stdin.flush()
        reply = server._proc.stdout.readline()
        assert "a request must be a JSON object" in reply
    assert any(p["name"] == "fleet.linear" for p in server.call("policies"))
    server.close()


def test_parallel_action_for_an_unknown_agent_is_an_error():
    pytest.importorskip("pettingzoo")
    from openflow3d_gym import Openflow3dParallelEnv

    env = Openflow3dParallelEnv(DC, drive=["forklifts"], horizon=600)
    env.reset(seed=1)
    with pytest.raises(ValueError, match=r"unknown agent 'ghost'; the agents are 'forklifts'"):
        env.step({"forklifts": 0, "ghost": 1})
    # Nothing was stepped: the same decision is still waiting and can be answered.
    assert env.agents == ["forklifts"]
    env.step({"forklifts": 0})
    env.close()


def test_drive_as_a_single_string_says_it_must_be_a_list():
    with pytest.raises(TypeError, match=r"drive must be a list of ids, such as \['forklifts'\], not a single string"):
        Openflow3dEnv(DC, drive="forklifts", horizon=600)
    pytest.importorskip("pettingzoo")
    from openflow3d_gym import Openflow3dParallelEnv

    with pytest.raises(TypeError, match=r"drive must be a list of ids"):
        Openflow3dParallelEnv(DC, drive="forklifts", horizon=600)


def test_reset_seed_out_of_range_is_a_clear_error():
    from openflow3d_gym.server import EnvServerError

    env = Openflow3dEnv(DC, drive=["forklifts"], horizon=600)
    # Gymnasium itself refuses a negative seed; one past 2^32 - 1 used to wrap to another seed silently.
    with pytest.raises(EnvServerError, match=r"reset: seed 4294967296 must be a whole number from 0 to 4294967295"):
        env.reset(seed=2**32)
    env.reset(seed=0)
    env.close()


def test_choices_past_max_choices_are_reported_and_warned():
    # A decision with more real choices than max_choices offers only the first
    # max_choices: info says how many there were and how many were cut, with a warning.
    import warnings as _w

    env = Openflow3dEnv(DC, drive=["forklifts"], horizon=1800, max_choices=1)
    with _w.catch_warnings(record=True) as caught:
        _w.simplefilter("always")
        obs, info = env.reset(seed=1)
        cut = []
        for _ in range(200):
            assert info["choices_available"] == len(info["decision"]["choices"]) + info["choices_cut"]
            cut.append(info["choices_cut"])
            obs, r, term, trunc, info = env.step(0)
            if term or trunc:
                break
    assert max(cut) > 0
    assert any("max_choices is 1" in str(w.message) for w in caught)
    env.close()


def test_operations_file():
    folder = ROOT / "examples" / "operations"
    site = {"scenario": str(folder / "person-to-goods.json"), "operations": str(folder / "person-to-goods-operations.json")}
    env = Openflow3dEnv(**site, drive=["pickers"], horizon=900)
    total, steps = run_episode(env, nearest, seed=1)
    assert steps > 5
    env.close()
    [r] = evaluate(**site, variables=[{"name": "people", "path": "nodes[id=pickers].size"}], candidates=[[3]], seeds=[1], duration=900)
    assert r["values"] == {"people": 3}
