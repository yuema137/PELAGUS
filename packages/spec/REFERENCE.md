# @pelagus/spec reference

The exact rules of the PELAGUS forms, for coding agents and for anyone who
needs every field and default. The [README](README.md) explains the same forms
for people, with one example each. The machine-readable definitions are the
JSON Schemas in [`schemas/`](schemas), generated from `src/` (`npm run schemas`).

## Node

| Field | Meaning |
| --- | --- |
| `pelagus` | Version of the form: `v1alpha`. |
| `id` | Lowercase identifier. |
| `description` | What a consumer of this node should know. |
| `input`, `output` | A JSON Schema: a file path relative to the manifest, an inline object, or `any`. |
| `driver` | Who does the work: `{ kind: program, command: [...], sources: [...] }` or `{ kind: team, nodes, hyperedges, schedule }`. |
| `runtime` | `where: local` (the only value now) and `resources.wall_seconds`, a limit the engine enforces with a `timeout` failure. |
| `extensions` | Declared capabilities. No driver honours one yet, so any extension is refused at load. |

Changing the driver changes no hyperedge: other nodes see only `input` and
`output`. Fields of later versions (`reads`, `sees`, other runtimes, the
`agent` and `human` drivers) are refused with a "not supported yet" problem.

`sources` lists the files (or directories) a command runs, relative to the
manifest. Their content is part of the node's identity, so editing
`simulate.py` gives the node a new digest. When `sources` is left out, every
command argument that names a file next to the manifest is taken
(`[python3, simulate.py]` gives `simulate.py`); `sources: []` says there are
none. A command with no source at all (`[python3, -c, "..."]`) is a loose
point. In a source directory, `__pycache__`, `.git`, `*.pyc`, `.DS_Store` and
editor leftovers are left out. Validators and stage programs take `sources`
the same way, relative to the team manifest.

### Identity

Every definition has a digest: a node's interface (its schemas), a program's
implementation (command, the digest of each source, runtime, extensions), a
team's structure (its interface, its members' structures and `attempts`, its
hyperedges and schedule, at every level) and each hyperedge. The labels `id`
and `description` are in no digest. A run records all of them when it starts,
so a later reader can tell exactly what it ran under; running the same team
under other drivers keeps its structure digest.

## Hyperedge

A hyperedge is one hand-off from its tails (`from`) to its heads (`to`). Each
firing runs four stages in order: **admit** decides which items may be built
on, **combine** builds units from them, **select** chooses units, and
**distribute** decides what each head receives. Every delivery is then checked
against the head's input schema.

### Endpoints

`from` and `to` take one endpoint or a list. A tail is a node instance,
`input`, or a field of either (`sim-a.result.score`). A head is a node instance
or `output`. The long form of an endpoint is
`{ instance, field, role, optional }`: a `role` lets a stage name a tail, and an
`optional` tail does not count for `require`.

### Short form and canonical form

An entry may leave out every default and use these shorthands:

| Shorthand | Stands for |
| --- | --- |
| `with: { <head>: {...} }` | `distribute: { kind: replicate, with: ... }` |
| `rank: <field>` + `order: min \| max` | `combine: { kind: rank, field, order }` |
| `keep: <n>` | `select: { kind: top-k, k: n }` |
| `collect: true` | `combine: { kind: collect }` |
| `require: <...>` | `admit: { require: ... }` |

The loader turns every entry into its canonical form, with every default
written out (see `canonical-hyperedge.schema.json`). A short entry and its long
form load to the same canonical definition, and firing records carry it.

| Left out | Default |
| --- | --- |
| `when` | `{ ready: all }`: fires when every tail has ended |
| `admit.require` | `all` |
| `admit.accepts` | `heads` when items reach the heads unchanged (`pass` with `single`, or `replicate` without `with`); otherwise `none` |
| `combine` | `pass` for one tail; `collect` for several tails and one head whose input has an `items` list; otherwise it must be stated |
| `select` | `all` |
| `distribute` | `single` for one head; `replicate` for one tail and several heads; otherwise it must be stated |
| `per-item.on_short` | `fail` |
| a validator's or stage program's `wall_seconds` | 60 |
| a validator's or stage program's `sources` | the command arguments that name a file next to the team manifest |
| `schedule` | `{ kind: graph }` |

