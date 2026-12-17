"""Thin Python SDK for writing PELAGUS nodes and plugins.

PELAGUS nodes and plugins talk to the engine across a process boundary, so any
language works. This package only makes the Python case convenient.

A program node is a script whose work is a function from an input dict to
an output dict::

    import pelagus_sdk

    def simulate(inp):
        ...
        return {"score": 0.9}

    if __name__ == "__main__":
        pelagus_sdk.run(simulate)
"""

from pelagus_sdk.node import Failure, files_dir, run
from pelagus_sdk.refs import file_ref, input_path
from pelagus_sdk.validator import accept, item, reject

__all__ = ["Failure", "accept", "file_ref", "files_dir", "input_path", "item", "reject", "run"]
__version__ = "0.0.0"
