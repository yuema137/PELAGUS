# @pelagus/engine

The runtime. It loads a node manifest (usually a team), checks it, runs it, and
records every invocation and every firing.

## Check a team, then run it

```bash
npm run pelagus -- review examples/best-of-three/team.yaml
npm run pelagus -- run examples/best-of-three/team.yaml --input examples/best-of-three/input.json
```

`review` runs every load-time check and starts nothing. It prints all problems
at once, each with the file, the place in it and a fix, and lists the loose
points (`any` schemas, `admit: open`). It exits 0 when there are no problems
and 2 otherwise. `run` refuses a manifest with problems the same way, before
anything starts.

`run` prints one line per invocation and firing, and exits 0 when the team
delivered an output, 1 when it did not. Everything is written under
`runs/<run-id>/` (or `--runs <dir>`):

- `run.json`: the run's status and the id of the top invocation record;
- `records/NNNN-invocation-<path>/record.json`: one per attempt, with
  attachments in `files/`;
- `records/NNNN-firing-<path>/record.json`: one per firing;
- `work/`: the work directory and logs of every program run.

## How a program node is run

The engine gives each attempt a fresh work directory and starts the node's
command in the directory of its manifest, with:

| Variable | Path |
| --- | --- |
| `PELAGUS_INPUT` | `input.json`, the input |
| `PELAGUS_OUTPUT` | `output.json`, where the program writes its output |
| `PELAGUS_FILES` | `files/`, attachments kept with the record |
| `PELAGUS_WORK` | the work directory |
| `PELAGUS_INVOCATION` | `invocation.json`: input, identity (run, path, attempt, firing), deadline |

A program either writes `output.json` and exits 0, or writes a full
`$PELAGUS_WORK/result.json` (`{ "state": "succeeded", "output": ... }` or
`{ "state": "failed", "failure": {...} }`), which wins when both exist. The
engine decides the state itself: an output is accepted only if it satisfies the
node's output schema, and a non-zero exit is a failure. A program past its
`runtime.resources.wall_seconds` is stopped together with its process group;
when a program ends, anything it left running in that group is stopped too. A
process that starts its own session leaves the group and is not reached.
Failures the engine assigns:

| Class | When | Blame | Retried |
| --- | --- | --- | --- |
| `output_invalid` | `output.json` is not JSON, or the output fails the output schema | node | yes |
| `driver_error` | exit 0 without `output.json` or `result.json` | node | yes |
| `driver_error` | non-zero exit without a failure of its own | node | yes |
| `driver_error` | `result.json` has the wrong form (the node's own message is kept), or uses the reserved class `halt`, which is not supported yet | node | yes |
| `driver_error` | the program cannot be started | environment | no |
| `timeout` | past its wall-time limit | node | yes |
| `input_invalid` | the input fails the input schema (state `refused`) | environment | no |
| `no_output` | a team delivered nothing to its output; the message names the first cause | of the first cause | no |

A failure a program reports in `result.json` is kept as written. Retries use the
instance's `attempts`; a failure with `counts_as_attempt: false` does not use
one (at most `attempts` such failures are retried).

## Stopping a run

`pelagus run` handles Ctrl-C (SIGINT) and SIGTERM: it stops the programs the run
started, records the run as failed with `interrupted by SIGINT` (or
`SIGTERM`), and exits with 130 (or 143). A library caller of `runTeam` gets the
same behaviour with the option `exitOnSignal: true`, which also exits the
process. Without it the engine installs no signal handlers, and a library
caller currently has no way to stop the programs of a run in progress; an abort
signal in the run options is a planned follow-up.

The forms of manifests and records are described in
[`@pelagus/spec`](../spec). See [`examples/best-of-three`](../../examples/best-of-three)
for a complete team.