### Present or not: `require`

Before any stage, the firing counts the non-optional tails whose source
succeeded. `require` is `all`, `any` or a number. When it is not met the
hyperedge does not fire (`not_fired`) and its heads are `blocked`; they are
`skipped` instead when every missing tail was itself skipped. A failure is never
turned into "nothing to do".

### admit

| Field | Meaning |
| --- | --- |
| `accepts` | `heads`, `none`, or a JSON Schema each item must satisfy. |
| `predicates` | `{ field: <dotted.path>, op: eq \| ne \| gt \| ge \| lt \| le \| in, value }`. |
| `validators` | Programs: `{ id, command, sources, wall_seconds }`. |
| `require` | See above. |

`admit: open` means `accepts: none` and is listed by `pelagus review` as a
loose point. Admit checks, in order: `accepts`, the predicates, what the
combine kind needs of each value (`rank` needs a number at its field), and the
validators. Every reason from the first three is recorded; the validators run
only on items that passed them. An item that fails a check is `rejected`: it appears once in the
record's admissions, with its value and reasons, and is left out; it never
blocks. If no item is admissible, the firing is `rejected` and its heads are
`skipped`.

A validator reads the item from the file named by `PELAGUS_ITEM` and must
write a verdict to the file named by `PELAGUS_VERDICT`, then exit 0:
`{ "accept": true }` or `{ "accept": false, "reasons": ["..."] }`
(`verdict.schema.json`). Any other ending (no verdict, a malformed one, a
non-zero exit, a signal, the time limit) is an error and fails the firing, so
neither a crash nor a forgotten verdict reads as an answer.

### combine, select, distribute

| Stage | Kinds |
| --- | --- |
| combine | `pass`: one unit per item. `collect`: one unit `{ items: [...] }`. `map`: one unit built field by field, `fields: { plan: propose, code: implement.source }`, each naming a tail id or role and an optional path; the loader resolves these once to `{ tail: <position in from>, path }` in the canonical form; a path that does not resolve in a value fails the firing. `rank`: one unit per item, ordered by a numeric `field` (`order: min` or `max`); an item without a number there is rejected at admit. |
| select | `all`, `first`, `top-k` (`k`; needs a ranking). |
| distribute | `single`: the one unit to the one head. `replicate`: the one unit to every head, shallow-merged with that head's `with` (an added field replaces an existing one). `per-item`: after `pass`, tail i pairs with head i and a tail without an admissible item leaves a hole; otherwise the k-th unit goes to head k; `on_short: fail` or `skip` for heads without a unit. A head without a unit gets the reason at its own tail (for example `tail p2 failed: driver_error: ...`). |

Ties keep declared order; completion order is never used. Any stage may be a
program instead: `{ kind: program, command, sources, wall_seconds }`. It reads
`PELAGUS_INPUT` and writes `PELAGUS_OUTPUT` in the form of
`combine-program-output`, `select-program-output` or
`distribute-program-output`; how many units it yields is checked when it runs,
not when the team loads. `concat`, `threshold`, `split` and `project` are not
supported yet.

A combine program's unit may cite only admissible items, each once, and a
select program may reorder units; anything else is a stage error.

