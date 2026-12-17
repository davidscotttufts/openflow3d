"""A connection to an ``openflow3d-env`` process (JSON over stdio)."""

from __future__ import annotations

import json
import os
import shlex
import subprocess
from typing import Any


class EnvServerError(RuntimeError):
    pass


def _operations(operations: Any) -> dict[str, Any]:
    """The ``operations`` parameter, left out when there is none: the server in openflow3d 1.0.0-rc.8 and earlier doesn't know it."""
    return {} if operations is None else {"operations": operations}


class EnvServer:
    """One Node process; it can hold many environments.

    ``command`` defaults to ``$OPENFLOW3D_ENV`` (a path to ``openflow3d-env.mjs``
    or a full command), else ``npx --no-install openflow3d-env``.
    """

    def __init__(self, command: str | list[str] | None = None):
        if command is None:
            command = os.environ.get("OPENFLOW3D_ENV") or "npx --no-install openflow3d-env"
        if isinstance(command, str):
            command = ["node", command] if command.endswith(".mjs") else shlex.split(command)
        self._proc = subprocess.Popen(command, stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True, bufsize=1)
        self._next = 0

    def call(self, method: str, **params: Any) -> Any:
        if self._proc.poll() is not None:
            raise EnvServerError("openflow3d-env has exited")
        self._next += 1
        assert self._proc.stdin and self._proc.stdout
        self._proc.stdin.write(json.dumps({"id": self._next, "method": method, "params": params}) + "\n")
        self._proc.stdin.flush()
        line = self._proc.stdout.readline()
        if not line:
            raise EnvServerError("openflow3d-env closed the connection")
        reply = json.loads(line)
        if "error" in reply:
            raise EnvServerError(reply["error"]["message"])
        return reply["result"]

    def close(self) -> None:
        if self._proc.poll() is None:
            assert self._proc.stdin
            self._proc.stdin.close()
            try:
                self._proc.wait(timeout=5)
            except subprocess.TimeoutExpired:
                self._proc.kill()

    def __enter__(self) -> "EnvServer":
        return self

    def __exit__(self, *exc: object) -> None:
        self.close()
