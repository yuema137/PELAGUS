# @pelagus/engine

The runtime. It loads a node manifest (usually a team), checks it, runs it,
and writes down everything that happens, as it happens, in a journal.

## Check a team, then run it

```bash
npm run pelagus -- review examples/best-of-three/team.yaml
npm run pelagus -- run examples/best-of-three/team.yaml --input examples/best-of-three/input.json
```

`review` runs every load-time check and starts nothing. It prints all problems
at once, each with the file, the place in it and a fix, lists the loose points
(`any` schemas, `admit: open`, a command whose files the engine cannot see),
and shows the source files of each command. It exits 0 when there are no
problems and 2 otherwise. `run` refuses a manifest with problems the same way,
before anything starts.

`run` prints one line per invocation and firing, and exits 0 when the team
delivered an output, 1 when it did not.

## What a run leaves behind

Think of a run as a lab notebook that is written in ink, one line per event,
before the event's effects: the journal. Everything else in the run directory
is either content the journal names by its digest, or a readable view rebuilt
from the journal.

```
runs/<run-id>/
  journal.jsonl     the commit point: one JSON line per event, each chained to the line before
  store/sha256/     content by digest, read-only: attachments, logs, large values, definitions
  records/          the view: one record.json per attempt and per firing (a link into views/)
  run.json          the view: the run's status (a link into views/)
  work/             each program's working directory
```

For the example, the journal has fifteen lines: the run starts (with the
digest of every definition it runs under), the team's attempt starts, the
`hand-out` firing, then each simulation's start and end, the
`keep-most-precise` firing, the summary, `hand-back`, the team's end, and the
run's end. `records/0010-firing-best-of-three.keep-most-precise/record.json`
is that firing as people read it (the number is its journal line).

Two more commands work on a run directory:

```bash
npm run pelagus -- view runs/<run-id>     # rebuild records/ and run.json from the journal
npm run pelagus -- verify runs/<run-id>   # check the run offline, running nothing
```

`verify` checks that the journal's lines chain, that every stored object still
has its digest's content, that each firing's choice follows from its inputs
(its built-in stages are recomputed, and a validator's or stage program's
recorded output is used instead of running it), and that each node's input
and output match what was delivered and what its schemas allow. It exits 0
with no finding and 1 with findings.

The chain shows a line that was changed, deleted or moved, but not lines
removed from the end: a shorter journal is still a valid one. What says a run
is complete is its `run_ended` line. A last line that a crash cut short is
reported as information; a complete last line that is damaged is a finding,
unless an engine is still writing the run.

## How a program node is run

The engine gives each attempt a fresh work directory and starts the node's
command in the directory of its manifest, with:

| Variable | Path |
| --- | --- |
| `PELAGUS_INPUT` | `input.json`, the input |
| `PELAGUS_OUTPUT` | `output.json`, where the program writes its output |
| `PELAGUS_FILES` | `files/`, files the node keeps or hands on |
| `PELAGUS_WORK` | the work directory |
| `PELAGUS_INVOCATION` | `invocation.json`: input, `inputs` (see below), identity (run, path, attempt, firing), `idempotency_key`, deadline |
| `PELAGUS_ATTEMPT` | the attempt's token, inherited by every child process |

A program either writes `output.json` and exits 0, or writes a full
`$PELAGUS_WORK/result.json` (`{ "state": "succeeded", "output": ... }` or
`{ "state": "failed", "failure": {...} }`), which wins when both exist. The
engine decides the state itself: an output is accepted only if it satisfies
the node's output schema, and a non-zero exit is a failure.

The engine first checks that the command exists and may be executed, then
starts it through `/bin/sh`, which records the program's process group in
`pgid` in the work directory and then becomes the program. A program past its
`runtime.resources.wall_seconds` is stopped together with its process group;
when a program ends, anything it left running in that group is stopped too. A
process that starts its own session leaves the group and is not reached.

The `idempotency_key` is the same for every attempt of the same work (same
firing, path and node definition), so a service the node calls can tell a
retry from new work.

