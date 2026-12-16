"""Helpers for validator programs.

A validator receives one item of a hyperedge in the file named by
``PELAGUS_ITEM`` and must give a verdict: :func:`accept` or :func:`reject`,
each of which writes the verdict file and exits 0. A validator that ends any
other way (an exception, a non-zero exit, a timeout, or no verdict at all)
fails the firing, so a crash or a forgotten verdict is never read as an
answer::

    import pelagus_sdk

    item = pelagus_sdk.item()
    if item["value"]["resolution"] >= 2:
        pelagus_sdk.reject("resolution too coarse")
    pelagus_sdk.accept()
"""

from __future__ import annotations

import json
import sys
from typing import Any, NoReturn

from pelagus_sdk._env import env_path


def item() -> dict[str, Any]:
    """The item being checked: ``instance``, ``state``, ``record``, ``value`` and, when given, ``role`` and ``field``."""
    return json.loads(env_path("PELAGUS_ITEM").read_text(encoding="utf-8"))


def accept() -> NoReturn:
    """Accept the item, and exit."""
    _verdict({"accept": True})


def reject(*reasons: str) -> NoReturn:
    """Reject the item with at least one reason, and exit."""
    if not reasons or not all(isinstance(r, str) and r for r in reasons):
        raise ValueError("reject() needs at least one non-empty reason")
    _verdict({"accept": False, "reasons": list(reasons)})


def _verdict(verdict: dict[str, Any]) -> NoReturn:
    env_path("PELAGUS_VERDICT").write_text(json.dumps(verdict, indent=2) + "\n", encoding="utf-8")
    sys.exit(0)