Each kind is described once, next to its implementation in the engine: its
canonical form, how many units it can yield, whether units keep their tail's
position, whether it ranks, what it reads and needs of each value, and its load
problems. A new kind of a stage changes exactly these files:
`packages/spec/src/hyperedge.ts` (its member schema, added to the authored and
canonical unions), the stage's module in `packages/engine/src/firing/`
(`combine.ts`, `select.ts` or `distribute.ts`: one descriptor entry), the
regenerated `packages/spec/schemas/*.schema.json` (`npm run schemas`), its
setting in the firing sentence table of the pages
(`packages/engine/src/view/mirrors/firing-sentences.ts`) and its rule in the
field table of trace (`packages/engine/src/provenance/fields.ts`), both keyed
by the canonical kinds so a missing entry does not compile, this reference,
and the README if it names the kind. `packages/engine/src/load/canonical.ts` changes only if the kind becomes
the default for an omitted stage or gets a shorthand, and
`packages/engine/src/load/schema-problems.ts` only if the kind is one of those
listed above as not supported yet (its name leaves that list).

### Checks when the team loads

The loader reports every problem at once, each with its place and a fix: an
id that names both a node instance and a hyperedge of one team (ids in one
team are unique, so a definition path names one definition);
unknown endpoints; a node instance or `output` that is not the head of exactly
one hyperedge (teams have no loops yet); a cycle; a sequence out of order;
combine or distribute that must be stated; a number of units that cannot fit
the heads; `top-k` without a ranking; fields that a closed output schema does
not have; and a tail whose output schema can never satisfy `accepts`. That last
check says "cannot" only when every value the tail's output schema allows fails
`accepts`. It follows three rules: the two schemas declare types that share no
value; or the output can only be an object, is closed, and lacks a property
`accepts` requires; or the output can only be an object, requires a property,
and that property's schema cannot satisfy the one `accepts` gives it. Anything
else is "unknown", including a schema that uses a keyword the check does not
follow (for example `patternProperties` or `allOf`), and the check at run time
decides. A keyword JSON
Schema does not define (a misspelling such as `requird`) is allowed but listed
as a loose point.

### One `$id`, one schema

Within one team (one load), an `$id` names one schema. Two schemas with the
same `$id` and the same content, such as one file used in several places or
one schema written inline twice, are that one schema. Two with different
content are refused at load, naming both places. Teams loaded apart, even in
one process, do not affect each other.

## Team

| Field | Meaning |
| --- | --- |
| `nodes` | Instance id to `{ use: <manifest path>, attempts: <n> }`. `attempts` (default 1) is how many attempts one invocation may take. |
| `hyperedges` | Hyperedge id to hyperedge. |
| `schedule` | `{ kind: graph }`: fire every ready hyperedge, in declared order. `{ kind: sequence, order: [ids] }`: fire in the listed order. `{ kind: none }`: no scheduler of ours; the team is used from outside (below). |

A team has succeeded when something was delivered to its `output`. Otherwise
it has failed with class `no_output`, naming the first cause and taking its
blame.

### A team with no scheduler of ours

A team with `schedule: { kind: none }` is only used from outside
(`pelagus open`, then one use per command). The checks of the hypergraph
apply as in any team; the two that only a scheduler of ours needs (a node
instance or `output` the head of exactly one hyperedge, and no cycle) are
listed by `pelagus review` as information instead of problems. Such a team cannot
be run with `pelagus run` and cannot be a member of another team. A team with
any other schedule can also be opened from outside; its schedule is then
recorded in its definitions and not used.

## A run driven from outside

A run opened with `pelagus open` (or `openOutside`) records
`lock.compared.schedule: "outside"` and a supply policy,
`run_started.supply: { fed }`, read by every command, `verify` and the pages
from the run itself:

- `fed: false` (what `pelagus open` records): a node instance that a
  hyperedge of its team feeds takes its input only from a delivery of such a
  hyperedge. A whole input for it (`invoke --input`) is refused. One or more
  fields of the delivery may be set when it is taken up (`--set
  <dotted path>=<json>`); the invocation records `set`, and its input is the
  delivery with those fields replaced. A path through a field that does not
  exist, or that is not an object, is refused; so is a value that makes the
  input fail the node's input schema. Both are checked before anything is
  written, so the delivery still waits.
- `fed: true`: such an instance may also be given a whole input.

