"""Handing on files, and reading files handed in.

A node hands on a file it wrote under ``files/`` by putting a file request in
its output; the engine stores the file and gives the next node a content
reference in its place::

    path = pelagus_sdk.files_dir() / "events.csv"
    path.write_text(...)
    return {"events": pelagus_sdk.file_ref(path)}

A node that receives a content reference reads it as a file, by the JSON
pointer of the reference in its input::

    events = pelagus_sdk.input_path("/events").read_text()

The file is read-only: it is the stored content itself.
"""

from __future__ import annotations

import json
from pathlib import Path
from typing import Any

from pelagus_sdk._env import env_path


def file_ref(path: str | Path, media_type: str | None = None) -> dict[str, Any]:
    """A file request for ``path``, a file or directory under ``files/`` (absolute, or relative to it)."""
    files = env_path("PELAGUS_FILES").resolve()
    target = Path(path)
    if target.is_absolute():
        try:
            target = target.resolve().relative_to(files)
        except ValueError:
            raise ValueError(f"{path} is not under {files}; only files written there can be handed on") from None
    if ".." in target.parts:
        raise ValueError(f"{path} leaves the files directory")
    request: dict[str, Any] = {"$file": target.as_posix()}
    if media_type is not None:
        request["media_type"] = media_type
    return request


def input_path(pointer: str) -> Path:
    """The file the engine gave for the content reference at ``pointer`` (for example ``/events``) in the input."""
    invocation = json.loads(env_path("PELAGUS_INVOCATION").read_text(encoding="utf-8"))
    inputs = invocation.get("inputs", {})
    if pointer not in inputs:
        known = ", ".join(sorted(inputs)) or "none"
        raise KeyError(f"no content reference at {pointer} in the input (references at: {known})")
    return Path(inputs[pointer])
