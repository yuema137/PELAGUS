# @pelagus/spec

The forms of PELAGUS: what a node, a hyperedge and a team look like, and what a
run records in its journal. They are defined once in TypeScript with TypeBox and exported as
JSON Schema in [`schemas/`](schemas), so a coding agent or a plugin in any
language reads the same definitions. After changing a type, run
`npm run schemas` from the repository root.

This page explains the forms for people, with one example each. Every field,
default and rule is in the [reference](REFERENCE.md), for coding agents and
for anyone who needs the exact form.

## A team in one file

```yaml
pelagus: v1alpha
id: best-of-three
input: schemas/study.json
output: schemas/summary.json
driver:
  kind: team
  nodes:
    sim-a: { use: nodes/simulate.yaml }
    sim-b: { use: nodes/simulate.yaml }
    sim-c: { use: nodes/simulate.yaml }
    summarize: { use: nodes/summarize.yaml }
  hyperedges:
    hand-out:
      from: input
      to: [sim-a, sim-b, sim-c]
      with: { sim-a: { seed: 1 }, sim-b: { seed: 2 }, sim-c: { seed: 3 } }
    keep-most-precise: { from: [sim-a, sim-b, sim-c], to: summarize, require: any, rank: uncertainty, order: min, keep: 1 }
    hand-back: { from: summarize, to: output }
```

A team is a node whose driver is a set of **node instances** (`nodes`) and the
**hyperedges** between them. `input` and `output` name the team's own boundary:
the team's input enters through a hyperedge, and its output is whatever a
hyperedge delivers to `output`. Each instance is invoked once per delivery it
receives.

## Node

```yaml
pelagus: v1alpha
id: simulate
description: Draw toy events and estimate the true value.
input: ../schemas/simulation-request.json
output: ../schemas/simulation-result.json
driver: { kind: program, command: [python3, simulate.py] }
runtime: { resources: { wall_seconds: 600 } }
```

A node says what it takes (`input`) and what it gives (`output`), each a JSON
Schema, and who does the work (`driver`): here a program. Other nodes see only
its input and output, so changing the driver changes no hand-off. The files a
program runs (`simulate.py`) are part of the node's identity: edit one and the
node has a new digest, which a run records. Fields and rules:
[Node](REFERENCE.md#node).

## Hyperedge

A hyperedge is one hand-off from some nodes (its tails, `from`) to others (its
heads, `to`). In the example, `keep-most-precise` takes the three simulations'
results, goes ahead when at least one of them succeeded (`require: any`),
orders them by `uncertainty`, smallest first, keeps one, and hands it to
`summarize`. Every hand-off runs the same four stages: **admit** (which
results may be used), **combine** (put them together or order them),
**select** (choose) and **distribute** (what each receiver gets); what it
delivers is checked against the receiver's input schema. A short entry, like
the one above, leaves the defaults out; the loader writes every default out
and refuses a team with problems, all reported at once with their place and a
fix. Every stage kind, default and load check:
[Hyperedge](REFERENCE.md#hyperedge).

## Team

A team is a node whose driver is its members and the hyperedges between them.
It has succeeded when something reached its `output`. A member may be given
more than one attempt (`attempts: 3`). Fields: [Team](REFERENCE.md#team).

A team with `schedule: { kind: none }` is a set of capabilities you drive
yourself: its nodes and hand-offs are declared and checked as in any team,
and a person, a script or an agent decides each step (`pelagus open`, then
`pelagus invoke` and `pelagus fire`, one use per command), every one recorded
in the run's journal with who asked for it:

```yaml
driver:
  kind: team
  schedule: { kind: none }
  nodes:
    implement: { use: nodes/implement.yaml }
    check: { use: nodes/check.yaml }
  hyperedges:
    first-try: { from: input, to: implement }
    check-it: { from: implement, to: check }
    repair:
      from: [{ instance: implement, role: attempt }, { instance: check, role: verdict }]
      to: implement
      combine: { kind: map, fields: { previous: attempt, feedback: verdict } }
```

`implement` is fed by two hand-offs and the hand-offs form a cycle, which a
scheduler of ours could not follow; driven from outside, each repair is a
recorded firing of `repair` that cites the attempt and the verdict it was
built from. The rules: [A run driven from outside](REFERENCE.md#a-run-driven-from-outside).

## Strictness is a choice

| Setting | Written as | What the engine does |
| --- | --- | --- |
| Loose | `output: any`, `admit: open` | Accepts and records; `pelagus review` lists it. |
| Typed | a JSON Schema | Checks at load and at every delivery. |
| Guarded | predicates, validators | Runs them at admit and records the reasons. |

## A node's own verdict or score

A node can say that one of its output fields is its own judgement, so that
people reading the run see it as the node's claim. In its output schema:

```json
"health": { "enum": ["valid", "invalid", "unknown"], "x-pelagus-outcome": { "kind": "verdict", "pass": ["valid"], "fail": ["invalid"] } }
```

The run's pages then show `invalid (as reported by check: fail)` and put that
failed verdict first among the result's limits; a value in neither list is
unknown. The engine decides nothing from it. A score is marked the same way,
`{ "kind": "score", "metric": ..., "standing": "validated" }`. The forms, how
the annotation is found inside nested values, and what `pelagus review`
checks: [The outcome annotation](REFERENCE.md#the-outcome-annotation-x-pelagus-outcome).

## What a run records

A run writes a journal, `journal.jsonl`: one line per event, in order, each
chained to the line before, before the event's effects. Everything else in a
run's directory is content the journal names by its digest, or a view rebuilt
from it for people (records, `run.json`, and the pages `run.md` and
`mirror.md`). Values travel as JSON and files as references to stored content.
Entry kinds, states, failures, records and the reserved value keys:
[Results and states](REFERENCE.md#results-and-states),
[Values and references](REFERENCE.md#values-and-references),
[What a run records](REFERENCE.md#what-a-run-records).
