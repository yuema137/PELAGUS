"""Use the nodes and hand-offs of a PELAGUS team from Python: one ``pelagus`` command per use.

A ``Run`` is only a run directory: it holds no connection, no lock and no
state, so a script can stop at any point and be run again. Give each use a
``key``; run again, a use whose key the run already has is answered from
the run's journal, and one a crash left unfinished goes on with a new
attempt::

    from pelagus_sdk.orchestrate import Run

    run = Run.open("examples/best-of-three/team.yaml")
    run.fire("hand-out", input={"samples": 400, "truth": 5.0}, key="hand-out")
    for sim in ("sim-a", "sim-b", "sim-c"):
        run.invoke(sim, key=sim)
    run.fire("keep-most-precise", key="keep")
    summary = run.invoke("summarize", key="summarize")
    run.fire("hand-back", key="hand-back")
    run.end(reason="summary delivered")

The engine is the ``pelagus`` command, or the command in ``PELAGUS_COMMAND``
(for example ``node packages/engine/dist/cli.js`` in a checkout). Who asks is
``PELAGUS_ACTOR`` when it is set; otherwise this script, by its file, whose
content the engine hashes; or nobody stated, for ``python -c``, ``python
-m``, an interactive session or a notebook.
"""

from __future__ import annotations

import json
import os
import shlex
import subprocess
import sys
from pathlib import Path
from typing import Any

FORMS = ("pelagus-call/1", "pelagus-status/1", "pelagus-describe/1")
REFUSAL = "pelagus-refusal/1"
BUSY = 75
REFUSED = 2


class Refused(Exception):
    """Nothing of the use was written: an argument, a name, a policy, a changed definition. The message says why and what to do.

    ``recovered`` is the journal line of the control entry when the command
    first recovered the run after a command had stopped unexpectedly (that
    recovery stands); ``line`` that of a closing entry it added. Both are
    None otherwise.
    """

    def __init__(self, reason: str, recovered: int | None = None, line: int | None = None):
        before = f"recovered the run first: a command had stopped unexpectedly (journal line {recovered})\n" if recovered else ""
        super().__init__(before + reason)
        self.reason = reason
        self.recovered = recovered
        self.line = line


class Busy(Exception):
    """Another process holds the run now; try again later, or pass ``wait=True``."""


def _command() -> list[str]:
    return shlex.split(os.environ.get("PELAGUS_COMMAND", "pelagus"))


def _actor() -> str:
    """``PELAGUS_ACTOR`` if set; else this script as a program; else unknown (an interpreter's own entry, or a notebook launcher)."""
    if os.environ.get("PELAGUS_ACTOR"):
        return os.environ["PELAGUS_ACTOR"]
    script = sys.argv[0] if sys.argv else ""
    launcher = script in ("", "-c", "-m") or Path(script).name in ("ipykernel_launcher.py", "__main__.py")
    if launcher or not Path(script).is_file():
        return json.dumps({"kind": "unknown"})
    return json.dumps({"kind": "program", "program": str(Path(script).resolve())})


def _call(args: list[str], stdin: Any = None) -> dict:
    """One command with ``--json``; its answer, or the exception that says why there is none."""
    command = [*_command(), *args, "--json"]
    env = {**os.environ, "PELAGUS_ACTOR": _actor()}
    text = None if stdin is None else json.dumps(stdin)
    try:
        done = subprocess.run(command, input=text, capture_output=True, text=True, env=env)
    except FileNotFoundError as err:
        raise RuntimeError(f"cannot run the PELAGUS engine as {shlex.join(_command())}: {err}; install it, or set PELAGUS_COMMAND") from err
    if done.returncode in (REFUSED, BUSY):
        refusal = _refusal(done.stdout)
        if refusal is None:  # refused before the command could answer in JSON (its arguments)
            raise (Busy if done.returncode == BUSY else Refused)(done.stderr.strip())
        if refusal["busy"]:
            raise Busy(refusal["reason"])
        raise Refused(refusal["reason"], refusal.get("recovered"), refusal.get("line"))
    if done.returncode not in (0, 1):
        raise RuntimeError(f"{shlex.join(command)} exited {done.returncode}: {done.stderr.strip()}")
    result = json.loads(done.stdout)
    if result.get("format") not in FORMS:
        raise RuntimeError(f"unexpected answer form: {result.get('format')!r}")
    return result


def _refusal(stdout: str) -> dict | None:
    try:
        answer = json.loads(stdout)
    except ValueError:
        return None
    return answer if isinstance(answer, dict) and answer.get("format") == REFUSAL else None


def _options(reason: str | None, key: str | None, wait: bool) -> list[str]:
    return [*(["--reason", reason] if reason else []), *(["--key", key] if key else []), *(["--wait"] if wait else [])]


class Run:
    """A run driven from outside, named by its directory."""

    def __init__(self, path: str | Path):
        self.path = str(path)

    @classmethod
    def open(cls, team: str, runs: str = "runs") -> "Run":
        """Opens a run of ``team`` (a manifest) under the directory ``runs``."""
        return cls(_call(["open", team, "--runs", runs])["run"])

    def invoke(self, instance: str, input: Any = None, delivery: str | None = None, set: dict[str, Any] | None = None,
               reason: str | None = None, key: str | None = None, wait: bool = False) -> dict:
        """One use of ``instance``: the delivery waiting for it (or ``delivery``, a journal line), with ``set`` fields; or ``input``, supplied whole."""
        args = ["invoke", self.path, instance, *_options(reason, key, wait)]
        if delivery is not None:
            args += ["--delivery", delivery]
        for field, value in (set or {}).items():
            args += ["--set", f"{field}={json.dumps(value)}"]
        if input is not None:
            args += ["--input", "-"]
        return _call(args, stdin=input)["invocation"]

    def fire(self, hyperedge: str, input: Any = None, tails: dict[str, str] | None = None, without: tuple[str, ...] = (),
             reason: str | None = None, key: str | None = None, wait: bool = False) -> dict:
        """One firing of ``hyperedge``: each tail's latest use, unless named in ``tails`` or left out in ``without``; ``input`` for the team's input."""
        args = ["fire", self.path, hyperedge, *_options(reason, key, wait)]
        for instance, use in (tails or {}).items():
            args += ["--tail", f"{instance}={use}"]
        for instance in without:
            args += ["--without", instance]
        if input is not None:
            args += ["--input", "-"]
        return _call(args, stdin=input)["firing"]

    def end(self, failed: str | None = None, reason: str | None = None, wait: bool = False) -> dict:
        """Ends the run: with what was handed to the team's output, or failed with the message ``failed``."""
        args = ["end", self.path, *_options(reason, None, wait), *(["--failed", failed] if failed is not None else [])]
        return _call(args)

    def status(self) -> dict:
        """How the run stands; takes no lock."""
        return _call(["status", self.path])
