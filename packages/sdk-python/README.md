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
reserved and not supported yet, and `interrupted` belongs to the engine: a
node that reports either gets a `driver_error`.

## Handing on files

A node hands on a file it wrote by returning a file request for it; the
engine stores the file, and the next node receives a reference and reads the
file through `input_path`:

```python
def simulate(inp):
    path = pelagus_sdk.files_dir() / "events.csv"
    path.write_text("...")
    return {"events": pelagus_sdk.file_ref(path)}   # {"$file": "events.csv"}

def analyse(inp):
    text = pelagus_sdk.input_path("/events").read_text()   # the stored file, read-only
    ...
```

`file_ref` takes a path under `files/` (absolute, or relative to it) and an
optional media type. `input_path` takes the JSON pointer of the reference in
the input.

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

## Driving a team from a script

`pelagus_sdk.orchestrate` uses a team's nodes and hand-offs from Python, one
`pelagus` command per use, instead of the team's own schedule:

```python
from pelagus_sdk.orchestrate import Run

run = Run.open("team.yaml")                       # a new run under runs/
run.fire("hand-out", input={"samples": 400, "truth": 5.0}, reason="one study", key="hand-out")
for sim in ("sim-a", "sim-b", "sim-c"):
    run.invoke(sim, key=sim)                      # a failed node is recorded, not raised
run.fire("keep-most-precise", key="keep")
summary = run.invoke("summarize", key="summarize")["output"]
run.fire("hand-back", key="hand-back")
run.end(reason="summary delivered")
```

A `Run` is only a run directory: `Run("runs/<run-id>")` picks up an existing
one. Give each use a `key`: run the script again over the same directory, and
each use it already made is answered from the run's journal instead of being
made again, so a script that was killed goes on from where it stopped. Keys are shared
by everyone using the run, so two scripts working on one run should not
use the same names.
`invoke` and `fire` return the `invocation` and `firing` parts of the answer
(`state`, `output`, `failure`, `deliveries`, ...); `end` and `status` return
the whole answer.

`invoke(instance, set={"samples": 800})` changes one field of the delivery
waiting for it; `invoke(instance, input=...)` gives a whole input to a node no
hand-off feeds. `fire(hyperedge, tails={...}, without=(...))` chooses which
use of each tail to take. `wait=True` waits while another command holds the
run.

When the engine refuses, the call raises `Refused`, with the engine's reason
and what to do: nothing of that use was written. If the command first had to
recover the run after another command died, `Refused.recovered` is the
journal line of that recovery, which stands, and the message says so. When
another command holds the run, the call raises `Busy`.
The engine is the `pelagus` command, or the command in `PELAGUS_COMMAND` (for
example `node /path/to/packages/engine/dist/cli.js`). Who asks is
`PELAGUS_ACTOR` when set; otherwise the script, by its file (the engine
records its digest); under `python -c`, `python -m` or a notebook, nobody is
stated. See `examples/best-of-three/orchestrate.py`.

Install from the repository root with `pip install -e packages/sdk-python`.

Planned: Pydantic models generated from a node's schema, and a local runner for
testing one node without the engine.
