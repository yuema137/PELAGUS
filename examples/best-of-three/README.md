# Example: best of three

A synthetic example of a small PELAGUS team. It contains no experiment data.

Three runs of the same toy measurement try to recover a true value from
simulated events, each with a different detector resolution. A contract keeps
the most precise result and passes it to a summarizing node.

One run is broken on purpose: `sim-b` leaves out a required field. Its output
is rejected by its node's output schema, and the team's reject policy
(`onReject: drop`) continues without it. So although `sim-b` had the finest
resolution, the contract keeps the best of the remaining two.

```
sim-a (resolution 2.0) ─┐
sim-b (resolution 0.5) ─┼─► keep-most-precise ─► summarize
sim-c (resolution 1.0) ─┘    (best by lowest uncertainty)
```

## Run it

From the repository root, with Node.js 22+ and Python 3.10+:

```bash
pip install -e packages/sdk-python   # the example nodes are Python scripts
npm install
npm run build
npm run pelagus -- run examples/best-of-three/team.yaml --input examples/best-of-three/input.json
```

The engine prints one line per step and ends with the run status. Everything is
recorded under `runs/<run-id>/`:

- `run.json`: the run's status, and the id of its output artifact;
- `artifacts/<id>/record.json`: each input, output and contract decision, with
  its status (accepted or rejected), the reasons for a rejection, and the
  artifacts it came from;
- `artifacts/<id>/files/`: attachments, such as each simulation's `events.csv`;
- `work/`: each node invocation's working directory and logs.

## Files

| File | What it is |
| --- | --- |
| `team.yaml` | The non-leaf node: its nodes, contract, workflow and reject policy |
| `nodes/*.yaml` | The two leaf nodes and the programs they run |
| `nodes/*.py` | The node programs, written with `pelagus_sdk` |
| `schemas/*.json` | Input and output schemas |
| `input.json` | Input for one run |

Try changing `onReject` in `team.yaml` to `{ action: fail }` to stop the run at
the rejection instead, or to `{ action: retry, maxRetries: 2 }`.
