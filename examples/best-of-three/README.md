# Example: best of three

A synthetic example of a small PELAGUS team. It contains no experiment data.

Three runs of the same toy measurement try to recover a true value from
simulated events, each with a different detector resolution. The team ranks
the results by their uncertainty and passes the most precise one to a
summarizing node.

One run is broken on purpose: `sim-b` leaves out a required field. Its output
fails its node's output schema, so `sim-b` fails. The selecting hyperedge says
`require: any`, so it goes on with the runs that succeeded. So although `sim-b`
had the finest resolution, the team keeps the best of the remaining two.

```
              ┌─► sim-a (resolution 2.0) ─┐
input ─ hand-out ─► sim-b (resolution 0.5) ─┼─ keep-most-precise ─► summarize ─ hand-back ─► output
              └─► sim-c (resolution 1.0) ─┘  (lowest uncertainty)
```

## Run it

From the repository root, with Node.js 22+ and Python 3.10+:

```bash
pip install -e packages/sdk-python   # the example nodes are Python scripts
npm install
npm run build
npm run pelagus -- review examples/best-of-three/team.yaml
npm run pelagus -- run examples/best-of-three/team.yaml --input examples/best-of-three/input.json
```

The example nodes are Python scripts that import `pelagus_sdk`, and they run
with whatever `python3` is first on your `PATH`. To keep the SDK out of your
system Python, install it into a virtual environment and activate it first:

```bash
python3 -m venv .venv && . .venv/bin/activate
pip install -e packages/sdk-python
```

Or, without installing it, point Python at the SDK in this repository. The
path must be absolute, because each node runs in its own manifest's directory:

```bash
PYTHONPATH="$PWD/packages/sdk-python/src" npm run pelagus -- run examples/best-of-three/team.yaml --input examples/best-of-three/input.json
```

`review` checks the team without running anything. `run` prints one line per
invocation and hand-off and ends with the run status. Everything is recorded
under `runs/<run-id>/`. The journal, `journal.jsonl`, is written as the run
goes, one line per event; the records are a readable view of it:

- `run.json`: the run's status;
- `run.md`: the run's page, for people (each record directory below has its
  own, `mirror.md`);
- `records/*-invocation-*/record.json`: each run of a node, with its input, its
  state, its output or the reason it failed (`sim-b` is here, with the missing
  field named);
- `records/*-firing-*/record.json`: each hand-off, with what came in, what was
  admitted, the ranking, what was chosen and what each node received;
- `records/*/files/`: attachments, such as each simulation's `events.csv`
  (links to the run's content store);
- `work/`: each program's working directory.

Afterwards, check the whole run without running anything again:

```bash
npm run pelagus -- verify runs/<run-id>
```

It recomputes each hand-off from what came in, checks every stored file
against its digest, and prints "no findings".

The last line `run` printed, `page: .../runs/<run-id>/run.md`, points to a
page for people: it says the run finished, that `sim-b` failed and why the
result still came, and what was chosen. To ask where the summary came from, or
what became of `sim-a`'s result:

```bash
npm run pelagus -- show runs/<run-id>
npm run pelagus -- trace runs/<run-id> best-of-three/summarize
npm run pelagus -- trace runs/<run-id> best-of-three/sim-a --forward
```

If a run stops part way (you press Ctrl-C, or the machine kills the engine),
the journal keeps everything up to that moment and `run.json` says
`interrupted`. Continue it with

```bash
PYTHONPATH="$PWD/packages/sdk-python/src" npm run pelagus -- resume runs/<run-id>
```

The simulations that finished are not run again; the one that was running is
run again; the summary is the same as an uninterrupted run's, and
`npm run pelagus -- show runs/<run-id>` says when the run was resumed. If you
edited `team.yaml` in a way that finished work depends on (say `order: min` to
`order: max` after the choice was made), resume refuses and tells you how to
go on.

## Drive it yourself, one step at a time

The same team can be used without its own schedule: you (or your script, or
an agent) decide each step, and PELAGUS runs it, records it and checks it.

```bash
cd examples/best-of-three
export PYTHONPATH="$(cd ../.. && pwd)/packages/sdk-python/src"
export PELAGUS_ACTOR='{"kind": "person", "name": "Ada"}'   # who asks; optional
RUN=$(pelagus open team.yaml --json | python3 -c 'import json, sys; print(json.load(sys.stdin)["run"])')
pelagus fire "$RUN" hand-out --input input.json --reason "one study at three resolutions"
pelagus invoke "$RUN" sim-a
pelagus invoke "$RUN" sim-b      # fails, as in the team run; exit 1
pelagus invoke "$RUN" sim-c
pelagus fire "$RUN" keep-most-precise --reason "two of three succeeded; keep the most precise"
pelagus invoke "$RUN" summarize
pelagus fire "$RUN" hand-back
pelagus end "$RUN" --reason "summary delivered"
pelagus verify "$RUN"
```

(`pelagus` is the engine's command; in a checkout without it on your `PATH`,
use `node ../../packages/engine/dist/cli.js` in its place.) The summary is the
one the team run gives, and the run's page lists who asked for each step and
the reasons they gave. `summarize` takes its input only from
`keep-most-precise`: a made-up input is refused, and one field of the delivery
can be changed with `--set` (`pelagus invoke "$RUN" sim-a --set samples=800`),
recorded with who set it.

Two scripts do the same: `orchestrate.sh` and `orchestrate.py` (with the
Python client `pelagus_sdk.orchestrate`). Set `PELAGUS_COMMAND` to the command
that runs the engine if `pelagus` is not on your `PATH`:

```bash
PELAGUS_COMMAND="node $(cd ../.. && pwd)/packages/engine/dist/cli.js" python3 orchestrate.py
```

Kill the script part way and run it again with the run directory it printed
(`python3 orchestrate.py runs/<run-id>`): what finished is not done again.

## Files

| File | What it is |
| --- | --- |
| `team.yaml` | The team: its four members and the three hyperedges between them |
| `nodes/*.yaml` | The two node definitions and the programs they run |
| `nodes/*.py` | The node programs, written with `pelagus_sdk` |
| `schemas/*.json` | Input and output schemas |
| `input.json` | Input for one run |
| `orchestrate.sh`, `orchestrate.py` | The team driven step by step from a shell script and from Python |

Things to try in `team.yaml`:

- remove `require: any` (the default is `all`): the run stops because `sim-b`
  failed, and says so;
- add `attempts: 3` to `sim-b` under `nodes`: it is tried three times, each
  attempt recorded;
- change `order: min` to `order: max`: the least precise run is chosen.