## Handing on files

A node hands on a file it wrote under `files/` by putting a file request in
its output; the engine stores the file and puts a content reference in its
place, which is what the output schema sees and what the next node receives:

```json
{ "data": { "$file": "data.txt" } }
{ "data": { "$content": "sha256:ba7816bf...", "media_type": "text/plain", "bytes": 3, "name": "data.txt" } }
```

Before every attempt, each reference in the input is checked against the
store; content that changed refuses the attempt (`reference_mismatch`). The
node finds the file at `inputs/<pointer>/<name>` in its work directory (here
`inputs/data/data.txt`), and `invocation.json` maps each JSON pointer to its
path (`"inputs": { "/data": "..." }`). The file is read-only: it is the stored
content. The keys `$file` and `$content` are reserved: an object that carries
either must have exactly the keys shown. `pelagus run --input` accepts
`{ "$file": "<path>" }` too, relative to the current directory.

Node JSON files (`output.json`, `result.json`) are limited to 4 MiB; larger
content goes in a file. A JSON value over 1 KiB is stored once and the journal
cites its digest wherever it appears.

## Failures the engine assigns

| Class | When | Blame | Retried |
| --- | --- | --- | --- |
| `output_invalid` | the output is not JSON, fails the output schema, holds an integer the engine cannot hold exactly, cannot be recorded, has a reference that cannot be used, is over 4 MiB, or `files/` holds a link or a special file | node | yes |
| `driver_error` | exit 0 without `output.json` or `result.json` | node | yes |
| `driver_error` | non-zero exit without a failure of its own | node | yes |
| `driver_error` | `result.json` is not JSON or has the wrong form (the node's own message is kept), or uses a class the engine keeps for itself (`halt`, not supported yet; `interrupted`) | node | yes |
| `driver_error` | the program cannot be started (not found, not executable, or the shell could not run it) | environment | no |
| `timeout` | past its wall-time limit | node | yes |
| `input_invalid` | the input fails the input schema (state `refused`) | environment | no |
| `reference_mismatch` | content in the input is missing or changed (state `refused`) | infrastructure | no |
| `interrupted` | the engine stopped the attempt because the run was stopped | infrastructure | uses no attempt |
| `no_output` | a team delivered nothing to its output; the message names the first cause | of the first cause | no |

A failure a program reports in `result.json` is kept as written. Retries use
the instance's `attempts`; a failure with `counts_as_attempt: false` does not
use one (at most `attempts` such failures are retried).

## Stopping a run

`pelagus run` handles Ctrl-C (SIGINT) and SIGTERM, and a library caller can
pass an `AbortSignal`:

```ts
const controller = new AbortController();
const running = runTeam("team.yaml", input, { runsDir: "runs", signal: controller.signal });
controller.abort(new Error("no longer needed"));   // running rejects with this error
```

Either way the engine starts nothing more, stops the programs the run started
(waiting up to five seconds for each to end), records each stopped attempt as
`interrupted` in the journal, and rebuilds the view with status `interrupted`.
It never records an end of its own for such a run: the journal says exactly
how far it got. `pelagus run` then exits 130 (or 143). Continuing an
interrupted run arrives with `pelagus resume` in the next version.

If the engine itself is killed without warning (SIGKILL, the out-of-memory
killer), it cannot stop anything, and a node's program may still be running.
Its process group is recorded in its work directory; stop it with

```bash
kill -KILL -- -$(cat runs/<run-id>/work/<attempt directory>/pgid)
```

## Requirements and options

The engine runs on Linux with `/proc` and `/bin/sh`. Library callers use
`runTeam(manifest, input, options)` with `runsDir`, `log`, `signal`,
`exitOnSignal` (stop on SIGINT or SIGTERM and exit the process, as the
command line does) and `inputFiles` (the directory `$file` in the input is
relative to). `differential` and `faults` exist for tests.

The forms of manifests, journal entries and records are described in
[`@pelagus/spec`](../spec). See [`examples/best-of-three`](../../examples/best-of-three)
for a complete team.
