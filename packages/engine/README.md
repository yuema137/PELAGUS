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
  records/          the view: one record.json and one page (mirror.md) per attempt and per firing (a link into views/)
  run.json          the view: the run's status (a link into views/)
  run.md            the view: the run's page, for people (a link into views/)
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
npm run pelagus -- view runs/<run-id>     # rebuild records/, run.json and the pages from the journal
npm run pelagus -- verify runs/<run-id>   # check the run offline, running nothing
```

`verify` checks that the journal's lines chain, that every stored object still
has its digest's content, that each firing's choice follows from its inputs
(its built-in stages are recomputed, and a validator's or stage program's
recorded output is used instead of running it), that what each firing took
from a node is what that node's record says, and that each node's input
and output match what was delivered and what its schemas allow. It exits 0
with no finding and 1 with findings.

The chain shows a line that was changed, deleted or moved, but not lines
removed from the end: a shorter journal is still a valid one. What says a run
is complete is its `run_ended` line. A last line that a crash cut short is
reported as information; a complete last line that is damaged is a finding,
unless an engine is still writing the run.

## Reading a run

You should not need to read JSON to know what happened. Every time it
rebuilds the view, the engine writes a page for people beside each record
(`mirror.md`) and one for the run (`run.md`), from the journal and nothing
else. `run` and `resume` end by pointing to it:

```text
run 2026-12-17T00-22-35-242Z-5bf0: succeeded
records: <runs>/2026-12-17T00-22-35-242Z-5bf0/records
result: <runs>/2026-12-17T00-22-35-242Z-5bf0/records/0014-invocation-best-of-three/record.json
page: <runs>/2026-12-17T00-22-35-242Z-5bf0/run.md
```

For the example, `run.md` begins like this:

```markdown
# best-of-three finished, with 1 of 4 steps failed

Run the same toy measurement with three detector resolutions, keep the most precise result, and
summarize it.

**Leading limit.** sim-b failed: its output did not match its schema. The selection step,
keep-most-precise, is set to continue when at least one of its 3 sources succeeds, so it chose
among the other 2.

