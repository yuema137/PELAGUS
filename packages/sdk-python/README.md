# pelagus-sdk (Python)

A thin helper for writing PELAGUS nodes in Python. Nodes do not need it: any
program that reads `PELAGUS_INPUT`, writes `PELAGUS_OUTPUT` and exits 0 can be a
node. The SDK removes that boilerplate:

```python
import pelagus_sdk

def simulate(inp):
    (pelagus_sdk.files_dir() / "events.csv").write_text("...")  # optional attachment
    return {"estimate": 5.01, "uncertainty": 0.05}

if __name__ == "__main__":
    pelagus_sdk.run(simulate)
```

`run` reads the input, calls your function, writes its result as the output,
and reports any exception to the engine. Whether the output is accepted is
decided by the engine against the node's output schema.

Install from the repository root with `pip install -e packages/sdk-python`.

Planned: Pydantic models generated from a node's schema, and a local runner for
testing one node without the engine.
