"""Entry point for program nodes.

The engine starts a node with these environment variables:

- ``PELAGUS_INPUT``: path of ``input.json``, the node's input.
- ``PELAGUS_OUTPUT``: path where the node writes ``output.json``.
- ``PELAGUS_FILES``: directory for attachments, recorded with the invocation.
- ``PELAGUS_WORK``: the invocation's work directory; a full result goes to
  ``$PELAGUS_WORK/result.json``.

Exit code 0 means the program ran; whether the output is accepted is decided by
the engine against the node's output schema. A node that knows why it failed
raises :class:`Failure`, which is reported to the engine as a typed failure.
"""

from __future__ import annotations

import json
import sys
import traceback
from pathlib import Path
from typing import Any, Callable

from pelagus_sdk._env import env_path

NodeFunction = Callable[[dict[str, Any]], dict[str, Any]]


def files_dir() -> Path:
    """Directory for attachments (plots, tables, logs) that belong to the output."""
    path = env_path("PELAGUS_FILES")
    path.mkdir(parents=True, exist_ok=True)
    return path


class Failure(Exception):
    """A failure the node reports with its cause, instead of a bare crash.

    ``failure_class`` is the node's own name for the failure (reserved by the
    engine: ``output_invalid``, ``timeout``, ``resource``, ``driver_error``,
    ``halt``, ``no_output``, ``loop_failed``, ``input_invalid``,
    ``interrupted``, ``reference_mismatch``). ``blame`` is ``"node"``,
    ``"environment"`` or ``"infrastructure"``. ``retryable`` defaults to true,
    as for the engine's own failures of a node; set it false when trying again
    cannot help. ``counts_as_attempt=False`` says the failure was predicted
    before any cost, so it does not use one of the instance's attempts. The
    class ``halt`` is reserved and not supported yet, and ``interrupted``
    belongs to the engine; the engine records either as a ``driver_error``.
    """

    def __init__(
        self,
        failure_class: str,
        message: str,
        *,
        blame: str = "node",
        retryable: bool = True,
        counts_as_attempt: bool = True,
    ) -> None:
        super().__init__(message)
        self.failure = {
            "class": failure_class,
            "blame": blame,
            "retryable": retryable,
            "counts_as_attempt": counts_as_attempt,
            "message": message,
        }


def run(fn: NodeFunction) -> None:
    """Read the input, call ``fn``, write its result as the output, and exit.

    A :class:`Failure` raised by ``fn`` is written to ``result.json`` and ends
    the process with exit code 1. Any other exception is reported on stderr and
    ends the process with exit code 1, which the engine records as a
    ``driver_error``.
    """
    try:
        inp = json.loads(env_path("PELAGUS_INPUT").read_text(encoding="utf-8"))
        out = fn(inp)
        if not isinstance(out, dict):
            raise TypeError(f"node function must return a dict, got {type(out).__name__}")
        env_path("PELAGUS_OUTPUT").write_text(json.dumps(out, indent=2) + "\n", encoding="utf-8")
    except Failure as failure:
        result = {"state": "failed", "failure": failure.failure}
        (env_path("PELAGUS_WORK") / "result.json").write_text(json.dumps(result, indent=2) + "\n", encoding="utf-8")
        print(f"Failure {failure.failure['class']}: {failure}", file=sys.stderr)
        sys.exit(1)
    except Exception as exc:  # noqa: BLE001 - report every failure to the engine
        print(f"{type(exc).__name__}: {exc}", file=sys.stderr)
        traceback.print_exc(file=sys.stderr)
        sys.exit(1)
