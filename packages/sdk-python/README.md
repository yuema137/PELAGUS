# pelagus-sdk (Python)

A thin helper for writing PELAGUS program nodes and validators in Python. Nodes
do not need it: any program that reads `PELAGUS_INPUT`, writes
`PELAGUS_OUTPUT` and exits 0 can be a node. The SDK removes that boilerplate:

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

## Saying why a node failed

When your node knows why it cannot produce an output, raise `Failure` instead
of letting an exception escape. The engine records the class and the blame, and
uses `retryable` (true unless you say otherwise) and `counts_as_attempt` to
decide whether to try again:

```python
raise pelagus_sdk.Failure("resource", "no GPU is free", blame="environment",
                          counts_as_attempt=False)
```

`blame` is `"node"`, `"environment"` or `"infrastructure"`. The class `halt` is
reserved and not supported yet.

## Validators

A validator checks one item of a hyperedge before it is built on, and must
give a verdict: `accept()` or `reject(reason, ...)`.

```python
import pelagus_sdk

item = pelagus_sdk.item()          # instance, state, record, value, ...
if item["value"]["resolution"] >= 2:
    pelagus_sdk.reject("resolution too coarse")
pelagus_sdk.accept()
```

A validator that ends any other way (an exception, a non-zero exit, or no
verdict at all) fails the firing, so a bug in a check, or a forgotten verdict,
is never mistaken for an answer.

Install from the repository root with `pip install -e packages/sdk-python`.

Planned: Pydantic models generated from a node's schema, and a local runner for
testing one node without the engine.
