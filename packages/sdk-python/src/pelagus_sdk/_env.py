"""Paths the engine passes in environment variables."""

from __future__ import annotations

import os
from pathlib import Path


def env_path(name: str) -> Path:
    """The path in environment variable ``name``; fails when the engine did not set it."""
    value = os.environ.get(name)
    if not value:
        raise RuntimeError(f"{name} is not set; this script must be started by the PELAGUS engine")
    return Path(value)
