#!/usr/bin/env python3
"""A co-simulation participant in Python (standard library only).

It speaks openflow3d's line-delimited JSON-RPC 2.0 on stdin and stdout
(docs/cosim.md): one JSON object per line. It is the reference tank,

    dV/dt = gain * inflow - drain * V

with the inflow held over each step, so the level after a step of h seconds is
exactly V*exp(-drain*h) + (gain*inflow/drain)*(1 - exp(-drain*h)).

Run it from openflow3d with spawnParticipant({ command: 'python3', args: ['-I', 'examples/cosim/tank.py'] }).
"""
import json
import math
import sys

MODEL = {
    "cosim": 1,
    "name": "python-tank",
    "description": "The reference tank, written in Python.",
    "capabilities": {"canGetAndSetState": True, "mightReturnEarly": False},
    "variables": [
        {"name": "inflow", "type": "Float64", "causality": "input", "start": 0},
        {"name": "level", "type": "Float64", "causality": "output", "start": 0},
        {"name": "gain", "type": "Float64", "causality": "parameter", "start": 1},
        {"name": "drain", "type": "Float64", "causality": "parameter", "variability": "tunable", "start": 0.1, "unit": "1/s"},
    ],
}
KINDS = {v["name"]: v for v in MODEL["variables"]}
MAX_LINE = 1048576


class Failure(Exception):
    pass


class Tank:
    def __init__(self):
        self.values = {v["name"]: v["start"] for v in MODEL["variables"]}
        self.time = 0.0
        self.phase = "instantiated"
        self.states = {}
        self.next_state = 1

    def enterInitializationMode(self, startTime, stopTime=None):
        if self.phase != "instantiated":
            raise Failure("enterInitializationMode only once, first")
        self.time = float(startTime)
        self.phase = "initializationMode"

    def exitInitializationMode(self):
        if self.phase != "initializationMode":
            raise Failure("exitInitializationMode only in initialisation mode")
        self.phase = "stepMode"

    def setValues(self, values):
        for name, value in values.items():
            v = KINDS.get(name)
            if v is None:
                raise Failure('no variable "%s"' % name)
            if v["causality"] == "output":
                raise Failure('"%s" is an output' % name)
            if isinstance(value, bool) or not isinstance(value, (int, float)) or not math.isfinite(value):
                raise Failure('"%s" must be a finite number' % name)
            if name == "gain" and self.phase == "stepMode":
                raise Failure('"gain" is a fixed parameter')
        self.values.update({k: float(v) for k, v in values.items()})

    def getValues(self, names):
        for n in names:
            if n not in KINDS:
                raise Failure('no variable "%s"' % n)
        return {"values": {n: self.values[n] for n in names}}

    def doStep(self, currentTime, stepSize, earlyReturnAllowed=False):
        if self.phase != "stepMode":
            raise Failure("doStep only in step mode")
        if abs(currentTime - self.time) > 1e-9 * max(1.0, abs(self.time)):
            raise Failure("doStep from %s s, but it is at %s s" % (currentTime, self.time))
        if not stepSize > 0:
            raise Failure("stepSize must be more than 0")
        v, u, a, b = self.values["level"], self.values["inflow"], self.values["gain"], self.values["drain"]
        if b == 0:
            v = v + a * u * stepSize
        else:
            e = math.exp(-b * stepSize)
            v = v * e + (a * u / b) * (1 - e)
        self.values["level"] = v
        self.time = currentTime + stepSize
        return {"earlyReturn": False, "lastSuccessfulTime": self.time, "eventHandlingNeeded": False, "terminateSimulation": False}

    def getState(self):
        s = self.next_state
        self.next_state += 1
        self.states[s] = (self.time, dict(self.values))
        return {"state": s}

    def setState(self, state):
        if state not in self.states:
            raise Failure("no saved state %s" % state)
        self.time, values = self.states[state]
        self.values = dict(values)

    def freeState(self, state):
        self.states.pop(state, None)

    def terminate(self):
        self.phase = "terminated"


def main():
    tank = Tank()
    out = sys.stdout
    for raw in sys.stdin.buffer:
        if len(raw) > MAX_LINE:
            break
        line = raw.decode("utf-8").strip()
        if not line:
            continue
        reply = {"jsonrpc": "2.0", "id": None}
        try:
            msg = json.loads(line)
        except ValueError:
            reply["error"] = {"code": -32700, "message": "parse error"}
            out.write(json.dumps(reply) + "\n")
            out.flush()
            continue
        if not isinstance(msg, dict) or not isinstance(msg.get("params", {}), dict):
            reply["error"] = {"code": -32600, "message": "invalid request"}
            out.write(json.dumps(reply) + "\n")
            out.flush()
            continue
        reply["id"] = msg.get("id")
        method = msg.get("method")
        params = msg.get("params") or {}
        try:
            if method == "describe":
                reply["result"] = MODEL
            elif method in ("enterInitializationMode", "exitInitializationMode", "setValues", "getValues", "doStep", "getState", "setState", "freeState", "terminate"):
                reply["result"] = getattr(tank, method)(**params)
            else:
                reply["error"] = {"code": -32601, "message": "unknown method %s" % method}
        except TypeError as e:
            reply["error"] = {"code": -32602, "message": "invalid params: %s" % e}
        except Failure as e:
            reply["error"] = {"code": -32000, "message": str(e)}
        if "id" in msg:
            out.write(json.dumps(reply) + "\n")
            out.flush()
        if method == "terminate":
            break


if __name__ == "__main__":
    main()