**Result (the team's output).**

| Field | Value |
| --- | --- |
| estimate | 4.925098 |
...
```

A page says first what limits its result, then the result, then the details
and what to look at next. Values are shown as they were recorded; a state
word means the same on every page; a time is the time an entry recorded; what
the journal cannot know is said, not guessed. The run's page and every
attempt's page name the two things nobody records today: what a program read
besides its input, and what it changed outside the run directory. The pages are written by the
engine; nothing a node wrote in words (the summary's `text`, for example) is
checked against its values.

Two commands answer questions about a run from the terminal:

```bash
npm run pelagus -- show runs/<run-id>                                   # the run's page
npm run pelagus -- show runs/<run-id> best-of-three/sim-b               # one attempt's page
npm run pelagus -- trace runs/<run-id> best-of-three/summarize          # where its output came from
npm run pelagus -- trace runs/<run-id> best-of-three/sim-a --forward    # what was built on it
```

The commands a page suggests name the run by its full path, so they work from
any directory. A page writes them as `pelagus ...`; from a checkout of this
repository, run them as `npm run pelagus -- ...` from the repository root. If
you move a run directory, its pages keep the old path until
`npm run pelagus -- view <new path>` rebuilds them.

`trace` walks the hand-offs and attempts a result came from, and labels each
step with how the engine knows it: `recorded` (an entry says so), `derived`
(the hand-off's stage kinds make it certain, as `rank` and `single` keep a
value whole), or `unknown`:

```text
best-of-three/summarize  output                         finished     recorded (line 12)
├─ its input                                                         recorded (line 11)
│  └─ delivered by the hand-off keep-most-precise       handed on    recorded (line 10)
│     ranked by uncertainty, smaller first, kept 1: sim-a ranked 2nd, not chosen;
│     sim-b absent (its source failed); sim-c ranked 1st, chosen
│     the delivered value is sim-c's output, whole      derived: rank and single keep a value whole
│     └─ best-of-three/sim-c  output                    finished     recorded (line 9)
...
```

Targets are written as the journal writes them: an invocation path, a
hand-off's path, `run`, or a digest. `--attempt <n>` picks one attempt of an
invocation (the last by default); `--line <n>` picks the entry at a journal
line, for example a hand-off that a resume made again. `--depth <n>` shortens
a trace, and `--json` prints it for agents. A target that names nothing gets
the run's nearest paths, and exit 2.

After a resume, the run's page says when and what was done ("Resumed by the
operator at ... (journal line 7); no definition had changed."); an attempt
found unfinished, work run again after an edit, and work kept under an
earlier definition are each named on the pages they touch.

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
`interrupted` in the journal (with its logs), and rebuilds the view with
status `interrupted`. It never records an end of its own for such a run: the
journal says exactly how far it got. `pelagus run` then prints how to continue
it and where its page is, and exits 130 (or 143).

The engine itself can also be killed without warning (SIGKILL, the
out-of-memory killer). Then it cannot stop anything, and a node's program may
still be running; the journal still says how far the run got.

## Continuing a stopped run

Whatever stopped a run, it continues from its journal:

```bash
npm run pelagus -- resume runs/<run-id>
```

Nothing that finished runs again. A node attempt that ended stands, whatever
its result; a hand-off that was made is not made again; a team picks up where
it was. An attempt that was running when the engine died is closed as
interrupted, after its process group is stopped if it is still running (the
group recorded in its work directory, and only when a process in it carries
the attempt's `PELAGUS_ATTEMPT`), and then runs again as a new attempt. Interruptions use none of a node's `attempts`.

For the example killed while `sim-b` was running, resume prints:

```text
resume: run 2026-12-17T03-18-46-419Z-0c7d, epoch 2; no definition changed
closed best-of-three/sim-b attempt 1: found unfinished. Its process group 1734889 had already ended.
continue best-of-three (best-of-three, attempt 1)
run   best-of-three/sim-b (simulate, attempt 2)
FAIL  best-of-three/sim-b: output_invalid: output does not satisfy the output schema: /: must have required property 'uncertainty'
run   best-of-three/sim-c (simulate, attempt 1)
ok    best-of-three/sim-c
delivered best-of-three/keep-most-precise
...
run 2026-12-17T03-18-46-419Z-0c7d: succeeded
```

`sim-a` is not run again, `hand-out` is not fired again, and the summary is
the one an uninterrupted run gives. Each resume adds a `control` entry to the
journal; `epoch` counts the engine processes that drove the run. A resume
stopped (Ctrl-C, SIGTERM) before it wrote anything lets go of the run and
leaves the journal as it was; once it has written, it stops like a run.

### After an edit

If you changed the team, its nodes or their programs since the run started,
resume compares what it would run now with the definitions in force for the
run: the ones it started with, as earlier resumes changed them. A change that
nothing finished depends on is taken, and recorded. A change that finished
work depends on refuses the resume and says what changed, since which journal
line the definition is in force, where that definition is kept in the run (a
JSON document you can read to restore it), and which journal lines depend on
it:

```text
resume refused: a definition changed that finished work depends on.
  hyperedge best-of-three/keep-most-precise
    in force: sha256:80ec9150… (since journal line 1)
    stored:   store/sha256/80ec9150… in the run directory (pelagus-hyperedge/1)
    now:      sha256:e4023d66…
    produced under it: journal line 10
Restore the definition in force to continue this run, resume with --rerun-changed
to run again everything that depends on it, or resume with --accept-changed best-of-three/keep-most-precise
to keep the finished work as it is.
```

Lines listed as `kept under it` were produced under an earlier definition and
kept at an earlier resume.

There are three ways on: put back the definition in force; `--rerun-changed`, which
runs again what was produced under the old definition and everything that
depends on it (the earlier records stay, marked `excluded_by`); or
`--accept-changed <path>` for each changed path you name, which keeps the
finished work as it is (its records are marked
`produced_under_earlier_definition`, and `verify` lists each acceptance). Both
flags can be given: the named paths are kept, the others run again. Adding or
removing an instance or a hyperedge always refuses; a changed `id` or
`description` is only noted.

### When resume refuses

Resume writes nothing when it refuses, and exits 2:

| Situation | What to do |
| --- | --- |
| The run already ended, or never started | Start a new run. |
| Another engine is driving the run | Wait for it; it is named by process, start time and host. |
| The lock names a process on another host, or this host has no `/proc` | Stop the run's processes yourself (`kill -KILL -- -$(cat runs/<run-id>/work/<attempt directory>/pgid)`), then resume with `--assume-stopped`. |
| The team's manifest moved | Resume with `--manifest <path>`. |
| A journal line other than the last is damaged | The history cannot be read; start a new run. |

A damaged last line, as a crash in the middle of a write leaves, is set aside
in the store and recorded (`journal_repaired`), and the run goes on.

## Using a team step by step

A team's nodes and hand-offs can also be used one at a time, by a person, a
script or an agent, instead of by the team's own schedule. Each command is
one short process over the run directory; the engine runs the step, records
it in the same journal, and checks it as it checks a team run. With the
example:

```text
$ export PELAGUS_ACTOR='{"kind": "person", "name": "Ada"}'
$ pelagus open examples/best-of-three/team.yaml
opened /work/study/runs/2026-12-18T04-41-19-388Z-941c over best-of-three (its own schedule is not used)
page: /work/study/runs/2026-12-18T04-41-19-388Z-941c/run.md
$ RUN=/work/study/runs/2026-12-18T04-41-19-388Z-941c
$ pelagus fire $RUN hand-out --input examples/best-of-three/input.json --reason "one study at three resolutions"
delivered best-of-three/hand-out: to sim-a, sim-b, sim-c
$ pelagus invoke $RUN sim-a
ok    best-of-three/sim-a
$ pelagus invoke $RUN sim-b
FAIL  best-of-three/sim-b: output_invalid: output does not satisfy the output schema: /: must have required property 'uncertainty'
$ pelagus status $RUN
state: open
best-of-three/sim-a  succeeded  journal line 5, asked for by person Ada
best-of-three/sim-b  failed (output_invalid)  journal line 7, asked for by person Ada
waiting: a delivery to sim-c (journal line 3)
$ pelagus invoke $RUN sim-c
ok    best-of-three/sim-c
$ pelagus fire $RUN keep-most-precise --reason "two of three succeeded; keep the most precise"
delivered best-of-three/keep-most-precise: to summarize
$ pelagus invoke $RUN summarize
ok    best-of-three/summarize
$ pelagus fire $RUN hand-back
delivered best-of-three/hand-back: to output
$ pelagus end $RUN --reason "summary delivered"
run 2026-12-18T04-41-19-388Z-941c: succeeded
page: /work/study/runs/2026-12-18T04-41-19-388Z-941c/run.md
```

The summary is the one the team run gives, `pelagus verify $RUN` finds
nothing, and `show` and `trace` work as for any run. `pelagus describe
<team or run>` lists the instances and hand-offs and what feeds each.

**Exit codes.** 0: done (or answered); 1: done and recorded, and the step did
not succeed (`sim-b` above); 2: refused, with the reason and what to do:
nothing of the step asked for was written (if the command first had to
recover the run after another command died, it says so on the line before,
and that recovery stands); 75: another command holds the run. Every command
takes `--json` and then prints one JSON object (the forms `call-result`,
`status`, `describe`, `verify` and, for a refusal, `refusal` in
[`@pelagus/spec`](../spec)), which names the entries it wrote, the page, and
what is waiting or ready next. An agent that knows nothing of a team can
work from `describe --json` (each node's schemas as files it can read, each
hand-off's stages as data) and `status --json` (what waits, what is ready)
alone.

**What you may give.** A node a hand-off feeds takes its input from that
hand-off's delivery; a made-up whole input is refused:

```text
$ pelagus invoke $RUN summarize --input made-up.json
refused: summarize is fed by the hand-off keep-most-precise, so its input comes from a delivery.
Fix: fire keep-most-precise (choose tails with --tail, or leave one out with --without), then
invoke summarize; to change one field of that delivery, use --set <field>=<json>. This run does not
allow a whole input to be supplied to a step a hand-off feeds (recorded when it was opened).
```

`--set samples=800` changes one field of the delivery, and the record and
the page say who set it and what the hand-off gave. A value the node's input
schema does not allow is refused before anything is written, and the
delivery still waits. A node no hand-off feeds
takes `--input`; so does a hand-off from the team's input. A supplied value
may carry `{ "$file": <path> }` (stored by the command), but not a
`$content` reference to something already in the run: files reach a node
from another node only through a hand-off. `fire` uses each tail's latest
use that is over; `--tail <instance>=<path or line>` names another one,
`--without <instance>` leaves one out.

**Who asks, and why.** `PELAGUS_ACTOR` (JSON: `{ "kind": "person", "name":
... }`, `{ "kind": "agent", "harness": ..., "session": ... }`, `{ "kind":
"program", "program": <path> }`) or `--by <file>` says who asks; for a
program the engine adds the digest of its file. Nothing stated is recorded
as such. `--reason` is kept with the step. Both are recorded as stated, never
checked, and the pages say so.

**Keys, and running a script again.** `--key <name>` names a use: the same
key with the same call is answered from the journal (nothing runs again), the
same key with another call is refused. This holds after `end` too: a keyed
call made before is answered, and `end` with the same `--failed` (or none)
is answered as done; any other use of an ended run is refused. So a script
that gives every use a key can be killed at any point, even after its end,
and run again over the same run directory. Keys belong to the run, not to
whoever asks: everyone using a run shares them, so callers working on one
run should give keys that cannot collide (a prefix of their own, say).

**One command at a time.** A writing command holds the run from its first
check to its last entry, including while a node runs, so a long node holds
the run's writes for as long as it runs; another writing command meanwhile
exits 75 at once, or waits with `--wait`. `status`, `describe`, `show`,
`trace` and `verify` answer at any time.

**When a command dies.** If a command is killed while its node runs, the next
command on the run recovers it first: it stops what is left of the node,
closes that attempt as interrupted, adds a `control` entry naming who
recovered it, and prints `recovered the run first: a command had stopped
unexpectedly (journal line <n>)`. Invoking the instance again runs it as its
next attempt. `pelagus resume` on such a run only recovers it.

**The page.** `run.md` of such a run says it was driven from outside, lists
who asked for each step with their reasons, says which hand-off delivered to
which node, what was set and supplied and by whom, and what is waiting next
while it is open.

**What this version does not do.** It cannot add a node or a hand-off to an
open run: after such an edit every command refuses with "this version cannot
add to an open run (added: ...); open a new run with the changed team, or
remove the addition to continue this one". Other edits follow the rules of
resume above. A team with `schedule: { kind: none }` has no scheduler of
ours: it can only be opened this way, not run with `pelagus run`.

From Python, [`pelagus_sdk.orchestrate`](../sdk-python) runs these commands
for you; [`examples/best-of-three`](../../examples/best-of-three) has the
session as a shell script and as a Python script.

## Requirements and options

The engine runs on Linux with `/proc` and `/bin/sh`. Library callers use
`runTeam(manifest, input, options)` with `runsDir`, `log`, `signal`,
`exitOnSignal` (stop on SIGINT or SIGTERM and exit the process, as the
command line does) and `inputFiles` (the directory `$file` in the input is
relative to), and `resumeRun(runDir, options)` with `log`, `signal`,
`exitOnSignal`, `manifest`, `acceptChanged`, `rerunChanged` and
`assumeStopped`; a refusal rejects with `ResumeRefused` (or the lock's or the
journal's error). `takeUpRun(runDir, options)` does everything a resume does
before the run goes on (lock, checks, the `control` entry, closing what was
left open) and returns the engine. The step-by-step commands are
`openOutside(manifest, { runsDir, actor })`, `invokeIn(runDir, instance,
options)`, `fireIn(runDir, hyperedge, options)`, `endOutside(runDir,
options)` and `statusOf(runDir)`; each writing one resolves to the
`call-result` form and rejects with `UseRefused` when it refuses (or the
lock's error, with `busy` set, when another process holds the run).
`differential` and `faults` exist for tests.

While an engine drives a run, `runs/<run-id>/lock` holds its process id, its
start time and its host.

The forms of manifests, journal entries and records are described in
[`@pelagus/spec`](../spec). See [`examples/best-of-three`](../../examples/best-of-three)
for a complete team.