A node instance no hyperedge feeds takes a whole input (`--input`), and a
hyperedge from the team's `input` takes the team's input at each firing
(`fire --input`): its `input` item carries the value and no `record`. The
root's own `invocation_started` has no `input`.

A supplied value (a whole input, the team's input at a firing, a field set)
may carry `{ "$file": <path> }`, relative to the caller's directory, stored by
the command; it may not carry `$content`: "a supplied value may not name
content already in the run; files reach a node only through a hand-off".

Each delivery is taken up by at most one invocation. `fire` takes, for each
tail, the latest use of that instance that is over (`--tail <instance>=<path
or line>` names another, `--without <instance>` leaves it out, recorded as an
item with no `record`). Uses are numbered on the path: the n-th use (n ≥ 2)
of an instance or a firing of a hyperedge has `@n` on its segment
(`best-of-three/sim-a@2`, `best-of-three/hand-out@3`); the first has none.
On one segment the suffixes come in this order: `@n`, then `#a` (members of a
team's attempt a), then `[b]` (a loop body), as in `study/pick@2#2/sim-a`.

Fields a command writes, absent from every entry of a team run:

| Field | On | Meaning |
| --- | --- | --- |
| `by` | `run_started`, `invocation_started`, `firing`, `run_ended`, `control` | Digest of the actor document of whoever asked, in the store. |
| `stated_reason` | `invocation_started`, `firing`, `run_ended` | The caller's `--reason`, at most 2048 characters, in its own words. (A firing's own `reason` stays why it did not deliver.) |
| `key` | `invocation_started`, `firing` | The caller's `--key`, 1 to 256 characters. |
| `call` | `invocation_started`, `firing` | Digest of the call's identity in the store (`pelagus-call-identity/1`): the verb, the target and, for `invoke`, `--delivery` (as a firing id), the digest of a supplied input, the fields set; for `fire`, the digest of a supplied input, the tails named (instance to invocation path), the tails left out. Not who asks, not the reason. |
| `set` | `invocation_started` | The fields set on the delivery: dotted path to value. |

`by`, `stated_reason` and what an actor document says are recorded as stated
and never checked; a program's file digest is computed by the engine. The
actor document (`actor.schema.json`, format `pelagus-actor/1`) is `{ kind:
person, name }`, `{ kind: agent, harness, session, model? }`, `{ kind:
program, program: { path, digest } }` or `{ kind: unknown }`, each with
`stated` (anything else the caller said). A caller that states nothing is
`unknown`.

A key names one use: a later command with the same key and the same call is
answered from the journal (`reused: true`, nothing written; one whose use is
not over continues it); the same key with another call is refused, naming the
journal line and the argument that differs. After the run ended, a keyed
call made before is still answered from the journal, and `end` with the same
`--failed` message (or, without one, on a run not ended in a caller's words)
is answered as done (`reused: true`); nothing else is accepted. Keys are the
run's, shared by every caller of the run; who asks is not part of a call.

`verify` checks, beyond a team run's checks: each item against the entry it
cites; each invocation's input against the delivery it took up and its
`set`; that a whole input went only where the recorded supply policy allows;
each `call` against its entry; that every `by` and `call` document is in the
store. It reports, as information, a supplied value with the same content as
a node's file that no hand-off handed on.

A run's state is `open` while it has not ended, no command holds it, and
nothing is left unfinished; `running` while a command holds it;
`interrupted` when a command died part way (the next command recovers it,
writing a `control` entry with `by`); `succeeded` or `failed` once a caller
ended it with `pelagus end` (`run_ended`, with `by` and `stated_reason`).
After an edit, the rules of resume apply to each command; adding an instance
or a hyperedge is refused: "this version cannot add to an open run (added:
...); open a new run with the changed team, or remove the addition to
continue this one".

Every command prints, with `--json`, one object: `call-result.schema.json`
(`pelagus-call/1`) for `open`, `invoke`, `fire` and `end`;
`status.schema.json` (`pelagus-status/1`: each use with who asked, in words
and as the actor document); `describe.schema.json` (`pelagus-describe/1`:
the team manifest's absolute path, every schema as a path relative to its
directory or inline, each instance's node manifest, `schedule` as `{ kind,
used }`, and each hyperedge's canonical definition, with what `distribute`
adds for each head); `pelagus verify --json` prints `verify.schema.json`
(`pelagus-verify/1`); and, when a command refuses or the run is busy,
`refusal.schema.json` (`pelagus-refusal/1`: `command`, `busy`, `reason`, and
`line` or `recovered` when the command wrote a closing entry or a recovery
first). Exit codes: 0 done; 1 done and recorded, did not
succeed; 2 refused: nothing of this use was written, and a recovery made
first is reported (`recovered` in the `pelagus-refusal/1` answer); 75
another process holds the run.

## The outcome annotation: `x-pelagus-outcome`

An output field may carry the annotation `x-pelagus-outcome`, which JSON
Schema ignores, to say the value is the node's own judgement:

| Form | Meaning |
| --- | --- |
| `{ "kind": "verdict", "pass": [<values>], "fail": [<values>] }` | A verdict: a value in `pass` passes, in `fail` fails; any other value, and `null`, is unknown. |
| `{ "kind": "score", "metric": "<name>", "standing": "validated" \| "unvalidated" }` | A number on a metric; `unvalidated` marks one that does not count as a result. |

Pages show an annotated value as "<value> (as reported by <node>: fail)" and
put a verdict of `fail` or unknown first among the limits. The engine decides
nothing from it.

Which annotation applies to a value: the schema is walked along the value's
path, an object key through `properties`, else `additionalProperties`, an
array index through `prefixItems` at that index, else `items`; a local `$ref`
is followed, any other `$ref` makes it unknown; under `allOf` an annotation in
one branch applies; under `anyOf` or `oneOf` only when every branch the value
matches gives the same one, else unknown. `pelagus review` refuses a
misformed annotation and two different annotations of one place in an
`allOf`, and lists as loose points output fields that look like a verdict
without one (an `enum` with `valid`, `invalid`, `passed`, `failed`,
`accepted`, `rejected`, `confirmed` or `refuted`; a boolean named `passed`,
`accepted`, `admitted` or `valid`).

## Results and states

An invocation ends `succeeded` (with an output that satisfies the output
schema), `failed` (with a failure) or `refused` (nothing ran: its input did not
satisfy the input schema, or content it names changed). A failure is
`{ class, blame, retryable, counts_as_attempt, message, details? }`; `blame` is
`node`, `environment` or `infrastructure`, and `details` is an open object. The
engine's own classes are `output_invalid`, `timeout`, `driver_error`,
`input_invalid`, `reference_mismatch`, `interrupted` (with `details`
`{ interruption: stopped | found_unfinished, group: gone | may_still_run }`)
and `no_output`; `halt` and `loop_failed` are reserved for later.

| Firing outcome | Meaning | Heads |
| --- | --- | --- |
| `delivered` | At least one head received an input. | `delivered` or `skipped` |
| `rejected` | Nothing admissible, nothing ranked or nothing selected. | `skipped` |
| `failed` | A stage errored, or a delivery did not fit its head. | `blocked` |
| `not_fired` | `require` is not met. | `blocked` (or `skipped`, see above) |

## Values and references

What travels on a hyperedge is JSON. Files travel as references to stored
content. Two keys are reserved in values, and an object that carries either
must have exactly the keys listed:

| Object | Meaning |
| --- | --- |
| `{ "$file": "<path under files/>", "media_type"?: ... }` | Written by a node in its output (or in a run's input on the command line): store this file or directory and refer to it. |
| `{ "$content": "sha256:...", "media_type": ..., "bytes": n, "name"?: ... }` | Stored content (`media_type: inode/directory` for a directory). A node receives it as a read-only file under `inputs/`. |

Any other object is an ordinary value, including JSON Schema's `$ref`.

## What a run records

A run's journal, `journal.jsonl`, is the record that counts: one line per
entry, each the canonical JSON (RFC 8785) of the entry, with `seq`, the digest
of the line before as `prev`, and `at`. The entry kinds are in
`journal-entry.schema.json`:

| Kind | Written when |
| --- | --- |
| `run_started` | First: the run, the identity lock (what a resume compares, the definition digests, what is only recorded) and every definition digest and label. |
| `invocation_started` | An attempt begins, before anything of it runs: path, attempt, node digest, the firing that caused it, its team attempt (`parent`), its idempotency key, its work directory, its input. |
| `invocation_ended` | An attempt ends: state, output or failure, what the engine observed, `files` and `logs` as references. |
| `firing` | A hyperedge fires, once, whatever its outcome: its id, hyperedge digest, items, admissions, combine result, selection, each validator's verdict and stage program's output, deliveries, outcome. |
| `run_ended` | The run reached its own conclusion. A run stopped from outside never has one. |
| `control` | A run is resumed (`verb: resume`, one per resume, or by a command on a run driven from outside that first recovered it, with `by`): `epoch` (2 for the first resume), `changed` (changed definitions nothing finished was produced under), `accepted` (changed definitions kept on the operator's word, each with `old`, `new` and a note), `rerun` (changed definitions run again; always written, empty when nothing is), `notes`, `rerun_changed` (exactly whether `rerun` is not empty), `assume_stopped`. From this entry on, the definitions it names are in force at their paths. |
| `journal_repaired` | A resume set a damaged last line aside: `after_seq`, the `dropped` bytes' digest (they are in the store), `dropped_bytes`, `shape` (`cut` or `invalid`). |

A field whose value is over 1 KiB is written `<field>_stored: { digest, bytes }`
and the value is in the store. Paths name where something happened: the root
node's id, then each node instance id (a firing's path ends with the
hyperedge id); the members of a team's second attempt have `#2` on that
team's segment (`t/sub#2/w`); in a run driven from outside, a second use has
`@2` (above). `lock.compared.schedule` is `serial` for a run of a scheduler
of ours and `outside` for a run driven from outside.

The format is `pelagus-journal/1`, and it grows only by additions: new
optional fields and new kinds. An engine refuses a kind or a field it does not
know, saying a newer engine wrote it, so a newer engine reads older runs and an
older engine never misreads a newer one.

The records people read are a view rebuilt from the journal:

| Schema | Written |
| --- | --- |
| `result` | By a driver, as `result.json`: `{ state: succeeded, output }` or `{ state: failed, failure }`. |
| `invocation-record` | One per ended attempt, as `records/NNNN-invocation-<path>/record.json` (NNNN is the journal line that ended it): node and definition digest, input, state, output or failure, what the engine observed, attachments and logs as links to the store. |
| `firing-record` | One per firing, as `records/NNNN-firing-<path>/record.json`: the firing id, the canonical hyperedge, items, admissions, the combine result and ranking, the selection, program outputs, each delivery, the outcome. |
| `run-record` | One per run, as `run.json`: status (`open`, `running`, `succeeded`, `failed` or `interrupted`), the top invocation record, notes. |

In a run driven from outside an invocation record has no `input` when the
attempt was given none of its own (the root), and invocation and firing
records carry `by` (the actor document, or `null` when it is missing from the
store), `stated_reason` and an invocation's `set`.

An invocation or firing record that a resume ran again (`--rerun-changed`)
carries `excluded_by`, the digest of that resume's `control` entry: it was
produced under an earlier definition, or depends on something that was, and
no longer counts. One kept on the operator's word (`--accept-changed`)
carries `produced_under_earlier_definition`: the definition path, the digest
it was produced under (`old`), the digest accepted in its place (`new`) and
the `control` entry.
